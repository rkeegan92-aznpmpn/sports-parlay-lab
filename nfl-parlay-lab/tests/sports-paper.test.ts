import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {SCHEMA} from '../src/server/db.ts';
import {PAPER_SCHEMA,ensurePaperStake} from '../src/server/paperSchema.ts';
import {slateOptions,slatePicks,SPORT_FEEDS} from '../src/lib/sports/slate.ts';
import {saveSportsWager,sportsPaperHistory,sportsPaperOptionId} from '../src/server/sportsPaper.ts';
import {gradeSportsLeg,gradeSportsWagers,sportsPaperReturn,type PaperSport} from '../src/server/sportsPaperGrades.ts';
import {paperCycle,paperDashboard,reconcilePaperLedger} from '../src/server/paper.ts';
import {nbaProjectionResolver} from '../src/server/nbaProjectionRosters.ts';
import {ufcBoutKey} from '../src/server/ufcSportsCards.ts';

const now=Date.parse('2026-12-01T18:00:00Z');
const kickoff=new Date(now+3600_000).toISOString();
const markets={NFL:'player_pass_yds',NBA:'player_points',MLB:'batter_hits',MMA:'h2h'};
const counts={NFL:5,NBA:4,MLB:6,MMA:8};

function fixture(db:Database.Database,sport:PaperSport,price=-110,count=counts[sport]){
  const data=Array.from({length:32},(_,i)=>({
    id:String(i+101), sport_key:SPORT_FEEDS[sport].key, home_team:sport==='NFL'?'Chicago Bears':`Home ${i}`,
    away_team:sport==='NFL'?'Seattle Seahawks':`Away ${i}`,commence_time:kickoff,
    bookmakers:[{key:'fanduel',markets:[{key:markets[sport],last_update:new Date(now-1000).toISOString(),
      outcomes:[{name:sport==='MMA'?`Home ${i}`:'Over',description:sport==='MMA'?'':`Player ${i}`,point:sport==='MMA'?null:2,
        player_id:`player:${i}`,price}]}]}],
  }));
  if(sport==='NFL')db.prepare('INSERT OR REPLACE INTO cache VALUES (?,?,?)').run('provider:nflverse:game-schedule',
    'season,week,gameday,home_team,away_team\n2026,13,2026-12-01,CHI,SEA\n',now);
  if(sport==='MMA')db.prepare('INSERT OR REPLACE INTO cache VALUES (?,?,?)').run('sports-schedule:ufc-cards:v1',
    JSON.stringify([{path:'/event/test',title:'Test card',start:Date.parse(kickoff),bouts:data.map(game=>ufcBoutKey(game.home_team,game.away_team))}]),now);
  db.prepare('INSERT OR REPLACE INTO cache(key,value,fetched_at) VALUES(?,?,?)').run(`sports-slate:v1:${sport}`,JSON.stringify({data}),now);
  const option=slateOptions(slatePicks(data,sport,'fanduel',now),sport,'fanduel',count)[0];
  return {data,option,id:sportsPaperOptionId(sport,option)};
}

test('synthetic cached boards generate and save every supported pick count for all four sports',()=>{
  for(const sport of ['NFL','NBA','MLB','MMA'] as const) for(let count=4;count<=8;count++){
    const db=new Database(':memory:');
    try{
      db.exec(SCHEMA);
      const {data}=fixture(db,sport,-110,count);
      const options=slateOptions(slatePicks(data,sport,'fanduel',now),sport,'fanduel',count);
      assert.equal(new Set(options.flatMap(o=>o.legs.map(l=>l.key))).size,count*4);
      for(const [i,option] of options.entries()){
        const strategy=(['Safer','Balanced','Aggressive','Long Shot'] as const)[i];
        const id=sportsPaperOptionId(sport,option);
        const saved=saveSportsWager(db,sport,strategy,count,id,now);
        assert.equal(saved.created,true);
        assert.deepEqual(saveSportsWager(db,sport,strategy,count,id,now),{id:saved.id,created:false});
      }
      const history=sportsPaperHistory(db,sport);
      assert.equal(history.availableCents,96000);
      assert.deepEqual(history.wagers.map(w=>[w.legs.length,w.status]),Array.from({length:4},()=>[count,'pending']));
      assert.equal(paperDashboard(db).wagers.length,0);
    }finally{db.close();}
  }
});

