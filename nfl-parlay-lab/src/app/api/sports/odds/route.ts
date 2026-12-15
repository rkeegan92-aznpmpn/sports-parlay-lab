import {legacyPropLineAudit} from '@/server/propLineLegacyRepair.ts';
import {oddsCacheOnly} from '@/server/providerMode.ts';
import {dailyResetTime,meteredFetch,providerBudget,MAX_PROPLINE_DAILY_LIMIT,setPropLineDailyLimit} from '@/server/providerQuota.ts';
import { NextRequest, NextResponse } from 'next/server';
import { BOOKS, SPORT_FEEDS, slateCacheKey, slateOptions, slatePicks, type Book, type FeedSport } from '@/lib/sports/slate.ts';
import {researchMarkets} from '@/lib/sports/projectionMarkets.ts';
import {requestedBoardMarkets,offeredQuotes} from '@/lib/sports/marketInventory.ts';
import { archivedFullPropLine, propLineCredentialId, PROPLINE_BASE } from '@/server/propline.ts';
import { getDb } from '@/server/db.ts';
import { isPaperSport } from '@/server/sportsPaperGrades.ts';
import { sportsPaperOptionId } from '@/server/sportsPaper.ts';
import {acceptsEntryCount,ENTRY_MODES,type EntryMode} from '@/lib/sports/dfs.ts';
import {sportsScheduleStatus} from '@/server/sportsScheduleStatus.ts';
import {nbaProjectionResolver,prepareNbaProjectionRosters} from '@/server/nbaProjectionRosters.ts';
import {prepareSportsSlateSchedule,readSportsSlateSchedule,selectSportsSlate} from '@/server/sportsSlateSchedule.ts';
import {NFL_WINDOWS,parseGameSelection,type NflWindow} from '@/lib/sports/gameSelection.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Snapshot = { fetchedAt: string; data: unknown[]; quotaRemaining: string | null; quotaResetAt?: number | null; missingMarkets?:string[] };
const TTL_MS = 30 * 60 * 1000;
const pending = new Map<string, Promise<Snapshot>>();
class RefreshFailure extends Error {}

function refreshFailure(response:Response){
  switch(response.headers.get('x-parlay-quota-block')){
    case 'disabled':return 'PropLine refresh is disabled by this app’s quota settings.';
    case 'daily-limit':return 'This app has used its daily PropLine request budget. Refresh is available after the app budget resets.';
    case 'cooldown':return 'PropLine refresh is paused after a rate limit. Try again after the cooldown ends.';
  }
  if(response.status===401||response.status===403)return 'PropLine rejected the configured credential or denied access to this feed.';
  if(response.status===429)return 'PropLine rate-limited the request.';
  return `PropLine refresh returned HTTP ${response.status}.`;
}

async function refresh(sport: FeedSport, book:Book, key: string, cacheKey: string): Promise<Snapshot> {
  const existing = pending.get(cacheKey);
  if (existing) return existing;
  const work = (async () => {
    const config = SPORT_FEEDS[sport];
    const url = new URL(`${PROPLINE_BASE}/sports/${config.key}/odds`);
    const markets=requestedBoardMarkets(sport,book).join(',');
    // Bulk odds returns the full event array. Alternate lines ride their base market.
    url.search = new URLSearchParams({ markets, bookmakers: book==='fanduel'?BOOKS.join(','):'prizepicks,underdog', max_age: '1800' }).toString();
    const response = await meteredFetch(getDb(),'propline',key,fetch,Date.now,true)(url, { headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(15000), cache: 'no-store', redirect: 'error' });
    if (!response.ok) throw new RefreshFailure(refreshFailure(response));
    const data: unknown = await response.json();
    if (!Array.isArray(data) || JSON.stringify(data).includes(key)) throw new RefreshFailure('PropLine returned an invalid snapshot.');
    const missing=new Set(response.headers.get('x-propline-missing-markets')?.split(',').map(value=>value.trim()));
    const quota=response.headers.get('x-daily-remaining');
    const snapshot = { credentialId:propLineCredentialId(key), quotaResetAt:dailyResetTime(response.headers.get('x-daily-reset')), fetchedAt: new Date().toISOString(), data, quotaRemaining: quota&&/^\d+$/.test(quota)?quota:null,
      missingMarkets:markets.split(',').filter(market=>missing.has(market)) };
    getDb().prepare('INSERT INTO cache (key,value,fetched_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,fetched_at=excluded.fetched_at')
      .run(cacheKey, JSON.stringify(snapshot), Date.parse(snapshot.fetchedAt));
    return snapshot;
  })();
  pending.set(cacheKey, work);
  try {
    return await work;
  } finally {
    pending.delete(cacheKey);
  }
}

