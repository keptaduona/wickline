# Anchored VWAP deviation bands — design

Date: 2026-12-03
Branch: `feat/avwap-deviation-band` (from `main`)
Status: revised after independent spec review

## Goal

The existing anchored VWAP drawing shows only the average line. Extend it to optionally show
deviation bands around that line, so a user can see the range in which price has been accepting
since the anchor bar.

## Decisions made with the user

1. **Deviation measure** — volume-weighted standard deviation, matching the repo's existing
   `vwapBands` (`public/js/indicators.js:828`). Not a plain standard deviation, not a fixed
   percentage offset.
2. **Levels** — selectable multiples 1σ / 2σ / 3σ via checkboxes in a settings panel.
3. **Settings location** — a dedicated gear panel for the AVWAP drawing.
4. **Visual style** — for each enabled multiple, draw the upper and lower lines plus a translucent
   fill between them. The original VWAP line stays unchanged.

## Non-goals

- No change to the daily `vwapBands` indicator in `indicators.js`.
- No new drawing tool — this extends the existing `avwap` tool in place.
- No developing/rolling deviation series over time.
- No per-multiple color pickers; one band color, with alpha decreasing as the multiple grows.

## Important repository context

This branch starts from `main`. The fixed-range volume profile work lives on a separate, still-open
PR and is **not present here**. Therefore this spec uses only patterns that exist on `main`:
`fib.js` (pure settings + sanitizer), `fib-panel.js` (gear panel), and the existing gear button in
`chart-view.js`. No code or file from the VP branch is a dependency.

## Architecture

- `public/js/drawings.js`
  - Add a companion to `anchoredVwap(bars, from)` that returns `{ values, dev }` using the same
    typical price and volume weighting. The existing `anchoredVwap` export and its single-array
    return stay untouched, so current callers and tests keep working.
  - `DrawingLayer._vwap(d)` caches `{ from, values, dev, bands }` where `bands` is
    `{ 1: { upper: number[], lower: number[] }, 2: ..., 3: ... }`; each array spans every bar from
    the anchor to the newest bar (same length as `values`). Rendering slices the visible range.
    The cache key **appends** a serialized settings token (sorted multiples, color, fill flag) to the
    existing key components (`from`, bar count, first/last time, last close) — it does not replace
    them. The existing `d._vwapBars !== bars` guard stays, so dragging the anchor or receiving new
    bars still invalidates. Use a values token, not `String(d.avwap)` — `Object.assign` replaces the
    object and `${d.avwap}` would always be `[object Object]`.
  - `_drawItem` case `avwap`: draw bands first inside `ctx.save()/ctx.restore()` so dash, alpha and
    styles cannot leak into the main VWAP line or its label; then draw the existing line and label.
  - `_handles` and `_distance` continue to use only the anchor point on the VWAP line. The bands add
    **no** hit targets: clicking an upper/lower line away from VWAP must not select or erase.
- `public/js/avwap-settings.js` (new) — defaults and `avwapOf(d)`, following `fibOf`:
  `{ multiples: [], color: '#4FA3F7', fill: true }`. Default `multiples: []` is critical so legacy
  saved AVWAPs render exactly as before. Input multiples are filtered to `{1,2,3}`, deduped and
  sorted ascending; colors must match `/^#[0-9a-f]{6}$/i` (the same rule as `fib.js:23`), because
  `rgba()` only parses 6-digit hex.
- `public/js/avwap-panel.js` (new) — gear panel mirroring `fib-panel.js`: three checkboxes, one color
  input, one fill checkbox, outside-click and Escape handling, and the same positioning logic.
- `public/js/chart-view.js`
  - Add a **new** button `data-db="avwap"` next to the Fib gear (do not overload the Fib button);
    show it only for `avwap`, keep `data-db="fib"` for `fib`.
  - Click routing dispatches on `data-db`: `avwap` → new panel, `fib` → existing panel.
  - Close the new panel alongside the Fib/point editor/templates close sites; its own outside-click
    selector must be `[data-db="avwap"]`.
- Language dictionaries (10 files) — genuinely translated labels; `test/i18n.test.mjs` requires
  exact key parity and rejects identical multi-word English strings in non-English dicts.
- `README.md` — mention the AVWAP bands in the drawing-tools section.

## Math

Accumulate from the anchor bar, using the first typical price as a fixed base for numerical
stability (the offset trick already used by `vwapBands`):

```
tp   = (high + low + close) / 3
base = tp at the anchor bar
w    = volume > 0 ? volume : (no volume anywhere in range ? 1 : 0)
pv   += (tp - base) * w
pv2  += (tp - base)^2 * w
vol  += w
mean  = vol > 0 ? base + pv / vol : tp
dev   = vol > 0 ? sqrt(max(pv2 / vol - (pv / vol)^2, 0)) : 0
upper(k) = mean + k * dev
lower(k) = mean - k * dev
```

The `vol > 0` guards are required: a zero-volume prefix otherwise yields `0/0` → NaN and regresses
the existing `anchoredVwap` test. `values` must stay identical to `anchoredVwap` on the same bars.

## Rendering

- Draw only the visible logical range, like the current AVWAP renderer: slice the anchor→newest
  arrays from the first visible bar to the last visible bar (clamped to the array).
- Fill: one path per enabled multiple, upper along the visible slice then lower back, filled with
  the configured color at alpha 0.10 / 0.06 / 0.04 for 1σ / 2σ / 3σ.
- Lines: dashed upper/lower along the same visible slice in the configured color at alpha
  0.75 / 0.55 / 0.4.
- The existing VWAP line and its `AVWAP <price>` label are drawn after the bands, outside the saved
  canvas state, and are unchanged.

## Testing

Add tests to **existing files** so `npm test` runs them without a package.json change
(`test/drawings.test.mjs`, and `test/indicators.test.mjs` only if needed for parity):

- `dev >= 0`; zero-volume prefix → `dev === 0`, no NaN, `values` identical to `anchoredVwap`.
- Parity with `vwapBands(bars).dev` for a single-day series (decision 1 claims the same measure).
- `avwapOf({})` → `multiples: []`; a legacy drawing produces zero band draw calls.
- Invalid/duplicate/out-of-range multiples normalize to a sorted subset of `{1,2,3}`; invalid
  colors fall back to the default.
- Cache invalidates on setting changes; rendering emits fill + lines only for enabled multiples.
- Bands add no hit targets — clicking an upper/lower line away from VWAP does not select or erase
  (protect `_distance` and `test/middle-mouse-eraser.test.mjs`).
- Browser verification: select an AVWAP, open its gear, toggle 1/2/3 and change color; chart
  repaints, console clean.

## Risks / tradeoffs

- Three band pairs plus fill can be dense on a small chart; alpha scaling mitigates it and all bands
  are opt-in.
- Volume-weighted deviation from OHLCV is an estimate, like the profile work: true deviation needs
  tick data. Documented in a code comment.
- The new panel adds one more settings module; it follows two existing `main` examples (`fib-panel`,
  `point-editor`), so the duplication is deliberate rather than abstracted prematurely.
