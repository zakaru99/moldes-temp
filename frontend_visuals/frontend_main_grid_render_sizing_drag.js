// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ---- Column sizing + Excel-like resize handles (main grid only) ----
const MIN_COL_WIDTH_PX = 10; // hard minimum width for all main-grid columns
const AUTOFIT_MAX_COL_WIDTH_PX = 700; // user-facing cap for dblclick + initial auto-fit
let colResizeState = null; // { key, index, startX, startWidth, minWidth, active }
let rowResizeState = null; // { startY, startHeight, minHeight, active }
let colDragState = null; // { key, th, region, startX, startY, lastX, lastY, startIndex, curIndex, minIndex, maxIndex, pointerOffsetX, dragX, active, moved, raf }
let _colDragSuppressClickUntil = 0;
let _defaultRowHeightPx = null; // baseline (natural) row height so checkboxes are not cramped
let _minRowHeightPx = null; // hard lower bound for user row-height resizing
let _minRowHeightThemeKey = null;
let _mdFrozenResizeRaf = 0;
let _mdFrozenResizePending = false;
let _mdFrozenResizeNeedsColOffsets = false;

// If the window loses focus mid-drag/mid-resize, some browsers won't deliver the mouseup
// event. Install global guards so we always cleanup listeners + transient styles.
let _mdMouseOpsGuardsInstalled = false;
function _mdInstallMouseOpsGuards(){
  if (_mdMouseOpsGuardsInstalled) return;
  _mdMouseOpsGuardsInstalled = true;
  try{ window.addEventListener('blur', _mdCancelMouseOpsOnBlur); }catch(_){ }
  try{ document.addEventListener('keydown', _mdCancelMouseOpsOnEsc, true); }catch(_){ }
}
function _mdCancelMouseOpsOnBlur(){
  try{ _mdCancelActiveMouseOps('blur'); }catch(_){ }
}
function _mdCancelMouseOpsOnEsc(ev){
  try{
    if (!ev || ev.key !== 'Escape') return;
    if (!colDragState && !colResizeState && !rowResizeState) return;
    _mdCancelActiveMouseOps('escape');
    try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
  }catch(_){ }
}
function _mdCancelActiveMouseOps(_reason){
  const dummyEv = { preventDefault: () => {}, stopPropagation: () => {} };
  try{ if (colDragState) onColDragEnd(dummyEv); }catch(_){ }
  try{ if (colResizeState) onColumnResizeEnd(dummyEv); }catch(_){ }
  try{ if (rowResizeState) onRowResizeEnd(dummyEv); }catch(_){ }
}
try{ _mdInstallMouseOpsGuards(); }catch(_){ }

function ensureMinRowHeightPx(){
  try{
    const themeKey = String(document.documentElement.getAttribute('data-theme') || '');
    if (typeof _minRowHeightPx === 'number' && _minRowHeightPx > 0 && _minRowHeightThemeKey === themeKey){
      return _minRowHeightPx;
    }

    let minH = 24;
    try{
      const v = getComputedStyle(document.documentElement).getPropertyValue('--row-h-min');
      const n = parseFloat(v);
      if (Number.isFinite(n) && n > 0){
        minH = n;
      }
    }catch(_){ }

    // Hard clamp: avoid unusable 0/negative values from misconfiguration.
    if (!Number.isFinite(minH) || minH <= 0) minH = 24;

    _minRowHeightPx = minH;
    _minRowHeightThemeKey = themeKey;
    return _minRowHeightPx;
  }catch(_){
    _minRowHeightPx = 24;
    _minRowHeightThemeKey = null;
    return 24;
  }
}

function ensureDefaultRowHeightPx(){
  try{
    if (typeof _defaultRowHeightPx === 'number' && _defaultRowHeightPx > 0){
      return _defaultRowHeightPx;
    }
    try{
      const v = getComputedStyle(document.documentElement).getPropertyValue('--row-h');
      const n = parseFloat(v);
      if (Number.isFinite(n) && n > 0){
        _defaultRowHeightPx = n;
        return _defaultRowHeightPx;
      }
    }catch(_){ }
    if (tbody){
      // Skip virtual spacer rows; measure the first real data row instead.
      const tr0 = tbody.querySelector('tr.md-row');
      if (tr0){
        const rect = tr0.getBoundingClientRect();
        const h = rect.height || 0;
        if (Number.isFinite(h) && h > 0){
          _defaultRowHeightPx = h;
          return _defaultRowHeightPx;
        }
      }
    }
  }catch(_){}
  // Fallback: a reasonable minimum so the checkbox is not cramped
  _defaultRowHeightPx = 28;
  return _defaultRowHeightPx;
}

function applyRowHeightFromState(){
  try{
    let h = Number(state.rowHeightPx);
    if (!Number.isFinite(h) || h <= 0){
      return;
    }
    const minH = ensureMinRowHeightPx();
    h = Math.max(minH, h);
    if (h > 600) h = 600;
    if (state.rowHeightPx !== h) state.rowHeightPx = h;
    if (tbody && tbody.style){
      tbody.style.setProperty('--row-h', h + 'px');
    }
  }catch(_){}
}

function ensureColWidthMap(){
  if (!state.colWidths || typeof state.colWidths !== 'object'){
    state.colWidths = {};
  }
  return state.colWidths;
}

function ensureUserColWidthSet(){
  // Keys the user resized manually (drag). Auto-widen should not override these.
  try{
    if (!state.colWidthsUser || typeof state.colWidthsUser.add !== 'function'){
      state.colWidthsUser = new Set();
    }
  }catch(_){
    try{ state.colWidthsUser = new Set(); }catch(__){ }
  }
  return state.colWidthsUser;
}

function markUserResizedCol(key){
  const k = (key == null) ? '' : String(key);
  if (!k) return;
  try{ ensureUserColWidthSet().add(k); }catch(_){ }
}

function isUserResizedCol(key){
  const k = (key == null) ? '' : String(key);
  if (!k) return false;
  try{ return !!(state.colWidthsUser && typeof state.colWidthsUser.has === 'function' && state.colWidthsUser.has(k)); }catch(_){ return false; }
}

function getResidueStructMinWidth(){
  try{
    if (typeof getResidueStructMinWidth._cache === 'number' && getResidueStructMinWidth._cache > 0){
      return getResidueStructMinWidth._cache;
    }
    // Try to measure an existing svgbox if present
    let w = 0;
    try{
      const existing = document.querySelector('.svgbox');
      if (existing){
        w = existing.offsetWidth || existing.getBoundingClientRect().width || 0;
      }
    }catch(_){}
    if (!Number.isFinite(w) || w <= 0){
      // Fallback: create a temporary svgbox to read its styled width
      const tmp = document.createElement('div');
      tmp.style.visibility = 'hidden';
      tmp.style.position = 'absolute';
      tmp.style.pointerEvents = 'none';
      const inner = document.createElement('div');
      inner.className = 'svgbox';
      tmp.appendChild(inner);
      document.body.appendChild(tmp);
      w = inner.offsetWidth || inner.getBoundingClientRect().width || 0;
      document.body.removeChild(tmp);
    }
    if (!Number.isFinite(w) || w <= 0) w = 150;
    // Add a small safety margin for borders/padding, then scale Structure column
    // width so initial thumbnails have ~1.8x more horizontal room.
    const padded = Math.round((w + 16) * 1.8);
    getResidueStructMinWidth._cache = padded;
    return padded;
  }catch(_){
    // Fallback to approximately 1.8x the original 166px baseline
    return 300;
  }
}

function getResidueCellStructMinWidth(){
  // Residue columns in STRUCTURES mode should be just wide enough to fit a single residue `.svgbox`
  // (unlike the main Structure column which is intentionally wider).
  try{
    if (typeof getResidueCellStructMinWidth._cache === 'number' && getResidueCellStructMinWidth._cache > 0){
      return getResidueCellStructMinWidth._cache;
    }
    let bw = 0;
    try{ bw = _measureAutoFitBoxWidthPx('svgbox'); }catch(_){ bw = 0; }
    if (!Number.isFinite(bw) || bw <= 0) bw = 150;

    // Default main-grid TD padding is 10px left/right (see CSS: #tbl td { padding: 6px 10px; }).
    // Prefer a real computed value when available.
    let pad = 20;
    try{
      const td0 = document.querySelector('#tbl td.col-res') || document.querySelector('#tbl tbody td') || null;
      if (td0){
        const cs = getComputedStyle(td0);
        const pl = parseFloat(cs.paddingLeft) || 0;
        const pr = parseFloat(cs.paddingRight) || 0;
        const tot = pl + pr;
        if (Number.isFinite(tot) && tot > 0) pad = tot;
      }
    }catch(_){ }

    const out = Math.round(bw + pad);
    getResidueCellStructMinWidth._cache = out;
    return out;
  }catch(_){
    return 170;
  }
}

