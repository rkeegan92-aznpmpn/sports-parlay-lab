import { NextResponse } from 'next/server';
import { getDb } from '@/server/db.ts';
import { PAPER_STRATEGIES, type PaperStrategy } from '@/lib/paper.ts';
import { PaperError,reconcilePaperLedger } from '@/server/paper.ts';
import { gradeSportsWagers,isPaperSport } from '@/server/sportsPaperGrades.ts';
import {saveSportsWager,sportsPaperHistory} from '@/server/sportsPaper.ts';
import {BOOKS,type Book} from '@/lib/sports/slate.ts';
import {ENTRY_MODES,acceptsEntryCount} from '@/lib/sports/dfs.ts';
import {NFL_WINDOWS,parseGameSelection,selectionRequirement} from '@/lib/sports/gameSelection.ts';

export const dynamic='force-dynamic';
const error=(message:string,status=400)=>NextResponse.json({error:message},{status});

export async function GET(request:Request) {
  const params=new URL(request.url).searchParams;
  const sport=params.get('sport'),rawBefore=params.get('before');
  const book=params.get('book') as Book|null;
  const before=rawBefore===null?undefined:Number(rawBefore);
  if(!isPaperSport(sport) || book!==null&&!BOOKS.includes(book) || before!==undefined&&(!Number.isSafeInteger(before)||before<=0))return error('Invalid sport, book or history cursor.');
  try{return NextResponse.json(sportsPaperHistory(getDb(),sport,before,book??undefined));}
  catch{return error('Sports paper history unavailable.',503);}
}

export async function POST(request:Request) {
  try {
    const text=await request.text();
    if(text.length>8192)return error('Request too large.',413);
    const body=JSON.parse(text);
    if(!body || !isPaperSport(body.sport))return error('Choose NFL, NBA, MLB or MMA.');
    const {sport,action,strategy,count,optionId,selection,book='fanduel',mode='standard',window='week'}=body;
    const db=getDb();
    if(action==='grade'){
      if(Object.keys(body).some(k=>!['sport','action','book'].includes(k))||!BOOKS.includes(book))return error('Invalid grading request.');
      const useStatsQuota=sport==='NBA'||sport==='MMA';
      const now=Date.now(),grading=await gradeSportsWagers(db,fetch,now,useStatsQuota?process.env.PROPLINE_API_KEY?.trim()??'':'',sport,body.book,useStatsQuota);
      reconcilePaperLedger(db,now);
      return NextResponse.json({...sportsPaperHistory(db,sport,undefined,body.book),grading});
    }
    const games=parseGameSelection(body.gameMode??'all',body.gameIds??[],body.date);
    if(action!=='save' || Object.keys(body).some(k=>!['sport','action','strategy','count','optionId','book','mode','selection','window','gameMode','gameIds','date'].includes(k)) ||
        !games||selectionRequirement(games)||sport==='NFL'&&games.date||
        !(window==='week'||sport==='NFL'&&NFL_WINDOWS.includes(window)) ||
        !BOOKS.includes(book)||!ENTRY_MODES.includes(mode)||!acceptsEntryCount(book,mode,count))return error('Choose a current paper option for this book and format.');
    if(selection!==undefined){
      if(strategy!==undefined||optionId!==undefined||!Array.isArray(selection)||selection.length!==count||
        !selection.every(key=>typeof key==='string'&&key.length>0&&key.length<=768)||new Set(selection).size!==count)return error('Invalid paper selection.');
      return NextResponse.json(saveSportsWager(db,sport,'Custom entry',count,'',Date.now(),book,mode,selection,window,games));
    }
    if(
        (book==='fanduel'?!PAPER_STRATEGIES.includes(strategy as PaperStrategy):typeof strategy!=='string'||!/^Entry [1-4]$/.test(strategy)) ||
        typeof optionId!=='string' || !/^[a-f0-9]{64}$/.test(optionId))return error('Choose a current paper option for this book and format.');
    return NextResponse.json(saveSportsWager(db,sport,strategy,count,optionId,Date.now(),book,mode,undefined,window,games));
  } catch(e) {
    if(e instanceof SyntaxError)return error('Invalid paper request.');
    if(e instanceof PaperError)return error(e.message,409);
    return error('Sports paper action unavailable.',503);
  }
}
