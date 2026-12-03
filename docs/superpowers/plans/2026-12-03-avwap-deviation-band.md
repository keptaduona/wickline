# Anchored VWAP Deviation Bands Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add optional volume-weighted deviation bands to the existing anchored VWAP drawing.

**Architecture:** Extend `avwap` in place. A pure settings module (`avwap-settings.js`) mirrors `fibOf`; the deviation math sits next to `anchoredVwap` in `drawings.js` and is cached in `_vwap` with the settings serialized into the cache key. A dedicated gear panel (`avwap-panel.js`) mirrors `fib-panel.js`, with its own `data-db="avwap"` button. No hit targets are added for the bands.

**Tech Stack:** plain browser ES modules, Lightweight Charts v5 vendored locally, Node `assert` tests via `npm test`.

**Note:** commits are steps in this plan, but per the standing rule do not actually commit until the user asks.

---

### Task 1: Pure AVWAP settings + tests

**Files:**
- Create: `public/js/avwap-settings.js`
- Modify: `test/drawings.test.mjs` (import at line 4, tests after line 246)

- [x] **Step 1: Write the failing test**

Add to `test/drawings.test.mjs`:
```js
import { avwapOf, AVWAP_DEFAULTS } from '../public/js/avwap-settings.js';

ok('AVWAP settings default to no bands so existing drawings are unchanged', () => {
  assert.deepEqual(avwapOf({}), AVWAP_DEFAULTS);
  assert.deepEqual(avwapOf({ avwap: { multiples: [1] } }).multiples, [1]);
});

ok('AVWAP settings normalise multiples, colours and fill', () => {
  const cfg = avwapOf({ avwap: {
    multiples: [3, 1, 2, 2, 9, '1'], color: 'red', fill: 'yes',
  } });
  assert.deepEqual(cfg.multiples, [1, 2, 3], 'deduped, filtered and sorted');
  assert.equal(cfg.color, AVWAP_DEFAULTS.color, 'bad colour falls back');
  assert.equal(cfg.fill, true, 'bad fill falls back');
  assert.equal(avwapOf({ avwap: { color: '#aBcDeF', fill: false } }).color, '#aBcDeF');
});
```

- [x] **Step 2: Run to verify it fails**

Run: `node test/drawings.test.mjs`
Expected: `ERR_MODULE_NOT_FOUND` for `avwap-settings.js`.

- [x] **Step 3: Implement the module**

`public/js/avwap-settings.js`:
```js
// Anchored VWAP settings. Pure functions: defaults and cleaning of saved values, like fib.js.
export const AVWAP_DEFAULTS = { multiples: [], color: '#4FA3F7', fill: true };

const isColor = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);

/** Complete, safe settings for a saved AVWAP. Missing or junk values fall back to the default. */
export function avwapOf(d) {
  const saved = d?.avwap && typeof d.avwap === 'object' ? d.avwap : {};
  const multiples = Array.isArray(saved.multiples)
    ? [...new Set(saved.multiples.filter((m) => m === 1 || m === 2 || m === 3))].sort((a, b) => a - b)
    : [];
  return {
    multiples,
    color: isColor(saved.color) ? saved.color : AVWAP_DEFAULTS.color,
    fill: typeof saved.fill === 'boolean' ? saved.fill : AVWAP_DEFAULTS.fill,
  };
}
```

- [x] **Step 4: Run to verify it passes**

Run: `node test/drawings.test.mjs`
Expected: all checks pass including the two new ones.

- [x] **Step 5: Commit** (after user approval)

```bash
git add public/js/avwap-settings.js test/drawings.test.mjs
git commit -m "test: add AVWAP band settings defaults and sanitizer"
```

---

### Task 2: Deviation math + tests

**Files:**
- Modify: `public/js/drawings.js` (after `anchoredVwap`, around line 55)
- Modify: `test/drawings.test.mjs` (after line 246)

- [x] **Step 1: Write the failing test**

