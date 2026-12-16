import {oddsCacheOnly} from '../src/server/providerMode.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {SCHEMA} from '../src/server/db.ts';
import {apiAccess,takeRequestSlot} from '../src/server/requestSecurity.ts';
import {meteredFetch,providerBudget,setPropLineDailyLimit} from '../src/server/providerQuota.ts';

const password='simulated-test-administrator-secret';
const auth='Basic '+Buffer.from('admin:'+password).toString('base64');
const env={PARLAY_ADMIN_PASSWORD:password};
const access=(path:string,method='POST',headers:HeadersInit={},configuration=env)=>
  apiAccess(new Request('http://localhost:3100'+path,{method,headers}),configuration).status;

test('administrator authentication fails closed and public reads stay cache-only',()=>{
  for(const path of ['/api/sports/odds','/api/sports/paper','/api/sports/practice','/api/paper','/api/saved','/api/pick6-batch','/api/research-options','/api/markets']){
    assert.equal(access(path),401);
    assert.equal(access(path,'POST',{Authorization:'Basic invalid'}),401);
    assert.equal(access(path,'POST',{Authorization:auth,'X-Parlay-Action':'1'}),200);
    assert.equal(access(path,'POST',{Authorization:auth},{PARLAY_ADMIN_PASSWORD:''}),503);
  }
  assert.equal(access('/api/sports/odds','GET'),200);
  assert.equal(access('/api/health','GET'),200);
  assert.equal(access('/api/sports/paper','GET'),401);
  assert.equal(access('/api/sports/practice','GET'),401);
  assert.equal(access('/api/first-quarter?refresh=1','GET'),401);
  assert.equal(access('/api/tickets','GET'),401);
  assert.equal(access('/api/tickets','GET',{Authorization:auth}),403);
  assert.equal(access('/api/first-quarter?status=0','GET',{Authorization:auth}),403);
  assert.equal(access('/api/historical','GET',{Authorization:auth,'X-Parlay-Action':'1'}),200);
});

test('browser cross-origin requests fail even with valid administrator credentials',()=>{
  const rejectedHeaders:Record<string,string>[]=[
    {origin:'https://elsewhere.example'},
    {origin:'null'},
    {'sec-fetch-site':'cross-site'},
    {'sec-fetch-site':'same-site',origin:'http://localhost:3100'},
    {'sec-fetch-site':'same-origin'},
  ];
  for(const headers of rejectedHeaders)assert.equal(access('/api/sports/paper','POST',{...headers,Authorization:auth}),403);
  assert.equal(access('/api/sports/paper','POST',{Authorization:auth,Origin:'http://localhost:3100','Sec-Fetch-Site':'same-origin'}),200);
  assert.equal(access('/api/sports/paper','POST',{Authorization:auth,Host:'127.0.0.1:3100',Origin:'http://127.0.0.1:3100','Sec-Fetch-Site':'same-origin'}),200);
  assert.equal(access('/api/sports/paper','POST',{Authorization:auth,Host:'evil.example',Origin:'http://evil.example'}),503);
  assert.equal(access('/api/sports/paper','POST',{Authorization:auth}),403);
  assert.equal(access('/api/sports/paper','POST',{Authorization:'Bearer '+password}),200);
  assert.equal(access('/api/tickets','GET',{Authorization:auth,'Sec-Fetch-Site':'cross-site'}),403);
  const hosted=new Request('https://app.example/api/sports/paper',{method:'POST',headers:{Authorization:auth,Origin:'https://app.example'}});
  assert.equal(apiAccess(hosted,env).status,503);
  assert.equal(apiAccess(hosted,{...env,PARLAY_PUBLIC_ORIGIN:'https://app.example'}).status,200);
});

test('rate limits are shared, atomic and recover at the next window',()=>{
  const db=new Database(':memory:');
  db.exec(SCHEMA);
  try{
    assert.equal(takeRequestSlot(db,'admin:write',2,60_000,1000),null);
    assert.equal(takeRequestSlot(db,'admin:write',2,60_000,1050),null);
    assert.equal(takeRequestSlot(db,'admin:write',2,60_000,2000),58);
    assert.equal(takeRequestSlot(db,'admin:read',2,60_000,2000),null);
    assert.equal(takeRequestSlot(db,'admin:write',2,60_000,60_000),null);
  }finally{db.close();}
});

