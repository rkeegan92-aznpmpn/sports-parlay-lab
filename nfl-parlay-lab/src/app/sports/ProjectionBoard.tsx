'use client';

import {useState} from 'react';
import {canAddProjection,hasDifferentTeams,type Pick} from '@/lib/sports/slate';
import {DFS_PAYOUT_VERSION,DFS_RULES,dfsMultiplier,type DfsBook,type EntryMode} from '@/lib/sports/dfs';

export type Projection=Pick & {book:DfsBook};
const pageSize=40;
const names={prizepicks:'PrizePicks',underdog:'Underdog'};

export function ProjectionBoard({book,mode,count,projections,coverage,missingMarkets,unsupportedMarkets,saving,onSave}:{
  book:DfsBook;mode:EntryMode;count:number;projections:Projection[];coverage:string;missingMarkets:string[];
  unsupportedMarkets:string[];saving:boolean;onSave:(keys:string[])=>void;
}){
  const [query,setQuery]=useState('');
  const [compare,setCompare]=useState(false);
  const [direction,setDirection]=useState('');
  const [page,setPage]=useState(0);
  const [selected,setSelected]=useState<string[]>([]);
  const legs=projections.filter(pick=>pick.book===book&&selected.includes(pick.key));
  const visible=projections.filter(pick=>(compare||pick.book===book)&&(!direction||pick.side===direction)&&
    `${pick.player} ${pick.matchup} ${pick.market.replaceAll('_',' ')}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b)=>a.player.localeCompare(b.player)||a.matchup.localeCompare(b.matchup)||a.market.localeCompare(b.market)||
      a.side.localeCompare(b.side)||(a.line??0)-(b.line??0));
  const currentPage=Math.min(page,Math.max(0,Math.ceil(visible.length/pageSize)-1));
  const rules=DFS_RULES[book];
  return <section className="space-y-3 rounded border p-3" aria-label="Player projections">
    <h3 className="font-semibold">Player projections</h3>
    <p>{names[book]} coverage: {coverage}. {projections.filter(p=>p.book===book).length} current projection sides.</p>
    <p><a href={rules.url} className="underline">Published payout rules</a> ({rules.date}, paper schedule v{DFS_PAYOUT_VERSION}). Paper entries require different players across at least two teams. Same-game entries use simulated base payouts only; actual platform multipliers may differ.</p>
    <details>
      <summary>Market coverage</summary>
      {missingMarkets.length>0&&<p>Markets absent from the provider response: {missingMarkets.join(', ')}.</p>}
      <p>Markets without paper grading support: {unsupportedMarkets.join(', ')}.</p>
      <p>Special projections and adjusted payouts are available for comparison when supplied. Their entry payouts require platform confirmation.</p>
    </details>
    <div className="flex flex-wrap gap-3">
      <label>Filter players, matchups or stats <input type="search" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/></label>
      <label>Direction <select value={direction} onChange={e=>{setDirection(e.target.value);setPage(0);}}>
        <option value="">Both</option><option value="Over">Higher</option><option value="Under">Lower</option>
      </select></label>
      <label><input type="checkbox" checked={compare} onChange={e=>{setCompare(e.target.checked);setPage(0);}}/> Compare both platforms</label>
    </div>
    <div className="space-y-1">
      <p>{legs.length} of {count} selected · {dfsMultiplier(book,mode,count)}× simulated base return with all picks correct</p>
      {legs.map(pick=><button key={pick.key} type="button" className="mr-2 rounded border px-2 py-1"
        onClick={()=>setSelected(values=>values.filter(key=>key!==pick.key))}>
        Remove {pick.player} {pick.side==='Over'?'Higher':'Lower'} {pick.line} {pick.market.replaceAll('_',' ')}
      </button>)}
      <button type="button" className="rounded border px-3 py-1 disabled:opacity-50"
        disabled={saving||legs.length!==count||!hasDifferentTeams(legs)} onClick={()=>onSave(legs.map(leg=>leg.key))}>Save selected projections</button>
    </div>
    <p>{visible.length} matching sides</p>
    <ul className="divide-y">
      {visible.slice(currentPage*pageSize,(currentPage+1)*pageSize).map(pick=>{
        const checked=legs.some(leg=>leg.key===pick.key)&&pick.book===book;
        return <li key={`${pick.book}:${pick.key}`} className="py-2">
          <label className="block"><input type="checkbox" checked={checked}
            disabled={!checked&&(pick.book!==book||legs.length>=count||!canAddProjection(legs,pick))}
            onChange={()=>setSelected(values=>checked?values.filter(key=>key!==pick.key):[...values,pick.key])}/>
            {' '}{pick.player} · {pick.market.replaceAll('_',' ')} · {pick.side==='Over'?'Higher':'Lower'} {pick.line}
          </label>
          <p className="text-sm">{names[pick.book]} · {pick.matchup} · {new Date(pick.kickoff).toLocaleString()}
            {pick.team&&` · ${pick.team}`}
            {pick.lineType&&` · ${pick.lineType}`}{pick.tier&&` · ${pick.tier}`}
            {pick.pickMultiplier!=null&&` · ${pick.pickMultiplier}× pick modifier`}
            {pick.entryRestriction&&` · ${pick.entryRestriction}`}</p>
        </li>;
      })}
    </ul>
    {visible.length>pageSize&&<div className="flex items-center gap-3">
      <button type="button" disabled={currentPage===0} onClick={()=>setPage(currentPage-1)}>Previous projections</button>
      <span>Page {currentPage+1} of {Math.ceil(visible.length/pageSize)}</span>
      <button type="button" disabled={(currentPage+1)*pageSize>=visible.length} onClick={()=>setPage(currentPage+1)}>Next projections</button>
    </div>}
  </section>;
}
