import type {Pick} from '../sports/slate.ts';

const object=(x:unknown):Record<string,unknown>=>x&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:{};
const array=(x:unknown):unknown[]=>Array.isArray(x)?x:[];
const normalized=(x:unknown)=>typeof x==='string'?x.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,''):'';
const teamName=(x:unknown)=>{const n=normalized(x);return n==='losangelesclippers'?'laclippers':n;};
const teamMatches=(team:unknown,expected:string)=>!!teamName(expected)&&teamName(object(team).displayName)===teamName(expected);
const uint=(x:unknown):number|undefined=>{
  if(typeof x==='string'&&/^\d+$/.test(x.trim()))x=Number(x.trim());
  return typeof x==='number'&&Number.isSafeInteger(x)&&x>=0?x:undefined;
};
const parts:Record<string,string[]> = {
  player_points:['PTS'],player_rebounds:['REB'],player_assists:['AST'],player_threes:['3PT'],
  player_steals:['STL'],player_blocks:['BLK'],player_turnovers:['TO'],
  player_points_rebounds:['PTS','REB'],player_points_assists:['PTS','AST'],
  player_rebounds_assists:['REB','AST'],player_blocks_steals:['BLK','STL'],
  player_points_rebounds_assists:['PTS','REB','AST'],
};
export const supportsEspnNbaMarket=(market:string)=>market==='h2h'||Object.hasOwn(parts,market);
const exactCompetition=(competition:Record<string,unknown>,leg:Pick)=>{
  const competitors=array(competition.competitors).map(object);
  return Date.parse(String(competition.date))===Date.parse(leg.kickoff)&&
    !!teamName(leg.home)&&teamName(leg.home)!==teamName(leg.away)&&competitors.length===2&&
    competitors.filter(c=>c.homeAway==='home'&&teamMatches(c.team,leg.home)).length===1&&
    competitors.filter(c=>c.homeAway==='away'&&teamMatches(c.team,leg.away)).length===1;
};
const isFinal=(competition:Record<string,unknown>)=>{
  const type=object(object(competition.status).type);
  return type.completed===true&&type.state==='post'&&type.name==='STATUS_FINAL';
};
/** ESPN's public NBA scoreboard identifies events by exact scheduled date and home/away team. */
export function verifiedEspnNbaEvent(body:unknown,leg:Pick):{id:string;final:boolean}|undefined{
  const matches=array(object(body).events).map(object).flatMap(e=>{
    const competitions=array(e.competitions).map(object);
    if(competitions.length!==1||!/^\d+$/.test(String(e.id))||String(competitions[0].id)!==String(e.id)||
      !exactCompetition(competitions[0],leg))return [];
    return [{id:String(e.id),final:isFinal(competitions[0])}];
  });
  return matches.length===1?matches[0]:undefined;
}
function minutes(x:unknown):number|undefined{
  if(typeof x==='string'&&/^\d+:[0-5]\d$/.test(x.trim())){
    const [m,s]=x.trim().split(':').map(Number);return 60*m+s;
  }
  const m=uint(x);return m===undefined?undefined:m*60;
}
function madeThrees(x:unknown):number|undefined{
  if(typeof x!=='string'||!/^\d+-\d+$/.test(x.trim()))return;
  const [made,attempted]=x.trim().split('-').map(Number);
  return Number.isSafeInteger(made)&&Number.isSafeInteger(attempted)&&made<=attempted?made:undefined;
}
export type NbaBoxResult={actual:number;espnPlayerId?:string}|{void:true;espnPlayerId:string};
/** Use only explicit full-game box-score labels. Missing values never become zero.
 * The ESPN summary format is also described in https://py.sportsdataverse.org/docs/0.2.0/nba/reference/site .
 */
export function verifiedEspnNbaResult(body:unknown,id:string,leg:Pick):NbaBoxResult|undefined{
  if(!supportsEspnNbaMarket(leg.market)||!/^\d+$/.test(id))return;
  const data=object(body),header=object(data.header),competitions=array(header.competitions).map(object);
  if(String(header.id)!==id||competitions.length!==1||String(competitions[0].id)!==id||
    !exactCompetition(competitions[0],leg)||!isFinal(competitions[0]))return;
  const competitors=array(competitions[0].competitors).map(object);
  if(leg.market==='h2h'){
    const home=uint(competitors.find(c=>c.homeAway==='home')?.score);
    const away=uint(competitors.find(c=>c.homeAway==='away')?.score);
    if(home===undefined||away===undefined||home===away||![leg.home,leg.away].includes(leg.side))return;
    return {actual:Number(leg.side===(home>away?leg.home:leg.away))};
  }
  if(!normalized(leg.player)||leg.team&&![teamName(leg.home),teamName(leg.away)].includes(teamName(leg.team)))return;
  const entries:{group:Record<string,unknown>;entry:Record<string,unknown>}[]=[];
  for(const block of array(object(data.boxscore).players).map(object)){
    if(![leg.home,leg.away].some(t=>teamMatches(block.team,t))||leg.team&&!teamMatches(block.team,leg.team))continue;
    for(const group of array(block.statistics).map(object)){
      if(!array(group.labels).includes('MIN'))continue;
      for(const entry of array(group.athletes).map(object)){
        const athlete=object(entry.athlete);
        if(normalized(athlete.displayName??athlete.fullName)===normalized(leg.player))entries.push({group,entry});
      }
    }
  }
  if(entries.length!==1)return;
  const {group,entry}=entries[0],athlete=object(entry.athlete);
  if(!/^\d+$/.test(String(athlete.id)))return;
  const espnPlayerId='espn:'+String(athlete.id);
  if(leg.playerId?.startsWith('espn:')&&leg.playerId!==espnPlayerId)return;
  const labels=array(group.labels),values=array(entry.stats);
  const read=(label:string)=>labels.filter(x=>x===label).length===1&&labels.length===values.length?values[labels.indexOf(label)]:undefined;
  const played=minutes(read('MIN'));
  // Explicit did-not-play is proof; contradictory nonzero minutes are not.
  if(entry.didNotPlay===true)return played!==undefined&&played>0?undefined:{void:true,espnPlayerId};
  if(played===undefined)return;
  if(played===0)return; // Rounded minutes alone cannot establish nonparticipation.
  const stats=parts[leg.market].map(label=>label==='3PT'?madeThrees(read(label)):uint(read(label)));
  if(stats.some(x=>x===undefined))return;
  return {actual:stats.reduce<number>((sum,value)=>sum+(value??0),0),espnPlayerId};
}