test('all sport and platform combinations generate, save, grade and retain paper history from fixtures',async()=>{
  for(const sport of ['NFL','NBA','MLB','MMA'] as const)for(const book of ['fanduel','prizepicks','underdog'] as const){
    const db=new Database(':memory:');
    try{
      db.exec(SCHEMA);
      const {data}=fixture(db,sport);
      const board=data.slice(0,4);
      const put=db.prepare('INSERT OR REPLACE INTO cache VALUES (?,?,?)');
      const market=sport==='MLB'?'pitcher_strikeouts':sport==='NBA'?'player_points':sport==='NFL'?'player_pass_yds':'player_significant_strikes';
      const stat=sport==='MLB'?'strikeouts':sport==='NBA'?'points':sport==='NFL'?'passing_yards':'significant_strikes';
      if(book!=='fanduel'){
        board.forEach((event,i)=>{
          if(sport==='NBA'){
            event.home_team=['Atlanta Hawks','Boston Celtics','Dallas Mavericks','Chicago Bulls'][i];
            event.away_team='Brooklyn Nets';
            put.run(`nba-roster:v1:2026:${[2737,2738,2742,2741][i]}`,JSON.stringify([{name:`player${i}`,id:`nba:${i+1}`}]),now);
            put.run('nba-roster:v1:2026:2751','[]',now);
          }
          event.bookmakers=[{key:book,markets:[{key:market,last_update:new Date(now-1000).toISOString(),
            outcomes:[{name:'Over',description:sport==='MMA'?event.home_team:`Player ${i}`,point:2,
              player_id:sport==='NBA'?`nba:${i+1}`:`player:${i}`,price:-110,
              player_team:sport==='NFL'&&i%2?event.away_team:event.home_team,dfs_odds_type:'standard',payout_multiplier:1} as typeof event.bookmakers[0]['markets'][0]['outcomes'][0]]}]}];
        });
      }
      put.run(`sports-slate:${book==='fanduel'?'v1':'dfs-v1'}:${sport}`,JSON.stringify({data:board,fetchedAt:new Date(now).toISOString()}),now);
      const resolve=sport==='NBA'&&book!=='fanduel'?nbaProjectionResolver(db,now):undefined;
      const picks=slatePicks(board,sport,book,now,resolve);
      const option=slateOptions(picks,sport,book,4)[0];
      assert.equal(option.legs.length,4,`${sport} ${book}`);
      const id=sportsPaperOptionId(sport,option,book);
      const selected={mode:'multiple' as const,ids:board.map(game=>game.id)};
      assert.throws(()=>saveSportsWager(db,sport,option.label,4,id,now,book,'standard',undefined,'week',
        {...selected,ids:[...selected.ids.slice(0,-1),'unavailable']}),/outside the verified slate/);
      const saved=saveSportsWager(db,sport,option.label,4,id,now,book,'standard',undefined,'week',selected);
      assert.ok(saved.created);
      const finalAt=now+5*3600_000;
      for(const leg of option.legs){
        const event=board.find(row=>row.id===leg.event)!;
        const stats=sport==='MMA'&&book==='fanduel'?[{stat_type:'fight_winner',player_name:event.home_team,stat_value:1}]
          :[{stat_type:sport==='MLB'&&book==='fanduel'?'hits':stat,player_name:leg.player,player_id:leg.playerId,stat_value:4}];
        put.run(`sports-paper-stats:v1:${sport}:${event.id}`,JSON.stringify({...event,status:'final',stats}),finalAt);
      }
      await gradeSportsWagers(db,async()=>{throw new Error('Fixture grade attempted network');},finalAt,undefined,sport,book);
      reconcilePaperLedger(db,finalAt);
      const history=sportsPaperHistory(db,sport,undefined,book);
      assert.equal(history.wagers[0]?.id,saved.id);
      assert.equal(history.wagers[0]?.status,'win',`${sport} ${book}`);
      assert.equal(history.wagers[0]?.legs.length,4);
      if(sport==='NFL')assert.deepEqual(db.prepare('SELECT season,week FROM paper_wagers WHERE id=?').get(saved.id),{season:2026,week:13});
    }finally{db.close();}
  }
});

test('an overlapping MMA ticket can be saved once and an identical retry never debits twice',()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    const {data,id}=fixture(db,'MMA',-110,4);
    const first=saveSportsWager(db,'MMA','Safer',4,id,now);
    data[0].bookmakers[0].markets[0].outcomes[0].price=200;
    db.prepare('UPDATE cache SET value=? WHERE key=?').run(JSON.stringify({data}), 'sports-slate:v1:MMA');
    const second=slateOptions(slatePicks(data,'MMA','fanduel',now),'MMA','fanduel',4)[0];
    const secondId=sportsPaperOptionId('MMA',second);
    const saved=saveSportsWager(db,'MMA','Safer',4,secondId,now);
    assert.notEqual(saved.id,first.id);
    assert.deepEqual(saveSportsWager(db,'MMA','Safer',4,secondId,now),{id:saved.id,created:false});
    assert.equal(sportsPaperHistory(db,'MMA').availableCents,98000);
  }finally{db.close();}
});

