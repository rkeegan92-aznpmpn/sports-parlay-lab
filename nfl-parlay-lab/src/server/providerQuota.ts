import {createHash} from 'node:crypto';
import type Database from 'better-sqlite3';
import {takeRequestSlot} from './requestSecurity.ts';

const day=86_400_000;
const providers={
  propline:{host:'api.prop-line.com',limit:100,env:'PARLAY_PROPLINE_DAILY_LIMIT',remaining:'x-daily-remaining'},
  fanduel:{host:'fanduelapi.com',limit:30,env:'PARLAY_FANDUEL_DAILY_LIMIT',remaining:'x-requests-remaining'},
  odds:{host:'api.the-odds-api.com',limit:20,env:'PARLAY_ODDS_DAILY_LIMIT',remaining:'x-requests-remaining'},
} as const;
type Provider=keyof typeof providers;
export function dailyResetTime(header: string | null): number | null {
  const timestamp = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header ?? '');
  return Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= 8.64e15 ? timestamp : null;
}
const scopeKey=(provider:Provider,key:string)=>provider+':'+createHash('sha256').update(key).digest('hex').slice(0,24);
const providerLimit=(provider:Provider)=>{
  const {env,limit}=providers[provider];
  const raw=process.env[env];
  return raw===undefined?limit:/^\d{1,5}$/.test(raw)?Number(raw):0;
};

export function providerBudget(db:Database.Database,provider:Provider,key:string,now=Date.now()){
  const scope=scopeKey(provider,key);
  const start=Math.floor(now/day)*day;
  const counter=db.prepare('SELECT used FROM request_limits WHERE bucket=? AND window_start=?')
    .get('provider:'+scope,start) as {used:number}|undefined;
  const pause=db.prepare('SELECT until_ms FROM provider_cooldowns WHERE provider=?').get(scope) as {until_ms:number}|undefined;
  const limit=providerLimit(provider);
  return {limit,remaining:Math.max(0,limit-(counter?.used??0)),resetAt:start+day,
    cooldownUntil:pause&&pause.until_ms>now?pause.until_ms:null};
}

const deny=(retry:number,reason:string)=>Response.json({error:'Provider requests are paused by the local quota policy.'},
  {status:429,headers:{'Retry-After':String(retry),'Cache-Control':'no-store','X-Parlay-Quota-Block':reason}});

/** Reserve a request before calling the upstream, including pagination, retries and collector calls. */
export function meteredFetch(db:Database.Database,provider:Provider,key:string,f:typeof fetch=fetch,clock:()=>number=Date.now):typeof fetch {
  const config=providers[provider];
  const scope=scopeKey(provider,key);
  return async(input,init)=>{
    const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
    if(url.origin!==`https://${config.host}`||url.username||url.password)throw new Error('Unexpected provider destination.');
    const limit=providerLimit(provider);
    if(process.env.PARLAY_CACHE_ONLY==='1'||limit===0)return deny(3600,'disabled');
    const now=clock();
    const retry=db.transaction(()=>{
      const pause=db.prepare('SELECT until_ms FROM provider_cooldowns WHERE provider=?').get(scope) as {until_ms:number}|undefined;
      if(pause&&pause.until_ms>now)return deny(Math.ceil((pause.until_ms-now)/1000),'cooldown');
      const seconds=takeRequestSlot(db,'provider:'+scope,limit,day,now);
      return seconds===null?null:deny(seconds,'daily-limit');
    }).immediate();
    if(retry!==null)return retry;
    const response=await f(input,{...init,redirect:'error'});
    const remaining=response.headers.get(config.remaining);
    const exhausted=remaining!==null&&/^0(?:\.0+)?$/.test(remaining);
    if(response.status===429||exhausted){
      const retryAfter=response.headers.get('retry-after');
      const retryAt=retryAfter&&/^\d+$/.test(retryAfter)?now+1000*Number(retryAfter):Date.parse(retryAfter??'');
      const resetAt=exhausted?dailyResetTime(response.headers.get('x-daily-reset')):null;
      const deadlines=[retryAt,resetAt].filter((value):value is number=>value!==null&&Number.isSafeInteger(value)&&value>now);
      const until=deadlines.length?Math.max(...deadlines):now+(exhausted?3600_000:60_000);
      db.prepare('INSERT INTO provider_cooldowns(provider,until_ms) VALUES(?,?) ON CONFLICT(provider) DO UPDATE SET until_ms=MAX(until_ms,excluded.until_ms)').run(scope,until);
    }
    return response;
  };
}
