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
const deny=(retry:number)=>Response.json({error:'Provider requests are paused by the local quota policy.'},
  {status:429,headers:{'Retry-After':String(retry),'Cache-Control':'no-store'}});

/** Reserve a request before calling the upstream, including pagination, retries and collector calls. */
export function meteredFetch(db:Database.Database,provider:Provider,key:string,f:typeof fetch=fetch,clock:()=>number=Date.now):typeof fetch {
  const config=providers[provider];
  const scope=provider+':'+createHash('sha256').update(key).digest('hex').slice(0,24);
  return async(input,init)=>{
    const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
    if(url.origin!==`https://${config.host}`||url.username||url.password)throw new Error('Unexpected provider destination.');
    const rawLimit=process.env[config.env];
    const limit=rawLimit===undefined?config.limit:/^\d{1,5}$/.test(rawLimit)?Number(rawLimit):0;
    if(process.env.PARLAY_CACHE_ONLY==='1'||limit===0)return deny(3600);
    const now=clock();
    const retry=db.transaction(()=>{
      const pause=db.prepare('SELECT until_ms FROM provider_cooldowns WHERE provider=?').get(scope) as {until_ms:number}|undefined;
      if(pause&&pause.until_ms>now)return Math.ceil((pause.until_ms-now)/1000);
      return takeRequestSlot(db,'provider:'+scope,limit,day,now);
    }).immediate();
    if(retry!==null)return deny(retry);
    const response=await f(input,{...init,redirect:'error'});
    const remaining=response.headers.get(config.remaining);
    if(response.status===429||remaining!==null&&/^0(?:\.0+)?$/.test(remaining)){
      const retryAfter=response.headers.get('retry-after');
      const reset=response.headers.get('x-daily-reset');
      const retryAt=retryAfter&&/^\d+$/.test(retryAfter)?now+1000*Number(retryAfter):Date.parse(retryAfter??'');
      const resetAt=reset&&/^\d+$/.test(reset)?Number(reset)*1000:Date.parse(reset??'');
      const until=Math.max(now+(remaining!==null&&/^0(?:\.0+)?$/.test(remaining)?3600_000:60_000),
        Number.isSafeInteger(retryAt)?retryAt:0,Number.isSafeInteger(resetAt)?resetAt:0);
      db.prepare('INSERT INTO provider_cooldowns(provider,until_ms) VALUES(?,?) ON CONFLICT(provider) DO UPDATE SET until_ms=MAX(until_ms,excluded.until_ms)').run(scope,until);
    }
    return response;
  };
}
