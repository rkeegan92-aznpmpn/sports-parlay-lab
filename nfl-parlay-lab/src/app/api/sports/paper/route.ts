import { NextResponse } from 'next/server';
import { getDb } from '@/server/db.ts';
import { PAPER_STRATEGIES, type PaperStrategy } from '@/lib/paper.ts';
import { PaperError,reconcilePaperLedger } from '@/server/paper.ts';
import { gradeSportsWagers,isPaperSport } from '@/server/sportsPaperGrades.ts';
import {saveSportsWager,sportsPaperHistory} from '@/server/sportsPaper.ts';

export const dynamic='force-dynamic';
const error=(message:string,status=400)=>NextResponse.json({error:message},{status});

export async function GET(request:Request) {
  const params=new URL(request.url).searchParams;
  const sport=params.get('sport'),rawBefore=params.get('before');
  const before=rawBefore===null?undefined:Number(rawBefore);
  if(!isPaperSport(sport) || before!==undefined&&(!Number.isSafeInteger(before)||before<=0))return error('Invalid sport or history cursor.');
  try{return NextResponse.json(sportsPaperHistory(getDb(),sport,before));}
  catch{return error('Sports paper history unavailable.',503);}
}

export async function POST(request:Request) {
  try {
    const text=await request.text();
    if(text.length>1024)return error('Request too large.',413);
    const body=JSON.parse(text);
    if(!body || !isPaperSport(body.sport))return error('Choose NBA, MLB or MMA.');
    const {sport,action,strategy,count,optionId}=body;
    const db=getDb();
    if(action==='grade'){
      if(Object.keys(body).some(k=>!['sport','action'].includes(k)))return error('Invalid grading request.');
      const now=Date.now(),grading=await gradeSportsWagers(db,fetch,now,undefined,sport);
      reconcilePaperLedger(db,now);
      return NextResponse.json({...sportsPaperHistory(db,sport),grading});
    }
    if(action!=='save' || Object.keys(body).some(k=>!['sport','action','strategy','count','optionId'].includes(k)) ||
        !PAPER_STRATEGIES.includes(strategy as PaperStrategy) || !Number.isInteger(count) || count<4 || count>8 ||
        typeof optionId!=='string' || !/^[a-f0-9]{64}$/.test(optionId))return error('Choose a current sportsbook paper option.');
    return NextResponse.json(saveSportsWager(db,sport,strategy,count,optionId));
  } catch(e) {
    if(e instanceof SyntaxError)return error('Invalid paper request.');
    if(e instanceof PaperError)return error(e.message,409);
    return error('Sports paper action unavailable.',503);
  }
}
