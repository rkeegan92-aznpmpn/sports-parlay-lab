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

test('league schedules remain available when ESPN rejects the host',async()=>{
  const evening=Date.parse('2026-12-04T00:00:00Z');
  const game={cardType:'game',cardData:{gameId:'0022600338',leagueId:'00',gameStatus:1,gameTimeUtc:'2026-12-04T01:00:00Z'}};
  const page={hasError:false,selectedDate:'2026-12-03',gameCardFeed:{modules:[{cards:[game,game]}]}};
  const ufcStart=Date.parse('2026-12-05T15:00:00Z')/1000;
  const fixture:typeof fetch=async(input,init)=>{
    const url=new URL(String(input));
    assert.equal(init?.headers,undefined);
    assert.equal(init?.redirect,'error');
    if(url.hostname==='site.api.espn.com')return new Response(null,{status:403});
    if(url.hostname==='www.nba.com'){
      assert.equal(url.searchParams.get('date'),'2026-12-03');
      return new Response(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({props:{pageProps:page}})}</script>`);
    }
    assert.equal(url.hostname,'www.ufc.com');
    return new Response(`<div class="c-card-event--result__date tz-change-data" data-prelims-card-timestamp="${ufcStart}" data-main-card-timestamp="${ufcStart+10800}">`);
  };
  assert.deepEqual(await loadSportsScheduleStatus('NBA',fixture,evening),{state:'upcoming',count:1,window:'day'});
  assert.deepEqual(await loadSportsScheduleStatus('MMA',fixture,evening),{state:'upcoming',count:1,window:'fortnight'});
  assert.deepEqual(await loadSportsScheduleStatus('MMA',fixture,(ufcStart+1)*1000),{state:'no-upcoming',count:0,window:'fortnight'});
});