test('sports paper saves immutable 4–8 pick quotes and reconciles PropLine results on the shared ledger',async()=>{
  const db=new Database(':memory:');
  db.exec(SCHEMA);
  try {
    const finalByUrl=new Map<string,unknown>();
    for(const sport of ['NBA','MLB','MMA'] as const){
      const {data,id,option}=fixture(db,sport);
      assert.throws(()=>saveSportsWager(db,sport,'Safer',counts[sport],'0'.repeat(64),now),/changed or expired/);
      const saved=saveSportsWager(db,sport,'Safer',counts[sport],id,now);
      assert.deepEqual(saveSportsWager(db,sport,'Safer',counts[sport],id,now),{created:false,id:saved.id});
      const updated=fixture(db,sport,-105);
      assert.throws(()=>saveSportsWager(db,sport,'Safer',counts[sport],updated.id,now),/already on a saved/);
      assert.throws(()=>db.prepare('UPDATE paper_wagers SET legs_json=? WHERE id=?').run('[]',saved.id),/immutable/);
      assert.equal(sportsPaperHistory(db,sport).wagers[0].legs.length,counts[sport]);
      for(const [index,leg] of option.legs.entries()){
        const event=data.find(row=>row.id===leg.event)!;
        const stats=sport==='MMA'?[{stat_type:'fight_winner',player_name:event.home_team,stat_value:1}]:
          [{stat_type:sport==='NBA'?'points':'hits',player_name:leg.player,player_id:leg.playerId,stat_value:sport==='MLB'&&index===0?2:4}];
        finalByUrl.set(`/v1/sports/${SPORT_FEEDS[sport].key}/events/${event.id}/stats`,{...event,status:sport==='MMA'&&index===0?'cancelled':'final',stats});
      }
    }
    assert.equal(paperDashboard(db).wagers.length,0);
    assert.equal(paperDashboard(db).outstandingCents,3000);
    assert.equal(sportsPaperHistory(db,'NBA').availableCents,97000);
    let calls=0,offline=false;
    const mock:typeof fetch=async(input,init)=>{
      const url=new URL(String(input));
      assert.equal(url.origin,'https://api.prop-line.com');
      assert.equal(new Headers(init?.headers).get('X-API-Key'),'test-key');
      assert.equal(init?.redirect,'error');
      assert.ok(finalByUrl.has(url.pathname));
      calls++;
      return offline?new Response(null,{status:503}):Response.json(finalByUrl.get(url.pathname));
    };
    const finalAt=now+5*3600000;
    assert.equal((await gradeSportsWagers(db,mock,now,'test-key')).checked,0);
    assert.equal((await gradeSportsWagers(db,mock,finalAt,'test-key')).checked,3);
    assert.equal(calls,18);
    db.prepare('UPDATE paper_settings SET enabled=0 WHERE id=1').run();
    const cycle=await paperCycle(db,mock,finalAt);
    assert.deepEqual(cycle.providerErrors,[]);
    assert.equal(sportsPaperHistory(db,'NBA').wagers[0].status,'win');
    assert.equal(sportsPaperHistory(db,'MLB').wagers[0].status,'push-adjusted-win');
    assert.equal(sportsPaperHistory(db,'MMA').wagers[0].grades[0].status,'void');
    assert.equal(paperDashboard(db).outstandingCents,0);
    await gradeSportsWagers(db,mock,finalAt+1000,'test-key');
    assert.equal(calls,18);
    const nba=[...finalByUrl.keys()].find(k=>k.includes('basketball_nba'))!;
    const result=finalByUrl.get(nba) as {stats:{stat_value:number}[]};
    result.stats[0].stat_value=1;
    await gradeSportsWagers(db,mock,finalAt+16*60_000,'test-key','NBA');
    reconcilePaperLedger(db,finalAt+16*60_000);
    assert.equal(sportsPaperHistory(db,'NBA').wagers[0].status,'loss');
    assert.equal((db.prepare("SELECT count(*) AS n FROM paper_ledger WHERE kind='correction' AND amount_cents<0").get() as {n:number}).n,1);
    offline=true;
    const outage=await gradeSportsWagers(db,mock,finalAt+32*60_000,'test-key','NBA');
    assert.equal(outage.providerErrors.length,1);
    reconcilePaperLedger(db,finalAt+32*60_000);
    assert.equal(sportsPaperHistory(db,'NBA').wagers[0].status,'loss');
  }finally{db.close();}
});

