// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ---- Column descriptors: logical + visual order ----

function buildColumnDescriptors(maxPos, maxStaples){
  const cols = [];
  // Fixed leading columns
  cols.push({ key:'sel',         kind:'sel' });
  cols.push({ key:'structure',   kind:'structure' });
  // Custom numeric/text columns (after Virtual ID)
  if (Array.isArray(state.customCols)){
    state.customCols.forEach((c, j) => {
      const key = (c && c.key) ? c.key : ('meta:' + String(j + 1));
      cols.push({ key, kind:'meta', j });
    });
  }
  // N-term cap + residues + C-term cap
  if (maxPos > 0){
    cols.push({ key:'ncap', kind:'ncap' });
    for (let i = 1; i <= maxPos; i++){
      cols.push({ key:'res:' + String(i), kind:'res', pos:i });
    }
    cols.push({ key:'ccap', kind:'ccap' });
  }
  // Staples after caps
  for (let s = 1; s <= maxStaples; s++){
    cols.push({ key:'staple:' + String(s), kind:'staple', idx:s });
  }
  return cols;
}

function getVisualColumnDescriptors(maxPos, maxStaples){
  const all = buildColumnDescriptors(maxPos, maxStaples);
  const frozen = state.frozenCols || new Set(['sel']);
  const frozenKeys = new Set(Array.from(frozen));
  frozenKeys.add('sel'); // always treat checkbox column as frozen

  const frozenList = [];
  const normalList = [];
  for (const col of all){
    if (frozenKeys.has(col.key)) frozenList.push(col);
    else normalList.push(col);
  }

  function applyOrder(list, orderKeys){
    const pref = Array.isArray(orderKeys) ? orderKeys.map(k => String(k || '').trim()).filter(Boolean) : [];
    if (!pref.length) return list.slice();
    const byKey = new Map();
    list.forEach(c => { if (c && c.key) byKey.set(c.key, c); });
    const out = [];
    for (const k of pref){
      if (!byKey.has(k)) continue;
      out.push(byKey.get(k));
      byKey.delete(k);
    }
    // Append remaining columns in their default order (new/untracked columns go to the right).
    for (const c of list){
      if (c && c.key && byKey.has(c.key)){
        out.push(c);
        byKey.delete(c.key);
      }
    }
    return out;
  }

  // Keep selection column fixed at the far left and out of the user's order list.
  const selCol = frozenList.find(c => c && c.key === 'sel') || { key:'sel', kind:'sel' };
  const frozenNoSel = frozenList.filter(c => c && c.key !== 'sel');

  const frozenOrdered = applyOrder(frozenNoSel, state.colOrderFrozen);
  const normalOrdered = applyOrder(normalList, state.colOrderNormal);

  return [selCol].concat(frozenOrdered, normalOrdered);
}

// Column map (by visible order, for selection/export)
function getColMap(){
  const descs = getVisualColumnDescriptors(state.maxPos || 0, state.maxStaples || 0);
  const m = [];
	  descs.forEach(col => {
	    switch (col.kind){
	      case 'sel':       m.push({ type:'sel' }); break;
	      case 'structure': m.push({ type:'structure' }); break;
	      case 'id:virtual':m.push({ type:'id:virtual' }); break;
	      case 'meta':      m.push({ type:'meta', j: col.j }); break;
	      case 'ncap':      m.push({ type:'ncap' }); break;
	      case 'ccap':      m.push({ type:'ccap' }); break;
	      case 'res':       m.push({ type:'res', pos: col.pos }); break;
	      case 'staple':    m.push({ type:'staple', idx: col.idx }); break;
      default:          m.push({ type: null }); break;
    }
  });
  return m;
}

// Column map keyed by column key (for sorting)
function getColMapByKey(){
  const descs = getVisualColumnDescriptors(state.maxPos || 0, state.maxStaples || 0);
  const m = {};
	  descs.forEach(col => {
	    let spec;
	    switch (col.kind){
	      case 'sel':       spec = { type:'sel' }; break;
	      case 'structure': spec = { type:'structure' }; break;
	      case 'id:virtual':spec = { type:'id:virtual' }; break;
	      case 'meta':      spec = { type:'meta', j: col.j }; break;
	      case 'ncap':      spec = { type:'ncap' }; break;
	      case 'ccap':      spec = { type:'ccap' }; break;
	      case 'res':       spec = { type:'res', pos: col.pos }; break;
	      case 'staple':    spec = { type:'staple', idx: col.idx }; break;
      default:          spec = { type:null }; break;
    }
    m[col.key] = spec;
  });
  return m;
}

