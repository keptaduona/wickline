// The market browser's built-in groups (public/js/markets.js), no network.
// Run: node test/markets.test.mjs
import assert from 'node:assert/strict';
import { MARKET_GROUPS } from '../public/js/markets.js';

let failed = 0;
const test = (name, fn) => {
  try { fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.stack}`); }
};

const crypto = MARKET_GROUPS.find((g) => g.id === 'crypto');

test('the Binance crypto group lists each pair once', () => {
  const syms = crypto.items.map((i) => i.full);
  assert.equal(new Set(syms).size, syms.length);
  for (const s of syms) assert.match(s, /^BINANCE:[A-Z0-9]+$/);
});

test('the Binance crypto group has Bitcoin and Nano (XNO)', () => {
  assert.deepEqual(crypto.items.find((i) => i.full === 'BINANCE:BTCUSDT'), { full: 'BINANCE:BTCUSDT', name: 'Bitcoin' });
  assert.deepEqual(crypto.items.find((i) => i.full === 'BINANCE:XNOUSDT'), { full: 'BINANCE:XNOUSDT', name: 'Nano' });
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
