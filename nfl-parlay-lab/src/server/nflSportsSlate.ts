import type Database from 'better-sqlite3';
import type {Pick} from '../lib/sports/slate.ts';
import {loadSchedule,parseCsv} from '../lib/providers/stats.ts';
import {TEAM_ABBR} from '../lib/service.ts';
import {cachedProviderFetch} from './load.ts';

const easternDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
const scheduleKey='provider:nflverse:game-schedule';
const canonicalTeam=(team:string)=>({LAR:'LA',JAC:'JAX',WSH:'WAS'}[team]??team);
type Schedule=Record<string,string>[];
let pending:Promise<Schedule>|undefined;
let retryAt=0;

export function scopeNflSportsSlate(picks:Pick[],schedule:Schedule){
  const first=picks.reduce<Pick|undefined>((earliest,pick)=>
    !earliest||Date.parse(pick.kickoff)<Date.parse(earliest.kickoff)?pick:earliest,undefined);
  if(!first)return {picks,label:null};
  const firstDay=easternDate.format(Date.parse(first.kickoff));
  const indexes=new Map<string,Map<string,Set<string>>>();
  for(const row of schedule){
    if(!/^\d{4}$/.test(row.season)||!/^\d+$/.test(row.week)||!row.home_team||!row.away_team)continue;
    const day=indexes.get(row.gameday)??new Map<string,Set<string>>();
    const matchup=[canonicalTeam(row.home_team),canonicalTeam(row.away_team)].sort().join(':');
    const weeks=day.get(matchup)??new Set<string>();
    weeks.add(`${row.season} Week ${row.week}`);
    day.set(matchup,weeks);
    indexes.set(row.gameday,day);
  }
  const week=(pick:Pick)=>{
    const day=easternDate.format(Date.parse(pick.kickoff));
    const teams=[TEAM_ABBR[pick.home],TEAM_ABBR[pick.away]];
    if(teams.some(team=>!team))return;
    const weeks=indexes.get(day)?.get(teams.map(canonicalTeam).sort().join(':'));
    if(weeks?.size===1)return [...weeks][0];
  };
  const label=week(first);
  return label
    ? {picks:picks.filter(pick=>week(pick)===label),label}
    : {picks:picks.filter(pick=>easternDate.format(Date.parse(pick.kickoff))===firstDay&&!week(pick)),
      label:`${firstDay} (ET). NFL week unavailable, so entries are limited to this event date.`};
}

export function readNflSportsSchedule(db:Database.Database):Schedule{
  const row=db.prepare('SELECT value FROM cache WHERE key=?').get(scheduleKey) as {value:string}|undefined;
  return row?parseCsv(row.value.replace(/^text:/,'')):[];
}

export async function loadNflSportsSchedule(db:Database.Database):Promise<Schedule>{
  if(pending)return pending;
  if(Date.now()<retryAt)return readNflSportsSchedule(db);
  pending=loadSchedule(cachedProviderFetch(db,(input,init)=>fetch(input,{...init,signal:AbortSignal.timeout(6500)})))
    .catch(()=>{
      retryAt=Date.now()+60_000;
      return readNflSportsSchedule(db);
    }).finally(()=>{pending=undefined;});
  return pending;
}
