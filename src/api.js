import { createSign } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
const RETRY=[429,500,502,503,504];
export class HttpError extends Error { constructor(service,status,code){super(service+' HTTP '+status+(code?' ('+code+')':''));this.status=status;this.code=code;} }
async function json(service,url,init={}, retry=true) {
  for(let attempt=0;;attempt++){
    let response;
    try {response=await fetch(url,{...init,signal:AbortSignal.timeout(25000)});}
    catch(e){if(retry&&attempt<3){await sleep(1000*2**attempt);continue;}throw Error(service+' network request failed');}
    const body=await response.text(); let data; try{data=body?JSON.parse(body):null;}catch{data=null;}
    if(response.ok) return data;
    if(retry&&attempt<4&&RETRY.includes(response.status)){
      const header=Number(response.headers.get('retry-after')||0);const ms=Math.max(1000*2**attempt,1000*(Number(data?.retry_after)||header||0));
      if(ms<=90000){await sleep(ms);continue;}
    }
    throw new HttpError(service,response.status,typeof data?.code==='number'?data.code:null);
  }
}
export class Discord {
  constructor(token,guildId){this.token=token;this.guildId=guildId;}
  call(route,method='GET',body){return json('Discord','https://discord.com/api/v10'+route,{method,headers:{Authorization:'Bot '+this.token,'Content-Type':'application/json','User-Agent':'UHP-Roster-Sync (backend, 1.0)'},...(body?{body:JSON.stringify(body)}:{})},method==='GET'||method==='DELETE');}
  roleList(){return this.call('/guilds/'+this.guildId+'/roles');}
  channels(){return this.call('/guilds/'+this.guildId+'/channels');}
  channel(id){return this.call('/channels/'+id);}
  me(){return this.call('/users/@me');}
  member(id){return this.call('/guilds/'+this.guildId+'/members/'+id);}
  async members(){
    const all=[];let after='0'; const seen=new Set();
    for(let p=0;p<100;p++){
      const page=await this.call('/guilds/'+this.guildId+'/members?limit=1000&after='+after);
      if(!Array.isArray(page)) throw Error('Invalid Discord member snapshot');
      for(const m of page){let id=m?.user?.id;if(!id||seen.has(id))throw Error('Incomplete or duplicate Discord member snapshot');seen.add(id);all.push(m);}
      if(page.length<1000)return all;
      const next=page.at(-1).user.id;if(BigInt(next)<=BigInt(after))throw Error('Discord member pagination stalled');after=next;
    }
    throw Error('Discord member pagination limit reached');
  }
  async messages(channel,max){
    const all=[];let before='';
    while(true){
      const page=await this.call('/channels/'+channel+'/messages?limit=100'+(before?'&before='+before:''));
      if(!Array.isArray(page))throw Error('Invalid request message snapshot');
      all.push(...page);if(all.length>max)throw Error('Request channel scan limit reached; increase MAX_CHANNEL_MESSAGES');
      if(page.length<100)return all;
      const next=page.at(-1).id;if(next===before)throw Error('Request pagination stalled');before=next;
    }
  }
  message(channel,id){return this.call('/channels/'+channel+'/messages/'+id);}
  nickname(id,nick){return this.call('/guilds/'+this.guildId+'/members/'+id,'PATCH',{nick});}
  deleteMessage(channel,id){return this.call('/channels/'+channel+'/messages/'+id,'DELETE');}
}
const b64=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
export class Sheets {
  constructor(c){this.c=c;this.access=null;}
  async token(){
    if(this.access&&this.access.exp>Date.now()+60000)return this.access.token;
    const now=Math.floor(Date.now()/1000);
    const assertion=b64({alg:'RS256',typ:'JWT'})+'.'+b64({iss:this.c.google.client_email,scope:'https://www.googleapis.com/auth/spreadsheets',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600});
    const signature=createSign('RSA-SHA256').update(assertion).sign(this.c.google.private_key,'base64url');
    const data=await json('Google OAuth','https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:assertion+'.'+signature})});
    if(!data?.access_token)throw Error('Google did not return an access token');this.access={token:data.access_token,exp:Date.now()+Number(data.expires_in||3600)*1000};return this.access.token;
  }
  async call(suffix,method='GET',body){
    const headers={Authorization:'Bearer '+await this.token(),'Content-Type':'application/json'};
    return json('Google Sheets','https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(this.c.spreadsheetId)+suffix,{method,headers,...(body?{body:JSON.stringify(body)}:{})},method==='GET');
  }
  tab(){return "'"+this.c.sheetName.replaceAll("'","''")+"'";}
  async read(){
    const meta=await this.call('?fields=sheets(properties(sheetId,title,gridProperties))');
    const sheet=meta.sheets?.find(s=>s.properties.title===this.c.sheetName)?.properties;
    if(!sheet||sheet.gridProperties?.columnCount<8||sheet.gridProperties?.rowCount<4||sheet.gridProperties?.rowCount>10000)throw Error('Roster tab missing or invalid grid structure');
    const params=new URLSearchParams({ranges:this.tab()+'!B3:H'+sheet.gridProperties.rowCount,includeGridData:'true',fields:'sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(userEnteredValue,formattedValue))) )'.replace(/\s/g,'')});
    const data=await this.call('?'+params);
    const target=data.sheets?.find(x=>x.properties.sheetId===sheet.sheetId);
    if(!target?.data?.[0])throw Error('Google Sheets did not return roster grid');
    const grid=target.data[0];
    if(grid.startRow!==2||grid.startColumn!==1)throw Error('Unexpected roster grid origin');
    return {sheetId:sheet.sheetId,rows:(grid.rowData??[]).map((r,i)=>({row:i+3,cells:Array.from({length:7},(_,j)=>{const v=r.values?.[j];return {value:v?.formattedValue??'',formula:!!v?.userEnteredValue?.formulaValue};})}))};
  }
  async update(changes){
    const data=[];
    for(const ch of changes){
      // Only name, username and status; callsign, rank, duties, division and formatting untouched.
      if(ch.before.name!==ch.after.name||ch.before.username!==ch.after.username)data.push({range:this.tab()+'!C'+ch.row+':D'+ch.row,values:[[ch.after.name,ch.after.username]]});
      if(ch.before.activity!==ch.after.activity)data.push({range:this.tab()+'!H'+ch.row,values:[[ch.after.activity]]});
    }
    if(data.length)await this.call('/values:batchUpdate','POST',{valueInputOption:'RAW',data});
  }
}
