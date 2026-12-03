'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {practiceLine,practiceOptions,type PracticeLine,type PracticeSource} from '@/lib/sports/practice';
import {projectionStats} from '@/lib/sports/projectionMarkets';
import type {Book,FeedSport} from '@/lib/sports/slate';
import type {EntryMode} from '@/lib/sports/dfs';
import type {practiceHistory} from '@/server/sportsPractice';

const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const pickText=(pick:{player:string;side:string;market:string;line:number|null})=>
  `${pick.player} · ${pick.market.replaceAll('_',' ')} · ${pick.side==='Over'?'Higher':'Lower'} ${pick.line}`;
const field='w-full rounded border border-line bg-transparent px-2 py-2';
type History=ReturnType<typeof practiceHistory>;
type Feedback={text:string;signIn?:boolean};
type SaveStatus={label:string;pending?:boolean;success?:boolean;feedback:Feedback};

function practiceFailure(response:Response,body:string,fallback:string):Feedback{
  if(response.status===401)return {text:'Sign in as administrator, then try again.',signIn:true};
  if(response.type==='opaqueredirect'||(response.status>=300&&response.status<400)||body.startsWith('<')){
    return {text:'The private preview returned a sign-in page. Reopen the HTTPS preview, sign in if prompted, then try again.',signIn:true};
  }
  if(response.status===403)return {text:'The request was blocked. Open Sports Parlay Lab directly at its trusted HTTPS preview and try again.'};
  if(response.status===429)return {text:'Too many requests. Wait a moment, then try again.'};
  try{
    const result=JSON.parse(body);
    if(typeof result?.error==='string'&&result.error)return {text:result.error};
  }catch{}
  return {text:fallback};
}

function SignInLink(){
  return <a href="/api/admin?next=sports" target="_blank" rel="noopener noreferrer" className="underline">Administrator sign-in</a>;
}