test('final results require matching events, unique player evidence and sufficient MMA round precision',()=>{
  const db=new Database(':memory:');
  db.exec(SCHEMA);
  try {
    const {data}=fixture(db,'NBA');
    const event=data[0],leg=slatePicks(data,'NBA','fanduel',now)[0];
    const combined={...leg,market:'player_blocks_steals',line:1.5};
    const components=['blocks','steals'].map(stat_type=>({player_name:leg.player,player_id:leg.playerId,stat_type,stat_value:1}));
    assert.equal(gradeSportsLeg(combined,'NBA',{...event,status:'final',stats:components},'underdog').actual,2);
    assert.equal(gradeSportsLeg(combined,'NBA',{...event,status:'final',stats:components.slice(0,1)},'underdog').status,'pending');
    const stat={player_name:leg.player,player_id:leg.playerId,stat_type:'points',stat_value:35};
    assert.equal(gradeSportsLeg(leg,'NBA',{...event,status:'in_progress',stats:[stat]}).status,'pending');
    assert.equal(gradeSportsLeg(leg,'NBA',{...event,commence_time:new Date(now).toISOString(),status:'final',stats:[stat]}).status,'pending');
    assert.equal(gradeSportsLeg(leg,'NBA',{...event,commence_time:new Date(now).toISOString(),status:'final',stats:[stat]}).reason,'result-start-time-mismatch');
    assert.equal(gradeSportsLeg(leg,'NBA',{...event,id:'wrong',status:'final',stats:[stat]}).reason,'result-event-id-mismatch');
    assert.equal(gradeSportsLeg(leg,'NBA',{...event,sport_key:'wrong',status:'final',stats:[stat]}).reason,'result-sport-mismatch');
    assert.equal(gradeSportsLeg(leg,'NBA',{...event,home_team:'wrong',status:'final',stats:[stat]}).reason,'result-participants-mismatch');
    assert.equal(gradeSportsLeg(leg,'NBA',{...event,status:'final',stats:[stat,stat]}).status,'pending');
    assert.equal(gradeSportsLeg(leg,'NBA',{...event,status:'final',stats:[{...stat,player_id:'wrong'}]}).status,'pending');
    assert.equal(gradeSportsLeg(leg,'NBA',{...event,status:'final',stats:[{...stat,stat_type:'minutes',stat_value:0}]}).status,'void');
    const mma=fixture(db,'MMA'),fight=mma.data[0];
    const fightLeg={...slatePicks(mma.data,'MMA','fanduel',now)[0],market:'total_rounds',side:'Over',line:2.5};
    const completed={stat_type:'completed_rounds',stat_value:2};
    assert.equal(gradeSportsLeg(fightLeg,'MMA',{...fight,status:'final',stats:[completed]}).status,'pending');
    assert.equal(gradeSportsLeg(fightLeg,'MMA',{...fight,status:'final',stats:[{...completed,stat_value:2.25}]}).hit,0);
    assert.equal(gradeSportsLeg(fightLeg,'MMA',{...fight,status:'final',stats:[{...completed,stat_value:2.75}]}).hit,1);
    assert.equal(gradeSportsLeg(fightLeg,'MMA',{...fight,status:'final',stats:[{...completed,stat_value:3}]}).hit,1);
    const revised=new Date(Date.parse(fightLeg.kickoff)+90*60_000).toISOString();
    const retimed={...fight,commence_time:revised,status:'final',stats:[{...completed,stat_value:3}]};
    const grade=gradeSportsLeg(fightLeg,'MMA',retimed,'fanduel',undefined,now);
    assert.equal(grade.hit,1);
    assert.equal(grade.resultDate,fightLeg.kickoff);
    assert.equal(grade.resolvedKickoff,revised);
    assert.equal(grade.identityMethod,'propline-exact-event-same-day-retiming');
    assert.equal(gradeSportsLeg(fightLeg,'MMA',{...retimed,id:'another'},'fanduel',undefined,now).status,'pending');
    assert.equal(gradeSportsLeg(fightLeg,'MMA',{...retimed,away_team:'Other fighter'},'fanduel',undefined,now).status,'pending');
    assert.equal(gradeSportsLeg(fightLeg,'MMA',{...retimed,commence_time:new Date(Date.parse(fightLeg.kickoff)+86400_000).toISOString()},'fanduel',undefined,now).status,'pending');
    assert.equal(gradeSportsLeg(fightLeg,'MMA',retimed,'fanduel',undefined,Date.parse(fightLeg.kickoff)+1).status,'pending');
    assert.equal(gradeSportsLeg(fightLeg,'MMA',{...retimed,status:'in_progress'},'fanduel',undefined,now).status,'pending');
    assert.equal(gradeSportsLeg(fightLeg,'MMA',retimed).status,'pending');

  }finally{db.close();}
});

test('sport migration preserves existing NFL rows and grade references',()=>{
  const db=new Database(':memory:');
  db.exec(PAPER_SCHEMA.replace("sport TEXT NOT NULL DEFAULT 'nfl', ",''));
  try {
    db.prepare(`INSERT INTO paper_wagers(id,slate_key,season,week,nfl_date,strategy,created_at,capture_mode,stake_cents,theoretical_decimal,legs_json,ticket_json)
      VALUES(7,'legacy',2026,3,'2026-09-21','Safer',1,'manual',1000,4,'[]','{}')`).run();
    db.prepare("INSERT INTO paper_ticket_grades VALUES(7,'pending','[]',1,0)").run();
    ensurePaperStake(db as never);
    ensurePaperStake(db as never);
    assert.deepEqual(db.prepare('SELECT id,sport,slate_key,ticket_json FROM paper_wagers').get(),{id:7,sport:'nfl',slate_key:'legacy',ticket_json:'{}'});
    assert.equal((db.prepare('SELECT ticket_id FROM paper_ticket_grades').get() as {ticket_id:number}).ticket_id,7);
  }finally{db.close();}
});

test('published DFS payouts grade Flex losses, ties and refunds without treating projections as odds',()=>{
  const db=new Database(':memory:');
  db.exec(SCHEMA);
  try{
    const {data}=fixture(db,'NBA');
    const legs=slatePicks(data,'NBA','fanduel',now).slice(0,4).map(p=>({...p,baseDfs:true,team:p.home}));
    const actuals=[3,4,5,1];
    const outcomes=(values:number[])=>legs.slice(0,values.length).map((leg,i)=>{
      const event=data.find(r=>r.id===leg.event)!;
      return gradeSportsLeg(leg,'NBA',{...event,status:'final',stats:[{player_name:leg.player,player_id:leg.playerId,stat_type:'points',stat_value:values[i]}]});
    });
    const prize={book:'prizepicks' as const,mode:'flex' as const,payoutVersion:1};
    const dog={book:'underdog' as const,mode:'flex' as const,payoutVersion:1};
    assert.equal(sportsPaperReturn(legs,outcomes(actuals),1000,prize).returnCents,1500);
    assert.equal(sportsPaperReturn(legs,outcomes(actuals),1000,dog).returnCents,1400);
    assert.equal(sportsPaperReturn(legs.slice(0,2),outcomes([3,2]),1000,prize).returnCents,1500);
    assert.equal(sportsPaperReturn(legs.slice(0,2),outcomes([3,2]),1000,{...dog,mode:'standard'}).status,'void');
    assert.equal(sportsPaperReturn(legs.slice(0,3),outcomes([3,4,2]),1000,dog).returnCents,3500);
    assert.equal(sportsPaperReturn(legs,outcomes(actuals),1000,{...prize,payoutVersion:99}).status,'pending');
  }finally{db.close();}
});

