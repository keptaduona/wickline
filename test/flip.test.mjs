// Flip state: saved with workspace, toggled without touching series/calculations.
// Run: node test/flip.test.mjs
import assert from 'node:assert/strict';
import { store } from '../public/js/util.js';
globalThis.window = new EventTarget();
const { ChartView, normalizeChartState, cloneChartState } = await import('../public/js/chart-view.js');
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

function view(state = {}) {
  const changes = [];
  const v = Object.create(ChartView.prototype);
  v.state = normalizeChartState(state);
  v.destroyed = false;
  v.rebuilding = false;
  v.changes = 0;
  v.hooks = { onChange(x) { assert.equal(x, v); v.changes++; changes.push(x); } };
  // price scales record invertScale calls instead of reaching LWC
  const scales = new Map();
  const make = () => { const s = { opts: {} }; s.applyOptions = (o) => { Object.assign(s.opts, o); }; return s; };
  scales.set('main', make());
  scales.set('ema', make());
  scales.set('volume', make());
  v.main = { priceScale: () => scales.get('main') };
  v.live = new Map([
    ['ema', { def: { scale: undefined }, series: [{ api: { priceScale: () => scales.get('ema') } }] }],
    ['volume', { def: { scale: 'volume' }, series: [{ api: { priceScale: () => scales.get('volume') } }] }],
  ]);
  v.applyInversion(); // mirror renderAll in real usage
  return { v, scales, changes };
}

ok('normalizeChartState defaults inverted to false', () => {
  assert.equal(normalizeChartState({}).inverted, false);
  assert.equal(normalizeChartState({ inverted: undefined }).inverted, false);
  assert.equal(normalizeChartState({ inverted: null }).inverted, false);
  assert.equal(normalizeChartState({ inverted: true }).inverted, true);
  assert.equal(normalizeChartState({ inverted: 1 }).inverted, true);
});

ok('setInverted toggles state, applies to non-volume scales, and fires onChange', () => {
  const { v, scales, changes } = view({ inverted: false });
  assert.equal(scales.get('main').opts.invertScale, false);
  assert.equal(scales.get('ema').opts.invertScale, false);  // applyInversion ran in view()
  assert.equal(scales.get('volume').opts.invertScale, undefined); // volume skipped

  v.setInverted(true);
  assert.equal(v.state.inverted, true);
  assert.equal(scales.get('main').opts.invertScale, true);
  assert.equal(scales.get('ema').opts.invertScale, true);
  assert.equal(scales.get('volume').opts.invertScale, undefined, 'volume scale stays upright');
  assert.equal(changes.length, 1);

  v.setInverted(false);
  assert.equal(v.state.inverted, false);
  assert.equal(scales.get('main').opts.invertScale, false);
  assert.equal(changes.length, 2);
});

ok('setInverted is idempotent and does not rebuild series', () => {
  const { v } = view({ inverted: true });
  let rebuilt = 0;
  v.rebuildSeries = () => { rebuilt++; };
  v.setInverted(true);
  assert.equal(rebuilt, 0, 'no series rebuild on toggle');
});

ok('cloned state carries inverted independently', () => {
  const a = normalizeChartState({ inverted: true });
  const b = cloneChartState(a);
  b.inverted = false;
  assert.equal(a.inverted, true);
});

ok('saved workspace round-trips inverted per chart', () => {
  const saved = new Map();
  globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  const workspace = {
    layout: '1',
    charts: [normalizeChartState({ inverted: true }), normalizeChartState()],
  };
  store.set('workspace', workspace);
  const restored = store.get('workspace', null).charts.map(normalizeChartState);
  assert.deepEqual(restored.map((s) => s.inverted), [true, false]);
  delete globalThis.localStorage;
});

console.log(`flip: ${n} checks passed`);
