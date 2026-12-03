import {createHash} from 'node:crypto';
import type Database from 'better-sqlite3';
import {practiceOptions,type PracticeSource} from '../lib/sports/practice.ts';
import {PAPER_START_CENTS,PAPER_STAKE_CENTS} from '../lib/paper.ts';
import type {Book,FeedSport,Pick} from '../lib/sports/slate.ts';
import {DFS_PAYOUT_VERSION,type EntryMode} from '../lib/sports/dfs.ts';
import {PaperError} from './paper.ts';
import {contractHit,contractPush} from '../lib/propMarkets.ts';
import {settledSportsPayout} from './sportsPaperGrades.ts';

function practiceBalance(db:Database.Database){
  const {used}=db.prepare(`SELECT COALESCE(SUM(t.stake_cents-COALESCE(g.return_cents,0)),0) AS used
    FROM sports_practice_tickets t LEFT JOIN sports_practice_grades g ON g.ticket_id=t.id`).get() as {used:number};
  return PAPER_START_CENTS-used;
}

export function practiceHistory(db:Database.Database,sport:FeedSport,book:Book){
  const rows=db.prepare(`SELECT t.*,g.status,g.return_cents,g.actuals_json FROM sports_practice_tickets t
    LEFT JOIN sports_practice_grades g ON g.ticket_id=t.id WHERE t.sport=? AND t.book=? ORDER BY t.id DESC LIMIT 50`).all(sport,book) as {
    id:number;source:PracticeSource;mode:EntryMode;label:string;created_at:number;stake_cents:number;multiplier:number;legs_json:string;
    status:string|null;return_cents:number|null;actuals_json:string|null;signature:string;
  }[];
  return {availableCents:practiceBalance(db),stakeCents:PAPER_STAKE_CENTS,
    tickets:rows.map(({legs_json,actuals_json,signature:_,...row})=>({...row,legs:JSON.parse(legs_json) as Pick[],
      actuals:actuals_json?JSON.parse(actuals_json) as (number|null)[]:null}))};
}

export function gradePracticeTicket(db:Database.Database,sport:FeedSport,book:Book,id:number,actuals:unknown){
  return db.transaction(()=>{
    const row=db.prepare('SELECT mode,stake_cents,legs_json FROM sports_practice_tickets WHERE id=? AND sport=? AND book=?')
      .get(id,sport,book) as {mode:EntryMode;stake_cents:number;legs_json:string}|undefined;
    if(!row)throw new PaperError('Practice ticket not found.');
    if(db.prepare('SELECT 1 FROM sports_practice_grades WHERE ticket_id=?').get(id))throw new PaperError('This practice ticket is already graded.');
    const legs=JSON.parse(row.legs_json) as Pick[];
    if(!Array.isArray(actuals)||actuals.length!==legs.length||
      actuals.some(value=>value!==null&&(typeof value!=='number'||!Number.isFinite(value)||Math.abs(value)>10000))){
      throw new PaperError('Enter one valid simulated or recorded result per pick.');
    }
    const grades=legs.map((leg,i)=>{
      const actual=actuals[i] as number|null;
      if(actual===null)return {status:'void',hit:null};
      if(contractPush(actual,leg.side,leg.line))return {status:'push',hit:null};
      return {status:'settled',hit:contractHit(actual,leg.side,leg.line)?1 as const:0 as const};
    });
    const outcome=settledSportsPayout(legs,grades,row.stake_cents,{book,mode:row.mode,payoutVersion:DFS_PAYOUT_VERSION});
    if(!outcome.finalized)throw new PaperError('The published practice schedule does not price these results.');
    db.prepare('INSERT INTO sports_practice_grades VALUES (?,?,?,?,?)').run(id,Date.now(),outcome.status,outcome.returnCents,JSON.stringify(actuals));
    return {history:practiceHistory(db,sport,book)};
  }).immediate();
}

export function savePracticeTicket(db:Database.Database,sport:FeedSport,book:Book,mode:EntryMode,count:number,
  source:PracticeSource,input:unknown,label:string){
  const option=practiceOptions(sport,book,mode,count,source,input).find(value=>value.label===label);
  const multiplier=option?.theoreticalDecimal??option?.baseMultiplier;
  if(!option||!multiplier||option.legs.length!==count)throw new PaperError('Generate an eligible practice ticket first.');
  const legs=option.legs;
  const signature=createHash('sha256').update(JSON.stringify([sport,book,mode,source,
    legs.map(pick=>[pick.key,'odds' in pick?pick.odds:null,pick.team]).sort()])).digest('hex');
  return db.transaction(()=>{
    const existing=db.prepare('SELECT id FROM sports_practice_tickets WHERE signature=?').get(signature) as {id:number}|undefined;
    if(existing)return {id:existing.id,created:false,history:practiceHistory(db,sport,book)};
    const stake=PAPER_STAKE_CENTS;
    if(practiceBalance(db)<stake)throw new PaperError('Insufficient practice funds.');
    const result=db.prepare(`INSERT INTO sports_practice_tickets
      (signature,sport,book,source,mode,label,created_at,stake_cents,multiplier,legs_json) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(signature,sport,book,source,mode,label,Date.now(),stake,multiplier,JSON.stringify(legs));
    return {id:Number(result.lastInsertRowid),created:true,history:practiceHistory(db,sport,book)};
  }).immediate();
}
