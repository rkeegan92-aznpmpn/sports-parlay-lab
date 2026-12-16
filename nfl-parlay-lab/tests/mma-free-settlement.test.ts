import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {SPORT_FEEDS,type Pick} from '../src/lib/sports/slate.ts';
import {mmaScoreboardDates,verifiedEspnMmaEvent,verifiedEspnMmaResult} from '../src/lib/providers/espnMma.ts';
import {gradeSportsWagers,pendingSportsGrade} from '../src/server/sportsPaperGrades.ts';
import {recordPaperWager,reconcilePaperLedger} from '../src/server/paper.ts';
import {sportsPaperHistory} from '../src/server/sportsPaper.ts';
import {SCHEMA} from '../src/server/db.ts';

const cardDate='2026-12-12T22:00:00Z',kickoff='2026-12-13T02:30:00Z',boutDate='2026-12-13T02:00:00Z',start=Date.parse(kickoff);
const fighter=(i:number,displayName:string,winner:boolean,significant:number,takedowns:number)=>({id:String(i),athlete:{id:String(i),displayName},winner,
  stats:[{name:'sigStrikes',value:significant,displayValue:significant+'/'+(significant+4)},
    {name:'takedowns',value:takedowns,displayValue:takedowns+'/'+(takedowns+1)}]});
const status={type:{completed:true,state:'post',name:'STATUS_FINAL'},period:2,clock:150,displayClock:'2:30',result:{name:'kotko'}};
const fights=Array.from({length:4},(_,i)=>({id:String(401+i),date:boutDate,status:structuredClone(status),format:{regulation:{periods:3}},
  competitors:[fighter(101+i*2,'Fixture Alpha '+i,true,27+i,3),fighter(102+i*2,'Fixture Beta '+i,false,15,0)]}));
const scoreboard={events:[{id:'600',date:cardDate,competitions:fights}]};
const summary={event:{id:'600',date:cardDate},cards:{main:{competitions:fights.map(f=>({...structuredClone(f),status:{...f.status,clock:'150.0'}}))}}};
const picks:Pick[]=fights.map((f,i)=>({key:'fixture-'+i,event:String(500+i),sportKey:i===0?'mma_ufc':SPORT_FEEDS.MMA.key,
  matchup:f.competitors[0].athlete.displayName+' vs '+f.competitors[1].athlete.displayName,
  player:f.competitors[0].athlete.displayName,team:f.competitors[0].athlete.displayName,home:f.competitors[0].athlete.displayName,
  away:f.competitors[1].athlete.displayName,playerId:'espn:'+f.competitors[0].id,
  market:i%2===0?'player_significant_strikes':'player_takedowns',side:'Over',line:i%2===0?20.5:1.5,decimal:2,odds:100,kickoff,
  observedAt:new Date(start-60000).toISOString(),baseDfs:true}));

test('MMA verifies a unique pair and exact card calendar date, regardless of fighter order or estimated segment time',()=>{
  assert.equal(mmaScoreboardDates(kickoff),'20261211-20261212');
  const event=verifiedEspnMmaEvent(scoreboard,picks[0]);
  assert.ok(event);
  assert.equal(event.boutId,'401');
  const flipped={...picks[0],home:picks[0].away,away:picks[0].home};
  assert.deepEqual(verifiedEspnMmaEvent(scoreboard,flipped),event);
  assert.deepEqual(verifiedEspnMmaResult(summary,event,picks[0]),{actual:27,espnPlayerId:'espn:101'});
  assert.deepEqual(verifiedEspnMmaResult(summary,event,{...picks[0],market:'h2h',side:picks[0].home,line:null}),{actual:1});
  assert.deepEqual(verifiedEspnMmaResult(summary,event,{...picks[0],market:'h2h',side:picks[0].away,line:null}),{actual:0});
  assert.deepEqual(verifiedEspnMmaResult(summary,event,{...picks[0],market:'total_rounds',line:1.5}),{actual:1.5});
  assert.equal(verifiedEspnMmaResult(summary,event,{...picks[0],playerId:'espn:999'}),undefined);
  assert.equal(verifiedEspnMmaEvent(scoreboard,{...picks[0],kickoff:'2026-12-20T02:00:00Z'}),undefined);
  assert.equal(verifiedEspnMmaEvent(scoreboard,{...picks[0],away:'Wrong Opponent'}),undefined);
  assert.equal(verifiedEspnMmaEvent({events:[scoreboard.events[0],scoreboard.events[0]]},picks[0]),undefined);
});