// ===== Virtualized main-grid renderer (fast for large tables) =====
const mainGridEl = document.getElementById('mainGrid');

let _hdrSpacerLast = { headerH: null };
let _hdrSpacerObs = null;
let _hdrSpacerObsRaf = null;
function syncMainGridHeaderSpacer(){
  try{
    if (!mainGridEl) return;
    const tbl = document.getElementById('tbl');
    if (!tbl) return;

    const theadEl = tbl.querySelector('thead');
    const headerH = Math.ceil(Number(theadEl ? theadEl.getBoundingClientRect().height : 0) || 0);
    if (_hdrSpacerLast.headerH === headerH) return;
    _hdrSpacerLast.headerH = headerH;
    // Used by CSS background fill in frontend_main_grid.css to extend header tint to the viewport edge.
    try{ mainGridEl.style.setProperty('--md-grid-header-h', `${headerH}px`); }catch(_){ }
  }catch(_){ }
}

// Keep the header spacer in sync with layout changes that don't trigger full renders (side pane open/resize).
try{
  if (typeof ResizeObserver === 'function' && mainGridEl && !_hdrSpacerObs){
    _hdrSpacerObs = new ResizeObserver(() => {
      if (_hdrSpacerObsRaf) return;
      _hdrSpacerObsRaf = requestAnimationFrame(() => {
        _hdrSpacerObsRaf = null;
        try{ syncMainGridHeaderSpacer(); }catch(_){ }
      });
    });
    _hdrSpacerObs.observe(mainGridEl);
    try{
      const tbl = document.getElementById('tbl');
      if (tbl) _hdrSpacerObs.observe(tbl);
    }catch(_){ }
  }
}catch(_){ }

const GRID_OVERSCAN = Math.max(0, Number(window.GRID_OVERSCAN || 10) || 10); // rows
let _gridRenderScheduled = false;
let _gridNeedsFull = true;
let _gridNeedsRows = false;
let _gridCache = {
  rowsAll: [],
  frozenCount: 0,
  normalRows: [],
  colDescs: [],
  maxPos: 0,
  maxStaples: 0,
  sourceLen: 0
};

function _gridRowHeightPx(){
  const minH = ensureMinRowHeightPx();
  const clamp = (x) => {
    const n = Number(x);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.min(600, Math.max(minH, n));
  };
  try{
    const v = clamp(state.rowHeightPx);
    if (v != null) return v;
  }catch(_){ }
  try{
    const v = getComputedStyle(tbody).getPropertyValue('--row-h');
    const n = clamp(parseFloat(v));
    if (n != null) return n;
  }catch(_){ }
  return Math.min(600, Math.max(minH, 64));
}

function _gridComputeShape(){
  state.maxPos = 0;
  state.maxStaples = 0;

  for (const r of state.rows) {
    const ann = r.ann || {};

    // Residues: prefer the highest explicit position found (pos or position), with hint fallback
    let posMax = 0;
    if (Array.isArray(ann.residues) && ann.residues.length) {
      for (let i = 0; i < ann.residues.length; i++) {
        const res = ann.residues[i];
        const n = Number(res && (res.pos ?? res.position ?? (i + 1)));
        if (Number.isFinite(n)) posMax = Math.max(posMax, n);
      }
      // Fallback guard: at least the array length
      posMax = Math.max(posMax, ann.residues.length);
    }
    const posHint = Number(ann.maxPos || 0);
    state.maxPos = Math.max(state.maxPos, posMax, posHint);

    // Staples: use array length with hint fallback
    const stCount = Array.isArray(ann.staples) ? ann.staples.length : 0;
    const stHint  = Number(ann.stapleCount || 0);
    state.maxStaples = Math.max(state.maxStaples, stCount, stHint);
  }
}

