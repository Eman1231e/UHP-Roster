import { RANKS,DIVISIONS } from '../src/config.js';
const ids=Object.fromEntries(RANKS.map((r,i)=>[r,'r'+i]));
export const c={memberRole:'uhp',rankRoles:ids,divisionRoles:Object.fromEntries(DIVISIONS.map((d,i)=>[d,'d'+i])),activityRoles:{LOA:'loa'},exitRoles:['retired'],staffRoles:['staff'],templateId:'template',exitConfirm:2,maxChanges:20,maxRemovals:2,nicknameFormat:'{callsign} | {initial} {last}',dryRun:false,deleteRequests:true,guildId:'guild',requestChannel:'channel',maxMessages:1000};
export const member=(id,rank,{division,role=[],nick=null,user=id,active=true}={})=>({user:{id,username:user,bot:false},roles:[...(active?['uhp']:[]),...(rank?[ids[rank]]:[]),...(division?[c.divisionRoles[division]]:[]),...role],nick});
const cells=values=>values.map(value=>({value:String(value??''),formula:false}));
export const row=(call,name,user,rank,division='Patrol',activity='Active')=>[call,name,user,rank,'Duties',division,activity];
export const grid=rows=>({sheetId:0,rows:[{row:3,cells:cells(['Callsign','Roleplay Full Name','Discord Username','Rank','Duties','Primary Division ','Activity Status'])},...rows.map((r,i)=>({row:i+4,cells:cells(r)}))]});
