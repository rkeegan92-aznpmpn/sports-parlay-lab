import type {FeedSport} from '../lib/sports/slate.ts';

const espnPath={NBA:'basketball/nba',MMA:'mma/ufc'} as const;
type ScheduleSport=Exclude<FeedSport,'NFL'>;
type ScheduleStatus={state:'offseason'|'upcoming'|'no-upcoming'|'in-season'|'unavailable';count?:number;window?:'day'|'fortnight'};
const checked=new Map<ScheduleSport,{expires:number;status:ScheduleStatus}>();
const pending=new Map<ScheduleSport,Promise<ScheduleStatus>>();

export async function loadSportsScheduleStatus(sport:ScheduleSport,f:typeof fetch=fetch,now=Date.now()):Promise<ScheduleStatus>{
  const options={signal:AbortSignal.timeout(6500),redirect:'error' as const};
  const day=new Date(now).toISOString().slice(0,10);
  if(sport==='MLB'){
    const response=await f(`https://statsapi.mlb.com/api/v1/seasons/${day.slice(0,4)}?sportId=1`,options);
    if(!response.ok)return {state:'unavailable'};
    const season=(await response.json())?.seasons?.[0];
    const start=season?.seasonStartDate,end=season?.seasonEndDate;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(start)||!/^\d{4}-\d{2}-\d{2}$/.test(end)||start>end)return {state:'unavailable'};
    return {state:day<start||day>end?'offseason':'in-season'};
  }
  const end=new Date(now+14*86400000).toISOString().slice(0,10);
  const window=sport==='NBA'?'day':'fortnight';
  const dates=day.replaceAll('-','')+(window==='day'?'':`-${end.replaceAll('-','')}`);
  const response=await f(`https://site.api.espn.com/apis/site/v2/sports/${espnPath[sport]}/scoreboard?dates=${dates}`,options);
  if(!response.ok)return {state:'unavailable'};
  const events=(await response.json())?.events;
  if(!Array.isArray(events))return {state:'unavailable'};
  const count=events.filter(event=>Date.parse(event?.date)>now&&event?.status?.type?.state==='pre').length;
  return {state:count?'upcoming':'no-upcoming',count,window};
}

export async function sportsScheduleStatus(sport:ScheduleSport):Promise<ScheduleStatus>{
  const cached=checked.get(sport);
  if(cached&&cached.expires>Date.now())return cached.status;
  const active=pending.get(sport);
  if(active)return active;
  const task=loadSportsScheduleStatus(sport).catch(()=>({state:'unavailable'} as const));
  pending.set(sport,task);
  try{
    const status=await task;
    checked.set(sport,{status,expires:Date.now()+15*60000});
    return status;
  }finally{pending.delete(sport);}
}
