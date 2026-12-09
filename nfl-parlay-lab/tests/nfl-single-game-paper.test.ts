import test from 'node:test';
import assert from 'node:assert/strict';
import {slateOptions,type Pick} from '../src/lib/sports/slate.ts';

function fixture(n:number,event='tnf'):Pick[]{
  return Array.from({length:n},(_,i)=>({
    key:event+':'+i,event,sportKey:'football_nfl',matchup:'Away vs Home',
    player:'Fixture athlete '+i,market:'player_pass_yds',side:'Over',line:100,
    decimal:2,odds:100,kickoff:'2026-12-11T01:15:00Z',home:'Home',away:'Away',
    playerId:'fixture-'+i,observedAt:'2026-12-09T20:00:00Z'
  }));
}
test('single NFL game can generate 4–8 paper picks with no repeated athletes across complete tickets',()=>{
  for(const count of [4,5,6,7,8]){
    const tickets=slateOptions(fixture(32),'NFL','fanduel',count);
    const complete=tickets.filter(t=>t.legs.length===count);
    assert.ok(complete.length>=2);
    const legs=complete.flatMap(t=>t.legs);
    assert.equal(new Set(legs.map(p=>p.player)).size,legs.length);
    assert.ok(legs.every(p=>p.event==='tnf'));
  }
});
test('single NFL game with insufficient distinct athletes does not fabricate a complete ticket',()=>{
  const picks=fixture(3);
  assert.ok(slateOptions(picks,'NFL','fanduel',6).every(t=>t.legs.length===0));
});
