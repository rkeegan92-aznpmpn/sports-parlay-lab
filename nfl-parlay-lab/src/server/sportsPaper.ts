import {createHash} from 'node:crypto';
import type Database from 'better-sqlite3';
import {canAddProjection,canAddSportsbookPick,hasDifferentTeams,slateCacheKey,slateOptions,slatePicks,type Pick,type Book} from '../lib/sports/slate.ts';
import {PAPER_STRATEGIES,type PaperOutcome,type PaperStrategy} from '../lib/paper.ts';
import {DFS_PAYOUT_VERSION,dfsMultiplier,type EntryMode} from '../lib/sports/dfs.ts';
import {PaperError,recordPaperWager,paperStakeCents} from './paper.ts';
import {pendingSportsGrade,snapshotPaperSport,type PaperSport} from './sportsPaperGrades.ts';
import type {LegGrade} from './savedGrades.ts';
import {nbaProjectionResolver} from './nbaProjectionRosters.ts';
import {readSportsSlateSchedule,selectSportsSlate} from './sportsSlateSchedule.ts';
import {ALL_GAMES,type GameSelection,type NflWindow} from '../lib/sports/gameSelection.ts';

type Db = Database.Database;
const paperGameDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
type SnapshotOption = ReturnType<typeof slateOptions>[number];
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const sportsPaperOptionId = (sport: PaperSport, option: SnapshotOption,book:Book='fanduel',mode:EntryMode='standard') =>
  book==='fanduel'?digest([sport,option.label,option.legs.map(l=>[l.key,l.kickoff,'odds' in l ? l.odds : null]).sort()])
    :digest([sport,book,mode,option.label,option.baseMultiplier,option.legs.map(l=>[l.key,l.kickoff,l.team,l.playerId,l.baseDfs]).sort()]);

export function saveSportsWager(db: Db,sport: PaperSport,label: string,count: number,optionId: string,now=Date.now(),book:Book='fanduel',mode:EntryMode='standard',selection?:string[],window:NflWindow='week',games:GameSelection=ALL_GAMES) {
  const started=Date.now();
  return db.transaction(()=>{
    const strategy=selection?PAPER_STRATEGIES[0]:book==='fanduel'?PAPER_STRATEGIES.find(value=>value===label):PAPER_STRATEGIES.find((_,i)=>label===`Entry ${i+1}`);
    if(!strategy)throw new PaperError('Choose a current paper option.');
    const slateKey=`sports:${sport}:${selection?digest([book,mode,[...selection].sort()]):optionId}`;
    const existing=db.prepare('SELECT id FROM paper_wagers WHERE slate_key=? AND strategy=?').get(slateKey,strategy) as {id:number}|undefined;
    if(existing)return {id:existing.id,created:false};
    const select=db.prepare('SELECT value FROM cache WHERE key=?');
    const row=(select.get(slateCacheKey(sport,book))??select.get(slateCacheKey(sport,'fanduel'))) as {value:string}|undefined;
    const snapshot=row ? JSON.parse(row.value) as {data:unknown;fetchedAt:string} : null;
    if((book!=='fanduel'||selection)&&(!snapshot||!(now-Date.parse(snapshot.fetchedAt)>=0&&now-Date.parse(snapshot.fetchedAt)<1_800_000))) {
      throw new PaperError('The projection snapshot has expired.');
    }
    const resolvePlayer=sport==='NBA'&&book!=='fanduel'?nbaProjectionResolver(db,now):undefined;
    const board=slatePicks(snapshot?.data,sport,book,now,resolvePlayer);
    const slate=selectSportsSlate(board,sport,readSportsSlateSchedule(db,sport,now),now,window,games);
    if(slate.reason)throw new PaperError(slate.reason);
    const picks=slate.picks;
    let option:SnapshotOption|undefined;
    if(selection&&book==='fanduel'){
      const byKey=new Map(picks.map(p=>[p.key,p]));const legs:Pick[]=[];
      const singleGame=new Set(picks.map(p=>p.event)).size===1;
      for(const key of [...selection].sort()){
        const pick=byKey.get(key);
        if(!pick||!canAddSportsbookPick(legs,pick,sport,count,singleGame))throw new PaperError('Choose current eligible sportsbook selections with distinct players and permitted event limits.');
        legs.push(pick);
      }
      if(legs.length!==count)throw new PaperError('Choose the requested number of current picks.');
      option={label,legs,theoreticalDecimal:legs.reduce((v,p)=>v*p.decimal,1),baseMultiplier:null,missing:null};
    }else if(selection&&book!=='fanduel'){
      const byKey=new Map(picks.map(pick=>[pick.key,pick]));
      const legs:Pick[]=[];
      for(const key of [...selection].sort()){
        const pick=byKey.get(key);
        if(!pick||!canAddProjection(legs,pick))throw new PaperError('Choose current eligible projections from distinct players.');
        legs.push(pick);
      }
      if(legs.length!==count||!hasDifferentTeams(legs))throw new PaperError('Choose the required number of picks across at least two teams.');
      option={label,legs:legs.map(({odds,decimal,...pick})=>pick),theoreticalDecimal:null,baseMultiplier:dfsMultiplier(book,mode,count),missing:null};
    }else option=slateOptions(picks,sport,book,count,mode).find(o=>o.label===label);
    const payout=option?.theoreticalDecimal??option?.baseMultiplier;
    if(!option || !payout || (!selection&&sportsPaperOptionId(sport,option,book,mode)!==optionId)) {
      throw new PaperError('This option has changed or expired. Reload the PropLine snapshot before saving.');
    }
    const legs=option.legs as Pick[];
    const legIds=new Set(legs.map(l=>l.key));
    const storageSport=snapshotPaperSport(sport);
    const history=db.prepare("SELECT legs_json FROM paper_wagers WHERE sport=? AND COALESCE(json_extract(ticket_json,'$.book'),'fanduel')=? AND COALESCE(json_extract(ticket_json,'$.mode'),'standard')=?").all(storageSport,book,mode) as {legs_json:string}[];
    if(history.some(w=>{
      const saved=JSON.parse(w.legs_json) as Pick[];
      return saved.length===legs.length&&saved.every(leg=>legIds.has(leg.key));
    })) {
      throw new PaperError('This combination is already on a saved paper ticket for this sport.');
    }
    now+=Date.now()-started;
    if(legs.some(l=>Date.parse(l.kickoff)<=now || Date.parse(l.observedAt)<now-1_800_000))throw new PaperError('The quote expired before the ticket could be saved.');
    const kickoff=new Date(Math.min(...legs.map(l=>Date.parse(l.kickoff))));
    const nflWeek=sport==='NFL'?/^(\d{4}) Week (\d+)\b/.exec(slate.label??''):null;
    const date=games.date??paperGameDay.format(kickoff);
    const id=recordPaperWager(db,{key:slateKey,season:nflWeek?Number(nflWeek[1]):Number(date.slice(0,4)),week:nflWeek?Number(nflWeek[2]):0,date},
      strategy,storageSport,'manual',now,payout,legs,
      {sport,strategy,label,source:'propline',book,mode,...(book==='fanduel'?{decimal:payout}:{baseMultiplier:payout,payoutVersion:DFS_PAYOUT_VERSION,simulatedSameGame:new Set(legs.map(l=>l.event)).size<legs.length}),legs},legs.map(pendingSportsGrade));
    return {id,created:true};
  }).immediate();
}

