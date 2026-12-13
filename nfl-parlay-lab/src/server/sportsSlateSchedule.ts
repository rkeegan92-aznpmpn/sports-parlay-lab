import type Database from 'better-sqlite3';
import {inSundayWindow,nextSundayDate} from '../lib/sundayWindow.ts';
import {scheduledKickoff} from '../lib/providers/stats.ts';
import {TEAM_ABBR} from '../lib/service.ts';
import type {FeedSport,Pick} from '../lib/sports/slate.ts';
import {loadNflSportsSchedule,readNflSportsSchedule,scopeNflSportsSlate} from './nflSportsSlate.ts';
import {loadUfcSportsCards,readUfcSportsCards,verifyUfcCard,type UfcCard} from './ufcSportsCards.ts';
import {ALL_GAMES,selectionRequirement,type GameSelection,type NflWindow} from '../lib/sports/gameSelection.ts';

const gameDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
const weekday=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'long'});
type Schedule={nfl?:Record<string,string>[];ufc?:UfcCard[]};
type SundaySlot='sunday-early'|'sunday-late'|'sunday-night';
const slotName:Record<SundaySlot,string>={'sunday-early':'Early games','sunday-late':'Afternoon games','sunday-night':'Night games'};
const easternHour=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',hourCycle:'h23'});
const canonical=(team:string)=>({LAR:'LA',JAC:'JAX',WSH:'WAS'}[team]??team);
/** Use NFL's Eastern kickoff windows; AZ local clocks change relative to ET during DST. */
function inVerifiedSundaySlot(pick:Pick,schedule:Record<string,string>[],slot:SundaySlot){
  const kickoff=Date.parse(pick.kickoff),home=TEAM_ABBR[pick.home],away=TEAM_ABBR[pick.away];
  if(!Number.isFinite(kickoff)||!home||!away)return false;
  const matches=schedule.filter(row=>row.game_type==='REG'&&canonical(row.home_team)===canonical(home)&&
    canonical(row.away_team)===canonical(away)&&scheduledKickoff(row)===kickoff&&!row.home_score?.trim()&&!row.away_score?.trim());
  if(matches.length!==1)return false;
  const hour=Number(easternHour.format(kickoff));
  return slot==='sunday-early'?hour<15:slot==='sunday-late'?hour>=15&&hour<19:hour>=19;
}

export async function prepareSportsSlateSchedule(db:Database.Database,sport:FeedSport){
  if(sport==='NFL')await loadNflSportsSchedule(db);
  if(sport==='MMA')await loadUfcSportsCards(db);
}

export function readSportsSlateSchedule(db:Database.Database,sport:FeedSport,now:number):Schedule{
  if(sport==='NFL')return {nfl:readNflSportsSchedule(db)};
  if(sport==='MMA')return {ufc:readUfcSportsCards(db,now)};
  return {};
}

export function scopeSportsSlate(picks:Pick[],sport:FeedSport,schedule:Schedule,sundayAt?:number,date?:string,night?:'monday'|'thursday',slot?:SundaySlot){
  if(!picks.length)return {picks,label:null,reason:null};
  if(sport==='NFL'){
    const eligible=picks.filter(pick=>(sundayAt===undefined||inSundayWindow(pick.kickoff,sundayAt))&&
      (!night||weekday.format(Date.parse(pick.kickoff)).toLowerCase()===night)&&
      (!slot||inVerifiedSundaySlot(pick,schedule.nfl??[],slot)));
    const slate=scopeNflSportsSlate(eligible,schedule.nfl??[]);
    if(sundayAt!==undefined&&slate.label)return {...slate,label:`${slate.label} · Sunday ${nextSundayDate(sundayAt)} (ET)${slot?' · '+slotName[slot]:''}`,reason:null};
    if(sundayAt!==undefined&&!eligible.length)return {...slate,reason:slot?`No verified upcoming picks are available for Sunday ${slotName[slot].toLowerCase()}.`:'No current picks are available for the Sunday NFL slate.'};
    if(night&&!eligible.length)return {...slate,reason:`No current picks are available for ${night==='monday'?'Monday':'Thursday'} Night Football.`};
    return {...slate,reason:slate.label?null:'No eligible games could be matched to a verified NFL week.'};
  }
  if(sport==='MMA'){
    const verified=picks.flatMap(pick=>{
      const card=verifyUfcCard(pick,schedule.ufc??[]);
      return card&&(!date||gameDay.format(card.start)===date)?[{pick,card}]:[];
    });
    const earliest=verified.reduce<typeof verified[number]|undefined>((first,entry)=>
      !first||entry.card.start<first.card.start?entry:first,undefined);
    return earliest
      ? {picks:verified.filter(entry=>entry.card.path===earliest.card.path).map(entry=>entry.pick),
        label:earliest.card.title,reason:null}
      : {picks:[],label:null,reason:'No eligible bouts could be matched to a verified fight card for this selection.'};
  }
  const earliest=Math.min(...picks.map(pick=>Date.parse(pick.kickoff)));
  const day=date??gameDay.format(earliest);
  const scoped=picks.filter(pick=>gameDay.format(Date.parse(pick.kickoff))===day);
  return {picks:scoped,label:`${day} (ET)`,reason:scoped.length?null:'No current picks are available for the selected game date.'};
}

export function selectSportsSlate(picks:Pick[],sport:FeedSport,schedule:Schedule,now:number,
  window:NflWindow='week',selection:GameSelection=ALL_GAMES){
  const slate=scopeSportsSlate(picks,sport,schedule,window.startsWith('sunday')?now:undefined,selection.date,
    window==='monday'||window==='thursday'?window:undefined,
    window==='sunday-early'||window==='sunday-late'||window==='sunday-night'?window:undefined);
  const games=[...new Map(slate.picks.map(pick=>[pick.event,{id:pick.event,matchup:pick.matchup,kickoff:pick.kickoff}])).values()]
    .sort((a,b)=>Date.parse(a.kickoff)-Date.parse(b.kickoff)||a.id.localeCompare(b.id));
  const dates=sport==='NFL'?[]:[...new Set(picks.flatMap(pick=>{
    const time=sport==='MMA'?verifyUfcCard(pick,schedule.ufc??[])?.start:Date.parse(pick.kickoff);
    return time===undefined?[]:[gameDay.format(time)];
  }))].sort();
  const reason=slate.reason??selectionRequirement(selection)??
    (selection.ids.some(id=>!games.some(game=>game.id===id))?'A selected game is outside the verified slate or no longer upcoming.':null);
  return {...slate,games,dates,reason,picks:reason?[]:selection.mode==='all'?slate.picks:slate.picks.filter(pick=>selection.ids.includes(pick.event))};
}
