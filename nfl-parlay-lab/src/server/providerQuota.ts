import {oddsCacheOnly} from './providerMode.ts';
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
export function retryAfterTime(header: string | null, now: number): number | null {
  const at = header && /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header ?? '');
  return Number.isSafeInteger(at) && at >= now && at <= 8.64e15 ? at : null;
}

export function propLineRateLimit(headers: Headers, now: number, detail?: unknown) {
  const info = detail && typeof detail === 'object' ? detail as Record<string, unknown> : {};
  const code = info.error === 'daily_limit_exceeded' || info.error === 'burst_limit_exceeded' ? info.error : null;
  const remaining = headers.get('x-daily-remaining');
  const exhausted = code === 'daily_limit_exceeded' || remaining !== null && /^0(?:\.0+)?$/.test(remaining);
  const retryAfter = retryAfterTime(headers.get('retry-after'), now);
  const bodySeconds = info.retry_after_seconds;
  const bodyRetryAt = typeof bodySeconds === 'number' && Number.isSafeInteger(bodySeconds) && bodySeconds >= 0
    ? retryAfterTime(String(bodySeconds), now) : null;
  const resetAt = dailyResetTime(headers.get('x-daily-reset'));
  const deadlines = [retryAfter, bodyRetryAt, exhausted ? resetAt : null]
    .filter((at): at is number => at !== null && at >= now);
  const fallback = exhausted ? Math.floor(now / day) * day + day : now + 60_000;
  return {code, exhausted, retryAfter, bodyRetryAt, resetAt,
    retryAt: deadlines.length ? Math.max(now + 1000, ...deadlines) : fallback};
}
const scopeKey=(provider:Provider,key:string)=>provider+':'+createHash('sha256').update(key).digest('hex').slice(0,24);
const propLineLimitKey='settings:propline:daily-limit';
export const MAX_PROPLINE_DAILY_LIMIT=99999;
export function setPropLineDailyLimit(db:Database.Database,limit:number,now=Date.now()){
  if(!Number.isInteger(limit)||limit<0||limit>MAX_PROPLINE_DAILY_LIMIT)throw new RangeError('Invalid daily limit.');
  db.prepare('INSERT OR REPLACE INTO cache(key,value,fetched_at) VALUES(?,?,?)')
    .run(propLineLimitKey,String(limit),now);
}
const providerLimit=(db:Database.Database,provider:Provider)=>{
  const {env,limit}=providers[provider];
  const saved=provider==='propline'?db.prepare('SELECT value FROM cache WHERE key=?').get(propLineLimitKey) as {value:string}|undefined:undefined;
  const raw=saved?.value??process.env[env];
  return raw===undefined?limit:/^\d{1,5}$/.test(raw)?Number(raw):0;
};

export function lastPropLineRateLimit(db:Database.Database,key:string){
  const row=db.prepare('SELECT value FROM cache WHERE key=?')
    .get(`provider-rate:${scopeKey('propline',key)}`) as {value:string}|undefined;
  try{return row?JSON.parse(row.value) as ReturnType<typeof propLineRateLimit>&{observedAt:number;httpStatus:number}:null;}
  catch{return null;}
}

function cooldownUntil(db:Database.Database,provider:Provider,scope:string,now:number){
  const pause=db.prepare('SELECT until_ms FROM provider_cooldowns WHERE provider=?').get(scope) as {until_ms:number}|undefined;
  let until=pause?.until_ms??0;
  if(provider==='propline'){
    const legacy=db.prepare('SELECT value FROM cache WHERE key=?')
      .get(`propline:cooldown:${scope.slice('propline:'.length)}`) as {value:string}|undefined;
    try {
      const saved=legacy?JSON.parse(legacy.value)?.until:undefined;
      if(Number.isSafeInteger(saved))until=Math.max(until,saved);
    } catch {/* The independently stored cooldown still applies. */}
  }
  return until>now?until:null;
}