test('a loopback TLS-terminating proxy uses only the configured HTTPS browser origin',()=>{
  const origin='https://private-tunnel.example';
  const proxy={...env,PARLAY_PUBLIC_ORIGIN:origin,PARLAY_LOOPBACK_PROXY:'1'};
  const request=(headers:HeadersInit)=>new Request('http://127.0.0.1:3100/api/sports/paper',{method:'POST',headers});
  const trusted={Authorization:auth,Origin:origin,'Sec-Fetch-Site':'same-origin'};
  assert.equal(apiAccess(request(trusted),proxy).status,200);
  assert.equal(apiAccess(request(trusted),{...proxy,PARLAY_LOOPBACK_PROXY:'0'}).status,403);
  assert.equal(apiAccess(new Request('http://192.0.2.1/api/sports/paper',{method:'POST',headers:trusted}),proxy).status,403);
  assert.equal(apiAccess(request({...trusted,Authorization:''}),proxy).status,401);
  assert.equal(apiAccess(request({...trusted,Origin:'null'}),proxy).status,403);
  assert.equal(apiAccess(request({...trusted,Origin:'http://127.0.0.1:3100'}),proxy).status,403);
  assert.equal(apiAccess(request({...trusted,'Sec-Fetch-Site':'cross-site'}),proxy).status,403);
  assert.equal(apiAccess(request({Authorization:auth,'Sec-Fetch-Site':'same-origin'}),proxy).status,403);
});

test('a rewritten Dev Tunnel Origin requires the exact forwarding tuple, browser CSRF signals and valid authentication',()=>{
  const site='https://private-tunnel.example';
  const backend='http://localhost:3100';
  const proxy={...env,PARLAY_PUBLIC_ORIGIN:site,PARLAY_LOOPBACK_PROXY:'1',PARLAY_TUNNEL_BACKEND_ORIGIN:backend};
  const valid={
    Authorization:auth,Host:'localhost:3100',Origin:backend,'X-Forwarded-Host':'private-tunnel.example',
    'X-Forwarded-Proto':'https','Sec-Fetch-Site':'same-origin','X-Parlay-Action':'1',
  };
  const status=(headers:HeadersInit,path='/api/sports/practice')=>apiAccess(new Request(site+path,{method:'POST',headers}),proxy).status;
  assert.equal(status(valid),200);
  assert.equal(status({...valid,Authorization:''}),401);
  assert.equal(status(valid,'/api/sports/paper'),403);
  for(const [name,value] of [
    ['Host','localhost:9999'],['Origin','null'],['Origin','http://localhost:9999'],['Origin','https://elsewhere.example'],
    ['X-Forwarded-Host','other-tunnel.example'],['X-Forwarded-Host','private-tunnel.example, other-tunnel.example'],
    ['X-Forwarded-Proto','http'],['Sec-Fetch-Site','same-site'],['Sec-Fetch-Site','cross-site'],['Sec-Fetch-Site',''],
    ['X-Parlay-Action',''],
  ])assert.equal(status({...valid,[name]:value}),403,name);
});

