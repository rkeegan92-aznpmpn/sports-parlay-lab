import {projectionStats,researchMarkets} from './projectionMarkets.ts';
import {sportsbookMarkets,type Book,type FeedSport,type Pick} from './slate.ts';

// Provider-documented keys, never claims of this user's current entitlement.
// https://prop-line.com/docs — market keys / full-game odds.
const extraResearch:Record<FeedSport,string[]>={
 NFL:['drive_result'],
 NBA:['team_first_basket','team_first_field_goal','team_first_basket_scorer','team_first_field_goal_scorer'],
 MLB:[],
 MMA:[],
};
export const requestedBoardMarkets=(sport:FeedSport,book:Book)=>[...new Set([
  ...(book==='fanduel'?[...sportsbookMarkets(sport),'spreads','totals','team_totals','alternate_spreads','alternate_totals']:Object.keys(projectionStats[sport])),
  ...researchMarkets[sport],...extraResearch[sport],
])];
export type OfferedQuote={key:string;event:string;book:Book;market:string;period:string;matchup:string;player:string;outcome:string;line:number|null;odds:number|null;observedAt:string;kickoff:string;restriction?:string;selectionKey?:string};
const object=(x:unknown):Record<string,unknown>=>x&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:{};
const array=(x:unknown):unknown[]=>Array.isArray(x)?x:[];
const text=(x:unknown)=>typeof x==='string'&&x.trim()&&x.length<=240?x.trim():'';
const open=(x:Record<string,unknown>)=>x.redacted!==true&&x.suspended!==true&&x.suspended_at==null&&x.active!==false&&
  [x.status,x.market_status].every(v=>v==null||typeof v==='string'&&['open','active'].includes(v.toLowerCase()));
const fresh=(x:unknown,now:number)=>typeof x==='string'&&/(Z|[+-]\d\d:\d\d)$/i.test(x)&&Date.parse(x)<=now&&now-Date.parse(x)<=1_800_000;
/** Inventory of actual open, current provider outcomes. The returned board does
 * not generate synthetic lines or infer contract semantics for unsupported markets.
 * Paper selection keys come only from the separately validated pick parser.
 */
export function offeredQuotes(data:unknown,sport:FeedSport,book:Book,now:number,scoped:Pick[]):OfferedQuote[]{
  const events=new Set(scoped.map(p=>p.event));
  const byEvent=new Map<string,Pick[]>();
  for(const p of scoped){const list=byEvent.get(p.event)??[];list.push(p);byEvent.set(p.event,list);}
  const quotes=new Map<string,OfferedQuote>(),conflicts=new Set<string>();
  const normalized=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  for(const raw of array(data)){
    const e=object(raw),event=String(e.id??''),home=text(e.home_team),away=text(e.away_team),kickoff=text(e.commence_time);
    if(!events.has(event)||!open({...e,status:undefined})||typeof e.status==='string'&& !['open','active','scheduled','upcoming','not_started','pre_game'].includes(e.status.toLowerCase())||e.live===true||e.completed===true||!home||!away||!(Date.parse(kickoff)>now))continue;
    for(const b of array(e.bookmakers).map(object)){
      if(b.key!==book||!open(b))continue;
      for(const m of array(b.markets).map(object)){
        const market=text(m.key),period=text(m.period)||'full';
        if(!market||!open(m))continue;
        for(const o of array(m.outcomes).map(object)){
          const outcome=text(o.name),player=text(o.description),at=o.last_seen_at??m.last_update??b.last_update;
          if(!outcome||!open(o)||!fresh(at,now)||o.last_seen_at!=null&&m.last_update!=null&&Date.parse(String(o.last_seen_at))!==Date.parse(String(m.last_update)))continue;
          const line=typeof o.point==='number'&&Number.isFinite(o.point)?o.point:null;
          const odds=book==='fanduel'&&typeof o.price==='number'&&Number.isSafeInteger(o.price)&&Math.abs(o.price)>=100&&Math.abs(o.price)<=100000?o.price:null;
          if(book==='fanduel'&&odds===null)continue;
          const side=sport==='NFL'&&book==='fanduel'&&market==='player_anytime_td'&&line===null&&
            (outcome==='Yes'||!!player&&normalized(player)===normalized(outcome))?'Yes':outcome;
          const matches=(byEvent.get(event)??[]).filter(p=>period==='full'&&p.market===market&&normalized(p.player)===normalized(player)&&
            p.side===side&&p.line===line&&p.kickoff===kickoff&&p.observedAt===at&&(book!=='fanduel'||p.odds===odds));
          const matched=matches.length===1?matches[0]:undefined;
          const restriction=matched?matched.entryRestriction:period!=='full'?'Period-specific paper grading unavailable':'Paper grading or contract eligibility not verified';
          const key=JSON.stringify([event,market,period,player,outcome,line]);
          const row:OfferedQuote={key,event,book,market,period,matchup:away+' vs '+home,player,outcome,line,odds,observedAt:String(at),kickoff,
            restriction,...(matched&&!restriction?{selectionKey:matched.key}:{})};
          const previous=quotes.get(key);if(previous&&JSON.stringify(previous)!==JSON.stringify(row))conflicts.add(key);
          quotes.set(key,row);
        }
      }
    }
  }
  return [...quotes.values()].filter(q=>!conflicts.has(q.key));
}
