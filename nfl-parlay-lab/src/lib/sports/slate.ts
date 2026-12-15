import { americanToDecimal } from '../odds.ts';
import { PAPER_STRATEGIES } from '../paper.ts';
import {acceptsEntryCount,dfsMultiplier,type EntryMode} from './dfs.ts';
import {projectionStats} from './projectionMarkets.ts';

export const BOOKS = ['fanduel', 'prizepicks', 'underdog'] as const;
export type Book = typeof BOOKS[number];

export const SPORT_FEEDS = {
  NFL: { key: 'football_nfl', markets: 'h2h,player_pass_yds,player_rush_yds,player_reception_yds' },
  NBA: { key: 'basketball_nba', markets: 'h2h,player_points,player_rebounds,player_assists,player_threes' },
  MLB: { key: 'baseball_mlb', markets: 'h2h,batter_hits,pitcher_strikeouts,batter_total_bases,batter_home_runs' },
  MMA: { key: 'mma_mixed_martial_arts', markets: 'h2h,total_rounds,player_significant_strikes,player_takedowns' },
} as const;
export type FeedSport = keyof typeof SPORT_FEEDS;

export type Pick = { key: string; event: string; sportKey: string; matchup: string; player: string; market: string; side: string; line: number | null; decimal: number; odds: number; kickoff: string; home: string; away: string; playerId: string | null; observedAt: string; team?:string; baseDfs?:boolean; mlbGamePk?:number; lineType?:string; tier?:string; pickMultiplier?:number; entryRestriction?:string };
export const slateCacheKey=(sport:FeedSport,book:Book)=>`sports-slate:${book==='fanduel'?'v1':'dfs-v1'}:${sport}`;
const object = (input: unknown): Record<string, unknown> => input && typeof input === 'object' ? input as Record<string, unknown> : {};
const array = (input: unknown): unknown[] => Array.isArray(input) ? input : [];
const identity = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function participants(pick:Pick,sport:FeedSport):string[]{
  const names=pick.player?[pick.player]:sport==='MMA'
    ? pick.market==='h2h'?[pick.side]:[pick.home,pick.away]
    : [];
  return [
    ...(pick.market==='h2h'?[`moneyline:${JSON.stringify([
      ...[identity(pick.home),identity(pick.away)].sort(),
      ...(sport==='MLB'?[pick.mlbGamePk??pick.kickoff]:[]),
    ])}`]:[]),
    ...names.map(name=>`name:${identity(name.normalize('NFKD').replace(/\p{M}/gu,''))}`),
    ...(pick.player&&pick.playerId?[`id:${pick.playerId}`]:[]),
  ];
}

export const paperProjection=(pick:Pick)=>!!(pick.baseDfs&&!pick.entryRestriction&&pick.team);

export function canAddProjection(legs:Pick[],pick:Pick) {
  return paperProjection(pick)&&legs.every(leg=>identity(leg.player)!==identity(pick.player)&&
    (!pick.playerId||leg.playerId!==pick.playerId));
}

/** Shared custom sportsbook ticket eligibility, also rechecked against the server's scoped cache. */
export function canAddSportsbookPick(legs:Pick[],pick:Pick,sport:FeedSport,count:number,singleGame:boolean){
  if(!sportsbookMarkets(sport).includes(pick.market)||!Number.isFinite(pick.decimal)||pick.decimal<=1||
    !Number.isSafeInteger(pick.odds)||Math.abs(pick.odds)<100||legs.length>=count||legs.some(leg=>leg.key===pick.key))return false;
  const people=participants(pick,sport);
  if(legs.some(leg=>participants(leg,sport).some(person=>people.includes(person))))return false;
  const limit=sport==='MMA'?1:sport==='NFL'&&singleGame?count:3;
  return legs.filter(leg=>leg.event===pick.event).length<limit;
}

