// Price-scale guide lines: which line each option draws and when it can't be known.
// Run: node test/scale-lines.test.mjs
import assert from 'node:assert/strict';
import { scaleLines } from '../public/js/scale-lines.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

const DAY = 86400;
const day0 = Date.UTC(2026, 11, 7) / 1000; // Mon 7 Dec 2026, 00:00
// Three days of hourly-ish bars: day 0 closes 105, day 1 closes 102, day 2 (today) runs to 110.
const bars = [
  { time: day0, open: 100, high: 106, low: 99, close: 105 },
  { time: day0 + 3600, open: 105, high: 107, low: 104, close: 105 },
  { time: day0 + DAY, open: 103, high: 104, low: 100, close: 102 },
  { time: day0 + DAY + 3600, open: 102, high: 103, low: 101, close: 102 },
  { time: day0 + 2 * DAY, open: 104, high: 109, low: 103, close: 108 },
  { time: day0 + 2 * DAY + 3600, open: 108, high: 110, low: 107, close: 109 },
];

ok('no bars, no lines', () => {
  assert.deepEqual(scaleLines([], { prevClose: true, dayHL: true, week52: true }), []);
  assert.deepEqual(scaleLines(null), []);
});

ok('previous close is the last close of an earlier day', () => {
  assert.deepEqual(scaleLines(bars, { prevClose: true }), [{ key: 'prevClose', price: 102, title: 'PC' }]);
});

ok('on daily bars previous close is the previous bar', () => {
  const daily = [
    { time: day0, open: 100, high: 106, low: 99, close: 105 },
    { time: day0 + DAY, open: 103, high: 104, low: 100, close: 102 },
    { time: day0 + 2 * DAY, open: 104, high: 109, low: 103, close: 108 },
  ];
  assert.equal(scaleLines(daily, { prevClose: true })[0].price, 102);
});

ok('day high and low come from the last day only', () => {
  assert.deepEqual(scaleLines(bars, { dayHL: true }), [
    { key: 'dayHigh', price: 110, title: 'H' },
    { key: 'dayLow', price: 103, title: 'L' },
  ]);
});

ok('each option adds only its own lines', () => {
  assert.deepEqual(scaleLines(bars).map((l) => l.key), []);
  assert.deepEqual(scaleLines(bars, { prevClose: true, dayHL: true }).map((l) => l.key), ['prevClose', 'dayHigh', 'dayLow']);
});

console.log(`scale-lines: ${n} checks passed`);