function measureHeaderMinWidth(th){
  if (!th) return 40;
  try{
    const cs = getComputedStyle(th);
    // Prefer full font shorthand; fall back to size + family
    let font = cs.font;
    if (!font || font === 'inherit' || font === 'initial'){
      const size = cs.fontSize || '14px';
      const family = cs.fontFamily || 'system-ui';
      font = size + ' ' + family;
    }
    // Prefer the dedicated label span when present so header children (chips/handles)
    // don't affect width calculations.
    let text = '';
    try{
      const span = th.querySelector('.hdr-label');
      if (span) text = span.textContent || '';
    }catch(_){ text = ''; }
    if (!text){
      if (th.classList && th.classList.contains('col-res')){
        // For residue headers, ignore filter chips and use only bare label (e.g. "1")
        try{
          th.childNodes.forEach(node => {
            if (node.nodeType === Node.TEXT_NODE){
              text += node.textContent || '';
            }
          });
        }catch(_){
          text = th.textContent || '';
        }
        text = (text || '').trim() || 'X';
      } else {
        text = (th.textContent || '').trim() || 'X';
      }
    } else {
      text = (text || '').trim() || 'X';
    }
    const canvas = measureHeaderMinWidth._canvas || (measureHeaderMinWidth._canvas = document.createElement('canvas'));
    const ctx = canvas.getContext && canvas.getContext('2d');
    let textW = 0;
    if (ctx && font){
      ctx.font = font;
      textW = ctx.measureText(text).width || 0;
    } else {
      textW = th.offsetWidth || 0;
    }
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    // Reserve space for sort arrow + a small safety margin
    const sortSpace = 22;
    const extra = 8;
    let w = textW + padL + padR + sortSpace + extra;
    // Mild defaults per column type to avoid overly tiny widths
    if (th.classList && th.classList.contains('col-res')){
      // In STRUCTURES mode, residue columns must be wide enough for the SVG box.
      // In text modes, allow shrinking aggressively (auto-fit will still widen when needed).
      let base = 0;
      try{
        const mode = (typeof resMode !== 'undefined' && resMode) ? String(resMode.value || '') : '';
        if (mode === 'struct') base = getResidueCellStructMinWidth();
      }catch(_){ base = 0; }
      if (Number.isFinite(base) && base > 0) w = Math.max(w, base);
    } else if (th.classList && th.classList.contains('col-cap')){
      w = Math.max(w, 80);
    } else {
      w = Math.max(w, 40);
    }
    return Math.round(w);
  }catch(_){
    return 40;
  }
}

function _autoFitSplitLines(v){
  const s = (v == null) ? '' : String(v);
  // Normalize Windows line endings; split to max-line width (do NOT concat).
  const parts = s.replace(/\r\n/g, '\n').split('\n');
  return parts.map(x => String(x || '').trim()).filter(Boolean);
}

