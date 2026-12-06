import {createHash} from 'node:crypto';
import type Database from 'better-sqlite3';

const rolloutStart=Date.parse('2026-12-06T03:48:39Z');
const rolloutEnd=Date.parse('2026-12-06T04:29:55Z');
const reset=Date.parse('2026-12-07T00:00:00Z');
const expectedHold=reset+773;
const fingerprint=(key:string)=>createHash('sha256').update(key).digest('hex').slice(0,24);
const auditKey=(id:string)=>`propline:legacy-hold-audit:2026-12-06:${id}`;
type CacheRow={value:string;fetched_at:number};
type Summary={outcome:'repaired-local-quota'|'retained-unverified';writtenAt:number;upstreamCooldownRecorded:boolean};

export function legacyPropLineAudit(db:Database.Database,key:string):Summary|null{
  const row=db.prepare('SELECT value FROM cache WHERE key=?').get(auditKey(fingerprint(key))) as CacheRow|undefined;
  try{
    if(!row)return null;
    const {outcome,writtenAt,upstreamCooldownRecorded}=JSON.parse(row.value) as Summary;
    return {outcome,writtenAt,upstreamCooldownRecorded};
  }catch{return null;}
}

/** Scope the repair to the observed production hold and verified legacy deployment. */
export function auditLegacyPropLineHold(db:Database.Database,key:string,now=Date.now()){
  const id=fingerprint(key),scope=`propline:${id}`,holdKey=`propline:cooldown:${id}`;
  const select=db.prepare('SELECT value,fetched_at FROM cache WHERE key=?');
  const read=(name:string)=>select.get(name) as CacheRow|undefined;
  db.transaction(()=>{
    if(read(auditKey(id)))return;
    const hold=read(holdKey);
    if(!hold)return;
    try{
      const saved=JSON.parse(hold.value);
      if(saved?.until!==expectedHold)return;
      const at=hold.fetched_at;
      const usage=read(`propline:usage:${id}`);
      const quota=usage?JSON.parse(usage.value):null;
      const matchingFailures=['FULL','Q1'].flatMap(period=>{
        const name=`propline:failure:${id}:${period}`;
        const row=read(name);
        if(!row||row.fetched_at!==at)return [];
        const failure=JSON.parse(row.value);
        return failure?.at===at&&failure.status===429&&failure.code===null&&!failure.rateEvidence?[{name,row}]:[];
      });
      const upstream=db.prepare('SELECT until_ms FROM provider_cooldowns WHERE provider=?').get(scope);
      const counter=db.prepare('SELECT used FROM request_limits WHERE bucket=? AND window_start=?')
        .get('provider:'+scope,reset-86_400_000) as {used:number}|undefined;
      // Every genuine upstream 429 also wrote the independent cooldown row,
      // even with empty quota headers. A local rejection returned before that write.
      const matchesLocal=at>=rolloutStart&&at<rolloutEnd&&saved.status===429&&saved.code===null
        && at+Math.ceil((reset-at)/1000)*1000===saved.until
        && usage?.fetched_at===at&&quota?.observedAt===at
        && [quota?.limit,quota?.used,quota?.remaining,quota?.resetAt].every(value=>value===null)
        && matchingFailures.length===1&&counter?.used===20&&!upstream&&!read(`provider-rate:${scope}`);
      db.prepare('INSERT INTO cache(key,value,fetched_at) VALUES(?,?,?)').run(auditKey(id),JSON.stringify({
        outcome:matchesLocal?'repaired-local-quota':'retained-unverified',
        writtenAt:at,upstreamCooldownRecorded:!!upstream,hold,usage,failures:matchingFailures,localRequestsUsed:counter?.used??null,
      }),now);
      if(matchesLocal){
        const remove=db.prepare('DELETE FROM cache WHERE key=?');
        remove.run(holdKey);
        remove.run(matchingFailures[0].name);
      }
    }catch(error){
      // Malformed diagnostics are not grounds to remove a hold.
      if(error instanceof SyntaxError)return;
      throw error;
    }
  }).immediate();
}
