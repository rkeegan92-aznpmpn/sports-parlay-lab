import type Database from 'better-sqlite3';
import {inSundayWindow,nextSundayDate} from '../lib/sundayWindow.ts';
import type {FeedSport,Pick} from '../lib/sports/slate.ts';
import {loadNflSportsSchedule,readNflSportsSchedule,scopeNflSportsSlate} from './nflSportsSlate.ts';
import {loadUfcSportsCards,readUfcSportsCards,verifyUfcCard,type UfcCard} from './ufcSportsCards.ts';
import {ALL_GAMES,selectionRequirement,type GameSelection,type NflWindow} from '../lib/sports/gameSelection.ts';

const gameDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
const weekday=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'long'});
type Schedule={nfl?:Record<string,string>[];ufc?:UfcCard[]};

export async function prepareSportsSlateSchedule(db:Database.Database,sport:FeedSport){
  if(sport==='NFL')await loadNflSportsSchedule(db);
  if(sport==='MMA')await loadUfcSportsCards(db);
}

export function readSportsSlateSchedule(db:Database.Database,sport:FeedSport,now:number):Schedule{
  if(sport==='NFL')return {nfl:readNflSportsSchedule(db)};
  if(sport==='MMA')return {ufc:readUfcSportsCards(db,now)};
  return {};
}

export function scopeSportsSlate(picks:Pick[],sport:FeedSport,schedule:Schedule,sundayAt?:number,date?:string,night?:'monday'|'thursday'){
  if(!picks.length)return {picks,label:null,reason:null};
  if(sport==='NFL'){
    const eligible=picks.filter(pick=>(sundayAt===undefined||inSundayWindow(pick.kickoff,sundayAt))&&
      (!night||weekday.format(Date.parse(pick.kickoff)).toLowerCase()===night));
    const slate=scopeNflSportsSlate(eligible,schedule.nfl??[]);
    if(sundayAt!==undefined&&slate.label)return {...slate,label:`${slate.label} · Sunday ${nextSundayDate(sundayAt)} (ET)`,reason:null};
    if(sundayAt!==undefined&&!eligible.length)return {...slate,reason:'No current picks are available for the Sunday NFL slate.'};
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
  const slate=scopeSportsSlate(picks,sport,schedule,window==='sunday'?now:undefined,selection.date,
    window==='monday'||window==='thursday'?window:undefined);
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
