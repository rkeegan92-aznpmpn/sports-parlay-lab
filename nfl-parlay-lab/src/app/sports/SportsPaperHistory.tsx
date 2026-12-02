'use client';

import {useEffect,useState} from 'react';
import {paperLabel} from '@/lib/paper';
import type {PaperSport} from '@/server/sportsPaperGrades';
import type {sportsPaperHistory} from '@/server/sportsPaper';

type History=ReturnType<typeof sportsPaperHistory>;
const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const bookNames={fanduel:'FanDuel',prizepicks:'PrizePicks',underdog:'Underdog'};

export function SportsPaperHistory({sport,version}:{sport:PaperSport;version:number}){
  const [history,setHistory]=useState<History|null>(null);
  const [status,setStatus]=useState('');
  const [busy,setBusy]=useState(false);
  const endpoint=`/api/sports/paper?sport=${sport}`;
  useEffect(()=>{
    const controller=new AbortController();
    void fetch(endpoint,{signal:controller.signal}).then(async response=>{
      if(!response.ok)throw new Error();
      setHistory(await response.json());
    }).catch(()=>{if(!controller.signal.aborted)setStatus('Paper history unavailable.');});
    return ()=>controller.abort();
  },[endpoint,version]);

  async function check(action:'grade'|'more'){
    setBusy(true);
    setStatus('');
    try{
      const response=action==='grade'
        ? await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,sport})})
        : await fetch(`${endpoint}&before=${history?.nextBefore}`);
      const result=await response.json() as History & {grading?:{providerErrors:string[]};error?:string};
      if(!response.ok)throw new Error(result.error);
      setHistory(previous=>action==='more'&&previous?{...result,wagers:[...previous.wagers,...result.wagers]}:result);
      if(action==='grade')setStatus(result.grading?.providerErrors.join(' ') || 'Paper result check complete.');
    }catch(e){setStatus(e instanceof Error&&e.message?e.message:'Paper history unavailable.');}
    finally{setBusy(false);}
  }

  return <section id="paper-ticket-history" aria-label={`${sport} paper history`} className="rounded-lg border p-5 space-y-3">
    <h2 className="text-xl font-semibold">{sport} paper tickets</h2>
    {history&&<p>Shared virtual funds available {money(history.availableCents)} · Stake per ticket {money(history.stakeCents)}</p>}
    <button type="button" className="rounded border px-3 py-1" disabled={busy} onClick={()=>void check('grade')}>Check paper results</button>
    {status&&<p role="status">{status}</p>}
    {history?.wagers.length===0&&<p>No saved {sport} paper tickets.</p>}
    {history?.wagers.map(wager=><article key={wager.id} className="rounded border p-3">
      <h3 className="font-semibold">{bookNames[wager.book]} · {wager.label} · {wager.book!=='fanduel'&&`${wager.mode==='flex'?'Flex':wager.book==='prizepicks'?'Power':'Standard'} · `}{wager.book!=='fanduel'&&wager.return_cents>0&&wager.return_cents<wager.stake_cents?'Partial payout':paperLabel(wager.status)}</h3>
      <p>{new Date(wager.created_at).toLocaleString()} · Stake {money(wager.stake_cents)}{wager.status!=='pending'&&` · Return ${money(wager.return_cents)}`}</p>
      <ul className="list-disc pl-5">{wager.legs.map((pick,i)=>{
        const grade=wager.grades[i];
        const outcome=grade?.status==='settled'?(grade.hit?'Win':'Loss'):paperLabel(grade?.status??'pending');
        return <li key={pick.key}>{pick.player||pick.matchup} · {pick.market.replaceAll('_',' ')} · {pick.side}{pick.line!==null&&` ${pick.line}`} · {outcome}</li>;
      })}</ul>
    </article>)}
    {history?.nextBefore&&<button type="button" className="rounded border px-3 py-1" disabled={busy} onClick={()=>void check('more')}>Show older paper tickets</button>}
  </section>;
}