function _autoFitRawLineCount(v){
  // Count display lines INCLUDING intentional blank separators.
  const s = (v == null) ? '' : String(v);
  const parts = s.replace(/\r\n/g, '\n').split('\n');
  // Drop trailing empty lines (common when values end with '\n').
  while (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts.length;
}

function _mdMeasureVScrollbarWidthPx(){
  // Cache because this is constant per browser/OS (overlay scrollbars -> 0).
  try{
    const cached = _mdMeasureVScrollbarWidthPx._cache;
    if (typeof cached === 'number' && cached >= 0) return cached;
  }catch(_){ }
  try{
    if (!document || !document.body) return 0;
    const outer = document.createElement('div');
    outer.style.position = 'absolute';
    outer.style.left = '-100000px';
    outer.style.top = '-100000px';
    outer.style.width = '100px';
    outer.style.height = '100px';
    outer.style.overflowY = 'scroll';
    outer.style.overflowX = 'hidden';
    outer.style.visibility = 'hidden';
    outer.style.pointerEvents = 'none';
    outer.style.boxSizing = 'border-box';
    try{ outer.style.setProperty('scrollbar-width', 'thin'); }catch(_){ }
    const inner = document.createElement('div');
    inner.style.width = '200px';
    inner.style.height = '200px';
    outer.appendChild(inner);
    document.body.appendChild(outer);
    const w = Math.round((outer.offsetWidth - outer.clientWidth) || 0);
    try{ outer.remove(); }catch(_){ try{ document.body.removeChild(outer); }catch(__){ } }
    const out = (Number.isFinite(w) && w > 0) ? w : 0;
    _mdMeasureVScrollbarWidthPx._cache = out;
    return out;
  }catch(_){
    try{ _mdMeasureVScrollbarWidthPx._cache = 0; }catch(__){ }
    return 0;
  }
}

function _autoFitLineHeightPxForClass(className){
  // Measure once per class; used only for estimating vertical overflow.
  const key = String(className || '').trim() || '__default__';
  try{
    const cache = _autoFitLineHeightPxForClass._cache || (_autoFitLineHeightPxForClass._cache = new Map());
    if (cache.has(key)) return cache.get(key);
  }catch(_){ }
  let lh = 21;
  try{
    const el = _ensureAutoFitMeasureEl();
    if (el){
      const prevCls = el.className;
      const prevText = el.textContent;
      el.className = key === '__default__' ? '' : key;
      el.style.paddingLeft = '0px';
      el.style.paddingRight = '0px';
      el.textContent = 'X';
      const cs = getComputedStyle(el);
      const raw = cs.lineHeight || '';
      const n = parseFloat(raw);
      if (Number.isFinite(n) && n > 0){
        lh = n;
      } else {
        const fs = parseFloat(cs.fontSize || '');
        if (Number.isFinite(fs) && fs > 0) lh = fs * 1.5;
      }
      el.className = prevCls;
      el.textContent = prevText;
    }
  }catch(_){ }
  lh = Math.max(1, Number(lh) || 21);
  try{
    const cache = _autoFitLineHeightPxForClass._cache || (_autoFitLineHeightPxForClass._cache = new Map());
    cache.set(key, lh);
  }catch(_){ }
  return lh;
}

function _autoFitCellPadYPxForIndex(index){
  // md-cell-scroll height uses --md-cell-pad-y (see CSS). Prefer reading that variable from a real cell.
  try{
    const tr0 = tbody ? tbody.querySelector('tr.md-row') : null;
    const td0 = (tr0 && tr0.children) ? tr0.children[index] : null;
    if (td0){
      const cs = getComputedStyle(td0);
      const v = cs.getPropertyValue('--md-cell-pad-y');
      const n = parseFloat(v || '');
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }catch(_){ }
  return 12;
}

function _autoFitMaxLinesNoVScroll(index, className){
  try{
    const rowH = _gridRowHeightPx();
    const padY = _autoFitCellPadYPxForIndex(index);
    const scrollH = Math.max(0, Math.floor((Number(rowH) || 0) - (Number(padY) || 0)));
    const lh = _autoFitLineHeightPxForClass(className);
    const maxLines = Math.floor((scrollH + 0.1) / Math.max(1, lh));
    return Math.max(1, maxLines);
  }catch(_){
    return 2;
  }
}

function _autoFitVScrollbarReservePx(index, className, lineCount){
  // Only matters for scrollable cell containers (md-cell-scroll), where a vertical scrollbar
  // reduces usable width and can cause "almost-fit" lines to wrap at hyphens.
  try{
    const n = Math.floor(Number(lineCount) || 0);
    if (!Number.isFinite(n) || n <= 1) return 0;
    const cls = String(className || '').trim();
    // These classes are used inside `.md-cell-scroll` (scroll container) for text content.
    const usesScroll = (cls === 'mono' || cls === 'data-value' || cls === 'cap-label' || cls === 'sid-message');
    if (!usesScroll) return 0;
    const maxNoScroll = _autoFitMaxLinesNoVScroll(index, cls);
    if (n <= maxNoScroll) return 0;
    return _mdMeasureVScrollbarWidthPx();
  }catch(_){
    return 0;
  }
}

function _ensureAutoFitMeasureEl(){
  try{
    const existing = _ensureAutoFitMeasureEl._el;
    if (existing && existing.isConnected) return existing;
    if (!document || !document.body) return null;
    const el = document.createElement('div');
    el.id = 'mdAutofitMeasure';
    el.style.position = 'absolute';
    el.style.left = '-100000px';
    el.style.top = '-100000px';
    el.style.visibility = 'hidden';
    el.style.pointerEvents = 'none';
    el.style.zIndex = '-1';
    el.style.display = 'inline-block';
    el.style.boxSizing = 'border-box';
    el.style.whiteSpace = 'nowrap';
    el.style.width = 'auto';
    el.style.maxWidth = 'none';
    document.body.appendChild(el);
    _ensureAutoFitMeasureEl._el = el;
    return el;
  }catch(_){
    return null;
  }
}

function _measureAutoFitLinePx(line, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const text = (line == null) ? '' : String(line);
  if (!text) return 0;
  const el = _ensureAutoFitMeasureEl();
  if (!el) return 0;
  try{
    el.className = String(o.className || '').trim();
    const padL = Number(o.padL) || 0;
    const padR = Number(o.padR) || 0;
    el.style.paddingLeft = Math.max(0, padL) + 'px';
    el.style.paddingRight = Math.max(0, padR) + 'px';
    // Override any width:100% from utility classes (e.g., .data-value)
    el.style.display = 'inline-block';
    el.style.width = 'auto';
    el.style.maxWidth = 'none';
    el.style.whiteSpace = 'nowrap';
    el.textContent = text;
    const w = el.scrollWidth || el.getBoundingClientRect().width || 0;
    // Small safety margin for borders/rounding + scrollbars in real cells.
    return Math.max(0, Math.ceil(Number(w) || 0) + 3);
  }catch(_){
    return 0;
  }
}

function _measureAutoFitBoxWidthPx(className){
  const cls = String(className || '').trim();
  if (!cls) return 0;
  try{
    let el = _measureAutoFitBoxWidthPx._el;
    if (!el || !el.isConnected){
      if (!document || !document.body) return 0;
      el = document.createElement('div');
      el.style.position = 'absolute';
      el.style.left = '-100000px';
      el.style.top = '-100000px';
      el.style.visibility = 'hidden';
      el.style.pointerEvents = 'none';
      el.style.zIndex = '-1';
      document.body.appendChild(el);
      _measureAutoFitBoxWidthPx._el = el;
    }
    el.className = cls;
    // Ensure we don't override class-based sizing.
    el.style.width = '';
    el.style.maxWidth = '';
    el.style.paddingLeft = '';
    el.style.paddingRight = '';
    el.textContent = '';
    const w = el.offsetWidth || el.getBoundingClientRect().width || 0;
    return Math.max(0, Math.ceil(Number(w) || 0));
  }catch(_){
    return 0;
  }
}

function _autoFitPaddingForIndex(index, key){
  let padL = 10, padR = 10;
  try{
    // Prefer a representative rendered cell to match theme/user CSS.
    const tr0 = tbody ? tbody.querySelector('tr.md-row') : null;
    const td0 = (tr0 && tr0.children) ? tr0.children[index] : null;
    if (td0){
      const cs = getComputedStyle(td0);
      padL = parseFloat(cs.paddingLeft) || 0;
      padR = parseFloat(cs.paddingRight) || 0;
    }
  }catch(_){ }
  // Structure column can switch between thumbnail mode and SMILES-mode (which reserves room for the eye icon).
  // Use the SMILES-mode padding for auto-fit so long SMILES can become single-line when present.
  if (key === 'structure'){
    padR = Math.max(padR, 34);
  }
  return { padL, padR };
}

function _structureCellUsesSmiles(row){
  try{
    const staged = !!(row && row._needsAssemble && Array.isArray(row._pendingEdits) && row._pendingEdits.length > 0);
    if (staged) return true;
    const s = ((row && row.smiles) || '').trim();
    if (!s) return false;
    // User setting: Structure column can be forced into SMILES mode (per-tab).
    try{ if (_structureColumnForcedSmilesMode()) return true; }catch(_){ }
    if (!row || !row._mwResolved) return true;
    const mw = row._mw;
    const THRESH = 8000;
    if (!Number.isFinite(mw) || mw >= THRESH) return true;
    return false;
  }catch(_){
    return true;
  }
}

function _structureColumnForcedSmilesMode(){
  try{
    if (!structRenderMode) return false;
    return String(structRenderMode.value || '') === 'smiles';
  }catch(_){ return false; }
}

function _autoFitWidthForColumn(key, index, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const maxW = Math.max(40, Number.isFinite(o.maxWidthPx) ? Number(o.maxWidthPx) : AUTOFIT_MAX_COL_WIDTH_PX);

  const ths = Array.from(thead.children);
  const th = ths[index];
  if (!th) return MIN_COL_WIDTH_PX;

  const headerNeeded = Math.min(maxW, measureHeaderMinWidth(th));
  if (key === 'sel') return headerNeeded;

  const rowsAll = Array.isArray(o.rows) ? o.rows : (state.rows || []);
  const pad = _autoFitPaddingForIndex(index, key);

  // Cache per (class,pad,text) so repeated values (lots/IDs) don't thrash layout.
  const cache = new Map();
  const measure = (className, line, extraPadR) => {
    const t = (line == null) ? '' : String(line);
    if (!t) return 0;
    const pr = (pad.padR || 0) + (Number(extraPadR) || 0);
    const ck = className + '\u0000' + String(pad.padL || 0) + '\u0000' + String(pr) + '\u0000' + t;
    if (cache.has(ck)) return cache.get(ck);
    const w = _measureAutoFitLinePx(t, { className, padL: pad.padL || 0, padR: pr });
    cache.set(ck, w);
    return w;
  };

  let contentNeeded = 0;
  const consider = (w) => { if (w > contentNeeded) contentNeeded = w; };
  const considerLines = (lines, className, extraPadR, lineCountRaw) => {
    const lc = (Number.isFinite(Number(lineCountRaw)) && Number(lineCountRaw) > 0)
      ? Number(lineCountRaw)
      : (Array.isArray(lines) ? lines.length : 0);
    const vscrollPad = _autoFitVScrollbarReservePx(index, className, lc);
    const extra = (Number(extraPadR) || 0) + (Number(vscrollPad) || 0);
    for (const line of (lines || [])){
      const w = measure(className, line, extra);
      if (w > contentNeeded) contentNeeded = w;
      if (contentNeeded >= maxW) return true;
    }
    return false;
  };

  let spec = null;
  try{
    const byKey = (typeof getColMapByKey === 'function') ? getColMapByKey() : null;
    spec = (byKey && byKey[key]) ? byKey[key] : null;
  }catch(_){ spec = null; }

  try{
    switch (spec && spec.type){
      case 'structure': {
        // Thumbnail mode needs a stable minimum; SMILES-mode needs max single-line SMILES.
        try{ consider(Math.round(getResidueStructMinWidth() || 0)); }catch(_){ }
        for (const row of rowsAll){
          if (!row) continue;
          if (_structureCellUsesSmiles(row)){
            const s = ((row.smiles) || '').trim();
            if (s){
              consider(measure('mono', s, 0));
              if (contentNeeded >= maxW) break;
            }
          }
        }
        break;
      }
      case 'id:virtual': {
        for (const row of rowsAll){
          const v = (row && row.virtualId) ? String(row.virtualId).trim() : '';
          if (!v) continue;
          consider(measure('mono', v, 0));
          if (contentNeeded >= maxW) break;
        }
        break;
      }
      case 'meta': {
        // Custom columns are keyed by the header dataset.key (same as state.customCols[j].key).
        const k = String(key || '');
        for (const row of rowsAll){
          if (!row) continue;

          if (k === 'id:structure_id'){
            const msg = (row._sidComment || row._acasComment) ? String(row._sidComment || row._acasComment).trim() : '';
            if (msg){
              consider(measure('data-value', msg, 0));
              if (contentNeeded >= maxW) break;
              continue;
            }
            if (state.structIdLotView){
              const lotTxt = _mdStructureIdLotViewText(row);
              if (lotTxt){
                const lotLines = String(lotTxt).split('\n');
                if (considerLines(lotLines, 'mono', 0)) break;
                continue;
              }
            }
            const ids = Array.isArray(row._structureIds) ? row._structureIds.map(x => (x == null) ? '' : String(x).trim()).filter(Boolean) : [];
            if (ids.length){
              if (considerLines(ids, 'mono', 0)) break;
              continue;
            }
            const sid = (row.id != null) ? String(row.id).trim() : '';
            if (sid){
              consider(measure('mono', sid, 0));
              if (contentNeeded >= maxW) break;
            }
            continue;
          }

          let raw = '';
          if (k === 'id:smiles'){
            raw = (row.smiles != null) ? String(row.smiles) : '';
          } else {
            try{
              raw = (row.meta && Object.prototype.hasOwnProperty.call(row.meta, k)) ? row.meta[k] : '';
            }catch(_){ raw = ''; }
          }
          const lines = _autoFitSplitLines(raw);
          if (!lines.length) continue;
          if (considerLines(lines, 'data-value', 0, _autoFitRawLineCount(raw))) break;
        }
        break;
      }
      case 'ncap':
      case 'ccap': {
        const which = (spec && spec.type === 'ccap') ? 'ccap' : 'ncap';
        const mode = (typeof resMode !== 'undefined' && resMode) ? resMode.value : '';
        for (const row of rowsAll){
          const cap = (row && row.ann && row.ann[which]) ? row.ann[which] : null;
          if (!cap) continue;
          if (mode === 'struct'){
            // Always size to the rendered structure box when in structures mode.
            // Use the current `.svgbox-sm` width (caps use the small box).
            const bw = _measureAutoFitBoxWidthPx('svgbox-sm');
            if (bw > 0) consider(Math.ceil(bw + (pad.padL || 0) + (pad.padR || 0)));
            if (contentNeeded >= maxW) break;
            continue;
          }
          const label = (cap && cap.label) ? String(cap.label) : '';
          const txt = formatCapLabel(label);
          if (!txt) continue;
          consider(measure('data-value', txt, 0));
          if (contentNeeded >= maxW) break;
        }
        break;
      }
      case 'res': {
        const mode = (typeof resMode !== 'undefined' && resMode) ? resMode.value : '';
        const pos = spec && spec.pos;
        for (const row of rowsAll){
          const ann = row ? row.ann : null;
          const orig = ann ? getResAt(ann, pos) : null;
          const staged = getStagedResidue(row, pos);
          const res = staged || orig;
          if (!res) continue;
          if (mode === 'struct'){
            // Residue structures render as `.svgbox` (fixed width).
            const bw = _measureAutoFitBoxWidthPx('svgbox');
            if (bw > 0) consider(Math.ceil(bw + (pad.padL || 0) + (pad.padR || 0)));
            if (contentNeeded >= maxW) break;
            continue;
          }
          if (mode === 'one' && res.one){
            const clean = stripTrailingStar(res.one);
            consider(measure('tag', clean, 0));
          } else if (mode === 'three' && res.three){
            const clean = stripTrailingStar(res.three);
            consider(measure('tag', clean, 0));
          } else if (mode === 'mixed'){
            const label = labelForMode(res, 'mixed');
            if (label){
              const clean = stripTrailingStar(label);
              consider(measure('tag', clean, 0));
            } else {
              const smi = (res.smiles || '').trim();
              if (smi) consider(measure('mono', smi, 0));
            }
          } else {
            const smi = (res.smiles || '').trim();
            if (smi) consider(measure('mono', smi, 0));
          }
          if (contentNeeded >= maxW) break;
        }
        break;
      }
      case 'staple': {
        const mode = (typeof resMode !== 'undefined' && resMode) ? resMode.value : '';
        const idx = spec && spec.idx;
        for (const row of rowsAll){
          const ann = row ? row.ann : null;
          const st = (ann && Array.isArray(ann.staples)) ? ann.staples[idx - 1] : null;
          if (!st) continue;
          if (mode === 'struct'){
            // Staples use `.svgbox` in structures mode.
            const bw = _measureAutoFitBoxWidthPx('svgbox');
            if (bw > 0) consider(Math.ceil(bw + (pad.padL || 0) + (pad.padR || 0)));
            if (contentNeeded >= maxW) break;
            continue;
          }
          const smi = (st.smiles || '').trim();
          if (!smi) continue;
          // In SMILES mode, the inner scrollbox reserves space for the eye icon (34px).
          consider(measure('mono', smi, 34));
          if (contentNeeded >= maxW) break;
        }
        break;
      }
      default: {
        // Fallback: treat as plain text by reading the visible DOM cells (viewport only).
        // This keeps behavior sane for any future column types without risking huge widths.
        try{
          const rowsDom = Array.from(tbody.rows || []);
          for (const tr of rowsDom){
            if (!tr || (tr.classList && tr.classList.contains('md-vspacer'))) continue;
            const td = tr.children[index];
            if (!td) continue;
            const txt = (td.textContent || '').trim();
            if (!txt) continue;
            const lines = _autoFitSplitLines(txt);
            if (considerLines(lines, 'data-value', 0, _autoFitRawLineCount(txt))) break;
          }
        }catch(_){ }
        break;
      }
    }
  }catch(_){ }

  const target = Math.min(maxW, Math.max(headerNeeded, contentNeeded || 0));
  return Math.max(MIN_COL_WIDTH_PX, target);
}

function applyColumnWidth(key, index, widthPx){
  const colWidths = ensureColWidthMap();
  const ths = Array.from(thead.children);
  const th = ths[index];
  if (!th) return;
  let w = Number(widthPx);
  if (!Number.isFinite(w) || w <= 0){
    w = measureHeaderMinWidth(th);
  }
  if (Number.isFinite(w) && w < MIN_COL_WIDTH_PX){
    w = MIN_COL_WIDTH_PX;
  }
  colWidths[key] = w;
  try{
    th.style.width = w + 'px';
  }catch(_){}
}

function autoFitColumnFromHeader(key, index){
  const target = _autoFitWidthForColumn(key, index, { maxWidthPx: AUTOFIT_MAX_COL_WIDTH_PX });
  applyColumnWidth(key, index, target);
  try{ applyFrozenColumns(); }catch(_){ }
  try{ syncMainGridHeaderSpacer(); }catch(_){ }
  try{ applyFrozenSticky(); }catch(_){ }
  try{
    if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
      window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
    }
  }catch(_){ }
}

// ===== Residue column auto-fit (same width across all residue columns) =====
const _mdResidueAutoFitMemo = new Map(); // tabId -> { mode, maxPos }

function _mdCollectResidueHeaderCols(){
  const ths = Array.from(thead ? thead.children : []);
  const out = [];
  for (let i = 0; i < ths.length; i++){
    const th = ths[i];
    if (!th || !th.classList || !th.classList.contains('col-res')) continue;
    const key = (th.dataset && th.dataset.key != null) ? String(th.dataset.key) : '';
    if (!key || !/^res:\d+$/.test(key)) continue;
    out.push({ key, index: i, th });
  }
  return out;
}

function _mdAutoFitResidueColsSameWidth(opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const cols = _mdCollectResidueHeaderCols();
  if (!cols.length) return false;

  const autoCols = cols.filter(c => !isUserResizedCol(c.key));
  if (!autoCols.length) return false;

  const mode = (typeof resMode !== 'undefined' && resMode) ? String(resMode.value || '') : '';
  const maxW = Math.max(40, Number.isFinite(o.maxWidthPx) ? Number(o.maxWidthPx) : AUTOFIT_MAX_COL_WIDTH_PX);

  let target = 0;
  if (mode === 'struct'){
    // Constant: `.svgbox` width + real cell padding (from a rendered row).
    const first = autoCols[0];
    const pad = _autoFitPaddingForIndex(first.index, first.key);
    const bw = _measureAutoFitBoxWidthPx('svgbox');
    if (bw > 0){
      target = Math.ceil(bw + (pad.padL || 0) + (pad.padR || 0));
    }
    if (!Number.isFinite(target) || target <= 0){
      target = getResidueCellStructMinWidth();
    }
  } else {
    for (const c of autoCols){
      const w = _autoFitWidthForColumn(c.key, c.index, { maxWidthPx: maxW });
      if (w > target) target = w;
      if (target >= maxW) break;
    }
  }

  if (!Number.isFinite(target) || target <= 0) return false;
  target = Math.max(MIN_COL_WIDTH_PX, Math.min(maxW, target));

  const colWidths = ensureColWidthMap();
  let changed = false;
  for (const c of autoCols){
    const cur = Number(colWidths[c.key]);
    if (!Number.isFinite(cur) || Math.abs(cur - target) > 0.5){
      applyColumnWidth(c.key, c.index, target);
      changed = true;
    }
  }
  if (changed){
    try{ applyFrozenColumns(); }catch(_){ }
    try{ syncMainGridHeaderSpacer(); }catch(_){ }
    try{ applyFrozenSticky(); }catch(_){ }
  }
  return changed;
}

function _mdMaybeAutoFitResidueColsAfterFullRender(){
  const tabId = (activeTabId != null) ? Number(activeTabId) : null;
  if (!Number.isFinite(Number(tabId))) return;
  const mode = (typeof resMode !== 'undefined' && resMode) ? String(resMode.value || '') : '';
  const maxPos = Math.max(0, Math.floor(Number(state && state.maxPos) || 0));
  const prev = _mdResidueAutoFitMemo.get(tabId) || { mode: '', maxPos: -1 };
  const should = (mode !== prev.mode) || (maxPos !== prev.maxPos);
  if (!should){
    return;
  }

  try{ _mdAutoFitResidueColsSameWidth(); }catch(_){ }
  _mdResidueAutoFitMemo.set(tabId, { mode, maxPos });
}

function widenColumnsWidenOnly(keys, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const ks = Array.isArray(keys) ? keys.map(k => String(k || '').trim()).filter(Boolean) : [];
  if (!ks.length) return false;
  const ths = Array.from(thead.children);
  if (!ths.length) return false;
  const maxW = Math.max(40, Number.isFinite(o.maxWidthPx) ? Number(o.maxWidthPx) : AUTOFIT_MAX_COL_WIDTH_PX);
  const rowsSubset = Array.isArray(o.rows) ? o.rows : null;

  const colWidths = ensureColWidthMap();
  let changed = false;

  for (const key of ks){
    try{
      if (!key) continue;
      if (isUserResizedCol(key)) continue;
      const idx = ths.findIndex(th => th && th.dataset && th.dataset.key === key);
      if (idx < 0) continue;

      let cur = Number(colWidths[key]);
      if (!Number.isFinite(cur) || cur <= 0){
        cur = ths[idx].offsetWidth || measureHeaderMinWidth(ths[idx]);
      }

      const target = _autoFitWidthForColumn(key, idx, { maxWidthPx: maxW, rows: rowsSubset || undefined });
      const next = Math.max(cur, target);
      if (next > cur + 0.5){
        applyColumnWidth(key, idx, next);
        changed = true;
      }
    }catch(_){ }
  }

  if (changed){
    try{ applyFrozenColumns(); }catch(_){ }
    try{ syncMainGridHeaderSpacer(); }catch(_){ }
    try{ applyFrozenSticky(); }catch(_){ }
  }
  return changed;
}

// Expose a small API for other modules (e.g., async well-data/property fills) to widen columns without
// overriding user-dragged widths.
try{
  window.MD_COL_SIZING = window.MD_COL_SIZING || {};
  window.MD_COL_SIZING.widenColumns = widenColumnsWidenOnly;
}catch(_){ }

function onColumnResizeMove(ev){
  if (!colResizeState) return;
  ev.preventDefault();
  const dx = ev.clientX - colResizeState.startX;
  const absDx = Math.abs(dx);
  const thresh = 2; // px movement before engaging resize
  if (!colResizeState.active){
    if (absDx < thresh) return;
    colResizeState.active = true;
  }
  let w = (colResizeState.startWidth || 0) + dx;
  if (!Number.isFinite(w)) return;
  if (colResizeState.minWidth && Number.isFinite(colResizeState.minWidth)){
    w = Math.max(colResizeState.minWidth, w);
  }
  applyColumnWidth(colResizeState.key, colResizeState.index, w);

  // Update frozen-row sticky `top` live for any column resize so header-height changes
  // do not leave frozen rows lagging until mouseup.
  // When the resized column is itself frozen, also recompute frozen column `left` offsets.
  try{
    const key = String(colResizeState.key || '');
    const frozenSet = (state && state.frozenCols && typeof state.frozenCols.has === 'function') ? state.frozenCols : null;
    const isFrozen = !!(frozenSet && frozenSet.has(key));
    _mdFrozenResizePending = true;
    if (isFrozen) _mdFrozenResizeNeedsColOffsets = true;
    if (!_mdFrozenResizeRaf){
      _mdFrozenResizeRaf = requestAnimationFrame(() => {
        _mdFrozenResizeRaf = 0;
        if (!_mdFrozenResizePending) return;
        _mdFrozenResizePending = false;
        const needFrozenCols = !!_mdFrozenResizeNeedsColOffsets;
        _mdFrozenResizeNeedsColOffsets = false;
        if (needFrozenCols){
          try{ if (typeof applyFrozenColumns === 'function') applyFrozenColumns(); }catch(_){ }
        }
        try{ syncMainGridHeaderSpacer(); }catch(_){ }
        try{ applyFrozenSticky(); }catch(_){ }
      });
    }
  }catch(_){ }
}

function onColumnResizeEnd(ev){
  if (!colResizeState) return;
  ev.preventDefault();
  const key = colResizeState.key;
  const didResize = !!colResizeState.active;
  document.removeEventListener('mousemove', onColumnResizeMove);
  document.removeEventListener('mouseup', onColumnResizeEnd);
  colResizeState = null;
  // Manual drag resize: lock this column from automatic wideners.
  if (didResize) { try{ markUserResizedCol(key); }catch(_){ } }
  try{ applyFrozenColumns(); }catch(_){ }
  try{ syncMainGridHeaderSpacer(); }catch(_){ }
  try{ applyFrozenSticky(); }catch(_){ }
  if (didResize){
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
        window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
      }
    }catch(_){ }
  }
}