```js
import { anchoredVwapDeviation } from '../public/js/drawings.js';
import { vwapBands } from '../public/js/indicators.js';

ok('anchored VWAP deviation is volume-weighted, non-negative and guards zero volume', () => {
  const bars = [
    { time: 0, high: 12, low: 8, close: 10, volume: 100 },
    { time: 1, high: 24, low: 18, close: 21, volume: 300 },
    { time: 2, high: 30, low: 30, close: 30, volume: 0 },
  ];
  const { values, dev } = anchoredVwapDeviation(bars, 0);
  assert.deepEqual(values, anchoredVwap(bars, 0), 'mean is unchanged');
  assert.ok(dev.every((v) => Number.isFinite(v) && v >= 0), 'finite, non-negative deviations');
  assert.ok(dev[1] > dev[0], 'the wider second bar widened the distribution');
  assert.equal(dev.length, bars.length, 'one deviation per bar from the anchor');

  const none = anchoredVwapDeviation(bars.map((b) => ({ ...b, volume: 0 })), 0);
  assert.deepEqual(none.values, anchoredVwap(bars.map((b) => ({ ...b, volume: 0 })), 0));
  assert.equal(none.dev.length, 3, 'one deviation per bar, no NaN');
  assert.equal(none.dev[0], 0, 'no spread at the anchor');
  assert.ok(none.dev.every((v) => Number.isFinite(v) && v >= 0));
  assert.ok(none.dev[2] > none.dev[1], 'equal unit weights still widen as bars arrive');
  assert.deepEqual(anchoredVwapDeviation(bars, 5), { values: [], dev: [] });
});

ok('anchored deviation matches vwapBands for a single-day series', () => {
  const day = 86400;
  const bars = [0, 1, 2, 3].map((i) => ({ time: i * 3600, high: 102 + i, low: 98 + i, close: 100 + i, volume: 100 + i * 50 }));
  const { dev } = anchoredVwapDeviation(bars, 0);
  const ref = vwapBands(bars);
  for (let i = 0; i < bars.length; i++) assert.ok(Math.abs(dev[i] - ref.dev[i]) < 1e-9, `${i}: ${dev[i]} vs ${ref.dev[i]}`);
});
```

- [x] **Step 2: Run to verify it fails**

Run: `node test/drawings.test.mjs`
Expected: `anchoredVwapDeviation is not a function`.

- [x] **Step 3: Implement**

Add after `anchoredVwap` in `public/js/drawings.js`:
```js
/**
 * Anchored VWAP with volume-weighted deviation. `values` is exactly anchoredVwap's output;
 * `dev[i]` is the population standard deviation of typical price about that mean with the same
 * weights. OHLCV cannot tell us where inside a bar trades happened, so this is an estimate.
 */
export function anchoredVwapDeviation(bars, from) {
  if (from < 0 || from >= bars.length) return { values: [], dev: [] };
  const values = anchoredVwap(bars, from);
  const dev = new Array(values.length).fill(0);
  const anyVolume = bars.slice(from).some((b) => b.volume > 0);
  const base = (bars[from].high + bars[from].low + bars[from].close) / 3;
  let pv = 0, pv2 = 0, vol = 0;
  for (let i = from; i < bars.length; i++) {
    const b = bars[i];
    const w = anyVolume ? (b.volume > 0 ? b.volume : 0) : 1;
    const x = (b.high + b.low + b.close) / 3 - base;
    pv += x * w; pv2 += x * x * w; vol += w;
    const m = vol > 0 ? pv / vol : 0;
    dev[i - from] = vol > 0 ? Math.sqrt(Math.max(pv2 / vol - m * m, 0)) : 0;
  }
  return { values, dev };
}
```

- [x] **Step 4: Run to verify it passes**

Run: `node test/drawings.test.mjs`
Expected: all checks pass.

- [x] **Step 5: Commit** (after user approval)

```bash
git add public/js/drawings.js test/drawings.test.mjs
git commit -m "feat: compute volume-weighted deviation for anchored VWAP"
```

