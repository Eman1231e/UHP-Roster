import test from 'node:test';
import assert from 'node:assert/strict';
import { roster,plan,parseRequest,nicknameFor,emptyState } from '../src/roster.js';
import { DIVISIONS } from '../src/config.js';
import { c,member,row,grid } from '../fixtures/helpers.js';
const snap=rows=>roster(grid(rows));
const request=(id,author,name,user,rank,extra={})=>({id,author:{id:author,bot:false},content:'**Full Roleplay Name:** '+name+'\n**Discord User(DO NOT PING):** '+user+'\n**Rank:** '+rank,channel_id:'channel',...extra});
const commit=p=>({...p.state,bindings:p.nextBindings});
test('reads existing exact rank/division typos safely and rejects changed headers/formulas',()=>{
  const g=grid([row('205','','','First Lieutenant','Traffic Enforcment')]);assert.equal(roster(g).slots[0].rank,'First Lieutenant');
  g.rows[1].cells[1].formula=true;assert.throws(()=>roster(g),/Formula/);
  g.rows[1].cells[1].formula=false;g.rows[0].cells[0].value='wrong';assert.throws(()=>roster(g),/headers/);
});
test('request parser requires full name, username, actual rank, and does not infer initials',()=>{
  assert.deepEqual(parseRequest(request('a','a','Alpha Example','exampleuser','Lieutenant Colonel').content),{name:'Alpha Example',username:'exampleuser',rank:'Lieutenant Colonel'});
  assert.equal(parseRequest('Full Roleplay Name: A. Example\nDiscord User: someone\nRank: Trooper'),null);
  assert.equal(parseRequest('Full Roleplay Name: Alpha Example\nDiscord User: <@123>\nRank: Trooper'),null);
});
test('occupied division callsign waits while incumbent remains; transfer after confirmed retirement',()=>{
  const s=snap([row('205','Old Leader','old','First Lieutenant','Traffic Enforcment'),row('209','New Leader','new','Second Lieutenant','Traffic Enforcment')]);
  const old=member('old','First Lieutenant',{division:DIVISIONS[1],nick:'205 | O. Leader'});
  const newer=member('new','First Lieutenant',{division:DIVISIONS[1],nick:'209 | N. Leader'});
  const p1=plan(s,[old,newer],[],emptyState(),c,1);
  assert.equal(p1.changes.length,0);assert.deepEqual(p1.pending,['new']);assert.equal(p1.nicknames.length,0);
  const retired={...old,roles:['retired']};
  const p2=plan(s,[retired,newer],[],commit(p1),c,2);assert.equal(p2.changes.length,0);
  const p3=plan(s,[retired,newer],[],commit(p2),c,3);
  assert.equal(p3.changes.find(x=>x.call==='205').after.name,'New Leader');
  assert.equal(p3.changes.find(x=>x.call==='209').after.name,'');
  assert.equal(p3.nicknames[0].after,'205 | N. Leader');
});
test('LTC cascade preserves seniority and shifts only after confirmed exit',()=>{
  const s=snap([row('102','One First','one','Lieutenant Colonel','Department Oversight'),row('103','Two Second','two','Lieutenant Colonel','Patrol Oversight'),row('104','Three Third','three','Lieutenant Colonel','Divisional Oversight'),row('105','Four Fourth','four','Lieutenant Colonel','Operation Oversight')]);
  const members=['one','two','three','four'].map((id,i)=>member(id,'Lieutenant Colonel',{nick:[ '102 | O. First','103 | T. Second','104 | T. Third','105 | F. Fourth'][i]}));
  const p1=plan(s,members,[],emptyState(),c,1);assert.equal(p1.changes.length,0);
  const gone=[members[0],{...members[1],roles:['retired']},members[2],members[3]];
  const p2=plan(s,gone,[],commit(p1),c,2);assert.equal(p2.changes.length,0);
  const p3=plan(s,gone,[],commit(p2),c,3);
  assert.deepEqual(p3.changes.map(x=>[x.call,x.after.username]),[['103','three'],['104','four'],['105','']]);
});
test('unmatched and incomplete records stay occupied; no guessing names',()=>{
  const s=snap([row('422','Unknown Person','','Trooper'),row('423','','','Trooper')]);
  const p=plan(s,[member('a','Trooper',{nick:'422 | U. Person'})],[],emptyState(),c);
  assert.equal(p.changes.length,0);assert.ok(p.warnings.some(x=>x.includes('protected')));
});
test('self registration uses full name; staff role optional; protected messages ignored',()=>{
  const s=snap([row('422','','','Trooper')]); const m=member('a','Trooper',{user:'user_a'});
  const msgs=[request('template','a','Fake Name','user_a','Trooper'),request('pinned','a','Fake Name','user_a','Trooper',{pinned:true}),request('bad','b','Fake Name','user_a','Trooper'),request('valid','a','Real Name','user_a','Trooper')];
  const p=plan(s,[m,member('b','Trooper')],msgs,emptyState(),c);
  assert.equal(p.changes[0].after.name,'Real Name');assert.equal(p.nicknames[0].after,'422 | R. Name');assert.deepEqual(p.requestDeletes.map(x=>x.id),['valid']);
});
test('ambiguous role, incorrect claimed rank, and multiple candidates for reserved slots are blocked',()=>{
  const s=snap([row('205','','','First Lieutenant','Traffic Enforcment')]);
  const a=member('a','First Lieutenant',{division:DIVISIONS[1],user:'user_a'}),b=member('b','First Lieutenant',{division:DIVISIONS[1],user:'user_b'});
  let p=plan(s,[a,b],[request('a1','a','Alpha One','user_a','First Lieutenant'),request('b1','b','Bravo Two','user_b','First Lieutenant')],emptyState(),c);
  assert.equal(p.changes.length,0);assert.equal(p.pending.length,2);
  p=plan(s,[{...a,roles:[...a.roles,c.rankRoles.Trooper]}],[request('a1','a','Alpha One','user_a','First Lieutenant')],emptyState(),c);
  assert.equal(p.changes.length,0);
});
test('mass removal safeguard blocks changes',()=>{
  const s=snap([row('422','One Name','one','Trooper'),row('423','Two Name','two','Trooper'),row('424','Three Name','three','Trooper')]);
  const members=['one','two','three'].map(id=>member(id,'Trooper',{active:false}));
  const p=plan(s,members,[],emptyState(),c);assert.equal(p.removals.length,0);
  assert.throws(()=>plan(s,members,[],commit(p),c),/Mass-removal/);
});
test('protects structure changes across cycles and nickname length',()=>{
  const s=snap([row('422','','','Trooper')]);
  const p=plan(s,[member('a','Trooper')],[],emptyState(),c);
  assert.throws(()=>plan(snap([row('423','','','Trooper')]),[member('a','Trooper')],[],commit(p),c),/structure changed/);
  assert.equal(nicknameFor(member('a','Trooper'),'422','A Very Very Very Very Very Very Long Last Name',c.nicknameFormat),null);
});
test('vacancies are filled by pending request order without duplicate callsigns',()=>{
  const s=snap([row('422','','','Trooper'),row('423','','','Trooper')]);
  const members=[member('a','Trooper',{user:'user_a'}),member('b','Trooper',{user:'user_b'})];
  const state=emptyState();state.pending={b:1,a:2};
  const p=plan(s,members,[request('m1','a','Alpha One','user_a','Trooper'),request('m2','b','Bravo Two','user_b','Trooper')],state,c,3);
  assert.deepEqual(p.changes.map(x=>[x.call,x.to]),[['422','b'],['423','a']]);
});
test('username changes retain immutable Discord identity and do not duplicate records',()=>{
  const s=snap([row('422','Alpha One','old_name','Trooper')]);
  const p1=plan(s,[member('a','Trooper',{user:'old_name',nick:'422 | A. One'})],[],emptyState(),c);
  const p2=plan(s,[member('a','Trooper',{user:'new_name',nick:'422 | A. One'})],[],commit(p1),c);
  assert.equal(p2.changes[0].after.username,'new_name');
  assert.equal(p2.changes[0].to,'a');
});
