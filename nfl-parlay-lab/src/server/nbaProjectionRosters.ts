import type Database from 'better-sqlite3';
import type {NbaPlayerResolver} from '../lib/sports/slate.ts';

const teams:Record<string,[number,string]> = {
  'Atlanta Hawks':[2737,'hawks'], 'Boston Celtics':[2738,'celtics'],
  'Brooklyn Nets':[2751,'nets'], 'Charlotte Hornets':[2766,'hornets'],
  'Chicago Bulls':[2741,'bulls'], 'Cleveland Cavaliers':[2739,'cavaliers'],
  'Dallas Mavericks':[2742,'mavericks'], 'Denver Nuggets':[2743,'nuggets'],
  'Detroit Pistons':[2765,'pistons'], 'Golden State Warriors':[2744,'warriors'],
  'Houston Rockets':[2745,'rockets'], 'Indiana Pacers':[2754,'pacers'],
  'LA Clippers':[2746,'clippers'], 'Los Angeles Lakers':[2747,'lakers'],
  'Memphis Grizzlies':[2763,'grizzlies'], 'Miami Heat':[2748,'heat'],
  'Milwaukee Bucks':[2749,'bucks'], 'Minnesota Timberwolves':[2750,'timberwolves'],
  'New Orleans Pelicans':[2740,'pelicans'], 'New York Knicks':[2752,'knicks'],
  'Oklahoma City Thunder':[2760,'thunder'], 'Orlando Magic':[2753,'magic'],
  'Philadelphia 76ers':[2755,'76ers'], 'Phoenix Suns':[2756,'suns'],
  'Portland Trail Blazers':[2757,'trail-blazers'], 'Sacramento Kings':[2758,'kings'],
  'San Antonio Spurs':[2759,'spurs'], 'Toronto Raptors':[2761,'raptors'],
  'Utah Jazz':[2762,'jazz'], 'Washington Wizards':[2764,'wizards'],
};
const teamKey=(name:string)=>name==='Los Angeles Clippers'?'LA Clippers':name;
const normalize=(name:string)=>name.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const object=(value:unknown)=>value&&typeof value==='object'?value as Record<string,unknown>:{};
const rosterAge=60*60_000;
type Player={id:string;name:string};
const pending=new Map<string,Promise<void>>();
const failedUntil=new Map<string,number>();

function currentSeason(now:number){
  const date=new Date(now);
  return String(date.getUTCFullYear()-Number(date.getUTCMonth()<6));
}

function cacheKey(team:string,now:number){
  return `nba-roster:v1:${currentSeason(now)}:${teams[team][0]}`;
}

function readRoster(db:Database.Database,team:string,now:number):Player[]|undefined {
  if(!Object.hasOwn(teams,team))return;
  const row=db.prepare('SELECT fetched_at,value FROM cache WHERE key=?').get(cacheKey(team,now)) as {fetched_at:number;value:string}|undefined;
  if(!row||row.fetched_at>now||now-row.fetched_at>=rosterAge)return;
  try {return JSON.parse(row.value) as Player[];} catch {return;}
}

export function parseNbaRoster(html:string,teamId:number,season:string):Player[]{
  const payload=html.match(/<script id="__NEXT_DATA__" type="application\/json">([^<]+)<\/script>/)?.[1];
  if(!payload)throw new Error('NBA roster data missing');
  const team=JSON.parse(payload)?.props?.pageProps?.team;
  if(Number(team?.id)!==teamId||!Array.isArray(team.roster))throw new Error('NBA roster team mismatch');
  const players:Player[]=team.roster.map((value:unknown)=>{
    const row=object(value);
    if(row.TeamID!==teamId||row.LeagueID!=='00'||String(row.SEASON)!==season||
      typeof row.PLAYER_ID!=='number'||!Number.isSafeInteger(row.PLAYER_ID)||row.PLAYER_ID<=0||
      typeof row.PLAYER!=='string'||!normalize(row.PLAYER))throw new Error('Unexpected NBA roster row');
    return {id:`nba:${row.PLAYER_ID}`,name:normalize(row.PLAYER)};
  });
  if(players.length<8||new Set(players.map(player=>player.id)).size!==players.length)throw new Error('Incomplete NBA roster');
  return players;
}

export async function prepareNbaProjectionRosters(db:Database.Database,data:unknown,now:number,f:typeof fetch=fetch){
  const needed=new Set<string>();
  for(const value of Array.isArray(data)?data:[]){
    const event=object(value);
    if(event.live===true||typeof event.commence_time!=='string'||!(Date.parse(event.commence_time)>now))continue;
    for(const name of [event.home_team,event.away_team]){
      if(typeof name==='string'&&Object.hasOwn(teams,teamKey(name)))needed.add(teamKey(name));
    }
  }
  await Promise.all([...needed].map(team=>{
    const key=cacheKey(team,now);
    if(readRoster(db,team,now)||(failedUntil.get(key)??0)>now)return;
    const existing=pending.get(key);
    if(existing)return existing;
    const [shortId,slug]=teams[team];
    const teamId=1610610000+shortId;
    const task=(async()=>{
      try {
        const response=await f(`https://www.nba.com/team/${teamId}/${slug}/roster`,{
          cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6500),
        });
        if(!response.ok)throw new Error('NBA roster request failed');
        const players=parseNbaRoster(await response.text(),teamId,currentSeason(now));
        db.prepare('INSERT INTO cache (key,value,fetched_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,fetched_at=excluded.fetched_at')
          .run(key,JSON.stringify(players),Date.now());
      } catch {
        failedUntil.set(key,Date.now()+60_000);
      }
    })().finally(()=>pending.delete(key));
    pending.set(key,task);
    return task;
  }));
}

export function nbaProjectionResolver(db:Database.Database,now:number):NbaPlayerResolver{
  const rosters=new Map<string,Player[]|undefined>();
  const roster=(name:string)=>{
    const team=teamKey(name);
    if(!rosters.has(team))rosters.set(team,readRoster(db,team,now));
    return rosters.get(team);
  };
  return (player,playerId,home,away)=>{
    const homeRoster=roster(home),awayRoster=roster(away);
    if(!homeRoster||!awayRoster||teamKey(home)===teamKey(away))return;
    const name=normalize(player);
    const matches=[...homeRoster.map(row=>({...row,team:home})),...awayRoster.map(row=>({...row,team:away}))]
      .filter(row=>playerId==null?row.name===name:row.id===playerId);
    if(matches.length===1&&matches[0].name===name)return {team:matches[0].team,playerId:matches[0].id};
  };
}
