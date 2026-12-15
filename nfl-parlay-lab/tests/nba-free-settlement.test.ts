import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {SPORT_FEEDS,type Pick} from '../src/lib/sports/slate.ts';
import {verifiedEspnNbaEvent,verifiedEspnNbaResult} from '../src/lib/providers/espnNba.ts';
import {gradeSportsWagers,pendingSportsGrade} from '../src/server/sportsPaperGrades.ts';
import {recordPaperWager,reconcilePaperLedger} from '../src/server/paper.ts';
import {sportsPaperHistory} from '../src/server/sportsPaper.ts';
import {SCHEMA} from '../src/server/db.ts';

const kickoff='2026-12-11T02:00:00Z',start=Date.parse(kickoff);
const home='Phoenix Suns',away='Denver Nuggets';
const competition={id:'401',date:kickoff,status:{type:{completed:true,state:'post',name:'STATUS_FINAL'}},
  competitors:[{homeAway:'home',team:{displayName:home},score:'112'},{homeAway:'away',team:{displayName:away},score:'106'}]};
const scoreboard={events:[{id:'401',competitions:[competition]}]};
const labels=['MIN','PTS','REB','AST','3PT','STL','BLK','TO'];
const athlete=(id:string,displayName:string,stats:string[])=>({athlete:{id,displayName},stats,didNotPlay:false});
const summary={header:{id:'401',competitions:[competition]},boxscore:{players:[
  {team:{displayName:home},statistics:[{labels,athletes:[
    athlete('101','Fixture One',['32','22','7','5','3-7','2','1','3']),
    athlete('102','Fixture Two',['30','17','6','2','2-6','1','0','1']),
  ]}]},
  {team:{displayName:away},statistics:[{labels,athletes:[
    athlete('103','Fixture Three',['35','25','8','6','1-4','2','2','4']),
    athlete('104','Fixture Four',['24','15','4','3','3-5','1','0','2']),
  ]}]},
]}};
const picks:Pick[]=[
  {player:'Fixture One',team:home,market:'player_threes',line:1.5,playerId:'espn:101'},
  {player:'Fixture Two',team:home,market:'player_steals',line:0.5,playerId:'nba:10002'},
  {player:'Fixture Three',team:away,market:'player_points_rebounds_assists',line:30.5,playerId:'espn:103'},
  {player:'Fixture Four',team:away,market:'player_assists',line:2.5,playerId:null},
].map((p,i)=>({...p,key:'fixture-'+i,event:'500',sportKey:SPORT_FEEDS.NBA.key,
  matchup:away+' at '+home,side:'Over',decimal:2,odds:100,kickoff,home,away,
  observedAt:new Date(start-60000).toISOString(),baseDfs:true}));

test('NBA final boxes settle exact verified game, explicit stats and combination values',()=>{
  assert.deepEqual(verifiedEspnNbaEvent(scoreboard,picks[0]),{id:'401',final:true});
  assert.deepEqual(picks.map(p=>{
    const result=verifiedEspnNbaResult(summary,'401',p);
    return result&&'actual' in result?result.actual:null;
  }),[3,1,39,3]);
  assert.deepEqual(verifiedEspnNbaResult(summary,'401',{...picks[0],market:'h2h',side:home,line:null}),{actual:1});
  assert.equal(verifiedEspnNbaEvent(scoreboard,{...picks[0],kickoff:new Date(start+1000).toISOString()}),undefined);
  assert.equal(verifiedEspnNbaEvent({events:[scoreboard.events[0],scoreboard.events[0]]},picks[0]),undefined);
  for(const change of [{playerId:'espn:999'},{team:away},{away:'Dallas Mavericks'},{market:'player_fantasy_score'}]){
    assert.equal(verifiedEspnNbaResult(summary,'401',{...picks[0],...change}),undefined);
  }
});