async function handle(request: NextRequest, refreshRequested: boolean) {
  const params = request.nextUrl.searchParams;
  const sport = params.get('sport')?.toUpperCase() as FeedSport;
  const book = (params.get('book') ?? 'fanduel') as Book;
  const window=(params.get('window')??'week') as NflWindow;
  const selection=parseGameSelection(params.get('gameMode')??'all',params.getAll('game'),params.get('date')??undefined);
  const count = Number(params.get('count') ?? '6');
  const mode=(params.get('mode')??'standard') as EntryMode;
  if (!selection||sport==='NFL'&&selection.date||!(window==='week'||sport==='NFL'&&NFL_WINDOWS.includes(window)) || !Object.hasOwn(SPORT_FEEDS, sport) || !BOOKS.includes(book) || !ENTRY_MODES.includes(mode) || !acceptsEntryCount(book,mode,count)) {
    return NextResponse.json({ error: 'Choose a supported sport, book, entry format and pick count.' }, { status: 400 });
  }
  if(!refreshRequested&&sport!=='NFL'&&params.get('schedule')==='1'){
    return NextResponse.json(await sportsScheduleStatus(sport));
  }
  const cacheKey = slateCacheKey(sport,book);
  try {
    const select=getDb().prepare('SELECT value FROM cache WHERE key=?');
    const full=select.get(cacheKey);
    const row = (full??select.get(slateCacheKey(sport,'fanduel'))) as {value: string} | undefined;
    let snapshot = row ? JSON.parse(row.value) as Snapshot : null;
    const snapshotIsFresh=()=>!!snapshot && Date.now()-Date.parse(snapshot.fetchedAt)>=0 && Date.now()-Date.parse(snapshot.fetchedAt)<TTL_MS;
    const fresh = snapshotIsFresh();
    const key = process.env.PROPLINE_API_KEY?.trim();
    let status = fresh ? 'cached' : snapshot ? 'stale' : key ? 'empty' : 'not_configured';
    let error: string | undefined;
    if (refreshRequested && (!fresh||!full) && key) {
      try {
        snapshot = await refresh(sport, book, key, cacheKey);
        status = 'updated';
      } catch (failure) {
        status = 'unavailable';
        const reason=failure instanceof RefreshFailure?failure.message:'Could not complete the PropLine refresh or save its snapshot.';
        console.warn('[sports odds refresh]',{sport,book,reason});
        error = snapshot?`${reason} The previous snapshot was retained.`:reason;
      }
    }
    if(sport==='NBA'&&book!=='fanduel'&&snapshotIsFresh()){
      await prepareNbaProjectionRosters(getDb(),snapshot?.data,Date.now());
    }
    const active=snapshotIsFresh();
    const now=Date.now();
    const resolvePlayer=sport==='NBA'&&book!=='fanduel'?nbaProjectionResolver(getDb(),now):undefined;
    const diagnostics={staleQuotes:0,missingPlayers:0,unverifiedPlayers:0};
    const picks = slatePicks(active?snapshot?.data:null, sport, book,now,resolvePlayer,diagnostics);
    if(picks.length)await prepareSportsSlateSchedule(getDb(),sport);
    const generationTime=Date.now();
    const currentPicks=picks.filter(pick=>Date.parse(pick.kickoff)>generationTime&&Date.parse(pick.observedAt)>=generationTime-TTL_MS);
    const schedule=readSportsSlateSchedule(getDb(),sport,generationTime);
    const slate=selectSportsSlate(currentPicks,sport,schedule,generationTime,window,selection);
    const legacy=!snapshot&&sport==='NFL'&&book==='fanduel'&&key?archivedFullPropLine(getDb(),key):null;
    const archived=legacy?{
      fetchedAt:new Date(legacy.at).toISOString(),
      lines:legacy.events.flatMap(event=>(legacy.rows[event.id]??[]).flatMap(quote=>'player' in quote?[{
        player:quote.player,matchup:`${event.away_team} vs ${event.home_team}`,market:quote.market,side:quote.side,line:quote.line,odds:quote.odds,
      }]:[])),
    }:snapshot&&!active?{
      fetchedAt:snapshot.fetchedAt,
      lines:slatePicks(snapshot.data,sport,book,Date.parse(snapshot.fetchedAt)).map(pick=>({
        player:pick.player,matchup:pick.matchup,market:pick.market,side:pick.side,line:pick.line,odds:book==='fanduel'?pick.odds:undefined,
      })),
    }:null;
    const otherBook=book==='prizepicks'?'underdog':'prizepicks';
    const otherPicks=book==='fanduel'?[]:slatePicks(active?snapshot?.data:null,sport,otherBook,generationTime,resolvePlayer);
    const scopedEvents=new Set(slate.picks.map(pick=>pick.event));
    const comparison=selection.mode==='all'&&!selection.date&&window==='week'
      ?otherPicks:otherPicks.filter(pick=>scopedEvents.has(pick.event));
    const browse=book==='fanduel'?{}:{
      coverage:!active||!picks.length?'unverified':full||status==='updated'?'expanded snapshot':'legacy snapshot',
      missingMarkets:snapshot?.missingMarkets??[],
      unsupportedMarkets:researchMarkets[sport],
      projections:[...slate.picks.map(pick=>({pick,book})),...comparison.map(pick=>({pick,book:otherBook}))]
        .map(({pick:{odds,decimal,...pick},book})=>({...pick,book})),
    };
    let options;
    let researchOnly=false;
    try{
      options=slateOptions(slate.picks,sport,book,count,mode);
      if(sport==='NBA'&&book==='underdog'&&!options.some(option=>option.legs.length)){
        const research=slateOptions(slate.picks,sport,book,count,mode,true);
        if(research.some(option=>option.legs.length)){options=research;researchOnly=true;}
      }
    }
    catch{return NextResponse.json({status:'generation_error',error:'The generator could not process the cached selections.'},{status:500});}
    return NextResponse.json({
      sport, book, source: 'PropLine', status, ...(error && {error}),
      fetchedAt: snapshot?.fetchedAt ?? null, quotaRemaining: snapshot?.quotaRemaining ?? null,
      quotaResetAt:snapshot?.quotaResetAt??null,
      legacyCooldownAudit:key?legacyPropLineAudit(getDb(),key):null,
      quotaBudget: key?providerBudget(getDb(),'propline',key):null,
      archive:archived,cacheOnly:oddsCacheOnly(),manualRefreshEnabled:!!key,keyConfigured:!!key,
      ...browse,offeredQuotes:active?offeredQuotes(snapshot?.data,sport,book,generationTime,slate.picks):[],
      missingMarkets:snapshot?.missingMarkets??[],...(book==='fanduel'?{sportsbookPicks:slate.picks}:{}),pickCount: slate.picks.length, slateLabel:slate.label, games:slate.games, dates:slate.dates, diagnostics,
      selectionReason:slate.reason, researchOnly, options: options.map(option=>({
        ...option,
        ...(option.missing&&{missing:slate.reason??(slate.label?`${option.missing} Only selections from ${slate.label} are eligible for this batch.`:option.missing)}),
        ...(isPaperSport(sport) && (option.theoreticalDecimal!==null||option.baseMultiplier!==null) ? {paperOptionId:sportsPaperOptionId(sport,option,book,mode)} : {}),
      })),
    });
  } catch {
    return NextResponse.json({ error: 'Sports snapshot storage unavailable.' }, { status: 503 });
  }
}