function onRowResizeMove(ev){
  if (!rowResizeState) return;
  ev.preventDefault();
  const dy = ev.clientY - rowResizeState.startY;
  const absDy = Math.abs(dy);
  const thresh = 2; // px movement before engaging resize
  if (!rowResizeState.active){
    if (absDy < thresh) return;
    rowResizeState.active = true;
  }
  let h = (rowResizeState.startHeight || 0) + dy;
  if (!Number.isFinite(h)) return;
  if (rowResizeState.minHeight && Number.isFinite(rowResizeState.minHeight)){
    h = Math.max(rowResizeState.minHeight, h);
  }
  // Keep a generous but finite upper bound so the grid remains usable
  if (h > 600) h = 600;
  state.rowHeightPx = h;
  applyRowHeightFromState();
  // Preserve the user's scroll anchor when row height changes so the viewport
  // doesn't "jump" to a different row.
  try{
    if (mainGridEl && Number.isFinite(rowResizeState.anchorRowFloat)){
      mainGridEl.scrollTop = rowResizeState.anchorRowFloat * Math.max(1, h);
    }
  }catch(_){ }
  // Update virtual spacer math promptly.
  try{ render({ viewportOnly:true }); }catch(_){ }
}

function onRowResizeEnd(ev){
  if (!rowResizeState) return;
  const didResize = !!rowResizeState.active;
  ev.preventDefault();
  document.removeEventListener('mousemove', onRowResizeMove);
  document.removeEventListener('mouseup', onRowResizeEnd);
  rowResizeState = null;
  if (didResize){
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
        window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
      }
    }catch(_){ }
  }
}