test('custom Higher and Lower paper picks are isolated by platform and settle in the background cycle',async()=>{
  const db=new Database(':memory:');
  db.exec(SCHEMA);
  try{
    const {data}=fixture(db,'NBA');
    const homeTeams=['Atlanta Hawks','Boston Celtics','Dallas Mavericks'];
    const board=data.slice(0,3).map((game,index)=>({
      ...game,home_team:homeTeams[index],away_team:'Brooklyn Nets',bookmakers:['prizepicks','underdog'].map(key=>({key,markets:[{
        key:'player_steals',last_update:new Date(now-1000).toISOString(),outcomes:[{
          name:index===0?'Under':'Over',description:`Athlete ${index}`,point:1.5,
          dfs_odds_type:'standard',payout_multiplier:index===2?0.8:1,
        }],
      }]})),
    }));
    const putRoster=db.prepare('INSERT INTO cache VALUES (?,?,?)');
    for(const [index,id] of [2737,2738,2742].entries()){
      putRoster.run(`nba-roster:v1:2026:${id}`,JSON.stringify([{name:`athlete${index}`,id:`nba:${index+1}`}]),now);
    }
    putRoster.run('nba-roster:v1:2026:2751',JSON.stringify([{name:'athlete2',id:'nba:99'}]),now);
    db.prepare('INSERT INTO cache VALUES (?,?,?)').run('sports-slate:dfs-v1:NBA',JSON.stringify({data:board,fetchedAt:new Date(now).toISOString()}),now);
    const resolve=nbaProjectionResolver(db,now);
    assert.equal(resolve('Athlete 2',null,'Dallas Mavericks','Brooklyn Nets'),undefined);
    assert.equal(resolve('Athlete 0','nba:99','Atlanta Hawks','Brooklyn Nets'),undefined);
    assert.deepEqual(resolve('Athlete 2','nba:3','Dallas Mavericks','Brooklyn Nets'),{team:'Dallas Mavericks',playerId:'nba:3'});
    const picks=slatePicks(board,'NBA','underdog',now,resolve);
    const keys=picks.slice(0,2).map(pick=>pick.key);
    const ambiguous=slatePicks(board,'NBA','underdog',now)[2];
    assert.equal(picks.length,2);
    assert.throws(()=>saveSportsWager(db,'NBA','Custom entry',2,'',now,'underdog','standard',[keys[0],ambiguous.key]),/current eligible/);
    for(const book of ['prizepicks','underdog'] as const){
      const saved=saveSportsWager(db,'NBA','Custom entry',2,'',now,book,'standard',keys);
      assert.deepEqual(saveSportsWager(db,'NBA','Custom entry',2,'',now,book,'standard',[...keys].reverse()),{id:saved.id,created:false});
      assert.equal(sportsPaperHistory(db,'NBA',undefined,book).wagers.length,1);
    }
    assert.equal(sportsPaperHistory(db,'NBA',undefined,'fanduel').wagers.length,0);
    const finalAt=now+3600_000*3;
    for(const [index,game] of board.slice(0,2).entries()){
      const result={...game,status:'final',stats:[{player_name:`Athlete ${index}`,player_id:`nba:${index+1}`,stat_type:'steals',stat_value:index*2}]};
      db.prepare('INSERT INTO cache VALUES (?,?,?)').run(`sports-paper-stats:v1:NBA:${game.id}`,JSON.stringify(result),finalAt);
    }
    db.prepare('UPDATE paper_settings SET enabled=0 WHERE id=1').run();
    let networkCalls=0;
    await paperCycle(db,async()=>{networkCalls++;throw new Error('fixture-only paper cycle');},finalAt);
    assert.equal(networkCalls,0);
    for(const [book,amount] of [['prizepicks',3000],['underdog',3500]] as const){
      const history=sportsPaperHistory(db,'NBA',undefined,book);
      assert.equal(history.wagers[0].status,'win');
      assert.equal(history.wagers[0].return_cents,amount);
      assert.deepEqual(history.wagers[0].grades.map(grade=>grade.actual),[0,2]);
    }
  }finally{db.close();}
});

