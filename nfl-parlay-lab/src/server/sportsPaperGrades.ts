import {publicResultLoader,explainResultFailure} from './publicResults.ts';
import {oddsCacheOnly} from './providerMode.ts';
import {meteredFetch} from './providerQuota.ts';
import {takeRequestSlot} from './requestSecurity.ts';
import type Database from 'better-sqlite3';
import {createHash} from 'node:crypto';
import { SPORT_FEEDS, type FeedSport, type Pick, type Book } from '../lib/sports/slate.ts';
import { contractHit, contractPush } from '../lib/propMarkets.ts';
import { paperPayout } from '../lib/paper.ts';
import {DFS_PAYOUT_VERSION,acceptsEntryCount,dfsMultiplier,type EntryMode} from '../lib/sports/dfs.ts';
import type { LegGrade } from './savedGrades.ts';
import { PROPLINE_BASE } from './propline.ts';
import {projectionStats} from '../lib/sports/projectionMarkets.ts';
import {loadSchedule,loadFinalStats,scheduledKickoff,statOf,supportsStatMarket,verifiedFanDuelAnytimeTd,type StatGame} from '../lib/providers/stats.ts';
import {TEAM_ABBR,currentSeason} from '../lib/service.ts';
import {ESPN_LONGEST_MARKETS,verifiedEspnLongest} from '../lib/providers/espnLongest.ts';
import {supportsEspnNbaMarket,verifiedEspnNbaEvent,verifiedEspnNbaResult} from '../lib/providers/espnNba.ts';
import {supportsEspnMmaMarket,isEspnMmaSport,mmaScoreboardDates,verifiedEspnMmaEvent,verifiedEspnMmaResult} from '../lib/providers/espnMma.ts';

export type PaperSport = FeedSport;
export const isPaperSport = (value: unknown): value is PaperSport => typeof value === 'string' && Object.hasOwn(SPORT_FEEDS,value);
// The existing NFL collector owns the legacy 'nfl' ticket format.
export const snapshotPaperSport = (sport:PaperSport) => sport==='NFL'?'nfl-snapshot':sport.toLowerCase();
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const name = (value: unknown) => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'') : '';
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const signedProjection = (market:string) => ['player_pass_yds','player_rush_yds','player_reception_yds','player_pass_rush_yds','player_rush_reception_yds','player_reception_longest','player_rush_longest'].includes(market);
const rulesVersion = 'paper-propline-fullgame-v1';

export function pendingSportsGrade(leg: Pick): LegGrade {
  return {rulesVersion, player:leg.player || leg.matchup, market:leg.market, side:leg.side, line:leg.line, status:'pending', hit:null, actual:null, reason:'awaiting-final-result'};
}

type CanonicalStatsIdentity={requestedEventId:string;canonicalEventId:string};
const numericId=(value:unknown):string|undefined=>typeof value==='string'&&/^[1-9]\d*$/.test(value)?value:
  typeof value==='number'&&Number.isSafeInteger(value)&&value>0?String(value):undefined;
function canonicalStatsIdentity(sport:PaperSport,requestedEventId:string,body:unknown):CanonicalStatsIdentity|undefined{
  const canonicalEventId=numericId(object(body).id);
  if((sport==='NBA'||sport==='MMA')&&numericId(requestedEventId)&&canonicalEventId&&canonicalEventId!==requestedEventId)
    return {requestedEventId,canonicalEventId};
}
const statsDigest=(serialized:string)=>createHash('sha256').update(serialized).digest('hex');

