// Hyperliquid: USDC perpetual futures read straight from its public API (POST /info, no key, CORS
// is open). Every bar the exchange answers is kept in a local cache (IndexedDB), so opening a chart
// again reads the disk first and only the bars that are missing (mainly the newest ones) go to it.
//
//  HYPERLIQUID  Hyperliquid perpetuals   "HYPERLIQUID:BTC"   (shown as BTC.P)
//
// Hyperliquid's candle endpoint takes an interval ("1m", "3m", "1h" … "1d"; it has no weekly or
// monthly ones) and a start/end in milliseconds, and answers at most 5,000 bars; weekly and monthly
// charts are built from the daily bars by timeframes.js, as for Bitstamp.

import { t } from './i18n.js';
import { apiUrl, dataMode } from './env.js';

const REST = 'https://api.hyperliquid.xyz/info';
const LIMIT = 1000; // bars per page the chart asks for (the exchange caps one answer at 5,000)
const REFRESH_MS = 3000; // the bar still being formed is fetched at most this often
const POLL_MS = 10000; // an open chart reads the newest candles again this often

const NAME = 'Hyperliquid';
const SECONDS = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '2h': 7200, '4h': 14400, '1d': 86400 };

// Some networks (China, offices) have no route to the exchange from the browser itself. The page's
// own server has the app's proxy setting, so once a direct call fails every later one goes through
// it instead of waiting for the same timeout again.
let viaServer = false;

