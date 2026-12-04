// Bitstamp: spot pairs read straight from Bitstamp's own public API (no key, CORS is open).
// Every bar the exchange answers is kept in a local cache (IndexedDB), so opening a chart again
// reads the disk first and only the bars that are missing (mainly the newest ones) go to Bitstamp.
//
//  BITSTAMP  Bitstamp spot   "BITSTAMP:BTCUSD"
//
// Bitstamp's candlestick endpoint takes a step in seconds (60 … 86400) and a start/end in seconds;
// weekly and monthly charts are built from the daily bars by timeframes.js, as for Binance.

import { t } from './i18n.js';
import { apiUrl, dataMode } from './env.js';

const REST = 'https://www.bitstamp.net/api/v2';
const LIMIT = 1000; // bars per page the chart asks for
const REFRESH_MS = 3000; // the bar still being formed is fetched at most this often
const POLL_MS = 10000; // an open chart reads the newest candles again this often

const NAME = 'Bitstamp';

const pairOf = (ticker) => String(ticker).toLowerCase().replace(/[^a-z0-9]/g, '');
// /markets/ and /ticker/ answer a bare array; keep the wrapper in mind too.
const listOf = (body) => (Array.isArray(body) ? body : body?.value || []);

// Some networks (China, offices) have no route to the exchange from the browser itself. The page's
// own server has the app's proxy setting, so once a direct call fails every later one goes through
// it instead of waiting for the same timeout again.
let viaServer = false;

async function bsGet(path) {
  let r = null;
  if (!viaServer) {
    try {
      r = await fetch(REST + path, { signal: AbortSignal.timeout(8000) });
    } catch {
      r = null;
    }
    if ((!r || r.status === 403 || r.status === 451 || r.status === 408 || r.status >= 500) && (await dataMode()) === 'server') {
      viaServer = true;
    }
  }
  if (viaServer) {
    try {
      r = await fetch(apiUrl(`api/bitstamp${path}`), { signal: AbortSignal.timeout(20000) });
    } catch {
      r = null;
    }
  }
  if (!r) throw Object.assign(new Error(t('feed.unreachable', { source: NAME })), { status: 0 });
  if (r.status === 403 || r.status === 451) throw Object.assign(new Error(t('feed.unreachable', { source: NAME })), { status: r.status });
  if (!r.ok) throw Object.assign(new Error(`Bitstamp: HTTP ${r.status}`), { status: r.status });
  const body = await r.json().catch(() => null);
  // Bitstamp says 200 with { status: 'error', reason: { … } } for a bad pair.
  if (body && (body.status === 'error' || body.error)) {
    const reason = body.reason?.__all__?.[0] || body.reason?.pair?.[0] || body.reason || body.error;
    throw Object.assign(new Error(String(reason)), { status: 400 });
  }
  return body;
}

// ---------------------------------------------------------------------------
// Local bar cache: one record per pair and step, { rows, from, to, at }
// ---------------------------------------------------------------------------

const DB_NAME = 'wickline-bitstamp';
const DB_STORE = 'ohlc';
const mem = new Map(); // key -> record, so a chart scrolls back without touching the disk again
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { try { req.result.createObjectStore(DB_STORE); } catch { /* already there */ } };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function dbGet(key) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function dbPut(key, value) {
  openDb().then((db) => {
    if (!db) return;
    try { db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).put(value, key); } catch { /* storage full: the memory copy still works */ }
  }).catch(() => {});
}

async function recordOf(key) {
  if (mem.has(key)) return mem.get(key);
  const rec = (await dbGet(key)) || { rows: [], from: null, to: null, at: 0 };
  mem.set(key, rec);
  return rec;
}

// ---------------------------------------------------------------------------
// The exchange's candles
// ---------------------------------------------------------------------------

/** Every bar of [startSec, endSec] Bitstamp has, oldest first (it caps a page, so keep asking). */
async function fetchRange(pair, step, startSec, endSec) {
  const out = [];
  let from = startSec;
  for (let guard = 0; guard < 40; guard++) {
    const body = await bsGet(`/ohlc/${pair}/?step=${step}&limit=${LIMIT}&start=${from}&end=${endSec}`);
    const list = body?.data?.ohlc || [];
    for (const k of list) {
      out.push({ time: Number(k.timestamp), open: +k.open, high: +k.high, low: +k.low, close: +k.close, volume: +k.volume });
    }
    if (list.length < LIMIT) break; // the end of what it has for this range
    const last = Number(list[list.length - 1].timestamp);
    if (!(last >= from)) break; // no progress: stop rather than loop
    from = last + step;
    if (from > endSec) break;
  }
  return out;
}

/**
 * The bars of [startSec, endSec], from the local cache where it has them and from Bitstamp for the
 * rest. A fetch that fails leaves the cache as it was: a chart never shows a half-filled window.
 */
async function barsBetween(pair, step, startSec, endSec) {
  const key = `${pair}:${step}`;
  const rec = await recordOf(key);
  const now = Math.floor(Date.now() / 1000);
  const has = rec.rows.length > 0;
  const spans = [];
  if (!has) {
    spans.push([startSec, endSec]);
  } else {
    if (startSec < rec.from) spans.push([startSec, Math.min(rec.from - step, endSec)]); // scrolling back
    const live = endSec >= now - step; // the window still holds the bar being formed
    if (endSec > rec.to || (live && Date.now() - rec.at > REFRESH_MS)) spans.push([Math.max(startSec, rec.to), endSec]);
  }
  if (spans.length) {
    const got = [];
    for (const [a, b] of spans) if (a <= b) got.push(...(await fetchRange(pair, step, a, b)));
    const byTime = new Map(rec.rows.map((r) => [r.time, r]));
    for (const r of got) byTime.set(r.time, r);
    rec.rows = [...byTime.values()].sort((x, y) => x.time - y.time);
    rec.from = rec.rows[0]?.time ?? null;
    rec.to = rec.rows[rec.rows.length - 1]?.time ?? null;
    rec.at = Date.now();
    dbPut(key, { rows: rec.rows, from: rec.from, to: rec.to, at: rec.at });
  }
  return rec.rows.filter((r) => r.time >= startSec && r.time <= endSec);
}