test('provider egress honors local quotas, upstream exhaustion and cache-only mode without paid requests',async()=>{
  const db=new Database(':memory:');db.exec(SCHEMA);
  const original=[process.env.PARLAY_PROPLINE_DAILY_LIMIT,process.env.PARLAY_CACHE_ONLY];
  const url='https://api.prop-line.com/v1/sports/football_nfl/odds';
  let now=3600_000,calls=0;
  const mock:typeof fetch=async(_,init)=>{
    assert.equal(init?.redirect,'error');
    calls++;
    return new Response(null,{status:200,headers:{'x-daily-remaining':calls===1?'4':'0','x-daily-reset':'86400'}});
  };
  try{
    process.env.PARLAY_PROPLINE_DAILY_LIMIT='1';
    process.env.PARLAY_CACHE_ONLY='0';
    const paid=meteredFetch(db,'propline','fixture-key',mock,()=>now);
    await assert.rejects(()=>paid('https://example.invalid'),/destination/);
    assert.equal((await paid(url)).status,200);
    const denied=await paid(url);
    assert.equal(denied.status,429);
    assert.equal(denied.headers.get('x-parlay-quota-block'),'daily-limit');
    assert.deepEqual(providerBudget(db,'propline','fixture-key',now),
      {limit:1,remaining:0,resetAt:86_400_000,cooldownUntil:null});
    assert.equal(calls,1);
    process.env.PARLAY_PROPLINE_DAILY_LIMIT='5';
    assert.equal((await paid(url)).status,200);
    assert.equal((await paid(url)).status,429);
    assert.equal(calls,2);
    now=90_000_000;
    process.env.PARLAY_CACHE_ONLY='1';
    assert.equal((await paid(url)).status,429);
    assert.equal(calls,2);
  }finally{
    for(const [i,key] of ['PARLAY_PROPLINE_DAILY_LIMIT','PARLAY_CACHE_ONLY'].entries()){
      if(original[i]===undefined)delete process.env[key];else process.env[key]=original[i];
    }
    db.close();
  }
});

test('a PropLine burst limit with 983 upstream requests remaining does not block until midnight',async()=>{
  const db=new Database(':memory:');
  db.exec(SCHEMA);
  let now=3_600_000,calls=0;
  const url='https://api.prop-line.com/v1/sports/football_nfl/odds';
  const paid=meteredFetch(db,'propline','burst-fixture',async()=>{
    calls++;
    return new Response(null,{status:calls===1?429:200,headers:{
      'x-daily-remaining':'983','x-daily-reset':'86400','retry-after':'60',
    }});
  },()=>now);
  try{
    assert.equal((await paid(url)).status,429);
    assert.equal((await paid(url)).headers.get('x-parlay-quota-block'),'cooldown');
    assert.equal(providerBudget(db,'propline','burst-fixture',now).cooldownUntil,now+60_000);
    now+=60_000;
    assert.equal((await paid(url)).status,200);
    assert.equal(calls,2);
  }finally{db.close();}
});

test('quota opens exactly at 5 p.m. Phoenix for a recorded midnight UTC daily reset',async()=>{
  const db=new Database(':memory:');
  db.exec(SCHEMA);
  const original=process.env.PARLAY_CACHE_ONLY;
  const reset=Date.parse('2026-12-06T00:00:00Z');
  let now=reset-60_000,calls=0;
  const fetcher=meteredFetch(db,'propline','fixture-reset',async()=>{
    calls++;
    return new Response(null,{headers:calls===1?{'x-daily-remaining':'0','x-daily-reset':String(reset/1000)}:{}});
  },()=>now);
  const url='https://api.prop-line.com/v1/sports/football_nfl/odds';
  try{
    process.env.PARLAY_CACHE_ONLY='0';
    assert.equal((await fetcher(url)).status,200);
    now=reset-1000;
    assert.equal((await fetcher(url)).headers.get('retry-after'),'1');
    assert.equal(calls,1);
    now=reset;
    assert.equal((await fetcher(url)).status,200);
    assert.equal(calls,2);
  }finally{
    if(original===undefined)delete process.env.PARLAY_CACHE_ONLY;else process.env.PARLAY_CACHE_ONLY=original;
    db.close();
  }
});