function initColumnSizing(){
  const colWidths = ensureColWidthMap();
  const ths = Array.from(thead.children);
  if (!ths.length) return;

  // Remove any stale handles
  ths.forEach(th => {
    try{
      const h = th.querySelector('.col-resize-handle');
      if (h && h.parentNode === th) h.parentNode.removeChild(h);
    }catch(_){ }
  });

  // Wrap header labels so long words can break and columns can shrink uniformly.
  ths.forEach(th => {
    try{
      if (!th) return;
      if (th.querySelector('.hdr-label')) return;
      const textNodeType = (typeof Node !== 'undefined' && Node && Node.TEXT_NODE) ? Node.TEXT_NODE : 3;
      const hasDirectText = Array.from(th.childNodes || []).some(n =>
        n && n.nodeType === textNodeType && (n.textContent || '').trim()
      );
      if (!hasDirectText) return;
      ensureHeaderLabelSpan(th);
    }catch(_){ }
  });

  ths.forEach((th, index) => {
    const key = (th.dataset && th.dataset.key) || (`idx:${index}`);

    // Apply existing or initial width
    let w = Number(colWidths[key]);
    if (!Number.isFinite(w) || w <= 0){
      // New custom columns should auto-fit immediately based on current tab data
      // (max line width across all rows), while core columns keep their existing defaults.
      const autoOnAdd = /^(meta:|prop:|id:|reg:|assay:)/.test(String(key || ''));
      w = autoOnAdd ? _autoFitWidthForColumn(key, index, { maxWidthPx: AUTOFIT_MAX_COL_WIDTH_PX }) : measureHeaderMinWidth(th);
      if (!Number.isFinite(w) || w <= 0){
        w = MIN_COL_WIDTH_PX;
      }
      colWidths[key] = w;
    }
    if (Number.isFinite(w) && w < MIN_COL_WIDTH_PX){
      w = MIN_COL_WIDTH_PX;
      colWidths[key] = w;
    }
    try{
      th.style.width = w + 'px';
      // Allow shrinking below header text width; only enforce a universal
      // small minimum so columns can be compressed aggressively.
      th.style.minWidth = MIN_COL_WIDTH_PX + 'px';
    }catch(_){ }

    // Append a 6px resize handle at the right edge
    const handle = document.createElement('div');
    handle.className = 'col-resize-handle';
    th.appendChild(handle);

    handle.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0) return;   // left button only
      if (ev.detail > 1) return;     // let dblclick handler handle auto-fit
      ev.preventDefault();
      ev.stopPropagation();
      let idxNow = index;
      try{
        const cur = Array.from(thead.children).indexOf(th);
        if (cur >= 0) idxNow = cur;
      }catch(_){ }
      const currentWidth = th.offsetWidth || Number(colWidths[key]) || measureHeaderMinWidth(th);
      const minWidth = MIN_COL_WIDTH_PX;
      colResizeState = {
        key,
        index: idxNow,
        startX: ev.clientX,
        startWidth: currentWidth,
        minWidth,
        active: false
      };
      document.addEventListener('mousemove', onColumnResizeMove);
      document.addEventListener('mouseup', onColumnResizeEnd);
    });

    handle.addEventListener('dblclick', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      let idxNow = index;
      try{
        const cur = Array.from(thead.children).indexOf(th);
        if (cur >= 0) idxNow = cur;
      }catch(_){ }
      autoFitColumnFromHeader(key, idxNow);
    });
  });
}

// ---- Column drag/reorder (main grid headers) ----

function attachColDragHandle(th){
  try{
    if (!th || !th.dataset) return;
    const key = String(th.dataset.key || '');
    if (!key || key === 'sel') return;
    if (th.querySelector('.col-drag-handle')) return;
    const handle = document.createElement('div');
    handle.className = 'col-drag-handle';
    handle.title = 'Drag to reorder column';
    handle.addEventListener('mousedown', onColDragStart);
    handle.addEventListener('click', (ev) => { try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ } });
    th.appendChild(handle);
  }catch(_){ }
}