/** One page of candles ending at endMs (or now), oldest first, and whether older ones exist. */
async function candles(src, ticker, step, endMs) {
  const sec = Number(step);
  if (!Number.isFinite(sec) || sec <= 0) throw new Error('Bitstamp: bad interval');
  const end = endMs == null ? Math.floor(Date.now() / 1000) : Math.floor(endMs / 1000);
  // Bitstamp's bars start on multiples of the step, so the window is aligned to them: a full page
  // stays a full page whatever the second the chart happened to ask at.
  const aligned = Math.floor(end / sec) * sec;
  const start = aligned - (LIMIT - 1) * sec;
  const rows = await barsBetween(pairOf(ticker), sec, start, aligned);
  return { rows, more: rows.length >= LIMIT };
}

/** A tick size from the pair's price decimals: 2 -> "0.01". */
const tickOf = (d) => (d > 0 ? `0.${'0'.repeat(d - 1)}1` : '1');

async function info(src, ticker) {
  const pair = pairOf(ticker);
  const list = listOf(await bsGet('/markets/')).filter((x) => x.market_type === 'SPOT');
  const m = list.find((x) => String(x.market_symbol || '').toLowerCase() === pair)
    || list.find((x) => String(x.name || '').replace('/', '').toLowerCase() === pair);
  if (!m) throw Object.assign(new Error(t('feed.noSymbol', { symbol: ticker, source: NAME })), { status: 404 });
  return { base: m.base_currency, quote: m.counter_currency, tick: tickOf(m.counter_decimals), size: 1 };
}

// ---------------------------------------------------------------------------
// The chart's live part: Bitstamp's public sockets are optional here, so the newest candles are
// simply read again; every bar the exchange has closed arrives within a few seconds.
// ---------------------------------------------------------------------------

function subscribeFeed(feed, { bars, status }) {
  status('live');
  const poll = async () => {
    if (feed.closed) return;
    try {
      const page = await candles(feed.src, feed.ticker, feed.interval, null);
      if (!feed.closed && page.rows.length) bars(feed.toChart(page.rows));
    } catch { /* keeps polling */ }
    if (!feed.closed) feed.timer = setTimeout(poll, POLL_MS);
  };
  feed.timer = setTimeout(poll, POLL_MS);
}

// ---------------------------------------------------------------------------
// Whole market: the Markets panel, symbol search and watchlist snapshots
// ---------------------------------------------------------------------------

/** Every traded pair with its last price, 24h change and 24h turnover (for ranking). */
export async function bitstampMarket() {
  const [body, tickers] = await Promise.all([bsGet('/markets/'), bsGet('/ticker/')]);
  const byPair = new Map(listOf(tickers).map((x) => [x.pair, x]));
  const out = [];
  for (const m of listOf(body)) {
    if (m.trading !== 'Enabled' || m.market_type !== 'SPOT') continue;
    const base = m.base_currency;
    const quote = m.counter_currency;
    if (!base || !quote) continue;
    const q = byPair.get(`${base}/${quote}`) || {};
    const last = +q.last;
    const open = +q.open_24;
    const volume = +q.volume;
    out.push({
      ticker: String(m.market_symbol || `${base}${quote}`).toUpperCase(),
      base,
      quote,
      price: Number.isFinite(last) && last > 0 ? last : null,
      change: Number.isFinite(last) && Number.isFinite(open) && open > 0 ? ((last - open) / open) * 100 : null,
      rank: Number.isFinite(last) && Number.isFinite(volume) ? volume * last : 0,
    });
  }
  return out;
}

// Bitstamp's ticker feed names a pair "BTC/USD"; its markets list is what turns a ticker into one.
let names = { at: 0, map: null };
async function pairNames() {
  if (names.map && Date.now() - names.at < 600000) return names.map;
  const map = new Map();
  for (const m of listOf(await bsGet('/markets/'))) {
    if (!m.market_symbol) continue;
    map.set(String(m.market_symbol).toUpperCase(), `${m.base_currency}/${m.counter_currency}`);
  }
  names = { at: Date.now(), map };
  return map;
}

/** Watches last price and 24h change of some BITSTAMP tickers (REST; no socket needed). */
function pollQuotes(stream, src, tickers, gen) {
  const step = async () => {
    if (gen !== stream.gen) return;
    try {
      const [map, all] = await Promise.all([pairNames(), bsGet('/ticker/')]);
      const byPair = new Map(listOf(all).map((x) => [x.pair, x]));
      for (const tk of tickers) {
        const q = byPair.get(map.get(String(tk).toUpperCase()) || '');
        const last = q ? +q.last : NaN;
        const open = q ? +q.open_24 : NaN;
        if (Number.isFinite(last) && last > 0) stream.emit(`${src}:${tk}`, last, Number.isFinite(open) && open > 0 ? open : null);
      }
    } catch { /* keeps trying */ }
    if (gen === stream.gen) stream.timers.push(setTimeout(step, 15000));
  };
  step();
}

export const BITSTAMP_ADAPTER = { plan: 'bitstamp', limit: LIMIT, candles, info, subscribeFeed, pollQuotes };

// Test hook: forget the memory copies (the disk cache stays).
export const _resetBitstampMemory = () => { mem.clear(); names = { at: 0, map: null }; viaServer = false; };
