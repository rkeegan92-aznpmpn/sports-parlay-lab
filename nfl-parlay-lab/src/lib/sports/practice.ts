import {americanToDecimal} from '../odds.ts';
import {SPORT_FEEDS,slateOptions,type Book,type FeedSport,type Pick} from './slate.ts';
import {projectionStats} from './projectionMarkets.ts';
import type {EntryMode} from './dfs.ts';

export type PracticeSource='demo'|'manual';
export class PracticeInputError extends Error {}
export type PracticeLine={player:string;event:string;team:string;market:string;side:'Over'|'Under';line:number;odds?:number};
const demoMarkets={NFL:'player_pass_yds',NBA:'player_points',MLB:'pitcher_strikeouts',MMA:'player_significant_strikes'};
const cleanText=(value:unknown)=>typeof value==='string'&&value.trim().length<=80&&/^[^\x00-\x1f\x7f]+$/.test(value.trim())?value.trim():'';
const identity=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');

export function practiceLine(input:unknown,sport:FeedSport,book:Book):PracticeLine {
  const row=(input??{}) as Partial<PracticeLine>;
  const player=cleanText(row.player),event=cleanText(row.event),team=cleanText(row.team);
  const {market,side,line,odds}=row;
  if(!identity(player)||!identity(event)||!identity(team)||typeof market!=='string'||!Object.hasOwn(projectionStats[sport],market)||
    (side!=='Over'&&side!=='Under')||typeof line!=='number'||!Number.isFinite(line)||Math.abs(line)>2000){
    throw new PracticeInputError('Enter a player, event, team, supported stat, direction and a numeric projection.');
  }
  if(book==='fanduel'&&(typeof odds!=='number'||!Number.isSafeInteger(odds)||Math.abs(odds)<100||Math.abs(odds)>100000)){
    throw new PracticeInputError('Enter American odds such as -110 or +120 for this practice pick.');
  }
  return {player,event,team,market,side,line,...(book==='fanduel'?{odds}:{})};
}

export function practiceOptions(sport:FeedSport,book:Book,mode:EntryMode,count:number,source:PracticeSource,input:unknown=[]){
  if(!Array.isArray(input)||input.length>32)throw new PracticeInputError('Enter up to 32 manual projections.');
  const lines=source==='demo'?Array.from({length:32},(_,i):PracticeLine=>({
    player:`Demo athlete ${i+1}`,event:`Demo event ${i+1}`,team:`Demo team ${i+1}`,market:demoMarkets[sport],
    side:i%2===0?'Over':'Under',line:({NFL:215,NBA:15,MLB:3,MMA:24}[sport])+i%9+0.5,odds:-110+i%11,
  })):input.map(line=>practiceLine(line,sport,book));
  const distinct=new Map<string,Pick>();
  for(const line of lines){
    const event=identity(line.event);
    const key=JSON.stringify([event,identity(line.player),line.market,line.side,line.line]);
    if(distinct.has(key))throw new PracticeInputError('Remove the duplicate projection before generating a ticket.');
    const odds=book==='fanduel'?line.odds!:0;
    distinct.set(key,{...line,key,event,matchup:line.event,playerId:null,sportKey:SPORT_FEEDS[sport].key,odds,
      decimal:book==='fanduel'?americanToDecimal(odds):0,baseDfs:book!=='fanduel',observedAt:'',kickoff:'',home:'',away:''});
  }
  return slateOptions([...distinct.values()],sport,book,count,mode);
}
