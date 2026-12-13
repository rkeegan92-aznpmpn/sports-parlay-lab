import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFinalStats, statOf, supportsStatMarket, toGames} from '../src/lib/providers/stats.ts';

const row = {player_id:'fixture-k',player_display_name:'Fixture Kicker',position:'K',team:'CHI',opponent_team:'SEA',
  season:'2026',week:'13',season_type:'REG',game_id:'2026_13_SEA_CHI',gameday:'2026-12-01',
  fg_made:'2',fg_att:'3',pat_made:'1',pat_att:'1'};
const markets = ['player_field_goals_made','player_extra_points_made','player_kicking_points'];

test('verified kicker counts map to made kicks and points, not attempted kicks', () => {
  const [game] = toGames([row]);
  assert.ok(markets.every(m=>supportsStatMarket(game,m)));
  assert.deepEqual(markets.map(m=>statOf(game,m)),[2,1,7]);
  const [zero] = toGames([{...row,fg_made:'0',pat_made:'0'}]);
  assert.ok(markets.every(m=>supportsStatMarket(zero,m)));
  assert.deepEqual(markets.map(m=>statOf(zero,m)),[0,0,0]);
});
test('missing, malformed or inconsistent kicking counts do not settle as zero', () => {
  for (const input of [{...row,position:'QB'},{...row,fg_made:'3',fg_att:'2'},
    {...row,fg_made:'0',fg_att:'0',pat_made:'0',pat_att:'0'}]) {
    assert.ok(markets.every(m=>!supportsStatMarket(toGames([input])[0],m)));
  }
  for (const value of ['', ' ', 'NA', '-1', '1.5']) {
    const [game] = toGames([{...row,fg_made:value}]);
    assert.ok(!supportsStatMarket(game,markets[0]));
    assert.ok(!supportsStatMarket(game,markets[2]));
    assert.ok(supportsStatMarket(game,markets[1]));
  }
  const [missing] = toGames([{...row,pat_made: ''}]);
  assert.ok(!supportsStatMarket(missing,markets[2]));
});
test('made kicks are not final until the exact schedule row has final scores',async () => {
  const csv = Object.keys(row).join(',')+'\n'+Object.values(row).join(',')+'\n';
  const fixtureFetch:typeof fetch = async input => {
    if (String(input).includes('/releases/tags/')) return Response.json({assets:[]});
    return new Response(csv);
  };
  const schedule = {game_id:row.game_id,season:'2026',week:'13',game_type:'REG',gameday:'2026-12-01',
    gametime:'14:00',away_team:'SEA',home_team:'CHI',home_score:'',away_score:''};
  assert.equal((await loadFinalStats(2026,[schedule],fixtureFetch))[0].completed,false);
  const [final] = await loadFinalStats(2026,[{...schedule,home_score:'7',away_score:'3'}],fixtureFetch);
  assert.equal(final.completed,true);
  assert.equal(statOf(final,markets[2]),7);
  assert.equal((await loadFinalStats(2026,[{...schedule,game_id:'other',home_score:'7',away_score:'3'}],fixtureFetch))[0].completed,false);
});

import {verifiedEspnLongest} from '../src/lib/providers/espnLongest.ts';
import {SPORT_FEEDS,type Pick} from '../src/lib/sports/slate.ts';
import {gradeSportsWagers,pendingSportsGrade} from '../src/server/sportsPaperGrades.ts';
import {recordPaperWager,reconcilePaperLedger} from '../src/server/paper.ts';
import {sportsPaperHistory} from '../src/server/sportsPaper.ts';
import {SCHEMA} from '../src/server/db.ts';
import Database from 'better-sqlite3';

const kickoff='2026-12-01T19:00:00Z';
const kickoffTs=Date.parse(kickoff);
const summary={
  header:{id:'401',season:{year:2026,type:2},competitions:[{
    id:'401',date:kickoff,status:{type:{completed:true,state:'post',name:'STATUS_FINAL'}},
    competitors:[{homeAway:'home',team:{abbreviation:'CHI'}},{homeAway:'away',team:{abbreviation:'SEA'}}],
  }]},
  boxscore:{players:[{team:{abbreviation:'CHI'},statistics:[{
    name:'receiving',keys:['receptions','longReception'],
    athletes:[{athlete:{id:'101',displayName:'Fixture Receiver'},stats:['4','32']}],
  }]},{team:{abbreviation:'SEA'},statistics:[{
    name:'rushing',keys:['rushingAttempts','longRushing'],
    athletes:[{athlete:{id:'102',displayName:'Fixture Runner'},stats:['9','19']}],
  }]}]},
};
const expected={id:'401',season:2026,kickoffTs,home:'CHI',away:'SEA',player:'Fixture Receiver',
  playerId:'espn:101',team:'CHI',market:'player_reception_longest'};

