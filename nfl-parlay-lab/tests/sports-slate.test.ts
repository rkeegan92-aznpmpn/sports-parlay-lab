import test from 'node:test';
import assert from 'node:assert/strict';
import { BOOKS, SPORT_FEEDS, slateOptions, slatePicks, type FeedSport } from '../src/lib/sports/slate.ts';
import {entryLimits} from '../src/lib/sports/dfs.ts';

const now = Date.parse('2026-12-01T18:00:00Z');
const timestamp = new Date(now - 300_000).toISOString();
const market: Record<FeedSport, string> = { NFL: 'player_pass_yds', NBA: 'player_points', MLB: 'batter_hits', MMA: 'total_rounds' };

function fixture(sport: FeedSport) {
  return Array.from({length: 32}, (_, i) => ({
    id: i + 1, home_team: `Home ${i}`, away_team: `Away ${i}`, mlb_game_pk:i+1,
    commence_time: new Date(now + 3600_000).toISOString(),
    bookmakers: BOOKS.map(book => ({ key: book, markets: [{
      key: sport==='MMA'&&book!=='fanduel'?'player_significant_strikes':market[sport], last_update: timestamp,
      outcomes: [{name: 'Over', description: sport === 'MMA' ? (book==='fanduel'?'':`Home ${i}`) : `Athlete ${i}`, point: 2.5, price: book === 'prizepicks' ? 100 : -110,player_team:`Home ${i}`,player_id:`mlb:${i+1}`,dfs_odds_type:'standard',payout_multiplier:1}],
    }] })),
  }));
}

test('all four sports generate disjoint options at every supported count for each book', () => {
  for (const sport of Object.keys(SPORT_FEEDS) as FeedSport[]) for (const book of BOOKS) {
    const picks = slatePicks(fixture(sport), sport, book, now);
    const {min,max}=entryLimits(book);
    if(book==='prizepicks')assert.throws(()=>slateOptions(picks,sport,book,7),RangeError);
    if(book==='underdog')assert.throws(()=>slateOptions(picks,sport,book,2,'flex'),RangeError);
    for (let count = min; count <= max; count++) {
      const options = slateOptions(picks, sport, book, count);
      assert.deepEqual(options.map(option => option.legs.length), Array(4).fill(count));
      assert.equal(new Set(options.flatMap(option => option.legs.map(pick => pick.key))).size, count * 4);
      assert.ok(options.every(option => book === 'fanduel'
        ? option.theoreticalDecimal! > 1
        : option.theoreticalDecimal === null && option.baseMultiplier!>1 && option.legs.every(pick => !('decimal' in pick)&&!('odds' in pick))));
    }
  }
});

test('live, expired, suspended and duplicated quotes cannot supply missing picks', () => {
  const [live, expired, suspended, valid] = fixture('NBA');
  live.commence_time = timestamp;
  expired.bookmakers[0].markets[0].last_update = '2026-12-01T16:00:00Z';
  suspended.bookmakers[0].markets[0].outcomes = [];
  const picks = slatePicks([live, expired, suspended, valid, valid], 'NBA', 'fanduel', now);
  assert.equal(picks.length, 1);
  assert.ok(slateOptions(picks, 'NBA', 'fanduel', 4).every(option => option.legs.length === 0 && option.missing));
});

test('DFS omits restricted sides and withholds base payouts for modified projections',()=>{
  const data=fixture('NBA').slice(0,4);
  const first=data[0].bookmakers.find(b=>b.key==='prizepicks')!.markets[0].outcomes[0];
  Object.assign(first,{name:'Under',allowed_wager_types:'over'});
  assert.equal(slatePicks(data,'NBA','prizepicks',now).length,3);
  const boost=data[1].bookmakers.find(b=>b.key==='prizepicks')!.markets[0].outcomes[0];
  boost.dfs_odds_type='demon';
  const picks=slatePicks(data,'NBA','prizepicks',now);
  assert.equal(picks.find(p=>p.tier==='demon')?.entryRestriction,'Entry payout unavailable');
  assert.equal(slateOptions(picks,'NBA','prizepicks',2)[0].baseMultiplier,3);
  const sameTeam=picks.map(p=>({...p,team:'Same team'}));
  assert.equal(slateOptions(sameTeam,'NBA','prizepicks',2)[0].legs.length,0);
  const samePlayer=picks.map(p=>({...p,playerId:'same-id'}));
  assert.equal(slateOptions(samePlayer,'NBA','prizepicks',2)[0].legs.length,0);
});

test('the projection pool keeps documented alternates and offered sides, excluding withdrawn and ambiguous rows',()=>{
  const [game]=fixture('NBA');
  const book=game.bookmakers.find(b=>b.key==='prizepicks')!;
  const primary=book.markets[0].outcomes[0];
  const outcomes=[
    {...primary,name:'Under'},
    {...primary,name:'Over',point:4.5,dfs_odds_type:'demon'},
    {...primary,name:'Under',point:4.5,dfs_odds_type:'demon',allowed_wager_types:'over'},
    {...primary,point:8.5,last_seen_at:new Date(now-600_000).toISOString()},
    {...primary,point:9.5,suspended_at:timestamp},
    {...primary,point:10.5,redacted:true},
    {...primary,point:11.5},
    {...primary,point:11.5,player_team:game.away_team},
  ];
  const data=[{...game,bookmakers:[{...book,markets:[{...book.markets[0],key:'player_steals',outcomes}]}]}];
  const picks=slatePicks(data,'NBA','prizepicks',now);
  assert.deepEqual(picks.map(pick=>[pick.side,pick.line,pick.tier]),[['Under',2.5,'standard'],['Over',4.5,'demon']]);
  assert.equal(picks[0].entryRestriction,undefined);
  assert.equal(picks[1].entryRestriction,'Entry payout unavailable');
});

test('two entries can share a thin slate without repeating a selection',()=>{
  const events=fixture('NBA').slice(0,8);
  const picks=slatePicks(events,'NBA','prizepicks',now).map((pick,index)=>({
    ...pick,event:index<4?String(index+1):index<6?'8':'9',side:index<4?'Over':'Under',
  }));
  const [first,second]=slateOptions(picks,'NBA','prizepicks',4);
  assert.deepEqual([first.legs.length,second.legs.length],[4,4]);
  assert.equal(new Set([...first.legs,...second.legs].map(pick=>pick.key)).size,8);
});

test('all three books ingest additional basketball, baseball and fighter props and reject withdrawn quotes',()=>{
  for(const [sport,market] of [['NBA','player_steals'],['MLB','batter_singles'],['MMA','player_takedowns']] as const){
    const [event]=fixture(sport);
    for(const bookmaker of event.bookmakers){
      const row=bookmaker.markets[0];
      row.key=market;
      if(sport==='MMA')row.outcomes[0].description=event.home_team;
    }
    for(const book of BOOKS){
      assert.equal(slatePicks([event],sport,book,now)[0]?.market,market);
      const bookmaker=event.bookmakers.find(value=>value.key===book)!;
      const quote=bookmaker.markets[0].outcomes[0];
      Object.assign(quote,{last_seen_at:new Date(now-350000).toISOString()});
      assert.equal(slatePicks([event],sport,book,now).length,0);
    }
  }
});
