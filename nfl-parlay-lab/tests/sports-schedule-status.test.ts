import assert from 'node:assert/strict';
import test from 'node:test';
import {loadSportsScheduleStatus} from '../src/server/sportsScheduleStatus.ts';

const now=Date.parse('2026-12-03T19:00:00Z');
test('schedule evidence distinguishes MLB offseason, upcoming events and a missing public schedule without odds credentials',async()=>{
  const fixture:typeof fetch=async(input,init)=>{
    const url=new URL(String(input));
    assert.equal(init?.headers,undefined);
    if(url.hostname==='statsapi.mlb.com')return Response.json({seasons:[{seasonStartDate:'2026-02-20',seasonEndDate:'2026-10-28'}]});
    if(url.pathname.includes('basketball/nba'))return Response.json({events:[{date:'2026-12-04T19:00:00Z',status:{type:{state:'pre'}}}]});
    if(url.pathname.includes('mma/ufc'))return Response.json({events:[]});
    throw new Error('Unexpected schedule URL');
  };
  assert.deepEqual(await loadSportsScheduleStatus('MLB',fixture,now),{state:'offseason'});
  assert.deepEqual(await loadSportsScheduleStatus('NBA',fixture,now),{state:'upcoming',count:1,window:'day'});
  assert.deepEqual(await loadSportsScheduleStatus('MMA',fixture,now),{state:'no-upcoming',count:0,window:'fortnight'});
  assert.deepEqual(await loadSportsScheduleStatus('MMA',async()=>new Response(null,{status:503}),now),{state:'unavailable'});
});