async function hlPost(body) {
  let r = null;
  if (!viaServer) {
    try {
      r = await fetch(REST, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      r = null;
    }
    if ((!r || r.status === 403 || r.status === 451 || r.status === 408 || r.status >= 500) && (await dataMode()) === 'server') {
      viaServer = true;
    }
  }
  if (viaServer) {
    try {
      r = await fetch(apiUrl('api/hyperliquid'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      r = null;
    }
  }
  if (!r) throw Object.assign(new Error(t('feed.unreachable', { source: NAME })), { status: 0 });
  if (r.status === 403 || r.status === 451) throw Object.assign(new Error(t('feed.unreachable', { source: NAME })), { status: r.status });
  if (!r.ok) throw Object.assign(new Error(`Hyperliquid: HTTP ${r.status}`), { status: r.status });
  return r.json().catch(() => null);
}

// ---------------------------------------------------------------------------
// The exchange's instrument list and its current prices
// ---------------------------------------------------------------------------

// Coin names are case-sensitive (kPEPE, kBONK) and the app upper-cases tickers, so the metre of
// every coin comes from this list instead of from the ticker itself.
let metaCache = { at: 0, p: null };
function hlMeta() {
  if (metaCache.p && Date.now() - metaCache.at < 600000) return metaCache.p;
  metaCache = {
    at: Date.now(),
    p: hlPost({ type: 'meta' }).then((body) => {
      if (!Array.isArray(body?.universe)) throw Object.assign(new Error(t('feed.unreachable', { source: NAME })), { status: 0 });
      return body;
    }).catch((e) => { metaCache = { at: 0, p: null }; throw e; }),
  };
  return metaCache.p;
}

/** The coin's own name and decimals for a ticker in any case, or null. */
async function coinOf(ticker) {
  const meta = await hlMeta();
  const want = String(ticker).toUpperCase();
  return meta.universe.find((u) => String(u.name).toUpperCase() === want) || null;
}

/** The universe with mark, oracle and previous-day prices, for lists and the watchlist. */
let ctxCache = { at: 0, p: null };
function hlCtxs() {
  if (ctxCache.p && Date.now() - ctxCache.at < 5000) return ctxCache.p;
  ctxCache = {
    at: Date.now(),
    p: hlPost({ type: 'metaAndAssetCtxs' }).then((body) => {
      if (!Array.isArray(body) || !Array.isArray(body[0]?.universe) || !Array.isArray(body[1])) {
        throw Object.assign(new Error(t('feed.unreachable', { source: NAME })), { status: 0 });
      }
      return { universe: body[0].universe, ctxs: body[1] };
    }).catch((e) => { ctxCache = { at: 0, p: null }; throw e; }),
  };
  return ctxCache.p;
}

// ---------------------------------------------------------------------------
// Local bar cache: one record per coin and interval, { rows, from, to, at }
// ---------------------------------------------------------------------------

const DB_NAME = 'wickline-hyperliquid';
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

/** Every bar of [startSec, endSec] the exchange has, oldest first (it caps an answer, so keep asking). */
async function fetchRange(coin, interval, step, startSec, endSec) {
  const out = [];
  let from = startSec;
  for (let guard = 0; guard < 60 && from <= endSec; guard++) {
    const to = Math.min(endSec, from + (LIMIT - 1) * step);
    const list = await hlPost({ type: 'candleSnapshot', req: { coin, interval, startTime: from * 1000, endTime: to * 1000 } });
    if (!Array.isArray(list)) break; // an unknown coin answers null
    for (const k of list) {
      out.push({ time: Math.floor(Number(k.t) / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
    }
    if (list.length < LIMIT) break; // the end of what it has for this range
    const last = Math.floor(Number(list[list.length - 1].t) / 1000);
    if (!(last >= from)) break; // no progress: stop rather than loop
    from = last + step;
  }
  return out;
}

/**
 * The bars of [startSec, endSec], from the local cache where it has them and from the exchange for
 * the rest. A fetch that fails leaves the cache as it was: a chart never shows a half-filled window.
 */
async function barsBetween(coin, interval, step, startSec, endSec) {
  const key = `${coin}:${interval}`;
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
    for (const [a, b] of spans) if (a <= b) got.push(...(await fetchRange(coin, interval, step, a, b)));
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
async function candles(src, ticker, interval, endMs) {
  const step = SECONDS[interval];
  if (!step) throw new Error('Hyperliquid: bad interval');
  const coin = await coinOf(ticker);
  if (!coin) throw Object.assign(new Error(t('feed.noSymbol', { symbol: ticker, source: NAME })), { status: 404 });
  const end = endMs == null ? Math.floor(Date.now() / 1000) : Math.floor(endMs / 1000);
  // The exchange's bars start on multiples of the interval, so the window is aligned to them: a
  // full page stays a full page whatever the second the chart happened to ask at.
  const aligned = Math.floor(end / step) * step;
  const start = aligned - (LIMIT - 1) * step;
  const rows = await barsBetween(coin.name, interval, step, start, aligned);
  return { rows, more: rows.length >= LIMIT };
}

/** A tick size from the price and the coin's decimals: 100000 -> "0.1", 60.5 -> "0.01". */
function tickOf(price, szDecimals) {
  const sig = price > 0 ? Math.max(0, 5 - Math.floor(Math.log10(price))) : 2;
  const d = Math.max(0, Math.min(sig, 6 - (Number(szDecimals) || 0), 8));
  return d > 0 ? `0.${'0'.repeat(d - 1)}1` : '1';
}

async function info(src, ticker) {
  const [coin, market] = await Promise.all([coinOf(ticker), hlCtxs().catch(() => null)]);
  if (!coin) throw Object.assign(new Error(t('feed.noSymbol', { symbol: ticker, source: NAME })), { status: 404 });
  const i = market ? market.universe.findIndex((u) => u.name === coin.name) : -1;
  const price = i >= 0 ? +(market.ctxs[i]?.markPx || market.ctxs[i]?.oraclePx) : NaN;
  return { base: coin.name, quote: 'USDC', tick: tickOf(price, coin.szDecimals), size: 1 };
}

// ---------------------------------------------------------------------------
// The chart's live part: the exchange's public socket is optional here, so the newest candles are
// simply read again; every bar it has closed arrives within a few seconds.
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

/** Every listed perpetual with its mark price, 24h change and 24h turnover (for ranking). */
export async function hyperliquidMarket() {
  const { universe, ctxs } = await hlCtxs();
  const out = [];
  for (let i = 0; i < universe.length; i++) {
    const u = universe[i];
    if (u.isDelisted) continue;
    const c = ctxs[i] || {};
    const last = +(c.markPx ?? c.oraclePx);
    const prev = +c.prevDayPx;
    out.push({
      ticker: u.name,
      base: u.name,
      quote: 'USDC',
      price: Number.isFinite(last) ? last : null,
      change: prev > 0 && Number.isFinite(last) ? ((last - prev) / prev) * 100 : null,
      rank: +c.dayNtlVlm || 0,
    });
  }
  return out;
}

/** Watches last price and 24h change of some HYPERLIQUID tickers (REST; no socket needed). */
function pollQuotes(stream, src, tickers, gen) {
  const step = async () => {
    if (gen !== stream.gen) return;
    try {
      const { universe, ctxs } = await hlCtxs();
      const at = new Map(universe.map((u, i) => [String(u.name).toUpperCase(), ctxs[i] || {}]));
      for (const tk of tickers) {
        const c = at.get(String(tk).toUpperCase()) || {};
        const last = +(c.markPx ?? c.oraclePx);
        const prev = +c.prevDayPx;
        if (Number.isFinite(last) && last > 0) stream.emit(`${src}:${tk}`, last, prev > 0 ? prev : null);
      }
    } catch { /* keeps trying */ }
    if (gen === stream.gen) stream.timers.push(setTimeout(step, 15000));
  };
  step();
}

export const HYPERLIQUID_ADAPTER = { plan: 'hyperliquid', limit: LIMIT, candles, info, subscribeFeed, pollQuotes };

// Test hook: forget the memory copies (the disk cache stays).
export const _resetHyperliquidMemory = () => {
  mem.clear();
  metaCache = { at: 0, p: null };
  ctxCache = { at: 0, p: null };
  viaServer = false;
};
