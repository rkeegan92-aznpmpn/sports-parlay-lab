import {meteredFetch} from '@/server/providerQuota.ts';
import { NextRequest, NextResponse } from 'next/server';
import { BOOKS, SPORT_FEEDS, slateOptions, slatePicks, type Book, type FeedSport } from '@/lib/sports/slate.ts';
import { PROPLINE_BASE } from '@/server/propline.ts';
import { getDb } from '@/server/db.ts';
import { isPaperSport } from '@/server/sportsPaperGrades.ts';
import { sportsPaperOptionId } from '@/server/sportsPaper.ts';
import {acceptsEntryCount,ENTRY_MODES,type EntryMode} from '@/lib/sports/dfs.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Snapshot = { fetchedAt: string; data: unknown[]; quotaRemaining: string | null };
const TTL_MS = 30 * 60 * 1000;
const pending = new Map<FeedSport, Promise<Snapshot>>();

async function refresh(sport: FeedSport, key: string, cacheKey: string): Promise<Snapshot> {
  const existing = pending.get(sport);
  if (existing) return existing;
  const work = (async () => {
    const config = SPORT_FEEDS[sport];
    const url = new URL(`${PROPLINE_BASE}/sports/${config.key}/odds`);
    url.search = new URLSearchParams({ markets: config.markets, bookmakers: BOOKS.join(','), max_age: '1800' }).toString();
    const response = await meteredFetch(getDb(),'propline',key)(url, { headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(15000), cache: 'no-store', redirect: 'error' });
    if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}`);
    const data: unknown = await response.json();
    if (!Array.isArray(data) || JSON.stringify(data).includes(key)) throw new Error('Provider returned an invalid snapshot.');
    const snapshot = { fetchedAt: new Date().toISOString(), data, quotaRemaining: response.headers.get('x-daily-remaining') };
    getDb().prepare('INSERT INTO cache (key,value,fetched_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,fetched_at=excluded.fetched_at')
      .run(cacheKey, JSON.stringify(snapshot), Date.parse(snapshot.fetchedAt));
    return snapshot;
  })();
  pending.set(sport, work);
  try {
    return await work;
  } finally {
    pending.delete(sport);
  }
}

async function handle(request: NextRequest, refreshRequested: boolean) {
  const params = request.nextUrl.searchParams;
  const sport = params.get('sport')?.toUpperCase() as FeedSport;
  const book = (params.get('book') ?? 'fanduel') as Book;
  const count = Number(params.get('count') ?? '6');
  const mode=(params.get('mode')??'standard') as EntryMode;
  if (!Object.hasOwn(SPORT_FEEDS, sport) || !BOOKS.includes(book) || !ENTRY_MODES.includes(mode) || !acceptsEntryCount(book,mode,count)) {
    return NextResponse.json({ error: 'Choose a supported sport, book, entry format and pick count.' }, { status: 400 });
  }
  const cacheKey = `sports-slate:v1:${sport}`;
  try {
    const row = getDb().prepare('SELECT value FROM cache WHERE key=?').get(cacheKey) as {value: string} | undefined;
    let snapshot = row ? JSON.parse(row.value) as Snapshot : null;
    const fresh = !!snapshot && Date.now() - Date.parse(snapshot.fetchedAt) < TTL_MS;
    const key = process.env.PROPLINE_API_KEY?.trim();
    let status = fresh ? 'cached' : snapshot ? 'stale' : key ? 'empty' : 'not_configured';
    let error: string | undefined;
    if (refreshRequested && !fresh && process.env.PARLAY_CACHE_ONLY==='1') {
      error='Provider refresh is disabled in cache-only mode.';
    } else if (refreshRequested && !fresh && key) {
      try {
        snapshot = await refresh(sport, key, cacheKey);
        status = 'updated';
      } catch {
        status = 'unavailable';
        error = 'PropLine refresh failed. The previous snapshot was retained.';
      }
    }
    const picks = slatePicks(snapshot?.data, sport, book);
    return NextResponse.json({
      sport, book, source: 'PropLine', status, ...(error && {error}),
      fetchedAt: snapshot?.fetchedAt ?? null, quotaRemaining: snapshot?.quotaRemaining ?? null,
      pickCount: picks.length, options: slateOptions(picks, sport, book, count,mode).map(option=>({
        ...option,
        ...(isPaperSport(sport) && (option.theoreticalDecimal!==null||option.baseMultiplier!==null) ? {paperOptionId:sportsPaperOptionId(sport,option,book,mode)} : {}),
      })),
    });
  } catch {
    return NextResponse.json({ error: 'Sports snapshot storage unavailable.' }, { status: 503 });
  }
}

export const GET = (request: NextRequest) => handle(request, false);
export const POST = (request: NextRequest) => handle(request, true);