---

### Task 3: Cache settings and expose bands

**Files:**
- Modify: `public/js/drawings.js:520-531` (`_vwap`)
- Modify: `test/drawings.test.mjs` (after the AVWAP drawing test around line 258)

- [x] **Step 1: Write the failing test**

```js
ok('AVWAP band arrays are cached by settings and anchor, and legacy drawings have none', () => {
  const l = makeLayer();
  l.setTool('avwap');
  l.handleClick({ point: { x: 300, y: 200 } });
  const d = l.items.at(-1);
  assert.deepEqual(l._vwap(d).bands, {}, 'no bands by default');
  d.avwap = { multiples: [1, 2] };
  const a = l._vwap(d);
  assert.ok(a.bands[1] && a.bands[2] && !a.bands[3]);
  assert.equal(a.bands[1].upper.length, a.values.length);
  for (let i = 0; i < a.values.length; i++) {
    assert.ok(Math.abs(a.bands[1].upper[i] - (a.values[i] + a.dev[i])) < 1e-9);
    assert.ok(Math.abs(a.bands[1].lower[i] - (a.values[i] - a.dev[i])) < 1e-9);
  }
  d.avwap = { multiples: [3] };
  assert.ok(l._vwap(d).bands[3], 'changing settings invalidates the cache');
  d.avwap = { multiples: [3] };
  l.setBars(l.bars.slice(1));
  assert.equal(l._vwap(d).from, 29, 'new bars still invalidate the cache');
});
```

- [x] **Step 2: Run to verify it fails**

Run: `node test/drawings.test.mjs`
Expected: `a.bands` undefined.

- [x] **Step 3: Implement `_vwap`**

Replace the whole `_vwap` method (currently `public/js/drawings.js:521-531`, closing brace included) with:
```js
  _vwap(d) {
    const bars = this.bars, n = bars.length;
    const from = Math.max(0, Math.round(this.logicalFromTime(d.p1.time)));
    const cfg = avwapOf(d);
    const settings = `${cfg.multiples.join(',')}|${cfg.color}|${cfg.fill}`;
    const key = `${from}|${n}|${n ? bars[n - 1].time : 0}|${n ? bars[n - 1].close : 0}|${n ? bars[0].time : 0}|${settings}`;
    if (d._vwapKey !== key || d._vwapBars !== bars) {
      const { values, dev } = anchoredVwapDeviation(bars, from);
      const bands = {};
      for (const k of cfg.multiples) {
        bands[k] = {
          upper: values.map((v, i) => v + k * dev[i]),
          lower: values.map((v, i) => v - k * dev[i]),
        };
      }
      Object.defineProperty(d, '_vwapCache', { value: { from, values, dev, bands }, writable: true, configurable: true, enumerable: false });
      Object.defineProperty(d, '_vwapKey', { value: key, writable: true, configurable: true, enumerable: false });
      Object.defineProperty(d, '_vwapBars', { value: bars, writable: true, configurable: true, enumerable: false });
    }
    return d._vwapCache;
  }
```
Also add the import at the top: `import { avwapOf } from './avwap-settings.js';`

- [x] **Step 4: Run to verify it passes**

Run: `node test/drawings.test.mjs`
Expected: all checks pass, including the existing AVWAP line/hit tests.

- [x] **Step 5: Commit** (after user approval)

```bash
git add public/js/drawings.js test/drawings.test.mjs
git commit -m "feat: cache AVWAP bands keyed by settings and anchor"
```

---

### Task 4: Render bands without changing the VWAP line or hit targets

**Files:**
- Modify: `public/js/drawings.js:968-989` (`_drawItem` case `avwap`)
- Modify: `test/drawings.test.mjs` (after the cache test)

- [x] **Step 1: Write the failing test**

