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

export const paperProjection=(pick:Pick)=>!!(pick.baseDfs&&!pick.entryRestriction&&pick.team);

export function canAddProjection(legs:Pick[],pick:Pick) {
  return paperProjection(pick)&&legs.every(leg=>leg.event!==pick.event&&identity(leg.player)!==identity(pick.player)&&
    (!pick.playerId||leg.playerId!==pick.playerId));
}

export const hasDifferentTeams=(legs:Pick[])=>new Set(legs.map(leg=>identity(leg.team??''))).size>=2;

export function slatePicks(data: unknown, sport: FeedSport, book: Book, now = Date.now()): Pick[] {
  const markets = new Set<string>(SPORT_FEEDS[sport].markets.split(','));
  const picks = new Map<string, Pick>();
  const conflicts = new Set<string>();
  for (const value of array(data)) {
    const e = object(value);
    if ((typeof e.id !== 'number' && typeof e.id !== 'string') || !e.id || e.live === true ||
        typeof e.commence_time !== 'string' || !(Date.parse(e.commence_time) > now) ||
        typeof e.home_team !== 'string' || typeof e.away_team !== 'string') continue;
    const event = String(e.id);
    for (const b of array(e.bookmakers).map(object).filter(b => b.key === book)) {
      for (const m of array(b.markets).map(object)) {
        if (typeof m.key !== 'string' || (book==='fanduel'&&!markets.has(m.key)) || m.suspended_at || m.period && m.period !== 'full') continue;
        for (const o of array(m.outcomes).map(object)) {
          if (typeof o.name !== 'string' || o.suspended_at || (book==='fanduel' && (typeof o.price !== 'number' || !Number.isFinite(o.price) || Math.abs(o.price)<100))) continue;
          const timestamp = o.last_seen_at ?? m.last_update ?? b.last_update;
          if (typeof timestamp !== 'string' || !(Date.parse(timestamp) <= now && Date.parse(timestamp) >= now - 1_800_000)) continue;
          if(book!=='fanduel'&&(e.redacted||b.redacted||m.redacted||o.redacted||
            (e.sport_key!=null&&e.sport_key!==SPORT_FEEDS[sport].key&&!(sport==='MMA'&&e.sport_key==='mma_ufc'))||
            !/(Z|[+-]\d\d:\d\d)$/i.test(timestamp)||
            (o.last_seen_at!=null&&m.last_update!=null&&Date.parse(timestamp)!==Date.parse(String(m.last_update)))))continue;
          const line = typeof o.point === 'number' && Number.isFinite(o.point) ? o.point : null;
          const player = typeof o.description === 'string' ? o.description.trim() : '';
          const gameMarket = m.key === 'h2h' || m.key === 'total_rounds';
          if(book!=='fanduel'&&(gameMarket||!identity(player)))continue;
          if(book==='prizepicks'&&o.allowed_wager_types!=null&&o.allowed_wager_types!=='under_or_over'&&
            !(o.allowed_wager_types==='over'&&o.name==='Over'))continue;
          if (m.key === 'h2h' ? book !== 'fanduel' || ![e.home_team, e.away_team].includes(o.name)
            : !['Over', 'Under'].includes(o.name) || line === null || (!gameMarket && !identity(player))) continue;
          const key = JSON.stringify([event, identity(player), m.key, o.name, line]);
          const odds=book==='fanduel'?o.price as number:0;
          const team=sport==='MMA'?[e.home_team,e.away_team].find(fighter=>identity(fighter)===identity(player))
            : [e.home_team,e.away_team].find(value=>value===o.player_team);
          const tier=o.dfs_odds_type??m.dfs_odds_type;
          const lineType=o.line_type??m.line_type;
          const pickMultiplier=typeof o.payout_multiplier==='number'&&Number.isFinite(o.payout_multiplier)?o.payout_multiplier:undefined;
          const baseDfs=book==='prizepicks'?tier==='standard':book==='underdog'?pickMultiplier===1:undefined;
          const entryRestriction=book==='fanduel'?undefined:!Object.hasOwn(projectionStats[sport],m.key)||lineType==='milestone'?'Unsupported grading market'
            : !team?'Team eligibility unavailable'
            : !baseDfs||lineType==='alternate'?'Entry payout unavailable'
            : book==='underdog'&&sport==='MLB'&&m.key.startsWith('batter_')&&!/^mlb:\d+$/.test(String(o.player_id))
              ?'Starting lineup verification unavailable':undefined;
          const pick:Pick = { key, event, sportKey:typeof e.sport_key==='string'?e.sport_key:SPORT_FEEDS[sport].key, matchup: `${e.away_team} vs ${e.home_team}`, player, market: m.key, side: o.name, line, decimal: book==='fanduel'?americanToDecimal(odds):0, odds, kickoff: e.commence_time, home: e.home_team, away: e.away_team, playerId: typeof o.player_id === 'string' ? o.player_id : null, observedAt: timestamp, team,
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

export function slateOptions(picks: Pick[], sport: FeedSport, book: Book, count: number,mode:EntryMode='standard') {
  if (!acceptsEntryCount(book,mode,count)) throw new RangeError('Pick count is outside the entry limits.');
  const available = new Map(picks.filter(pick=>book==='fanduel'||paperProjection(pick)).map(pick => [pick.key, pick]));
  return PAPER_STRATEGIES.map((label, index) => {
    // DFS prices are excluded from strategy ranking and payout calculations.
    const ranked = [...available.values()].sort((a, b) => {
      if (book === 'fanduel') {
        if (index === 0) return a.decimal - b.decimal || a.key.localeCompare(b.key);
        if (index === 1) return Math.abs(a.decimal - 2) - Math.abs(b.decimal - 2) || a.key.localeCompare(b.key);
        if (index === 2) return Math.abs(a.decimal - 3) - Math.abs(b.decimal - 3) || a.key.localeCompare(b.key);
        return b.decimal - a.decimal || a.key.localeCompare(b.key);
      }
      const preferred=index%2===0?'Over':'Under';
      return Number(b.side===preferred)-Number(a.side===preferred) || a.key.localeCompare(b.key);
    });
    const legs: Pick[] = [];
    const events = new Map<string, number>();
    const participants = new Set<string>();
    const teams=new Set<string>();
    for (const pick of ranked) {
      const participant = pick.player ? identity(pick.player) : pick.event;
      const eventCount = events.get(pick.event) ?? 0;
      if (participants.has(participant) || eventCount >= (book!=='fanduel'||sport==='MMA' ? 1 : 3)) continue;
      const team=pick.team&&identity(pick.team);
      if(book!=='fanduel'&&(!team||!canAddProjection(legs,pick)||
        (legs.length===count-1&&teams.size===1&&teams.has(team))))continue;
      legs.push(pick);
      participants.add(participant);
      if(team)teams.add(team);
      events.set(pick.event, eventCount + 1);
      if (legs.length === count) break;
    }
    const complete = legs.length === count;
    if (complete) legs.forEach(pick => available.delete(pick.key));
    return {
      label: book === 'fanduel' ? label : `Entry ${index + 1}`,
      legs: complete ? legs.map(({decimal, odds, ...pick}) => book === 'fanduel' ? {...pick, decimal, odds} : pick) : [],
      theoreticalDecimal: complete && book === 'fanduel' ? legs.reduce((total, pick) => total * pick.decimal, 1) : null,
      baseMultiplier:complete && book!=='fanduel' && legs.every(pick=>pick.baseDfs)
        ? dfsMultiplier(book,mode,count):null,
      missing: complete ? null : `Found ${legs.length} of ${count} eligible unused picks.`,
    };
  });
}
