'use client';

import Link from 'next/link';
import { BOOKS, type Book, type FeedSport, type slateOptions } from '@/lib/sports/slate';
import { useEffect, useRef, useState } from 'react';
import {SportsPaperHistory} from './SportsPaperHistory';
import {ProjectionBoard,type Projection} from './ProjectionBoard';
import {entryLimits,type EntryMode} from '@/lib/sports/dfs';
import {sportWorkspaces,sportsDashboard} from '@/lib/sports/workspaces';
const bookNames: Record<Book, string> = {fanduel:'FanDuel', prizepicks:'PrizePicks', underdog:'Underdog'};
type Option=ReturnType<typeof slateOptions>[number]&{paperOptionId?:string};
type Feed = {status?: string; fetchedAt?: string | null; quotaRemaining?: string | null; options?: Option[]; error?: string;
  projections?:Projection[];coverage?:string;missingMarkets?:string[];unsupportedMarkets?:string[]};

export function SportsWorkspace({sport}:{sport?:FeedSport}) {
  const [previewSport, setPreviewSport] = useState<FeedSport>('NFL');
  const selected=sport??previewSport;
  const [book, setBook] = useState<Book>('fanduel');
  const [mode,setMode]=useState<EntryMode>('standard');
  const [count, setCount] = useState(6);
  const [loaded, setLoaded] = useState<{endpoint:string;feed:Feed}|null>(null);
  const [generation,setGeneration]=useState<{endpoint:string;message:string}|null>(null);
  const [paperVersion,setPaperVersion]=useState(0);
  const [saving,setSaving]=useState(false);
  const [paperStatus,setPaperStatus]=useState<{sport:FeedSport;message:string}|null>(null);
  const requestId = useRef(0);
  const {min,max}=entryLimits(book,mode);
  const endpoint = `/api/sports/odds?sport=${selected}&book=${book}&count=${count}&mode=${mode}`;
  const feed=loaded?.endpoint===endpoint?loaded.feed:null;
  const options=feed?.options??[];
  const canGenerate=options.some(option=>option.legs.length===count);
  const canSave=options.some(option=>option.paperOptionId);
  const generationReason=!feed?'Checking the cached odds.'
    : feed.status==='empty'||feed.status==='not_configured'?'No PropLine odds snapshot has been cached for this sport.'
    : feed.status==='stale'?'The cached snapshot is stale. Current pregame odds are required.'
    : feed.status==='unavailable'||!feed.options?'The odds snapshot is unavailable.'
    : `There are not enough current ${bookNames[book]} picks for a ${count}-pick ticket.`;
  const saveReason=book!=='fanduel'?'Paper saving requires standard player projections with a published base payout and verified team eligibility.'
    : 'Generate an eligible FanDuel ticket from current pregame quotes to save it.';
  function changeFormat(nextBook:Book,nextMode:EntryMode){
    const next=entryLimits(nextBook,nextMode);
    setBook(nextBook);
    setMode(nextMode);
    setCount(value=>Math.max(next.min,Math.min(next.max,value)));
  }
  async function load(endpoint: string, method: 'GET' | 'POST', generate=false) {
    const id = ++requestId.current;
    setLoaded(null);
    setGeneration(generate?{endpoint,message:'Generating from cached odds…'}:null);
    try {
      const response = await fetch(endpoint, {method, cache:'no-store'});
      const result = await response.json() as Feed;
      if (id === requestId.current) {
        setLoaded({endpoint,feed:result});
        if (generate) {
          const generated=result.options?.filter(option=>option.legs.length>0).length??0;
          setGeneration({endpoint,message:generated?`Generated ${generated} ${count}-pick ${generated===1?'ticket':'tickets'} from cached odds.`:'No eligible tickets could be generated from cached odds.'});
        }
      }
    } catch {
      if (id === requestId.current) {
        setLoaded({endpoint,feed:{status:'unavailable', error:'Could not load PropLine snapshot.'}});
        setGeneration(null);
      }
    }
  }
  useEffect(() => {
    void load(endpoint, 'GET');
    return () => { requestId.current++; };
  }, [endpoint]);
  const current = sportWorkspaces.find(workspace => workspace.id === selected)!;
  async function save(choice:{strategy:string;optionId:string}|{selection:string[]}){
    const sport=selected;
    setSaving(true);
    setPaperStatus(null);
    try{
      const response=await fetch('/api/sports/paper',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'save',sport,book,mode,count,...choice})});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error);
      setPaperVersion(n=>n+1);
      setPaperStatus({sport,message:result.created?'Paper ticket saved.':'Paper ticket already saved.'});
    }catch(e){setPaperStatus({sport,message:e instanceof Error&&e.message?e.message:'Paper ticket could not be saved.'});}
    finally{setSaving(false);}
  }
  return (
    <main className="mx-auto w-full max-w-4xl p-6 space-y-6">
      <header className="space-y-2">
        {sport&&<Link href={sportsDashboard} className="inline-block underline">Back to sports dashboard</Link>}
        <h1 className="text-3xl font-bold">{sport?`${sport} Parlay Lab`:'Sports Parlay Lab'}</h1>
        <a href={`/api/admin?next=${sport?current.slug:'sports'}`} className="underline">Administrator sign-in</a>
      </header>
      {sport?<nav aria-label={`${sport} workspace sections`} className="flex flex-wrap gap-2">
        <a href="#ticket-builder" className="rounded border border-line px-3 py-2">Ticket builder</a>
        <a href="#paper-ticket-history" className="rounded border border-line px-3 py-2">Paper ticket tracking</a>
      </nav>:<nav aria-label="Sports" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {sportWorkspaces.map((sport) => (
          <button key={sport.id} type="button" aria-pressed={selected === sport.id}
            onClick={() => setPreviewSport(sport.id)}
            className={`rounded-lg border p-4 text-left ${selected === sport.id ? 'border-blue-500 ring-2 ring-blue-500' : 'border-gray-400'}`}>
            <strong className="block">{sport.id}</strong><span>{sport.title}</span>
          </button>
        ))}
      </nav>}
      <section id="ticket-builder" aria-live="polite" className="rounded-lg border p-5 space-y-3">
        <h2 className="text-xl font-semibold">{sport?'Ticket builder':`${current.id} — ${current.title}`}</h2>
        <div className="flex flex-wrap items-end gap-4">
          <label>Book <select aria-label="Book" value={book} onChange={e => changeFormat(e.target.value as Book,'standard')}>
            {BOOKS.map(b => <option key={b} value={b}>{bookNames[b]}</option>)}
          </select></label>
          <label>Picks <select aria-label="Picks" value={count} onChange={e => setCount(Number(e.target.value))}>
            {Array.from({length:max-min+1},(_,i)=>min+i).map(n => <option key={n}>{n}</option>)}
          </select></label>
          {book!=='fanduel'&&<label>Entry format <select aria-label="Entry format" value={mode} onChange={e=>changeFormat(book,e.target.value as EntryMode)}>
            <option value="standard">{book==='prizepicks'?'Power':'Standard'}</option><option value="flex">Flex</option>
          </select></label>}
          <button type="button" className="rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50" disabled={!canGenerate}
            aria-describedby={!canGenerate?'generate-ticket-reason':undefined} onClick={()=>void load(endpoint,'GET',true)}>Generate Ticket</button>
          <button type="button" className="rounded bg-blue-700 px-4 py-2 text-white" disabled={!feed} onClick={() => void load(endpoint, 'POST')}>Refresh PropLine</button>
        </div>
        {!canGenerate&&<p id="generate-ticket-reason">{generationReason}</p>}
        {generation?.endpoint===endpoint&&<p role="status">{generation.message}</p>}
        <div className="rounded border p-3 space-y-1">
          <strong>PropLine snapshot</strong>
          <p role="status">Status: {feed ? feed.status ?? 'unavailable' : 'Loading'}</p>
          <p>Last fetched: {feed?.fetchedAt ? new Date(feed.fetchedAt).toLocaleString() : 'Not yet'}</p>
          {feed?.quotaRemaining != null && <p>API requests remaining today: {feed.quotaRemaining}</p>}
          {feed?.error && <p>{feed.error}</p>}
        </div>
        <p className="text-sm">{book === 'fanduel' ? 'Strategies rank by listed prices. Combined prices are theoretical.' : 'Paper entries use published base payouts for eligible, unmodified player picks. Verify actual eligibility and payouts in the provider app.'}</p>
        {!canSave&&<div className="space-y-1">
          <button type="button" className="rounded border px-3 py-1 opacity-50" disabled aria-describedby="save-paper-reason">Save Paper Ticket</button>
          <p id="save-paper-reason">{saveReason}</p>
        </div>}
        {paperStatus?.sport===selected&&<p role="status">{paperStatus.message}</p>}
        {options.map(option => <article key={option.label} aria-label={option.label} className="rounded border p-3 space-y-2">
          <h3 className="font-semibold">{option.label}</h3>
          {option.missing ? <p>{option.missing}</p> : <ul className="list-disc pl-5">
            {option.legs.map(pick => <li key={pick.key}>
              {pick.player || pick.matchup} · {pick.market.replaceAll('_', ' ')} · {book==='fanduel'?pick.side:pick.side==='Over'?'Higher':'Lower'}{pick.line !== null && ` ${pick.line}`}
            </li>)}
          </ul>}
          {option.theoreticalDecimal !== null && <p>Theoretical combined price {option.theoreticalDecimal.toFixed(2)}×</p>}
          {option.baseMultiplier!==null&&<p>Published base return with all picks correct {option.baseMultiplier}×</p>}
          {option.paperOptionId&&<button type="button" className="rounded border px-3 py-1" disabled={saving}
            onClick={()=>void save({strategy:option.label,optionId:option.paperOptionId!})}>Save Paper Ticket</button>}
        </article>)}
        {!sport && (
          <Link href={current.href} className="inline-block rounded bg-blue-700 px-4 py-2 text-white">Open {selected} Parlay Lab</Link>
        )}
      </section>
      {book!=='fanduel'&&<ProjectionBoard key={endpoint} book={book} mode={mode} count={count}
        projections={feed?.projections??[]} coverage={feed?.coverage??'unverified'}
        missingMarkets={feed?.missingMarkets??[]} unsupportedMarkets={feed?.unsupportedMarkets??[]}
        saving={saving} onSave={selection=>void save({selection})}/>}
      <SportsPaperHistory key={`${selected}:${book}`} sport={selected} book={book} version={paperVersion}/>
    </main>
  );
}