test('MMA rejects unfinished fights, mismatched card, unverified winners, no contests and incomplete or malformed stats',()=>{
  const event=verifiedEspnMmaEvent(scoreboard,picks[0])!;
  const unfinished=structuredClone(scoreboard);
  unfinished.events[0].competitions[0].status.type={completed:false,state:'in',name:'STATUS_IN_PROGRESS'};
  assert.equal(verifiedEspnMmaEvent(unfinished,picks[0])?.final,false);
  const altered=structuredClone(summary),fight=altered.cards.main.competitions[0],row=fight.competitors[0].stats[0];
  row.displayValue='27/26';
  assert.equal(verifiedEspnMmaResult(altered,event,picks[0]),undefined);
  row.value=0;row.displayValue='0/4';
  assert.deepEqual(verifiedEspnMmaResult(altered,event,picks[0]),{actual:0,espnPlayerId:'espn:101'});
  fight.competitors[0].stats=[];
  assert.equal(verifiedEspnMmaResult(altered,event,picks[0]),undefined);
  fight.status.result.name='no-contest';
  assert.equal(verifiedEspnMmaResult(altered,event,{...picks[0],market:'h2h',side:picks[0].home,line:null}),undefined);
  fight.status.result.name='kotko';fight.competitors.reverse();fight.competitors[0].winner=true;fight.competitors[1].winner=false;
  assert.equal(verifiedEspnMmaResult(altered,event,{...picks[0],market:'total_rounds'}),undefined);
  const badCard=structuredClone(summary);badCard.event.id='601';
  assert.equal(verifiedEspnMmaResult(badCard,event,picks[0]),undefined);
  const badClock=structuredClone(summary);badClock.cards.main.competitions[0].status.displayClock='2:31';
  assert.equal(verifiedEspnMmaResult(badClock,event,{...picks[0],market:'total_rounds'}),undefined);
});

test('MMA all-book paper wagers settle from free final UFC stats and reconcile ledger once',async()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    for(const book of ['fanduel','prizepicks','underdog'] as const){
      recordPaperWager(db,{key:'mma-'+book,season:2026,week:0,date:'2026-12-12'},'Safer','mma','manual',start-60000,16,picks,
        {book,mode:'standard',payoutVersion:1},picks.map(pendingSportsGrade));
    }
    let calls=0,finished=false;
    const fixtureFetch:typeof fetch=async(input,init)=>{
      const url=new URL(String(input));calls++;
      assert.equal(new Headers(init?.headers).has('X-API-Key'),false);
      if(url.origin==='https://site.api.espn.com'){
        assert.equal(url.pathname,'/apis/site/v2/sports/mma/ufc/scoreboard');
        assert.equal(url.searchParams.get('dates'),'20261211-20261212');
        const data=structuredClone(scoreboard);
        if(!finished)for(const c of data.events[0].competitions)c.status.type={completed:false,state:'in',name:'STATUS_IN_PROGRESS'};
        return Response.json(data);
      }
      assert.equal(url.origin,'https://site.web.api.espn.com');
      assert.equal(url.pathname,'/apis/common/v3/sports/mma/ufc/fightcenter/600');
      return Response.json(summary);
    };
    await gradeSportsWagers(db,fixtureFetch,start-1000,'','MMA');assert.equal(calls,0);
    await gradeSportsWagers(db,fixtureFetch,start+3600000,'','MMA');assert.equal(calls,1);
    assert.ok(sportsPaperHistory(db,'MMA').wagers.every(w=>w.status==='pending'));
    finished=true;
    const finalAt=start+4*3600000;
    const result=await gradeSportsWagers(db,fixtureFetch,finalAt,'','MMA');
    assert.deepEqual(result.providerErrors,[]);
    reconcilePaperLedger(db,finalAt);
    const history=sportsPaperHistory(db,'MMA');
    assert.equal(history.wagers.length,3);
    for(const wager of history.wagers){
      assert.equal(wager.status,'win');
      assert.deepEqual(wager.grades.map(g=>g.actual),[27,3,29,3]);
      assert.ok(wager.grades.every(g=>g.resultSource==='espn'));
    }
    assert.equal(calls,3);
    await gradeSportsWagers(db,fixtureFetch,finalAt+1000,'','MMA');
    reconcilePaperLedger(db,finalAt+1000);
    assert.equal(calls,3);
    assert.equal(sportsPaperHistory(db,'MMA').availableCents,history.availableCents);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM paper_ledger WHERE kind='settlement'").get() as {n:number}).n,3);
  }finally{db.close();}
});