export function sportsPaperHistory(db: Db,sport:PaperSport,before?:number,book?:Book){
  const rows=db.prepare(`SELECT w.id,w.strategy,w.created_at,w.stake_cents,w.theoretical_decimal,w.legs_json,w.ticket_json,
    s.status,s.return_cents,g.legs_json AS grades_json,g.finalized,g.checked_at
    FROM paper_wagers w JOIN paper_settlements s ON s.wager_id=w.id JOIN paper_ticket_grades g ON g.ticket_id=w.id
    WHERE w.sport=? AND (? IS NULL OR w.id<?)
      AND (? IS NULL OR COALESCE(json_extract(w.ticket_json,'$.book'),'fanduel')=?)
    ORDER BY w.id DESC LIMIT 51`).all(snapshotPaperSport(sport),before??null,before??null,book??null,book??null) as {
      id:number;strategy:PaperStrategy;created_at:number;stake_cents:number;theoretical_decimal:number;legs_json:string;ticket_json:string;
      status:PaperOutcome;return_cents:number;grades_json:string;finalized:number;checked_at:number;
    }[];
  const page=rows.slice(0,50);
  const {availableCents}=db.prepare('SELECT COALESCE(SUM(amount_cents),0) AS availableCents FROM paper_ledger').get() as {availableCents:number};
  return {availableCents,stakeCents:paperStakeCents(db),nextBefore:rows.length>50?page.at(-1)!.id:null,
    wagers:page.map(({legs_json,grades_json,finalized,ticket_json,...row})=>{
      const {book='fanduel',mode='standard',label=row.strategy}=JSON.parse(ticket_json) as {book?:Book;mode?:EntryMode;label?:string};
      return {...row,book,mode,label,legs:JSON.parse(legs_json) as Pick[],grades:JSON.parse(grades_json) as LegGrade[],finalized:!!finalized};
    })};
}
