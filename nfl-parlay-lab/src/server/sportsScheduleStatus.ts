import type {FeedSport} from '../lib/sports/slate.ts';

const espnPath={NBA:'basketball/nba',MMA:'mma/ufc'} as const;
type ScheduleSport=Exclude<FeedSport,'NFL'>;
type ScheduleStatus={state:'offseason'|'upcoming'|'no-upcoming'|'in-season'|'unavailable';count?:number;window?:'day'|'fortnight'};
const checked=new Map<ScheduleSport,{expires:number;status:ScheduleStatus}>();
const pending=new Map<ScheduleSport,Promise<ScheduleStatus>>();
const easternDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});

export async function loadSportsScheduleStatus(sport:ScheduleSport,f:typeof fetch=fetch,now=Date.now()):Promise<ScheduleStatus>{
  const options={signal:AbortSignal.timeout(6500),redirect:'error' as const,cache:'no-store' as const};
  const day=easternDay.format(now);
  if(sport==='MLB'){
    const response=await f(`https://statsapi.mlb.com/api/v1/seasons/${day.slice(0,4)}?sportId=1`,options);
    if(!response.ok)return {state:'unavailable'};
    const season=(await response.json())?.seasons?.[0];
    const start=season?.seasonStartDate,end=season?.seasonEndDate;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(start)||!/^\d{4}-\d{2}-\d{2}$/.test(end)||start>end)return {state:'unavailable'};
    return {state:day<start||day>end?'offseason':'in-season'};
  }
  const end=easternDay.format(now+14*86400000);
  const window=sport==='NBA'?'day':'fortnight';
  const dates=day.replaceAll('-','')+(window==='day'?'':`-${end.replaceAll('-','')}`);
  let count:number;
  try {
    const response=await f(`https://site.api.espn.com/apis/site/v2/sports/${espnPath[sport]}/scoreboard?dates=${dates}`,options);
    if(!response.ok)throw new ScheduleProbeError(`HTTP ${response.status}`);
    const events=(await response.json())?.events;
    if(!Array.isArray(events))throw new ScheduleProbeError('missing events array');
    count=events.filter(event=>Date.parse(event?.date)>now&&event?.status?.type?.state==='pre').length;
  } catch(error) {
    scheduleFailure(sport,error,'ESPN');
    try {
      count=await leagueScheduleCount(sport,day,now,f);
    } catch(fallbackError) {
      return scheduleFailure(sport,fallbackError,sport==='NBA'?'NBA.com':'UFC.com');
    }
  }
  return {state:count?'upcoming':'no-upcoming',count,window};
}

async function leagueScheduleCount(sport:'NBA'|'MMA',day:string,now:number,f:typeof fetch):Promise<number>{
  const url=sport==='NBA'?`https://www.nba.com/games?date=${day}`:'https://www.ufc.com/events';
  const response=await f(url,{signal:AbortSignal.timeout(6500),redirect:'error',cache:'no-store'});
  if(!response.ok)throw new ScheduleProbeError(`HTTP ${response.status}`);
  const html=await response.text();
  if(sport==='NBA'){
    const data=html.match(/<script id="__NEXT_DATA__" type="application\/json">([^<]+)<\/script>/)?.[1];
    if(!data)throw new ScheduleProbeError('missing game data');
    const page=JSON.parse(data)?.props?.pageProps;
    const modules=page?.gameCardFeed?.modules;
    if(page?.hasError!==false||page.selectedDate!==day||!Array.isArray(modules)||modules.some(module=>!Array.isArray(module?.cards))){
      throw new ScheduleProbeError('invalid game feed');
    }
    return new Set(modules.flatMap(module=>module.cards).filter(card=>card?.cardType==='game'&&
      card.cardData?.leagueId==='00'&&card.cardData.gameStatus===1&&Date.parse(card.cardData.gameTimeUtc)>now)
      .map(card=>card.cardData.gameId).filter(id=>typeof id==='string'&&/^\d{10}$/.test(id))).size;
  }
  const cards=[...html.matchAll(/<div\b[^>]*\bclass="[^"]*\bc-card-event--result__date\b[^"]*"[^>]*>/g)];
  const starts=cards.map(([card])=>{
    const slots=[...card.matchAll(/\bdata-(?:main|prelims|early)-card-timestamp="(\d{10})"/g)];
    return Math.min(...slots.map(slot=>Number(slot[1])*1000));
  }).filter(Number.isFinite);
  if(!starts.length)throw new ScheduleProbeError('missing event times');
  return new Set(starts.filter(start=>start>now&&start<=now+14*86400000)).size;
}

class ScheduleProbeError extends Error {}

function scheduleFailure(sport:ScheduleSport,error:unknown,source='MLB Stats API'):ScheduleStatus {
  const cause=error instanceof Error ? error.cause : null;
  const code=cause && typeof cause==='object' && 'code' in cause ? cause.code : null;
  const reason=error instanceof ScheduleProbeError ? error.message
    : typeof code==='string'&&/^[A-Z0-9_]+$/.test(code) ? code
    : error instanceof SyntaxError ? 'invalid JSON'
    : error instanceof Error&&error.name==='TimeoutError' ? 'timeout'
    : 'request failed';
  console.warn(`[public schedule] ${sport} ${source}: ${reason}`);
  return {state:'unavailable'};
}

export async function sportsScheduleStatus(sport:ScheduleSport):Promise<ScheduleStatus>{
  const cached=checked.get(sport);
  if(cached&&cached.expires>Date.now())return cached.status;
  const active=pending.get(sport);
  if(active)return active;
  const task=loadSportsScheduleStatus(sport).catch(error=>scheduleFailure(sport,error));
  pending.set(sport,task);
  try{
    const status=await task;
    checked.set(sport,{status,expires:Date.now()+(status.state==='unavailable'?60_000:15*60_000)});
    return status;
  }finally{pending.delete(sport);}
}