test('Sunday paper saves honor Eastern kickoff dates and retry without debiting twice',()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    const localNow=Date.parse('2026-12-06T15:00:00Z');
    const {data}=fixture(db,'NFL');
    data.forEach((event,index)=>{
      event.commence_time=index<8?'2026-12-07T01:20:00Z':'2026-12-08T01:15:00Z';
      event.bookmakers[0].markets[0].last_update=new Date(localNow-1000).toISOString();
    });
    db.prepare('UPDATE cache SET value=?,fetched_at=? WHERE key=?').run(JSON.stringify({data}),localNow,'sports-slate:v1:NFL');
    db.prepare('UPDATE cache SET value=?,fetched_at=? WHERE key=?').run(
      'season,week,gameday,home_team,away_team\n2026,13,2026-12-06,CHI,SEA\n2026,13,2026-12-07,CHI,SEA\n',
      localNow,'provider:nflverse:game-schedule');
    const sunday=slatePicks(data.slice(0,8),'NFL','fanduel',localNow);
    assert.equal(sunday.length,8);
    const option=slateOptions(sunday,'NFL','fanduel',8)[0];
    const id=sportsPaperOptionId('NFL',option);
    const save=()=>saveSportsWager(db,'NFL','Safer',8,id,localNow,'fanduel','standard',undefined,'sunday');
    const saved=save();
    assert.equal(saved.created,true);
    assert.deepEqual(save(),{id:saved.id,created:false});
    assert.equal(sportsPaperHistory(db,'NFL').availableCents,99000);
  }finally{db.close();}
});

test('approved NBA/MMA stats share a durable daily allowance, default cache-only stays unchanged, and rechecks do not recharge settled tickets',async()=>{
  const old=process.env.PARLAY_CACHE_ONLY;
  process.env.PARLAY_CACHE_ONLY='1';
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    const finalByUrl=new Map<string,unknown>();
    for(const sport of ['NBA','MMA'] as const){
      const {data}=fixture(db,sport,-110,4);
      const options=slateOptions(slatePicks(data,sport,'fanduel',now),sport,'fanduel',4);
      for(const option of options){
        saveSportsWager(db,sport,option.label,4,sportsPaperOptionId(sport,option),now);
        for(const leg of option.legs){
          const event=data.find(row=>row.id===leg.event)!;
          const stats=sport==='MMA'?[{stat_type:'fight_winner',player_name:event.home_team,stat_value:1}]:
            [{stat_type:'points',player_name:leg.player,player_id:leg.playerId,stat_value:4}];
          finalByUrl.set(`/v1/sports/${SPORT_FEEDS[sport].key}/events/${event.id}/stats`,{...event,status:'final',stats});
        }
      }
    }
    let metered=0,publicCalls=0;
    const mock:typeof fetch=async(input,init)=>{
      const url=new URL(String(input));
      if(url.origin!=='https://api.prop-line.com'){publicCalls++;return new Response(null,{status:403});}
      assert.equal(new Headers(init?.headers).get('X-API-Key'),'fixture-only-key');
      assert.ok(finalByUrl.has(url.pathname));
      metered++;
      return Response.json(finalByUrl.get(url.pathname));
    };
    const finalAt=now+5*3600000;
    await gradeSportsWagers(db,mock,finalAt,'fixture-only-key','NBA','fanduel');
    await gradeSportsWagers(db,mock,finalAt,'fixture-only-key','MMA','fanduel');
    assert.equal(metered,0);
    const initialPublicCalls=publicCalls;
    // Simulate 80 already-used results slots, leaving 20 of the approved 100.
    db.prepare('INSERT INTO request_limits(bucket,window_start,used) VALUES(?,?,?)').run('paper:propline-final-stats',Math.floor(finalAt/86400_000)*86400_000,80);
    await gradeSportsWagers(db,mock,now+3600_000+1,'fixture-only-key','NBA','fanduel',true);
    assert.equal(metered,0);
    await gradeSportsWagers(db,mock,finalAt,'fixture-only-key','NBA','fanduel',true);
    assert.equal(metered,10);
    await gradeSportsWagers(db,mock,finalAt+1000,'fixture-only-key','NBA','fanduel',true);
    assert.equal(metered,16);
    reconcilePaperLedger(db,finalAt+1000);
    assert.ok(sportsPaperHistory(db,'NBA').wagers.every(w=>w.status==='win'));
    await gradeSportsWagers(db,mock,finalAt+2000,'fixture-only-key',undefined,undefined,true);
    assert.equal(metered,20);
    await gradeSportsWagers(db,mock,finalAt+3000,'fixture-only-key','MMA','fanduel',true);
    assert.equal(metered,20);
    assert.ok(sportsPaperHistory(db,'MMA').wagers.some(w=>!w.finalized));
    const nextDay=finalAt+86400_000;
    await gradeSportsWagers(db,mock,nextDay,'fixture-only-key',undefined,undefined,true);
    assert.equal(metered,30);
    await gradeSportsWagers(db,mock,nextDay+1000,'fixture-only-key','MMA','fanduel',true);
    assert.equal(metered,32);
    reconcilePaperLedger(db,nextDay+1000);
    assert.ok(sportsPaperHistory(db,'MMA').wagers.every(w=>w.status==='win'));
    const balance=sportsPaperHistory(db,'MMA').availableCents;
    await gradeSportsWagers(db,mock,nextDay+2000,'fixture-only-key',undefined,undefined,true);
    reconcilePaperLedger(db,nextDay+2000);
    assert.equal(metered,32);
    assert.equal(publicCalls,initialPublicCalls);
    assert.equal(sportsPaperHistory(db,'MMA').availableCents,balance);
  }finally{db.close();if(old===undefined)delete process.env.PARLAY_CACHE_ONLY;else process.env.PARLAY_CACHE_ONLY=old;}
});


