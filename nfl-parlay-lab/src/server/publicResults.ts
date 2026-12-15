import type Database from 'better-sqlite3';

type Stage='scoreboard'|'box score'|'fight card';
type Problem='timeout'|'network'|'invalid response'|'unsafe redirect'|'request budget reached'|'access denied'|'rate limited'|`HTTP ${number}`;
class ResultFailure extends Error {
  stage:Stage;
  problem:Problem;
  retry:boolean;
  constructor(stage:Stage,problem:Problem,retry=false){
    super(problem);this.stage=stage;this.problem=problem;this.retry=retry;
  }
}
export function explainResultFailure(sport:'NBA'|'UFC',error:unknown){
  const detail=error instanceof ResultFailure?error.stage+': '+error.problem:'result verification failed';
  // Never expose response bodies, headers, raw exception text or URLs.
  return 'ESPN '+sport+' '+detail+'. Unverified picks stay pending.';
}
function validBody(stage:Stage,body:unknown){
  if(!body||typeof body!=='object'||Array.isArray(body))return false;
  const value=body as Record<string,unknown>;
  if(stage==='scoreboard')return Array.isArray(value.events);
  if(stage==='box score')return !!value.header&&typeof value.header==='object';
  return !!value.event&&typeof value.event==='object'&&!!value.cards&&typeof value.cards==='object';
}
function allowed(url:URL){
  if(url.username||url.password||url.hash)return false;
  if(url.origin==='https://site.api.espn.com')return /^\/apis\/site\/v2\/sports\/(basketball\/nba\/(scoreboard|summary)|mma\/ufc\/scoreboard)\/?$/.test(url.pathname);
  return url.origin==='https://site.web.api.espn.com'&&/^\/apis\/common\/v3\/sports\/mma\/ufc\/fightcenter\/\d+\/?$/.test(url.pathname);
}

async function readResult(f:typeof fetch,url:string,stage:Stage,ms:number){
  const signal=AbortSignal.timeout(ms);
  try{
    const source=new URL(url);
    if(!allowed(source))throw new ResultFailure(stage,'unsafe redirect');
    let next=source;
    for(let hop=0;hop<=1;hop++){
      const response=await f(next.href,{cache:'no-store',redirect:'manual',signal,credentials:'omit',
        headers:{Accept:'application/json','Accept-Encoding':'identity','User-Agent':'SportsParlayLab/1.0 (public sports results)'}});
      if([301,302,303,307,308].includes(response.status)){
        const location=response.headers.get('location');
        await response.body?.cancel().catch(()=>{});
        if(!location||hop)throw new ResultFailure(stage,'unsafe redirect');
        const target=new URL(location,next);
        if(!allowed(target)||target.origin!==source.origin||target.pathname.replace(/\/$/,'')!==source.pathname.replace(/\/$/,'')||
          [...source.searchParams].some(([k,v])=>target.searchParams.getAll(k).length!==1||target.searchParams.get(k)!==v))throw new ResultFailure(stage,'unsafe redirect');
        next=target;continue;
      }
      if(!response.ok){
        const status=response.status;
        await response.body?.cancel().catch(()=>{});
        if(status===401||status===403)throw new ResultFailure(stage,'access denied');
        if(status===429)throw new ResultFailure(stage,'rate limited');
        throw new ResultFailure(stage,`HTTP ${status}`,[408,500,502,503,504].includes(status)&&!response.headers.has('retry-after'));
      }
      const body:unknown=await response.json();
      if(!validBody(stage,body))throw new ResultFailure(stage,'invalid response',true);
      return body;
    }
    throw new ResultFailure(stage,'unsafe redirect');
  }catch(error){
    if(error instanceof ResultFailure)throw error;
    if(signal.aborted||error instanceof Error&&['TimeoutError','AbortError'].includes(error.name))throw new ResultFailure(stage,'timeout',true);
    if(error instanceof SyntaxError)throw new ResultFailure(stage,'invalid response',true);
    throw new ResultFailure(stage,'network',true);
  }
}

/** One request per resource per check, with a single bounded retry for transient failures.
 * The cache is an optimization: a failed cache write must not discard a verified response.
 * Validators in espnNba/espnMma still require final state and an exact match.
 */
export function publicResultLoader(db:Database.Database,f:typeof fetch,now:number){
  const requests=new Map<string,Promise<unknown>>();
  let deadline=0;
  return (cacheKey:string,url:string,ttl:number)=>{
    const prior=requests.get(cacheKey);
    if(prior)return prior;
    const stage:Stage=url.includes('/scoreboard?')?'scoreboard':url.includes('/fightcenter/')?'fight card':'box score';
    const request=(async()=>{
      try{
        const row=db.prepare('SELECT value,fetched_at FROM cache WHERE key=?').get(cacheKey) as {value:string;fetched_at:number}|undefined;
        if(row&&row.fetched_at<=now&&now-row.fetched_at<ttl){
          const body:unknown=JSON.parse(row.value);
          if(validBody(stage,body))return body;
        }
      }catch{/* Missing or damaged cache; request a fresh public result. */}
      if(!deadline)deadline=Date.now()+24_000;
      let body:unknown;
      for(let attempt=0;attempt<2;attempt++){
        const remaining=deadline-Date.now();
        if(remaining<250)throw new ResultFailure(stage,'request budget reached');
        try{
          body=await readResult(f,url,stage,Math.min(remaining,6000));
          break;
        }catch(error){
          if(attempt||!(error instanceof ResultFailure)||!error.retry)throw error;
          await new Promise(resolve=>setTimeout(resolve,200));
        }
      }
      try{
        db.prepare('INSERT INTO cache(key,value,fetched_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,fetched_at=excluded.fetched_at WHERE excluded.fetched_at>=cache.fetched_at').run(cacheKey,JSON.stringify(body),now);
      }catch{console.warn('[paper results] public cache write unavailable');}
      return body;
    })();
    requests.set(cacheKey,request);
    return request;
  };
}