test('NBA parser rejects nonfinal, missing/ambiguous/malformed stats and handles explicit DNP without guessing zero',()=>{
  const live=structuredClone(summary);live.header.competitions[0].status.type={completed:false,state:'in',name:'STATUS_IN_PROGRESS'};
  assert.equal(verifiedEspnNbaResult(live,'401',picks[0]),undefined);
  const missing=structuredClone(summary),entry=missing.boxscore.players[0].statistics[0].athletes[0];
  entry.stats[4]='--';
  assert.equal(verifiedEspnNbaResult(missing,'401',picks[0]),undefined);
  entry.stats[4]='3-2';
  assert.equal(verifiedEspnNbaResult(missing,'401',picks[0]),undefined);
  entry.stats[4]='0-3';
  assert.deepEqual(verifiedEspnNbaResult(missing,'401',picks[0]),{actual:0,espnPlayerId:'espn:101'});
  entry.stats[0]='0';
  assert.equal(verifiedEspnNbaResult(missing,'401',picks[0]),undefined);
  entry.didNotPlay=true;entry.stats=[];
  assert.deepEqual(verifiedEspnNbaResult(missing,'401',picks[0]),{void:true,espnPlayerId:'espn:101'});
  missing.boxscore.players[0].statistics[0].athletes.push(structuredClone(entry));
  assert.equal(verifiedEspnNbaResult(missing,'401',picks[0]),undefined);
});

test('NBA paper wagers on all three books settle from free ESPN final data without metered requests or duplicate ledger entries',async()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    for(const book of ['fanduel','prizepicks','underdog'] as const){
      recordPaperWager(db,{key:'nba-'+book,season:2026,week:0,date:'2026-12-10'},
        'Safer','nba','manual',start-60000,16,picks,{book,mode:'standard',payoutVersion:1},picks.map(pendingSportsGrade));
    }
    let calls=0,finished=false;
    const fixtureFetch:typeof fetch=async(input,init)=>{
      const url=new URL(String(input));
      assert.equal(url.origin,'https://site.api.espn.com');
      assert.equal(new Headers(init?.headers).has('X-API-Key'),false);
      calls++;
      if(url.pathname.endsWith('/scoreboard')){
        assert.equal(url.searchParams.get('dates'),'20261210');
        const data=structuredClone(scoreboard);
        if(!finished)data.events[0].competitions[0].status.type={completed:false,state:'in',name:'STATUS_IN_PROGRESS'};
        return Response.json(data);
      }
      assert.ok(url.pathname.endsWith('/summary'));
      assert.equal(url.searchParams.get('event'),'401');
      return Response.json(summary);
    };
    await gradeSportsWagers(db,fixtureFetch,start-1000,'','NBA');
    assert.equal(calls,0);
    await gradeSportsWagers(db,fixtureFetch,start+3600000,'','NBA');
    assert.ok(sportsPaperHistory(db,'NBA').wagers.every(w=>w.status==='pending'));
    finished=true;
    const finalAt=start+4*3600000;
    const result=await gradeSportsWagers(db,fixtureFetch,finalAt,'','NBA');
    assert.deepEqual(result.providerErrors,[]);
    reconcilePaperLedger(db,finalAt);
    const history=sportsPaperHistory(db,'NBA');
    for(const wager of history.wagers){
      assert.equal(wager.status,'win');
      assert.deepEqual(wager.grades.map(g=>g.actual),[3,1,39,3]);
      assert.ok(wager.grades.every(g=>g.resultSource==='espn'));
    }
    assert.equal(history.wagers.length,3);
    assert.equal(calls,3);
    await gradeSportsWagers(db,fixtureFetch,finalAt+1000,'','NBA');
    reconcilePaperLedger(db,finalAt+1000);
    assert.equal(calls,3);
    assert.equal(sportsPaperHistory(db,'NBA').availableCents,history.availableCents);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM paper_ledger WHERE kind='settlement'").get() as {n:number}).n,3);
  }finally{db.close();}
});