```js
ok('AVWAP bands paint only enabled multiples and do not become hit targets', () => {
  const l = makeLayer();
  l.setTool('avwap');
  l.handleClick({ point: { x: 300, y: 200 } });
  const d = l.items.at(-1);
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  d.avwap = { multiples: [1, 3], color: '#123456', fill: true };
  d.labels = false; // avoid the VWAP label's background fill skewing the fill count
  const { ctx, calls } = recorder();
  l._drawItem(ctx, d, { width: 800, height: 400 }, false);
  const fills = calls.filter((c) => c[0] === 'fill').length;
  const dashes = calls.filter((c) => c[0] === 'set' && c[1] === 'strokeStyle').length;
  assert.equal(fills, 2, 'one fill per enabled multiple');
  assert.equal(dashes, 3, 'global style plus one per enabled multiple');
  assert.ok(calls.some((c) => c[0] === 'set' && String(c[2]).includes('18,52,86')), 'band colour used');
  assert.ok(calls.some((c) => c[0] === 'save') && calls.some((c) => c[0] === 'restore'), 'canvas state restored');
  // no extra hit targets: a click far from the VWAP line must not select it
  const loose = makeLayer();
  loose.setTool('avwap'); loose.handleClick({ point: { x: 300, y: 200 } });
  const av = loose.items.at(-1); av.avwap = { multiples: [1] };
  assert.equal(loose.hitTest(500, 100), null, 'the upper band is not a hit target');
});
```

- [x] **Step 2: Run to verify it fails**

Run: `node test/drawings.test.mjs`
Expected: `fills >= 2` fails.

- [x] **Step 3: Implement rendering**

Replace the `case 'avwap'` block in `_drawItem` with:
```js
      case 'avwap': {
        // The line from the anchor bar to the newest one, drawn only where it's on screen.
        const { from, values, dev, bands } = this._vwap(d);
        if (!values.length) break;
        const cfg = avwapOf(d);
        const ts = this.chart.timeScale();
        const range = ts.getVisibleLogicalRange?.();
        const lo = Math.max(0, Math.floor((range?.from ?? from) - from) - 1);
        const hi = Math.min(values.length - 1, Math.ceil((range?.to ?? from + values.length) - from) + 1);
        const xAt = (i) => ts.logicalToCoordinate(from + i);
        const yAt = (p) => this._y(p);
        if (cfg.multiples.length) {
          ctx.save();
          for (const k of cfg.multiples) {
            const band = bands[k];
            if (!band) continue;
            const fillAlpha = k === 1 ? 0.10 : k === 2 ? 0.06 : 0.04;
            const lineAlpha = k === 1 ? 0.75 : k === 2 ? 0.55 : 0.4;
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 3]);
            const stroke = (arr) => {
              ctx.beginPath();
              let started = false;
              for (let i = lo; i <= hi; i++) {
                const px = xAt(i), py = yAt(arr[i]);
                if (px == null || py == null) continue;
                if (started) ctx.lineTo(px, py); else { ctx.moveTo(px, py); started = true; }
              }
              ctx.stroke();
            };
            if (cfg.fill) {
              ctx.fillStyle = rgba(cfg.color, fillAlpha);
              ctx.beginPath();
              let started = false;
              for (let i = lo; i <= hi; i++) {
                const px = xAt(i), py = yAt(band.upper[i]);
                if (px == null || py == null) continue;
                if (started) ctx.lineTo(px, py); else { ctx.moveTo(px, py); started = true; }
              }
              for (let i = hi; i >= lo; i--) {
                const px = xAt(i), py = yAt(band.lower[i]);
                if (px != null && py != null) ctx.lineTo(px, py);
              }
              ctx.closePath(); ctx.fill();
            }
            ctx.strokeStyle = rgba(cfg.color, lineAlpha);
            stroke(band.upper);
            stroke(band.lower);
          }
          ctx.restore();
        }
        ctx.beginPath();
        let started = false, lx = null, ly = null;
        for (let i = lo; i <= hi; i++) {
          const px = xAt(i), py = yAt(values[i]);
          if (px == null || py == null) continue;
          if (started) ctx.lineTo(px, py); else { ctx.moveTo(px, py); started = true; }
          lx = px; ly = py;
        }
        ctx.stroke();
        if (lx != null && d.labels !== false && hi === values.length - 1) {
          this._label(ctx, `${t('draw.avwapShort')} ${this.formatPrice(values[values.length - 1])}`, lx + 6, ly, d.color, 'left');
        }
        break;
      }
```

