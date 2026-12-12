import test from 'node:test';
import assert from 'node:assert/strict';
import { BOOKS, SPORT_FEEDS, slateOptions, slatePicks, type Pick, type FeedSport } from '../src/lib/sports/slate.ts';
import {entryLimits} from '../src/lib/sports/dfs.ts';
import {scopeNflSportsSlate} from '../src/server/nflSportsSlate.ts';
import {scopeSportsSlate,selectSportsSlate} from '../src/server/sportsSlateSchedule.ts';
import {parseGameSelection} from '../src/lib/sports/gameSelection.ts';
import {parseUfcCard,parseUfcCardLinks,ufcBoutKey} from '../src/server/ufcSportsCards.ts';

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

test('explicit selection validates counts, rejects duplicate IDs and never relaxes platform limits',()=>{
  const picks=slatePicks(fixture('NBA').slice(0,4),'NBA','fanduel',now);
  assert.equal(parseGameSelection('one',[picks[0].event,picks[1].event],undefined),null);
  assert.equal(parseGameSelection('two',['same','same'],undefined),null);
  assert.equal(parseGameSelection('all',[],'2026-02-30'),null);
  const empty=selectSportsSlate(picks,'NBA',{},now,'week',{mode:'one',ids:[]});
  assert.match(empty.reason??'',/exactly one/);
  assert.equal(empty.games.length,4);
  const one=selectSportsSlate(picks,'NBA',{},now,'week',{mode:'one',ids:[picks[0].event]});
  const oneGameProps=Array.from({length:8},(_,i)=>({...one.picks[0],key:String(i),player:`Player ${i}`,playerId:null}));
  assert.ok(slateOptions(oneGameProps,'NBA','fanduel',4).every(option=>!option.legs.length));
  const two=selectSportsSlate(picks,'NBA',{},now,'week',{mode:'two',ids:picks.slice(0,2).map(p=>p.event)});
  assert.deepEqual(two.picks,picks.slice(0,2));
  const multiple=selectSportsSlate(picks,'NBA',{},now,'week',{mode:'multiple',ids:picks.slice(1).map(p=>p.event)});
  assert.deepEqual(multiple.picks,picks.slice(1));
  assert.equal(selectSportsSlate(picks,'NBA',{},now,'week',{mode:'one',ids:['not-on-this-slate']}).picks.length,0);
});

test('NFL night and Sunday filters remain within verified weeks and exclude final games',()=>{
  const payload=fixture('NFL').slice(0,4);
  ['2026-12-04T01:15:00Z','2026-12-06T21:00:00Z','2026-12-08T01:15:00Z','2026-12-09T01:15:00Z']
    .forEach((kickoff,index)=>Object.assign(payload[index],{commence_time:kickoff,home_team:'Chicago Bears',away_team:'Seattle Seahawks'}));
  Object.assign(payload[3],{status:'final'});
  const picks=slatePicks(payload,'NFL','fanduel',now);
  const nfl=['2026-12-03','2026-12-06','2026-12-07'].map(gameday=>({season:'2026',week:'13',gameday,home_team:'CHI',away_team:'SEA'}));
  for(const [i,window] of (['thursday','sunday','monday'] as const).entries()){
    const scoped=selectSportsSlate(picks,'NFL',{nfl},now,window);
    assert.deepEqual(scoped.picks,[picks[i]]);
    assert.match(scoped.label??'',/2026 Week 13/);
  }
  assert.equal(picks.length,3);
});

test('NBA and MLB can select a later Eastern game date without including the default day',()=>{
  for(const sport of ['NBA','MLB'] as const){
    const picks=slatePicks(fixture(sport).slice(0,2),sport,'fanduel',now);
    picks[1].kickoff='2026-12-03T01:00:00Z';
    const slate=selectSportsSlate(picks,sport,{},now,'week',{mode:'all',ids:[],date:'2026-12-02'});
    assert.deepEqual(slate.picks,[picks[1]]);
    assert.deepEqual(slate.dates,['2026-12-01','2026-12-02']);
  }
});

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