function _colDragNow(){
  try{
    return (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') ? performance.now() : Date.now();
  }catch(_){
    return Date.now();
  }
}

function _colDragScheduleTick(){
  if (!colDragState) return;
  if (colDragState.raf) return;
  try{
    colDragState.raf = requestAnimationFrame(() => {
      if (!colDragState) return;
      colDragState.raf = 0;
      _colDragTick();
    });
  }catch(_){
    // Fallback: run synchronously if RAF is unavailable
    _colDragTick();
  }
}

function _colDragReindexDatasets(){
  try{
    const ths = Array.from(thead.children);
    ths.forEach((th, i) => { try{ th.dataset.ci = String(i); }catch(_){ } });
  }catch(_){ }
  try{
    const rows = Array.from(tbody.querySelectorAll('tr.md-row'));
    rows.forEach(tr => {
      try{
        const tds = Array.from(tr.children);
        tds.forEach((td, i) => { try{ td.dataset.ci = String(i); }catch(_){ } });
      }catch(_){ }
    });
  }catch(_){ }
}

function _colDragSyncSortIndex(){
  try{
    if (!sortSpec || !sortSpec.key) return;
    const ths = Array.from(thead.children);
    const idx = ths.findIndex(th => th && th.dataset && th.dataset.key === sortSpec.key);
    if (idx >= 0) sortSpec.index = idx;
  }catch(_){ }
}

function _colDragSyncStateOrderFromHeader(){
  try{
    const frozenSet = state.frozenCols || new Set(['sel']);
    const frozenKeys = new Set(Array.from(frozenSet));
    frozenKeys.add('sel');
    const frozen = [];
    const normal = [];
    const ths = Array.from(thead.children);
    ths.forEach(th => {
      const k = th && th.dataset && th.dataset.key ? String(th.dataset.key) : '';
      if (!k || k === 'sel') return;
      if (frozenKeys.has(k)) frozen.push(k);
      else normal.push(k);
    });
    state.colOrderFrozen = frozen;
    state.colOrderNormal = normal;
  }catch(_){ }
}

const COL_DRAG_FLIP_MS = 140;
const COL_DRAG_FLIP_EASE = 'cubic-bezier(0.2, 0.9, 0.2, 1)';

function _colDragFlipAnimate(elements, mutate){
  const els = Array.from(new Set((Array.isArray(elements) ? elements : []).filter(Boolean)));
  const first = new Map();
  try{
    els.forEach(el => { try{ first.set(el, el.getBoundingClientRect()); }catch(_){ } });
  }catch(_){ }

  try{ if (typeof mutate === 'function') mutate(); }catch(_){ }

  const anim = [];
  try{
    els.forEach(el => {
      const f = first.get(el);
      if (!f) return;
      let l = null;
      try{ l = el.getBoundingClientRect(); }catch(_){ l = null; }
      if (!l) return;
      const dx = (f.left - l.left);
      const dy = (f.top - l.top);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
      anim.push({ el, dx, dy });
    });
  }catch(_){ }

  if (!anim.length) return;

	  try{
	    anim.forEach(({ el, dx, dy }) => {
	      try{
	        el.style.transition = 'none';
	        const x = Math.round(Number(dx) || 0);
	        const y = Math.round(Number(dy) || 0);
	        el.style.transform = `translate(${x}px, ${y}px)`;
	      }catch(_){ }
	    });
	  }catch(_){ }

  try{ void document.body.offsetHeight; }catch(_){ }

  try{
    requestAnimationFrame(() => {
      try{
        anim.forEach(({ el }) => {
          try{
            el.style.transition = `transform ${COL_DRAG_FLIP_MS}ms ${COL_DRAG_FLIP_EASE}`;
            el.style.transform = '';
          }catch(_){ }
        });
      }catch(_){ }
      setTimeout(() => {
	        try{
	          anim.forEach(({ el }) => {
	            try{
	              el.style.transition = '';
	            }catch(_){ }
	          });
	        }catch(_){ }
	      }, COL_DRAG_FLIP_MS + 80);
	    });
	  }catch(_){ }
	}

function _colDragCollectFlipElements(fromIdx, refIndex){
  if (!Number.isInteger(fromIdx) || !Number.isInteger(refIndex)) return [];
  if (fromIdx === refIndex) return [];
  const ths = Array.from(thead.children);
  const rows = Array.from(tbody.querySelectorAll('tr.md-row'));
  const els = [];

  if (refIndex > fromIdx){
    for (let i = fromIdx + 1; i < refIndex; i++){
      const th = ths[i]; if (th) els.push(th);
      for (const tr of rows){
        const td = tr && tr.children ? tr.children[i] : null;
        if (td) els.push(td);
      }
    }
  } else {
    for (let i = refIndex; i < fromIdx; i++){
      const th = ths[i]; if (th) els.push(th);
      for (const tr of rows){
        const td = tr && tr.children ? tr.children[i] : null;
        if (td) els.push(td);
      }
    }
  }

  return els;
}

function _colDragClearDragVisuals(){
  try{
    if (thead){
      thead.querySelectorAll('th.md-col-drag-src, th.md-col-dragging-col').forEach(el => {
        try{ el.classList.remove('md-col-drag-src', 'md-col-dragging-col'); }catch(_){ }
        try{ el.style.transform = ''; }catch(_){ }
        try{ el.style.transition = ''; }catch(_){ }
        try{
          if (el && el.dataset && el.dataset.mdPrevZ !== undefined){
            el.style.zIndex = el.dataset.mdPrevZ || '';
            delete el.dataset.mdPrevZ;
          }
        }catch(_){ }
      });
    }
  }catch(_){ }
  try{
    if (tbody){
      tbody.querySelectorAll('td.md-col-drag-src, td.md-col-dragging-col').forEach(el => {
        try{ el.classList.remove('md-col-drag-src', 'md-col-dragging-col'); }catch(_){ }
        try{ el.style.transform = ''; }catch(_){ }
        try{ el.style.transition = ''; }catch(_){ }
      });
    }
  }catch(_){ }
}

function _colDragApplyDragVisuals(){
  try{
    if (!colDragState || !colDragState.active || !colDragState.th) return;

    const thsNow = Array.from(thead.children);
    const idx = thsNow.indexOf(colDragState.th);
    if (idx < 0) return;
    colDragState.curIndex = idx;

    const prevDragX = Number(colDragState.dragX || 0);
    const r = colDragState.th.getBoundingClientRect();
    const baseLeft = Number(r.left) - prevDragX;

    if (!Number.isFinite(colDragState.pointerOffsetX)){
      colDragState.pointerOffsetX = Number(colDragState.startX) - baseLeft;
    }

	    const desiredLeft = Number(colDragState.lastX) - Number(colDragState.pointerOffsetX || 0);
	    let dragX = desiredLeft - baseLeft;
	    if (!Number.isFinite(dragX)) dragX = 0;
	    dragX = Math.round(dragX);
	    colDragState.dragX = dragX;

    // Header
	    try{
	      colDragState.th.classList.add('md-col-drag-src', 'md-col-dragging-col');
        // Keep the dragged header above other sticky headers even when frozen columns
        // have an inline z-index (inline beats CSS, which otherwise breaks drag-to-right).
        try{
          const th = colDragState.th;
          if (th && th.dataset && th.dataset.mdPrevZ === undefined){
            th.dataset.mdPrevZ = th.style.zIndex || '';
          }
          if (th) th.style.zIndex = '70';
        }catch(_){ }
	      colDragState.th.style.transition = 'none';
	      colDragState.th.style.transform = `translateX(${dragX}px)`;
	    }catch(_){ }

    // Visible body cells (virtualized viewport only)
    const rows = Array.from(tbody.querySelectorAll('tr.md-row'));
    for (const tr of rows){
      try{
        const td = tr && tr.children ? tr.children[idx] : null;
        if (!td) continue;
        td.classList.add('md-col-drag-src', 'md-col-dragging-col');
        td.style.transition = 'none';
        td.style.transform = `translateX(${dragX}px)`;
      }catch(_){ }
    }
  }catch(_){ }
}

function _colDragMoveColumnDomToRef(fromIdx, refIndex, refTh){
  if (!Number.isInteger(fromIdx)) return { moved:false, newIndex: fromIdx };
  const ths = Array.from(thead.children);
  const th = ths[fromIdx] || (colDragState ? colDragState.th : null);
  if (!th) return { moved:false, newIndex: fromIdx };

  // Header: move the column before the reference header (or append when refTh is null).
  try{ thead.insertBefore(th, refTh || null); }catch(_){ }

  // Body: move each visible row's cell in the same way (skip spacer rows).
  const rows = Array.from(tbody.rows || []);
  for (const tr of rows){
    try{
      if (!tr || (tr.classList && tr.classList.contains('md-vspacer'))) continue;
      const td = tr.children[fromIdx];
      if (!td) continue;
      const refTd = (Number.isInteger(refIndex) ? tr.children[refIndex] : null) || null;
      tr.insertBefore(td, refTd);
    }catch(_){ }
  }

  // Compute the new header index after move.
  let newIndex = fromIdx;
  try{
    const thsNew = Array.from(thead.children);
    const idx = thsNew.indexOf(th);
    if (idx >= 0) newIndex = idx;
  }catch(_){ }

  // Keep the virtualization cache in sync so scroll renders don't revert the order.
  try{
    if (_gridCache && Array.isArray(_gridCache.colDescs) && _gridCache.colDescs.length){
      if (fromIdx >= 0 && fromIdx < _gridCache.colDescs.length && newIndex >= 0 && newIndex < _gridCache.colDescs.length){
        const moved = _gridCache.colDescs.splice(fromIdx, 1)[0];
        _gridCache.colDescs.splice(newIndex, 0, moved);
      }
    }
  }catch(_){ }

  return { moved: newIndex !== fromIdx, newIndex };
}

function _colDragFrozenCount(){
  try{
    const frozenSet = state.frozenCols || new Set(['sel']);
    const frozenKeys = new Set(Array.from(frozenSet));
    frozenKeys.add('sel');
    const ths = Array.from(thead.children);
    let n = 0;
    ths.forEach(th => {
      try{
        const k = th && th.dataset && th.dataset.key ? String(th.dataset.key) : '';
        if (k && frozenKeys.has(k)) n += 1;
      }catch(_){ }
    });
    return n;
  }catch(_){
    return 1;
  }
}

function _colDragTargetRef(clientX){
  if (!colDragState) return { refTh: null, refIndex: null };
  const ths = Array.from(thead.children);
  if (!ths.length) return { refTh: null, refIndex: null };

  const minI = Math.max(0, Number(colDragState.minIndex || 0));
  const maxI = Math.min(ths.length - 1, Number(colDragState.maxIndex != null ? colDragState.maxIndex : (ths.length - 1)));
  const draggedTh = colDragState.th;

  let refTh = null;

  // Normal-region math: use scroll-content coordinates (offsetLeft/offsetWidth) to avoid
  // expensive bounding-rect scans for large tables.
  if (colDragState.region === 'normal'){
    let xContent = null;
    let canUseOffsetMath = false;
    let grid = null;
    let gr = null;
    let sl = 0;
    try{
      grid = mainGridEl || document.getElementById('mainGrid');
      gr = grid ? grid.getBoundingClientRect() : null;
      sl = grid ? Number(grid.scrollLeft || 0) : 0;
      if (gr && Number.isFinite(clientX)){
        xContent = (clientX - gr.left) + sl;
      }
    }catch(_){ xContent = null; grid = null; gr = null; sl = 0; }

    // Validate that offsetLeft maps cleanly into viewport coordinates for this layout.
    // When the shell is shifted (e.g., side pane open), some browsers can report offsetLeft
    // relative to a different origin; fall back to getBoundingClientRect() in that case.
    try{
      if (Number.isFinite(xContent) && grid && gr){
        let sample = null;
        for (let i = minI; i <= maxI; i++){
          const th = ths[i];
          if (th && th !== draggedTh){ sample = th; break; }
        }
        if (sample){
          const expectedLeft = (Number(sample.offsetLeft || 0) - sl) + Number(gr.left || 0);
          const actualLeft = sample.getBoundingClientRect().left;
          canUseOffsetMath = (
            Number.isFinite(expectedLeft) &&
            Number.isFinite(actualLeft) &&
            Math.abs(expectedLeft - actualLeft) <= 2
          );
        }
      }
    }catch(_){ canUseOffsetMath = false; }

    if (canUseOffsetMath){
      for (let i = minI; i <= maxI; i++){
        const th = ths[i];
        if (!th || th === draggedTh) continue;
        const mid = Number(th.offsetLeft || 0) + (Number(th.offsetWidth || 0) / 2);
        if (Number.isFinite(mid) && Number(xContent) < mid){
          refTh = th;
          break;
        }
      }
    } else if (Number.isFinite(clientX)){
      for (let i = minI; i <= maxI; i++){
        const th = ths[i];
        if (!th || th === draggedTh) continue;
        const r = th.getBoundingClientRect();
        const mid = r.left + (r.width || 0) / 2;
        if (clientX < mid){
          refTh = th;
          break;
        }
      }
      if (!refTh){
        // Insert at the end of the allowed region (before boundary, or append).
        refTh = ths[maxI + 1] || null;
      }
    }
  }

  // Frozen-region fallback: sticky columns don't map cleanly into scroll-content coordinates.
  if (!refTh){
    if (!Number.isFinite(clientX)){
      refTh = ths[maxI + 1] || null;
    } else {
      for (let i = minI; i <= maxI; i++){
        const th = ths[i];
        if (!th || th === draggedTh) continue;
        const r = th.getBoundingClientRect();
        const mid = r.left + (r.width || 0) / 2;
        if (clientX < mid){
          refTh = th;
          break;
        }
      }
    }
  }

  if (!refTh){
    // Insert at the end of the allowed region (before boundary, or append).
    refTh = ths[maxI + 1] || null;
  }

  let refIndex = null;
  try{
    refIndex = refTh ? ths.indexOf(refTh) : (maxI + 1);
    if (!Number.isInteger(refIndex)) refIndex = (maxI + 1);
  }catch(_){ refIndex = (maxI + 1); }

  return { refTh, refIndex };
}

function _colDragAutoScrollX(){
  try{
    const grid = mainGridEl || document.getElementById('mainGrid');
    if (!grid) return false;
    const x = Number(colDragState && colDragState.lastX);
    if (!Number.isFinite(x)) return false;
    const r = grid.getBoundingClientRect();
    const edge = 44;
    const maxSpeed = 26;
    let dir = 0;
    let speed = 0;
    if (x < r.left + edge){
      dir = -1;
      speed = Math.ceil(maxSpeed * (1 - (x - r.left) / Math.max(1, edge)));
    } else if (x > r.right - edge){
      dir = 1;
      speed = Math.ceil(maxSpeed * (1 - (r.right - x) / Math.max(1, edge)));
    }
    if (!dir) return false;
    const prev = grid.scrollLeft || 0;
    grid.scrollLeft = prev + dir * Math.max(6, Math.min(maxSpeed, speed));
    return (grid.scrollLeft || 0) !== prev;
  }catch(_){
    return false;
  }
}

function _colDragApplyHighlight(){
  try{
    if (!colDragState || !colDragState.active || !colDragState.th) return;
    let idx = Number.isInteger(colDragState.curIndex) ? colDragState.curIndex : null;
    try{
      const thsNow = Array.from(thead.children);
      const cur = thsNow.indexOf(colDragState.th);
      if (cur >= 0) idx = cur;
    }catch(_){ }
    if (!Number.isInteger(idx) || idx < 0) return;
    try{ colDragState.th.classList.add('md-col-drag-src'); }catch(_){ }
    const rows = Array.from(tbody.querySelectorAll('tr.md-row'));
    for (const tr of rows){
      try{
        const td = tr && tr.children ? tr.children[idx] : null;
        if (td) td.classList.add('md-col-drag-src');
      }catch(_){ }
    }
  }catch(_){ }
}

function _colDragTick(){
  if (!colDragState) return;

  // Engage drag after a small movement threshold so double-click sorting isn't accidental.
  try{
    const dx = Number(colDragState.lastX) - Number(colDragState.startX);
    const dy = Number(colDragState.lastY) - Number(colDragState.startY);
    const movedPx = Math.max(Math.abs(dx || 0), Math.abs(dy || 0));
    const thresh = 2;
    if (!colDragState.active){
      if (movedPx < thresh) return;
      colDragState.active = true;
      try{ document.body.classList.add('md-col-dragging'); }catch(_){ }
    }
  }catch(_){ }

  const scrolled = _colDragAutoScrollX();

  // Keep the dragged column visually following the cursor.
  try{ _colDragApplyDragVisuals(); }catch(_){ }

  // Reorder underlying DOM (headers + visible body) while dragging.
  try{
    const info = _colDragTargetRef(colDragState.lastX);
    const refTh = info ? info.refTh : null;
    const refIndex = info ? info.refIndex : null;

    const th = colDragState.th;
    const next = th ? th.nextSibling : null;
    const noMove = (refTh === next) || (!refTh && !next);

    if (!noMove && Number.isInteger(colDragState.curIndex) && th){
      const fromIdx = colDragState.curIndex;
      const refIdx = Number.isInteger(refIndex) ? refIndex : (fromIdx + 1);

      const flipEls = _colDragCollectFlipElements(fromIdx, refIdx);
      const mutate = () => {
        const res = _colDragMoveColumnDomToRef(fromIdx, refIdx, refTh);
        try{
          if (res && Number.isInteger(res.newIndex)) colDragState.curIndex = res.newIndex;
        }catch(_){ }
      };

      if (flipEls.length){
        _colDragFlipAnimate(flipEls, mutate);
      } else {
        mutate();
      }

      const wasMoved = !!colDragState.moved;
      colDragState.moved = true;
      if (!wasMoved){
        try{ if (typeof clearRectSelection === 'function') clearRectSelection(); }catch(_){ }
      }

      _colDragSyncStateOrderFromHeader();
      try{ if (typeof applyFrozenColumns === 'function') applyFrozenColumns(); }catch(_){ }
      try{ syncMainGridHeaderSpacer(); }catch(_){ }

      // After the DOM move, recompute the drag transform so the column stays under the cursor.
      try{ _colDragApplyDragVisuals(); }catch(_){ }
    }
  }catch(_){ }

  // Continue scrolling while hovering at the edge even without mouse movement.
  if (scrolled){
    _colDragScheduleTick();
  }
}

function onColDragStart(ev){
  try{
    if (!ev || ev.button !== 0) return;
    const handle = ev.target && ev.target.closest ? ev.target.closest('.col-drag-handle') : null;
    const th = handle ? handle.closest('th') : (ev.target && ev.target.closest ? ev.target.closest('th') : null);
    if (!th || !th.dataset) return;
    const key = String(th.dataset.key || '');
    if (!key || key === 'sel') return;

    // Cleanup any stale drag visuals (defensive).
    try{ _colDragClearDragVisuals(); }catch(_){ }

    // Establish region bounds (frozen vs normal). Do not allow crossing.
    const ths = Array.from(thead.children);
    const startIndex = ths.indexOf(th);
    if (startIndex < 0) return;

    const frozenCount = _colDragFrozenCount();
    const isFrozen = startIndex < frozenCount;
    const minIndex = isFrozen ? 1 : frozenCount;
    const maxIndex = isFrozen ? (frozenCount - 1) : (ths.length - 1);

    let pointerOffsetX = null;
    try{
      const r = th.getBoundingClientRect();
      pointerOffsetX = Number(ev.clientX) - Number(r.left || 0);
      if (!Number.isFinite(pointerOffsetX)) pointerOffsetX = null;
    }catch(_){ pointerOffsetX = null; }

    colDragState = {
      key,
      th,
      region: isFrozen ? 'frozen' : 'normal',
      startX: ev.clientX,
      startY: ev.clientY,
      lastX: ev.clientX,
      lastY: ev.clientY,
      startIndex,
      curIndex: startIndex,
      minIndex,
      maxIndex,
      pointerOffsetX,
      dragX: 0,
      active: false,
      moved: false,
      raf: 0
    };

    try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
    document.addEventListener('mousemove', onColDragMove);
    document.addEventListener('mouseup', onColDragEnd);
  }catch(_){ }
}

function onColDragMove(ev){
  if (!colDragState) return;
  try{
    colDragState.lastX = ev.clientX;
    colDragState.lastY = ev.clientY;
  }catch(_){ }
  try{ ev.preventDefault(); }catch(_){ }
  _colDragScheduleTick();
}

function onColDragEnd(ev){
  if (!colDragState) return;
  try{ ev && ev.preventDefault && ev.preventDefault(); }catch(_){ }
  document.removeEventListener('mousemove', onColDragMove);
  document.removeEventListener('mouseup', onColDragEnd);

  const didDrag = !!colDragState.active;
  const didMove = !!colDragState.moved;
  const th = colDragState.th;
  colDragState = null;

  try{ document.body.classList.remove('md-col-dragging'); }catch(_){ }
  try{ _colDragClearDragVisuals(); }catch(_){ }
  try{ if (th) th.classList.remove('md-col-drag-src', 'md-col-dragging-col'); }catch(_){ }

  if (didDrag){
    // Suppress the header event that follows mouseup to avoid accidental sorts.
    _colDragSuppressClickUntil = _colDragNow() + 250;
  }

  if (didMove){
    _colDragSyncStateOrderFromHeader();
    _colDragSyncSortIndex();
    _colDragReindexDatasets();
    try{ if (typeof applyFrozenColumns === 'function') applyFrozenColumns(); }catch(_){ }
    try{ syncMainGridHeaderSpacer(); }catch(_){ }
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
        window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
      }
    }catch(_){ }
  }
}

