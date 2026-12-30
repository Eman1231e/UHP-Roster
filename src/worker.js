import { classify, eligible, plan, roster } from './roster.js';
import { norm } from './config.js';
const log=(type,details)=>console.log(JSON.stringify({ts:new Date().toISOString(),type,...details}));
const roleSignature=m=>m?JSON.stringify([m.user.id,m.user.username,[...m.roles].sort()]):null;
const sameRow=(a,b)=>a.name===b.name&&a.username===b.username&&a.activity===b.activity;
const safeError=e=>e instanceof Error?e.message:String(e);
async function memberOrNull(discord,id){try{return await discord.member(id);}catch(e){if(e.status===404)return null;throw e;}}
function validateRoles(roles,c){
  const ids=new Set(roles.map(r=>r.id));
  for(const id of [c.memberRole,...Object.values(c.rankRoles),...Object.values(c.divisionRoles),...Object.values(c.activityRoles),...c.exitRoles,...c.staffRoles])if(!ids.has(id))throw Error('Configured Discord role no longer exists: '+id);
}
function checkPermissions(c,roles,bot,channel){
  const roleIds=new Set([c.guildId,...bot.roles]);
  let guild=0n;for(const r of roles)if(roleIds.has(r.id))guild|=BigInt(r.permissions||'0');
  if((guild&8n)!==0n)return; // Administrator bypasses channel overwrites, but is not recommended.
  let permissions=guild;const overwrites=channel.permission_overwrites??[];
  const apply=o=>{if(o)permissions=(permissions&~BigInt(o.deny))|BigInt(o.allow);};
  apply(overwrites.find(o=>o.id===c.guildId&&o.type===0));
  let deny=0n,allow=0n;for(const o of overwrites)if(o.type===0&&o.id!==c.guildId&&roleIds.has(o.id)){deny|=BigInt(o.deny);allow|=BigInt(o.allow);}
  permissions=(permissions&~deny)|allow;apply(overwrites.find(o=>o.id===bot.user.id&&o.type===1));
  const has=(bits,flag)=>(bits&flag)===flag;
  if(!has(permissions,1024n|65536n))throw Error('Bot requires View Channel and Read Message History in roster-request channel');
  if(!c.dryRun&&(!has(guild,1n<<27n)||(c.deleteRequests&&!has(permissions,1n<<13n))))throw Error('Bot requires Manage Nicknames, and Manage Messages in the request channel if deletion is enabled');
}
async function guardRequestChannel(discord,c){
  const channel=await discord.channel(c.requestChannel);
  if(channel.guild_id!==c.guildId||channel.type!==0)throw Error('Roster request channel is not a text channel in the configured guild');
  const template=await discord.message(c.requestChannel,c.templateId);
  if(template.id!==c.templateId||template.channel_id!==c.requestChannel)throw Error('Protected request template could not be verified');
  return channel;
}
export async function cycle({discord,sheets,store,c}){
  const [roles,members,grid]=await Promise.all([discord.roleList(),discord.members(),sheets.read()]);
  validateRoles(roles,c);const channel=await guardRequestChannel(discord,c);
  const botUser=await discord.me(),bot=members.find(m=>m.user.id===botUser.id);
  if(!bot||!bot.user.bot)throw Error('Bot identity is not in the complete guild member snapshot');
  checkPermissions(c,roles,bot,channel);
  const messages=await discord.messages(c.requestChannel,c.maxMessages);
  if(!messages.some(m=>m.id===c.templateId))throw Error('Protected template not present in complete channel snapshot; verify read history access');
  const snapshot=roster(grid);
  const p=plan(snapshot,members,messages,store.load(),c);
  const summary={rows:p.changes.length,nicknames:p.nicknames.length,pending:p.pending.length,removals:p.removals.length,requests:p.requestDeletes.length,warnings:p.warnings.length};
  if(c.dryRun){
    store.checkpoint(p.state,'dry_run',{summary,changes:p.changes,nicknames:p.nicknames,warnings:p.warnings,pending:p.pending});
    log('dry_run',{...summary,proposedCallsigns:p.changes.map(ch=>ch.call),warnings:p.warnings});return summary;
  }
  // Re-read all affected members and the live grid before any external mutation.
  const initial=new Map(members.map(m=>[m.user.id,m]));
  const affected=new Set([...p.changes.flatMap(ch=>[ch.from,ch.to]).filter(id=>id&&id!=='LOCKED'),...p.nicknames.map(n=>n.id),...p.requestDeletes.map(r=>r.memberId)]);
  for(const id of affected){
    const fresh=await memberOrNull(discord,id);
    if(roleSignature(fresh)!==roleSignature(initial.get(id)))throw Error('Discord roles or account changed during reconciliation; retry next cycle');
  }
  for(const req of p.requests){
    const fresh=await discord.message(c.requestChannel,req.message.id);
    if(fresh.content!==req.message.content||fresh.author?.id!==req.message.author?.id||fresh.pinned||fresh.id===c.templateId)throw Error('Roster request changed during reconciliation; retry next cycle');
  }
  const check=roster(await sheets.read());
  if(check.signature!==snapshot.signature)throw Error('Concurrent roster edit detected; retry next cycle');
  const operation=store.checkpoint(p.state,'planned',{summary,...(p.changes.length?{before:snapshot.slots}:{}),changes:p.changes,nicknames:p.nicknames,warnings:p.warnings,pending:p.pending});
  if(p.changes.length)await sheets.update(p.changes);
  const verified=roster(await sheets.read());
  if(verified.structure!==snapshot.structure)throw Error('Roster structure changed during update');
  const expected=new Map(p.changes.map(ch=>[ch.call,ch.after]));
  for(const slot of snapshot.slots){
    const actual=verified.slots.find(s=>s.call===slot.call);
    if(!actual||!sameRow(actual.raw,expected.get(slot.call)??slot.raw))throw Error('Roster readback mismatch; requests retained and nickname writes halted');
  }
  p.state.bindings=p.nextBindings;store.checkpoint(p.state,'sheet_verified',{operation,changes:p.changes});
  const failures=new Set();
  const workingNicks=new Map(members.filter(m=>!m.user.bot&&m.roles.includes(c.memberRole)&&!c.exitRoles.some(r=>m.roles.includes(r))).map(m=>[m.user.id,m.nick??'']));
  const nickCall=nick=>String(nick??'').match(/^\s*(?:\[(\d{3})\]|(\d{3}))(?=\s|[|:—–-])/)?.slice(1).find(Boolean);
  const remaining=[...p.nicknames];
  while(remaining.length){
    const i=remaining.findIndex(n=>![...workingNicks].some(([id,nick])=>id!==n.id&&nickCall(nick)===n.call));
    if(i<0){for(const n of remaining){failures.add(n.id);store.audit('nickname_pending',{operation,id:n.id,call:n.call,error:'Destination nickname still used by another active member'});log('nickname_pending',{call:n.call,error:'Destination nickname still occupied'});}break;}
    const [n]=remaining.splice(i,1);
    try{
      const current=await memberOrNull(discord,n.id);
      if(roleSignature(current)!==roleSignature(initial.get(n.id)))throw Error('Member roles changed before nickname write');
      if(current.nick===n.after){workingNicks.set(n.id,n.after);continue;}
      if((current.nick??null)!==n.before)throw Error('Nickname changed concurrently');
      await discord.nickname(n.id,n.after);
      if((await discord.member(n.id)).nick!==n.after)throw Error('Nickname verification failed');
      workingNicks.set(n.id,n.after);store.audit('nickname_verified',{operation,...n});
    }catch(e){failures.add(n.id);store.audit('nickname_pending',{operation,id:n.id,call:n.call,error:safeError(e)});log('nickname_pending',{call:n.call,error:safeError(e)});}
  }
  // Revalidate final sheet, identity, role and nickname. Only then delete an unchanged, unpinned submitted request.
  if(c.deleteRequests){
    for(const req of p.requestDeletes){
      try{
        if(failures.has(req.memberId)||req.id===c.templateId)continue;
        const member=await memberOrNull(discord,req.memberId);
        const finalRoster=roster(await sheets.read());
        const slot=finalRoster.slots.find(s=>s.call===req.call);
        if(finalRoster.structure!==snapshot.structure||!slot||slot.name!==req.name||norm(slot.username)!==norm(member?.user.username)||!eligible(slot,classify(member,c))||member.nick!==req.nick)continue;
        const message=await discord.message(c.requestChannel,req.id);
        if(message.id===c.templateId||message.channel_id!==c.requestChannel||message.pinned||message.webhook_id||message.author?.bot||message.author?.id!==req.author||message.content!==req.content)continue;
        const actor=await memberOrNull(discord,req.author);
        if(!actor||(req.author!==req.memberId&&!c.staffRoles.some(r=>actor.roles.includes(r))))continue;
        store.audit('request_delete_intent',{operation,id:req.id,call:req.call,memberId:req.memberId});
        await discord.deleteMessage(c.requestChannel,req.id);
        // GET on an already deleted message must return 404.
        try{await discord.message(c.requestChannel,req.id);throw Error('Request still exists after deletion');}catch(e){if(e.status!==404)throw e;}
        store.audit('request_deleted',{operation,id:req.id,call:req.call});
      }catch(e){store.audit('request_retained_or_unverified',{operation,id:req.id,error:safeError(e)});log('request_pending',{id:req.id,error:safeError(e)});}
    }
  }
  store.audit('cycle_complete',{operation,summary,warnings:p.warnings,pending:p.pending});log('cycle_complete',{...summary,warnings:p.warnings});return summary;
}
