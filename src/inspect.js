import { Discord } from './api.js';
import { readEnv,isId } from './config.js';
const env=readEnv();
if(!env.DISCORD_TOKEN||!isId(env.GUILD_ID))throw Error('Set DISCORD_TOKEN and GUILD_ID in the environment');
const d=new Discord(env.DISCORD_TOKEN,env.GUILD_ID);
const [roles,channels]=await Promise.all([d.roleList(),d.channels()]);
console.log(JSON.stringify({roles:roles.map(r=>({id:r.id,name:r.name,position:r.position})),channels:channels.filter(c=>c.type===0).map(c=>({id:c.id,name:c.name}))},null,2));