function ensureHeaderLabelSpan(th){
  if (!th) return null;
  try{
    let span = th.querySelector('.hdr-label');
    if (span) return span;
    span = document.createElement('span');
    span.className = 'hdr-label';
    // Move existing text nodes into the label span so other children (e.g., resize handle) stay intact
    const nodes = Array.from(th.childNodes);
    nodes.forEach(node => {
      if (node.nodeType === Node.TEXT_NODE){
        span.appendChild(node);
      }
    });
    // Insert the span at the start so chips/icons/handles remain on top/right
    th.insertBefore(span, th.firstChild);
    return span;
  }catch(_){
    return null;
  }
}

function syncCustomHeaderNames(){
  const ths = Array.from(thead.children);
  const colByKey = new Map(state.customCols.map(c => [c.key, c]));
  ths.forEach(th => {
    const k = th.dataset.key;
    if (!colByKey.has(k)) return;
    const col = colByKey.get(k) || {};
    let label = (col && col.name != null) ? String(col.name) : '';
    if (k === 'id:structure_id'){
      label = state.structIdLotView ? 'Structure ID (lot view)' : (label || 'Structure ID');
    } else if (/^assay:/.test(k || '')){
      let isAssayNumeric = false;
      try{
        if (window.AssayData && typeof window.AssayData.getColumnSummary === 'function'){
          const sum = window.AssayData.getColumnSummary(k) || {};
          isAssayNumeric = !!(sum && sum.hasNumeric);
        }
      }catch(_){ isAssayNumeric = false; }

      if (isAssayNumeric){
        let mode = '';
        try{ mode = (col.assayView && col.assayView.mode != null) ? String(col.assayView.mode).trim() : ''; }catch(_){ mode = ''; }
        if (!mode) mode = (col && col.lotView) ? 'lot' : 'unagg';
        if (!/^(unagg|unagg_date|lot|avg|sd|count|latest|earliest|min|max|report)$/.test(mode)){
          mode = (col && col.lotView) ? 'lot' : 'unagg';
        }
        let modeLabel = mode;
        switch (mode){
          case 'unagg': modeLabel = 'unaggregated'; break;
          case 'unagg_date': modeLabel = 'unaggregated with date'; break;
          case 'lot': modeLabel = 'lot view'; break;
          case 'avg': modeLabel = 'average'; break;
          case 'sd': modeLabel = 'standard deviation'; break;
          case 'count': modeLabel = 'count'; break;
          case 'latest': modeLabel = 'latest value'; break;
          case 'earliest': modeLabel = 'earliest value'; break;
          case 'min': modeLabel = 'smallest value'; break;
          case 'max': modeLabel = 'largest value'; break;
          case 'report': modeLabel = 'reporting format'; break;
          default: break;
        }
        label = (label || String(k)) + ` (${modeLabel})`;
      } else if (col && col.lotView){
        label = (label || String(k)) + ' (lot view)';
      }
    } else if ((/^(id:|reg:)/.test(k || '')) && k !== 'id:smiles'){
      if (col && col.lotView){
        label = (label || String(k)) + ' (lot view)';
      }
    }
    const span = ensureHeaderLabelSpan(th);
    if (span) span.textContent = label;
  });
}