export function gradeSportsLeg(leg: Pick, sport: PaperSport, body: unknown,book:Book='fanduel',started?:boolean,savedAt?:number,verifiedIdentity?:CanonicalStatsIdentity): LegGrade {
  const pending = pendingSportsGrade(leg);
  if (body == null) return {...pending, reason:'final-result-unavailable'};
  const result = object(body);
  const alias=String(result.id)!==leg.event;
  // PropLine serves merged event IDs at the original event-specific stats URL.
  // A mismatched body alone is not proof: the collector must have verified the
  // exact request, and the returned fixture still has to match the saved one.
  if(alias){
    const observed=canonicalStatsIdentity(sport,leg.event,body);
    if(!observed||!verifiedIdentity||observed.requestedEventId!==verifiedIdentity.requestedEventId||
      observed.canonicalEventId!==verifiedIdentity.canonicalEventId)return {...pending,reason:'result-event-id-mismatch'};
    if(result.status!=='final')return {...pending,reason:'event-not-final'};
    if(!name(leg.home)||!name(leg.away)||name(leg.home)===name(leg.away))return {...pending,reason:'result-participants-mismatch'};
  }
  if (result.sport_key !== (leg.sportKey ?? SPORT_FEEDS[sport].key)) return {...pending,reason:'result-sport-mismatch'};
  if (name(result.home_team) !== name(leg.home) || name(result.away_team) !== name(leg.away)) return {...pending,reason:'result-participants-mismatch'};
  const savedStart=Date.parse(leg.kickoff),resultStart=typeof result.commence_time==='string'?Date.parse(result.commence_time):NaN;
  const shifted=resultStart!==savedStart;
  if(shifted||alias){
    // PropLine documents mutable commence_time. Only reconcile an explicit
    // final result with verified requested ID and ordered participants,
    // a bounded same-day shift, and proof the wager and offer predate both times.
    const eventDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Phoenix'});
    const maxShift=(sport==='MMA'?6:sport==='NBA'?2:0)*3600_000;
    if(result.status!=='final'||!maxShift||!Number.isFinite(savedStart)||!Number.isFinite(resultStart)||
      Math.abs(resultStart-savedStart)>maxShift||eventDay.format(savedStart)!==eventDay.format(resultStart)||
      savedAt===undefined||!Number.isFinite(savedAt)||savedAt>=Math.min(savedStart,resultStart)||
      !(Date.parse(leg.observedAt)<Math.min(savedStart,resultStart)))return {...pending,reason:'result-start-time-mismatch'};
  }
  const proof = {resultSource:'propline', resultGameId:leg.event, resultDate:leg.kickoff,
    ...(alias?{resolvedEventId:verifiedIdentity!.canonicalEventId,
      identityMethod:shifted?'propline-canonical-stats-response-same-day-retiming':'propline-canonical-stats-response'}:
      shifted?{identityMethod:'propline-exact-event-same-day-retiming'}:{}),
    ...(shifted?{resolvedKickoff:new Date(resultStart).toISOString()}: {})};
  if (result.status === 'cancelled') return {...pending, ...proof, status:'void', reason:'verified-event-cancelled'};
  if (result.status !== 'final') return {...pending,reason:'event-not-final'};
  if(book==='underdog'&&sport==='MLB'&&leg.market.startsWith('batter_')){
    if(started===undefined)return {...pending,reason:'starting-lineup-unverified'};
    if(!started)return {...pending,...proof,status:'void',reason:'verified-batter-did-not-start'};
  }
  const stats = Array.isArray(result.stats) ? result.stats.map(object) : [];
  const stat = (key: string, matches: (row: Record<string, unknown>) => boolean): number | null => {
    const rows = stats.filter(row => row.stat_type === key && matches(row));
    return rows.length === 1 && number(rows[0].stat_value) ? rows[0].stat_value : null;
  };
  let actual: number | null = null;
  if (leg.market === 'h2h') {
    if (sport === 'MMA') {
      const fighters = stats.filter(row => row.stat_type === 'fight_winner' && [name(leg.home),name(leg.away)].includes(name(row.player_name)));
      const winners = fighters.filter(row => row.stat_value === 1);
      if (winners.length === 1) actual = Number(name(winners[0].player_name) === name(leg.side));
    } else if (number(result.home_score) && number(result.away_score) && result.home_score !== result.away_score) {
      actual = Number(leg.side === (result.home_score > result.away_score ? leg.home : leg.away));
    }
  } else if (leg.market === 'total_rounds' && sport === 'MMA') {
    // PropLine can include the elapsed fraction of the final round. A whole-round count
    // without a distance result only proves a bound for a finish in the next round.
    const completed = stat('completed_rounds', row => !row.player_name);
    const distance = stat('went_distance', row => !row.player_name);
    if (completed !== null && completed<=5 && leg.line !== null &&
        (!Number.isInteger(completed) || distance === 1 || leg.line < completed || leg.line > completed + 1)) actual = completed;
  } else if (sport==='NFL'&&leg.market==='player_anytime_td') {
    // PropLine documents anytime_td from rushing + receiving only; FanDuel also counts kickoff/punt return scores.
    // Do not use a narrower cached statistic to declare a losing scorer leg. Free final NFL evidence handles this.
    return {...pending,reason:'final-stat-unavailable-or-unverified'};
  } else if (Object.hasOwn(projectionStats[sport], leg.market)) {
    const matchingPlayer = (row: Record<string, unknown>) => name(row.player_name) === name(leg.player) && (!leg.playerId || row.player_id === leg.playerId);
    const statKey=projectionStats[sport][leg.market];
    if(sport==='NBA'&&statKey==='blocks_steals'){
      const blocks=stat('blocks',matchingPlayer),steals=stat('steals',matchingPlayer);
      if(blocks!==null&&steals!==null)actual=blocks+steals;
    }else actual = stat(statKey, matchingPlayer);
    if(book!=='fanduel'&&sport==='NFL'&&signedProjection(leg.market)&&actual===null){
      const rows=stats.filter(row=>row.stat_type===statKey&&matchingPlayer(row));
      const value=rows[0]?.stat_value;
      if(rows.length===1&&typeof value==='number'&&Number.isFinite(value))actual=value;
    }
    if (sport === 'NBA' && stat('minutes', matchingPlayer) === 0 && (actual === null || actual === 0)) {
      return {...pending, ...proof, status:'void', reason:'verified-zero-minutes'};
    }
  }
  if (actual === null) return {...pending,reason:'final-stat-unavailable-or-unverified'};
  if (leg.market !== 'h2h' && contractPush(actual,leg.side,leg.line)) return {...pending,...proof,status:'push',actual,reason:'verified-final-result'};
  const hit = leg.market === 'h2h' ? actual === 1 : contractHit(actual,leg.side,leg.line);
  return {...pending,...proof,status:'settled',actual,hit:hit?1:0,reason:'verified-final-result'};
}