export const hasDifferentTeams=(legs:Pick[])=>new Set(legs.map(leg=>identity(leg.team??''))).size>=2;
export function sportsbookMarkets(sport:FeedSport){
  const configured=SPORT_FEEDS[sport].markets.split(',');
  return [...new Set([...configured,...Object.keys(projectionStats[sport]),...(sport==='NFL'?['player_anytime_td']:[])])];
}

export type NbaPlayerResolver = (player:string, playerId:unknown, home:string, away:string) =>
  {team:string;playerId:string}|undefined;

export type SlateDiagnostics={staleQuotes:number;missingPlayers:number;unverifiedPlayers:number};

export function slatePicks(data: unknown, sport: FeedSport, book: Book, now = Date.now(), resolveNbaPlayer?:NbaPlayerResolver,diagnostics?:SlateDiagnostics): Pick[] {
  const markets = new Set(sportsbookMarkets(sport));
  const picks = new Map<string, Pick>();
  const conflicts = new Set<string>();
  for (const value of array(data)) {
    const e = object(value);
    if ((typeof e.id !== 'number' && typeof e.id !== 'string') || !e.id || e.redacted===true || e.suspended===true || e.active===false || e.live === true || e.completed===true ||
        typeof e.status==='string'&&['final','completed','cancelled','canceled','in_progress','postponed'].includes(e.status.toLowerCase()) ||
        typeof e.commence_time !== 'string' || !(Date.parse(e.commence_time) > now) ||
        typeof e.home_team !== 'string' || typeof e.away_team !== 'string') continue;
    const event = String(e.id);
    for (const b of array(e.bookmakers).map(object).filter(b => b.key === book&&!b.redacted&&!b.suspended&&b.active!==false&&!b.suspended_at)) {
      for (const m of array(b.markets).map(object)) {
        if (typeof m.key !== 'string' || (book==='fanduel'&&!markets.has(m.key)) || m.suspended_at || m.redacted || m.suspended===true || m.active===false || m.period && m.period !== 'full') continue;
        for (const o of array(m.outcomes).map(object)) {
          if (typeof o.name !== 'string' || o.suspended_at || o.redacted || o.suspended===true || o.active===false || (book==='fanduel' && (typeof o.price !== 'number' || !Number.isSafeInteger(o.price) || Math.abs(o.price)<100 || Math.abs(o.price)>100000))) continue;
          const timestamp = o.last_seen_at ?? m.last_update ?? b.last_update;
          if (typeof timestamp !== 'string' || !(Date.parse(timestamp) <= now && Date.parse(timestamp) >= now - 1_800_000)){
            if(diagnostics)diagnostics.staleQuotes++;
            continue;
          }
          if((book!=='fanduel'||sport!=='NFL')&&(e.redacted||b.redacted||m.redacted||o.redacted||
            (e.sport_key!=null&&e.sport_key!==SPORT_FEEDS[sport].key&&!(sport==='MMA'&&e.sport_key==='mma_ufc'))||
            !/(Z|[+-]\d\d:\d\d)$/i.test(timestamp)||
            (o.last_seen_at!=null&&m.last_update!=null&&Date.parse(timestamp)!==Date.parse(String(m.last_update)))))continue;
          const line = typeof o.point === 'number' && Number.isFinite(o.point) ? o.point : null;
          const player = typeof o.description === 'string' ? o.description.trim() : '';
          const gameMarket = m.key === 'h2h' || m.key === 'total_rounds';
          const scorer=sport==='NFL'&&book==='fanduel'&&m.key==='player_anytime_td';
          // PropLine publishes a name/description match with null point for named scorer offers.
          const namedScorer=scorer&&line===null&&o.point==null&&!!identity(player)&&
            (o.name==='Yes'||identity(o.name)===identity(player));
          const side=namedScorer?'Yes':o.name;
          if(book!=='fanduel'&&gameMarket)continue;
          if(!gameMarket&&!identity(player)){
            if(diagnostics)diagnostics.missingPlayers++;
            continue;
          }
          if(book==='prizepicks'&&o.allowed_wager_types!=null&&o.allowed_wager_types!=='under_or_over'&&
            !(o.allowed_wager_types==='over'&&o.name==='Over'))continue;
          if (m.key === 'h2h' ? book !== 'fanduel' || ![e.home_team, e.away_team].includes(o.name)
            : scorer ? !namedScorer : !['Over', 'Under'].includes(o.name) || line === null || (!gameMarket && !identity(player))) continue;
          const key = JSON.stringify([event, identity(player), m.key, side, line]);
          const odds=book==='fanduel'?o.price as number:0;
          const suppliedTeam=sport==='MMA'?[e.home_team,e.away_team].find(fighter=>identity(fighter)===identity(player))
            : [e.home_team,e.away_team].find(value=>value===o.player_team);
          const rosterPlayer=sport==='NBA'&&book!=='fanduel'&&resolveNbaPlayer
            ?resolveNbaPlayer(player,o.player_id,e.home_team,e.away_team):undefined;
          if(sport==='NBA'&&book!=='fanduel'&&resolveNbaPlayer&&(!rosterPlayer||suppliedTeam&&suppliedTeam!==rosterPlayer.team)){
            if(diagnostics)diagnostics.unverifiedPlayers++;
            continue;
          }
          const team=sport==='NBA'&&book!=='fanduel'&&resolveNbaPlayer
            ?rosterPlayer&&(!suppliedTeam||suppliedTeam===rosterPlayer.team)?rosterPlayer.team:undefined
            :suppliedTeam;
          const tier=o.dfs_odds_type??m.dfs_odds_type;
          const lineType=o.line_type??m.line_type;
          const pickMultiplier=typeof o.payout_multiplier==='number'&&Number.isFinite(o.payout_multiplier)?o.payout_multiplier:undefined;
          const baseDfs=book==='prizepicks'?tier==='standard':book==='underdog'?pickMultiplier===1:undefined;
          const entryRestriction=book==='fanduel'?undefined:!Object.hasOwn(projectionStats[sport],m.key)||lineType==='milestone'?'Unsupported grading market'
            : !team?'Team eligibility unavailable'
            : !baseDfs||lineType==='alternate'?'Entry payout unavailable'
            : book==='underdog'&&sport==='MLB'&&m.key.startsWith('batter_')&&!/^mlb:\d+$/.test(String(o.player_id))
              ?'Starting lineup verification unavailable':undefined;
          const pick:Pick = { key, event, sportKey:typeof e.sport_key==='string'?e.sport_key:SPORT_FEEDS[sport].key, matchup: `${e.away_team} vs ${e.home_team}`, player, market: m.key, side, line, decimal: book==='fanduel'?americanToDecimal(odds):0, odds, kickoff: e.commence_time, home: e.home_team, away: e.away_team, playerId: rosterPlayer?.playerId??(typeof o.player_id === 'string' ? o.player_id : null), observedAt: timestamp, team,
            ...(book==='fanduel'?{}:{baseDfs,lineType:typeof lineType==='string'?lineType:undefined,tier:typeof tier==='string'?tier:undefined,pickMultiplier,entryRestriction}),
            mlbGamePk:typeof e.mlb_game_pk==='number'&&Number.isSafeInteger(e.mlb_game_pk)&&e.mlb_game_pk>0?e.mlb_game_pk:undefined };
          const previous = picks.get(key);
          if(book!=='fanduel'&&previous&&[previous.team,previous.playerId,previous.kickoff,previous.home,previous.away,previous.tier,previous.lineType,previous.pickMultiplier]
            .some((value,index)=>value!==[pick.team,pick.playerId,pick.kickoff,pick.home,pick.away,pick.tier,pick.lineType,pick.pickMultiplier][index]))conflicts.add(key);
          if (!previous || previous.decimal > pick.decimal || (!previous.baseDfs && pick.baseDfs)) picks.set(key, pick);
        }
      }
    }
  }
  return [...picks.values()].filter(pick=>!conflicts.has(pick.key));
}

