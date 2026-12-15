import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {BOOKS,SPORT_FEEDS,slatePicks,slateOptions,canAddSportsbookPick} from '../src/lib/sports/slate.ts';
import {offeredQuotes,requestedBoardMarkets} from '../src/lib/sports/marketInventory.ts';
import {SCHEMA} from '../src/server/db.ts';
import {saveSportsWager,sportsPaperHistory} from '../src/server/sportsPaper.ts';
import {gradeSportsLeg} from '../src/server/sportsPaperGrades.ts';
import {verifiedFanDuelAnytimeTd,toGames} from '../src/lib/providers/stats.ts';

const now=Date.parse('2026-12-01T18:00:00Z'),kickoff=new Date(now+3600000).toISOString(),at=new Date(now-1000).toISOString();
const home='Chicago Bears',away='Seattle Seahawks';
const outcome=(description:string,name:string,point:number|null,player_id:string,player_team=home)=>({
  description,name,point,player_id,player_team,price:-110,last_seen_at:at,dfs_odds_type:'standard',payout_multiplier:1
});
const market=(key:string,outcomes:ReturnType<typeof outcome>[],period:string|null=null)=>({key,period,last_update:at,outcomes});
const kicker=[
  market('player_field_goals_made',[outcome('Fixture Kicker A','Over',1.5,'espn:101'),outcome('Fixture Kicker A','Under',1.5,'espn:101')]),
  market('player_kicking_points',[outcome('Fixture Kicker B','Under',7.5,'espn:102',away)]),
  market('player_extra_points_made',[outcome('Fixture Kicker B','Over',2.5,'espn:102',away)]),
];
const scorer=market('player_anytime_td',[outcome('Fixture Runner','Fixture Runner',null,'espn:201'),
  outcome('Fixture Receiver','Yes',null,'espn:202',away),outcome('Fixture Wrong','Different Name',null,'espn:203'),
  outcome('Fixture No','No',null,'espn:204'),outcome('Fixture Ambiguous','Yes',0.5,'espn:205')]);
const special=market('player_1st_td',[outcome('Fixture Runner','Fixture Runner',null,'espn:201')]);
const other=market('totals',[outcome('','Over',45.5,'')]);
const futures=market('player_pass_yds',[outcome('Fixture QB','Over',120.5,'espn:301')],'q1');
const data=[{id:'500',sport_key:SPORT_FEEDS.NFL.key,home_team:home,away_team:away,commence_time:kickoff,
  bookmakers:BOOKS.map(key=>({key,markets:key==='fanduel'?[...kicker,scorer,special,other,futures]:kicker}))}];

test('NFL named touchdown scorer and kicker over/unders appear as exact provider selections; invalid scorer contracts do not',()=>{
  const picks=slatePicks(data,'NFL','fanduel',now);
  assert.equal(picks.length,6);
  assert.deepEqual(picks.filter(p=>p.market==='player_anytime_td').map(p=>[p.player,p.side,p.line]),
    [['Fixture Runner','Yes',null],['Fixture Receiver','Yes',null]]);
  assert.equal(picks.filter(p=>p.market==='player_field_goals_made').length,2);
  assert.equal(slateOptions(picks,'NFL','fanduel',4)[0].legs.length,4);
  for(const book of BOOKS){
    assert.ok(requestedBoardMarkets('NFL',book).includes('player_kicking_points'));
    assert.ok(requestedBoardMarkets('NFL',book).includes('player_anytime_td'));
    assert.ok(requestedBoardMarkets('NFL',book).includes('player_extra_points_made'));
    const parsed=slatePicks(data,'NFL',book,now);
    assert.ok(parsed.some(p=>p.market==='player_kicking_points'&&p.side==='Under'&&p.line===7.5));
  }
});

