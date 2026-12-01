export const PAPER_START_CENTS=100000,PAPER_STAKE_CENTS=1000;
export const PAPER_STRATEGIES=['Safer','Balanced','Aggressive','Long Shot'] as const;
export type PaperStrategy=typeof PAPER_STRATEGIES[number];
export type PaperOutcome='pending'|'win'|'loss'|'push'|'void'|'push-adjusted-win';
export const paperColor=(status:string)=>status==='win'||status==='push-adjusted-win'?'green':status==='loss'?'red':status==='push'||status==='void'?'gray':'yellow';
export const paperLabel=(status:string)=>status==='push-adjusted-win'?'Win (push/void adjusted)':status==='win'?'Win':status==='loss'?'Loss':status==='push'?'Push':status==='void'?'Void':'Pending';
import {americanToDecimal} from './odds.ts';


/** Apply simulated product pricing to grades already verified against their saved contracts. */
export function paperPayout(legs:{odds:number}[],grades:{status:string;hit:0|1|null}[],stakeCents:number):{status:PaperOutcome;returnCents:number;finalized:boolean}{
 const done=grades.every(g=>g.status!=='pending');
 if(grades.some(g=>g.status==='settled'&&g.hit===0))return {status:'loss',returnCents:0,finalized:done};
 if(!done)return {status:'pending',returnCents:0,finalized:false};
 const active=legs.filter((_,i)=>grades[i].status==='settled');
 if(!active.length)return {status:grades.every(g=>g.status==='push')?'push':'void',returnCents:stakeCents,finalized:true};
 const amount=Math.round(stakeCents*active.reduce((v,l)=>v*americanToDecimal(l.odds),1));
 if(!Number.isSafeInteger(amount))return {status:'pending',returnCents:0,finalized:false};
 return {status:active.length<legs.length?'push-adjusted-win':'win',returnCents:amount,finalized:true};
}
