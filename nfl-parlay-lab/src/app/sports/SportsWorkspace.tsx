'use client';

import Link from 'next/link';
import { BOOKS, SPORT_FEEDS, type Book, type FeedSport, type Pick, type slateOptions } from '@/lib/sports/slate';
import { useEffect, useRef, useState } from 'react';
import {SportsPaperHistory} from './SportsPaperHistory';
import {ProjectionBoard,type Projection} from './ProjectionBoard';
import {MarketInventory} from './MarketInventory';
import type {OfferedQuote} from '@/lib/sports/marketInventory';
import {PracticeBoard} from './PracticeBoard';
import type {PracticeSource} from '@/lib/sports/practice';
import {acceptsEntryCount,entryLimits,type EntryMode} from '@/lib/sports/dfs';
import {type GameMode,type NflWindow} from '@/lib/sports/gameSelection';
import {sportWorkspaces,sportsDashboard} from '@/lib/sports/workspaces';
const bookNames: Record<Book, string> = {fanduel:'FanDuel', prizepicks:'PrizePicks', underdog:'Underdog'};
type Option=ReturnType<typeof slateOptions>[number]&{paperOptionId?:string};
type Archive={fetchedAt:string;lines:{player:string;matchup:string;market:string;side:string;line:number|null;odds?:number}[]};
type Feed = {status?: string; fetchedAt?: string | null; quotaRemaining?: string | null; quotaResetAt?: number | null; options?: Option[]; error?: string;
  quotaBudget?:{limit:number;remaining:number;resetAt:number;cooldownUntil:number|null}|null;
  offeredQuotes?:OfferedQuote[];sportsbookPicks?:Pick[];
  projections?:Projection[];coverage?:string;missingMarkets?:string[];unsupportedMarkets?:string[];
  archive?:Archive|null;cacheOnly?:boolean;manualRefreshEnabled?:boolean;keyConfigured?:boolean;slateLabel?:string|null;researchOnly?:boolean;
  games?:{id:string;matchup:string;kickoff:string}[];dates?:string[];selectionReason?:string|null;
  diagnostics?:{staleQuotes:number;missingPlayers:number;unverifiedPlayers:number}};

function ArchivedLines({archive}:{archive:Archive}){
  const [limit,setLimit]=useState(30);
  return <details className="rounded border p-3">
    <summary>Archived PropLine lines · {archive.lines.length} · {new Date(archive.fetchedAt).toLocaleString()}</summary>
    <p className="my-2 text-sm">Historical prices are available for review only.</p>
    <ul className="space-y-1">{archive.lines.slice(0,limit).map((line,index)=><li key={index}>
      {line.player||line.matchup} · {line.market.replaceAll('_',' ')} · {line.side} {line.line}
      {line.odds!=null&&` · ${line.odds>0?'+':''}${line.odds}`}
      {line.player&&<span className="block text-sm">{line.matchup}</span>}
    </li>)}</ul>
    {limit<archive.lines.length&&<button type="button" className="mt-3 rounded border px-3 py-2" onClick={()=>setLimit(n=>n+30)}>Show more archived lines</button>}
  </details>;
}