function _gridRecomputeCache(){
  _gridComputeShape();
  _gridCache.maxPos = state.maxPos || 0;
  _gridCache.maxStaples = state.maxStaples || 0;

  // Always rebuild the header so frozen column order and custom columns stay in sync
  setColumns(_gridCache.maxPos, _gridCache.maxStaples);
  prevCols = { maxPos: _gridCache.maxPos, maxStaples: _gridCache.maxStaples, customCount: state.customCols.length };

  syncCustomHeaderNames();

  // Update residue filter header chips (header-only; avoid doing this on scroll ticks).
  try{ renderResFilterChips(); }catch(_){ }

  const rowsAll = computeDisplayOrderRows();
  _gridCache.rowsAll = Array.isArray(rowsAll) ? rowsAll : [];

  // Leading sticky rows (compare + frozen)
  let frozenCount = 0;
  while (frozenCount < _gridCache.rowsAll.length){
    const rr = _gridCache.rowsAll[frozenCount];
    if (rr && (rr._frozen || rr._compareRef)) frozenCount++;
    else break;
  }
  _gridCache.frozenCount = frozenCount;
  _gridCache.normalRows = _gridCache.rowsAll.slice(frozenCount);
  _gridCache.sourceLen = Array.isArray(state.rows) ? state.rows.length : 0;

  // Visual column order for body cells
  _gridCache.colDescs = getVisualColumnDescriptors(_gridCache.maxPos, _gridCache.maxStaples);
}

function _gridHasAnyResFilters(){
  try{
    return Object.keys(state.resFilters || {}).some(k => {
      const set = state.resFilters[k];
      return set && (set instanceof Set) && set.size > 0;
    });
  }catch(_){
    return false;
  }
}

function _gridHasAnyRowFilters(){
  try{
    const arr = (state && Array.isArray(state.rowFilters)) ? state.rowFilters : [];
    return arr.some(f => {
      if (!f || !f.appliedActive) return false;
      const t = (f && f.type != null) ? String(f.type).toLowerCase() : '';
      const isText = (t === 'text' || t === 'values' || t === 'enum');
      if (isText){
        const vals = Array.isArray(f.appliedValues) ? f.appliedValues : [];
        return vals.length > 0;
      }
      const lo = Number(f.appliedMin), hi = Number(f.appliedMax);
      return Number.isFinite(lo) && Number.isFinite(hi);
    });
  }catch(_){
    return false;
  }
}

function _gridSortActive(){
  try{
    const colMapByKey = getColMapByKey();
    return !!(
      sortSpec &&
      Number.isInteger(sortSpec.index) &&
      sortSpec.key &&
      colMapByKey &&
      colMapByKey[sortSpec.key]
    );
  }catch(_){
    return false;
  }
}

function _gridRecomputeRowsOnly(){
  const rowsAll = computeDisplayOrderRows();
  _gridCache.rowsAll = Array.isArray(rowsAll) ? rowsAll : [];

  // Leading sticky rows (compare + frozen)
  let frozenCount = 0;
  while (frozenCount < _gridCache.rowsAll.length){
    const rr = _gridCache.rowsAll[frozenCount];
    if (rr && (rr._frozen || rr._compareRef)) frozenCount++;
    else break;
  }
  _gridCache.frozenCount = frozenCount;
  _gridCache.normalRows = _gridCache.rowsAll.slice(frozenCount);
  _gridCache.sourceLen = Array.isArray(state.rows) ? state.rows.length : 0;
}

function _gridTryAppendFromState(){
  try{
    const prevLen = Number(_gridCache.sourceLen || 0);
    const curLen = Array.isArray(state.rows) ? state.rows.length : 0;
    if (!Number.isFinite(prevLen) || prevLen < 0) return false;
    if (curLen < prevLen) return false;
    if (curLen === prevLen) return true;

    // Fast append is only safe when filters and sorting are not active.
    if (_gridHasAnyResFilters()) return false;
    if (_gridHasAnyRowFilters()) return false;
    if (_gridSortActive()) return false;

    const appended = state.rows.slice(prevLen);
    if (!appended.length){ _gridCache.sourceLen = curLen; return true; }

    // If any appended row is pinned, we must fully recompute display order.
    for (const r of appended){
      if (r && (r._frozen || r._compareRef)) return false;
    }

    if (!_gridCache.rowsAll) _gridCache.rowsAll = [];
    if (!_gridCache.normalRows) _gridCache.normalRows = [];

    _gridCache.rowsAll.push(...appended);
    _gridCache.normalRows.push(...appended);
    _gridCache.sourceLen = curLen;
    return true;
  }catch(_){
    return false;
  }
}

function _gridSpacerRow(px, colCount){
  const tr = document.createElement('tr');
  tr.className = 'md-vspacer';
  const td = document.createElement('td');
  td.colSpan = Math.max(1, colCount|0);
  td.style.height = Math.max(0, Math.floor(px)) + 'px';
  td.style.padding = '0';
  td.style.border = '0';
  td.style.background = 'transparent';
  td.style.pointerEvents = 'none';
  tr.append(td);
  return tr;
}

