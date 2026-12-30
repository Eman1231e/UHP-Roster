import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cycle } from '../src/worker.js';
import { Store } from '../src/store.js';
import { c,member,row,grid } from '../fixtures/helpers.js';
const template={id:'template',channel_id:'channel',pinned:true,author:{id:'staff'},content:'Full Roleplay Name:\nDiscord User(DO NOT PING):\nRank:'};
function fixture({dryRun=false,failSheet=false,failNick=false,concurrent=false}={}){
  const cfg={...c,dryRun};
  const dir=mkdtempSync(path.join(os.tmpdir(),'uhp-test-')), store=new Store(dir,dryRun);
  const m=member('a','Trooper',{user:'user_a'});
  const members=[m,member('staff',null,{active:false,role:['staff']}),{user:{id:'bot',username:'bot',bot:true},roles:['botrole'],nick:null}];
  const messages=[template,{id:'request',channel_id:'channel',author:{id:'a',bot:false},content:'Full Roleplay Name: Alpha One\nDiscord User(DO NOT PING): user_a\nRank: Trooper'}];
  const g=grid([row('422','','','Trooper')]),actions=[];
  let reads=0;
  const discord={
    async roleList(){return [...new Set([cfg.memberRole,...Object.values(cfg.rankRoles),...Object.values(cfg.divisionRoles),...Object.values(cfg.activityRoles),...cfg.exitRoles,...cfg.staffRoles])].map(id=>({id})).concat([{id:'guild',permissions:'0'},{id:'botrole',permissions:String(1024n|65536n|(1n<<27n)|(1n<<13n))}]);},
    async members(){return structuredClone(members);},
    async me(){return {id:'bot',bot:true};},
    async channel(){return {guild_id:'guild',type:0};},
    async messages(){return structuredClone(messages);},
    async message(ch,id){const msg=messages.find(x=>x.id===id);if(!msg)throw Object.assign(Error('not found'),{status:404});return structuredClone(msg);},
    async member(id){const person=members.find(x=>x.user.id===id);if(!person)throw Object.assign(Error('not found'),{status:404});return structuredClone(person);},
    async nickname(id,nick){actions.push('nick');if(failNick)throw Error('Missing permissions');members.find(x=>x.user.id===id).nick=nick;},
    async deleteMessage(ch,id){actions.push('delete:'+id);messages.splice(messages.findIndex(x=>x.id===id),1);}
  };
  const sheets={
    async read(){reads++;if(concurrent&&reads===2)g.rows[1].cells[1].value='Manual edit';return structuredClone(g);},
    async update(changes){actions.push('sheet');if(failSheet)throw Error('Sheets unavailable');for(const ch of changes){const target=g.rows.find(r=>r.row===ch.row);for(const [i,k] of [[1,'name'],[2,'username'],[6,'activity']])target.cells[i].value=ch.after[k];}}
  };
  return {args:{discord,sheets,store,c:cfg},actions,messages,g,close(){store.close();rmSync(dir,{recursive:true,force:true});}};
}
test('live worker verifies sheet and nickname before deleting request, and never deletes template',async()=>{
  const f=fixture();try{await cycle(f.args);assert.deepEqual(f.actions,['sheet','nick','delete:request']);assert.equal(f.messages.length,1);assert.equal(f.messages[0].id,'template');await cycle(f.args);assert.deepEqual(f.actions,['sheet','nick','delete:request']);}finally{f.close();}
});
test('dry run performs absolutely no external writes or deletions',async()=>{
  const f=fixture({dryRun:true});try{await cycle(f.args);assert.deepEqual(f.actions,[]);assert.equal(f.messages.length,2);}finally{f.close();}
});
test('failed sheet write leaves request intact and never changes nickname',async()=>{
  const f=fixture({failSheet:true});try{await assert.rejects(cycle(f.args),/Sheets unavailable/);assert.deepEqual(f.actions,['sheet']);assert.equal(f.messages.length,2);}finally{f.close();}
});
test('failed nickname write leaves request intact',async()=>{
  const f=fixture({failNick:true});try{await cycle(f.args);assert.deepEqual(f.actions,['sheet','nick']);assert.equal(f.messages.length,2);}finally{f.close();}
});
test('concurrent sheet change aborts before external mutation',async()=>{
  const f=fixture({concurrent:true});try{await assert.rejects(cycle(f.args),/Concurrent roster edit/);assert.deepEqual(f.actions,[]);assert.equal(f.messages.length,2);}finally{f.close();}
});
test('SQLite survives reopening and preserves journal and pending state',()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'uhp-store-'));
  try{let s=new Store(dir,false);let state=s.load();state.pending.foo=123;s.checkpoint(state,'test',{before:'snapshot'});assert.equal(s.acquire('first'),true);assert.equal(s.acquire('second'),false);s.release('first');s.close();s=new Store(dir,false);assert.equal(s.load().pending.foo,123);assert.equal(s.db.prepare('SELECT count(*) n FROM audit').get().n,1);s.close();}finally{rmSync(dir,{recursive:true,force:true});}
});