test('opposite moneyline sides reserve one matchup across the batch',()=>{
  for(const sport of ['NFL','NBA','MLB','MMA'] as const){
    const board=fixture(sport).slice(0,6);
    for(const game of board){
      const row=game.bookmakers[0].markets[0];
      row.key='h2h';
      row.outcomes=[game.home_team,game.away_team].map((name,i)=>({...row.outcomes[0],name,description:'',price:i?200:-200}));
    }
    const options=slateOptions(slatePicks(board,sport,'fanduel',now),sport,'fanduel',6);
    assert.equal(options.filter(option=>option.legs.length).length,1,sport);
    assert.equal(new Set(options.flatMap(option=>option.legs.map(leg=>leg.event))).size,6);
  }
});

test('NBA Underdog generates six verified research picks from two games and never prices the lineup',()=>{
  const board=fixture('NBA').slice(0,8).map((game,i)=>({
    ...game,id:i<4?1:2,home_team:i<4?'Atlanta Hawks':'Boston Celtics',away_team:'Philadelphia 76ers',
    bookmakers:game.bookmakers.map(book=>({...book,markets:book.markets.map(market=>({...market,
      outcomes:market.outcomes.map(pick=>({...pick,payout_multiplier:i%2?0.8:1})),
    }))})),
  }));
  const picks=slatePicks(board,'NBA','underdog',now,(player,id,home,away)=>
    player==='Athlete 7'?undefined:{team:player==='Athlete 0'?away:home,playerId:String(id)});
  assert.equal(picks.length,7);
  assert.equal(slateOptions(picks,'NBA','underdog',6)[0].legs.length,0);
  const options=slateOptions(picks,'NBA','underdog',6,'standard',true);
  assert.equal(options.filter(option=>option.legs.length).length,1);
  assert.equal(options[0].legs.length,6);
  assert.equal(options[0].baseMultiplier,null);
});

test('cached alternate props cannot reuse players across strategies, books, sports or entry sizes',()=>{
  for(const sport of Object.keys(SPORT_FEEDS) as FeedSport[])for(const book of BOOKS){
    const data=fixture(sport);
    if(sport==='MMA'&&book==='fanduel'){
      for(const event of data){
        const row=event.bookmakers[0].markets[0];
        row.key='player_significant_strikes';
        row.outcomes[0].description=event.home_team;
      }
    }
    for(const mode of book==='fanduel'?['standard'] as const:['standard','flex'] as const){
      const {min,max}=entryLimits(book,mode);
      for(let count=min;count<=max;count++){
        const unique=slatePicks(data.slice(0,2*count-1),sport,book,now);
        const duplicates=unique.map(pick=>({...pick,key:`alternate:${pick.key}`,market:'other_prop',side:'Under',
          player:pick.player.toUpperCase()}));
        const options=slateOptions([...unique,...duplicates],sport,book,count,mode);
        const complete=options.filter(option=>option.legs.length);
        assert.equal(complete.length,1);
        assert.equal(new Set(complete.flatMap(option=>option.legs.map(pick=>pick.playerId))).size,count);
        assert.ok(options.filter(option=>!option.legs.length).every(option=>option.missing?.includes('batch')));
      }
    }
  }
});

test('MMA fight totals reserve both fighters and named fighter props also match by ID',()=>{
  const picks=slatePicks(fixture('MMA'), 'MMA','fanduel',now).slice(0,4);
  const duplicate={...picks[0],key:'rematch',event:'rematch',home:'Different Opponent',away:picks[0].home};
  assert.equal(slateOptions([...picks,duplicate],'MMA','fanduel',4).filter(option=>option.legs.length).length,1);
  const byId=slatePicks(fixture('MMA').slice(0,3),'MMA','prizepicks',now);
  const alias={...byId[0],key:'alias',event:'bout-4',player:'Book alias',market:'player_takedowns'};
  assert.equal(slateOptions([...byId,alias],'MMA','prizepicks',2).filter(option=>option.legs.length).length,1);
});

