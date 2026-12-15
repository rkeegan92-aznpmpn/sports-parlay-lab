import type {Pick} from '../sports/slate.ts';

const object=(x:unknown):Record<string,unknown>=>x&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:{};
const array=(x:unknown):unknown[]=>Array.isArray(x)?x:[];
const name=(x:unknown)=>typeof x==='string'?x.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,''):'';
const id=(x:unknown)=>typeof x==='string'&&/^\d+$/.test(x)?x:undefined;
const timestamp=(x:unknown)=>typeof x==='string'?Date.parse(x):NaN;
const dayFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
const day=(x:unknown)=>Number.isFinite(timestamp(x))?dayFormat.format(timestamp(x)):'';
export const supportsEspnMmaMarket=(market:string)=>['h2h','total_rounds','player_significant_strikes','player_takedowns'].includes(market);
export const isEspnMmaSport=(sport:string)=>['mma_mixed_martial_arts','mma_ufc'].includes(sport);
const final=(c:Record<string,unknown>)=>{
  const type=object(object(c.status).type);
  return type.completed===true&&type.state==='post'&&type.name==='STATUS_FINAL';
};
function pair(c:Record<string,unknown>,leg:Pick){
  const athletes=array(c.competitors).map(object);
  const expected=[name(leg.home),name(leg.away)].sort();
  if(!expected[0]||expected[0]===expected[1]||athletes.length!==2)return;
  const actual=athletes.map(a=>name(object(a.athlete).displayName)).sort();
  if(actual[0]!==expected[0]||actual[1]!==expected[1])return;
  const ids=athletes.map(a=>id(a.id));
  if(ids.some(x=>!x)||ids[0]===ids[1])return;
  return athletes;
}
function winner(athletes:Record<string,unknown>[]){
  if(athletes.some(a=>typeof a.winner!=='boolean')||athletes.filter(a=>a.winner===true).length!==1)return;
  return id(athletes.find(a=>a.winner===true)?.id);
}
export type MmaEvent={cardId:string;boutId:string;boutDate:string;cardDate:string;fighterIds:string[];final:boolean;winnerId?:string;rounds?:number;period?:number;clock?:number};
export const mmaScoreboardDates=(kickoff:string)=>{
  const time=timestamp(kickoff);if(!Number.isFinite(time))return;
  // Include the preceding card date for bouts scheduled after local midnight.
  const today=dayFormat.format(time).replaceAll('-','');
  const prev=dayFormat.format(time-86400000).replaceAll('-','');
  return prev+'-'+today;
};
/** A UFC card/segment and sportsbook bout may publish different estimated start times.
 * Require the exact unordered fighter pair, one unique competition and the same
 * Eastern calendar date as its card or segment. Never match by a single fighter.
 */
export function verifiedEspnMmaEvent(body:unknown,leg:Pick):MmaEvent|undefined{
  if(!isEspnMmaSport(leg.sportKey)||!supportsEspnMmaMarket(leg.market))return;
  const requestedDay=day(leg.kickoff);if(!requestedDay)return;
  const matches:MmaEvent[]=[];
  for(const event of array(object(body).events).map(object)){
    const cardId=id(event.id);
    if(!cardId||!Number.isFinite(timestamp(event.date)))continue;
    for(const c of array(event.competitions).map(object)){
      const boutId=id(c.id),athletes=pair(c,leg),boutDate=c.date;
      if(!boutId||!athletes||typeof boutDate!=='string'||!day(boutDate)||
        (requestedDay!==day(event.date)&&requestedDay!==day(boutDate)))continue;
      const status=object(c.status),regulation=object(object(c.format).regulation);
      const rounds=regulation.periods===3||regulation.periods===5?regulation.periods:undefined;
      matches.push({cardId,boutId,boutDate,cardDate:String(event.date),fighterIds:athletes.map(a=>String(a.id)).sort(),
        final:final(c),winnerId:winner(athletes),rounds,
        period:typeof status.period==='number'?status.period:undefined,
        clock:typeof status.clock==='number'?status.clock:undefined});
    }
  }
  return matches.length===1?matches[0]:undefined;
}
const normalFinish=new Set(['kotko','submission','decision---unanimous','decision---split','decision---majority']);
const integer=(x:unknown)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0?x:undefined;
function clockSeconds(x:unknown){
  if(typeof x==='string'&&/^\d+(?:\.0+)?$/.test(x))x=Number(x);
  return integer(x);
}
function landed(stats:unknown,statName:string){
  const rows=array(stats).map(object).filter(row=>row.name===statName);
  if(rows.length!==1)return;
  const row=rows[0],value=integer(row.value);
  const m=typeof row.displayValue==='string'?/^(\d+)\/(\d+)$/.exec(row.displayValue):null;
  if(value===undefined||!m)return;
  const made=Number(m[1]),attempted=Number(m[2]);
  if(!Number.isSafeInteger(attempted)||made!==value||made>attempted)return;
  return value;
}
export type MmaBoxResult={actual:number;espnPlayerId?:string};
/** Require the independent fight-center record to corroborate the exact scoreboard
 * bout, both athlete IDs, final result and winner before reading whole-bout stats.
 * Draws, no contests, unknown finish methods and missing fields stay pending.
 */
export function verifiedEspnMmaResult(body:unknown,event:MmaEvent,leg:Pick):MmaBoxResult|undefined{
  if(!event.final||!event.winnerId||!supportsEspnMmaMarket(leg.market)||!isEspnMmaSport(leg.sportKey))return;
  const data=object(body),card=object(data.event);
  if(card.id!==event.cardId||timestamp(card.date)!==timestamp(event.cardDate))return;
  const bouts=Object.values(object(data.cards)).flatMap(c=>array(object(c).competitions)).map(object).filter(c=>c.id===event.boutId);
  if(bouts.length!==1)return;
  const c=bouts[0],athletes=pair(c,leg);
  if(!athletes||!final(c)||timestamp(c.date)!==timestamp(event.boutDate)||
    athletes.map(a=>String(a.id)).sort().join(',')!==event.fighterIds.join(',')||
    athletes.some(a=>object(a.athlete).id!==a.id)||winner(athletes)!==event.winnerId)return;
  const status=object(c.status),method=object(status.result).name;
  if(typeof method!=='string'||!normalFinish.has(method))return;
  if(leg.market==='h2h'){
    const side=name(leg.side);
    const selected=athletes.filter(a=>name(object(a.athlete).displayName)===side);
    return selected.length===1?{actual:Number(selected[0].id===event.winnerId)}:undefined;
  }
  if(leg.market==='total_rounds'){
    const period=integer(status.period),clock=clockSeconds(status.clock),rounds=event.rounds;
    if(!rounds||period===undefined||period<1||period>rounds||clock===undefined||clock>300||
      period!==event.period||clock!==event.clock||status.displayClock!==Math.floor(clock/60)+':'+String(clock%60).padStart(2,'0'))return;
    if(method.startsWith('decision')&&(period!==rounds||clock!==300))return;
    return {actual:period-1+clock/300};
  }
  const player=name(leg.player);
  if(!player||leg.team&&name(leg.team)!==player)return;
  const selected=athletes.filter(a=>name(object(a.athlete).displayName)===player);
  if(selected.length!==1)return;
  const espnPlayerId='espn:'+String(selected[0].id);
  if(leg.playerId?.startsWith('espn:')&&leg.playerId!==espnPlayerId)return;
  const actual=landed(selected[0].stats,leg.market==='player_significant_strikes'?'sigStrikes':'takedowns');
  return actual===undefined?undefined:{actual,espnPlayerId};
}
