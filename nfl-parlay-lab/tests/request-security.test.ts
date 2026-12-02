import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {SCHEMA} from '../src/server/db.ts';
import {apiAccess,takeRequestSlot} from '../src/server/requestSecurity.ts';
import {meteredFetch} from '../src/server/providerQuota.ts';

const password='simulated-test-administrator-secret';
const auth='Basic '+Buffer.from('admin:'+password).toString('base64');
const env={PARLAY_ADMIN_PASSWORD:password};
const access=(path:string,method='POST',headers:HeadersInit={},configuration=env)=>
  apiAccess(new Request('http://localhost:3100'+path,{method,headers}),configuration).status;

test('administrator authentication fails closed and public reads stay cache-only',()=>{
  for(const path of ['/api/sports/odds','/api/sports/paper','/api/paper','/api/saved','/api/pick6-batch','/api/research-options','/api/markets']){
    assert.equal(access(path),401);
    assert.equal(access(path,'POST',{Authorization:'Basic invalid'}),401);
    assert.equal(access(path,'POST',{Authorization:auth,'X-Parlay-Action':'1'}),200);
    assert.equal(access(path,'POST',{Authorization:auth},{PARLAY_ADMIN_PASSWORD:''}),503);
  }
  assert.equal(access('/api/sports/odds','GET'),200);
  assert.equal(access('/api/health','GET'),200);
  assert.equal(access('/api/sports/paper','GET'),401);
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
    assert.equal((await paid(url)).status,429);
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
