# Script drawings

This PR adds bounded drawings to current main, where grouped/keyed settings from #34 are already merged. Drawing scripts work with both existing positional inputs and keyed/grouped inputs; the settings implementation remains unchanged. ICT Pro's settings UI is provided by main, while its drawing output needs this API.

A complete drawing-only example using the existing input API:

```js
indicator('Range', {overlay:true});
const enabled = input('Show range', true);
const color = input('Range color', '#5897ff', {type:'color'});
const caption = input('Caption', 'Range.H');
if (enabled && n > 1) {
  draw.box(0, high[0], n - 1, low[0], {color, opacity:15});
  draw.line(0, high[0], n - 1, high[0], {color, style:'dashed'});
  draw.text(n - 1, high[0], {text:caption, color, position:'below', avoidOverlap:true});
  draw.vline(0, {text:'Start', color, avoidOverlap:true});
  draw.table([['Bars', n], ['First high', high[0]]], {position:'bottomRight'});
}
```

## Bounded geometry

```js
draw.box(firstIndex, high, lastIndex, low, {color:'#5897ff', opacity:15, borderWidth:1});
draw.line(firstIndex, high, endIndex, high, {color:'#5897ff', width:1, style:'dashed'});
draw.text(endIndex, high, {text:'ASIA.H', color:'#5897ff', fontSize:10, position:'below', align:'left'});
draw.vline(index, {color:'#5897ff', width:1, style:'dotted', text:'09:30'});
draw.table([['Session','Range'],['ASIA','12.00']], {position:'topRight', fontSize:10});
```

All anchors are observed bar indices, not future bars. Invalid/noninteger/out-of-range indices and nonfinite prices are skipped. Width is 1–4; box border width 0–4; opacity 0–100; font size 8–24; text 40 characters. Line styles are `solid`, `dashed`, `dotted`. Text positions are `right` (middle baseline), `above` (bottom baseline at price y−4 CSS px), `below` (top baseline at price y+4). Alignment is `left` (x+6), `right` (x−6), or `center` (exact x).

There are at most 512 geometry objects and one table per run. A table has at most 24 rows ×8 cells, with 40 characters per cell, and supports the four `topRight`, `topLeft`, `bottomRight`, `bottomLeft` corners. Table foreground/background default to the current chart theme. Worker over-budget calls fail explicitly; the page independently bounds and validates untrusted results.

Independent table glyph-clipping correction (also applies without `avoidOverlap`): column widths reserve the union of measured ink and advance, taking each column's left/right extrema across all rows separately, plus 1 CSS px safety on each side. A matching common paint inset protects left-overhanging glyphs; measurement uses the same font, left alignment and middle baseline as painting. Tables retain their corner anchors, padding/gaps, plain text, colors and font sizes. Their outer width still respects the pane limit; narrow panes retain per-cell clipping rather than allowing text to overwrite adjacent columns. Collision obstacles use this same table layout.

Geometry-only overlays attach directly to the main price series. Boxes draw below candles; lines/text/table above them. They reproject through the real chart time/price transforms on every repaint, are clipped to the pane, and add **no series, OHLC points, price-axis labels or autoscale provider**. Text whose anchor leaves the visible pane is skipped rather than pinned to an edge. Hidden entries, rebuilds, errors, symbol/timeframe resets and removal clear or hide their geometry. Without an overlay or a first plot, a pane-only drawing script has no series to attach to.

## Opt-in text collision avoidance

```js
// Labels at equal or nearly equal prices keep their identity and real price/time anchors.
draw.text(lastIndex, pdl, {text:'PDL', fontSize:10, position:'below', avoidOverlap:true});
draw.text(lastIndex, nyamLow, {text:'NYAM Low', fontSize:10, position:'below', avoidOverlap:true});
// Only this nonempty vertical-line caption opts in; its actual time line never moves.
draw.vline(sessionIndex, {text:'09:30', color:'#008000', avoidOverlap:true});
```

Only boolean `avoidOverlap:true` opts in, on `draw.text` or a **nonempty `draw.vline` caption only**. Omission, `false`, strings and numbers retain the exact legacy drawing shape/coordinates, including the entire vertical line and its caption. Empty vline captions do not retain the flag. The worker and page independently enforce this rule. Existing text/font defaults, settings, markers, lines and boxes do not change; the separate table ink-clipping correction is described above.

An opted-in vline caption joins the same layout as opted-in price text, retaining its original caption and color at fixed `10px sans-serif`, left alignment and bottom baseline. Its preferred fill remains `(timeX + 4, paneHeight - 5)`; if that origin fits unobstructed in the pane, it paints at exactly that legacy origin. It can move horizontally or upward, never moving the actual full-height time line. Its real leader anchor is `(timeX, paneHeight - 1)`, the time line's final CSS pixel in the pane, **not a price**; there is no price-coordinate conversion or synthetic `p1`. Off-screen time anchors skip only the caption, retaining the original line drawing behavior. Non-opted vline captions remain fixed obstacles, even if those legacy captions overlap each other.