test('missing PropLine results cannot starve never-checked events after retry TTL; deferred reasons are explicit',async()=>{
  const old=process.env.PARLAY_CACHE_ONLY;
  process.env.PARLAY_CACHE_ONLY='1';
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    const {data}=fixture(db,'NBA',-110,4);
    const options=slateOptions(slatePicks(data,'NBA','fanduel',now),'NBA','fanduel',4);
    for(const option of options)saveSportsWager(db,'NBA',option.label,4,sportsPaperOptionId('NBA',option),now);
    const calls:string[]=[];
    const mock:typeof fetch=async input=>{
      const url=new URL(String(input));
      assert.equal(url.origin,'https://api.prop-line.com');
      calls.push(url.pathname);
      return new Response(null,{status:404});
    };
    const finalAt=now+5*3600000;
    await gradeSportsWagers(db,mock,finalAt,'fixture-only-key','NBA','fanduel',true);
    assert.equal(calls.length,10);
    const reasons=sportsPaperHistory(db,'NBA').wagers.flatMap(w=>w.grades.map(g=>g.reason));
    assert.ok(reasons.includes('propline-no-final-returned'));
    assert.ok(reasons.includes('propline-results-deferred'));
    const first=new Set(calls);
    await gradeSportsWagers(db,mock,finalAt+3600_001,'fixture-only-key','NBA','fanduel',true);
    assert.equal(calls.length,20);
    assert.equal(calls.slice(10).filter(path=>!first.has(path)).length,6);
    assert.equal(new Set(calls).size,16);
    assert.ok(sportsPaperHistory(db,'NBA').wagers.every(w=>w.status==='pending'));
    reconcilePaperLedger(db,finalAt+3600_001);
    assert.equal(sportsPaperHistory(db,'NBA').availableCents,96000);
  }finally{db.close();if(old===undefined)delete process.env.PARLAY_CACHE_ONLY;else process.env.PARLAY_CACHE_ONLY=old;}
});


test('canonical PropLine IDs require verified request identity and preserve the saved event and result contract',()=>{
  const db=new Database(':memory:');
  try{
    db.exec(SCHEMA);
    for(const sport of ['NBA','MMA'] as const){
      const {data,option}=fixture(db,sport,-110,4);
      const leg=slatePicks(data,sport,'fanduel',now).find(p=>p.key===option.legs[0].key)!,event=data.find(e=>e.id===leg.event)!;
      const stats=sport==='MMA'?[{stat_type:'fight_winner',player_name:leg.home,stat_value:1}]:
        [{stat_type:'points',player_name:leg.player,player_id:leg.playerId,stat_value:4}];
      const body={...event,id:'98765',status:'final',stats};
      const evidence={requestedEventId:leg.event,canonicalEventId:'98765'};
      const grade=(result:unknown,identity=evidence,savedAt=now,pick=leg)=>gradeSportsLeg(pick,sport,result,'fanduel',undefined,savedAt,identity);
      assert.equal(gradeSportsLeg(leg,sport,body,'fanduel',undefined,now).reason,'result-event-id-mismatch');
      assert.equal(grade(body).hit,1);
      assert.equal(grade(body).resultGameId,leg.event);
      assert.equal(grade(body).resultDate,kickoff);
      assert.equal(grade(body).resolvedEventId,'98765');
      assert.equal(grade(body).identityMethod,'propline-canonical-stats-response');
      assert.equal(grade(body,{...evidence,requestedEventId:'different'}).status,'pending');
      assert.equal(grade(body,{...evidence,canonicalEventId:'98766'}).status,'pending');
      assert.equal(grade({...body,id:'invalid'},{...evidence,canonicalEventId:'invalid'}).status,'pending');
      assert.equal(grade({...body,status:'cancelled'}).status,'pending');
      assert.equal(grade({...body,status:'in_progress'}).status,'pending');
      assert.equal(grade({...body,sport_key:'other'}).status,'pending');
      assert.equal(grade({...body,home_team:leg.away,away_team:leg.home}).status,'pending');
      assert.equal(grade({...body,commence_time:'invalid'}).status,'pending');
      assert.equal(grade(body,evidence,Date.parse(kickoff)).status,'pending');
      assert.equal(grade(body,evidence,now,{...leg,observedAt:kickoff}).status,'pending');
      assert.equal(grade({...body,commence_time:new Date(Date.parse(kickoff)+86400_000).toISOString()}).status,'pending');
      const limit=sport==='NBA'?2:6;
      assert.equal(grade({...body,commence_time:new Date(Date.parse(kickoff)+(limit*3600_000)+1).toISOString()}).status,'pending');
      const retimed=new Date(Date.parse(kickoff)+30*60_000).toISOString();
      const changed=grade({...body,commence_time:retimed});
      assert.equal(changed.hit,1);
      assert.equal(changed.resolvedKickoff,retimed);
      assert.equal(changed.identityMethod,'propline-canonical-stats-response-same-day-retiming');
    }
  }finally{db.close();}
});

