'use client';
import {useState} from 'react';
import {canAddSportsbookPick,type Book,type FeedSport,type Pick} from '@/lib/sports/slate';
import type {OfferedQuote} from '@/lib/sports/marketInventory';
const size=40;
const names:Record<Book,string>={fanduel:'FanDuel',prizepicks:'PrizePicks',underdog:'Underdog'};
const labels:Record<string,string>={player_anytime_td:'Anytime touchdown scorer',player_field_goals_made:'Field goals made',player_extra_points_made:'Extra points made',player_kicking_points:'Kicking points'};
const label=(m:string)=>labels[m]??m.replace(/^player_/,'').replaceAll('_',' ');

export function MarketInventory({sport,book,count,quotes,picks,missingMarkets,saving,onSave}:{
 sport:FeedSport;book:Book;count:number;quotes:OfferedQuote[];picks:Pick[];missingMarkets:string[];saving:boolean;onSave:(keys:string[])=>void;
}){
 const [query,setQuery]=useState(''),[market,setMarket]=useState(''),[page,setPage]=useState(0);
 const [selected,setSelected]=useState<string[]>([]);
 const eligible=book==='fanduel'?picks:[];
 const legs=selected.map(key=>eligible.find(p=>p.key===key)).filter((p):p is Pick=>!!p);
 const singleGame=new Set(eligible.map(p=>p.event)).size===1;
 const markets=[...new Set(quotes.map(q=>q.market))].sort((a,b)=>label(a).localeCompare(label(b)));
 const filtered=quotes.filter(q=>(!market||q.market===market)&&
   (q.player+' '+q.matchup+' '+label(q.market)+' '+q.outcome).toLowerCase().includes(query.trim().toLowerCase()))
   .sort((a,b)=>label(a.market).localeCompare(label(b.market))||a.player.localeCompare(b.player)||a.outcome.localeCompare(b.outcome));
 const current=Math.min(page,Math.max(0,Math.ceil(filtered.length/size)-1));
 return <section className="space-y-3 rounded border p-3" aria-label="Offered markets">
   <h2 className="font-semibold">{names[book]} offered markets</h2>
   <p>{quotes.length} current outcomes · {markets.length} market types from the selected cached board. Coverage is provider-dependent, not the entire live sportsbook.</p>
   <p className="text-sm">Only supported contracts can be saved as paper tickets. Other offers remain visible for review without guessed grading or payouts.</p>
   {!!missingMarkets.length&&<details><summary>Markets not returned by provider</summary><p>{missingMarkets.map(label).join(', ')}</p></details>}
   <div className="flex flex-wrap gap-3">
     <label>Search offered markets <input type="search" value={query} onChange={e=>{setQuery(e.target.value);setPage(0)}}/></label>
     <label>Market <select aria-label="Offered market" value={market} onChange={e=>{setMarket(e.target.value);setPage(0)}}>
       <option value="">All markets</option>{markets.map(m=><option key={m} value={m}>{label(m)}</option>)}
     </select></label>
   </div>
   {book==='fanduel'&&<div className="space-y-2">
     <p>{legs.length} of {count} picks selected. Combined prices are theoretical; sportsbook acceptance is not verified.</p>
     <ul>{legs.map(p=><li key={p.key}><button type="button" className="rounded border px-2 py-1" onClick={()=>setSelected(old=>old.filter(k=>k!==p.key))}>Remove {p.player||p.matchup} · {label(p.market)} · {p.side} {p.line??''}</button></li>)}</ul>
     <button type="button" className="rounded border px-3 py-1 disabled:opacity-50" disabled={saving||legs.length!==count}
       onClick={()=>onSave(legs.map(p=>p.key))}>Save selected FanDuel picks</button>
   </div>}
   {!filtered.length&&<p>No current verified offers match this filter.</p>}
   <ul className="divide-y">{filtered.slice(current*size,(current+1)*size).map(q=>{
     const p=eligible.find(p=>p.key===q.selectionKey),checked=!!p&&selected.includes(p.key);
     return <li key={q.key} className="py-2">
       <div>{book==='fanduel'&&<input aria-label={'Select '+(q.player||q.matchup)+' '+label(q.market)+' '+q.outcome+' '+(q.line??'')} type="checkbox" checked={checked}
         disabled={!checked&&(!p||!canAddSportsbookPick(legs,p,sport,count,singleGame))}
         onChange={()=>{if(p)setSelected(old=>checked?old.filter(k=>k!==p.key):[...old,p.key])}}/>}
         {' '}{q.player||q.matchup} · {label(q.market)} · {q.outcome} {q.line??''}{q.odds!==null&&' · '+(q.odds>0?'+':'')+q.odds}
       </div>
       <p className="text-sm">{q.matchup} · {q.period==='full'?'Full game':q.period} · {new Date(q.kickoff).toLocaleString()}
         {q.restriction?' · Review only: '+q.restriction:book!=='fanduel'?' · Select in Player projections below':''}</p>
     </li>;
   })}</ul>
   {filtered.length>size&&<div className="flex gap-3 items-center">
     <button type="button" disabled={current===0} onClick={()=>setPage(current-1)}>Previous markets</button><span>Page {current+1} of {Math.ceil(filtered.length/size)}</span>
     <button type="button" disabled={(current+1)*size>=filtered.length} onClick={()=>setPage(current+1)}>Next markets</button>
   </div>}
 </section>;
}
