import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from './config.js';
import { Discord, Sheets } from './api.js';
import { Store } from './store.js';
import { cycle } from './worker.js';
async function main(){
  const c=config(),store=new Store(c.dataDir,c.dryRun);
  const discord=new Discord(c.token,c.guildId),sheets=new Sheets(c),owner=randomUUID();
  let stop=false;const controller=new AbortController();
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{stop=true;controller.abort();});
  // A persistent single-replica lease prevents parallel writers sharing the attached volume.
  if(!store.acquire(owner,300000)){store.close();throw Error('Another worker holds the database lease');}
  const heartbeat=setInterval(()=>{try{if(!store.acquire(owner,300000))process.exit(1);}catch{process.exit(1);}},30000);heartbeat.unref();
  try{
    console.log(JSON.stringify({type:'worker_started',mode:c.dryRun?'dry-run':'live',intervalSeconds:c.interval/1000}));
    while(!stop){
      const started=Date.now();
      try{await cycle({discord,sheets,store,c});}
      catch(e){const message=e instanceof Error?e.message:'Unknown cycle error';store.audit('cycle_failed',{message});console.error(JSON.stringify({type:'cycle_failed',message}));}
      if(!stop)await sleep(Math.max(1000,c.interval-(Date.now()-started)),undefined,{signal:controller.signal}).catch(e=>{if(e.name!=='AbortError')throw e;});
    }
  }finally{clearInterval(heartbeat);store.release(owner);store.close();}
}
main().catch(e=>{console.error(JSON.stringify({type:'startup_failed',message:e.message}));process.exitCode=1;});