// Find a complete ticket when a player can fill slots in multiple events.
function sportsbookLegs(ranked: Pick[], count: number, participant: (pick: Pick) => string, eventLimit: number) {
  const groups = new Map<string, Pick[]>();
  for (const pick of ranked) {
    const key = participant(pick);
    const choices = groups.get(key) ?? [];
    choices.push(pick);
    groups.set(key, choices);
  }
  const slots = new Map<string, {key: string; pick: Pick}[]>();
  function place(key: string, seen: Set<string>): boolean {
    for (const pick of groups.get(key)!) {
      if (seen.has(pick.event)) continue;
      const event = slots.get(pick.event) ?? [];
      if (event.length < eventLimit) {
        event.push({key, pick});
        slots.set(pick.event, event);
        return true;
      }
    }
    for (const pick of groups.get(key)!) {
      if (seen.has(pick.event)) continue;
      seen.add(pick.event);
      const event = slots.get(pick.event)!;
      const index = event.findIndex(previous => place(previous.key, seen));
      if (index >= 0) {
        event[index] = {key, pick};
        return true;
      }
    }
    return false;
  }
  let selected = 0;
  for (const key of groups.keys()) {
    if (place(key, new Set()) && ++selected === count) break;
  }
  const chosen = new Set([...slots.values()].flat().map(({pick}) => pick));
  return ranked.filter(pick => chosen.has(pick));
}

