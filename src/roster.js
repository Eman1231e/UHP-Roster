import { createHash } from 'node:crypto';
import { norm, rankOf, divisionOf, isLT } from './config.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const clean=x=>String(x??'').trim();
const username=x=>norm(x).replace(/^@/,'');
const LOCK='LOCKED';
export function roster(grid){
  const header=grid.rows.find(r=>r.row===3)?.cells.map(c=>norm(c.value));
  const expected=['callsign','roleplay full name','discord username','rank','duties','primary division','activity status'];
  if(JSON.stringify(header)!==JSON.stringify(expected))throw Error('Roster headers changed; no writes allowed');
  const slots=[];
  for(const row of grid.rows.filter(r=>r.row>3)){
    const [call,name,user,rank,duties,division,activity]=row.cells.map(c=>c.value);
    if(!/^\d{3}$/.test(clean(call)))continue;
    const rk=rankOf(rank);
    if(!rk||isLT(rk)&&!divisionOf(division))throw Error('Unrecognized rank/division at callsign '+call);
    slots.push({row:row.row,call:clean(call),name:clean(name),username:clean(user),rank:rk,duties:clean(duties),division:clean(division),activity:clean(activity),raw:{name:String(name),username:String(user),activity:String(activity)},formula:row.cells.some((c,j)=>[1,2,6].includes(j)&&c.formula)});
  }
  if(!slots.length||new Set(slots.map(s=>s.call)).size!==slots.length)throw Error('Roster contains missing or duplicate callsigns');
  if(slots.some(s=>s.formula))throw Error('Formula detected in a writable roster cell; no writes allowed');
  const structure=hash([grid.sheetId,header,...slots.map(s=>[s.row,s.call,s.rank,s.duties,s.division])]);
  return {slots,structure,signature:hash([structure,...slots.map(s=>[s.call,s.raw])])};
}
export function classify(m,c){
  if(!m||m.user.bot||!m.roles.includes(c.memberRole)||c.exitRoles.some(r=>m.roles.includes(r)))return {kind:'absent'};
  const ranks=Object.entries(c.rankRoles).filter(([,id])=>m.roles.includes(id)).map(([k])=>k);
  if(ranks.length!==1)return {kind:'ambiguous',reason:'missing or multiple rank roles'};
  const divs=Object.entries(c.divisionRoles).filter(([,id])=>m.roles.includes(id)).map(([k])=>k);
  if(isLT(ranks[0])&&divs.length!==1)return {kind:'ambiguous',reason:'lieutenant has no unique division'};
  const activity=Object.entries(c.activityRoles).filter(([,id])=>m.roles.includes(id)).map(([k])=>k);
  if(activity.length>1)return {kind:'ambiguous',reason:'multiple activity roles'};
  return {kind:'active',rank:ranks[0],division:divs[0]??null,activity:activity[0]||'Active'};
}
export function eligible(slot,info){return info?.kind==='active'&&slot.rank===info.rank&&(!isLT(slot.rank)||divisionOf(slot.division)===info.division);}
export function parseRequest(content){
  const lines=String(content??'').replaceAll('**','').replaceAll('__','').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const fields={};
  for(const line of lines){
    const m=line.match(/^(Full Roleplay Name|Roleplay Full Name|Discord User(?:name)?\s*(?:\(\s*DO NOT PING\s*\))?|Rank)\s*:\s*(.+)$/i);
    if(!m)return null;
    const label=norm(m[1]),key=label==='rank'?'rank':label.startsWith('discord')?'username':'name';
    if(fields[key])return null;fields[key]=clean(m[2]).replace(/^`|`$/g,'').trim();
  }
  if(!fields.name||!fields.username||!rankOf(fields.rank))return null;
  if(!/^[\p{L}][\p{L}'’.-]*(?: [\p{L}][\p{L}'’.-]*)+$/u.test(fields.name)||fields.name.length>80||fields.name.split(' ')[0].replaceAll('.','').length<2)return null;
  if(!/^@?[\w.]{2,32}(?:#\d{4})?$/.test(fields.username))return null;
  return {...fields,username:username(fields.username),rank:rankOf(fields.rank)};
}
const byUser = members=>{
  const map=new Map();
  for(const m of members){
    const keys=[username(m.user.username)];
    if(m.user.discriminator&&m.user.discriminator!=='0')keys.push(username(m.user.username+'#'+m.user.discriminator));
    for(const k of keys){if(!k)continue;if(map.has(k)&&map.get(k)!==m.user.id)map.set(k,null);else map.set(k,m.user.id);}
  }
  return map;
};
const occupied=s=>!!(s.name||s.username);
function nameParts(name){const parts=name.trim().split(/\s+/);return {initial:parts[0]?.replace(/\.$/,'').charAt(0)+'.',last:parts.slice(1).join(' '),full:name};}
export function nicknameFor(member,call,name,format){
  if(!name||!name.includes(' '))return null;
  const old=String(member.nick??'');
  const matched=old.match(/^\s*(?:\[(\d{3})\]|(\d{3}))(?=\s|[|:—–-])/);
  const parts=nameParts(name);
  // Preserve the department's existing nickname convention when it already contains the expected RP name.
  const suffix=matched?old.slice(matched[0].length).replace(/^[\s|:—–-]+/,''):'';
  const validSuffix=[norm(parts.initial+' '+parts.last),norm(name)].includes(norm(suffix));
  const out=matched&&validSuffix?old.replace(matched[1]||matched[2],call):format.replace(/\{(callsign|initial|last|full)\}/g,(_,k)=>k==='callsign'?call:parts[k]);
  return out.length<=32&&out.length>0?out:null;
}
export const emptyState=()=>({schema:null,people:{},bindings:{},absences:{},pending:{},lastMemberCount:0});
/** Pure planner; no network or writes. Unknown or ambiguous records reserve their existing slots. */
export function plan(snapshot,members,messages,previous,c,now=Date.now()){
  const state=structuredClone(previous??emptyState()), warnings=[],requests=[], removals=[];
  if(state.schema&&state.schema!==snapshot.structure)throw Error('Roster structure changed; review schema before continuing');
  state.schema=snapshot.structure;
  if(!members.length)throw Error('Empty Discord member snapshot');
  if(state.lastMemberCount&&members.length<state.lastMemberCount*0.8&&state.lastMemberCount-members.length>c.maxRemovals)throw Error('Discord member snapshot shrank by over 20%; aborting');
  state.lastMemberCount=members.length;
  const memberMap=new Map(members.map(m=>[m.user.id,m])), users=byUser(members), infos=new Map(members.map(m=>[m.user.id,classify(m,c)]));
  const slots=[...snapshot.slots].sort((a,b)=>Number(a.call)-Number(b.call)), original=new Map(), placed=new Map(), assignment=new Map(), accepted=new Map();
  const deletedIds=new Set();
  // Requests must be complete, authored by the subject or delegated staff, and corroborated by actual roles.
  for(const message of messages){
    if(message.id===c.templateId||message.pinned||message.author?.bot||message.webhook_id)continue;
    const req=parseRequest(message.content);if(!req)continue;
    const id=users.get(req.username), actor=memberMap.get(message.author?.id), info=infos.get(id);
    if(!id||!actor||actor.user.bot||(actor.user.id!==id&&!c.staffRoles.some(r=>actor.roles.includes(r)))||info?.kind!=='active'||info.rank!==req.rank){
      warnings.push('Request '+message.id+' not yet validated');continue;
    }
    const item={id,req,message};
    if(!accepted.has(id))accepted.set(id,[]);
    accepted.get(id).push(item);
  }
  for(const [id,items] of accepted){
    if(new Set(items.map(x=>norm(x.req.name))).size!==1){warnings.push('Conflicting names for member '+id);accepted.delete(id);continue;}
    requests.push(...items);
  }
  // Import identities from existing roster. Never assume an unresolved row is vacant.
  const namedRows=new Map();
  for(const slot of slots)if(occupied(slot)){const k=norm(slot.name);namedRows.set(k,(namedRows.get(k)||0)+1);}
  for(const slot of slots){
    let id=null;
    if(!occupied(slot)){original.set(slot.call,null);placed.set(slot.call,null);continue;}
    const prior=state.bindings[slot.call];
    if(prior&&username(prior.username)===username(slot.username)&&norm(prior.name)===norm(slot.name))id=prior.id;
    else if(slot.username)id=users.get(username(slot.username))||null;
    else if(slot.name&&namedRows.get(norm(slot.name))===1){
      const matches=[...accepted].filter(([,items])=>norm(items[0].req.name)===norm(slot.name)).map(([i])=>i);
      if(matches.length===1){const candidate=memberMap.get(matches[0]); const nick=String(candidate?.nick??''); if(new RegExp('^\\s*(?:\\['+slot.call+'\\]|'+slot.call+')(?=\\s|[|:—–-])').test(nick))id=matches[0];}
    }
    if(!id){original.set(slot.call,LOCK);placed.set(slot.call,LOCK);warnings.push('Unresolved occupied callsign '+slot.call+'; protected');continue;}
    if(assignment.has(id))throw Error('One Discord identity appears in multiple roster rows; aborting');
    original.set(slot.call,id);placed.set(slot.call,id);assignment.set(id,slot.call);
    if(slot.name)state.people[id]={...(state.people[id]??{}),name:slot.name,username:slot.username||memberMap.get(id)?.user.username||''};
    state.bindings[slot.call]={id,name:slot.name,username:slot.username};
  }
  // Valid roster requests supply the exact full name, never inferred from an initial.
  for(const [id,items] of accepted)state.people[id]={...(state.people[id]??{}),name:items[0].req.name,username:memberMap.get(id).user.username};
  // An identity may be known but not yet placed. No names are invented for new Discord members.
  for(const [id,info] of infos){
    if(info.kind==='active'&&state.people[id]?.name){state.people[id].username=memberMap.get(id).user.username; delete state.absences[id];}
    else if(info.kind==='ambiguous'){delete state.absences[id];warnings.push('Ambiguous roles for member '+id);}
  }
  for(const [id,call] of [...assignment]){
    const info=infos.get(id)??{kind:'absent'};
    if(info.kind!=='absent')continue;
    state.absences[id]=(state.absences[id]||0)+1;
    if(state.absences[id]<c.exitConfirm)continue;
    placed.set(call,null);assignment.delete(id);removals.push({id,call});
  }
  if(removals.length>c.maxRemovals)throw Error('Mass-removal guard: '+removals.length+' departures; review before resuming');
  const lockedNames=new Set(slots.filter(s=>placed.get(s.call)===LOCK&&s.name).map(s=>norm(s.name)));
  const active=[...infos].filter(([id,info])=>info.kind==='active'&&state.people[id]?.name&&(!lockedNames.has(norm(state.people[id].name))||assignment.has(id)));
  const pending=new Set();
  const byCall=new Map(slots.map(s=>[s.call,s]));
  function place(id,call){
    const old=assignment.get(id);if(old===call)return;
    if(placed.get(call)!==null)throw Error('Planner attempted occupied callsign '+call);
    if(old){placed.set(old,null);}
    placed.set(call,id);assignment.set(id,call);
  }
  // Existing eligible personnel keep their callsigns. New and promoted members wait for a valid vacancy.
  function ordinary(){
    const waiting=active.filter(([id,info])=>info.rank!=='Lieutenant Colonel'&&!eligible(byCall.get(assignment.get(id))??{},info));
    for(const [id] of waiting)state.pending[id]??=now;
    waiting.sort(([a],[b])=>state.pending[a]-state.pending[b]||a.localeCompare(b));
    for(const [id,info] of waiting){
      const options=slots.filter(s=>eligible(s,info)&&placed.get(s.call)===null);
      if(!options.length)continue;
      // A reserved LT position with multiple matching candidates is ambiguous, not first-come-first-served.
      if((isLT(info.rank)||slots.filter(s=>eligible(s,info)).length===1)&&waiting.filter(([other,otherInfo])=>other!==id&&eligible(options[0],otherInfo)&&!eligible(byCall.get(assignment.get(other))??{},otherInfo)).length){
        warnings.push('Multiple candidates for reserved callsign '+options[0].call);continue;
      }
      place(id,options[0].call);
    }
  }
  ordinary();
  // LTC callsigns are a compact seniority ladder: preserve current row order and move up only after safe departures.
  const ladder=slots.filter(s=>s.rank==='Lieutenant Colonel');
  const blocked=ladder.some(s=>{
    const id=placed.get(s.call);return id===LOCK||(id&&infos.get(id)?.kind!=='active')||(id&&infos.get(id)?.rank!=='Lieutenant Colonel');
  });
  if(!blocked){
    const incumbent=ladder.map(s=>placed.get(s.call)).filter(Boolean);
    const newcomers=active.filter(([id,info])=>info.rank==='Lieutenant Colonel'&&!incumbent.includes(id));
    for(const [id] of newcomers)state.pending[id]??=now;
    newcomers.sort(([a],[b])=>state.pending[a]-state.pending[b]||a.localeCompare(b));
    const newOrder=[...incumbent,...newcomers.map(([id])=>id)].slice(0,ladder.length);
    for(const s of ladder){const id=placed.get(s.call);if(id)assignment.delete(id);placed.set(s.call,null);}
    for(const [i,id] of newOrder.entries())place(id,ladder[i].call);
  }else if(ladder.length)warnings.push('LTC ladder contains an unresolved or transitioning incumbent; cascade deferred');
  ordinary();
  for(const [id,info] of active){
    if(!eligible(byCall.get(assignment.get(id))??{},info)){state.pending[id]??=now;pending.add(id);}
    else delete state.pending[id];
  }
  for(const id of Object.keys(state.pending))if(infos.get(id)?.kind!=='active')delete state.pending[id];
  const changes=[],nicknames=[],requestDeletes=[];
  for(const slot of slots){
    const id=placed.get(slot.call),old=original.get(slot.call);
    if(id===LOCK)continue;
    if(!id){
      if(old&&old!==LOCK)changes.push({row:slot.row,call:slot.call,before:slot.raw,after:{name:'',username:'',activity:''},from:old,to:null});
      continue;
    }
    const info=infos.get(id),m=memberMap.get(id),person=state.people[id];
    if(!eligible(slot,info)||!m||!person?.name)continue; // Retain previous row while a promotion or role conflict is pending.
    const after={name:person.name,username:m.user.username,activity:info.activity};
    if(Object.keys(after).some(k=>after[k]!==slot.raw[k]))changes.push({row:slot.row,call:slot.call,before:slot.raw,after,from:old,to:id});
    const nick=nicknameFor(m,slot.call,person.name,c.nicknameFormat);
    if(!nick){warnings.push('Nickname too long or name incomplete for callsign '+slot.call);continue;}
    if(nick!==m.nick)nicknames.push({id,call:slot.call,before:m.nick??null,after:nick});
    for(const item of accepted.get(id)??[])if(!deletedIds.has(item.message.id)){
      requestDeletes.push({id:item.message.id,author:item.message.author.id,content:item.message.content,memberId:id,call:slot.call,name:person.name,nick});deletedIds.add(item.message.id);
    }
  }
  if(changes.length>c.maxChanges)throw Error('Mass-change guard: '+changes.length+' rows; review before resuming');
  // Bindings reflect current sheet before any write; completed writes update bindings only after readback.
  const nextBindings={...state.bindings};
  for(const ch of changes){
    if(!ch.to)delete nextBindings[ch.call];
    else nextBindings[ch.call]={id:ch.to,name:ch.after.name,username:ch.after.username};
  }
  return {state,nextBindings,changes,nicknames,requestDeletes,removals,pending:[...pending],warnings,requests};
}
