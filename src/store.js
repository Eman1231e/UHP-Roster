import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { emptyState } from './roster.js';
export class Store {
  constructor(dir,dryRun){
    mkdirSync(dir,{recursive:true,mode:0o700});
    this.db=new DatabaseSync(path.join(dir,dryRun?'dry-run.sqlite':'roster.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY,at TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS lease (id INTEGER PRIMARY KEY CHECK (id=1),owner TEXT NOT NULL,expires INTEGER NOT NULL);`);
  }
  load(){const row=this.db.prepare("SELECT value FROM state WHERE key='roster'").get();return row?JSON.parse(row.value):emptyState();}
  save(s){this.db.prepare("INSERT INTO state VALUES ('roster',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(s));}
  audit(kind,body){return Number(this.db.prepare('INSERT INTO audit(at,kind,body) VALUES (?,?,?)').run(new Date().toISOString(),kind,JSON.stringify(body)).lastInsertRowid);}
  // Persist the plan plus complete before-values before attempting a live write.
  checkpoint(state,kind,body){
    this.db.exec('BEGIN IMMEDIATE');
    try{this.save(state);const id=this.audit(kind,body);this.db.exec('COMMIT');return id;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  acquire(owner,ttl=300000){
    const now=Date.now();
    this.db.prepare('INSERT INTO lease (id,owner,expires) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE lease.owner=excluded.owner OR lease.expires<?').run(owner,now+ttl,now);
    return this.db.prepare('SELECT owner FROM lease WHERE id=1').get()?.owner===owner;
  }
  release(owner){this.db.prepare('DELETE FROM lease WHERE id=1 AND owner=?').run(owner);}
  close(){this.db.close();}
}
