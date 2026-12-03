import {NextResponse,type NextRequest} from 'next/server';
import {getDb} from './server/db.ts';
import {apiAccess,hasReadSideEffects,takeRequestSlot} from './server/requestSecurity.ts';

const messages:Record<number,string>={
  401:'Administrator sign-in required.',403:'Request origin or action is not allowed.',503:'Administrator access is unavailable.',
};

export function middleware(request:NextRequest){
  const access=apiAccess(request,{
    PARLAY_ADMIN_PASSWORD:process.env.PARLAY_ADMIN_PASSWORD,PARLAY_PUBLIC_ORIGIN:process.env.PARLAY_PUBLIC_ORIGIN,
    PARLAY_LOOPBACK_PROXY:process.env.PARLAY_LOOPBACK_PROXY,
    PARLAY_TUNNEL_BACKEND_ORIGIN:process.env.PARLAY_TUNNEL_BACKEND_ORIGIN,
  });
  if(access.public)return NextResponse.next();
  const headers:Record<string,string>={'Cache-Control':'no-store','Vary':'Authorization'};
  if(access.status!==200){
    if(access.status===401&&request.nextUrl.pathname==='/api/admin')headers['WWW-Authenticate']='Basic realm="Sports Parlay Lab", charset="UTF-8"';
    return NextResponse.json({error:messages[access.status]},{status:access.status,headers});
  }
  try{
    const read=['GET','HEAD'].includes(request.method)&&!hasReadSideEffects(request.nextUrl);
    const retry=takeRequestSlot(getDb(),read?'admin:read':'admin:write',read?240:90,60_000);
    if(retry!==null)return NextResponse.json({error:'Request limit reached.'},{status:429,headers:{...headers,'Retry-After':String(retry)}});
  }catch{
    return NextResponse.json({error:'Request protection is unavailable.'},{status:503,headers});
  }
  const response=NextResponse.next();
  for(const [key,value] of Object.entries(headers))response.headers.set(key,value);
  return response;
}

export const config={matcher:'/api/:path*',runtime:'nodejs'};
