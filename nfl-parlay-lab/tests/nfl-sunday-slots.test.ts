import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {BOOKS,SPORT_FEEDS,slatePicks,slateOptions} from '../src/lib/sports/slate.ts';
import {selectSportsSlate} from '../src/server/sportsSlateSchedule.ts';
import {saveSportsWager,sportsPaperHistory,sportsPaperOptionId} from '../src/server/sportsPaper.ts';
import {SCHEMA} from '../src/server/db.ts';

const now=Date.parse('2026-12-06T15:00:00Z');
const events=[
  ['1','Chicago Bears','Seattle Seahawks','CHI','SEA','18:00Z','13:00'],
  ['2','Buffalo Bills','Miami Dolphins','BUF','MIA','18:00Z','13:00'],
  ['3','Dallas Cowboys','Philadelphia Eagles','DAL','PHI','21:05Z','16:05'],
  ['4','Green Bay Packers','Minnesota Vikings','GB','MIN','21:25Z','16:25'],
  ['5','Kansas City Chiefs','Denver Broncos','KC','DEN','01:20Z','20:20'],
];
const schedule=events.map(([id,, ,home,away,,gametime])=>({game_id:id,season:'2026',week:'13',game_type:'REG',gameday:'2026-12-06',gametime,home_team:home,away_team:away,home_score:'',away_score:''}));
const data=events.map(([id,home_team,away_team,,,time])=>({
  id,sport_key:SPORT_FEEDS.NFL.key,home_team,away_team,
  commence_time:`2026-12-${time==='01:20Z'?'07':'06'}T${time.slice(0,-1)}:00Z`,
  bookmakers:BOOKS.map(key=>({key,markets:[{key:'player_pass_yds',last_update:new Date(now-1000).toISOString(),
    outcomes:Array.from({length:12},(_,i)=>({name:'Over',description:`Fixture ${id} ${i}`,point:100.5,price:-110,
      player_team:i%2?home_team:away_team,player_id:`player:${id}:${i}`,dfs_odds_type:'standard',payout_multiplier:1}))}]})),
}));

test('early, afternoon and night NFL slates stay separate for all books, including night UTC rollover',()=>{
  for(const book of BOOKS){
    const picks=slatePicks(data,'NFL',book,now);
    for(const [window,ids] of [['sunday-early',['1','2']],['sunday-late',['3','4']],['sunday-night',['5']]] as const){
      const slate=selectSportsSlate(picks,'NFL',{nfl:schedule},now,window);
      assert.deepEqual(slate.games.map(g=>g.id),ids);
      assert.equal(slate.reason,null);
      if(window!=='sunday-night'){
        const options=slateOptions(slate.picks,'NFL',book,4);
        assert.ok(options.some(o=>o.legs.length===4));
        for(const option of options)assert.ok(option.legs.every(l=>ids.some(id=>id===l.event)));
      }
    }
    const wrong=selectSportsSlate(picks,'NFL',{nfl:schedule},now,'sunday-early',{mode:'two',ids:['1','3']});
    assert.equal(wrong.picks.length,0);
    assert.match(wrong.reason??'',/outside the verified slate/);
    assert.equal(selectSportsSlate(picks,'NFL',{nfl:schedule},now,'sunday').games.length,5);
    const expired=selectSportsSlate(picks,'NFL',{nfl:schedule},Date.parse('2026-12-06T18:05Z'),'sunday-early');
    assert.equal(expired.picks.length,0);
    assert.equal(selectSportsSlate(picks,'NFL',{nfl:schedule.map(r=>({...r,gametime:'16:30'}))},now,'sunday-early').picks.length,0);
  }
});

test('paper save enforces the same kickoff window and keeps early and afternoon tickets distinct',()=>{
  for(const book of BOOKS){
    const db=new Database(':memory:');
    try{
      db.exec(SCHEMA);
      const csv=Object.keys(schedule[0]).join(',')+'\n'+schedule.map(r=>Object.values(r).join(',')).join('\n');
      const put=db.prepare('INSERT INTO cache VALUES (?,?,?)');
      put.run('provider:nflverse:game-schedule',csv,now);
      put.run(`sports-slate:${book==='fanduel'?'v1':'dfs-v1'}:NFL`,JSON.stringify({data,fetchedAt:new Date(now).toISOString()}),now);
      const picks=slatePicks(data,'NFL',book,now);
      const early=slateOptions(selectSportsSlate(picks,'NFL',{nfl:schedule},now,'sunday-early').picks,'NFL',book,4)[0];
      const late=slateOptions(selectSportsSlate(picks,'NFL',{nfl:schedule},now,'sunday-late').picks,'NFL',book,4)[0];
      assert.equal(early.legs.length,4);assert.equal(late.legs.length,4);
      const earlyId=sportsPaperOptionId('NFL',early,book),lateId=sportsPaperOptionId('NFL',late,book);
      assert.throws(()=>saveSportsWager(db,'NFL',early.label,4,earlyId,now,book,'standard',undefined,'sunday-late'),/changed or expired/);
      assert.ok(saveSportsWager(db,'NFL',early.label,4,earlyId,now,book,'standard',undefined,'sunday-early').created);
      assert.ok(saveSportsWager(db,'NFL',late.label,4,lateId,now,book,'standard',undefined,'sunday-late').created);
      const history=sportsPaperHistory(db,'NFL',undefined,book);
      assert.equal(history.wagers.length,2);
      assert.equal(history.availableCents,98000);
      assert.ok(history.wagers[0].legs.every(l=>['3','4'].includes(l.event)));
      assert.ok(history.wagers[1].legs.every(l=>['1','2'].includes(l.event)));
    }finally{db.close();}
  }
});