function _gridBuildRowTr(row, colDescs, localRi, globalGi){
  const tr = document.createElement('tr');
  tr.classList.add('md-row');
  if (row && row._compareRef) {
    tr.classList.add('compare-ref-row', 'frozen-row');
  } else if (row && row._frozen) {
    tr.classList.add('frozen-row');
  }
  if (row && row._sel) tr.classList.add('sel-row');
  try{
    if (Number.isFinite(globalGi) && (Math.abs(globalGi) % 2 === 1)){
      tr.classList.add('row-alt');
    }
  }catch(_){ }

  // Cells in visual column order
  colDescs.forEach(col => {
    switch (col.kind){
      case 'sel':
        tr.append(tdSelect(row, globalGi));
        break;
      case 'structure':
        tr.append(tdStructureCell(row));
        break;
      case 'id:virtual':
        tr.append(tdVirtualId(row));
        break;
      case 'meta':
        tr.append(tdMeta(row, col.j));
        break;
      case 'ncap':
        tr.append(tdTermCap(row, 'n'));
        break;
      case 'ccap':
        tr.append(tdTermCap(row, 'c'));
        break;
      case 'res':
        tr.append(tdResidue(row, col.pos));
        break;
      case 'staple':
        tr.append(tdStaple(row, col.idx));
        break;
      default:
        break;
    }
  });

  // annotate row/col indices for selection and bulk operations
  try{
    tr.dataset.ri = String(localRi);
    tr.dataset.gi = String(globalGi);
    const cells = Array.from(tr.children);
    cells.forEach((td, ci) => { td.dataset.ci = String(ci); });
  }catch(_){ }

  return tr;
}

function _gridRenderViewport(){
  const colDescs = _gridCache.colDescs || [];
  const colCount = Array.isArray(colDescs) ? colDescs.length : 0;
  const norm = Array.isArray(_gridCache.normalRows) ? _gridCache.normalRows : [];
  const frozenCount = _gridCache.frozenCount || 0;

  const rowH = _gridRowHeightPx();
  const gridH = (mainGridEl && mainGridEl.clientHeight) ? mainGridEl.clientHeight : 0;
  const scrollTop = (mainGridEl && Number.isFinite(mainGridEl.scrollTop)) ? mainGridEl.scrollTop : 0;

  // Determine visible window in the NORMAL (non-frozen) rows.
  const visCount = Math.max(1, Math.ceil((gridH || 600) / Math.max(1, rowH)) + 2 * GRID_OVERSCAN);
  const start = Math.max(0, Math.min(norm.length, Math.floor(scrollTop / Math.max(1, rowH)) - GRID_OVERSCAN));
  const end = Math.max(start, Math.min(norm.length, start + visCount));

  const topPx = start * rowH;
  const botPx = (norm.length - end) * rowH;

  const frag = document.createDocumentFragment();
  const renderedRows = [];

  // Sticky rows: always render at top
  for (let i = 0; i < frozenCount; i++){
    const r = _gridCache.rowsAll[i];
    if (!r) continue;
    const tr = _gridBuildRowTr(r, colDescs, renderedRows.length, i);
    frag.append(tr);
    renderedRows.push(r);
  }

  if (topPx > 0){
    frag.append(_gridSpacerRow(topPx, colCount));
  }

  for (let i = start; i < end; i++){
    const r = norm[i];
    if (!r) continue;
    const globalGi = frozenCount + i;
    const tr = _gridBuildRowTr(r, colDescs, renderedRows.length, globalGi);
    frag.append(tr);
    renderedRows.push(r);
  }

  if (botPx > 0){
    frag.append(_gridSpacerRow(botPx, colCount));
  }

  // Replace body in one shot (small window only)
  // Edge can clamp `#mainGrid.scrollTop` to 0 when we swap the tbody while a focused
  // element (checkbox/contenteditable) lives inside it. Preserve the scroll position
  // and restore immediately after the DOM swap so the user never sees a jump.
  let _mdRestoreScrollTop = null;
  try{
    if (mainGridEl && Number.isFinite(scrollTop)){
      const ae = (typeof document !== 'undefined') ? document.activeElement : null;
      if (ae && tbody && tbody.contains(ae) && scrollTop > Math.max(10, rowH)){
        _mdRestoreScrollTop = scrollTop;
      }
    }
  }catch(_){ _mdRestoreScrollTop = null; }
  try{ tbody.replaceChildren(frag); }catch(_){ tbody.innerHTML = ''; tbody.append(frag); }
  try{
    if (_mdRestoreScrollTop != null && mainGridEl){
      const stAfter = mainGridEl.scrollTop;
      if (Number.isFinite(stAfter) && stAfter < 2){
        const maxSt = Math.max(0, (mainGridEl.scrollHeight || 0) - (mainGridEl.clientHeight || 0));
        const target = Math.min(_mdRestoreScrollTop, maxSt);
        if (Number.isFinite(target) && target > 0){
          try{ mainGridEl.scrollTop = target; }catch(_){ }
        }
      }
    }
  }catch(_){ }

  // Restore per-row scrollTop for "Available assays" cells after the DOM swap.
  // This must happen after `replaceChildren` so elements are connected, and
  // before paint so the user never sees a jump-to-top.
  try{ _gridRestoreAvailableAssaysScroll(); }catch(_){ }

  // Re-apply rectangular cell selection (if any) after virtualization swaps DOM rows.
  try{
    if (typeof dragSel !== 'undefined' && dragSel && dragSel.rect && typeof applyCellSelection === 'function'){
      applyCellSelection(dragSel.rect);
    }
  }catch(_){ }

  // Apply per-tab row height (shared by all rows in the active main grid)
  applyRowHeightFromState();
  // Fit row numbers in the selection column (prevents digit wrapping like "687\n4").
  try{ _gridFitRowNums(); }catch(_){ }

  // If something (e.g., first molecule thumbnail) changed row height during
  // this render pass, schedule one more viewport render so spacer math and
  // window calculations stay correct.
  try{
    const rowH2 = _gridRowHeightPx();
    if (Number.isFinite(rowH2) && Number.isFinite(rowH) && Math.abs(rowH2 - rowH) > 0.5){
      // Keep the same scroll anchor (row index) after row height changes.
      try{
        if (mainGridEl && Number.isFinite(scrollTop)){
          const anchorRowFloat = scrollTop / Math.max(1, rowH);
          mainGridEl.scrollTop = anchorRowFloat * Math.max(1, rowH2);
        }
      }catch(_){ }
      try{ render({ viewportOnly:true }); }catch(_){ }
    }
  }catch(_){ }

  // One-shot adjacency done; future renders will use normal sorting
  suppressSortOnce = false;

  // Recompute sticky offsets after DOM updates (frozen cols/rows)
  try{ applyFrozenColumns(); }catch(_){ }
  try{ applyFrozenSticky(); }catch(_){ }
  try{ updateGridScrollbarGutter(); }catch(_){ }

  // Ensure header highlight reflects master and/or selection rect
  try{ applyMasterHeaderHighlight(); }catch(_){ }
}