export function PracticeBoard({sport,book,mode,count,source}:{
  sport:FeedSport;book:Book;mode:EntryMode;count:number;source:PracticeSource;
}){
  const [lines,setLines]=useState<PracticeLine[]>([]);
  const [options,setOptions]=useState<ReturnType<typeof practiceOptions>>([]);
  const [history,setHistory]=useState<History|null>(null);
  const [historyError,setHistoryError]=useState<Feedback|null>(null);
  const [message,setMessage]=useState('');
  const [saveStatus,setSaveStatus]=useState<SaveStatus|null>(null);
  const historyRequest=useRef<AbortController|null>(null);
  const saving=!!saveStatus?.pending;
  const historyUrl=`/api/sports/practice?sport=${sport}&book=${book}`;
  const formatKey=`${book}:${mode}:${count}`;
  const [generatedFor,setGeneratedFor]=useState('');
  function loadHistory(){
    historyRequest.current?.abort();
    const controller=new AbortController();
    historyRequest.current=controller;
    void fetch(historyUrl,{cache:'no-store',credentials:'same-origin',redirect:'manual',signal:controller.signal}).then(async response=>{
      const body=(await response.text()).trim();
      if(controller.signal.aborted)return;
      if(!response.ok||body.startsWith('<')){setHistoryError(practiceFailure(response,body,'Could not load practice history.'));return;}
      setHistory(JSON.parse(body) as History);
      setHistoryError(null);
    }).catch(()=>{if(!controller.signal.aborted)setHistoryError({text:'Could not load practice history.'});});
  }
  useEffect(()=>{
    loadHistory();
    return ()=>historyRequest.current?.abort();
  },[historyUrl]);

  function add(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=event.currentTarget;
    const data=new FormData(form);
    const numeric=(name:string)=>String(data.get(name)??'').trim()?Number(data.get(name)):NaN;
    try{
      const line=practiceLine({...Object.fromEntries(data),line:numeric('line'),odds:numeric('odds')},sport,book);
      setLines(values=>[...values,line]);
      setOptions([]);
      setSaveStatus(null);
      setMessage('');
      form.reset();
    }catch(e){setMessage((e as Error).message);}
  }
  function generate(){
    setSaveStatus(null);
    try{
      const next=practiceOptions(sport,book,mode,count,source,lines);
      setOptions(next);
      setGeneratedFor(formatKey);
      setMessage(next.some(option=>option.legs.length)?'Practice ticket generated.':
        `Add ${count} eligible picks. Pick’em entries require distinct players and events across at least two teams.`);
    }catch(e){setOptions([]);setMessage((e as Error).message);}
  }
  async function save(label:string){
    historyRequest.current?.abort();
    setSaveStatus({label,pending:true,feedback:{text:'Saving practice ticket…'}});
    const controller=new AbortController();
    const timeout=window.setTimeout(()=>controller.abort(),15000);
    try{
      const response=await fetch('/api/sports/practice',{method:'POST',credentials:'same-origin',redirect:'manual',
        signal:controller.signal,headers:{'Content-Type':'application/json','X-Parlay-Action':'1'},
        body:JSON.stringify({sport,book,mode,count,source,lines,label})});
      const body=(await response.text()).trim();
      if(!response.ok||body.startsWith('<')){
        setSaveStatus({label,feedback:practiceFailure(response,body,'Could not save the practice ticket.')});
        return;
      }
      const result=JSON.parse(body) as {id:number;created:boolean;history:History};
      if(!Array.isArray(result.history?.tickets)||(result.created&&!result.history.tickets.some(ticket=>ticket.id===result.id)))throw new Error();
      setHistory(result.history);
      setHistoryError(null);
      setSaveStatus({label,success:true,feedback:{text:result.created?'Practice ticket saved.':'This practice ticket is already saved. Your balance is unchanged.'}});
    }catch{
      setSaveStatus({label,feedback:{text:controller.signal.aborted
        ?'Saving timed out. Try again to confirm the ticket. A retry cannot debit it twice.'
        :'Could not confirm the practice save. Check your connection and try again.'}});
    }finally{window.clearTimeout(timeout);}
  }
  return <section aria-label="Practice tickets" className="space-y-4 border-t border-line pt-4">
    <h3 className="font-semibold">{source==='demo'?'Demo mode · simulated projections':'Manual projections · unverified input'}</h3>
    <p className="text-sm">Practice tickets use a separate virtual balance. {source==='demo'?'All demo players, events and lines are fictional.':'Enter your own lines. Pick’em payouts use the unmodified practice schedule.'}</p>
    {source==='manual'&&<>
      <form onSubmit={add} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label>Player<input required maxLength={80} name="player" className={field}/></label>
        <label>Event or matchup<input required maxLength={80} name="event" className={field}/></label>
        <label>Team or fighter<input required maxLength={80} name="team" className={field}/></label>
        <label>Statistic<select name="market" className={field}>
          {Object.keys(projectionStats[sport]).map(market=><option key={market} value={market}>{market.replaceAll('_',' ')}</option>)}
        </select></label>
        <label>Direction<select name="side" className={field}><option value="Over">Higher</option><option value="Under">Lower</option></select></label>
        <label>Projection<input required type="number" step="any" inputMode="decimal" name="line" className={field}/></label>
        {book==='fanduel'&&<label>American odds<input required type="number" step="1" inputMode="text" name="odds" placeholder="-110" className={field}/></label>}
        <button type="submit" disabled={saving||lines.length>=32} className="rounded border px-3 py-2 disabled:opacity-50">Add projection</button>
      </form>
      <p>{lines.length} projections entered</p>
      <ul className="space-y-1">{lines.map((line,i)=><li key={i} className="flex flex-wrap items-center justify-between gap-2">
        <span>{pickText(line)} · {line.event}</span>
        <button type="button" aria-label={`Remove projection ${i+1}`} className="rounded border px-2 py-2" disabled={saving}
          onClick={()=>{setLines(values=>values.filter((_,index)=>index!==i));setOptions([]);setSaveStatus(null);setMessage('');}}>Remove</button>
      </li>)}</ul>
    </>}
    <button type="button" disabled={saving} className="rounded bg-blue-700 px-4 py-2 text-white" onClick={generate}>Generate practice ticket</button>
    {message&&<p role="status">{message}</p>}
    {generatedFor===formatKey&&options.filter(option=>option.legs.length).map(option=><article key={option.label} className="space-y-2 rounded border p-3">
      <h4 className="font-semibold">{option.label}</h4>
      <ul className="list-disc pl-5">{option.legs.map(pick=><li key={pick.key}>{pickText(pick)}</li>)}</ul>
      <p>Practice return if all picks hit {(option.theoreticalDecimal??option.baseMultiplier)?.toFixed(2)}×</p>
      <button type="button" disabled={saving} className="rounded border px-3 py-2" onClick={()=>void save(option.label)}>Save practice ticket</button>
      {saveStatus?.label===option.label&&<div role={saveStatus.pending||saveStatus.success?'status':'alert'} className="space-y-1">
        <p>{saveStatus.feedback.text}</p>
        {saveStatus.feedback.signIn&&<SignInLink/>}
      </div>}
    </article>)}
    <h4 className="font-semibold">Practice paper history</h4>
    {historyError&&<div className="space-y-1">
      <p>{historyError.text}</p>
      <div className="flex flex-wrap gap-3">{historyError.signIn&&<SignInLink/>}
        <button type="button" disabled={saving} onClick={loadHistory} className="underline">Reload practice history</button>
      </div>
    </div>}
    {history&&<p>Practice balance {money(history.availableCents)} · Stake {money(history.stakeCents)}</p>}
    {history?.tickets.length===0&&<p>No practice tickets saved for this sport and book.</p>}
    {history?.tickets.map(ticket=><details key={ticket.id} className="rounded border p-3">
      <summary>{ticket.source==='demo'?'Demo':'Manual'} · {ticket.label} · {money(ticket.stake_cents)}</summary>
      <ul className="list-disc pl-5 pt-2">{ticket.legs.map(pick=><li key={pick.key}>{pickText(pick)}</li>)}</ul>
    </details>)}
  </section>;
}