export function providerBudget(db:Database.Database,provider:Provider,key:string,now=Date.now()){
  const scope=scopeKey(provider,key);
  const start=Math.floor(now/day)*day;
  const counter=db.prepare('SELECT used FROM request_limits WHERE bucket=? AND window_start=?')
    .get('provider:'+scope,start) as {used:number}|undefined;
  const limit=providerLimit(db,provider);
  return {limit,remaining:Math.max(0,limit-(counter?.used??0)),resetAt:start+day,
    cooldownUntil:cooldownUntil(db,provider,scope,now)};
}

const deny=(retry:number,reason:string)=>Response.json({error:'Provider requests are paused by the local quota policy.'},
  {status:429,headers:{'Retry-After':String(retry),'Cache-Control':'no-store','X-Parlay-Quota-Block':reason}});

/** Reserve a request before calling the upstream, including pagination, retries and collector calls. */
export function meteredFetch(db:Database.Database,provider:Provider,key:string,f:typeof fetch=fetch,clock:()=>number=Date.now,manualPropLineRefresh=false,approvedStatsLimit?:number):typeof fetch {
  const config=providers[provider];
  const scope=scopeKey(provider,key);
  return async(input,init)=>{
    const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
    if(url.origin!==`https://${config.host}`||url.username||url.password)throw new Error('Unexpected provider destination.');
    if(oddsCacheOnly()&&!(provider==='propline'&&manualPropLineRefresh))return deny(3600,'disabled');
    const now=clock();
    const retry=db.transaction(()=>{
      const normalLimit=providerLimit(db,provider);
      // An explicit result-only allowance may increase the shared counter ceiling
      // for documented free raw NBA/MMA final-stat endpoints, never for odds.
      // Keep a zero configured global limit as a hard stop.
      const approvedRawStats=provider==='propline'&&manualPropLineRefresh&&
        /^\/v1\/sports\/(basketball_nba|mma_mixed_martial_arts)\/events\/\d+\/stats$/.test(url.pathname)&&!url.search&&
        Number.isSafeInteger(approvedStatsLimit)&&approvedStatsLimit!>0&&approvedStatsLimit!<=100;
      const limit=normalLimit>0&&approvedRawStats?Math.max(normalLimit,approvedStatsLimit!):normalLimit;
      if(limit===0)return deny(3600,'disabled');
      const until=cooldownUntil(db,provider,scope,now);
      if(until!==null)return deny(Math.ceil((until-now)/1000),'cooldown');
      const seconds=takeRequestSlot(db,'provider:'+scope,limit,day,now);
      return seconds===null?null:deny(seconds,'daily-limit');
    }).immediate();
    if(retry!==null)return retry;
    const response=await f(input,{...init,redirect:'error'});
    const remaining=response.headers.get(config.remaining);
    const exhausted=remaining!==null&&/^0(?:\.0+)?$/.test(remaining);
    if(response.status===429||exhausted){
      const retryAt=retryAfterTime(response.headers.get('retry-after'),now);
      const resetAt=exhausted?dailyResetTime(response.headers.get('x-daily-reset')):null;
      const deadlines=[retryAt,resetAt].filter((value):value is number=>value!==null&&Number.isSafeInteger(value)&&value>now);
      const rate=provider==='propline'?propLineRateLimit(response.headers,now,
        response.status===429?(await response.clone().json().catch(()=>null))?.detail:undefined):null;
      const until=rate?.retryAt??(deadlines.length?Math.max(now+1000,...deadlines):now+(exhausted?3600_000:60_000));
      db.transaction(()=>{
        db.prepare('INSERT INTO provider_cooldowns(provider,until_ms) VALUES(?,?) ON CONFLICT(provider) DO UPDATE SET until_ms=MAX(until_ms,excluded.until_ms)').run(scope,until);
        if(rate)db.prepare('INSERT OR REPLACE INTO cache(key,value,fetched_at) VALUES(?,?,?)')
          .run(`provider-rate:${scope}`,JSON.stringify({...rate,observedAt:now,httpStatus:response.status}),now);
      }).immediate();
    }
    return response;
  };
}