function genUniqueMetaKey(){
  let n = 1;
  const have = new Set(state.customCols.map(c => c.key));
  while (have.has('meta:' + n)) n++;
  return 'meta:' + n;
}
function nextNewColumnName(){
  const count = state.customCols.filter(c => /^New Column \d+$/.test(c.name || '')).length + 1;
  return `New Column ${count}`;
}

function _mdInsertCustomColumnRightOf(anchorKey, col){
  try{
    const newCol = (col && typeof col === 'object') ? col : null;
    const newKey = newCol && newCol.key ? String(newCol.key).trim() : '';
    if (!newCol || !newKey) return false;

    if (!Array.isArray(state.customCols)) state.customCols = [];
    if (!state.frozenCols || typeof state.frozenCols.has !== 'function' || typeof state.frozenCols.add !== 'function' || typeof state.frozenCols.delete !== 'function'){
      state.frozenCols = new Set(['sel']);
    }
    state.frozenCols.add('sel');

    const anchor = String(anchorKey || '').trim();
    const anchorIsFrozen = (anchor === 'sel') || !!state.frozenCols.has(anchor);

    // Keep custom column storage stable for non-ordered fallback paths.
    const existingIdx = state.customCols.findIndex(c => c && c.key === newKey);
    if (existingIdx >= 0) state.customCols.splice(existingIdx, 1);
    const anchorCustomIdx = state.customCols.findIndex(c => c && c.key === anchor);
    const insertAt = (anchorCustomIdx >= 0) ? (anchorCustomIdx + 1) : state.customCols.length;
    state.customCols.splice(insertAt, 0, newCol);

    if (anchorIsFrozen) state.frozenCols.add(newKey);
    else state.frozenCols.delete(newKey);

    const descs = getVisualColumnDescriptors(state.maxPos || 0, state.maxStaples || 0);
    const keys = [];
    for (const d of (descs || [])){
      const k = (d && d.key) ? String(d.key).trim() : '';
      if (!k) continue;
      keys.push(k);
    }

    const frozenOrder = [];
    const normalOrder = [];
    const seenFrozen = new Set();
    const seenNormal = new Set();
    for (const k of keys){
      if (!k || k === 'sel' || k === newKey) continue;
      if (state.frozenCols.has(k)){
        if (!seenFrozen.has(k)){
          seenFrozen.add(k);
          frozenOrder.push(k);
        }
      } else if (!seenNormal.has(k)){
        seenNormal.add(k);
        normalOrder.push(k);
      }
    }

    if (anchorIsFrozen){
      let idx = 0;
      if (anchor !== 'sel'){
        const j = frozenOrder.indexOf(anchor);
        idx = (j >= 0) ? (j + 1) : frozenOrder.length;
      }
      frozenOrder.splice(Math.max(0, Math.min(idx, frozenOrder.length)), 0, newKey);
    } else {
      const j = normalOrder.indexOf(anchor);
      const idx = (j >= 0) ? (j + 1) : normalOrder.length;
      normalOrder.splice(Math.max(0, Math.min(idx, normalOrder.length)), 0, newKey);
    }

    state.colOrderFrozen = frozenOrder;
    state.colOrderNormal = normalOrder;
    return true;
  }catch(_){
    return false;
  }
}

try{ window._mdInsertCustomColumnRightOf = _mdInsertCustomColumnRightOf; }catch(_){ }

/* Placement Rule:
   - Insert immediately right of the clicked column in current visible order.
   - If source column is frozen, keep the new column frozen too.
*/
function addColumnRightOf(key){
  // new free-text column
  const col = { key: genUniqueMetaKey(), name: nextNewColumnName(), kind: 'text' };
  const ok = _mdInsertCustomColumnRightOf(key, col);
  if (!ok) state.customCols.push(col);
  render();
  try{
    if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
      window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
    }
  }catch(_){ }
}

// Call this when modal opens

function setSort(idx){
  try{ if (typeof clearRectSelection === 'function') clearRectSelection(); }catch(_){ }
  if (sortSpec.index === idx) sortSpec.asc = !sortSpec.asc;
  else { sortSpec.index = idx; sortSpec.asc = true; }
  // Track sort key by header dataset.key so it survives column reordering
  try{
    const ths = Array.from(thead.children);
    const th = ths[idx];
    const key = th && th.dataset && th.dataset.key;
    if (key) sortSpec.key = String(key);
  }catch(_){}
  sortEpoch += 1;            // any sort change cancels one-shot adjacency
  suppressSortOnce = false;  // ensure normal sorting resumes
  render();
  try{
    if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
      window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
    }
  }catch(_){ }
}

function th(txt){ const e=document.createElement('th'); e.textContent=txt; e.setAttribute('scope','col'); return e; }

  /**
   * Build a SMILES-like cell for the given row and column class.
   * Shows a read-only copyable SMILES field with an eye icon.
   */