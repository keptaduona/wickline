// Quick ranges for the footer: the start of each range and the timeframe it is read on.
// Run: node test/chart-range.test.mjs
import assert from 'node:assert/strict';
import { RANGES, RANGE_TF, rangeStart } from '../public/js/chart-range.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

const DAY = 86400;
const now = Date.UTC(2026, 11, 9, 14, 30) / 1000; // 9 Dec 2026

ok('the range buttons go from one day to everything', () => {
  assert.deepEqual(RANGES, ['1D', '7D', '1M', '3M', 'YTD', '1Y', '5Y', 'ALL']);
});

ok('fixed spans count back from now', () => {
  assert.equal(rangeStart('1D', now), now - DAY);
  assert.equal(rangeStart('7D', now), now - 7 * DAY);
  assert.equal(rangeStart('1M', now), now - 30 * DAY);
  assert.equal(rangeStart('1Y', now), now - 365 * DAY);
  assert.equal(rangeStart('5Y', now), now - 5 * 365 * DAY);
});

ok('YTD starts at 1 January of the current year', () => {
  assert.equal(rangeStart('YTD', now), Date.UTC(2026, 0, 1) / 1000);
  assert.equal(rangeStart('YTD', Date.UTC(2027, 0, 1) / 1000), Date.UTC(2027, 0, 1) / 1000, 'on 1 January: the same instant');
});

ok('ALL has no start: everything loaded', () => {
  assert.equal(rangeStart('ALL', now), null);
});

ok('an unknown range falls back to one day', () => {
  assert.equal(rangeStart('nope', now), now - DAY);
});

ok('each range is read on a timeframe that fits it', () => {
  assert.equal(RANGE_TF['1D'], '1m');
  assert.equal(RANGE_TF['7D'], '5m');
  assert.equal(RANGE_TF['1M'], '30m');
  assert.equal(RANGE_TF['3M'], '1D');
  assert.equal(RANGE_TF.YTD, '1D');
  assert.equal(RANGE_TF['1Y'], '1D');
  assert.equal(RANGE_TF['5Y'], '1W');
  assert.equal(RANGE_TF.ALL, '1W');
  for (const id of RANGES) assert.ok(RANGE_TF[id], `${id} has a timeframe`);
});

console.log(`chart-range: ${n} checks passed`);