export const GET = (request: NextRequest) => handle(request, false);
// Middleware requires admin authentication and the existing same-origin action checks
// for both mutations. Only an explicit confirmed POST can reach the meter.
export async function POST(request: NextRequest) {
  if (await readAction(request, 'confirmRefresh') !== true) {
    return NextResponse.json({error:'Confirm the manual refresh. Cache-only analysis remains available.'},{status:400});
  }
  return handle(request, true);
}

async function readAction(request: NextRequest, field: string): Promise<unknown> {
  try {
    const text=await request.text();
    if(text.length>256)return undefined;
    const value=JSON.parse(text);
    return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===1?value[field]:undefined;
  } catch {return undefined;}
}

export async function PATCH(request: NextRequest) {
  const limit=await readAction(request,'dailyLimit');
  if(typeof limit!=='number'||!Number.isInteger(limit)||limit<0||limit>MAX_PROPLINE_DAILY_LIMIT){
    return NextResponse.json({error:`Enter a whole number between 0 and ${MAX_PROPLINE_DAILY_LIMIT}.`},{status:400});
  }
  try{
    const db=getDb();
    setPropLineDailyLimit(db,limit);
    return NextResponse.json({dailyLimit:limit});
  }catch{
    return NextResponse.json({error:'The daily allowance could not be saved.'},{status:503});
  }
}
