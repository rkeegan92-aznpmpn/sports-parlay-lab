import type Database from 'better-sqlite3';
import type {Pick} from '../lib/sports/slate.ts';

const key='sports-schedule:ufc-cards:v1';
const hour=3_600_000;
const ttl=15*60_000;
const origin='https://www.ufc.com';
type CardLink={path:string;start:number};
export type UfcCard=CardLink&{title:string;bouts:string[]};
let pending:Promise<UfcCard[]>|undefined;
let retryAt=0;

function decode(value:string){
  return value.replace(/&#(x[\da-f]+|\d+);|&(amp|apos|quot|nbsp);/gi,(entity,numeric,named)=>{
    if(!numeric)return ({amp:'&',apos:"'",quot:'"',nbsp:' '} as Record<string,string>)[named.toLowerCase()];
    const code=numeric[0].toLowerCase()==='x'?parseInt(numeric.slice(1),16):Number(numeric);
    return code<=0x10ffff?String.fromCodePoint(code):entity;
  });
}
export function ufcBoutKey(first:string,second:string){
  const normalize=(name:string)=>decode(name).normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const names=[normalize(first),normalize(second)];
  return names.every(Boolean)&&names[0]!==names[1]?names.sort().join(':'):'';
}

export function parseUfcCardLinks(html:string,now:number):CardLink[]{
  const cards=[...html.matchAll(/<div\b[^>]*\bclass="[^"]*\bc-card-event--result__date\b[^"]*"[^>]*>[\s\S]*?<\/div>/g)];
  const links=new Map<string,CardLink>();
  for(const [card] of cards){
    const path=card.match(/href="(\/event\/[a-z0-9-]+)"/)?.[1];
    const times=[...card.matchAll(/\bdata-(?:main|prelims|early)-card-timestamp="(\d{10})"/g)];
    const start=Math.min(...times.map(time=>Number(time[1])*1000));
    if(path&&start>=now-12*hour&&start<=now+14*24*hour)links.set(path,{path,start});
  }
  return [...links.values()];
}

export function parseUfcCard(html:string,link:CardLink):UfcCard|undefined{
  const title=html.match(/<title>([^<]+)\s+\|\s+UFC\b[^<]*<\/title>/)?.[1]?.trim();
  const bouts=html.split(/<div class="c-listing-fight"[^>]*>/).slice(1).flatMap(section=>{
    const names=section.match(/class="c-listing-fight__names-row">([\s\S]*?)<div class="[^"]*\bc-listing-fight__results/);
    if(!names)return [];
    const corners=[...names[1].matchAll(/<div class="[^"]*\bc-listing-fight__corner-name--(red|blue)\b[^"]*"[^>]*>([\s\S]*?)<\/div>/g)];
    if(corners.length!==2||corners[0][1]===corners[1][1])return [];
    const bout=ufcBoutKey(corners[0][2].replace(/<[^>]*>/g,' '),corners[1][2].replace(/<[^>]*>/g,' '));
    return bout?[bout]:[];
  });
  return title&&bouts.length?{...link,title:decode(title),bouts}:undefined;
}

export function readUfcSportsCards(db:Database.Database,now=Date.now()):UfcCard[]{
  const row=db.prepare('SELECT value,fetched_at FROM cache WHERE key=?').get(key) as {value:string;fetched_at:number}|undefined;
  return row&&now-row.fetched_at>=0&&now-row.fetched_at<ttl?JSON.parse(row.value) as UfcCard[]:[];
}

export async function loadUfcSportsCards(db:Database.Database,f:typeof fetch=fetch):Promise<UfcCard[]>{
  const cached=readUfcSportsCards(db);
  if(cached.length||Date.now()<retryAt)return cached;
  if(pending)return pending;
  const html=async(path:string)=>{
    const response=await f(origin+path,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6500)});
    return response.ok?await response.text():'';
  };
  pending=(async()=>{
    try{
      const links=parseUfcCardLinks(await html('/events'),Date.now());
      const results=await Promise.allSettled(links.map(async link=>parseUfcCard(await html(link.path),link)));
      const cards=results.flatMap(result=>result.status==='fulfilled'&&result.value?[result.value]:[]);
      // An incomplete directory cannot establish that a matchup belongs to only one card.
      if(cards.length&&cards.length===links.length){
        db.prepare('INSERT OR REPLACE INTO cache(key,value,fetched_at) VALUES (?,?,?)').run(key,JSON.stringify(cards),Date.now());
        return cards;
      }
    }catch{/* Leave unmatched bouts ineligible. */}
    retryAt=Date.now()+60_000;
    return [];
  })().finally(()=>{pending=undefined;});
  return pending;
}

export function verifyUfcCard(pick:Pick,cards:UfcCard[]){
  const bout=ufcBoutKey(pick.home,pick.away);
  const kickoff=Date.parse(pick.kickoff);
  const matches=cards.filter(card=>card.bouts.includes(bout)&&kickoff>=card.start-2*hour&&kickoff<=card.start+12*hour);
  return matches.length===1?matches[0]:undefined;
}