export type SportsPaperTerms={book?:Book;mode?:EntryMode;payoutVersion?:number};
export function sportsPaperReturn(legs: Pick[], grades: LegGrade[], stake: number,{book='fanduel',mode='standard',payoutVersion}:SportsPaperTerms={}) {
  const pending={status:'pending' as const,returnCents:0,finalized:false};
  const valid = acceptsEntryCount(book,mode,legs.length) && legs.length === grades.length && grades.every((grade,i) => {
    const leg = legs[i], expected = pendingSportsGrade(leg);
    if (!grade || grade.rulesVersion !== rulesVersion || grade.player !== expected.player || grade.market !== leg.market ||
        grade.side !== leg.side || grade.line !== leg.line) return false;
    if (grade.status === 'pending') return true;
    if (!(grade.resultSource === 'propline' || (grade.resultSource === 'nflverse' || grade.resultSource === 'espn' && Object.hasOwn(ESPN_LONGEST_MARKETS,leg.market)) && leg.sportKey === SPORT_FEEDS.NFL.key ||
      grade.resultSource === 'espn' && leg.sportKey === SPORT_FEEDS.NBA.key && supportsEspnNbaMarket(leg.market) && grade.identityMethod?.startsWith('exact-scoreboard-espn-nba-match:') ||
      grade.resultSource === 'espn' && isEspnMmaSport(leg.sportKey) && supportsEspnMmaMarket(leg.market) && grade.identityMethod?.startsWith('verified-espn-ufc-bout:')) || grade.resultGameId !== leg.event || grade.resultDate !== leg.kickoff) return false;
    if (grade.status === 'void') return ['verified-event-cancelled','verified-zero-minutes','verified-batter-did-not-start','verified-player-did-not-play'].includes(grade.reason ?? '');
    if (!number(grade.actual) && !(leg.sportKey===SPORT_FEEDS.NFL.key&&signedProjection(leg.market)&&
      typeof grade.actual==='number'&&Number.isFinite(grade.actual))) return false;
    if (grade.status === 'push') return leg.market !== 'h2h' && contractPush(grade.actual,leg.side,leg.line);
    if (grade.status !== 'settled') return false;
    if (leg.market === 'h2h') return (grade.actual === 0 || grade.actual === 1) && grade.actual === grade.hit;
    return !contractPush(grade.actual,leg.side,leg.line) && Number(contractHit(grade.actual,leg.side,leg.line)) === grade.hit;
  });
  if(!valid)return pending;
  return settledSportsPayout(legs,grades,stake,{book,mode,payoutVersion});
}

/** Apply the saved base schedule after the caller has validated result evidence. */
export function settledSportsPayout(legs:Pick[],grades:{status:string;hit:0|1|null}[],stake:number,{book='fanduel',mode='standard',payoutVersion}:SportsPaperTerms={}){
  const pending={status:'pending' as const,returnCents:0,finalized:false};
  if(book==='fanduel')return paperPayout(legs,grades,stake);
  if(payoutVersion!==DFS_PAYOUT_VERSION||grades.some(g=>g.status==='pending')||legs.some(l=>!l.baseDfs||!l.team))return pending;
  const eligible=legs.filter((_,i)=>grades[i].status!=='void'&&(book==='prizepicks'||grades[i].status!=='push'));
  if(eligible.length<2||new Set(eligible.map(l=>name(l.team))).size<2)return {status:'void' as const,returnCents:stake,finalized:true};
  const active=grades.filter(g=>g.status==='settled'),misses=active.filter(g=>g.hit===0).length;
  let multiplier:number;
  if(!active.length)return pending; // PrizePicks publishes tie pricing only when a non-tied pick remains.
  if(book==='prizepicks'&&active.length===1)multiplier=misses?0:1.5;
  else {
    const effectiveMode=mode==='flex'&&active.length===2&&legs.length>2?'standard':mode;
    multiplier=dfsMultiplier(book,effectiveMode,active.length,misses);
  }
  const returnCents=Math.round(stake*multiplier);
  return {status:multiplier===0?'loss' as const:active.length<legs.length?'push-adjusted-win' as const:'win' as const,returnCents,finalized:true};
}

