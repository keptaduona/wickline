// The watchlist's column widths and order (#92): every data column has a handle at its right
// edge to drag-resize; drag a header to reorder. The layout rules and saved data live in
// watchlist.js; this file handles the header DOM, pointer and keyboard, and tells the QuoteList
// the order. Saved as "watchlistColumns": { order: [...], widths: { sym, last, abs, pct } }.

import { t } from './i18n.js';
import {
  WL_ACTION_WIDTH, WL_COL_MAX, WL_COL_MIN, WL_DEFAULT_ORDER, WL_DEFAULT_WIDTHS,
  clampColumnWidth, cleanColumnLayout, columnTracks, fitColumnWidths, moveColumn,
} from './watchlist.js';

const DRAG_START = 5; // pixels the pointer moves before a press on a header becomes a reorder
const KEY_STEP = 4; // pixels per arrow key on a resize handle
const KEY_STEP_BIG = 16; // with Shift
const LABELS = { sym: 'common.symbol', last: 'common.last', abs: 'wl.abs', pct: 'common.changePct' };
const RESIZABLE = WL_DEFAULT_ORDER;

export class WatchlistColumns {
  /**
   * header: the .wl-cols-abs element with one .wl-col[data-col] per column;
   * panel: the element that gets the --wl-cols track list (the watchlist side panel);
   * list: the QuoteList whose rows follow the column order;
   * initial: saved { order, widths } or null (cleaned here);
   * save(layout): stores a changed layout.
   */
  constructor({ header, panel, list, initial, save }) {
    this.header = header;
    this.panel = panel;
    this.list = list;
    this.save = save;
    this.layout = cleanColumnLayout(initial);
    this.cols = new Map([...header.querySelectorAll('.wl-col')].map((el) => [el.dataset.col, el]));
    this.handles = new Map();
    this.dropLine = null;
    this.drag = null;
    this.resize = null;
    this.swallowClick = false;
    this.addHandles();
    this.bindHeader();
    this.applyLayout();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.drag && !this.resize) this.applyWidths();
      });
      this.resizeObserver.observe(header);
    }
    // Esc cancels a header drag before the chart or panel shortcuts see it.
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.drag?.active) {
        e.preventDefault();
        e.stopPropagation();
        this.finishDrag(false);
      }
    }, true);
  }

  addHandles() {
    for (const id of RESIZABLE) {
      const col = this.cols.get(id);
      if (!col) continue;
      const h = document.createElement('span');
      h.className = 'wl-col-resize';
      h.dataset.col = id;
      h.tabIndex = 0;
      h.setAttribute('role', 'separator');
      h.setAttribute('aria-orientation', 'vertical');
      h.setAttribute('aria-label', t('wl.col.resize', { column: t(LABELS[id]) }));
      h.title = t('wl.col.resizeTip');
      h.setAttribute('aria-valuemin', String(WL_COL_MIN));
      h.setAttribute('aria-valuemax', String(WL_COL_MAX));
      col.append(h);
      this.handles.set(id, h);
      h.addEventListener('pointerdown', (e) => this.startResize(e, h));
      h.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.resetColumn(id);
      });
      h.addEventListener('keydown', (e) => this.onHandleKey(e, id));
    }
  }

  bindHeader() {
    const h = this.header;
    // A reorder that ends over a sort header must not also sort.
    h.addEventListener('click', (e) => {
      if (!this.swallowClick) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
    h.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.wl-col-resize')) return;
      const col = e.target.closest('.wl-col');
      if (!col || !this.cols.has(col.dataset.col)) return;
      if (this.drag) this.finishDrag(false);
      const d = {
        id: col.dataset.col, col, from: this.layout.order.indexOf(col.dataset.col),
        pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, active: false, to: null,
      };
      // Watch the pointer on the window: the header is only 26px tall, so a drag that leaves
      // that narrow band must still follow the pointer and finish where it is released.
      d.move = (ev) => { if (ev.pointerId === d.pointerId) this.onDragMove(ev); };
      d.up = (ev) => { if (ev.pointerId === d.pointerId) this.finishDrag(true); };
      d.cancel = (ev) => { if (ev.pointerId === d.pointerId) this.finishDrag(false); };
      d.blur = () => this.finishDrag(false);
      this.drag = d;
      window.addEventListener('pointermove', d.move);
      window.addEventListener('pointerup', d.up);
      window.addEventListener('pointercancel', d.cancel);
      window.addEventListener('blur', d.blur);
    });
  }

  // --- applying the layout -----------------------------------------------------

  /** Content width available to all tracks: the grid's content box minus the gaps between tracks. */
  availableTracks() {
    const width = this.header.getBoundingClientRect().width;
    if (!width) return 0; // hidden (the panel is closed or on another tab)
    const cs = getComputedStyle(this.header);
    const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const gap = parseFloat(cs.columnGap) || parseFloat(cs.gap) || 0;
    // One gap fewer than there are tracks; the tracks are the data columns plus the remove column.
    return Math.max(0, width - pad - gap * this.layout.order.length);
  }

  shownWidths(layout = this.layout) {
    const available = this.availableTracks();
    return available > 0 ? fitColumnWidths(layout.order, layout.widths, available) : { ...layout.widths };
  }

  applyWidths(layout = this.layout, refit = true) {
    const widths = this.shownWidths(layout);
    this.panel.style.setProperty('--wl-cols', columnTracks(layout.order, widths));
    this.updateHandles(layout);
    if (refit) this.list.refit?.();
  }

  updateHandles(layout = this.layout) {
    const shown = this.shownWidths(layout);
    for (const [id, h] of this.handles) {
      h.setAttribute('aria-valuenow', String(Math.round(shown[id] ?? WL_DEFAULT_WIDTHS[id])));
      h.setAttribute('aria-valuemax', String(Math.max(WL_COL_MIN, this.maxWidthFor(id, layout))));
    }
  }

  applyLayout() {
    for (const id of this.layout.order) {
      const col = this.cols.get(id);
      if (col) this.header.append(col);
    }
    if (this.dropLine) this.header.append(this.dropLine);
    this.applyWidths(this.layout, false);
    this.list.setColumns(this.layout.order);
  }

  /** The widest the column can be without pushing another column or the remove column out. */
  maxWidthFor(id, layout = this.layout) {
    const available = this.availableTracks();
    if (!available) return WL_COL_MAX;
    const others = layout.order.reduce((sum, col) => (
      col === id ? sum : sum + (layout.widths[col] ?? WL_DEFAULT_WIDTHS[col] ?? 0)
    ), 0);
    const room = Math.floor(available - WL_ACTION_WIDTH - others);
    return Math.max(WL_COL_MIN, Math.min(WL_COL_MAX, room));
  }

  setColumnWidth(id, value) {
    const width = clampColumnWidth(value, WL_COL_MIN, this.maxWidthFor(id));
    if (width == null || width === this.layout.widths[id]) return;
    this.layout = { order: [...this.layout.order], widths: { ...this.layout.widths, [id]: width } };
    this.applyWidths();
    this.save(this.layout);
  }

  resetColumn(id) {
    const width = WL_DEFAULT_WIDTHS[id];
    if (this.layout.widths[id] === width) return;
    this.layout = { order: [...this.layout.order], widths: { ...this.layout.widths, [id]: width } };
    this.applyWidths();
    this.save(this.layout);
  }

  // --- resizing a column -------------------------------------------------------

  startResize(e, handle) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const id = handle.dataset.col;
    try { handle.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ }
    handle.classList.add('dragging');
    document.body.classList.add('wl-col-resizing');
    const startWidth = this.shownWidths()[id] ?? this.layout.widths[id];
    const res = { id, pointerId: e.pointerId, x0: e.clientX, startWidth, preview: null };
    this.resize = res;

    const move = (ev) => {
      if (ev.pointerId !== res.pointerId) return;
      ev.preventDefault();
      const width = clampColumnWidth(res.startWidth + ev.clientX - res.x0, WL_COL_MIN, this.maxWidthFor(id));
      if (width == null) return;
      if (res.preview?.widths[id] === width) return;
      res.preview = { order: [...this.layout.order], widths: { ...this.layout.widths, [id]: width } };
      this.applyWidths(res.preview);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', onKey, true);
      try { if (handle.hasPointerCapture(res.pointerId)) handle.releasePointerCapture(res.pointerId); } catch { /* synthetic */ }
      handle.classList.remove('dragging');
      document.body.classList.remove('wl-col-resizing');
      this.resize = null;
    };
    const end = (ev) => {
      if (ev.pointerId !== res.pointerId) return;
      cleanup();
      if (res.preview && res.preview.widths[id] !== this.layout.widths[id]) {
        this.layout = res.preview;
        this.applyWidths();
        this.save(this.layout);
      } else {
        this.applyWidths();
      }
    };
    const cancel = (ev) => {
      if (ev.pointerId !== res.pointerId) return;
      cleanup();
      this.applyWidths(); // back to the committed layout
    };
    const onKey = (ev) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      cleanup();
      this.applyWidths(); // Esc cancels the resize and restores the committed width
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', onKey, true);
  }

  onHandleKey(e, id) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    let width = null;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const step = (e.shiftKey ? KEY_STEP_BIG : KEY_STEP) * (e.key === 'ArrowRight' ? 1 : -1);
      width = (this.layout.widths[id] ?? WL_DEFAULT_WIDTHS[id]) + step;
    } else if (e.key === 'Home') {
      width = WL_DEFAULT_WIDTHS[id];
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    this.setColumnWidth(id, width);
  }

  // --- reordering columns ------------------------------------------------------

  onDragMove(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.active) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < DRAG_START) return;
      d.active = true;
      try { this.header.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer */ }
      d.col.classList.add('dragging');
      this.header.classList.add('wl-cols-dragging');
      document.body.classList.add('wl-col-dragging');
    }
    e.preventDefault();
    const order = this.layout.order;
    const boxes = order.map((id) => this.cols.get(id).getBoundingClientRect());
    let to = boxes.length;
    for (let i = 0; i < boxes.length; i++) {
      if (e.clientX < boxes[i].left + boxes[i].width / 2) { to = i; break; }
    }
    d.to = to;
    const next = moveColumn(order, d.from, to);
    if (next.every((id, i) => id === order[i])) { this.showDrop(null); return; }
    const header = this.header.getBoundingClientRect();
    const x = (to < boxes.length ? boxes[to].left : boxes[boxes.length - 1].right) - header.left;
    this.showDrop(x);
  }

  showDrop(x) {
    if (x == null) {
      if (this.dropLine) this.dropLine.hidden = true;
      return;
    }
    if (!this.dropLine) {
      this.dropLine = document.createElement('div');
      this.dropLine.className = 'wl-col-drop';
      this.header.append(this.dropLine);
    }
    this.dropLine.hidden = false;
    this.dropLine.style.left = `${x}px`;
  }

  finishDrag(commit) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    window.removeEventListener('pointermove', d.move);
    window.removeEventListener('pointerup', d.up);
    window.removeEventListener('pointercancel', d.cancel);
    window.removeEventListener('blur', d.blur);
    if (!d.active) return;
    try { if (this.header.hasPointerCapture(d.pointerId)) this.header.releasePointerCapture(d.pointerId); } catch { /* synthetic */ }
    d.col.classList.remove('dragging');
    this.header.classList.remove('wl-cols-dragging');
    document.body.classList.remove('wl-col-dragging');
    this.showDrop(null);
    this.swallowClick = true;
    setTimeout(() => { this.swallowClick = false; }, 0);
    if (!commit || d.to == null) return;
    const next = moveColumn(this.layout.order, d.from, d.to);
    if (next.every((id, i) => id === this.layout.order[i])) return;
    this.layout = { order: next, widths: { ...this.layout.widths } };
    this.applyLayout();
    this.save(this.layout);
  }
}