On each repaint the renderer measures the **actual current Canvas font, alignment and baseline**, including signed ink overhangs, and reserves both ink and advance bounds with at least 2 CSS px between labels/obstacles. It tries the original row horizontally first, then nearby rows on the same price-line side, before expanding the search across the pane. The 96px local preference is **not a displacement cap**. `below` never shifts above its original baseline/price line; `above` never shifts below it; `right` can use either direction. Input order deterministically breaks ties. No text is shrunk, truncated, replaced, merged, recolored or rounded.

Displaced names have thin dashed, same-color leaders to the **unchanged real anchor** and an anchor tick where it does not cover text. Leader segments skip other text/table areas instead of overprinting names. This screen-only layout is recomputed for pan, zoom, resize, price-scale and theme changes. It adds no data/series/axes/autoscale and never extends/moves the actual high/low lines, boxes, prices or times. Off-screen real anchors still skip entirely, never pin to edges or enter the overflow list.

Obstacles are other opted-in names/captions, legacy text, non-opted vertical-line captions and complete table rectangles **in the same script primitive**; obstacles are collected before placement, regardless of drawing order. Other scripts/primitives, chart legends, candles and arbitrary chart decorations are not globally rearranged. Legacy text itself never moves, even if legacy labels already overlap each other.

If the deterministic full-pane/same-side free-slot search still cannot place a name, it reports explicit `overflow` and **does not paint colliding text**. A native `+N` disclosure retains every overflow item's complete name/caption, drawing type, original time and original color swatch/code, with a keyboard-accessible scrolling list. Price-anchored text also retains its original price; vline captions have **no price field or invented price description**. Expanding it reserves its entire region and re-lays out the opted-in names. In the exceptional case that even the disclosure cannot fit among immutable obstacles, it uses the existing legend's normal document flow, without changing chart dimensions/scales. Hiding/detaching the primitive, clearing results or restoring sufficient space removes the disclosure. This is an auditable density fallback, not a claim of optimal rectangle packing or successful on-canvas placement.

After that complete free-slot search and disclosure reservation, a fitted name also enters the list if the disclosure's existing 1px protection hides its **true anchor** (`overflow-ui-obscures-anchor`) or removes a nonzero interval from its displaced leader (`overflow-ui-obscures-leader`). These reasons describe an unreadable association caused by this UI, **not** a claim that no text slot exists. The original name/caption, type, price (price text only), time, color and real anchor remain intact; no final paint point, bounds or leader are retained for these overflow entries. All other fitted names keep their exact positions. The fixed-size disclosure does not grow with `+N`, so the final list is committed once without a count/placement loop. No anchor, line or price/time geometry is moved, no text is shortened, and no hidden stroke is fabricated beneath the control. Ordinary text/table clipping and the no-disclosure path are unchanged.

For renderer diagnostics, `ScriptDrawings.textLayout` retains every opted-in item with its original `id` (drawing-array index), `type`, name/color/time (plus `p1` only for price text), true `anchorX`/`anchorY` (the time-line footer for vline captions), and `status: 'placed' | 'overflow' | 'offscreen'`. Placed entries include final fill point `x`/`y`, `dx`/`dy`, measured `bounds` and optional `leader: {from,to}`; overflow entries include a `reason` and retain their original measurements as `preferred`, with **no final `x`/`y`/`bounds`**, and must not be painted. `textObstacles` exposes the reserved rectangles. `textOverflow.element/bounds/mode` identify the owning disclosure and `pane`, `legend-flow` or `unavailable` mounting (the latter is for non-DOM hosts). The native elements use `data-script-text-overflow`, `data-script-text-overflow-summary`, `data-script-text-overflow-list` and per-item `data-script-text-index`; rows also retain `data-type`, `data-time`, `data-text` and `data-color`, with `data-price` only for price text. Identities are plain `textContent`, not HTML. These per-frame audit records are not script input/settings state.

## Community validation

The community sandbox validates the real worker output with the same bounded sanitizer as the chart. Drawing-only indicators count as output only when they have a host series: use `indicator('Name', {overlay:true})` to attach directly to the price chart, or provide a plot for a separate pane. Invalid drawings, logs and local notices do not count as chart output. Legacy plot/marker checks and sandbox permissions are unchanged.

Main already provides `time_utc` for UTC calculations; it is preserved unchanged. Drawing indices refer to the supplied chart bars, not UTC timestamps or shifted pixel coordinates. The historical community fixture remains 600 hourly bars starting at 1700000000 UTC seconds, with `timeframe.seconds === 3600` and zero timezone offset. Exact whole/half-hour session tests use a separate aligned fixture rather than changing those bars. Community approval also does not update installed desktop applications: scripts using these APIs need a release that includes them.

## Local notices

`notify(key,text)` requests a local in-app toast only (not an OS, network or trading alert). At most 20 notices per run; keys 80 characters and messages 200. Use stable unique event keys and emit only events on the current last bar. The host suppresses the first result, configuration/source/symbol/timeframe/history/restart changes, replay and hidden entries; repeated bar/key pairs are deduplicated with bounded memory. `ctx.noPlots` runs suppress geometry and notices. No browser permission is requested.