test('NFL generation uses the earliest verified week, including Wednesday games and UTC spillover',()=>{
  const [a,b,c]=slatePicks(fixture('NFL'),'NFL','fanduel',now);
  const picks=[
    {...a,home:'Pittsburgh Steelers',away:'Kansas City Chiefs',kickoff:'2024-12-25T18:00:00Z'},
    {...b,home:'Chicago Bears',away:'Seattle Seahawks',kickoff:'2024-12-27T01:15:00Z'},
    {...c,home:'Baltimore Ravens',away:'Cleveland Browns',kickoff:'2025-01-04T21:30:00Z'},
  ];
  const schedule=[
    {season:'2024',week:'17',gameday:'2024-12-25',home_team:'PIT',away_team:'KC'},
    {season:'2024',week:'17',gameday:'2024-12-26',home_team:'CHI',away_team:'SEA'},
    {season:'2024',week:'18',gameday:'2025-01-04',home_team:'BAL',away_team:'CLE'},
  ];
  assert.deepEqual(scopeNflSportsSlate(picks,schedule),{picks:picks.slice(0,2),label:'2024 Week 17'});
  assert.deepEqual(scopeNflSportsSlate(picks,[]).picks,[]);
});

test('NBA and MLB entries stay on the earliest Eastern game day for every book',()=>{
  for(const sport of ['NBA','MLB'] as const)for(const book of BOOKS){
    const [a,b,c]=slatePicks(fixture(sport).slice(0,3),sport,book,now);
    const picks=[
      {...a,kickoff:'2026-12-01T23:00:00Z'},
      {...b,kickoff:'2026-12-02T03:00:00Z'},
      {...c,kickoff:'2026-12-02T23:00:00Z'},
    ];
    const slate=scopeSportsSlate(picks,sport,{});
    assert.deepEqual(slate.picks,picks.slice(0,2));
    assert.equal(slate.label,'2026-12-01 (ET)');
  }
});

test('MMA entries require both fighters on one verified card even when cards overlap',()=>{
  const start=now+3600_000;
  const [link]=parseUfcCardLinks(`<div class="c-card-event--result__date" data-main-card-timestamp="${start/1000}"><a href="/event/card-a">Main Card</a></div>`,now);
  const html='<title>Card A | UFC Saudi Arabia</title><div class="c-listing-fight" data-fmid="1"><div class="c-listing-fight__names-row">'+
    '<div class="c-listing-fight__corner-name--red"><a><span>Home</span><span>0</span></a></div>'+
    '<div class="c-listing-fight__corner-name--blue"><a>Away 0</a></div>'+
    '<div class="js-listing-fight__results c-listing-fight__results--desktop hidden">';
  const card=parseUfcCard(html,link)!;
  assert.deepEqual(card.bouts,['away0:home0']);
  for(const book of BOOKS){
    const [a,b,c]=slatePicks(fixture('MMA').slice(0,3), 'MMA',book,now);
    const second={path:'/event/card-b',start:start+1800_000,title:'Card B',bouts:[ufcBoutKey(b.home,b.away)]};
    assert.deepEqual(scopeSportsSlate([a,b,c],'MMA',{ufc:[card,second]}).picks,[a]);
    const conflict={...second,bouts:[...second.bouts,...card.bouts]};
    assert.deepEqual(scopeSportsSlate([a,b,c],'MMA',{ufc:[card,conflict]}).picks,[b]);
    assert.match(scopeSportsSlate([a],'MMA',{}).reason??'',/verified fight card/);
  }
});

