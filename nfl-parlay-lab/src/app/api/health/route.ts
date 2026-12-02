import { NextResponse } from 'next/server';
import { getDb } from '@/server/db.ts';
import { liveHealth } from '@/server/liveHealth.ts';
import {apiAccess} from '@/server/requestSecurity.ts';
export const dynamic = 'force-dynamic';
export async function GET(request:Request) {
  try {
    const db=getDb();
    const access=apiAccess(request,{PARLAY_ADMIN_PASSWORD:process.env.PARLAY_ADMIN_PASSWORD,PARLAY_PUBLIC_ORIGIN:process.env.PARLAY_PUBLIC_ORIGIN},false);
    db.prepare('SELECT 1').get();
    return NextResponse.json(access.status===200?liveHealth(db):{database:'ready',service:'sports-parlay-lab'}, { headers: { 'Cache-Control': 'no-store','Vary':'Authorization' } });
  } catch {
    return NextResponse.json({ database: 'unavailable', error: 'Database unavailable. Check disk mount, DB_PATH, and write permissions.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