test('Opaque event IDs: MMA all-book paper wagers settle from free final UFC stats and reconcile ledger once',async()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    const opaquePicks=picks.map(p=>({...p,event:'provider-event-'+p.event}));
    for(const book of ['fanduel','prizepicks','underdog'] as const){
      recordPaperWager(db,{key:'mma-'+book,season:2026,week:0,date:'2026-12-12'},'Safer','mma','manual',start-60000,16,opaquePicks,
        {book,mode:'standard',payoutVersion:1},opaquePicks.map(pendingSportsGrade));
    }
    let calls=0,finished=false;
    const fixtureFetch:typeof fetch=async(input,init)=>{
      const url=new URL(String(input));calls++;
      assert.equal(new Headers(init?.headers).has('X-API-Key'),false);
      if(url.origin==='https://site.api.espn.com'){
        assert.equal(url.pathname,'/apis/site/v2/sports/mma/ufc/scoreboard');
        assert.equal(url.searchParams.get('dates'),'20261211-20261212');
        const data=structuredClone(scoreboard);
        if(!finished)for(const c of data.events[0].competitions)c.status.type={completed:false,state:'in',name:'STATUS_IN_PROGRESS'};
        return Response.json(data);
      }
      assert.equal(url.origin,'https://site.web.api.espn.com');
      assert.equal(url.pathname,'/apis/common/v3/sports/mma/ufc/fightcenter/600');
      return Response.json(summary);
    };
    await gradeSportsWagers(db,fixtureFetch,start-1000,'','MMA');assert.equal(calls,0);
    await gradeSportsWagers(db,fixtureFetch,start+3600000,'','MMA');assert.equal(calls,1);
    assert.ok(sportsPaperHistory(db,'MMA').wagers.every(w=>w.status==='pending'));
    finished=true;
    const finalAt=start+4*3600000;
    const result=await gradeSportsWagers(db,fixtureFetch,finalAt,'','MMA');
    assert.deepEqual(result.providerErrors,[]);
    reconcilePaperLedger(db,finalAt);
    const history=sportsPaperHistory(db,'MMA');
    assert.equal(history.wagers.length,3);
    for(const wager of history.wagers){
      assert.equal(wager.status,'win');
      assert.deepEqual(wager.grades.map(g=>g.actual),[27,3,29,3]);
      assert.ok(wager.grades.every(g=>g.resultSource==='espn'));
    }
    assert.equal(calls,3);
    await gradeSportsWagers(db,fixtureFetch,finalAt+1000,'','MMA');
    reconcilePaperLedger(db,finalAt+1000);
    assert.equal(calls,3);
    assert.equal(sportsPaperHistory(db,'MMA').availableCents,history.availableCents);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM paper_ledger WHERE kind='settlement'").get() as {n:number}).n,3);
  }finally{db.close();}
});

test('MMA public results recover from a transient detail failure; a persistent outage never invents or erases grades',async()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    recordPaperWager(db,{key:'retry-MMA',season:2026,week:0,date:'2026-12-12'},
      'Safer','mma','manual',start-60000,16,picks,{book:'fanduel',mode:'standard'},picks.map(pendingSportsGrade));
    const at=start+4*3600000;
    let requests=0,mode='denied',failed=false;
    const fixture:typeof fetch=async(input,init)=>{
      const url=new URL(String(input));
      assert.ok(['site.api.espn.com','site.web.api.espn.com'].includes(url.hostname));
      assert.equal(init?.cache,'no-store');
      assert.equal(new Headers(init?.headers).has('X-API-Key'),false);
      requests++;
      const schedule=url.pathname.endsWith('/scoreboard');
      if(mode==='denied')return new Response(null,{status:403});
      if(mode==='broken'&&!schedule)return new Response('unreadable private response');
      if(!schedule&&!failed){failed=true;return new Response(null,{status:503});}
      return Response.json(schedule?scoreboard:summary);
    };
    const check=(now:number)=>gradeSportsWagers(db,fixture,now,'','MMA','fanduel');
    assert.match((await check(at)).providerErrors.join(' '),/scoreboard: access denied/);
    assert.equal(requests,1);
    assert.ok(sportsPaperHistory(db,'MMA').wagers[0].grades.every(g=>g.status==='pending'&&g.actual===null));
    mode='recover';requests=0;
    assert.deepEqual((await check(at+1000)).providerErrors,[]);
    assert.equal(requests,3);
    reconcilePaperLedger(db,at+1000);
    const before=sportsPaperHistory(db,'MMA');
    assert.equal(before.wagers[0].status,'win');
    mode='broken';requests=0;
    const late=at+20*60000;
    const errors=(await check(late)).providerErrors.join(' ');
    assert.match(errors,/fight card: invalid response/);
    assert.doesNotMatch(errors,/private response/);
    assert.equal(requests,3);
    reconcilePaperLedger(db,late);
    const after=sportsPaperHistory(db,'MMA');
    assert.deepEqual(after.wagers[0].grades,before.wagers[0].grades);
    assert.equal(after.availableCents,before.availableCents);
  }finally{db.close();}
});
