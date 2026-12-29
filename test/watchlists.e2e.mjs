// Watchlist checks in real Electron windows (#58 #56 #55 #91 #92): arrow keys in the watchlist and Markets,
// pasting a list of symbols, several named lists with the old list migrated, the % change sort, and
// the Change column with its own sort. A second process checks that the lists and the shown list
// survive a restart. Run: npm run test:e2e:watchlists. Symbol search and Yahoo quotes are answered
// by a stub; no live market data is used.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(import.meta.url);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!process.versions.electron) {
  const { createRequire } = await import('node:module');
  const { spawn } = await import('node:child_process');
  const { startServer } = await import('../server.mjs');
  const electron = createRequire(import.meta.url)('electron');
  const profile = mkdtempSync(path.join(os.tmpdir(), 'wickline-watchlists-'));
  const { server, port } = await startServer({ port: 0, host: '127.0.0.1' });
  try {
    for (const phase of ['exercise', 'restore']) {
      const code = await new Promise((resolve, reject) => {
        const child = spawn(electron, [file, phase], {
          windowsHide: true, stdio: 'inherit',
          env: { ...process.env, WICKLINE_WL_PROFILE: profile, WICKLINE_WL_ORIGIN: `http://127.0.0.1:${port}` },
        });
        const timer = setTimeout(() => { child.kill(); reject(new Error(`${phase} timed out`)); }, 120000);
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('exit', (code) => { clearTimeout(timer); resolve(code); });
      });
      assert.equal(code, 0, `${phase} failed`);
    }
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    server.closeAllConnections();
    server.close();
  }
} else {
  const { app, BrowserWindow, session, clipboard } = await import('electron');
  app.setPath('userData', process.env.WICKLINE_WL_PROFILE);
  app.commandLine.appendSwitch('lang', 'en-US');
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const origin = process.env.WICKLINE_WL_ORIGIN;
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const u = new URL(details.url);
      callback({ cancel: u.origin !== origin || (u.pathname.startsWith('/api/') && u.pathname !== '/api/health') });
    });
    let failed = 0, passed = 0;
    const check = (name, ok, detail = '') => {
      if (ok) passed++; else failed++;
      console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
    };
    const win = new BrowserWindow({ width: 1400, height: 900, show: false, webPreferences: { backgroundThrottling: false } });
    const run = (code) => win.webContents.executeJavaScript(code);
    const until = async (code, ms = 3000) => {
      for (let t = 0; t < ms; t += 30) { if (await run(code)) return true; await wait(30); }
      return false;
    };
    // Symbol search and Yahoo quotes answer from fixed tables; native popups are counted (there must be none).
    // Quotes: [price, previous close, decimals]. By change AAPL > NVDA > MSFT, by % NVDA > AAPL > MSFT.
    const STUB = `(() => {
      const names = { AAPL: 'Apple Inc.', MSFT: 'Microsoft', TSLA: 'Tesla', NVDA: 'NVIDIA', AMD: 'Advanced Micro Devices' };
      const quotes = { AAPL: [200, 195, 2], MSFT: [400, 410, 2], NVDA: [100, 97, 2], TSLA: [250.1234, 250, 4], IBM: [220, 220.004, 2], AMD: [120, 118, 2] };
      const real = window.fetch;
      window.fetch = (u, o) => {
        const qm = /api\\/yahoo\\/quotes\\?symbols=([^&]*)/.exec(String(u?.url ?? u));
        if (qm) {
          const rows = decodeURIComponent(qm[1]).split(',').filter((s) => quotes[s]).map((s) => {
            const [price, prevClose, precision] = quotes[s];
            return { symbol: s, name: names[s] || s, price, prevClose, change: ((price - prevClose) / prevClose) * 100, precision };
          });
          return Promise.resolve(new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
        const m = /api\\/yahoo\\/search\\?q=([^&]*)/.exec(String(u?.url ?? u));
        if (!m) return real(u, o);
        const q = decodeURIComponent(m[1]).toUpperCase();
        const row = (symbol, name) => ({ symbol, name, exchange: 'NMS', type: 'Equity', quoteType: 'EQUITY' });
        const rows = q === 'FOO' ? [row('FOOD', 'Foodstuff')] : names[q] ? [row(q, names[q])] : [];
        return Promise.resolve(new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } }));
      };
      window.__native = 0;
      window.alert = window.confirm = window.prompt = () => { window.__native++; };
    })()`;
    let page = 0;
    const open = async () => {
      await win.loadURL(`${origin}/?e2e&page=${++page}#s=YAHOO:SPY&tf=1D`);
      if (!await until(`!!window.__wickline?.views().length && !!document.querySelector('#wl-list option')`, 6000)) throw new Error('The app did not initialize');
      await run(STUB);
    };
    const saved = (key) => run(`JSON.parse(localStorage.getItem('wickline.${key}'))`);
    const symbol = () => run(`window.__wickline.views()[0].state.symbol`);
    const rowSyms = () => run(`[...document.querySelectorAll('#wl-rows .wl-row')].map((r) => r.dataset.sym)`);
    const options = () => run(`[...document.querySelectorAll('#wl-list option')].map((o) => o.textContent)`);
    const toastText = () => run(`document.querySelector('#toast').hidden ? '' : document.querySelector('#toast').textContent`);
    const mouse = (type, x, y) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    const drag = async (x0, y0, x1, y1) => {
      win.webContents.focus();
      const send = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
      send('mouseMove', x0, y0); await wait(40);
      send('mouseDown', x0, y0); await wait(40);
      for (let k = 1; k <= 5; k++) {
        send('mouseMove', x0 + ((x1 - x0) * k) / 5, y0 + ((y1 - y0) * k) / 5, { modifiers: ['leftButtonDown'] });
        await wait(20);
      }
      send('mouseUp', x1, y1); await wait(140);
    };
    // A drag whose pointer follows the given points, e.g. leaving the header band entirely.
    const dragVia = async (x0, y0, points) => {
      win.webContents.focus();
      const send = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
      send('mouseMove', x0, y0); await wait(40);
      send('mouseDown', x0, y0); await wait(40);
      for (const [x, y] of points) { send('mouseMove', x, y, { modifiers: ['leftButtonDown'] }); await wait(35); }
      const [x, y] = points.at(-1);
      send('mouseUp', x, y); await wait(140);
    };
    const boxOf = (selector) => run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const click = async (selector) => {
      const p = await run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 30), y: r.y + r.height / 2 }; })()`);
      win.webContents.focus();
      mouse('mouseDown', p.x, p.y); mouse('mouseUp', p.x, p.y);
      await wait(80);
    };
    const key = async (keyCode, times = 1) => {
      win.webContents.focus();
      for (let i = 0; i < times; i++) for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode });
      await wait(80);
    };
    const pickList = (id) => run(`(() => { const s = document.querySelector('#wl-list'); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const nameList = async (name) => {
      await until(`!document.querySelector('#wl-list-name').hidden && document.activeElement === document.querySelector('#wl-list-name')`);
      await run(`document.querySelector('#wl-list-name').select()`);
      win.webContents.insertText(name);
      await key('Enter');
    };
    const pasteInto = async (text) => {
      await click('#wl-add');
      await until(`!document.querySelector('#search-modal').hidden`);
      clipboard.writeText(text);
      win.webContents.paste();
    };
    const LEGACY = ['YAHOO:AAPL', 'YAHOO:MSFT', 'YAHOO:NVDA', '§Crypto', 'BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', '§Old', 'YAHOO:IBM'];
    try {
      await open();
      if (process.argv.at(-1) === 'restore') {
        check('a restart keeps every list and the shown one', JSON.stringify(await options()) === '["Main","Tech"]'
          && await run(`document.querySelector('#wl-list').value`) === 'wl2'
          && JSON.stringify(await rowSyms()) === '["YAHOO:NVDA","YAHOO:AMD"]');
        // #92: the custom column widths and order survive the restart too.
        const cols = await saved('watchlistColumns');
        const weHave = await run(`(() => {
          const heads = [...document.querySelectorAll('.side-panel[data-panel="watchlist"] .wl-cols-abs .wl-col')].map((c) => c.dataset.col).join();
          const r = document.querySelector('#wl-rows .wl-row');
          const cells = [...r.children].filter((c) => c.matches('.wl-sym,.wl-price,.wl-abs,.wl-chg')).map((c) => ({ 'wl-sym': 'sym', 'wl-price': 'last', 'wl-abs': 'abs', 'wl-chg': 'pct' }[c.classList[0]])).join();
          return { heads, cells, head: document.querySelector('.side-panel[data-panel="watchlist"] .wl-col[data-col="abs"]').getBoundingClientRect().width,
            row: r.querySelector('.wl-abs').getBoundingClientRect().width };
        })()`);
        check('a restart keeps the custom watchlist column widths and order (#92)',
          JSON.stringify(cols?.order) === JSON.stringify(['pct', 'sym', 'last', 'abs']) && cols?.widths.abs === 70
          && weHave.heads === 'pct,sym,last,abs' && weHave.cells === 'pct,sym,last,abs'
          && Math.abs(weHave.head - 70) <= 1 && Math.abs(weHave.row - 70) <= 1,
          JSON.stringify({ cols, weHave }));
        await click('#wl-rows .wl-row .wl-sym');
        const before = await symbol();
        await click('#wl-list-del');
        check('delete asks in the in-app dialog', await until(`document.querySelector('#confirm-msg')?.textContent === 'Delete the watchlist "Tech"?'`));
        await key('Down');
        check('arrow keys are ignored while a dialog is open', await symbol() === before);
        await click('[data-confirm="no"]');
        check('cancel keeps the list', (await saved('watchlists')).length === 2 && (await options()).length === 2);
        await click('#wl-list-del');
        await until(`!!document.querySelector('[data-confirm="yes"]')`);
        await click('[data-confirm="yes"]');
        await until(`document.querySelectorAll('#wl-list option').length === 1`);
        const lists = await saved('watchlists');
        check('confirming deletes the list and shows the one next to it', lists.length === 1 && lists[0].name === 'Main'
          && await saved('watchlistActive') === 'wl1' && JSON.stringify(await rowSyms()) === JSON.stringify([...LEGACY.filter((s) => !s.startsWith('§')), 'YAHOO:TSLA'])
          && await run(`document.querySelector('#wl-list-del').disabled`));
        check('the old key mirrors the shown list', JSON.stringify(await saved('watchlist')) === JSON.stringify(lists[0].list));
      } else {
        // An old profile: one saved list with sections, one of them collapsed.
        await run(`localStorage.clear(); localStorage.setItem('wickline.watchlist', ${JSON.stringify(JSON.stringify(LEGACY))}); localStorage.setItem('wickline.watchlistCollapsed', '["Old"]')`);
        await open();
        const lists = await saved('watchlists');
        check('the old watchlist becomes "Watchlist 1" with its sections', JSON.stringify(lists) === JSON.stringify([{ id: 'wl1', name: 'Watchlist 1', list: LEGACY, collapsed: ['Old'] }])
          && await saved('watchlistActive') === 'wl1' && JSON.stringify(await options()) === '["Watchlist 1"]');
        check('one list cannot be deleted', await run(`document.querySelector('#wl-list-del').disabled`));

        // #58: arrow keys in the watchlist.
        await click('.side-tabs [data-tab="watchlist"]');
        await click('#wl-rows .wl-row[data-sym="YAHOO:AAPL"] .wl-sym');
        check('a click opens the row', await symbol() === 'YAHOO:AAPL');
        await key('Down');
        check('↓ opens the next symbol', await symbol() === 'YAHOO:MSFT' && await run(`document.querySelector('#wl-rows .wl-row.active').dataset.sym`) === 'YAHOO:MSFT');
        await key('Down', 2);
        check('↓ steps over a section heading', await symbol() === 'BINANCE:BTCUSDT');
        await key('Down', 3);
        check('↓ skips rows in a collapsed section and stops at the end', await symbol() === 'BINANCE:ETHUSDT');
        await key('Up');
        check('↑ opens the previous symbol', await symbol() === 'BINANCE:BTCUSDT');
        await click('#wl-list-rename');
        await key('Down');
        check('arrow keys are ignored while typing', await symbol() === 'BINANCE:BTCUSDT');
        await key('Escape');
        check('Escape cancels a rename', await run(`document.querySelector('#wl-list-name').hidden`) && (await options())[0] === 'Watchlist 1');

        // #58: arrow keys in Markets, with the row kept in view.
        await click('.side-tabs [data-tab="markets"]');
        await run(`(() => { const s = document.querySelector('#mk-group'); s.value = 'us'; s.dispatchEvent(new Event('change')); })()`);
        await until(`document.querySelectorAll('#mk-rows .wl-row').length > 10`);
        await click('#mk-rows .wl-row[style*="top:0px"]');
        const first = await run(`document.querySelector('#mk-rows .wl-row[style*="top:0px"]').dataset.sym`);
        check('a Markets click opens the row', await symbol() === first);
        await key('Down', 20);
        const row = await run(`(() => { const r = document.querySelector('#mk-rows .wl-row.active'), box = document.querySelector('#mk-rows').getBoundingClientRect(), b = r?.getBoundingClientRect();
          return r && { sym: r.dataset.sym, top: r.style.top, inView: b.top >= box.top - 1 && b.bottom <= box.bottom + 1 }; })()`);
        check('↓ walks the Markets list and scrolls the row into view', row?.top === `${20 * 42}px` && row.inView && await symbol() === row.sym, JSON.stringify(row));
        await key('Up');
        check('↑ in Markets', await run(`document.querySelector('#mk-rows .wl-row.active').style.top`) === `${19 * 42}px`);
        await click('.side-tabs [data-tab="watchlist"]');

        // #56: paste several symbols.
        await pasteInto('AAPL, MSFT\nFOO; TSLA');
        check('a pasted list adds every symbol found, in one notice', await until(`document.querySelector('#toast').textContent.startsWith('Added')`, 8000)
          && await toastText() === 'Added 1 symbol. 2 were already in the list. Not found: FOO', await toastText());
        check('the new symbol goes at the end; repeats are skipped', JSON.stringify((await saved('watchlists'))[0].list) === JSON.stringify([...LEGACY, 'YAHOO:TSLA'])
          && await run(`document.querySelector('#search-modal').hidden`));
        await click('#wl-add');
        await until(`!document.querySelector('#search-modal').hidden`);
        win.webContents.insertText('NVDA TSLA');
        check('a typed list shows one "add all" row', await until(`document.querySelector('#search-results .sr-list')?.textContent.includes('Press Enter to add 2 symbols')`));
        await key('Enter');
        check('Enter adds the typed list', await until(`document.querySelector('#toast').textContent === 'No symbols added. 2 were already in the list.'`, 8000));

        // #55: several lists.
        await click('#wl-list-new');
        await nameList('Tech');
        check('a new list is created, named and shown empty', JSON.stringify(await options()) === '["Watchlist 1","Tech"]'
          && await run(`document.querySelector('#wl-list').value`) === 'wl2' && (await rowSyms()).length === 0
          && !await run(`document.querySelector('#wl-list-del').disabled`));
        await pasteInto('NVDA, AMD');
        await until(`document.querySelector('#toast').textContent === 'Added 2 symbols.'`, 8000);
        check('symbols go into the shown list only', JSON.stringify((await saved('watchlists'))[1].list) === '["YAHOO:NVDA","YAHOO:AMD"]'
          && (await saved('watchlists'))[0].list.length === LEGACY.length + 1);
        await pickList('wl1');
        check('switching shows the other list', JSON.stringify(await rowSyms()) === JSON.stringify([...LEGACY.filter((s) => !s.startsWith('§')), 'YAHOO:TSLA'])
          && await saved('watchlistActive') === 'wl1');
        await click('#wl-list-rename');
        await nameList('Main');
        check('rename', JSON.stringify(await options()) === '["Main","Tech"]' && (await saved('watchlists'))[0].name === 'Main');

        // #55: the % change sort is a view only.
        const order = JSON.stringify(await saved('watchlists'));
        const modes = [];
        for (let i = 0; i < 3; i++) {
          await click('#wl-sort');
          modes.push(`${await run(`document.querySelector('#wl-sort').dataset.sort ?? ''`)}:${await run(`document.querySelector('#wl-rows').classList.contains('wl-sorted')`)}`);
        }
        check('the % change header cycles high to low, low to high, own order', modes.join() === 'desc:true,asc:true,:false', modes.join());
        check('sorting never rewrites the saved order', JSON.stringify(await saved('watchlists')) === order);

        // #91: the Change column, to each symbol's own decimals, and its sort (one column at a time).
        const cells = () => run(`Object.fromEntries([...document.querySelectorAll('#wl-rows .wl-row')].map((r) => [r.dataset.sym.split(':')[1], r.querySelector('.wl-abs').textContent + ' ' + r.querySelector('.wl-abs').className]))`);
        const heads = () => run(`['#wl-sort-abs', '#wl-sort'].map((s) => { const h = document.querySelector(s); return (h.dataset.sort ?? '') + h.querySelector('.wl-sort-arrow').textContent; }).join('|')`);
        const top = async () => (await rowSyms()).slice(0, 3).map((s) => s.split(':')[1]).join();
        await until(`document.querySelector('#wl-rows .wl-row[data-sym="YAHOO:AAPL"] .wl-abs').textContent !== '—'`, 8000);
        const c = await cells();
        check('the Change column: + and green up, red down, the symbol\'s own decimals, a plain zero, — without a quote',
          c.AAPL === '+5.00 wl-abs up' && c.MSFT === '-10.00 wl-abs down' && c.NVDA === '+3.00 wl-abs up' && c.TSLA === '+0.1234 wl-abs up'
          && c.IBM === '0.00 wl-abs' && c.BTCUSDT === '— wl-abs', JSON.stringify(c));
        const fit = await run(`(() => {
          const panel = document.querySelector('.watchlist').getBoundingClientRect().width;
          const right = (el) => Math.round(el.getBoundingClientRect().right);
          const row = document.querySelector('#wl-rows .wl-row[data-sym="YAHOO:AAPL"]');
          const over = [...document.querySelectorAll('#wl-rows .wl-row:not([hidden]) :is(.wl-price, .wl-abs, .wl-chg)')].filter((e) => e.scrollWidth > e.clientWidth).length;
          return { panel, over, abs: right(document.querySelector('#wl-sort-abs')) - right(row.querySelector('.wl-abs')), pct: right(document.querySelector('#wl-sort')) - right(row.querySelector('.wl-chg')),
            label: document.querySelector('#wl-sort-abs').textContent, tip: document.querySelector('#wl-sort-abs').title };
        })()`);
        check('the Change header sits over its column in the 310px panel, no value cut', fit.panel === 310 && fit.over === 0 && Math.abs(fit.abs) <= 1 && Math.abs(fit.pct) <= 1
          && fit.label === 'Chg' && fit.tip.startsWith('Sort by change'), JSON.stringify(fit));
        const steps = [];
        for (const head of ['#wl-sort-abs', '#wl-sort-abs', '#wl-sort', '#wl-sort-abs', '#wl-sort-abs', '#wl-sort-abs']) {
          await click(head);
          steps.push(`${await top()}/${await heads()}/${await run(`document.querySelector('#wl-rows').classList.contains('wl-sorted')`)}`);
        }
        check('the Change header sorts by the amount; % change takes over; one arrow at a time', JSON.stringify(steps) === JSON.stringify([
          'AAPL,NVDA,MSFT/desc▼|/true', // change, high to low
          'MSFT,NVDA,AAPL/asc▲|/true', // low to high
          'NVDA,AAPL,MSFT/|desc▼/true', // % change starts high to low, Change's arrow goes
          'AAPL,NVDA,MSFT/desc▼|/true', // back to Change: high to low again
          'MSFT,NVDA,AAPL/asc▲|/true',
          'AAPL,MSFT,NVDA/|/false', // own order
        ]), JSON.stringify(steps));
        check('sorting by change never rewrites the saved order', JSON.stringify(await saved('watchlists')) === order);

        // #92: column widths and order in the watchlist.
        const colOrder = () => run(`[...document.querySelectorAll('.side-panel[data-panel="watchlist"] .wl-cols-abs .wl-col')].map((c) => c.dataset.col).join()`);
        const cellOrder = () => run(`(() => { const r = document.querySelector('#wl-rows .wl-row'); return [...r.children].filter((c) => c.matches('.wl-sym,.wl-price,.wl-abs,.wl-chg')).map((c) => ({ 'wl-sym': 'sym', 'wl-price': 'last', 'wl-abs': 'abs', 'wl-chg': 'pct' }[c.classList[0]])).join(); })()`);
        const cellWidth = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().width`);
        check('the columns start in the default order and widths, with nothing saved yet',
          await colOrder() === 'sym,last,abs,pct' && await cellOrder() === 'sym,last,abs,pct'
          && await run(`getComputedStyle(document.querySelector('.side-panel[data-panel="watchlist"]')).getPropertyValue('--wl-cols').trim()`)
            === '63px 70px 62px 48px minmax(18px, 1fr)' && await saved('watchlistColumns') === null);
        const handleCheck = await run(`(() => {
          const cols = ['.wl-sym', '.wl-price', '.wl-abs', '.wl-chg'];
          const ids = ['sym', 'last', 'abs', 'pct'];
          const handles = [...document.querySelectorAll('.wl-col-resize')];
          return { count: handles.length, ok: ids.map((id, i) => {
            const h = document.querySelector('.wl-col-resize[data-col="' + id + '"]');
            const col = document.querySelector('.wl-col[data-col="' + id + '"]');
            const row = document.querySelector('#wl-rows .wl-row');
            return !!h && h.parentElement === col
              && Math.abs(h.getBoundingClientRect().left + 4 - col.getBoundingClientRect().right) <= 1
              && Math.abs(col.getBoundingClientRect().left - row.querySelector(cols[i]).getBoundingClientRect().left) <= 1;
          }) };
        })()`);
        check('each of the four data columns has its own resize handle at its right edge (no column shift)', handleCheck.count === 4 && handleCheck.ok.every(Boolean), JSON.stringify(handleCheck));
        const sep = await run(`(() => { const h = document.querySelector('.wl-col-resize[data-col="abs"]'); const after = getComputedStyle(h, '::after'); return { bg: after.backgroundColor, color: getComputedStyle(document.querySelector('.wl-cols-abs')).color, width: parseFloat(after.width), height: parseFloat(after.height) }; })()`);
        check('column separators are always visible in the header label grey',
          sep.bg === sep.color && sep.bg !== 'rgba(0, 0, 0, 0)' && sep.width >= 1 && sep.height >= 8, JSON.stringify(sep));
        const absHandle = await boxOf('.wl-col-resize[data-col="abs"]');
        const absBefore = await cellWidth('#wl-rows .wl-row .wl-abs');
        const absBeforeBox = await boxOf('.side-panel[data-panel="watchlist"] .wl-col[data-col="abs"]');
        await drag(absHandle.x, absHandle.y, absHandle.x + 8, absHandle.y);
        const resized = await saved('watchlistColumns');
        const absHead = await cellWidth('.side-panel[data-panel="watchlist"] .wl-col[data-col="abs"]');
        const absRow = await cellWidth('#wl-rows .wl-row .wl-abs');
        const absAfterBox = await boxOf('.side-panel[data-panel="watchlist"] .wl-col[data-col="abs"]');
        check('dragging a header edge right widens that column in the header and its rows, and saves it',
          Math.abs(absBefore - 62) <= 1 && Math.abs(absHead - 70) <= 1 && Math.abs(absRow - 70) <= 1
          && resized?.widths.abs === 70 && Math.abs(absAfterBox.left - absBeforeBox.left) <= 1,
          JSON.stringify({ absBefore, absHead, absRow, resized, absBeforeBox, absAfterBox }));
        await run(`document.querySelector('.wl-col-resize[data-col="last"]').focus()`);
        await key('Left');
        const keyed = await saved('watchlistColumns');
        check('arrow keys resize the focused column edge by 4px', keyed?.widths.last === 66, JSON.stringify(keyed));
        await key('Home');
        const reset = await saved('watchlistColumns');
        check('Home resets the focused column to its default width', reset?.widths.last === 70, JSON.stringify(reset));
        await run(`document.querySelector('.wl-col-resize[data-col="pct"]').focus()`);
        await key('Left');
        const pctNarrow = await saved('watchlistColumns');
        await run(`document.querySelector('.wl-col-resize[data-col="pct"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
        const dblReset = await saved('watchlistColumns');
        check('double-clicking a resize handle resets that column to its default width', pctNarrow?.widths.pct === 44 && dblReset?.widths.pct === 48,
          JSON.stringify({ pctNarrow, dblReset }));
        await run(`document.querySelector('.wl-col-resize[data-col="abs"]').focus()`);
        await key('Home'); // room to widen % change for the resize-cancel check
        const pctHandle = await boxOf('.wl-col-resize[data-col="pct"]');
        win.webContents.focus();
        const sendP = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
        sendP('mouseMove', pctHandle.x, pctHandle.y); await wait(40);
        sendP('mouseDown', pctHandle.x, pctHandle.y); await wait(40);
        for (let k = 1; k <= 5; k++) {
          sendP('mouseMove', pctHandle.x + (6 * k) / 5, pctHandle.y, { modifiers: ['leftButtonDown'] });
          await wait(20);
        }
        await wait(40);
        const duringResize = await run(`({ resizing: document.body.classList.contains('wl-col-resizing'), dragging: document.querySelector('.wl-col-resize[data-col="pct"]').classList.contains('dragging'), width: document.querySelector('#wl-rows .wl-row .wl-chg').getBoundingClientRect().width })`);
        await key('Escape');
        sendP('mouseUp', pctHandle.x + 6, pctHandle.y); await wait(120);
        const afterEscape = { saved: await saved('watchlistColumns'), body: await run(`document.body.classList.contains('wl-col-resizing')`), width: await cellWidth('#wl-rows .wl-row .wl-chg') };
        check('Escape cancels a column resize and restores the saved width',
          duringResize.resizing && duringResize.dragging && Math.abs(duringResize.width - 54) <= 1
          && afterEscape.saved?.widths.pct === 48 && !afterEscape.body && Math.abs(afterEscape.width - 48) <= 1,
          JSON.stringify({ duringResize, afterEscape }));
        await run(`document.querySelector('.wl-col-resize[data-col="abs"]').focus()`);
        await key('Home'); // free the room the drag took, before widening Symbol
        await run(`document.querySelector('.wl-col-resize[data-col="sym"]').focus()`);
        await key('Right');
        const symWider = await saved('watchlistColumns');
        check('the Symbol column can be widened from its own edge too', symWider?.widths.sym === 67, JSON.stringify(symWider));
        await key('Home'); // back to its default
        await run(`document.querySelector('.wl-col-resize[data-col="abs"]').focus()`);
        await key('Right', 2); // a custom width again, for the reorder and restart checks
        const rowsBefore = JSON.stringify(await rowSyms());
        const pctHead = await boxOf('#wl-sort');
        const symBox = await boxOf('.side-panel[data-panel="watchlist"] .wl-col[data-col="sym"]');
        const headBox = await boxOf('.side-panel[data-panel="watchlist"] .wl-cols-abs');
        const belowHead = headBox.top + headBox.height + 16;
        // Leave the 26px header band at once: reordering must follow the pointer anywhere.
        await dragVia(pctHead.x, pctHead.y, [[pctHead.x, belowHead], [(pctHead.x + symBox.left + 8) / 2, belowHead], [symBox.left + 8, belowHead]]);
        const moved = await saved('watchlistColumns');
        const aapl = await run(`(() => { const r = document.querySelector('#wl-rows .wl-row[data-sym="YAHOO:AAPL"]'); return { pct: r.querySelector('.wl-chg').textContent, abs: r.querySelector('.wl-abs').textContent, last: r.querySelector('.wl-price').textContent, tail: r.lastElementChild.className }; })()`);
        check('dragging a header moves the column in the header and its rows, and saves the order',
          await colOrder() === 'pct,sym,last,abs' && await cellOrder() === 'pct,sym,last,abs'
          && JSON.stringify(moved?.order) === JSON.stringify(['pct', 'sym', 'last', 'abs']) && moved?.widths.abs === 70,
          JSON.stringify({ col: await colOrder(), cells: await cellOrder(), moved, aapl }));
        check('a moved column still shows its own values, keeps the remove button last, and does not trigger its sort',
          aapl.pct.endsWith('%') && aapl.abs === '+5.00' && aapl.tail === 'wl-del'
          && !await run(`document.querySelector('#wl-rows').classList.contains('wl-sorted')`) && JSON.stringify(await rowSyms()) === rowsBefore,
          JSON.stringify(aapl));
        await click('#wl-sort');
        check('the sort header still sorts after being moved', await run(`document.querySelector('#wl-rows').classList.contains('wl-sorted')`) && await run(`document.querySelector('#wl-sort').dataset.sort`) === 'desc');
        await click('#wl-sort'); await click('#wl-sort'); // back to the list's own order
        check('sorting again returns to the own order', !await run(`document.querySelector('#wl-rows').classList.contains('wl-sorted')`));
        await pickList('wl2');
        check('the shown list is saved', await saved('watchlistActive') === 'wl2' && JSON.stringify(await saved('watchlist')) === '["YAHOO:NVDA","YAHOO:AMD"]');
        // Sorting by symbol and by last price, on a list whose saved order isn't alphabetical.
        await until(`document.querySelector('#wl-rows .wl-row[data-sym="YAHOO:AMD"] .wl-price')?.textContent !== '—'`, 8000);
        const savedLists = JSON.stringify(await saved('watchlists'));
        const arrow = (id) => run(`(() => { const h = document.querySelector(${JSON.stringify(id)}); return (h.dataset.sort ?? '') + h.querySelector('.wl-sort-arrow').textContent + ':' + document.querySelector('#wl-rows').classList.contains('wl-sorted'); })()`);
        const tickers = async () => (await rowSyms()).map((s) => s.split(':')[1]).join();
        await click('#wl-sort-sym');
        const symAsc = { rows: await tickers(), head: await arrow('#wl-sort-sym') };
        await click('#wl-sort-sym');
        const symDesc = { rows: await tickers(), head: await arrow('#wl-sort-sym') };
        await click('#wl-sort-sym');
        const symOff = { rows: await tickers(), head: await arrow('#wl-sort-sym') };
        check('the Symbol header sorts A to Z, Z to A, then the own order',
          symAsc.rows === 'AMD,NVDA' && symAsc.head === 'asc▲:true'
          && symDesc.rows === 'NVDA,AMD' && symDesc.head === 'desc▼:true'
          && symOff.rows === 'NVDA,AMD' && symOff.head === ':false',
          JSON.stringify({ symAsc, symDesc, symOff }));
        await click('#wl-sort-last');
        const lastDesc = { rows: await tickers(), head: await arrow('#wl-sort-last') };
        await click('#wl-sort-last');
        const lastAsc = { rows: await tickers(), head: await arrow('#wl-sort-last') };
        await click('#wl-sort-last');
        const lastOff = { rows: await tickers(), head: await arrow('#wl-sort-last') };
        check('the Last header sorts by price high to low, low to high, then the own order',
          lastDesc.rows === 'AMD,NVDA' && lastDesc.head === 'desc▼:true'
          && lastAsc.rows === 'NVDA,AMD' && lastAsc.head === 'asc▲:true'
          && lastOff.rows === 'NVDA,AMD' && lastOff.head === ':false',
          JSON.stringify({ lastDesc, lastAsc, lastOff }));
        check('sorting by symbol or last price never rewrites the saved order', JSON.stringify(await saved('watchlists')) === savedLists);
      }
      check('no native popups', await run(`window.__native`) === 0);
    } catch (e) {
      failed++;
      console.error(e);
    }
    console.log(`watchlists ${process.argv.at(-1)}: ${passed} passed, ${failed} failed`);
    app.exit(failed ? 1 : 0);
  });
}
