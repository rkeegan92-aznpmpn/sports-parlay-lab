import type Database from 'better-sqlite3';
import {inSundayWindow,nextSundayDate} from '../lib/sundayWindow.ts';
import type {FeedSport,Pick} from '../lib/sports/slate.ts';
import {loadNflSportsSchedule,readNflSportsSchedule,scopeNflSportsSlate} from './nflSportsSlate.ts';
import {loadUfcSportsCards,readUfcSportsCards,verifyUfcCard,type UfcCard} from './ufcSportsCards.ts';

const gameDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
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

export function scopeSportsSlate(picks:Pick[],sport:FeedSport,schedule:Schedule,sundayAt?:number){
  if(!picks.length)return {picks,label:null,reason:null};
  if(sport==='NFL'){
    const eligible=sundayAt===undefined?picks:picks.filter(pick=>inSundayWindow(pick.kickoff,sundayAt));
    const slate=scopeNflSportsSlate(eligible,schedule.nfl??[]);
    if(sundayAt!==undefined&&slate.label)return {...slate,label:`${slate.label} · Sunday ${nextSundayDate(sundayAt)} (ET)`,reason:null};
    if(sundayAt!==undefined&&!eligible.length)return {...slate,reason:'No current picks are available for the Sunday NFL slate.'};
    return {...slate,reason:slate.label?null:'No eligible games could be matched to a verified NFL week.'};
  }
  if(sport==='MMA'){
    const verified=picks.flatMap(pick=>{
      const card=verifyUfcCard(pick,schedule.ufc??[]);
      return card?[{pick,card}]:[];
    });
    const earliest=verified.reduce<typeof verified[number]|undefined>((first,entry)=>
      !first||entry.card.start<first.card.start?entry:first,undefined);
    return earliest
      ? {picks:verified.filter(entry=>entry.card.path===earliest.card.path).map(entry=>entry.pick),
        label:earliest.card.title,reason:null}
      : {picks:[],label:null,reason:'No eligible bouts could be matched to a verified fight card.'};
  }
  const earliest=Math.min(...picks.map(pick=>Date.parse(pick.kickoff)));
  const day=gameDay.format(earliest);
  return {picks:picks.filter(pick=>gameDay.format(Date.parse(pick.kickoff))===day),label:`${day} (ET)`,reason:null};
}
