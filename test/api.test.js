import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { Discord,Sheets } from '../src/api.js';
test('Google client reads bounded grid and writes only C/D and H as RAW values',async()=>{
  const old=globalThis.fetch;const calls=[];
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const response=x=>new Response(JSON.stringify(x),{status:200,headers:{'content-type':'application/json'}});
  globalThis.fetch=async(url,opts)=>{
    const u=new URL(url);calls.push({u,method:opts.method,body:opts.body});
    if(u.hostname==='oauth2.googleapis.com')return response({access_token:'synthetic',expires_in:3600});
    if(u.pathname.endsWith('/values:batchUpdate'))return response({});
    if(u.searchParams.has('ranges'))return response({sheets:[{properties:{sheetId:0,title:'UHP Database'},data:[{startRow:2,startColumn:1,rowData:[{values:[{formattedValue:'Callsign'},{formattedValue:'Name'}]}]}]}]});
    return response({sheets:[{properties:{sheetId:0,title:'UHP Database',gridProperties:{columnCount:21,rowCount:84}}}]});
  };
  try{
    const client=new Sheets({spreadsheetId:'fake-sheet',sheetName:'UHP Database',google:{client_email:'test@example.invalid',private_key:privateKey}});
    const out=await client.read();assert.equal(out.rows[0].row,3);assert.equal(out.rows[0].cells[0].value,'Callsign');
    assert.equal(calls.find(x=>x.u.searchParams.has('ranges')).u.searchParams.get('ranges'),"'UHP Database'!B3:H84");
    await client.update([{row:12,before:{name:'',username:'',activity:''},after:{name:'Alpha Example',username:'alpha',activity:'Active'}}]);
    const body=JSON.parse(calls.at(-1).body);assert.equal(body.valueInputOption,'RAW');assert.deepEqual(body.data.map(x=>x.range),["'UHP Database'!C12:D12","'UHP Database'!H12"]);
  }finally{globalThis.fetch=old;}
});
test('Discord member pagination reads all pages and rejects duplicate snapshots',async()=>{
  const old=globalThis.fetch;const members=Array.from({length:1000},(_,i)=>({user:{id:String(i+1)}}));
  let duplicate=false;
  globalThis.fetch=async(url)=>{const after=new URL(url).searchParams.get('after');return new Response(JSON.stringify(after==='0'?members:[{user:{id:duplicate?'1000':'1001'}}]),{status:200});};
  try{const d=new Discord('synthetic','guild');assert.equal((await d.members()).length,1001);duplicate=true;await assert.rejects(d.members(),/duplicate/);}finally{globalThis.fetch=old;}
});