/**
 * Render the main grid.
 * - Full renders (default) recompute shape + header + display order.
 * - Viewport-only renders update the virtual window (used by scroll handler).
 */
function render(opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const viewportOnly = !!o.viewportOnly;
  const rowsOnly = !!o.rowsOnly;
  if (!viewportOnly && !rowsOnly) _gridNeedsFull = true;
  if (rowsOnly) _gridNeedsRows = true;
  if (_gridRenderScheduled) return;
  _gridRenderScheduled = true;
  requestAnimationFrame(() => {
    _gridRenderScheduled = false;
    try{
      const didFull = !!(_gridNeedsFull || !_gridCache || !_gridCache.colDescs);
      if (didFull){
        _gridNeedsFull = false;
        _gridNeedsRows = false;
        _gridRecomputeCache();
      } else if (_gridNeedsRows){
        _gridNeedsRows = false;
        if (!_gridTryAppendFromState()){
          _gridRecomputeRowsOnly();
        }
      }
      _gridRenderViewport();
      if (didFull){
        try{ _mdMaybeAutoFitResidueColsAfterFullRender(); }catch(_){ }
      }
    }catch(_){ }
  });
}

// Scroll: update only the viewport window (keep it fast).
try{
  if (mainGridEl){
    let lastStart = null;
    mainGridEl.addEventListener('scroll', () => {
      try{
        const rowH = _gridRowHeightPx();
        const st = (mainGridEl && Number.isFinite(mainGridEl.scrollTop)) ? mainGridEl.scrollTop : 0;
        const start = Math.max(0, Math.floor(st / Math.max(1, rowH)) - GRID_OVERSCAN);
        if (lastStart === start) return; // horizontal scroll or within-overscan vertical scroll
        lastStart = start;
        try{ applyMasterHeaderHighlight(); }catch(_){ }
        try{ render({ viewportOnly:true }); }catch(_){ }
      }catch(_){ }
    }, { passive:true });
  }
}catch(_){ }