export function slateOptions(picks: Pick[], sport: FeedSport, book: Book, count: number,mode:EntryMode='standard',research=false) {
  if (!acceptsEntryCount(book,mode,count)) throw new RangeError('Pick count is outside the entry limits.');
  const nbaResearch=research&&sport==='NBA'&&book==='underdog';
  const available = new Map(picks.filter(pick=>book==='fanduel'||paperProjection(pick)||nbaResearch&&
    pick.team&&pick.playerId&&pick.entryRestriction==='Entry payout unavailable'&&
    typeof pick.pickMultiplier==='number'&&pick.pickMultiplier>0&&pick.tier!=='promo').map(pick => [pick.key, pick]));
  const rank=(pool:Pick[],index:number)=>pool.sort((a, b) => {
    // DFS prices are excluded from strategy ranking and payout calculations.
      if (book === 'fanduel') {
        if (index === 0) return a.decimal - b.decimal || a.key.localeCompare(b.key);
        if (index === 1) return Math.abs(a.decimal - 2) - Math.abs(b.decimal - 2) || a.key.localeCompare(b.key);
        if (index === 2) return Math.abs(a.decimal - 3) - Math.abs(b.decimal - 3) || a.key.localeCompare(b.key);
        return b.decimal - a.decimal || a.key.localeCompare(b.key);
      }
      const preferred=index%2===0?'Over':'Under';
      return Number(b.side===preferred)-Number(a.side===preferred) || a.key.localeCompare(b.key);
  });
  const people=new Map([...available.values()].map(pick=>[pick.key,participants(pick,sport)]));
  const aliases = new Map<string, string>();
  const canonical = (key: string): string => {
    while (aliases.has(key)) key = aliases.get(key)!;
    return key;
  };
  if (sport === 'NFL' && book === 'fanduel') for (const keys of people.values()) {
    if (keys.length !== 2) continue;
    const [first, second] = keys.map(canonical);
    if (first !== second) aliases.set(second, first);
  }
  const identities=(pick:Pick)=>(people.get(pick.key)??[]).map(canonical);
  const nflSingleGame = sport==='NFL' && book==='fanduel' && new Set(picks.map(pick=>pick.event)).size===1;
  const eventLimit = nflSingleGame ? count : 3;
  const fits=(legs:Pick[],pick:Pick)=>!legs.some(leg=>identities(leg).some(person=>identities(pick).includes(person)))&&
    (!pick.player&&pick.market==='h2h'? !legs.some(leg=>leg.event===pick.event&&leg.market==='h2h'):true)&&
    (book!=='fanduel'||legs.filter(leg=>leg.event===pick.event).length<(sport==='MMA'?1:eventLimit))&&
    (book==='fanduel'||(nbaResearch||canAddProjection(legs,pick))&&(legs.length<count-1||hasDifferentTeams([...legs,pick])));
  function allocatePair(ranked:Pick[][]){
    const paired:Pick[][]=[[],[]];
    // Allocate the first two entries together so the first ranked strategy
    // cannot consume all of the usable selections from a thin slate.
    const used=new Set<string>();
    const usedPeople=new Set<string>();
    for(let slot=0;slot<count;slot++){
      for(const index of [0,1]){
        const pick=ranked[index].find(candidate=>!used.has(candidate.key)&&
          !identities(candidate).some(person=>usedPeople.has(person))&&fits(paired[index],candidate));
        if(pick){
          paired[index].push(pick);
          used.add(pick.key);
          identities(pick).forEach(person=>usedPeople.add(person));
        }
      }
    }
    return paired;
  }
  let paired:Pick[][]=[[],[]];
  if(sport!=='NFL'){
    const ranked=[0,1].map(index=>rank([...available.values()],index));
    paired=allocatePair(ranked);
    if(paired.some(legs=>legs.length<count)){
      // Use events that can feed both tickets before spending singletons.
      const eventPlayers=new Map<string,Set<string>>();
      for(const pick of available.values()){
        const names=eventPlayers.get(pick.event)??new Set<string>();
        const key=pick.playerId?`id:${pick.playerId}`:identities(pick).join('|')||pick.key;
        names.add(key);
        eventPlayers.set(pick.event,names);
      }
      paired=allocatePair(ranked.map(pool=>pool.sort((a,b)=>eventPlayers.get(b.event)!.size-eventPlayers.get(a.event)!.size)));
    }
  }
  const hasPair=paired.every(legs=>legs.length===count);
  return PAPER_STRATEGIES.map((label, index) => {
    const pool = rank([...available.values()], index);
    const legs: Pick[] = sport === 'NFL' && book === 'fanduel'
      ? sportsbookLegs(pool, count, pick => identities(pick)[0] ?? pick.key, eventLimit)
      : hasPair && index < 2 ? paired[index] : [];

    if(!legs.length && sport==='NFL' && book!=='fanduel'){
      // An all-game or explicitly multi-game slate should not be exhausted
      // one matchup at a time simply because DFS quotes sort alphabetically.
      // Preserve provider eligibility and allow single-game tickets when only
      // one eligible event was selected or remains.
      while(legs.length<count){
        const eventCounts=new Map<string,number>();
        for(const leg of legs)eventCounts.set(leg.event,(eventCounts.get(leg.event)??0)+1);
        let best:Pick|undefined;
        for(const candidate of pool){
          if(!fits(legs,candidate))continue;
          if(!best || (eventCounts.get(candidate.event)??0)<(eventCounts.get(best.event)??0))best=candidate;
        }
        if(!best)break;
        legs.push(best);
      }
    }else if(!legs.length)for(const pick of pool){
      if(fits(legs,pick))legs.push(pick);
      if(legs.length===count)break;
    }
    const complete = legs.length === count;
    if (complete){
      const usedPeople=new Set(legs.flatMap(identities));
      for(const pick of available.values()){
        if(legs.includes(pick)||identities(pick).some(person=>usedPeople.has(person)))available.delete(pick.key);
      }
    }
    return {
      label: book === 'fanduel' ? label : `Entry ${index + 1}`,
      legs: complete ? legs.map(({decimal, odds, ...pick}) => book === 'fanduel' ? {...pick, decimal, odds} : pick) : [],
      theoreticalDecimal: complete && book === 'fanduel' ? legs.reduce((total, pick) => total * pick.decimal, 1) : null,
      baseMultiplier:complete && !nbaResearch && book!=='fanduel' && legs.every(pick=>pick.baseDfs)
        ? dfsMultiplier(book,mode,count):null,
      missing: complete ? null : `Found ${legs.length} of ${count} eligible picks after excluding players and moneyline matchups already used in this batch and applying ticket rules.`,
    };
  });
}