test('explicit ESPN longest reception/rush require final same-game and unique verified participant',()=>{
  assert.equal(verifiedEspnLongest(summary,expected),32);
  assert.equal(verifiedEspnLongest(summary,{...expected,player:'Fixture Runner',playerId:'espn:102',team:'SEA',market:'player_rush_longest'}),19);
  for(const change of [{id:'402'},{kickoffTs:kickoffTs+86400000},{away:'BUF'},{team:'SEA'},{playerId:'espn:999'},
    {market:'player_longest_completion'}])assert.equal(verifiedEspnLongest(summary,{...expected,...change}),undefined);
  for(const status of [{completed:false,state:'in',name:'STATUS_IN_PROGRESS'},
    {completed:false,state:'pre',name:'STATUS_POSTPONED'}]) {
    const copy=structuredClone(summary);copy.header.competitions[0].status.type=status;
    assert.equal(verifiedEspnLongest(copy,expected),undefined);
  }
  const copy=structuredClone(summary),entries=copy.boxscore.players[0].statistics[0].athletes;
  entries[0].stats[1]='-';
  assert.equal(verifiedEspnLongest(copy,expected),undefined);
  entries[0].stats=['0','0'];
  assert.equal(verifiedEspnLongest(copy,expected),undefined);
  entries[0].stats=['4','32'];entries.push(structuredClone(entries[0]));
  assert.equal(verifiedEspnLongest(copy,expected),undefined);
});

test('all three books settle saved kicking/longest plays with free final evidence, preserving the ledger on repeated checks', async()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    const picks:Pick[]=[
      {player:'Fixture Kicker',team:'Chicago Bears',market:'player_kicking_points',line:5.5,playerId:'fixture-k'},
      {player:'Fixture Other Kicker',team:'Seattle Seahawks',market:'player_field_goals_made',line:0.5,playerId:'fixture-k2'},
      {player:'Fixture Receiver',team:'Chicago Bears',market:'player_reception_longest',line:25.5,playerId:'espn:101'},
      {player:'Fixture Runner',team:'Seattle Seahawks',market:'player_rush_longest',line:15.5,playerId:'espn:102'},
    ].map((p,i)=>({...p,key:`fixture-${i}`,event:'500',sportKey:SPORT_FEEDS.NFL.key,matchup:'SEA vs CHI',
      side:'Over',decimal:2,odds:100,kickoff,home:'Chicago Bears',away:'Seattle Seahawks',observedAt: new Date(kickoffTs-60000).toISOString(),baseDfs:true}));
    const terms=['fanduel','prizepicks','underdog'] as const;
    for(const book of terms)recordPaperWager(db,{key:`fixture-${book}`,season:2026,week:13,date:'2026-12-01'},
      'Safer','nfl-snapshot','manual',kickoffTs-60000,16,picks,{book,mode:'standard',payoutVersion:1},picks.map(pendingSportsGrade));
    let completed=false,missing=false;
    const fixtureFetch:typeof fetch=async input=>{
      const url=String(input);
      if(url.includes('games.csv'))return new Response('game_id,season,week,game_type,gameday,gametime,home_team,away_team,home_score,away_score,espn\n'+
        `2026_13_SEA_CHI,2026,13,REG,2026-12-01,14:00,CHI,SEA,${completed?'21,17':','},401\n`);
      if(url.includes('/releases/tags/'))return Response.json({assets:[]});
      if(url.includes('stats_player_week_2026.csv')){
        const other={...row,player_id:'fixture-k2',player_display_name:'Fixture Other Kicker',team:'SEA',opponent_team:'CHI',fg_made:'1'};
        const records=[{...row,pat_made:missing?'':row.pat_made},other];
        return new Response(Object.keys(row).join(',')+'\n'+records.map(r=>Object.values(r).join(',')).join('\n')+'\n');
      }
      if(url.includes('/summary?event=401'))return Response.json(summary);
      throw new Error(`Unexpected provider request ${url}`);
    };
    const finalAt=kickoffTs+4*3600000;
    const check=async(t:number)=>{
      await gradeSportsWagers(db,fixtureFetch,t,'','NFL');
      reconcilePaperLedger(db,t);
    };
    await check(kickoffTs-1000);
    assert.equal(sportsPaperHistory(db,'NFL').availableCents,97000);
    await check(finalAt);
    assert.ok(sportsPaperHistory(db,'NFL').wagers.every(w=>w.status==='pending'));
    completed=true;missing=true;
    await check(finalAt+1000);
    assert.ok(sportsPaperHistory(db,'NFL').wagers.every(w=>w.grades[0].status==='pending'));
    missing=false;
    await check(finalAt+2000);
    const history=sportsPaperHistory(db,'NFL');
    for(const wager of history.wagers){
      assert.equal(wager.status,'win');
      assert.deepEqual(wager.grades.map(g=>g.actual),[7,1,32,19]);
      assert.deepEqual(wager.grades.map(g=>g.resultSource),['nflverse','nflverse','espn','espn']);
      assert.equal(wager.return_cents,{fanduel:16000,prizepicks:10000,underdog:12000}[wager.book]);
    }
    assert.equal(history.availableCents,135000);
    await check(finalAt+3000);
    assert.equal(sportsPaperHistory(db,'NFL').availableCents,135000);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM paper_ledger WHERE kind='settlement'").get() as {n:number}).n,3);
  }finally{db.close();}
});
