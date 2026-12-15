/** Explicit longest-play boxscore fields. Never derive a longest play from total yards.
 * The final ESPN NFL summary identifies receiving LONG as longReception and rushing
 * LONG as longRushing; the passing summary does not guarantee a longest completion.
 */
export const ESPN_LONGEST_MARKETS = {
  player_reception_longest: {category:'receiving',key:'longReception',participation:'receptions'},
  player_rush_longest: {category:'rushing',key:'longRushing',participation:'rushingAttempts'},
} as const;
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const array=(value:unknown):unknown[]=>Array.isArray(value)?value:[];
const normalized=(value:unknown)=>typeof value==='string'?value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,''):'';
const team=(value:unknown)=>typeof value==='string'?({LAR:'LA',JAC:'JAX',WSH:'WAS'} as Record<string,string>)[value]??value:'';
const integer=(value:unknown):number|undefined=>{
  if(typeof value==='string'&&/^-?\d+$/.test(value.trim()))value=Number(value);
  return typeof value==='number'&&Number.isSafeInteger(value)?value:undefined;
};

export function verifiedEspnLongest(body:unknown,expected:{id:string;season:number;kickoffTs:number;home:string;away:string;player:string;playerId?:string|null;team?:string;market:string}):number|undefined{
  if(!Object.hasOwn(ESPN_LONGEST_MARKETS,expected.market)||!/^\d+$/.test(expected.id)||!normalized(expected.player))return;
  const market=ESPN_LONGEST_MARKETS[expected.market as keyof typeof ESPN_LONGEST_MARKETS];
  const data=object(body),header=object(data.header),competitions=array(header.competitions);
  if(competitions.length!==1)return;
  const competition=object(competitions[0]),status=object(object(competition.status).type);
  if(String(header.id)!==expected.id||String(competition.id)!==expected.id||Number(object(header.season).year)!==expected.season||
    Number(object(header.season).type)!==2||status.completed!==true||status.state!=='post'||status.name!=='STATUS_FINAL'||
    Date.parse(String(competition.date))!==expected.kickoffTs)return;
  const competitors=array(competition.competitors).map(object);
  if(competitors.length!==2||competitors.filter(c=>c.homeAway==='home'&&team(object(c.team).abbreviation)===team(expected.home)).length!==1||
    competitors.filter(c=>c.homeAway==='away'&&team(object(c.team).abbreviation)===team(expected.away)).length!==1)return;
  const entries:{blockTeam:string;group:Record<string,unknown>;entry:Record<string,unknown>}[]=[];
  const blocks=array(object(data.boxscore).players).map(object);
  for(const block of blocks){
    const blockTeam=team(object(block.team).abbreviation);
    if(![team(expected.home),team(expected.away)].includes(blockTeam))continue;
    if(expected.team&&blockTeam!==team(expected.team))continue;
    for(const group of array(block.statistics).map(object)){
      if(group.name!==market.category)continue;
      for(const entry of array(group.athletes).map(object)){
        const athlete=object(entry.athlete);
        if(normalized(athlete.displayName??athlete.fullName)!==normalized(expected.player))continue;
        entries.push({blockTeam,group,entry});
      }
    }
  }
  if(entries.length!==1)return;
  const {group,entry}=entries[0],athlete=object(entry.athlete);
  if(entry.didNotPlay===true||!/^\d+$/.test(String(athlete.id)))return;
  // Compare IDs when the saved selection explicitly carries the ESPN namespace;
  // other provider IDs cannot be compared across namespaces.
  if(expected.playerId?.startsWith('espn:')&&expected.playerId!==`espn:${athlete.id}`)return;
  const keys=array(group.keys),stats=array(entry.stats);
  if(keys.length!==stats.length||keys.filter(k=>k===market.key).length!==1||
    keys.filter(k=>k===market.participation).length!==1)return;
  const opportunities=integer(stats[keys.indexOf(market.participation)]);
  const value=integer(stats[keys.indexOf(market.key)]);
  if(opportunities===undefined||opportunities<=0||value===undefined)return;
  return value;
}