test('Railway enforces cache-only mode and blocks metered calls before reserving quota',async()=>{
  const db=new Database(':memory:');
  db.exec(SCHEMA);
  const railway=process.env.RAILWAY_ENVIRONMENT_ID;
  const cacheOnly=process.env.PARLAY_CACHE_ONLY;
  try{
    assert.equal(oddsCacheOnly({}),false);
    assert.equal(oddsCacheOnly({PARLAY_CACHE_ONLY:'1'}),true);
    assert.equal(oddsCacheOnly({PARLAY_CACHE_ONLY:'0',RAILWAY_ENVIRONMENT_ID:'railway-fixture'}),true);
    process.env.RAILWAY_ENVIRONMENT_ID='railway-fixture';
    process.env.PARLAY_CACHE_ONLY='0';
    const urls={propline:'https://api.prop-line.com/v1/sports/football_nfl/odds',
      odds:'https://api.the-odds-api.com/v4/sports/americanfootball_nfl/odds',
      fanduel:'https://fanduelapi.com/api/v1/props'} as const;
    for(const provider of ['propline','odds','fanduel'] as const){
      const request=meteredFetch(db,provider,'fixture-key',async()=>assert.fail('Railway must never reach the provider'));
      const response=await request(urls[provider]);
      assert.equal(response.headers.get('x-parlay-quota-block'),'disabled');
    }
    assert.deepEqual(db.prepare('SELECT COUNT(*) n FROM request_limits').get(),{n:0});
  }finally{
    if(railway===undefined)delete process.env.RAILWAY_ENVIRONMENT_ID;else process.env.RAILWAY_ENVIRONMENT_ID=railway;
    if(cacheOnly===undefined)delete process.env.PARLAY_CACHE_ONLY;else process.env.PARLAY_CACHE_ONLY=cacheOnly;
    db.close();
  }
});

test('an explicit PropLine refresh honors the saved cap and recorded upstream cooldown in cache-only mode',async()=>{
 const db=new Database(':memory:');
 db.exec(SCHEMA);
 const previous=process.env.PARLAY_CACHE_ONLY;
 process.env.PARLAY_CACHE_ONLY='1';
 const now=Date.parse('2026-12-06T12:00:00Z');
 let calls=0;
 const upstream:typeof fetch=async()=>{
   calls++;
   return Response.json({detail:{error:'burst_limit_exceeded'}},{status:429,headers:{'retry-after':'45'}});
 };
 try{
  const key='fixture-key',url='https://api.prop-line.com/v1/sports/football_nfl/odds';
  setPropLineDailyLimit(db,1,now);
  const automatic=meteredFetch(db,'propline',key,upstream,()=>now);
  const manual=meteredFetch(db,'propline',key,upstream,()=>now,true);
  assert.equal((await automatic(url)).headers.get('x-parlay-quota-block'),'disabled');
  assert.equal((await manual(url)).status,429);
  assert.equal(providerBudget(db,'propline',key,now).remaining,0);
  setPropLineDailyLimit(db,5,now);
  assert.equal(providerBudget(db,'propline',key,now).remaining,4);
  assert.equal((await manual(url)).headers.get('x-parlay-quota-block'),'cooldown');
  assert.equal(calls,1);
 }finally{
  if(previous===undefined)delete process.env.PARLAY_CACHE_ONLY;else process.env.PARLAY_CACHE_ONLY=previous;
  db.close();
 }
});


test('approved free results ceiling extends only documented NBA/MMA stats and keeps the zero stop and shared quota',async()=>{
 const db=new Database(':memory:');db.exec(SCHEMA);
 const previous=process.env.PARLAY_CACHE_ONLY;process.env.PARLAY_CACHE_ONLY='1';
 const now=Date.parse('2026-12-06T12:00:00Z');const key='fixture-only-key';
 const stats='https://api.prop-line.com/v1/sports/basketball_nba/events/100/stats';
 const odds='https://api.prop-line.com/v1/sports/basketball_nba/odds';
 let calls=0;
 const upstream:typeof fetch=async()=>{calls++;return Response.json({});};
 try{
   setPropLineDailyLimit(db,1,now);
   const allowed=meteredFetch(db,'propline',key,upstream,()=>now,true,100);
   for(let i=0;i<100;i++)assert.equal((await allowed(stats)).status,200);
   assert.equal((await allowed(stats)).headers.get('x-parlay-quota-block'),'daily-limit');
   assert.equal((await allowed(odds)).headers.get('x-parlay-quota-block'),'daily-limit');
   assert.equal((await allowed(stats+'?unexpected=true')).headers.get('x-parlay-quota-block'),'daily-limit');
   assert.equal(calls,100);
   setPropLineDailyLimit(db,0,now);
   assert.equal((await allowed(stats)).headers.get('x-parlay-quota-block'),'disabled');
 }finally{db.close();if(previous===undefined)delete process.env.PARLAY_CACHE_ONLY;else process.env.PARLAY_CACHE_ONLY=previous;}
});
