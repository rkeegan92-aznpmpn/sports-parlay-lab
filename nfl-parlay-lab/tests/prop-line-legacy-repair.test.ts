import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import Database from 'better-sqlite3';
import {SCHEMA} from '../src/server/db.ts';
import {auditLegacyPropLineHold,legacyPropLineAudit} from '../src/server/propLineLegacyRepair.ts';

test('incident repair archives a proven local hold and preserves genuine or ambiguous rate limits',()=>{
  const key='fixture-key';
  const id=createHash('sha256').update(key).digest('hex').slice(0,24);
  const at=Date.parse('2026-12-06T04:01:00.773Z'),reset=Date.parse('2026-12-07T00:00:00Z');
  const scope=`propline:${id}`;
  for(const scenario of ['local','metered-429','provider-code','missing-evidence','after-fix']){
    const db=new Database(':memory:');
    try{
      db.exec(SCHEMA);
      const occurred=scenario==='after-fix'?Date.parse('2026-12-06T04:31:00.773Z'):at;
      const put=(name:string,value:unknown)=>db.prepare('INSERT INTO cache VALUES(?,?,?)').run(name,JSON.stringify(value),occurred);
      const holdKey=`propline:cooldown:${id}`,failureKey=`propline:failure:${id}:FULL`;
      const code=scenario==='provider-code'?'daily_limit_exceeded':null;
      put(holdKey,{until:reset+773,status:429,code});
      put(failureKey,{at:occurred,status:429,code});
      if(scenario!=='missing-evidence')put(`propline:usage:${id}`,{limit:null,used:null,remaining:null,resetAt:null,observedAt:occurred});
      db.prepare('INSERT INTO request_limits VALUES(?,?,?)').run('provider:'+scope,reset-86400000,20);
      if(scenario==='metered-429')db.prepare('INSERT INTO provider_cooldowns VALUES(?,?)').run(scope,occurred+60000);
      auditLegacyPropLineHold(db,key,occurred+90000);
      auditLegacyPropLineHold(db,key,occurred+91000);
      assert.equal(legacyPropLineAudit(db,key)?.outcome,scenario==='local'?'repaired-local-quota':'retained-unverified');
      const exists=(name:string)=>!!db.prepare('SELECT value FROM cache WHERE key=?').get(name);
      assert.equal(exists(holdKey),scenario!=='local');
      assert.equal(exists(failureKey),scenario!=='local');
      assert.deepEqual(db.prepare('SELECT used FROM request_limits').get(),{used:20});
    }finally{db.close();}
  }
});