- [x] **Step 4: Run to verify it passes**

Run: `node test/drawings.test.mjs`
Expected: all checks pass; `test/middle-mouse-eraser.test.mjs` still passes because `_distance` was untouched.

- [x] **Step 5: Commit** (after user approval)

```bash
git add public/js/drawings.js test/drawings.test.mjs
git commit -m "feat: draw optional AVWAP deviation bands"
```

---

### Task 5: Gear panel, chart wiring and translations

**Files:**
- Create: `public/js/avwap-panel.js`
- Modify: `public/js/chart-view.js` (import near line 14; button near line 361; routing near line 734; `toggleAvwapPanel` after `toggleFibPanel`; close sites at lines 723, 764, 786)
- Modify: all 10 files in `public/js/lang/`
- Modify: `README.md`

- [x] **Step 1: Write the panel module**

`public/js/avwap-panel.js`, mirroring `fib-panel.js`:
```js
// Settings panel for anchored VWAP deviation bands. Mirrors fib-panel.js.
import { t } from './i18n.js';
import { AVWAP_DEFAULTS, avwapOf } from './avwap-settings.js';

const panel = { el: null, id: null, cfg: null, onChange: null, onReset: null };

function render() {
  const c = panel.cfg;
  panel.el.innerHTML = `
    <div class="pop-title">${t('draw.tool.avwap')}</div>
    <div class="pop-section">${t('avwap.bands')}</div>
    ${[1, 2, 3].map((k) => `<label class="pop-field"><span>${t(`avwap.sigma${k}`)}</span>
      <input type="checkbox" data-avwap="${k}"${c.multiples.includes(k) ? ' checked' : ''}></label>`).join('')}
    <div class="pop-section"></div>
    <label class="pop-field"><span>${t('avwap.bandColor')}</span>
      <input type="color" data-avwap="color" value="${c.color}"></label>
    <label class="pop-field"><span>${t('avwap.fill')}</span>
      <input type="checkbox" data-avwap="fill"${c.fill ? ' checked' : ''}></label>
    <div class="pop-actions">
      <button class="btn-ghost" data-avwap="reset">${t('common.reset')}</button>
      <button class="btn-primary" data-avwap="done">${t('common.done')}</button>
    </div>`;
}

function commit(patch) {
  panel.cfg = avwapOf({ avwap: { ...panel.cfg, ...patch } });
  panel.onChange?.(panel.cfg);
}

function ensurePanel() {
  if (panel.el) return;
  const el = document.createElement('div');
  el.className = 'popover avwap-panel';
  el.hidden = true;
  document.body.append(el);
  panel.el = el;
  el.addEventListener('input', (e) => {
    if (e.target.dataset.avwap === 'color') commit({ color: e.target.value });
  });
  el.addEventListener('change', (e) => {
    const key = e.target.dataset.avwap;
    if (key === 'color') return;
    if (key === 'fill') commit({ fill: e.target.checked });
    else if (key) {
      const k = Number(key);
      const next = e.target.checked ? [...panel.cfg.multiples, k] : panel.cfg.multiples.filter((m) => m !== k);
      commit({ multiples: next });
    }
  });
  el.addEventListener('click', (e) => {
    const what = e.target.closest('button[data-avwap]')?.dataset.avwap;
    if (what === 'done') closeAvwapPanel();
    else if (what === 'reset') { panel.cfg = { ...AVWAP_DEFAULTS }; panel.onReset?.(); render(); }
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAvwapPanel(); e.stopPropagation(); });
  document.addEventListener('mousedown', (e) => {
    if (!el.hidden && !el.contains(e.target) && !e.target.closest('[data-db="avwap"]')) closeAvwapPanel();
  });
}

export function openAvwapPanel(anchor, drawing, { onChange, onReset }) {
  ensurePanel();
  panel.id = drawing.id;
  panel.cfg = avwapOf(drawing);
  panel.onChange = onChange;
  panel.onReset = onReset;
  render();
  const { el } = panel;
  el.hidden = false;
  const r = anchor.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 12))}px`;
  el.style.top = `${Math.max(8, Math.min(r.bottom + 6, window.innerHeight - el.offsetHeight - 12))}px`;
}

