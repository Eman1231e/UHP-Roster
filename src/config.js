import { loadEnvFile } from 'node:process';
import path from 'node:path';
export const RANKS = ['Colonel','Lieutenant Colonel','Chief','Deputy Chief','Captain','First Lieutenant','Second Lieutenant','Staff Sergeant','Sergeant','Corporal','Senior Trooper','Trooper First Class','Trooper'];
export const DIVISIONS = ['Training & Instruction','Traffic Enforcement','Special Response Team','Office of Professional Standards'];
export const norm = v => String(v ?? '').trim().replace(/\s+/g,' ').toLowerCase();
export const rankOf = v => RANKS.find(r => norm(r) === norm(v)) ?? null;
export function divisionOf(v) {
  const n = norm(v);
  if (['traffic enforcment','traffic enforcement'].includes(n)) return DIVISIONS[1];
  if (['special reponse team','special response team'].includes(n)) return DIVISIONS[2];
  if (['office of professional','office of professional standards','ops'].includes(n)) return DIVISIONS[3];
  return DIVISIONS.find(d => norm(d) === n) ?? null;
}
export const isLT = r => ['First Lieutenant','Second Lieutenant'].includes(r);
export const isId = v => /^\d{17,20}$/.test(String(v ?? ''));
function requireId(env,k) { if (!isId(env[k])) throw Error('Set a valid '+k); return env[k]; }
function ids(v) { const a=String(v??'').split(',').map(x=>x.trim()).filter(Boolean); if(a.some(x=>!isId(x))) throw Error('Invalid role ID list'); return a; }
function mapping(env,key,required=[]) {
  let m; try { m=JSON.parse(env[key]||'{}'); } catch { throw Error(key+' must be JSON'); }
  if (!m || typeof m!=='object'||Array.isArray(m)) throw Error(key+' must be an object');
  if(required.some(k=>!isId(m[k]))||Object.values(m).some(x=>!isId(x))||new Set(Object.values(m)).size!==Object.values(m).length) throw Error('Missing, invalid, or duplicate role IDs in '+key);
  if(required.length && Object.keys(m).some(k=>!required.includes(k))) throw Error('Unknown label in '+key);
  return m;
}
function integer(env,k,d,min,max) { const x=Number(env[k]??d); if(!Number.isInteger(x)||x<min||x>max) throw Error('Invalid '+k);return x; }
export function readEnv() { try {loadEnvFile();} catch(e) {if(e.code!=='ENOENT') throw e;} return process.env; }
export function config(env=readEnv()) {
  const dryRun=env.DRY_RUN!=='false';
  if(!env.DISCORD_TOKEN) throw Error('Set DISCORD_TOKEN');
  if(!/^[\w-]{20,}$/.test(env.SPREADSHEET_ID??'')) throw Error('Set SPREADSHEET_ID');
  let google; try {google=JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON||'{}');}catch{throw Error('Invalid GOOGLE_SERVICE_ACCOUNT_JSON');}
  if(!google.client_email||!google.private_key) throw Error('Set Google service account JSON');
  const nicknameFormat=env.NICKNAME_FORMAT||'{callsign} | {initial} {last}';
  if(!nicknameFormat.includes('{callsign}')||/\{(?!callsign\}|initial\}|last\}|full\})/.test(nicknameFormat)) throw Error('Invalid NICKNAME_FORMAT');
  const c={
    token:env.DISCORD_TOKEN,guildId:requireId(env,'GUILD_ID'),memberRole:requireId(env,'UHP_MEMBER_ROLE_ID'),
    requestChannel:requireId(env,'ROSTER_REQUEST_CHANNEL_ID'),templateId:requireId(env,'PROTECTED_TEMPLATE_MESSAGE_ID'),
    spreadsheetId:env.SPREADSHEET_ID,sheetName:env.SHEET_NAME||'UHP Database',google,
    rankRoles:mapping(env,'RANK_ROLE_MAP',RANKS),divisionRoles:mapping(env,'DIVISION_ROLE_MAP',DIVISIONS),
    activityRoles:mapping(env,'ACTIVITY_ROLE_MAP'),exitRoles:ids(env.EXIT_ROLE_IDS),staffRoles:ids(env.REQUEST_STAFF_ROLE_IDS),
    dryRun,deleteRequests:env.DELETE_PROCESSED_REQUESTS!=='false',
    dataDir:path.resolve(env.DATA_DIR||'data'),interval:integer(env,'INTERVAL_SECONDS',60,30,3600)*1000,
    exitConfirm:integer(env,'EXIT_CONFIRM_CYCLES',2,2,10),maxRemovals:integer(env,'MAX_REMOVALS_PER_CYCLE',2,1,50),
    maxChanges:integer(env,'MAX_ROW_CHANGES',20,1,150),maxMessages:integer(env,'MAX_CHANNEL_MESSAGES',1000,100,5000),
    nicknameFormat
  };
  const exclusive=[c.memberRole,...Object.values(c.rankRoles),...Object.values(c.divisionRoles),...Object.values(c.activityRoles),...c.exitRoles];
  if(new Set(exclusive).size!==exclusive.length) throw Error('Membership, rank, division, activity and exit role IDs must be distinct');
  return c;
}
