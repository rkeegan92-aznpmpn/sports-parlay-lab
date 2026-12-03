import { NextResponse } from 'next/server';
import { getDb } from '@/server/db.ts';
import { liveHealth } from '@/server/liveHealth.ts';
import {apiAccess} from '@/server/requestSecurity.ts';
export const dynamic = 'force-dynamic';
let lastStorageFailure: string | undefined;
export async function GET(request:Request) {
  try {
    const db=getDb();
    const access=apiAccess(request,{PARLAY_ADMIN_PASSWORD:process.env.PARLAY_ADMIN_PASSWORD,PARLAY_PUBLIC_ORIGIN:process.env.PARLAY_PUBLIC_ORIGIN},false);
    db.prepare('SELECT 1').get();
    lastStorageFailure=undefined;
    return NextResponse.json(access.status===200?liveHealth(db):{database:'ready',service:'sports-parlay-lab'}, { headers: { 'Cache-Control': 'no-store','Vary':'Authorization' } });
  } catch (error) {
    const code=error instanceof Error&&'code' in error?String(error.code):'';
    const reason=/^(SQLITE_[A-Z_]+|EACCES|EPERM|ENOENT|ENOTDIR|EROFS)$/.test(code)?code:
      error instanceof Error&&error.message.startsWith('Persistent storage requires')?'INVALID_PERSISTENT_DB_PATH':'INITIALIZATION_FAILED';
    if(lastStorageFailure!==reason){
      console.error(`[health] Database initialization failed (${reason}). Check the runtime volume mount, DB_PATH, and write permissions.`);
      lastStorageFailure=reason;
    }
    return NextResponse.json({ database: 'unavailable', error: 'Database unavailable. Check disk mount, DB_PATH, and write permissions.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
