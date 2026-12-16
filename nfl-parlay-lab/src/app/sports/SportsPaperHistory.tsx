'use client';

import {useEffect,useState} from 'react';
import {paperLabel} from '@/lib/paper';
import type {PaperSport} from '@/server/sportsPaperGrades';
import type {sportsPaperHistory} from '@/server/sportsPaper';
import type {Book} from '@/lib/sports/slate';

type History=ReturnType<typeof sportsPaperHistory>;
const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const bookNames={fanduel:'FanDuel',prizepicks:'PrizePicks',underdog:'Underdog'};

const pendingReasons:Record<string,string>={
  'awaiting-final-result':'Waiting for a verified final result.',
  'awaiting-kickoff':'Game has not started.',
  'event-not-final':'Game is not final yet.',
  'public-result-fetch-failed':'Could not retrieve the public result. Check again to retry.',
  'final-result-unavailable':'No verified final result is available.',
  'result-event-identity-mismatch':'Result did not match the saved game.',
  'result-event-id-mismatch':'PropLine event ID differs from the saved event.',
  'result-sport-mismatch':'PropLine sport differs from the saved sport.',
  'result-participants-mismatch':'PropLine teams or fighters differ from the saved matchup.',
  'result-start-time-mismatch':'PropLine start time differs from the saved start time.',
  'propline-results-deferred':'PropLine check deferred by the shared request limit or provider pause.',
  'propline-recent-start':'Waiting until the event has had time to finish.',
  'propline-results-unavailable':'PropLine result request failed; will retry when available.',
  'propline-no-final-returned':'PropLine returned no result for this saved event.',
  'final-stat-unavailable-or-unverified':'Final player statistic is missing or unverified.',
  'free-result-event-unverified':'Public result could not be matched to the saved game.',
  'free-player-stat-unverified':'Public player statistic could not be verified.',
  'starting-lineup-unverified':'Starting lineup could not be verified.',
  'unsupported-or-invalid-event-id':'Saved event identifier is unsupported or invalid.',
};
const resultSources:Record<string,string>={propline:'PropLine',nflverse:'nflverse',espn:'ESPN'};

export function SportsPaperHistory({sport,book,version}:{sport:PaperSport;book:Book;version:number}){
  const [history,setHistory]=useState<History|null>(null);
  const [status,setStatus]=useState('');
  const [busy,setBusy]=useState(false);
  const endpoint=`/api/sports/paper?sport=${sport}&book=${book}`;
  useEffect(()=>{
    const controller=new AbortController();
    const load=()=>void fetch(endpoint,{signal:controller.signal,cache:'no-store'}).then(async response=>{
      if(!response.ok)throw new Error();
      const result=await response.json() as History;
      if(controller.signal.aborted)return;
      setHistory(result);
    }).catch(()=>{if(!controller.signal.aborted)setStatus('Paper history unavailable.');});
    load();
    return ()=>controller.abort();
  },[endpoint,version]);
  useEffect(()=>{
    if(busy||!history?.wagers.some(wager=>!wager.finalized))return;
    const controller=new AbortController();
    const timer=setInterval(()=>void fetch(endpoint,{signal:controller.signal}).then(async response=>{
      if(!response.ok)return;
      const result=await response.json() as History;
      if(controller.signal.aborted)return;
      const byId=new Map(result.wagers.map(wager=>[wager.id,wager]));
      setHistory(previous=>previous&&{...previous,availableCents:result.availableCents,
        wagers:previous.wagers.map(wager=>byId.get(wager.id)??wager)});
    }).catch(()=>{}),30_000);
    return ()=>{clearInterval(timer);controller.abort();};
  },[endpoint,book,history,busy]);

  async function check(action:'grade'|'more'){
    setBusy(true);
    setStatus('');
    try{
      const response=action==='grade'
        ? await fetch(endpoint,{method:'POST',credentials:'same-origin',redirect:'error',headers:{'Content-Type':'application/json','X-Parlay-Action':'1'},body:JSON.stringify({action,sport,book})})
        : await fetch(`${endpoint}&before=${history?.nextBefore}`);
      const result=await response.json() as History & {grading?:{providerErrors:string[]};error?:string};
      if(!response.ok)throw new Error(result.error);
      setHistory(previous=>action==='more'&&previous?{...result,wagers:[...previous.wagers,...result.wagers]}:result);
      if(action==='grade')setStatus(result.grading?.providerErrors.join(' ') || 'Paper result check complete.');
    }catch(e){setStatus(e instanceof Error&&e.message?e.message:'Paper history unavailable.');}
    finally{setBusy(false);}
  }

  return <section id="paper-ticket-history" aria-label={`${sport} paper history`} className="rounded-lg border p-5 space-y-3">
    <h2 className="text-xl font-semibold">{book==='fanduel'?sport:`${sport} ${bookNames[book]}`} paper tickets</h2>
    {history&&<p>Shared virtual funds available {money(history.availableCents)} · Stake per ticket {money(history.stakeCents)}</p>}
    <button type="button" className="rounded border px-3 py-1" disabled={busy} onClick={()=>void check('grade')}>{busy?'Checking…':'Check paper results'}</button>
    {(sport==='NBA'||sport==='MMA')&&<p className="text-sm text-slate-400">Final-stat checks use the approved PropLine allowance (up to 100 results requests per day shared across NBA and MMA). No odds refresh.</p>}
    {status&&<p role="status">{status}</p>}
    {history?.wagers.length===0&&<p>No saved {sport} paper tickets.</p>}
    {history?.wagers.map(wager=><article key={wager.id} className="rounded border p-3">
      <h3 className="font-semibold">{bookNames[wager.book]} · {wager.label} · {wager.book!=='fanduel'&&`${wager.mode==='flex'?'Flex':wager.book==='prizepicks'?'Power':'Standard'} · `}{wager.book!=='fanduel'&&wager.return_cents>0&&wager.return_cents<wager.stake_cents?'Partial payout':paperLabel(wager.status)}</h3>
      <p>{new Date(wager.created_at).toLocaleString()} · Stake {money(wager.stake_cents)}{wager.status!=='pending'&&` · Return ${money(wager.return_cents)}`}</p>
      <ul className="list-disc pl-5">{wager.legs.map((pick,i)=>{
        const grade=wager.grades[i];
        const outcome=grade?.status==='settled'?(grade.hit?'Win':'Loss'):paperLabel(grade?.status??'pending');
        return <li key={pick.key}>
          {pick.player||pick.matchup} · {pick.market.replaceAll('_',' ')} · {pick.side}{pick.line!==null&&` ${pick.line}`} · {outcome}
          <div className="text-sm text-slate-400">
            {pick.matchup} · <time dateTime={pick.kickoff}>{new Date(pick.kickoff).toLocaleString()}</time>
            {(!grade||grade.status==='pending')&&<div>{pendingReasons[grade?.reason??'']??'Waiting for verified result evidence.'}</div>}
            {grade&&grade.status!=='pending'&&<div>
              {grade.actual!=null&&pick.market!=='h2h'&&`Actual: ${grade.actual} · `}
              {grade.status==='void'?'Voided': 'Verified result'}
              {grade.resultSource&&` · ${resultSources[grade.resultSource]??grade.resultSource}`}
              {grade.resolvedKickoff&&<div>Verified revised start: {new Date(grade.resolvedKickoff).toLocaleString()}</div>}
            </div>}
          </div>
        </li>;
      })}</ul>
    </article>)}
    {history?.nextBefore&&<button type="button" className="rounded border px-3 py-1" disabled={busy} onClick={()=>void check('more')}>Show older paper tickets</button>}
  </section>;
}
