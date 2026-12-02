import {createHash,timingSafeEqual} from 'node:crypto';
import type Database from 'better-sqlite3';

type Db=Database.Database;
type Env={PARLAY_ADMIN_PASSWORD?:string;PARLAY_PUBLIC_ORIGIN?:string};
const digest=(value:string)=>createHash('sha256').update(value).digest();
const loopback=new Set(['localhost','127.0.0.1','[::1]']);
export const ACTION_HEADER='x-parlay-action';

export function hasReadSideEffects(url:URL){
  const path=url.pathname.toLowerCase().replace(/\/+$/,'');
  return path==='/api/tickets'||path==='/api/historical'||
    path==='/api/first-quarter'&&url.searchParams.get('status')!=='1'&&url.searchParams.get('catalog')!=='1'&&url.searchParams.get('provider')!=='fanduel';
}

export function apiAccess(request:Request,env:Env,allowPublic=true) {
  const url=new URL(request.url);
  const path=url.pathname.toLowerCase().replace(/\/+$/,'');
  const read=['GET','HEAD'].includes(request.method);
  if(allowPublic&&read&&['/api/health','/api/sports','/api/sports/odds'].includes(path))return {public:true,status:200};
  const password=env.PARLAY_ADMIN_PASSWORD;
  if(!password||password.length<24)return {public:false,status:503};
  const site=env.PARLAY_PUBLIC_ORIGIN;
  let expectedOrigin=url.origin;
  if(site){
    try{
      const configured=new URL(site);
      if(configured.origin!==site||configured.protocol!=='https:')return {public:false,status:503};
      if(url.protocol!=='https:')return {public:false,status:403};
      expectedOrigin=configured.origin;
    }catch{return {public:false,status:503};}
  }else{
    if(!loopback.has(url.hostname))return {public:false,status:503};
    // Next may normalize loopback URLs to localhost internally even when the browser uses 127.0.0.1.
    const host=request.headers.get('host');
    if(host){
      try{
        const local=new URL(`${url.protocol}//${host}`);
        if(local.host!==host.toLowerCase()||!loopback.has(local.hostname))return {public:false,status:503};
        expectedOrigin=local.origin;
      }catch{return {public:false,status:503};}
    }
  }
  const origin=request.headers.get('origin'),fetchSite=request.headers.get('sec-fetch-site');
  const signIn=path==='/api/admin'&&read;
  if((origin&&origin!==expectedOrigin)||(!signIn&&fetchSite&&!['same-origin','none'].includes(fetchSite))||
      (!read&&fetchSite&&origin!==expectedOrigin))return {public:false,status:403};
  const header=request.headers.get('authorization')??'';
  const basic=`Basic ${Buffer.from('admin:'+password,'utf8').toString('base64')}`;
  const bearer=header.startsWith('Bearer ');
  const expected=bearer?`Bearer ${password}`:basic;
  if(header.length>8192||!timingSafeEqual(digest(header),digest(expected)))return {public:false,status:401};
  if(!bearer&&request.headers.get(ACTION_HEADER)!=='1'&&
      (read?hasReadSideEffects(url):origin!==expectedOrigin))return {public:false,status:403};
  return {public:false,status:200};
}

/** An immediate SQLite update shares fixed-window limits across workers and restarts. */
export function takeRequestSlot(db:Db,bucket:string,limit:number,windowMs:number,now=Date.now()) {
  const start=Math.floor(now/windowMs)*windowMs;
  const row=db.prepare(`INSERT INTO request_limits(bucket,window_start,used) VALUES(?,?,1)
    ON CONFLICT(bucket) DO UPDATE SET window_start=excluded.window_start,
    used=CASE WHEN request_limits.window_start=excluded.window_start THEN request_limits.used+1 ELSE 1 END
    WHERE request_limits.window_start<excluded.window_start
      OR (request_limits.window_start=excluded.window_start AND request_limits.used<?)
    RETURNING used`).get(bucket,start,limit);
  return row?null:Math.max(1,Math.ceil((start+windowMs-now)/1000));
}