export function SportsWorkspace({sport}:{sport?:FeedSport}) {
  const [previewSport, setPreviewSport] = useState<FeedSport>('NFL');
  const selected=sport??previewSport;
  const [book, setBook] = useState<Book>('fanduel');
  const [mode,setMode]=useState<EntryMode>('standard');
  const [source,setSource]=useState<'propline'|PracticeSource>('propline');
  const [urlReady,setUrlReady]=useState(false);
  const [nflWindow,setNflWindow]=useState<NflWindow>('week');
  const [gameMode,setGameMode]=useState<GameMode>('all');
  const [gameIds,setGameIds]=useState<string[]>([]);
  const [date,setDate]=useState('');
  const [quotaMessage,setQuotaMessage]=useState('');
  const [savingLimit,setSavingLimit]=useState(false);
  const [refreshing,setRefreshing]=useState(false);
  const [count, setCount] = useState(6);
  const [loaded, setLoaded] = useState<{endpoint:string;feed:Feed}|null>(null);
  const [generation,setGeneration]=useState<{endpoint:string;message:string}|null>(null);
  const [paperVersion,setPaperVersion]=useState(0);
  const [saving,setSaving]=useState(false);
  const [schedule,setSchedule]=useState<{sport:FeedSport;message:string}|null>(null);
  const [paperStatus,setPaperStatus]=useState<{endpoint:string;optionId?:string;message:string}|null>(null);
  const requestId = useRef(0);
  useEffect(()=>{
    const params=new URLSearchParams(window.location.search);
    const practice=params.get('practice');
    if(practice==='demo'||practice==='manual'){
      const savedBook=params.get('practiceBook') as Book|null;
      const currentBook=savedBook&&BOOKS.includes(savedBook)?savedBook:'fanduel';
      const currentMode=params.get('practiceMode')==='flex'&&currentBook!=='fanduel'?'flex':'standard';
      const currentCount=Number(params.get('practiceCount'));
      const currentSport=params.get('practiceSport') as FeedSport|null;
      setSource(practice);
      setBook(currentBook);
      setMode(currentMode);
      if(acceptsEntryCount(currentBook,currentMode,currentCount))setCount(currentCount);
      if(currentSport&&Object.hasOwn(SPORT_FEEDS,currentSport))setPreviewSport(currentSport);
    }
    setUrlReady(true);
  },[]);
  useEffect(()=>{
    if(!urlReady)return;
    const url=new URL(window.location.href);
    const values={practice:source,practiceBook:book,practiceMode:mode,practiceCount:String(count),practiceSport:selected};
    for(const [name,value] of Object.entries(values)){
      if(source==='propline')url.searchParams.delete(name);
      else url.searchParams.set(name,value);
    }
    if(url.href!==window.location.href)window.history.replaceState(window.history.state,'',url);
  },[urlReady,source,book,mode,count,selected]);
  const {min,max}=entryLimits(book,mode);
  const slateWindow=selected==='NFL'?nflWindow:'week';
  const catalogEndpoint=`/api/sports/odds?sport=${selected}&book=${book}&count=${count}&mode=${mode}&window=${slateWindow}`;
  const selectionEndpoint=catalogEndpoint+(date&&selected!=='NFL'?`&date=${date}`:'');
  const endpoint=selectionEndpoint+`&gameMode=${gameMode}`+gameIds.map(id=>`&game=${encodeURIComponent(id)}`).join('');
  const feed=loaded?.endpoint===endpoint?loaded.feed:null;
  const games=loaded?.endpoint.startsWith(selectionEndpoint+'&gameMode=')?loaded.feed.games??[]:[];
  const dates=loaded?.endpoint.startsWith(catalogEndpoint+'&')?loaded.feed.dates??[]:[];
  const options=feed?.options??[];
  const canGenerate=options.some(option=>option.legs.length===count);
  const canSave=options.some(option=>option.paperOptionId);
  const generationReason=!feed?'Checking the cached odds.'
    : feed.status==='empty'||feed.status==='not_configured'?'Odds unavailable. This sport has no cached PropLine board. Demo and Manual projections can generate practice tickets.'
    : feed.status==='stale'?'The cached snapshot is stale. Current pregame odds are required.'
    : feed.status==='generation_error'?'Generation error. The app could not process the cached board.'
    : feed.status==='unavailable'||!feed.options?'The odds snapshot is unavailable.'
    : feed.selectionReason??`There are not enough current ${bookNames[book]} picks for a ${count}-pick ticket on this selection.`;
  const saveReason=book!=='fanduel'?'Paper saving requires standard player projections with a published base payout and verified team eligibility.'
    : 'Generate an eligible FanDuel ticket from current pregame quotes to save it.';
  function changeFormat(nextBook:Book,nextMode:EntryMode){
    const next=entryLimits(nextBook,nextMode);
    setBook(nextBook);
    setMode(nextMode);
    if(nextBook!==book)setGameIds([]);
    setCount(value=>Math.max(next.min,Math.min(next.max,value)));
  }
  async function load(endpoint: string, method: 'GET' | 'POST', generate=false) {
    const id = ++requestId.current;
    setGeneration(generate?{endpoint,message:'Generating from cached odds…'}:null);
    try {
      const response = await fetch(endpoint, {method, cache:'no-store',credentials:'same-origin',redirect:'error',
        ...(method==='POST'&&{headers:{'X-Parlay-Action':'1','Content-Type':'application/json'},body:JSON.stringify({confirmRefresh:true})})});
      const result = await response.json() as Feed;
      if(!response.ok)throw new Error(response.status===401?'Use Administrator sign-in, then try refreshing again.'
        :response.status===403?'Refresh was blocked. Reopen the workspace from the app’s main address and try again.'
        :result.error||`Could not load the odds snapshot (HTTP ${response.status}).`);
      if (id === requestId.current) {
        setLoaded({endpoint,feed:result});
        if (generate) {
          const generated=result.options?.filter(option=>option.legs.length>0).length??0;
          setGeneration({endpoint,message:generated?`Generated ${generated} ${count}-pick ${generated===1?'ticket':'tickets'} from cached odds.`:'No eligible tickets could be generated from cached odds.'});
        }
      }
    } catch (error) {
      if (id === requestId.current) {
        const message=error instanceof Error?error.message:'Could not load PropLine snapshot.';
        setLoaded(previous=>({endpoint,feed:{...(method==='POST'&&previous?.endpoint===endpoint?previous.feed:{status:'unavailable'}),error:message}}));
        setGeneration(null);
      }
    }
  }
  async function refreshBoard(){
    if(!window.confirm('Send up to one PropLine request? The provider may charge credits.'))return;
    setRefreshing(true);
    try{await load(endpoint,'POST');}finally{setRefreshing(false);}
  }
  async function saveLimit(value:FormDataEntryValue|null){
    setQuotaMessage('');
    setSavingLimit(true);
    try{
      const response=await fetch('/api/sports/odds',{method:'PATCH',credentials:'same-origin',
        headers:{'X-Parlay-Action':'1','Content-Type':'application/json'},body:JSON.stringify({dailyLimit:Number(value)})});
      const result=await response.json();
      if(!response.ok)throw new Error(response.status===401?'Use Administrator sign-in, then try again.':result.error);
      setQuotaMessage('App daily allowance saved. Requests already used still count.');
      await load(endpoint,'GET');
    }catch(error){setQuotaMessage(error instanceof Error?error.message:'Could not save the daily allowance.');}
    finally{setSavingLimit(false);}
  }
  useEffect(() => {
    if(source==='propline')void load(endpoint, 'GET');
    return () => { requestId.current++; };
  }, [endpoint,source]);
  async function checkSchedule(){
    setSchedule({sport:selected,message:'Checking the public schedule…'});
    try{
      const response=await fetch(endpoint+'&schedule=1');
      if(!response.ok)throw new Error();
      const result=await response.json();
      const period=result.window==='day'?'on the checked schedule date':'in the next 14 days';
      const message=result.state==='offseason'?'MLB’s official calendar shows the offseason. Practice modes are available.'
        :result.state==='upcoming'?`Public schedule lists ${result.count} upcoming events ${period}. Odds availability is checked separately.`
        :result.state==='no-upcoming'?`The public schedule lists no upcoming events ${period}.`
        :result.state==='in-season'?'MLB’s official calendar is outside the offseason. This does not confirm odds availability.'
        :'Public schedule unavailable. Season status is unconfirmed.';
      setSchedule({sport:selected,message});
    }catch{setSchedule({sport:selected,message:'Public schedule unavailable. Season status is unconfirmed.'});}
  }
  const current = sportWorkspaces.find(workspace => workspace.id === selected)!;
  async function save(choice:{strategy:string;optionId:string}|{selection:string[]}){
    const sport=selected;
    setSaving(true);
    setPaperStatus(null);
    try{
      const response=await fetch('/api/sports/paper',{method:'POST',credentials:'same-origin',redirect:'error',
        headers:{'Content-Type':'application/json','X-Parlay-Action':'1'},
        body:JSON.stringify({action:'save',sport,book,mode,count,window:slateWindow,gameMode,gameIds,
          ...(date&&selected!=='NFL'&&{date}),...choice})});
      const result=await response.json();
      if(!response.ok)throw new Error(response.status===401?'Use Administrator sign-in, then try saving again.'
        :response.status===403?'Save was blocked. Reopen the workspace from the app’s main address and try again.'
        :result.error||`Paper save failed (HTTP ${response.status}).`);
      setPaperVersion(n=>n+1);
      setPaperStatus({endpoint,optionId:'optionId' in choice?choice.optionId:undefined,message:result.created?'Paper ticket saved.':'Paper ticket already saved.'});
    }catch(e){setPaperStatus({endpoint,optionId:'optionId' in choice?choice.optionId:undefined,message:e instanceof Error&&e.message?e.message:'Paper ticket could not be saved.'});}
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
            onClick={() => {setPreviewSport(sport.id);setDate('');setGameIds([]);}}
            className={`rounded-lg border p-4 text-left ${selected === sport.id ? 'border-blue-500 ring-2 ring-blue-500' : 'border-gray-400'}`}>
            <strong className="block">{sport.id}</strong><span>{sport.title}</span>
          </button>
        ))}
      </nav>}
      <section id="ticket-builder" aria-live="polite" className="rounded-lg border p-5 space-y-3">
        <h2 className="text-xl font-semibold">{sport?'Ticket builder':`${current.id} — ${current.title}`}</h2>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Projection source">
          {([['propline','PropLine cache'],['demo','Demo mode'],['manual','Manual projections']] as const).map(([value,label])=>
            <button key={value} type="button" aria-pressed={source===value}
              className="rounded border border-line px-3 py-2 aria-pressed:border-neon aria-pressed:text-neon"
              onClick={()=>setSource(value)}>{label}</button>)}
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <label>Book <select aria-label="Book" value={book} onChange={e => changeFormat(e.target.value as Book,'standard')}>
            {BOOKS.map(b => <option key={b} value={b}>{bookNames[b]}</option>)}
          </select></label>
          {selected==='NFL'&&source==='propline'&&<label>NFL schedule <select aria-label="NFL schedule" value={nflWindow} onChange={e=>{setNflWindow(e.target.value as NflWindow);setGameIds([]);}}>
            <option value="week">Current NFL week</option><option value="sunday">Sunday NFL slate (all games)</option>
            <option value="sunday-early">Sunday morning / early games</option>
            <option value="sunday-late">Sunday afternoon / late games</option>
            <option value="sunday-night">Sunday night games</option>
            <option value="monday">Monday Night Football</option>
            <option value="thursday">Thursday Night Football</option>
          </select></label>}
          {source==='propline'&&selected!=='NFL'&&<label>{selected==='MMA'?'Event date':'Game date'} <select aria-label={selected==='MMA'?'Event date':'Game date'} value={date} onChange={e=>{setDate(e.target.value);setGameIds([]);}}>
            <option value="">Earliest available</option>
            {[...new Set([...dates,...(date?[date]:[])])].sort().map(day=><option key={day} value={day}>{day} (ET)</option>)}
          </select></label>}
          {source==='propline'&&<label>Game selection <select aria-label="Game selection" value={gameMode} onChange={e=>{setGameMode(e.target.value as GameMode);setGameIds([]);}}>
            <option value="all">All upcoming games on this slate</option>
            <option value="one">One game</option>
            <option value="two">Two games</option>
            <option value="multiple">Multiple games (3+)</option>
          </select></label>}
          <label>Picks <select aria-label="Picks" value={count} onChange={e => setCount(Number(e.target.value))}>
            {Array.from({length:max-min+1},(_,i)=>min+i).map(n => <option key={n}>{n}</option>)}
          </select></label>
          {book!=='fanduel'&&<label>Entry format <select aria-label="Entry format" value={mode} onChange={e=>changeFormat(book,e.target.value as EntryMode)}>
            <option value="standard">{book==='prizepicks'?'Power':'Standard'}</option><option value="flex">Flex</option>
          </select></label>}
          {source==='propline'&&<><button type="button" className="rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50" disabled={!canGenerate}
            aria-describedby={!canGenerate?'generate-ticket-reason':undefined} onClick={()=>void load(endpoint,'GET',true)}>Generate Ticket</button>
          <button type="button" className="rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50" disabled={!feed?.manualRefreshEnabled||!feed.quotaBudget?.remaining||!!feed.quotaBudget.cooldownUntil||refreshing} onClick={()=>void refreshBoard()}>Refresh PropLine</button></>}
        </div>
        {source==='propline'?<>
        {gameMode!=='all'&&<fieldset className="grid gap-2">
          <legend>Upcoming matchups</legend>
          {!games.length&&<p>No upcoming matchups with current selections are available.</p>}
          {games.map(game=><label key={game.id}>
            <input type="checkbox" checked={gameIds.includes(game.id)}
              disabled={!gameIds.includes(game.id)&&gameIds.length>=(gameMode==='one'?1:gameMode==='two'?2:32)}
              onChange={e=>setGameIds(ids=>e.target.checked?[...ids,game.id]:ids.filter(id=>id!==game.id))}/>
            {' '}{game.matchup} · <time dateTime={game.kickoff}>{new Date(game.kickoff).toLocaleString()}</time>
          </label>)}
        </fieldset>}
        {!canGenerate&&<p id="generate-ticket-reason">{generationReason}</p>}
        {!canGenerate&&selected!=='NFL'&&<div>
          <button type="button" className="underline" onClick={()=>void checkSchedule()}>Check public schedule</button>
          {schedule?.sport===selected&&<p role="status">{schedule.message}</p>}
        </div>}
        {generation?.endpoint===endpoint&&<p role="status">{generation.message}</p>}
        <div className="rounded border p-3 space-y-1">
          <strong>PropLine snapshot</strong>
          <p role="status">Status: {feed ? feed.status ?? 'unavailable' : 'Loading'}</p>
          <p>Last fetched: {feed?.fetchedAt ? new Date(feed.fetchedAt).toLocaleString() : 'Not yet'}</p>
          {feed?.keyConfigured===false&&<p>PropLine credentials are not configured on the server.</p>}
          {feed?.cacheOnly&&<p>Automatic provider refreshes are disabled. Administrators can confirm a manual refresh.</p>}
          {feed&&<p>Provider-reported requests remaining: {feed.quotaRemaining??'Unknown'}{feed.quotaRemaining!=null&&' at last snapshot'}.</p>}
          {feed?.quotaResetAt&&<p>Provider reset reported at last fetch: {new Date(feed.quotaResetAt).toLocaleString()}.</p>}
          {feed?.quotaBudget&&<p>App refresh budget: {feed.quotaBudget.remaining} of {feed.quotaBudget.limit} requests left.
            Resets {new Date(feed.quotaBudget.resetAt).toLocaleString()}.
            {feed.quotaBudget.cooldownUntil&&` Provider cooldown until ${new Date(feed.quotaBudget.cooldownUntil).toLocaleString()}.`}</p>}
          {feed?.quotaBudget&&<details>
            <summary>Administrator quota settings</summary>
            <form key={feed.quotaBudget.limit} onSubmit={e=>{e.preventDefault();void saveLimit(new FormData(e.currentTarget).get('limit'));}}>
              <label>App daily PropLine allowance <input name="limit" type="number" min={0} max={99999} required defaultValue={feed.quotaBudget.limit}/></label>
              <button type="submit" disabled={savingLimit} className="ml-2 rounded border px-2">Save allowance</button>
            </form>
            <p>PropLine still applies its own limits and cooldowns.</p>
          </details>}
          {quotaMessage&&<p role="status">{quotaMessage}</p>}
          {feed?.error && <p>{feed.error}</p>}
          {!!feed?.diagnostics?.staleQuotes&&<p>Expired or undated quotes withheld: {feed.diagnostics.staleQuotes}.</p>}
          {!!feed?.diagnostics?.missingPlayers&&<p>Quotes missing a player name: {feed.diagnostics.missingPlayers}.</p>}
          {!!feed?.diagnostics?.unverifiedPlayers&&<p>Quotes without a verified roster match: {feed.diagnostics.unverifiedPlayers}.</p>}
        </div>
        {feed?.archive?.lines.length? <ArchivedLines key={endpoint} archive={feed.archive}/>:null}
        <p className="text-sm">{book === 'fanduel' ? 'Strategies rank by listed prices. Combined prices are theoretical.' : 'Paper entries use published base payouts for eligible, unmodified player picks. Verify actual eligibility and payouts in the provider app.'}</p>
        {!canSave&&<div className="space-y-1">
          <button type="button" className="rounded border px-3 py-1 opacity-50" disabled aria-describedby="save-paper-reason">Save Paper Ticket</button>
          <p id="save-paper-reason">{saveReason}</p>
        </div>}
        {paperStatus?.endpoint===endpoint&&!paperStatus.optionId&&<p role="status">{paperStatus.message}</p>}
        {feed?.researchOnly&&<p>Underdog research lineups use verified cached projections. Final same-game or adjusted payouts are unavailable, so paper saving is disabled for these lineups.</p>}
        {feed?.slateLabel&&<p>{selected} slate · {feed.slateLabel}</p>}
        {options.map(option => <article key={option.label} aria-label={option.label} className="rounded border p-3 space-y-2">
          <h3 className="font-semibold">{option.label}</h3>
          {option.missing ? <p>{option.missing}</p> : <ul className="list-disc pl-5">
            {option.legs.map(pick => <li key={pick.key}>
              {pick.player || pick.matchup} · {pick.market.replaceAll('_', ' ')} · {book==='fanduel'?pick.side:pick.side==='Over'?'Higher':'Lower'}{pick.line !== null && ` ${pick.line}`}
              <span className="block text-sm">{pick.matchup} · <time dateTime={pick.kickoff}>{new Date(pick.kickoff).toLocaleString()}</time></span>
              {pick.team&&<span className="block text-sm">{pick.team}{feed?.researchOnly&&pick.pickMultiplier!==undefined&&` · Selection modifier ${pick.pickMultiplier}×`}</span>}
            </li>)}
          </ul>}
          {option.theoreticalDecimal !== null && <p>Theoretical combined price {option.theoreticalDecimal.toFixed(2)}×. Sportsbook combination pricing is unverified.</p>}
          {option.baseMultiplier!==null&&<p>Published base return with all picks correct {option.baseMultiplier}×</p>}
          {option.paperOptionId&&<button type="button" className="rounded border px-3 py-1" disabled={saving}
            onClick={()=>void save({strategy:option.label,optionId:option.paperOptionId!})}>Save Paper Ticket</button>}
          {paperStatus?.endpoint===endpoint&&paperStatus.optionId&&paperStatus.optionId===option.paperOptionId&&<p role="status">{paperStatus.message}</p>}
        </article>)}
        </>:<PracticeBoard key={`${selected}:${book}:${source}`} sport={selected} book={book} mode={mode} count={count} source={source}/>}
        {!sport && (
          <Link href={current.href} className="inline-block rounded bg-blue-700 px-4 py-2 text-white">Open {selected} Parlay Lab</Link>
        )}
      </section>
      {source==='propline'&&<MarketInventory key={endpoint+':markets'} sport={selected} book={book} count={count}
        quotes={feed?.offeredQuotes??[]} picks={feed?.sportsbookPicks??[]} missingMarkets={feed?.missingMarkets??[]}
        saving={saving} onSave={selection=>void save({selection})}/>}
      {source==='propline'&&book!=='fanduel'&&<ProjectionBoard key={endpoint} book={book} mode={mode} count={count}
        projections={feed?.projections??[]} coverage={feed?.coverage??'unverified'}
        missingMarkets={feed?.missingMarkets??[]} unsupportedMarkets={feed?.unsupportedMarkets??[]}
        saving={saving} onSave={selection=>void save({selection})}/>}
      {source==='propline'&&<SportsPaperHistory key={`${selected}:${book}`} sport={selected} book={book} version={paperVersion}/>}
    </main>
  );
}
