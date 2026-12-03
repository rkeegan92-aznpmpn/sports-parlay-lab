import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {SCHEMA} from '../src/server/db.ts';
import {gradePracticeTicket,practiceHistory,savePracticeTicket} from '../src/server/sportsPractice.ts';
import {practiceOptions,type PracticeLine} from '../src/lib/sports/practice.ts';
import {BOOKS,SPORT_FEEDS,type FeedSport} from '../src/lib/sports/slate.ts';
import {acceptsEntryCount} from '../src/lib/sports/dfs.ts';

test('NBA, MLB and MMA generate two disjoint entries and settle at every permitted 4–8 pick count',()=>{
  for(const sport of ['NBA','MLB','MMA'] as const) for(const book of BOOKS) for(let count=4;count<=8;count++){
    if(!acceptsEntryCount(book,'standard',count)){
      assert.throws(()=>practiceOptions(sport,book,'standard',count,'demo'),/outside the entry limits/);
      continue;
    }
    const db=new Database(':memory:');
    try{
      db.exec(SCHEMA);
      const [first,second]=practiceOptions(sport,book,'standard',count,'demo');
      assert.equal(first.legs.length,count);
      assert.equal(second.legs.length,count);
      assert.equal(new Set([...first.legs,...second.legs].map(leg=>leg.key)).size,count*2);
      const saved=savePracticeTicket(db,sport,book,'standard',count,'demo',[],first.label);
      assert.equal(saved.history.availableCents,99000);
      const actuals=first.legs.map(leg=>leg.line!+(leg.side==='Over'?1:-1));
      const result=gradePracticeTicket(db,sport,book,saved.id,actuals).history;
      assert.equal(result.tickets[0].status,'win');
      assert.equal(result.availableCents,99000+result.tickets[0].return_cents!);
      assert.deepEqual(result.tickets[0].actuals,actuals);
      assert.throws(()=>gradePracticeTicket(db,sport,book,saved.id,actuals),/already graded/);
      assert.deepEqual(db.prepare('SELECT count(*) AS n FROM paper_wagers').get(),{n:0});
    }finally{db.close();}
  }
});

test('demo tickets for every sport and book are idempotent and isolated from live paper and provider caches',()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    db.prepare('UPDATE paper_settings SET stake_cents=2500 WHERE id=1').run();
    const untouched=['paper_wagers','paper_ledger','cache','request_limits'];
    const before=untouched.map(table=>db.prepare(`SELECT * FROM ${table}`).all());
    let spent=0;
    for(const sport of Object.keys(SPORT_FEEDS) as FeedSport[])for(const book of BOOKS){
      const count=book==='fanduel'?4:2;
      const [option]=practiceOptions(sport,book,'standard',count,'demo');
      assert.equal(option.legs.length,count);
      assert.ok(option.legs.every(pick=>pick.player.startsWith('Demo athlete')));
      const saved=savePracticeTicket(db,sport,book,'standard',count,'demo',[],option.label);
      assert.equal(saved.created,true);
      const history=practiceHistory(db,sport,book);
      assert.equal(history.stakeCents,1000);
      assert.equal(history.tickets[0].stake_cents,1000);
      assert.deepEqual(saved.history,history);
      assert.deepEqual(savePracticeTicket(db,sport,book,'standard',count,'demo',[],option.label),{id:saved.id,created:false,history});
      spent+=1000;
      assert.equal(history.availableCents,100000-spent);
      assert.deepEqual(history.tickets.map(ticket=>ticket.source),['demo']);
    }
    assert.deepEqual(untouched.map(table=>db.prepare(`SELECT * FROM ${table}`).all()),before);
  }finally{db.close();}
});

test('manual practice saves explicit lines and rejects duplicate, unsupported and incomplete projections',()=>{
  const db=new Database(':memory:');
  const higher:PracticeLine={player:'A. Test',event:'Game One',team:'Team One',market:'player_points',side:'Over',line:10.5};
  const lower:PracticeLine={...higher,player:'B. Test',event:'Game Two',team:'Team Two',side:'Under',line:14.5};
  try{
    db.exec(SCHEMA);
    assert.throws(()=>savePracticeTicket(db,'NBA','prizepicks','standard',2,'manual',[higher],'Entry 1'),/eligible/);
    assert.throws(()=>practiceOptions('NBA','prizepicks','standard',2,'manual',[higher,higher]),/duplicate/);
    assert.throws(()=>practiceOptions('MLB','prizepicks','standard',2,'manual',[higher,lower]),/supported stat/);
    assert.throws(()=>practiceOptions('NBA','fanduel','standard',4,'manual',[higher]),/American odds/);
    savePracticeTicket(db,'NBA','prizepicks','standard',2,'manual',[higher,lower],'Entry 1');
    const [saved]=practiceHistory(db,'NBA','prizepicks').tickets;
    assert.equal(saved.source,'manual');
    assert.deepEqual(saved.legs.map(pick=>[pick.side,pick.line]),[['Over',10.5],['Under',14.5]]);
  }finally{db.close();}
});