function mlbStarted(body:unknown,leg:Pick):boolean|undefined {
  const id=/^mlb:(\d+)$/.exec(leg.playerId??'')?.[1];
  const teams=object(object(body).teams);
  const roster=leg.team===leg.home?object(teams.home):leg.team===leg.away?object(teams.away):{};
  const order=roster.battingOrder;
  if(!id||!Array.isArray(order)||order.length!==9||new Set(order).size!==9||order.some(n=>!Number.isSafeInteger(n)))return;
  if(object(object(object(roster.players)[`ID${id}`]).person).id!==Number(id))return;
  return order.includes(Number(id));
}

function mlbGameId(body:unknown,leg:Pick):number|undefined {
  const dates=object(body).dates;
  if(!Array.isArray(dates))return;
  const matches=dates.flatMap(date=>{
    const games=object(date).games;
    return Array.isArray(games)?games.map(object):[];
  }).filter(game=>{
    const teams=object(game.teams);
    return Date.parse(String(game.gameDate))===Date.parse(leg.kickoff)&&
      name(object(object(teams.home).team).name)===name(leg.home)&&
      name(object(object(teams.away).team).name)===name(leg.away);
  });
  const id=matches[0]?.gamePk;
  if(matches.length===1&&typeof id==='number'&&Number.isSafeInteger(id)&&id>0)return id;
}

export const PAPER_STATS_DAILY_LIMIT=100;
const PAPER_STATS_CHECK_LIMIT=10;
const DAY_MS=86_400_000;
const PAPER_STATS_BUCKET='paper:propline-final-stats';

