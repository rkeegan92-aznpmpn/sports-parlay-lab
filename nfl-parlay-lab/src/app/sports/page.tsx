'use client';

import Link from 'next/link';
import { BOOKS, type Book, type FeedSport, type slateOptions } from '@/lib/sports/slate';
import { useEffect, useRef, useState } from 'react';
import {SportsPaperHistory} from './SportsPaperHistory';

const sports: { id: FeedSport; title: string }[] = [
  { id: 'NFL', title: 'Football' },
  { id: 'NBA', title: 'Basketball' },
  { id: 'MLB', title: 'Baseball' },
  { id: 'MMA', title: 'Mixed Martial Arts' },
];
const bookNames: Record<Book, string> = {fanduel:'FanDuel', prizepicks:'PrizePicks', underdog:'Underdog'};
type Option=ReturnType<typeof slateOptions>[number]&{paperOptionId?:string};
type Feed = {status?: string; fetchedAt?: string | null; quotaRemaining?: string | null; options?: Option[]; error?: string};

export default function SportsHome() {
  const [selected, setSelected] = useState<FeedSport>('NFL');
  const [book, setBook] = useState<Book>('fanduel');
  const [count, setCount] = useState(6);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [paperVersion,setPaperVersion]=useState(0);
  const [saving,setSaving]=useState(false);
  const [paperStatus,setPaperStatus]=useState<{sport:FeedSport;message:string}|null>(null);
  const requestId = useRef(0);
  const endpoint = `/api/sports/odds?sport=${selected}&book=${book}&count=${count}`;
  async function load(endpoint: string, method: 'GET' | 'POST') {
    const id = ++requestId.current;
    setFeed(null);
    try {
      const response = await fetch(endpoint, {method, cache:'no-store'});
      const result = await response.json() as Feed;
      if (id === requestId.current) setFeed(result);
    } catch {
      if (id === requestId.current) setFeed({status:'unavailable', error:'Could not load PropLine snapshot.'});
    }
  }
  useEffect(() => {
    void load(endpoint, 'GET');
    return () => { requestId.current++; };
  }, [endpoint]);
  const current = sports.find((sport) => sport.id === selected)!;
  async function save(option:Option){
    const sport=selected;
    setSaving(true);
    setPaperStatus(null);
    try{
      const response=await fetch('/api/sports/paper',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'save',sport,count,strategy:option.label,optionId:option.paperOptionId})});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error);
      setPaperVersion(n=>n+1);
      setPaperStatus({sport,message:result.created?'Paper ticket saved.':'Paper ticket already saved.'});
    }catch(e){setPaperStatus({sport,message:e instanceof Error&&e.message?e.message:'Paper ticket could not be saved.'});}
    finally{setSaving(false);}
  }
  return (
    <main className="mx-auto max-w-4xl p-6 space-y-6">
      <header className="space-y-2">
        <h1 className="text-3xl font-bold">Sports Parlay Lab</h1>
      </header>
      <nav aria-label="Sports" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {sports.map((sport) => (
          <button key={sport.id} type="button" aria-pressed={selected === sport.id}
            onClick={() => setSelected(sport.id)}
            className={`rounded-lg border p-4 text-left ${selected === sport.id ? 'border-blue-500 ring-2 ring-blue-500' : 'border-gray-400'}`}>
            <strong className="block">{sport.id}</strong><span>{sport.title}</span>
          </button>
        ))}
      </nav>
      <section aria-live="polite" className="rounded-lg border p-5 space-y-3">
        <h2 className="text-xl font-semibold">{current.id} — {current.title}</h2>
        <div className="flex flex-wrap items-end gap-4">
          <label>Book <select value={book} onChange={e => setBook(e.target.value as Book)}>
            {BOOKS.map(b => <option key={b} value={b}>{bookNames[b]}</option>)}
          </select></label>
          <label>Picks <select value={count} onChange={e => setCount(Number(e.target.value))}>
            {[4,5,6,7,8].map(n => <option key={n}>{n}</option>)}
          </select></label>
          <button type="button" className="rounded bg-blue-700 px-4 py-2 text-white" disabled={!feed} onClick={() => void load(endpoint, 'POST')}>Refresh PropLine</button>
        </div>
        <div className="rounded border p-3 space-y-1">
          <strong>PropLine snapshot</strong>
          <p role="status">Status: {feed ? feed.status ?? 'unavailable' : 'Loading'}</p>
          <p>Last fetched: {feed?.fetchedAt ? new Date(feed.fetchedAt).toLocaleString() : 'Not yet'}</p>
          {feed?.quotaRemaining != null && <p>API requests remaining today: {feed.quotaRemaining}</p>}
          {feed?.error && <p>{feed.error}</p>}
        </div>
        <p className="text-sm">{book === 'fanduel' ? 'Strategies rank by listed prices. Combined prices are theoretical.' : 'Check entry eligibility and payouts in the DFS app.'}</p>
        {paperStatus?.sport===selected&&<p role="status">{paperStatus.message}</p>}
        {feed?.options?.map(option => <article key={option.label} className="rounded border p-3 space-y-2">
          <h3 className="font-semibold">{option.label}</h3>
          {option.missing ? <p>{option.missing}</p> : <ul className="list-disc pl-5">
            {option.legs.map(pick => <li key={pick.key}>
              {pick.player || pick.matchup} · {pick.market.replaceAll('_', ' ')} · {pick.side}{pick.line !== null && ` ${pick.line}`}
            </li>)}
          </ul>}
          {option.theoreticalDecimal !== null && <p>Theoretical combined price {option.theoreticalDecimal.toFixed(2)}×</p>}
          {option.paperOptionId&&<button type="button" className="rounded border px-3 py-1" disabled={saving} onClick={()=>void save(option)}>Save {option.label} paper ticket</button>}
        </article>)}
        {selected === 'NFL' && (
          <Link href="/" className="inline-block rounded bg-blue-700 px-4 py-2 text-white">Open NFL Parlay Lab</Link>
        )}
      </section>
      {selected!=='NFL'&&<SportsPaperHistory key={selected} sport={selected} version={paperVersion}/>}
    </main>
  );
}