test('cached generation never adds later events or repeats a player across tickets',()=>{
  for(const sport of Object.keys(SPORT_FEEDS) as FeedSport[])for(const book of BOOKS){
    const count=entryLimits(book).min;
    const start=Date.parse('2026-12-06T18:00:00Z');
    const next=start+7*86_400_000;
    const original=slatePicks(fixture(sport).slice(0,count*3),sport,book,now);
    const picks=original.map((pick,i)=>({
      ...pick,kickoff:new Date(i<count?start:next).toISOString(),
      ...(sport==='NFL'?{home:'Chicago Bears',away:'Seattle Seahawks'}:{}),
    }));
    const first=picks.slice(0,count);
    const alternates=first.map(pick=>({...pick,key:`alt:${pick.key}`,side:'Under'}));
    const schedule={
      nfl:[
        {season:'2026',week:'13',gameday:'2026-12-06',home_team:'CHI',away_team:'SEA'},
        {season:'2026',week:'14',gameday:'2026-12-13',home_team:'CHI',away_team:'SEA'},
      ],
      ufc:[first,picks.slice(count)].map((group,i)=>({
        path:`/event/card-${i}`,title:`Card ${i}`,start:i?next:start,
        bouts:group.map(pick=>ufcBoutKey(pick.home,pick.away)),
      })),
    };
    const slate=scopeSportsSlate([...picks,...alternates],sport,schedule);
    const options=slateOptions(slate.picks,sport,book,count);
    const complete=options.filter(option=>option.legs.length===count);
    assert.equal(complete.length,1,`${sport} ${book}`);
    assert.ok(complete[0].legs.every(pick=>Date.parse(pick.kickoff)===start));
    assert.equal(new Set(complete[0].legs.map(pick=>pick.event)).size,count);
  }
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

test('FanDuel finds a full ticket when a preferred quote would block an event slot and merges player aliases', () => {
  const base = slatePicks(fixture('NFL'), 'NFL', 'fanduel', now)[0];
  const pick = (key: string, event: string, player: string, playerId: string, decimal: number): Pick =>
    ({...base, key, event, player, playerId, decimal});
  const picks = [
    pick('preferred', 'a', 'Josh Allen', 'same', 1.2),
    pick('one', 'a', 'Player One', 'one', 1.3),
    pick('two', 'a', 'Player Two', 'two', 1.4),
    pick('three', 'a', 'Player Three', 'three', 1.5),
    pick('alternate', 'b', 'Joshua Allen', 'same', 2.4),
  ];
  const option = slateOptions(picks, 'NFL', 'fanduel', 4)[0];
  assert.deepEqual(option.legs.map(leg => leg.key), ['one', 'two', 'three', 'alternate']);
  assert.equal(slateOptions(picks, 'NFL', 'fanduel', 5)[0].legs.length, 0);
});

test('NFL pickem entries diversify events when possible and preserve single-game entries',()=>{
  for(const book of ['prizepicks','underdog'] as const){
    const base=slatePicks(fixture('NFL'), 'NFL', book, now)[0];
    assert.ok(base);
    const picks:Pick[]=Array.from({length:24},(_,i)=>{
      const game=i<12?'first':'second';
      const home=game+' home',away=game+' away';
      return {...base,event:game,home,away,team:i%2===0?home:away,
        player:'Athlete '+String(i).padStart(2,'0'),playerId:'player-'+i,key:game+'-'+String(i).padStart(2,'0')};
    });
    const options=slateOptions(picks,'NFL',book,6);
    assert.equal(options.filter(o=>o.legs.length===6).length,4);
    assert.ok(options.every(o=>new Set(o.legs.map(l=>l.event)).size===2));
    assert.equal(new Set(options.flatMap(o=>o.legs.map(l=>l.player))).size,24);
    const single=slateOptions(picks.filter(p=>p.event==='first'),'NFL',book,6);
    assert.equal(single.filter(o=>o.legs.length===6).length,2);
    assert.ok(single.flatMap(o=>o.legs).every(l=>l.event==='first'));
  }
});