export async function gradeSportsWagers(db: Database.Database, f: typeof fetch, now: number, key = process.env.PROPLINE_API_KEY?.trim(), selectedSport?:PaperSport,selectedBook?:Book,allowStatsQuota=false) {
  let statsAttempts=0;
  const rows = db.prepare(`SELECT w.id,w.sport,w.legs_json,w.stake_cents,w.ticket_json,w.created_at,g.legs_json AS previous
    FROM paper_wagers w JOIN paper_ticket_grades g ON w.id=g.ticket_id
    WHERE w.sport IN ('nfl-snapshot','nba','mlb','mma') AND (? IS NULL OR w.sport=?)
      AND (? IS NULL OR COALESCE(json_extract(w.ticket_json,'$.book'),'fanduel')=?)
      AND (g.finalized=0 OR w.created_at>=?) ORDER BY w.created_at,w.id`)
    .all(selectedSport?snapshotPaperSport(selectedSport):null,selectedSport?snapshotPaperSport(selectedSport):null,
      selectedBook??null,selectedBook??null,selectedSport?0:now-7*86400000) as {
      id:number; sport:string; legs_json:string; stake_cents:number; previous:string;ticket_json:string;created_at:number;
    }[];
  const results = new Map<string, unknown>();
  const verifiedIdentities = new Map<string,CanonicalStatsIdentity>();
  const deferred = new Map<string,string>();
  // Prefer never-checked events, then the oldest cache entries. A repeatedly
  // unavailable old result must not monopolize the shared NBA/MMA quota.
  const quotaCandidates=new Map<string,number>();
  if(allowStatsQuota&&key){
    const readCache=db.prepare('SELECT value,fetched_at FROM cache WHERE key=?');
    for(const row of rows){
      const sport=row.sport.toUpperCase();
      if(sport!=='NBA'&&sport!=='MMA')continue;
      const legs=JSON.parse(row.legs_json) as Pick[], previous=JSON.parse(row.previous) as LegGrade[];
      for(const [index,leg] of legs.entries()){
        if(previous[index]&&previous[index].status!=='pending'||!/^\d+$/.test(leg.event)||now-Date.parse(leg.kickoff)<3*3600_000)continue;
        const cacheKey=`sports-paper-stats:v1:${sport}:${leg.event}`;
        if(quotaCandidates.has(cacheKey))continue;
        const cached=readCache.get(cacheKey) as {value:string;fetched_at:number}|undefined;
        const terminal=cached&&['final','cancelled'].includes(String(object(JSON.parse(cached.value)).status));
        if(!cached||now-cached.fetched_at>=(terminal?6*3600_000:60*60_000))
          quotaCandidates.set(cacheKey,cached?.fetched_at??-Infinity);
      }
    }
  }
  const quotaPriority=new Set([...quotaCandidates].sort((a,b)=>a[1]-b[1]).slice(0,PAPER_STATS_CHECK_LIMIT).map(([k])=>k));
  let freeSchedule:Promise<Record<string,string>[]>|undefined;
  const freeStats=new Map<number,Promise<StatGame[]>>();
  const freeSummaries=new Map<string,Promise<unknown>>();
  const canonical=(team:string)=>({LAR:'LA',JAC:'JAX',WSH:'WAS'} as Record<string,string>)[team]??team;
  async function freeNflGrade(leg:Pick):Promise<LegGrade>{
    const pending=pendingSportsGrade(leg);
    const home=TEAM_ABBR[leg.home],away=TEAM_ABBR[leg.away];
    if(!home||!away||home===away)return pending;
    const season=currentSeason(new Date(leg.kickoff));
    try {
      const schedule=await (freeSchedule??=loadSchedule(f));
      const matches=schedule.filter(row=>row.game_type==='REG'&&Number(row.season)===season&&
        canonical(row.home_team)===canonical(home)&&canonical(row.away_team)===canonical(away)&&
        scheduledKickoff(row)===Date.parse(leg.kickoff));
      if(matches.length!==1)return {...pending,reason:'free-result-event-unverified'};
      const game=matches[0];
      if(!game.game_id||!game.home_score?.trim()||!game.away_score?.trim()||
        !Number.isFinite(Number(game.home_score))||!Number.isFinite(Number(game.away_score)))return {...pending,reason:'event-not-final'};
      let actual:number;
      let resultSource='nflverse',identityMethod='exact-schedule-match:'+game.game_id;
      if(Object.hasOwn(ESPN_LONGEST_MARKETS,leg.market)){
        const id=game.espn,requestedTeam=leg.team?TEAM_ABBR[leg.team]:undefined;
        if(!/^\d+$/.test(id??'')||leg.team&&!requestedTeam)return {...pending,reason:'free-player-stat-unverified'};
        if(!freeSummaries.has(id))freeSummaries.set(id,(async()=>{
          const response=await f(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=${id}`,{
            signal:AbortSignal.timeout(8000),headers:{'x-provider-cache-name':`espn:final-summary:${id}`},redirect:'error'});
          if(!response.ok)throw new Error('Free ESPN boxscore unavailable');
          return response.json();
        })());
        const value=verifiedEspnLongest(await freeSummaries.get(id),{id,season,kickoffTs:Date.parse(leg.kickoff),
          home,away,player:leg.player,playerId:leg.playerId,team:requestedTeam,market:leg.market});
        if(value===undefined)return {...pending,reason:'free-player-stat-unverified'};
        actual=value;
        resultSource='espn';
        identityMethod='exact-schedule-espn-match:'+game.game_id+':'+id;
      }else if(leg.market==='h2h'){
        if(![leg.home,leg.away].includes(leg.side)||Number(game.home_score)===Number(game.away_score))return pending;
        actual=Number(leg.side===(Number(game.home_score)>Number(game.away_score)?leg.home:leg.away));
      }else{
        if(!freeStats.has(season))freeStats.set(season,loadFinalStats(season,schedule,f));
        const team=leg.team?TEAM_ABBR[leg.team]:undefined;
        if(leg.team&&!team)return pending;
        const statMarket=leg.market==='player_reception_tds'?'player_receiving_tds':leg.market;
        const players=(await freeStats.get(season)!).filter(row=>row.completed&&row.gameId===game.game_id&&row.playerId&&
          name(row.name)===name(leg.player)&&(!team||canonical(row.team)===canonical(team))&&
          [canonical(home),canonical(away)].includes(canonical(row.team))&&
          canonical(row.opp)===(canonical(row.team)===canonical(home)?canonical(away):canonical(home))&&
          row.availableMarkets?.includes(statMarket)&&supportsStatMarket(row,statMarket)&&!row.participationConflict);
        if(players.length!==1)return {...pending,reason:'free-player-stat-unverified'};
        if(leg.market==='player_anytime_td'){
          if(leg.side!=='Yes'||leg.line!==null)return {...pending,reason:'free-player-stat-unverified'};
          const touchdowns=verifiedFanDuelAnytimeTd(players[0]);
          if(touchdowns===undefined)return {...pending,reason:'free-player-stat-unverified'};
          actual=touchdowns;
        }else actual=statOf(players[0],statMarket);
      }
      if(!Number.isFinite(actual))return pending;
      const proof={resultSource,resultGameId:leg.event,resultDate:leg.kickoff,identityMethod};
      if(leg.market!=='h2h'&&contractPush(actual,leg.side,leg.line))return {...pending,...proof,status:'push',actual,reason:'verified-final-result'};
      return {...pending,...proof,status:'settled',actual,hit:(leg.market==='h2h'?actual===1:contractHit(actual,leg.side,leg.line))?1:0,reason:'verified-final-result'};
    }catch{providerErrors.add('Free NFL final statistics unavailable; unresolved picks remain pending.');return pending;}
  }
  // Use the public NBA schedule and final box score independently of metered odds.
  const nbaDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
  const loadPublicResult=publicResultLoader(db,f,now);
  async function freeNbaGrade(leg:Pick):Promise<LegGrade>{
    const pending=pendingSportsGrade(leg);
    if(!supportsEspnNbaMarket(leg.market)||leg.sportKey!==SPORT_FEEDS.NBA.key)return {...pending,reason:'free-player-stat-unverified'};
    try{
      const day=nbaDay.format(Date.parse(leg.kickoff)).replaceAll('-','');
      const root='https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
      const schedule=await loadPublicResult('sports-paper-espn-nba-scoreboard:v1:'+day,root+'/scoreboard?dates='+day,10*60_000);
      const event=verifiedEspnNbaEvent(schedule,leg);
      if(!event)return {...pending,reason:'free-result-event-unverified'};
      if(!event.final)return {...pending,reason:'event-not-final'};
      const summary=await loadPublicResult('sports-paper-espn-nba-summary:v1:'+event.id,root+'/summary?event='+event.id,15*60_000);
      const result=verifiedEspnNbaResult(summary,event.id,leg);
      if(!result)return {...pending,reason:'free-player-stat-unverified'};
      const proof={resultSource:'espn',resultGameId:leg.event,resultDate:leg.kickoff,
        identityMethod:'exact-scoreboard-espn-nba-match:'+event.id,resolvedPlayerId:result.espnPlayerId};
      if('void' in result)return {...pending,...proof,status:'void',reason:'verified-player-did-not-play'};
      const actual=result.actual;
      if(leg.market!=='h2h'&&contractPush(actual,leg.side,leg.line))return {...pending,...proof,status:'push',actual,reason:'verified-final-result'};
      return {...pending,...proof,status:'settled',actual,hit:(leg.market==='h2h'?actual===1:contractHit(actual,leg.side,leg.line))?1:0,reason:'verified-final-result'};
    }catch(error){
      providerErrors.add(explainResultFailure('NBA',error));
      return {...pending,reason:'public-result-fetch-failed'};
    }
  }
  async function freeMmaGrade(leg:Pick):Promise<LegGrade>{
    const pending=pendingSportsGrade(leg);
    if(!supportsEspnMmaMarket(leg.market)||!isEspnMmaSport(leg.sportKey))return {...pending,reason:'free-player-stat-unverified'};
    try{
      const dates=mmaScoreboardDates(leg.kickoff);
      if(!dates)return {...pending,reason:'free-result-event-unverified'};
      const root='https://site.api.espn.com/apis/site/v2/sports/mma/ufc';
      const schedule=await loadPublicResult('sports-paper-espn-ufc-scoreboard:v1:'+dates,root+'/scoreboard?dates='+dates,10*60_000);
      const event=verifiedEspnMmaEvent(schedule,leg);
      if(!event)return {...pending,reason:'free-result-event-unverified'};
      if(!event.final)return {...pending,reason:'event-not-final'};
      if(!event.winnerId)return {...pending,reason:'final-stat-unavailable-or-unverified'};
      const url='https://site.web.api.espn.com/apis/common/v3/sports/mma/ufc/fightcenter/'+event.cardId+'?region=us&lang=en&contentorigin=espn';
      const summary=await loadPublicResult('sports-paper-espn-ufc-card:v1:'+event.cardId,url,15*60_000);
      const result=verifiedEspnMmaResult(summary,event,leg);
      if(!result)return {...pending,reason:'free-player-stat-unverified'};
      const proof={resultSource:'espn',resultGameId:leg.event,resultDate:leg.kickoff,
        identityMethod:'verified-espn-ufc-bout:'+event.cardId+':'+event.boutId,resolvedPlayerId:result.espnPlayerId};
      const actual=result.actual;
      if(leg.market!=='h2h'&&contractPush(actual,leg.side,leg.line))return {...pending,...proof,status:'push',actual,reason:'verified-final-result'};
      return {...pending,...proof,status:'settled',actual,hit:(leg.market==='h2h'?actual===1:contractHit(actual,leg.side,leg.line))?1:0,reason:'verified-final-result'};
    }catch(error){
      providerErrors.add(explainResultFailure('UFC',error));
      return {...pending,reason:'public-result-fetch-failed'};
    }
  }
  const lineups=new Map<number,unknown>();
  const schedules=new Map<string,unknown>();
  const providerErrors = new Set<string>();
  let checked = 0, paused = false;
  for (const row of rows) {
    const sport = row.sport==='nfl-snapshot'?'NFL':row.sport.toUpperCase();
    if (!isPaperSport(sport)) continue;
    const quotaStats=allowStatsQuota&&(sport==='NBA'||sport==='MMA');
    const legs = JSON.parse(row.legs_json) as Pick[];
    const terms=JSON.parse(row.ticket_json) as SportsPaperTerms;
    if (!legs.some(leg => Date.parse(leg.kickoff) < now)) continue;
    const previous = JSON.parse(row.previous) as LegGrade[];
    const grades: LegGrade[] = [];
    for (const [index,leg] of legs.entries()) {
      if(quotaStats&&previous[index]&&previous[index].status!=='pending'){grades.push(previous[index]);continue;}
      const startedAlready=Date.parse(leg.kickoff)<now;
      const numericEvent=/^\d+$/.test(leg.event);
      if (!startedAlready || !numericEvent) {
        const prior=previous[index];
        // PropLine's stats URL requires a numeric event ID. Public result adapters
        // independently match the saved game/fighter pair and date, so opaque
        // provider IDs accepted at ticket creation need not block those lookups.
        const publicMatch=startedAlready&&typeof leg.event==='string'&&leg.event.trim().length>0&&
          ((sport==='NBA'&&leg.sportKey===SPORT_FEEDS.NBA.key&&supportsEspnNbaMarket(leg.market))||
           (sport==='MMA'&&isEspnMmaSport(leg.sportKey)&&supportsEspnMmaMarket(leg.market)));
        const grade=publicMatch?(sport==='NBA'?await freeNbaGrade(leg):await freeMmaGrade(leg)):
          {...pendingSportsGrade(leg),reason:Date.parse(leg.kickoff)>=now?'awaiting-kickoff':'unsupported-or-invalid-event-id'};
        grades.push(prior&&prior.status!=='pending'&&grade.status==='pending'?prior:grade);
        continue;
      }
      const cacheKey = `sports-paper-stats:v1:${sport}:${leg.event}`;
      if (!results.has(cacheKey)) {
        const cached = db.prepare('SELECT value,fetched_at FROM cache WHERE key=?').get(cacheKey) as {value:string;fetched_at:number}|undefined;
        let result: unknown = cached ? JSON.parse(cached.value) : null;
        // Bind alias evidence to the exact bytes saved by the event-specific
        // HTTP 200 request. Old raw caches without request evidence remain untrusted.
        const evidenceKey=cacheKey+':verified-request';
        const cachedEvidence=db.prepare('SELECT value,fetched_at FROM cache WHERE key=?').get(evidenceKey) as {value:string;fetched_at:number}|undefined;
        const cachedIdentity=cached&&cachedEvidence&&cachedEvidence.fetched_at===cached.fetched_at&&
          cachedEvidence.value===statsDigest(cached.value)?canonicalStatsIdentity(sport,leg.event,result):undefined;
        let verifiedIdentity=cachedIdentity;
        const terminal=['final','cancelled'].includes(String(object(result).status));
        const ttl=quotaStats?(terminal?6*3600_000:60*60_000):terminal&&!selectedSport ? 6*3600_000 : 15*60_000;
        if (key && (!oddsCacheOnly()||quotaStats) && !paused && (!cached || now-cached.fetched_at >= ttl)) {
          try {
            if(quotaStats){
              // Shared durable daily cap across manual checks, books and the collector.
              // Do not spend quota on live or recently started events.
              if(now-Date.parse(leg.kickoff)<3*3600_000){deferred.set(cacheKey,'propline-recent-start');results.set(cacheKey,result);}
              else if(!quotaPriority.has(cacheKey)||statsAttempts>=PAPER_STATS_CHECK_LIMIT||db.transaction(()=>takeRequestSlot(db,PAPER_STATS_BUCKET,PAPER_STATS_DAILY_LIMIT,DAY_MS,now)).immediate()!==null){
                providerErrors.add('Daily or per-check PropLine results allowance reached. Remaining picks will be checked later.');
                deferred.set(cacheKey,'propline-results-deferred');
                results.set(cacheKey,result);
              }else statsAttempts++;
            }
            if(!results.has(cacheKey)){
            const url = `${PROPLINE_BASE}/sports/${SPORT_FEEDS[sport].key}/events/${leg.event}/stats`;
            const response = await meteredFetch(db,'propline',key,f,()=>now,quotaStats,quotaStats?PAPER_STATS_DAILY_LIMIT:undefined)(url,{headers:{'X-API-Key':key},redirect:'error',signal:AbortSignal.timeout(8000),cache:'no-store'});
            if (response.status === 429 || response.status === 401 || response.status === 403) paused = true;
            if (!response.ok && response.status !== 404) throw new Error('PropLine stats unavailable');
            result = response.ok ? await response.json() : null;
            if (JSON.stringify(result).includes(key)) throw new Error('Unsafe response');
            const serialized=JSON.stringify(result);
            const observedIdentity=response.status===200&&!response.redirected?canonicalStatsIdentity(sport,leg.event,result):undefined;
            db.transaction(()=>{
              const put=db.prepare('INSERT INTO cache(key,value,fetched_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,fetched_at=excluded.fetched_at WHERE excluded.fetched_at>=cache.fetched_at');
              const written=put.run(cacheKey,serialized,now);
              if(written.changes&&(sport==='NBA'||sport==='MMA')){
                // Clear old evidence when the new body was not a canonical-ID response.
                put.run(evidenceKey,observedIdentity?statsDigest(serialized):'',now);
              }
            }).immediate();
            verifiedIdentity=observedIdentity;
            }
          } catch {
            paused = true;
            result = cached ? JSON.parse(cached.value) : null;
            verifiedIdentity=cachedIdentity;
            providerErrors.add('PropLine box scores unavailable. Verified prior paper grades were retained.');
            if(quotaStats)deferred.set(cacheKey,'propline-results-unavailable');
          }
        } else if (sport!=='NBA' && sport!=='MMA' && oddsCacheOnly() && !cached) providerErrors.add('Sports paper grading is cache-only and no cached result exists. No metered request was made.');
        else if (sport!=='NBA' && sport!=='MMA' && !key && !cached) providerErrors.add('PropLine box scores are not configured for sports paper grading.');
        if(quotaStats&&paused&&!cached&&!results.has(cacheKey)&&!deferred.has(cacheKey))deferred.set(cacheKey,'propline-results-deferred');
        results.set(cacheKey,result);
        if(verifiedIdentity)verifiedIdentities.set(cacheKey,verifiedIdentity);
      }
      const result=results.get(cacheKey);
      let started:boolean|undefined;
      if(terms.book==='underdog'&&sport==='MLB'&&leg.market.startsWith('batter_')&&object(result).status==='final'){
        let pk=leg.mlbGamePk??object(result).mlb_game_pk;
        if(pk==null){
          const date=new Date(leg.kickoff).toISOString().slice(0,10);
          if(!schedules.has(date)){
            const startDate=new Date(Date.parse(leg.kickoff)-86400000).toISOString().slice(0,10);
            try{
              const response=await f(`https://statsapi.mlb.com/api/v1/schedule?sportId=1&startDate=${startDate}&endDate=${date}`,{signal:AbortSignal.timeout(8000),redirect:'error'});
              if(!response.ok)throw new Error();
              schedules.set(date,await response.json());
            }catch{schedules.set(date,null);providerErrors.add('MLB schedule unavailable. Underdog batter picks without verified starts remain pending.');}
          }
          pk=mlbGameId(schedules.get(date),leg);
        }
        if(typeof pk==='number'&&Number.isSafeInteger(pk)&&pk>0){
          if(!lineups.has(pk)){
            try{
              const response=await f(`https://statsapi.mlb.com/api/v1/game/${pk}/boxscore`,{signal:AbortSignal.timeout(8000),redirect:'error'});
              if(!response.ok)throw new Error();
              lineups.set(pk,await response.json());
            }catch{lineups.set(pk,null);providerErrors.add('MLB starting lineups unavailable. Underdog batter picks without verified starts remain pending.');}
          }
          started=mlbStarted(lineups.get(pk),leg);
        }
      }
      let grade = gradeSportsLeg(leg,sport,result,terms.book,started,row.created_at,verifiedIdentities.get(cacheKey));
      if(quotaStats&&key&&result==null&&grade.status==='pending')grade={...grade,reason:deferred.get(cacheKey)??'propline-no-final-returned'};
      if(sport==='NFL'&&grade.status==='pending')grade=await freeNflGrade(leg);
      // With the approved PropLine allowance, do not retry the blocked ESPN
      // scoreboard for numeric provider IDs. Leave unavailable stats pending.
      if(sport==='NBA'&&grade.status==='pending'&&(!quotaStats||!key))grade=await freeNbaGrade(leg);
      if(sport==='MMA'&&grade.status==='pending'&&(!quotaStats||!key))grade=await freeMmaGrade(leg);
      grades.push(grade.status==='pending' && previous[index]?.status!=='pending' ? previous[index] ?? grade : grade);
    }
    const outcome = sportsPaperReturn(legs,grades,row.stake_cents,terms);
    const state = {status:outcome.status, legs_json:JSON.stringify(grades), finalized:Number(outcome.finalized)};
    db.transaction(()=>{
      const latest = db.prepare('SELECT status,legs_json,finalized,checked_at FROM paper_ticket_grades WHERE ticket_id=?').get(row.id) as typeof state & {checked_at:number};
      if (latest.checked_at>now || latest.legs_json!==row.previous) return;
      if (latest.status!==state.status || latest.legs_json!==state.legs_json || latest.finalized!==state.finalized) {
        db.prepare('INSERT INTO paper_grade_events(ticket_id,checked_at,previous_json,result_json) VALUES(?,?,?,?)').run(row.id,now,JSON.stringify(latest),JSON.stringify(state));
      }
      db.prepare('UPDATE paper_ticket_grades SET status=?,legs_json=?,finalized=?,checked_at=? WHERE ticket_id=?').run(state.status,state.legs_json,state.finalized,now,row.id);
    }).immediate();
    checked++;
  }
  return {checked,providerErrors:[...providerErrors],...(allowStatsQuota?{statsRequestsAttempted:statsAttempts}:{})};
}