test('offered market inventory preserves actual provider outcomes and marks unsupported offers review-only',()=>{
  const picks=slatePicks(data,'NFL','fanduel',now);
  const offers=offeredQuotes(data,'NFL','fanduel',now,picks);
  assert.ok(offers.find(q=>q.market==='player_1st_td')?.restriction);
  assert.ok(offers.find(q=>q.market==='totals')?.restriction);
  assert.ok(offers.find(q=>q.period==='q1')?.restriction);
  assert.ok(offers.find(q=>q.market==='player_anytime_td'&&q.outcome==='Fixture Runner')?.selectionKey);
  assert.equal(offers.find(q=>q.market==='player_anytime_td'&&q.outcome==='No')?.selectionKey,undefined);
  assert.equal(offers.find(q=>q.market==='player_kicking_points')?.odds,-110);
  assert.equal(offeredQuotes(data,'NFL','fanduel',now+1800001,picks).length,0);
  assert.equal(offeredQuotes(data,'NFL','fanduel',now,[]).length,0);
  const modified=structuredClone(data);Object.assign(modified[0].bookmakers[0].markets[0].outcomes[0],{suspended_at:at});
  assert.equal(offeredQuotes(modified,'NFL','fanduel',now,picks).filter(q=>q.market==='player_field_goals_made').length,1);
});

test('custom FanDuel board selection saves exact distinct current keys; date, duplicates and unsupported contracts cannot bypass validation',()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    const put=db.prepare('INSERT OR REPLACE INTO cache(key,value,fetched_at) VALUES (?,?,?)');
    put.run('provider:nflverse:game-schedule','season,week,gameday,home_team,away_team\n2026,13,2026-12-01,CHI,SEA\n',now);
    put.run('sports-slate:v1:NFL',JSON.stringify({data,fetchedAt:new Date(now).toISOString()}),now);
    const picks=slatePicks(data,'NFL','fanduel',now);
    const legs=[picks[0],picks[2],picks[4],picks[5]];
    assert.equal(canAddSportsbookPick([picks[0]],picks[1],'NFL',4,true),false);
    assert.throws(()=>saveSportsWager(db,'NFL','Custom entry',4,'',now,'fanduel','standard',[picks[0].key,picks[1].key,picks[4].key,picks[5].key]),/distinct players/);
    assert.throws(()=>saveSportsWager(db,'NFL','Custom entry',4,'',now,'fanduel','standard',[...legs.slice(0,3).map(p=>p.key),'unsupported']),/current eligible/);
    const result=saveSportsWager(db,'NFL','Custom entry',4,'',now,'fanduel','standard',legs.map(p=>p.key));
    assert.ok(result.created);
    const history=sportsPaperHistory(db,'NFL');
    assert.equal(history.wagers[0].legs.length,4);assert.equal(history.wagers[0].label,'Custom entry');
    assert.equal(history.availableCents,99000);
    assert.equal(saveSportsWager(db,'NFL','Custom entry',4,'',now,'fanduel','standard',legs.map(p=>p.key)).created,false);
  }finally{db.close();}
});

test('kicker results use explicit stats; touchdown scorer excludes passing TDs and ambiguous return scores',()=>{
  const picks=slatePicks(data,'NFL','fanduel',now),fg=picks[0],points=picks[2];
  const result={...data[0],status:'final',stats:[{stat_type:'field_goals_made',player_name:fg.player,player_id:fg.playerId,stat_value:2},
    {stat_type:'kicking_points',player_name:points.player,player_id:points.playerId,stat_value:7}]};
  assert.equal(gradeSportsLeg(fg,'NFL',result).hit,1);
  assert.equal(gradeSportsLeg(points,'NFL',result).hit,1);
  assert.equal(gradeSportsLeg({...fg,line:2},'NFL',result).status,'push');
  assert.equal(gradeSportsLeg(fg,'NFL',{...result,stats:[]}).status,'pending');
  const base={season:'2026',week:'13',position:'QB',player_display_name:'Fixture QB',team:'CHI',opponent_team:'SEA',game_id:'2026_13_SEA_CHI',passing_tds:'4',rushing_tds:'0',receiving_tds:'0',special_teams_tds:'0'};
  assert.equal(verifiedFanDuelAnytimeTd(toGames([base])[0]),0);
  assert.equal(verifiedFanDuelAnytimeTd(toGames([{...base,rushing_tds:'1'}])[0]),1);
  assert.equal(verifiedFanDuelAnytimeTd(toGames([{...base,special_teams_tds:'1'}])[0]),undefined);
  assert.equal(verifiedFanDuelAnytimeTd(toGames([{...base,receiving_tds:''}])[0]),undefined);
});