test('merged final NBA and MMA results settle on the approved stats path, cache exact request evidence and reconcile only once',async()=>{
  const old=process.env.PARLAY_CACHE_ONLY;
  process.env.PARLAY_CACHE_ONLY='1';
  try{
    for(const sport of ['NBA','MMA'] as const){
      const db=new Database(':memory:'),fresh=new Database(':memory:');
      try{
        db.exec(SCHEMA);fresh.exec(SCHEMA);
        const {data,id,option}=fixture(db,sport,-110,4);
        const saved=saveSportsWager(db,sport,'Safer',4,id,now);
        const savedLegs=(db.prepare('SELECT legs_json FROM paper_wagers WHERE id=?').get(saved.id) as {legs_json:string}).legs_json;
        const put=db.prepare('INSERT INTO cache(key,value,fetched_at) VALUES(?,?,?)');
        const finalByUrl=new Map<string,unknown>();
        const finalAt=now+5*3600_000;
        for(const leg of option.legs){
          const event=data.find(e=>e.id===leg.event)!;
          const stats=sport==='MMA'?[{stat_type:'fight_winner',player_name:leg.home,stat_value:1}]:
            [{stat_type:'points',player_name:leg.player,player_id:leg.playerId,stat_value:4}];
          const body={...event,id:String(Number(leg.event)+1000),status:'final',stats};
          finalByUrl.set('/v1/sports/'+SPORT_FEEDS[sport].key+'/events/'+leg.event+'/stats',body);
          // Legacy/copy-only result bodies do not establish alias provenance.
          put.run('sports-paper-stats:v1:'+sport+':'+leg.event,JSON.stringify(body),finalAt);
        }
        let calls=0;
        const mock:typeof fetch=async(input,init)=>{
          const url=new URL(String(input));
          assert.equal(url.origin,'https://api.prop-line.com');
          assert.equal(init?.redirect,'error');
          assert.equal(new Headers(init?.headers).get('X-API-Key'),'fixture-only-key');
          assert.ok(finalByUrl.has(url.pathname));
          calls++;
          return Response.json(finalByUrl.get(url.pathname));
        };
        await gradeSportsWagers(db,mock,finalAt,'fixture-only-key',sport,'fanduel',true);
        assert.equal(calls,0);
        assert.ok(sportsPaperHistory(db,sport).wagers[0].grades.every(g=>g.status==='pending'&&g.reason==='result-event-id-mismatch'));
        const refreshed=finalAt+6*3600_000;
        const check=await gradeSportsWagers(db,mock,refreshed,'fixture-only-key',sport,'fanduel',true);
        assert.equal(check.statsRequestsAttempted,4);
        assert.equal(calls,4);
        reconcilePaperLedger(db,refreshed);
        const history=sportsPaperHistory(db,sport);
        assert.equal(history.wagers[0].status,'win');
        assert.ok(history.wagers[0].grades.every((g,i)=>g.resultGameId===option.legs[i].event&&
          g.resolvedEventId===String(Number(option.legs[i].event)+1000)&&g.identityMethod==='propline-canonical-stats-response'));
        assert.equal((db.prepare('SELECT legs_json FROM paper_wagers WHERE id=?').get(saved.id) as {legs_json:string}).legs_json,savedLegs);
        await gradeSportsWagers(db,mock,refreshed+1000,'fixture-only-key',sport,'fanduel',true);
        reconcilePaperLedger(db,refreshed+1000);
        assert.equal(calls,4);
        assert.equal(sportsPaperHistory(db,sport).availableCents,history.availableCents);
        assert.equal((db.prepare("SELECT count(*) AS n FROM paper_ledger WHERE kind='settlement'").get() as {n:number}).n,1);

        // A distinct in-memory database containing the saved request cache may
        // settle without refetching; modifying the matching cached body breaks proof.
        const again=fixture(fresh,sport,-110,4);
        saveSportsWager(fresh,sport,'Safer',4,again.id,now);
        const cacheRows=db.prepare("SELECT key,value,fetched_at FROM cache WHERE key LIKE 'sports-paper-stats:v1:%'").all() as {key:string;value:string;fetched_at:number}[];
        assert.equal(cacheRows.length,8);
        const write=fresh.prepare('INSERT INTO cache(key,value,fetched_at) VALUES(?,?,?)');
        const victim='sports-paper-stats:v1:'+sport+':'+option.legs[0].event;
        for(const row of cacheRows)write.run(row.key,row.key===victim?row.value+' ':row.value,row.fetched_at);
        await gradeSportsWagers(fresh,mock,refreshed+1000,'fixture-only-key',sport,'fanduel',true);
        assert.equal(calls,4);
        const cachedGrades=sportsPaperHistory(fresh,sport).wagers[0].grades;
        assert.equal(cachedGrades[0].reason,'result-event-id-mismatch');
        assert.ok(cachedGrades.slice(1).every(g=>g.status==='settled'));
        assert.equal(sportsPaperHistory(fresh,sport).wagers[0].status,'pending');
      }finally{db.close();fresh.close();}
    }
  }finally{if(old===undefined)delete process.env.PARLAY_CACHE_ONLY;else process.env.PARLAY_CACHE_ONLY=old;}
});