export function closeAvwapPanel() {
  if (panel.el) panel.el.hidden = true;
  panel.id = null; panel.onChange = null; panel.onReset = null;
}

export const avwapPanelId = () => (panel.el && !panel.el.hidden ? panel.id : null);
```

- [x] **Step 2: Wire chart-view**

In `public/js/chart-view.js`:
- import: `import { closeAvwapPanel, openAvwapPanel, avwapPanelId } from './avwap-panel.js';`
- add after line 361: `<button data-db="avwap" title="${t('common.settings')}" aria-label="${t('common.settings')}" hidden>${ICON_GEAR}</button>`
- in the click handler after the `fib` branch: `if (act === 'avwap') this.toggleAvwapPanel(e.target.closest('[data-db="avwap"]'));`
- in the `tpl` branch (line 723) add `closeAvwapPanel();`
- add method after `toggleFibPanel`:
```js
  toggleAvwapPanel(anchor) {
    const d = this.drawings.selected;
    if (!d || d.type !== 'avwap') return;
    if (avwapPanelId() === d.id) { closeAvwapPanel(); return; }
    closeFibPanel(); closeSettings(); closeDrawTemplates();
    openAvwapPanel(anchor, d, {
      onChange: (avwap) => this.drawings.updateSelected({ avwap }),
      onReset: () => this.drawings.updateSelected({ avwap: undefined }),
    });
  }
```
- in `openPointEditorFor` (line 764) add `closeAvwapPanel();`
- in `showDrawBar`: add `if (!d || avwapPanelId() !== d.id) closeAvwapPanel();` after the Fib panel-close line, then **add** a new gear-visibility line directly below the existing Fib gear line — keep that line unchanged:
  `bar.querySelector('[data-db="avwap"]').hidden = d.type !== 'avwap';`
  (The existing Fib line at ~819 must remain `bar.querySelector('[data-db="fib"]').hidden = d.type !== 'fib';`.)

- [x] **Step 3: Add translations**

New keys in all 10 dictionaries: `avwap.bands`, `avwap.sigma1`, `avwap.sigma2`, `avwap.sigma3`, `avwap.bandColor`, `avwap.fill`. Use genuine translations, not identical English phrases — `test/i18n.test.mjs` rejects those. Suggested English: "Deviation bands", "1σ", "2σ", "3σ", "Band colour", "Fill bands".

- [x] **Step 4: Update README**

In the Levels bullet of the drawing-tools section, append: "An anchored VWAP can also show selectable 1σ/2σ/3σ deviation bands (volume-weighted standard deviation), with its own gear panel."

- [x] **Step 5: Verify**

Run: `node test/i18n.test.mjs && npm test`
Expected: i18n parity passes; full suite passes.
Then in the running dev server (`http://127.0.0.1:5173`): place an AVWAP, open its gear, toggle bands and colour; confirm repaint and no console errors.

- [x] **Step 6: Commit** (after user approval)

```bash
git add public/js/avwap-panel.js public/js/chart-view.js public/js/lang README.md
git commit -m "feat: add anchored VWAP deviation band settings panel"
```

---

### Task 6: Final verification

**Files:** none (verification only)

- [x] **Step 1:** Run `npm test` — expect exit 0.
- [x] **Step 2:** Browser check — bands toggle on/off, colour change, drag anchor recomputes, no console errors.
- [x] **Step 3:** Confirm no worktree was used and no commit was made without approval.