test('Opaque event IDs: NBA paper wagers on all three books settle from free ESPN final data without metered requests or duplicate ledger entries',async()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    const opaquePicks=picks.map(p=>({...p,event:'provider-event-'+p.event}));
    for(const book of ['fanduel','prizepicks','underdog'] as const){
      recordPaperWager(db,{key:'nba-'+book,season:2026,week:0,date:'2026-12-10'},
        'Safer','nba','manual',start-60000,16,opaquePicks,{book,mode:'standard',payoutVersion:1},opaquePicks.map(pendingSportsGrade));
    }
    let calls=0,finished=false;
    const fixtureFetch:typeof fetch=async(input,init)=>{
      const url=new URL(String(input));
      assert.equal(url.origin,'https://site.api.espn.com');
      assert.equal(new Headers(init?.headers).has('X-API-Key'),false);
      calls++;
      if(url.pathname.endsWith('/scoreboard')){
        assert.equal(url.searchParams.get('dates'),'20261210');
        const data=structuredClone(scoreboard);
        if(!finished)data.events[0].competitions[0].status.type={completed:false,state:'in',name:'STATUS_IN_PROGRESS'};
        return Response.json(data);
      }
      assert.ok(url.pathname.endsWith('/summary'));
      assert.equal(url.searchParams.get('event'),'401');
      return Response.json(summary);
    };
    await gradeSportsWagers(db,fixtureFetch,start-1000,'','NBA');
    assert.equal(calls,0);
    await gradeSportsWagers(db,fixtureFetch,start+3600000,'','NBA');
    assert.ok(sportsPaperHistory(db,'NBA').wagers.every(w=>w.status==='pending'));
    finished=true;
    const finalAt=start+4*3600000;
    const result=await gradeSportsWagers(db,fixtureFetch,finalAt,'','NBA');
    assert.deepEqual(result.providerErrors,[]);
    reconcilePaperLedger(db,finalAt);
    const history=sportsPaperHistory(db,'NBA');
    for(const wager of history.wagers){
      assert.equal(wager.status,'win');
      assert.deepEqual(wager.grades.map(g=>g.actual),[3,1,39,3]);
      assert.ok(wager.grades.every(g=>g.resultSource==='espn'));
    }
    assert.equal(history.wagers.length,3);
    assert.equal(calls,3);
    await gradeSportsWagers(db,fixtureFetch,finalAt+1000,'','NBA');
    reconcilePaperLedger(db,finalAt+1000);
    assert.equal(calls,3);
    assert.equal(sportsPaperHistory(db,'NBA').availableCents,history.availableCents);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM paper_ledger WHERE kind='settlement'").get() as {n:number}).n,3);
  }finally{db.close();}
});

test('NBA public results recover from a transient schedule failure; a persistent outage never invents or erases grades',async()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    recordPaperWager(db,{key:'retry-NBA',season:2026,week:0,date:'2026-12-10'},
      'Safer','nba','manual',start-60000,16,picks,{book:'fanduel',mode:'standard'},picks.map(pendingSportsGrade));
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
      if(schedule&&!failed){failed=true;return new Response(null,{status:503});}
      return Response.json(schedule?scoreboard:summary);
    };
    const check=(now:number)=>gradeSportsWagers(db,fixture,now,'','NBA','fanduel');
    assert.match((await check(at)).providerErrors.join(' '),/scoreboard: access denied/);
    assert.equal(requests,1);
    assert.ok(sportsPaperHistory(db,'NBA').wagers[0].grades.every(g=>g.status==='pending'&&g.actual===null));
    mode='recover';requests=0;
    assert.deepEqual((await check(at+1000)).providerErrors,[]);
    assert.equal(requests,3);
    reconcilePaperLedger(db,at+1000);
    const before=sportsPaperHistory(db,'NBA');
    assert.equal(before.wagers[0].status,'win');
    mode='broken';requests=0;
    const late=at+20*60000;
    const errors=(await check(late)).providerErrors.join(' ');
    assert.match(errors,/box score: invalid response/);
    assert.doesNotMatch(errors,/private response/);
    assert.equal(requests,3);
    reconcilePaperLedger(db,late);
    const after=sportsPaperHistory(db,'NBA');
    assert.deepEqual(after.wagers[0].grades,before.wagers[0].grades);
    assert.equal(after.availableCents,before.availableCents);
  }finally{db.close();}
});
