// Offline Electron checks with real mouse input for the drawing features of 0.1.30: hiding every drawing,
// reversed fib levels, the footer's range buttons (#105) and the visible range's high and low (#109).
// Run: npm run test:e2e:drawing-features. Optional screenshots: WICKLINE_DRAW_SHOTS=<directory>.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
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
  const profile = mkdtempSync(path.join(os.tmpdir(), 'wickline-draw-'));
  const { server, port } = await startServer({ port: 0, host: '127.0.0.1' });
  try {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(electron, [file], {
        windowsHide: true, stdio: 'inherit',
        env: { ...process.env, WICKLINE_DRAW_PROFILE: profile, WICKLINE_DRAW_ORIGIN: `http://127.0.0.1:${port}` },
      });
      const timer = setTimeout(() => { child.kill(); reject(new Error('timed out')); }, 120000);
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    });
    assert.equal(code, 0, 'drawing checks failed');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    server.closeAllConnections();
    server.close();
  }
} else {
  const { app, BrowserWindow, session } = await import('electron');
  app.setPath('userData', process.env.WICKLINE_DRAW_PROFILE);
  app.commandLine.appendSwitch('lang', 'en-US');
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const origin = process.env.WICKLINE_DRAW_ORIGIN;
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url);
      callback({ cancel: url.origin !== origin || (url.pathname.startsWith('/api/') && url.pathname !== '/api/health') });
    });
    const win = new BrowserWindow({ width: 1400, height: 900, show: false, webPreferences: { backgroundThrottling: false } });
    const errors = [];
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error' && !/Failed to load resource|ERR_ABORTED/.test(event.message)) errors.push(event.message);
    });
    let passed = 0, failed = 0, page = 0;
    const check = (name, ok, detail = '') => {
      if (ok) passed++; else failed++;
      console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ` - ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
    };
    const run = (code) => win.webContents.executeJavaScript(code);
    const until = async (condition) => {
      for (let i = 0; i < 150; i++) { if (await run(condition)) return; await wait(40); }
      throw new Error(`Timed out: ${condition}`);
    };
    const frames = () => run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))');
    const V = 'window.__wickline.views()[0]';
    const open = async () => {
      await win.loadURL(`${origin}/?e2e&page=${++page}`);
      await until(`!!window.__wickline?.views().length && !!document.querySelector('.lg-toggle')`);
      await run(`(() => { const v = ${V};
        v.loadGen++; v.feed?.close(); v.feed = { close() {}, canLoadMore: false };
        v.bars = Array.from({length: 220}, (_, i) => ({time: 1700000000 + i * 86400, open: 100 + i * .12 + Math.sin(i / 5) * 6,
          high: 104 + i * .12 + Math.sin(i / 5) * 6, low: 97 + i * .12 + Math.sin(i / 5) * 6,
          close: 102 + i * .12 + Math.sin(i / 5) * 6, volume: 1000 + i * 20}));
        v.meta = { precision: 2, tzOffset: 0, name: 'Synthetic UI data' }; v.renderAll(true); v.updateTitle();
        v.showError(null); v.q('.overlay.loading').hidden = true; })()`);
      await frames();
    };
    const mouse = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
    const click = async (x, y) => { mouse('mouseMove', x, y); mouse('mouseDown', x, y); mouse('mouseUp', x, y); await wait(60); await frames(); };
    const drag = async (x1, y1, x2, y2) => {
      mouse('mouseMove', x1, y1); await wait(30); mouse('mouseDown', x1, y1);
      for (let k = 1; k <= 6; k++) { mouse('mouseMove', x1 + ((x2 - x1) * k) / 6, y1 + ((y2 - y1) * k) / 6, { modifiers: ['leftButtonDown'] }); await wait(20); }
      mouse('mouseUp', x2, y2); await wait(80); await frames();
    };
    const shot = async (name) => {
      if (!process.env.WICKLINE_DRAW_SHOTS) return;
      mkdirSync(process.env.WICKLINE_DRAW_SHOTS, { recursive: true });
      await frames(); await wait(150);
      writeFileSync(path.join(process.env.WICKLINE_DRAW_SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    };
    const drawings = () => run(`JSON.parse(JSON.stringify(${V}.drawings.items, (k, v) => (k.startsWith('_') ? undefined : v)))`);
    /** Page coordinates of a price-pane point given as fractions of its width and height. */
    const at = (fx, fy) => run(`(() => { const r = ${V}.chart.panes()[0].getHTMLElement().getBoundingClientRect(); const w = ${V}.chart.timeScale().width(); return [r.left + w * ${fx}, r.top + r.height * ${fy}]; })()`);
    const clickAt = async (fx, fy) => { const [x, y] = await at(fx, fy); await click(x, y); };
    const press = async (selector) => { await run(`document.querySelector(${JSON.stringify(selector)}).click()`); await wait(60); await frames(); };
    const tool = async (name) => { await run(`document.querySelector('#toolbar [data-tool="${name}"]')?.click()`); await wait(60); await frames(); };
    try {
      await open();
      // --- hide all, reversed fib (#105) ---
      await tool('fib');
      await clickAt(0.35, 0.75); await clickAt(0.7, 0.3);
      await tool('hline');
      await clickAt(0.5, 0.2);
      check('two drawings are on the chart', (await drawings()).map((d) => d.type).join(' ') === 'fib hline', await drawings());
      await press('#hide-drawings');
      check('the eye button hides them and says so', await run(`${V}.drawings.hidden && document.querySelector('#hide-drawings').title === 'Show all drawings' && document.querySelector('#hide-drawings').classList.contains('on')`));
      await shot('drawings-hidden');
      await clickAt(0.5, 0.2);
      check('a click where a drawing was selects nothing', await run(`${V}.drawings.selectedId === null`));
      await open();
      check('they are still hidden, and still saved, after a restart', await run(`${V}.drawings.hidden && ${V}.drawings.items.length === 2 && ${V}.drawings.priceAxisViews().length === 0`));
      await tool('trend');
      check('picking a tool brings them back', await run(`!${V}.drawings.hidden && document.querySelector('#hide-drawings').title === 'Hide all drawings' && localStorage.getItem('wickline.drawingsHidden') === 'false'`));
      await tool('cursor');
      const prices = () => run(`(() => { const l = ${V}.drawings; return l._fibGeometry(l.items.find((d) => d.type === 'fib'), 800).levels.map((x) => x.price); })()`);
      const normal = await prices();
      await run(`(() => { const l = ${V}.drawings; l.select(l.items.find((d) => d.type === 'fib').id); })()`);
      await press('.draw-bar [data-db="fib"]');
      await run(`[...document.querySelectorAll('.fib-panel label')].find((x) => x.textContent.trim() === 'Reverse levels').querySelector('input').click()`);
      await frames();
      const reversed = await prices();
      check('Reverse levels swaps 0 and 1', normal[0] === reversed.at(-1) && normal.at(-1) === reversed[0] && normal[0] !== normal.at(-1), { normal, reversed });
      await shot('fib-reversed');
      await run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      // --- the footer's range buttons (#105) ---
      check('the range buttons are there by default', await run(`document.querySelector('#range-row').getClientRects().length === 1`));
      await press('#settings-btn');
      await run(`document.querySelector('#set-range-bar').scrollIntoView({ block: 'center' })`);
      await shot('settings-range');
      await run(`document.querySelector('#set-range-bar').click()`);
      const reloaded = new Promise((r) => win.webContents.once('did-finish-load', r));
      await run(`document.querySelector('#settings-form').requestSubmit()`);
      await reloaded;
      await open();
      check('the setting removes them, and the footer stays', await run(`document.querySelector('#range-row').getClientRects().length === 0`));
      await shot('footer-without-range');
      await run(`localStorage.setItem('wickline.rangeBar', 'true')`);
      // --- high and low of the visible range (#109) ---
      const tags = () => run(`(() => { const v = ${V}, out = []; const ctx = new Proxy({}, { get: (_, k) => (...a) => { if (k === 'fillText') out.push([a[0], Math.round(a[1]), Math.round(a[2])]); }, set: () => true });
        const h = v.chart.panes()[0].getHeight(); v.rangeTags.draw({ useMediaCoordinateSpace: (f) => f({ context: ctx, mediaSize: { width: v.chart.timeScale().width(), height: h } }) }); return out; })()`);
      const expected = () => run(`(() => { const v = ${V}, r = v.chart.timeScale().getVisibleLogicalRange(); const l = v.bars.filter((b, i) => i >= Math.ceil(r.from - 0.5) && i <= Math.floor(r.to + 0.5)); return [Math.max(...l.map((b) => b.high)), Math.min(...l.map((b) => b.low))].map((x) => v.formatPrice(x)); })()`);
      check('the tags are off by default', (await tags()).length === 0);
      await press('#scale-opts');
      await run(`document.querySelector('.scale-menu [data-scale="visibleHL"]').click()`); await frames();
      await shot('high-low-menu');
      await run(`document.querySelector('.scale-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      const first = await tags(), want1 = await expected();
      check('turned on, they show the highest and lowest price on screen', first.length === 2 && first.every((x, k) => x[0] === want1[k]), { first, want1 });
      await run(`${V}.chart.timeScale().setVisibleLogicalRange({ from: 20, to: 70 })`); await frames();
      const second = await tags(), want2 = await expected();
      check('they follow the chart when it scrolls', second.every((x, k) => x[0] === want2[k]) && second[0][0] !== first[0][0], { second, want2 });
      await shot('high-low-tags');
      check('they are saved with the chart', await run(`JSON.stringify(${V}.state.lines)`) === '{"prevClose":false,"dayHL":false,"visibleHL":true}');
      check('no renderer errors', errors.length === 0, errors.join(' | '));
    } catch (error) {
      failed++;
      console.error(error);
    }
    console.log(`\n${passed} passed, ${failed} failed`);
    app.exit(failed ? 1 : 0);
  });
}
