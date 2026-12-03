import {NextResponse} from 'next/server';
import {getDb} from '@/server/db.ts';
import {BOOKS,type Book} from '@/lib/sports/slate.ts';
import {ENTRY_MODES,acceptsEntryCount} from '@/lib/sports/dfs.ts';
import {isPaperSport} from '@/server/sportsPaperGrades.ts';
import {gradePracticeTicket,practiceHistory,savePracticeTicket} from '@/server/sportsPractice.ts';
import {PracticeInputError} from '@/lib/sports/practice.ts';
import {PaperError} from '@/server/paper.ts';

export const dynamic='force-dynamic';
const noStore={'Cache-Control':'no-store'};
const error=(message:string,status=400)=>NextResponse.json({error:message},{status,headers:noStore});

export function GET(request:Request){
  const {searchParams}=new URL(request.url);
  const sport=searchParams.get('sport'),book=searchParams.get('book') as Book;
  if(!isPaperSport(sport)||!BOOKS.includes(book))return error('Choose a supported sport and book.');
  try{return NextResponse.json(practiceHistory(getDb(),sport,book),{headers:noStore});}
  catch{return error('Practice history unavailable.',503);}
}

export async function POST(request:Request){
  let body;
  try{
    const text=await request.text();
    if(text.length>16000)return error('Practice request too large.',413);
    body=JSON.parse(text);
  }catch{return error('Invalid practice request.');}
  if(body?.action==='grade'){
    if(!isPaperSport(body.sport)||!BOOKS.includes(body.book)||!Number.isSafeInteger(body.id)||body.id<1)return error('Choose a valid practice ticket.');
    try{return NextResponse.json(gradePracticeTicket(getDb(),body.sport,body.book,body.id,body.actuals),{headers:noStore});}
    catch(e){return e instanceof PaperError?error(e.message,409):error('Practice results could not be saved.',503);}
  }
  if(!body||!isPaperSport(body.sport)||!BOOKS.includes(body.book)||!ENTRY_MODES.includes(body.mode)||
    !acceptsEntryCount(body.book,body.mode,body.count)||!['demo','manual'].includes(body.source)||
    typeof body.label!=='string'||!Array.isArray(body.lines))return error('Choose a valid practice ticket.');
  const {sport,book,mode,count,source,lines,label}=body;
  try{return NextResponse.json(savePracticeTicket(getDb(),sport,book,mode,count,source,lines,label),{headers:noStore});}
  catch(e){
    if(e instanceof PracticeInputError)return error(e.message);
    if(e instanceof PaperError)return error(e.message,409);
    return error('Practice ticket could not be saved.',503);
  }
}
