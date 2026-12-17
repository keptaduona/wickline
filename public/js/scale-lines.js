// The guide lines a price scale can show (previous close, day high/low) as
// plain values, so what each line is and when it exists is unit-tested without the chart
// (test/scale-lines.test.mjs). ChartView draws them as price lines on the main series
// and translates the short titles there.

const DAY = 86400;
const dayOf = (t) => Math.floor(t / DAY);

/**
 * The lines for `bars` (time-sorted; the last bar is the one on screen), as
 * [{ key, price, title }]. A line is left out when the loaded history cannot know it:
 * - prevClose: the last close of an earlier day (on daily bars, the previous bar);
 * - dayHigh/dayLow: the extremes of the last bar's day.
 */
export function scaleLines(bars, { prevClose = false, dayHL = false } = {}) {
  const out = [];
  const n = bars?.length || 0;
  if (!n) return out;
  const last = bars[n - 1];
  const today = dayOf(last.time);
  if (prevClose) {
    let close = null;
    for (let i = n - 2; i >= 0; i--) {
      if (dayOf(bars[i].time) < today) { close = bars[i].close; break; }
    }
    if (Number.isFinite(close)) out.push({ key: 'prevClose', price: close, title: 'PC' });
  }
  if (dayHL) {
    let hi = -Infinity, lo = Infinity;
    for (let i = n - 1; i >= 0 && dayOf(bars[i].time) === today; i--) {
      hi = Math.max(hi, bars[i].high); lo = Math.min(lo, bars[i].low);
    }
    if (Number.isFinite(hi)) out.push({ key: 'dayHigh', price: hi, title: 'H' });
    if (Number.isFinite(lo)) out.push({ key: 'dayLow', price: lo, title: 'L' });
  }
  return out;
}
