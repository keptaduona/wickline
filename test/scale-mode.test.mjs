// Price-scale state: saved-layout migration, compare forcing, and the frozen
// lock. ChartView methods run on a bare prototype with fake price scales, so
// no chart is created (same pattern as test/indicator-legend.test.mjs).
// Run: node test/scale-mode.test.mjs
import assert from 'node:assert/strict';
globalThis.window = new EventTarget();
const { ChartView, normalizeChartState } = await import('../public/js/chart-view.js');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

function fakeScale(range = null) {
  return {
    range,
    auto: null,
    applied: null,
    visibleSet: null,
    getVisibleRange() { return this.range; },
    setAutoScale(on) { this.auto = on; },
    setVisibleRange(r) { this.visibleSet = r; },
    applyOptions(o) { this.applied = o; },
  };
}

function view({ scaleMode = 'normal', compares = 0, lock = false, range = null } = {}) {
  const v = Object.create(ChartView.prototype);
  v.state = normalizeChartState({ indicators: [], scaleMode });
  v.state.lockScale = lock;
  v.state.invertScale = false;
  v.compareEntries = new Map(Array.from({ length: compares }, (_, i) => [`S${i}`, {}]));
  v.lockRange = null;
  const psRight = fakeScale(range);
  const psMain = fakeScale(range);
  v.chart = { priceScale: () => psRight };
  v.main = { priceScale: () => psMain };
  return { v, psRight, psMain };
}

ok('saved layouts migrate logScale to the log mode', () => {
  assert.equal(normalizeChartState({ indicators: [], logScale: true }).scaleMode, 'log');
  assert.equal(normalizeChartState({ indicators: [], logScale: false }).scaleMode, 'normal');
  assert.equal(normalizeChartState({ indicators: [], scaleMode: 'percent' }).scaleMode, 'percent');
  assert.equal(normalizeChartState({ indicators: [], scaleMode: 'indexed' }).scaleMode, 'indexed');
  assert.equal(normalizeChartState({ indicators: [], scaleMode: 'bogus', logScale: true }).scaleMode, 'log');
  assert.equal(normalizeChartState({ indicators: [], scaleMode: 'bogus' }).scaleMode, 'normal');
});

ok('without compares the stored mode applies as-is', () => {
  for (const m of ['normal', 'log', 'percent', 'indexed']) {
    assert.equal(view({ scaleMode: m }).v.scaleModeApplied(), m, m);
  }
});

ok('with compares, log/percent/normal all apply as percent; indexed still wins', () => {
  for (const m of ['normal', 'log', 'percent']) {
    assert.equal(view({ scaleMode: m, compares: 1 }).v.scaleModeApplied(), 'percent', m);
  }
  assert.equal(view({ scaleMode: 'indexed', compares: 1 }).v.scaleModeApplied(), 'indexed');
});

ok('applyScaleMode never touches autoscale (a dragged axis must survive renders)', () => {
  const { v, psMain } = view({ scaleMode: 'log', lock: false });
  v.applyScaleMode();
  assert.equal(psMain.auto, null);
  assert.ok(psMain.applied && 'mode' in psMain.applied, 'mode was applied');
  const locked = view({ scaleMode: 'log', lock: true, range: { from: 10, to: 20 } });
  locked.v.applyScaleMode();
  assert.equal(locked.psMain.auto, null, 'even locked, renders do not call setAutoScale');
});

ok('locking freezes the range visible at toggle time and restores it after loads', () => {
  const { v, psRight, psMain } = view({ range: { from: 100, to: 200 } });
  v.toggleScaleLock(true);
  assert.equal(v.state.lockScale, true);
  assert.deepEqual(v.lockRange, { from: 100, to: 200 });
  assert.equal(psMain.auto, false);
  assert.deepEqual(psMain.visibleSet, { from: 100, to: 200 });
  // A later render re-applies the SAME captured range, not whatever the
  // (possibly stale) scale reports now.
  psMain.range = { from: 999, to: 1001 };
  v.applyScaleLock();
  assert.deepEqual(psMain.visibleSet, { from: 100, to: 200 });
  assert.equal(psRight.auto, null, 'capture reads the right scale but does not drive it');
});

ok('an invalid captured range is ignored instead of applied', () => {
  for (const bad of [null, { from: 50, to: 50 }, { from: 60, to: 50 }, { from: NaN, to: 10 }]) {
    const { v, psMain } = view({ range: bad });
    v.toggleScaleLock(true);
    assert.equal(psMain.auto, false, 'auto-scale is still stopped');
    assert.equal(psMain.visibleSet, null, `range ${JSON.stringify(bad)} not applied`);
  }
});

ok('unlocking clears the frozen range and restores auto-scale', () => {
  const { v, psRight, psMain } = view({ range: { from: 1, to: 2 } });
  v.toggleScaleLock(true);
  v.toggleScaleLock(false);
  assert.equal(v.state.lockScale, false);
  assert.equal(v.lockRange, null);
  assert.equal(psMain.auto, true, 'the main series scale drives autoscale');
  assert.equal(psRight.auto, null, 'the chart right scale is not driven separately');
});

console.log(`scale-mode: ${n} checks passed`);
