import {createHash} from 'node:crypto';
import type Database from 'better-sqlite3';
import {practiceOptions,type PracticeSource} from '../lib/sports/practice.ts';
import {PAPER_START_CENTS,PAPER_STAKE_CENTS} from '../lib/paper.ts';
import type {Book,FeedSport,Pick} from '../lib/sports/slate.ts';
import type {EntryMode} from '../lib/sports/dfs.ts';
import {PaperError} from './paper.ts';

function practiceBalance(db:Database.Database){
  const {used}=db.prepare('SELECT COALESCE(SUM(stake_cents),0) AS used FROM sports_practice_tickets').get() as {used:number};
  return PAPER_START_CENTS-used;
}

export function practiceHistory(db:Database.Database,sport:FeedSport,book:Book){
  const rows=db.prepare(`SELECT id,source,mode,label,created_at,stake_cents,multiplier,legs_json FROM sports_practice_tickets
    WHERE sport=? AND book=? ORDER BY id DESC LIMIT 50`).all(sport,book) as {
    id:number;source:PracticeSource;mode:EntryMode;label:string;created_at:number;stake_cents:number;multiplier:number;legs_json:string;
  }[];
  return {availableCents:practiceBalance(db),stakeCents:PAPER_STAKE_CENTS,
    tickets:rows.map(({legs_json,...row})=>({...row,legs:JSON.parse(legs_json) as Pick[]}))};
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
