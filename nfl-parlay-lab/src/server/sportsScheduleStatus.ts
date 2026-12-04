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
  const response=await f(`https://site.api.espn.com/apis/site/v2/sports/${espnPath[sport]}/scoreboard?dates=${dates}`,options);
  if(!response.ok)return scheduleFailure(sport,new ScheduleProbeError(`HTTP ${response.status}`));
  const events=(await response.json())?.events;
  if(!Array.isArray(events))return scheduleFailure(sport,new ScheduleProbeError('missing events array'));
  const count=events.filter(event=>Date.parse(event?.date)>now&&event?.status?.type?.state==='pre').length;
  return {state:count?'upcoming':'no-upcoming',count,window};
}

class ScheduleProbeError extends Error {}

function scheduleFailure(sport:ScheduleSport,error:unknown):ScheduleStatus {
  const cause=error instanceof Error ? error.cause : null;
  const code=cause && typeof cause==='object' && 'code' in cause ? cause.code : null;
  const reason=error instanceof ScheduleProbeError ? error.message
    : typeof code==='string'&&/^[A-Z0-9_]+$/.test(code) ? code
    : error instanceof SyntaxError ? 'invalid JSON'
    : error instanceof Error&&error.name==='TimeoutError' ? 'timeout'
    : 'request failed';
  console.warn(`[public schedule] ${sport}: ${reason}`);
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
