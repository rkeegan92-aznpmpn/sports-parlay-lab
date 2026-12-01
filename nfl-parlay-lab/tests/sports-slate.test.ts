import test from 'node:test';
import assert from 'node:assert/strict';
import { BOOKS, SPORT_FEEDS, slateOptions, slatePicks, type FeedSport } from '../src/lib/sports/slate.ts';

const now = Date.parse('2026-12-01T18:00:00Z');
const timestamp = new Date(now - 300_000).toISOString();
const market: Record<FeedSport, string> = { NFL: 'player_pass_yds', NBA: 'player_points', MLB: 'batter_hits', MMA: 'total_rounds' };

function fixture(sport: FeedSport) {
  return Array.from({length: 32}, (_, i) => ({
    id: i + 1, home_team: `Home ${i}`, away_team: `Away ${i}`,
    commence_time: new Date(now + 3600_000).toISOString(),
    bookmakers: BOOKS.map(book => ({ key: book, markets: [{
      key: market[sport], last_update: timestamp,
      outcomes: [{name: 'Over', description: sport === 'MMA' ? '' : `Athlete ${i}`, point: 2.5, price: book === 'prizepicks' ? 100 : -110}],
    }] })),
  }));
}

test('all four sports generate 4–8 picks across four disjoint options', () => {
  for (const sport of Object.keys(SPORT_FEEDS) as FeedSport[]) for (const book of BOOKS) {
    const picks = slatePicks(fixture(sport), sport, book, now);
    for (let count = 4; count <= 8; count++) {
      const options = slateOptions(picks, sport, book, count);
      assert.deepEqual(options.map(option => option.legs.length), Array(4).fill(count));
      assert.equal(new Set(options.flatMap(option => option.legs.map(pick => pick.key))).size, count * 4);
      assert.ok(options.every(option => book === 'fanduel'
        ? option.theoreticalDecimal! > 1
        : option.theoreticalDecimal === null && option.legs.every(pick => !('decimal' in pick))));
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
