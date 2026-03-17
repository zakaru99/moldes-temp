// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

function _mdClearInCellTextSelectionMode(){
  try{
    _mdInCellTextSel.active = false;
    _mdInCellTextSel.r = null;
    _mdInCellTextSel.c = null;
  }catch(_){ }
}

function _mdEnableInCellTextSelectionMode(coord){
  try{
    const r = Number(coord && coord.r);
    const c = Number(coord && coord.c);
    if (!Number.isInteger(r) || !Number.isInteger(c)){
      _mdClearInCellTextSelectionMode();
      return;
    }
    _mdInCellTextSel.active = true;
    _mdInCellTextSel.r = r;
    _mdInCellTextSel.c = c;
  }catch(_){
    _mdClearInCellTextSelectionMode();
  }
}

function _mdIsInCellTextSelectionModeForCoord(coord){
  try{
    if (!_mdInCellTextSel || !_mdInCellTextSel.active) return false;
    const r = Number(coord && coord.r);
    const c = Number(coord && coord.c);
    return Number.isInteger(r) && Number.isInteger(c) && r === Number(_mdInCellTextSel.r) && c === Number(_mdInCellTextSel.c);
  }catch(_){
    return false;
  }
}

function _mdMarkDirtyActiveTab(){
  try{
    if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
      window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
    }
  }catch(_){ }
}

// Hidden paste catcher: allows Ctrl/Cmd+V to work even when the grid selection has no focused editable element.
let _mdPasteCatcher = null;

function _mdEnsurePasteCatcher(){
  try{
    if (_mdPasteCatcher && _mdPasteCatcher.parentNode) return _mdPasteCatcher;
    const ta = document.createElement('textarea');
    ta.id = 'mdPasteCatcher';
    ta.setAttribute('aria-hidden', 'true');
    ta.tabIndex = -1;
    ta.style.position = 'fixed';
    ta.style.left = '-10000px';
    ta.style.top = '-10000px';
    ta.style.width = '1px';
    ta.style.height = '1px';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    ta.style.zIndex = '-1';
    document.body.appendChild(ta);

    ta.addEventListener('paste', (e) => {
      try{
        if (!dragSel || !dragSel.rect) return;
        const data = (e.clipboardData || window.clipboardData);
        const text = data ? (data.getData('text') || data.getData('text/plain')) : '';
        if (!text) return;
        applyClipboardRangePaste(text);
        e.preventDefault();
      }catch(_){ }
      try{ ta.value = ''; }catch(_){ }
    });

    _mdPasteCatcher = ta;
    return ta;
  }catch(_){
    return null;
  }
}

function _mdFocusPasteCatcher(){
  try{
    const ta = _mdEnsurePasteCatcher();
    if (!ta) return;
    ta.value = '';
    try{ ta.focus({ preventScroll: true }); }catch(_){ ta.focus(); }
    try{ ta.select(); }catch(_){ }
  }catch(_){ }
}

function clearCellSelection(){
  try{
    document.querySelectorAll('#tbl td.cell-sel, #tbl th.cell-sel').forEach(el => el.classList.remove('cell-sel'));
  }catch(_){ }
}

function clearRectSelection(){
  try{
    if (!dragSel) return;
    dragSel.active = false;
    dragSel.start = null;
    dragSel.cur = null;
    dragSel.rect = null;
    dragSel.header = false;
    dragSel.anchorHeader = false;
    // Clear any "primed" header-drag state so it doesn't leak across click-away.
    dragSel.primedHeader = false;
    dragSel._primeTarget = null; dragSel._primeX = dragSel._primeY = undefined;
  }catch(_){ }
  try{ _mdClearInCellTextSelectionMode(); }catch(_){ }
  try{ clearCellSelection(); }catch(_){ }
  try{ applyMasterHeaderHighlight(); }catch(_){ }
}

// Click-away should clear the rectangular cell selection (Excel-like). Row checkbox
// selection is explicit and must not be cleared by click-away.
(function initClickAwayClearsGridSelection(){
  const KEEP_ZONE_SELECTOR = '#ctxMenu, #rowMenu, #colHdrMenu, #rangePopover, #resFilterPopover';

  function _asElement(target){
    try{
      if (!target) return null;
      if (target.nodeType === 1) return target;
      if (target.parentElement) return target.parentElement;
    }catch(_){ }
    return null;
  }

  function _isMainGridCellTarget(el){
    try{
      if (!el || !el.closest) return false;
      // Keep selection only when clicking a real table cell/header. Any other
      // click in #mainGrid (right/bottom whitespace, header filler, etc.) clears.
      return !!el.closest('#tbl td, #tbl th');
    }catch(_){ }
    return false;
  }

  function _inKeepZone(target){
    try{
      const el = _asElement(target);
      if (!el || !el.closest) return false;
      if (el.closest(KEEP_ZONE_SELECTOR)) return true;
      if (el.closest('#mainGrid')) return _isMainGridCellTarget(el);
    }catch(_){ }
    return false;
  }

  function _clearIfNeeded(){
    try{
      const hasRect = !!(dragSel && dragSel.rect);
      const hasTextMode = !!(_mdInCellTextSel && _mdInCellTextSel.active);
      if (!hasRect && !hasTextMode) return;
      if (hasRect) clearRectSelection();
      else _mdClearInCellTextSelectionMode();
    }catch(_){ }
  }

  // Main document clicks (anything outside the grid and outside grid menus/popovers clears selection).
  document.addEventListener('mousedown', (ev) => {
    try{
      const hasRect = !!(dragSel && dragSel.rect);
      const hasTextMode = !!(_mdInCellTextSel && _mdInCellTextSel.active);
      if (!hasRect && !hasTextMode) return;
      if (ev && ev.button != null && ev.button !== 0) return; // left button only
      if (_inKeepZone(ev && ev.target)) return;
      _clearIfNeeded();
    }catch(_){ }
  }, true);

  // Iframe clicks (Ketcher) do not bubble to the parent document; hook them explicitly.
  const _seen = new WeakSet();
  function _hookIframeClicks(iframe){
    const fr = iframe || null;
    if (!fr || _seen.has(fr)) return;
    _seen.add(fr);

    function attach(){
      try{
        const doc = fr.contentDocument;
        if (!doc) return;
        if (doc.__md_clickaway_hooked) return;
        doc.__md_clickaway_hooked = true;
        doc.addEventListener('mousedown', (e) => {
          try{
            // Any click in the iframe is a click-away from the main grid.
            _clearIfNeeded();
          }catch(_){ }
        }, true);
      }catch(_){ }
    }

    try{ fr.addEventListener('load', attach); }catch(_){ }
    // Attempt immediate attach (about:blank or already-loaded frames).
    attach();
  }

  try{ _hookIframeClicks(document.getElementById('ketcherSideFrame')); }catch(_){ }
  try{ _hookIframeClicks(document.getElementById('ketcherFrame')); }catch(_){ }
})();

// 

function applyCellSelection(rect){
  clearCellSelection();
  if (!rect) return;
  try{
    // highlight only currently rendered body cells (virtualized rows)
    const r0 = Math.min(rect.r0, rect.r1), r1 = Math.max(rect.r0, rect.r1);
    const c0 = Math.min(rect.c0, rect.c1), c1 = Math.max(rect.c0, rect.c1);
    const rows = Array.from(tbody.querySelectorAll('tr.md-row'));
    rows.forEach(tr => {
      const giRaw = tr && tr.dataset && (tr.dataset.gi != null ? tr.dataset.gi : tr.dataset.ri);
      const gi = Number(giRaw);
      if (!Number.isFinite(gi) || gi < r0 || gi > r1) return;
      const tds = Array.from(tr.children);
      for (let c = c0; c <= c1; c++){
        const td = tds[c]; if (td) td.classList.add('cell-sel');
      }
    });
    // Recompute header highlight as a union of master + rect
    applyMasterHeaderHighlight();
  }catch(_){ }
}

function normRect(a, b){
  const r0 = Math.min(a.r, b.r), r1 = Math.max(a.r, b.r);
  const c0 = Math.min(a.c, b.c), c1 = Math.max(a.c, b.c);
  return { r0, r1, c0, c1 };
}

function _mdGridNavBounds(){
  let rows = 0;
  let cols = 0;
  try{
    const ordered = (typeof computeDisplayOrderRows === 'function') ? computeDisplayOrderRows() : [];
    rows = Array.isArray(ordered) ? ordered.length : 0;
  }catch(_){
    rows = Array.isArray(state && state.rows) ? state.rows.length : 0;
  }
  try{
    const m = (typeof getColMap === 'function') ? getColMap() : [];
    cols = Array.isArray(m) ? m.length : 0;
  }catch(_){
    try{ cols = Array.isArray(thead && thead.children) ? thead.children.length : 0; }catch(__){ cols = 0; }
  }
  return { rows: Math.max(0, rows|0), cols: Math.max(0, cols|0) };
}

function _mdClampGridCoord(coord, bounds){
  const b = bounds || _mdGridNavBounds();
  const maxR = Math.max(0, (Number(b.rows) || 0) - 1);
  const maxC = Math.max(0, (Number(b.cols) || 0) - 1);
  const rRaw = Number(coord && coord.r);
  const cRaw = Number(coord && coord.c);
  const r = Math.min(maxR, Math.max(0, Number.isFinite(rRaw) ? Math.trunc(rRaw) : 0));
  const c = Math.min(maxC, Math.max(0, Number.isFinite(cRaw) ? Math.trunc(cRaw) : 0));
  return { r, c };
}

function _mdGridSelectionAnchorCoord(bounds){
  try{
    if (dragSel && dragSel.start && Number.isInteger(dragSel.start.r) && Number.isInteger(dragSel.start.c)){
      return _mdClampGridCoord({ r: dragSel.start.r, c: dragSel.start.c }, bounds);
    }
    if (dragSel && dragSel.rect){
      return _mdClampGridCoord({ r: dragSel.rect.r0, c: dragSel.rect.c0 }, bounds);
    }
  }catch(_){ }
  return null;
}

function _mdGridSelectionCurrentCoord(anchor, bounds){
  try{
    if (dragSel && dragSel.cur && Number.isInteger(dragSel.cur.r) && Number.isInteger(dragSel.cur.c)){
      return _mdClampGridCoord({ r: dragSel.cur.r, c: dragSel.cur.c }, bounds);
    }
    if (dragSel && dragSel.rect && anchor){
      const r0 = Math.min(dragSel.rect.r0, dragSel.rect.r1);
      const r1 = Math.max(dragSel.rect.r0, dragSel.rect.r1);
      const c0 = Math.min(dragSel.rect.c0, dragSel.rect.c1);
      const c1 = Math.max(dragSel.rect.c0, dragSel.rect.c1);
      const r = (anchor.r === r0) ? r1 : r0;
      const c = (anchor.c === c0) ? c1 : c0;
      return _mdClampGridCoord({ r, c }, bounds);
    }
  }catch(_){ }
  return _mdClampGridCoord(anchor || { r: 0, c: 0 }, bounds);
}

function _mdIsGridArrowNavigationContext(){
  try{
    if (!dragSel || !dragSel.rect) return false;
    const ae = document.activeElement || null;
    const isPasteCatcher = !!(_mdPasteCatcher && ae === _mdPasteCatcher);
    if (isPasteCatcher) return true;

    // Ignore while editing in contenteditable/inputs.
    if (ae && ae.closest){
      if (ae.closest('#tbl [contenteditable="true"]')) return false;
      if (ae.closest('input, textarea, select, button')) return false;
    }
    if (ae && ae.isContentEditable) return false;

    // Only navigate when the grid is the active context.
    const inGrid = !!(ae && ae.closest && ae.closest('#mainGrid'));
    const bodyLike = !ae || ae === document.body || ae === document.documentElement;
    return inGrid || bodyLike;
  }catch(_){
    return false;
  }
}

function _mdEnsureGridCoordVisible(coord){
  try{
    const grid = document.getElementById('mainGrid');
    if (!grid || !coord) return;
    let changed = false;

    // Vertical: keep target row within viewport (below sticky header).
    const rowH = Math.max(1, Number((state && state.rowHeightPx)) || 64);
    const theadEl = document.querySelector('#tbl thead');
    const headerH = Math.max(0, Math.ceil(Number(theadEl ? theadEl.getBoundingClientRect().height : 0) || 0));
    const viewTop = Number(grid.scrollTop) || 0;
    const viewH = Math.max(1, (Number(grid.clientHeight) || 0) - headerH);
    const viewBottom = viewTop + viewH;
    const rowTop = Math.max(0, coord.r) * rowH;
    const rowBottom = rowTop + rowH;
    let nextTop = viewTop;
    if (rowTop < viewTop) nextTop = rowTop;
    else if (rowBottom > viewBottom) nextTop = rowBottom - viewH;
    if (Math.abs(nextTop - viewTop) >= 0.5){
      try{ grid.scrollTop = Math.max(0, nextTop); changed = true; }catch(_){ }
    }

    // Horizontal: keep target column within viewport.
    try{
      const ths = Array.from(thead && thead.children ? thead.children : []);
      const th = ths[coord.c];
      if (th){
        const left = Number(th.offsetLeft) || 0;
        const width = Math.max(0, Number(th.offsetWidth) || 0);
        const right = left + width;
        const viewLeft = Number(grid.scrollLeft) || 0;
        const viewW = Math.max(1, Number(grid.clientWidth) || 0);
        const viewRight = viewLeft + viewW;
        let nextLeft = viewLeft;
        if (left < viewLeft) nextLeft = left;
        else if (right > viewRight) nextLeft = right - viewW;
        if (Math.abs(nextLeft - viewLeft) >= 0.5){
          try{ grid.scrollLeft = Math.max(0, nextLeft); changed = true; }catch(_){ }
        }
      }
    }catch(_){ }

    if (changed){
      try{ if (typeof render === 'function') render({ viewportOnly:true }); }catch(_){ }
    }
  }catch(_){ }
}

function _mdApplyGridKeyboardSelection(anchor, current, extend){
  try{
    const bounds = _mdGridNavBounds();
    if (bounds.rows <= 0 || bounds.cols <= 0) return false;
    const a = _mdClampGridCoord(anchor, bounds);
    const cur = _mdClampGridCoord(current, bounds);
    dragSel.active = false;
    dragSel.start = { r: a.r, c: a.c };
    dragSel.cur = { r: cur.r, c: cur.c };
    dragSel.rect = extend ? normRect(a, cur) : normRect(cur, cur);
    dragSel.header = false;
    dragSel.anchorHeader = false;
    try{ _mdClearInCellTextSelectionMode(); }catch(_){ }
    try{ applyCellSelection(dragSel.rect); }catch(_){ }
    try{ _mdEnsureGridCoordVisible(cur); }catch(_){ }
    try{
      requestAnimationFrame(() => {
        try{ if (dragSel && dragSel.rect) applyCellSelection(dragSel.rect); }catch(_){ }
      });
    }catch(_){ }
    try{ _mdFocusPasteCatcher(); }catch(_){ }
    return true;
  }catch(_){
    return false;
  }
}

function _mdSelectSingleCell(coord){
  try{
    const r = Number(coord && coord.r);
    const c = Number(coord && coord.c);
    if (!Number.isInteger(r) || !Number.isInteger(c)) return false;
    dragSel.active = false;
    dragSel.start = { r, c };
    dragSel.cur = { r, c };
    dragSel.rect = normRect({ r, c }, { r, c });
    dragSel.header = false;
    dragSel.anchorHeader = false;
    applyCellSelection(dragSel.rect);
    return true;
  }catch(_){
    return false;
  }
}

function _mdIsPlainPrintableKey(e){
  try{
    if (!e || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
    const k = String(e.key || '');
    return k.length === 1;
  }catch(_){
    return false;
  }
}

function tdCoord(el){
  if (!el) return null;
  // body cell
  const td = el.closest('td');
  if (td) {
    const tr = td.parentElement;
    const rRaw = tr && tr.dataset && (tr.dataset.gi != null ? tr.dataset.gi : tr.dataset.ri);
    const r = Number(rRaw);
    const c = Number(td.dataset && td.dataset.ci);
    if (Number.isInteger(r) && Number.isInteger(c)) return { r, c };
  }
  // header cell
  const th = el.closest('th');
  if (th) {
    const c = Number(th.dataset && th.dataset.ci);
    if (Number.isInteger(c)) {
      // anchor header to the first currently rendered row in the viewport
      let r = 0;
      try{
        const tr0 = (tbody ? tbody.querySelector('tr.md-row:not(.frozen-row)') : null) || (tbody ? tbody.querySelector('tr.md-row') : null);
        const giRaw = tr0 && tr0.dataset && (tr0.dataset.gi != null ? tr0.dataset.gi : tr0.dataset.ri);
        const gi = Number(giRaw);
        if (Number.isFinite(gi)) r = gi;
      }catch(_){ r = 0; }
      return { r, c };
    }
  }
  return null;
}

function coordFromEvent(e){
  let c = tdCoord(e.target);
  if (c) return c;
  try{
    const el = document.elementFromPoint(e.clientX, e.clientY);
    return tdCoord(el);
  }catch(_){ return null; }
}

function startRightDrag(e){
  const primedTarget = (dragSel && dragSel.primedHeader && dragSel._primeTarget) ? dragSel._primeTarget : null;
  const anchorEl = primedTarget || (e ? e.target : null);
  const coord = primedTarget ? (tdCoord(primedTarget) || coordFromEvent(e)) : coordFromEvent(e);
  if (!coord) return;
  try{ _mdClearInCellTextSelectionMode(); }catch(_){ }
  dragSel.active = true;
  dragSel.start = coord;
  dragSel.cur = coord;
  dragSel.rect = normRect(coord, coord);
  // Anchor: if mouse down started on a header cell, mark header for copy
  try{ dragSel.anchorHeader = !!(anchorEl && anchorEl.closest && anchorEl.closest('#tbl thead th')); }catch(_){ dragSel.anchorHeader = false; }
  dragSel.header = !!dragSel.anchorHeader;
  applyCellSelection(dragSel.rect);
  _mdFocusPasteCatcher();
}

function updateRightDrag(e){
  if (!dragSel.active) return;
  const coord = coordFromEvent(e);
  if (!coord) return;
  dragSel.cur = coord;
  dragSel.rect = normRect(dragSel.start, coord);
  applyCellSelection(dragSel.rect);
}

function endRightDrag(){
  dragSel.active = false;
}

// 

function _mdHasDomTextSelection(){
  try{
    const sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
    if (!sel || sel.isCollapsed) return false;
    return String(sel.toString() || '').length > 0;
  }catch(_){
    return false;
  }
}

// Attach mouse handlers (left-click drag)
(function initRectSelection(){
  const grid = document.getElementById('mainGrid');
  if (!grid) return;
  const _mdTextDrag = {
    active: false,
    startX: 0,
    startY: 0,
    moved: false,
    suppressUntil: 0
  };
  const _mdShiftSel = { suppressUntil: 0 };
  function _mdNowMs(){
    try{
      if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function'){
        return performance.now();
      }
    }catch(_){ }
    return Date.now();
  }
  function _mdTextDragBegin(e){
    try{
      _mdTextDrag.active = true;
      _mdTextDrag.startX = Number(e && e.clientX) || 0;
      _mdTextDrag.startY = Number(e && e.clientY) || 0;
      _mdTextDrag.moved = false;
    }catch(_){ }
  }
  function _mdTextDragMove(e){
    try{
      if (!_mdTextDrag.active) return;
      const dx = Math.abs((Number(e && e.clientX) || 0) - (_mdTextDrag.startX || 0));
      const dy = Math.abs((Number(e && e.clientY) || 0) - (_mdTextDrag.startY || 0));
      const thresh = 3; // px (small enough to catch real drags; avoids dblclick suppression)
      if (dx > thresh || dy > thresh) _mdTextDrag.moved = true;
    }catch(_){ }
  }
  function _mdTextDragEnd(){
    try{
      if (!_mdTextDrag.active) return;
      const moved = !!_mdTextDrag.moved;
      _mdTextDrag.active = false;
      _mdTextDrag.moved = false;
      // If the user performed a drag-selection that created a native DOM selection,
      // suppress the click that follows mouseup so cell click actions (zoom, etc.)
      // don't fire.
      if (moved && _mdHasDomTextSelection()){
        _mdTextDrag.suppressUntil = _mdNowMs() + 400;
      }
    }catch(_){ }
  }

  // Suppress post-selection clicks (capture, before cell onclick handlers).
  grid.addEventListener('click', (ev) => {
    try{
      const now = _mdNowMs();
      // Shift+click range selection is selection-only (must not trigger cell actions like zoom/buttons/links).
      if (_mdShiftSel.suppressUntil && now < _mdShiftSel.suppressUntil){
        _mdShiftSel.suppressUntil = 0;
        try{ ev.preventDefault(); }catch(_){ }
        try{ ev.stopPropagation(); }catch(_){ }
        try{ if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation(); }catch(_){ }
        return;
      }
      if (!(_mdTextDrag.suppressUntil && now < _mdTextDrag.suppressUntil)) return;
      if (!_mdHasDomTextSelection()) return;
      _mdTextDrag.suppressUntil = 0;
      try{ ev.preventDefault(); }catch(_){ }
      try{ ev.stopPropagation(); }catch(_){ }
      try{ if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation(); }catch(_){ }
    }catch(_){ }
  }, true);
  function isTextTarget(t){
    try{
      if (!t) return false;
      if (t.nodeType === Node.TEXT_NODE) return true;
      if (!t.closest) return false;
      return !!t.closest('.md-cell-inner, .hdr-label');
    }catch(_){ return false; }
  }
  grid.addEventListener('mousedown', (e) => {
	  if (e.button !== 0) return;           // left button only

	  // Shift+click extends the selection from the active cell (Excel-like).
	  // This is selection-only and must not trigger cell click actions.
	  try{
	    if (e.shiftKey && dragSel && dragSel.rect){
	      const coord = tdCoord(e.target) || coordFromEvent(e);
	      if (!coord) return;
	      try{ _mdClearInCellTextSelectionMode(); }catch(_){ }

	      // Anchor is the last non-shift click (dragSel.start). If missing (e.g. restored from tab),
	      // fall back to the top-left corner of the current selection rect.
	      let anchor = null;
	      try{
	        if (dragSel.start && Number.isInteger(dragSel.start.r) && Number.isInteger(dragSel.start.c)){
	          anchor = { r: dragSel.start.r, c: dragSel.start.c };
	        } else if (dragSel.rect){
	          anchor = { r: dragSel.rect.r0, c: dragSel.rect.c0 };
	        }
	      }catch(_){ anchor = null; }
	      if (!anchor || !Number.isInteger(anchor.r) || !Number.isInteger(anchor.c)) return;

	      // Persist an explicit anchor for subsequent Shift+clicks.
	      try{ dragSel.start = anchor; }catch(_){ }

	      const isHdr = !!(e.target && e.target.closest && e.target.closest('#tbl thead th'));

	      // Compute next rect.
	      let nextRect = null;
	      if (isHdr){
	        // Excel-like column selection: selected columns span ALL visible data rows (display order).
	        let ordered = [];
	        try{ ordered = computeDisplayOrderRows(); }catch(_){ ordered = Array.isArray(state.rows) ? state.rows : []; }
	        const lastR = Math.max(0, (Array.isArray(ordered) ? ordered.length : 0) - 1);
	        nextRect = { r0: 0, r1: lastR, c0: Math.min(anchor.c, coord.c), c1: Math.max(anchor.c, coord.c) };
	        dragSel.header = true;
	      } else {
	        nextRect = normRect(anchor, coord);
	        // Keep header inclusion only if the anchor started on a header cell.
	        dragSel.header = !!dragSel.anchorHeader;
	      }

	      dragSel.active = false;
	      dragSel.cur = coord;
	      dragSel.rect = nextRect;
	      try{ applyCellSelection(dragSel.rect); }catch(_){ }
	      try{ _mdFocusPasteCatcher(); }catch(_){ }

	      // Suppress the click that follows so per-cell click handlers don't fire.
	      _mdShiftSel.suppressUntil = _mdNowMs() + 400;

	      // Clear any primed header state so it doesn't interfere with selection.
	      dragSel.primedHeader = false;
	      dragSel._primeTarget = null; dragSel._primeX = dragSel._primeY = undefined;

	      try{ e.preventDefault(); }catch(_){ }
	      try{ e.stopPropagation(); }catch(_){ }
	      return;
	    }
	  }catch(_){ }

	  let bodyCoord = null;
	  try{ bodyCoord = tdCoord(e.target) || coordFromEvent(e); }catch(_){ bodyCoord = null; }

	  // Preserve link/clickable text actions (single-click) while still selecting the host cell.
	  try{
	    if (e.target && e.target.closest && e.target.closest('a[href], [role="link"]')){
	      if (bodyCoord){
	        try{ _mdClearInCellTextSelectionMode(); }catch(_){ }
	        try{ _mdSelectSingleCell(bodyCoord); }catch(_){ }
	      }
	      dragSel.primedHeader = false;
	      dragSel._primeTarget = null; dragSel._primeX = dragSel._primeY = undefined;
	      return;
	    }
	  }catch(_){ }

	  // Do not hijack interactive controls; allow focus/editing.
	  try{
	    if (e.target && e.target.closest && e.target.closest('input, textarea, select, button, [contenteditable="true"]')){
	      return;
	    }
	  }catch(_){ /* no-op */ }

	  // If the user is selecting actual text (cell content / header label), let the browser
	  // handle native selection only when explicitly armed for that body cell.
	  const isHdr = !!(e.target && e.target.closest && e.target.closest('#tbl thead th'));
	  const wantsText = isTextTarget(e.target);

	  // Header: keep existing native label-selection behavior untouched.
	  if (isHdr && wantsText){
	    try{ _mdClearInCellTextSelectionMode(); }catch(_){ }
	    _mdTextDragBegin(e);
	    // Do not arm rect selection; single-click should not sort.
	    dragSel.primedHeader = false;
	    dragSel._primeTarget = null; dragSel._primeX = dragSel._primeY = undefined;
	    return;
	  }

	  // Body text: allow native text-selection only after explicit double-click arming.
	  if (!isHdr && wantsText){
	    if (bodyCoord && _mdIsInCellTextSelectionModeForCoord(bodyCoord)){
	      _mdTextDragBegin(e);
	      try{ _mdSelectSingleCell(bodyCoord); }catch(_){ }
	      dragSel.primedHeader = false;
	      dragSel._primeTarget = null; dragSel._primeX = dragSel._primeY = undefined;
	      return;
	    }
	    try{ _mdClearInCellTextSelectionMode(); }catch(_){ }
	  }

	  // Special-case headers: arm a primed header drag; start selection only after slight movement.
	  if (isHdr){
	    dragSel.primedHeader = true;
	    dragSel._primeX = e.clientX; dragSel._primeY = e.clientY;
	    dragSel._primeTarget = e.target;
	    e.preventDefault(); // avoid native selection on header background
	    return;
	  }

	  // Body cells: start rectangular selection immediately.
	  const coord = bodyCoord || tdCoord(e.target);
	  if (!coord) return;
	  e.preventDefault();                   // avoid native selection
	  startRightDrag(e);
	});
	grid.addEventListener('dblclick', (e) => {
	  try{
	    if (e && e.button != null && e.button !== 0) return;
	    const isHdr = !!(e.target && e.target.closest && e.target.closest('#tbl thead th'));
	    if (isHdr) return;
	    if (!isTextTarget(e.target)) return;
	    const coord = tdCoord(e.target) || coordFromEvent(e);
	    if (!coord) return;
	    _mdEnableInCellTextSelectionMode(coord);
	    _mdSelectSingleCell(coord);
	  }catch(_){ }
	}, true);
	  window.addEventListener('mousemove', (e) => {
	  try{ _mdTextDragMove(e); }catch(_){ }
	  if (dragSel.active){
	    e.preventDefault();
	    updateRightDrag(e);
    return;
  }
  // If header was primed, start selection only after a small movement threshold
  if (dragSel.primedHeader){
    const dx = Math.abs(e.clientX - (dragSel._primeX||0));
    const dy = Math.abs(e.clientY - (dragSel._primeY||0));
    const thresh = 5; // px
    if (dx > thresh || dy > thresh){
      startRightDrag(e);
      updateRightDrag(e);
      dragSel.primedHeader = false;
      dragSel._primeTarget = null; dragSel._primeX = dragSel._primeY = undefined;
    }
  }
});
  window.addEventListener('mouseup', (e) => {
  try{ _mdTextDragEnd(); }catch(_){ }
  if (dragSel.active && e.button === 0){ e.preventDefault(); endRightDrag(); }
  // Clear any primed state
  dragSel.primedHeader = false;
  dragSel._primeTarget = null; dragSel._primeX = dragSel._primeY = undefined;
});
  // Do not suppress context menu: right-click menus still work
})();

function applyMasterHeaderHighlight(){
  try{
    const ths = Array.from(thead.children);
    // Clear all header highlights first
    ths.forEach(th => th.classList.remove('cell-sel'));

    // Apply master selection highlight (all columns except checkbox)
    if (state.masterOn){
      for (let c = 1; c < ths.length; c++){
        const th = ths[c]; if (th) th.classList.add('cell-sel');
      }
    }

    // Apply rectangle selection highlight on headers only when the selection started on a header cell (user intent).
    if (dragSel && dragSel.header && dragSel.rect){
      const c0 = dragSel.rect.c0, c1 = dragSel.rect.c1;
      for (let c = c0; c <= c1; c++){
        const th = ths[c]; if (th) th.classList.add('cell-sel');
      }
    }
  }catch(_){ }
}

function sanitizeForTsv(s){
  const t = (s == null) ? '' : String(s);
  // TSV cannot contain tabs inside a cell value.
  let out = t.replace(/\t+/g, ' ');
  // For multi-line cell content, preserve per-line boundaries by converting
  // line breaks to a delimiter. Preserve empty lines (value1\n\nvalue2 => value1; ; value2).
  if (out.includes('\n') || out.includes('\r')){
    out = out.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    out = out.split('\n').join('; ');
  }
  return out.trim();
}

function textForCell(row, colSpec){
  if (!colSpec) return '';
  switch(colSpec.type){
    case 'structure': return row.smiles || '';
    case 'id:virtual': return row.virtualId || '';
    case 'smiles': return row.smiles || '';
    case 'ncap':   return (row.ann && row.ann.ncap && row.ann.ncap.label) ? row.ann.ncap.label : '';
    case 'ccap':   return (row.ann && row.ann.ccap && row.ann.ccap.label) ? row.ann.ccap.label : '';
    case 'meta': {
      const col = state.customCols[colSpec.j];
      const key = col && col.key; if (!key) return '';
      if (key === 'id:smiles') return (row && row.smiles) ? row.smiles : '';
      if (key === 'id:structure_id') {
        try{
          if (typeof _structureIdDisplayForRow === 'function'){
            return _structureIdDisplayForRow(row, { multiline: false });
          }
       }catch(_){ }
        const msg = (row && (row._sidComment || row._acasComment)) ? String(row._sidComment || row._acasComment).trim() : '';
        if (msg) return msg;
        const ids = (row && Array.isArray(row._structureIds)) ? row._structureIds.map(x => (x==null?'':String(x).trim())).filter(Boolean) : [];
        if (ids.length) return ids.join('; ');
        return row.id || '';
      }
      const v = row.meta ? row.meta[key] : '';
      return (v == null) ? '' : String(v);
    }
    case 'res': {
      const staged = getStagedResidue(row, colSpec.pos);
      const res = staged || (row.ann ? getResAt(row.ann, colSpec.pos) : null);
      if (!res) return '';
      const mode = resMode.value;
      if (mode === 'struct') {
        const base = res.smiles || '';
        return base + (isStarred(res) ? '*' : '');
      }
      if (mode === 'one')    return res.one   || '';
      if (mode === 'three')  return res.three || '';
      if (mode === 'mixed') {
        const lbl = labelForMode(res, 'mixed');
        if (lbl && lbl.length) return lbl;
        const base = res.smiles || '';
        return base + (isStarred(res) ? '*' : '');
      }
      if (mode === 'smiles') {
        const base = res.smiles || '';
        return base + (isStarred(res) ? '*' : '');
      }
      return '';
    }
    case 'staple': {
      const st = (row.ann && Array.isArray(row.ann.staples)) ? row.ann.staples[colSpec.idx - 1] : null;
      if (!st) return '';
      // For TSV/text export, always output SMILES for staples
      return st.smiles || '';
    }
    default: return '';
  }
}

function buildTsvFromRect(rect){
  if (!rect) return '';
  // Build full display order to respect sort/filter (selection can outlive viewport virtualization)
  let rows = [];
  try{ rows = computeDisplayOrderRows(); }catch(_){ rows = state.rows || []; }
  const cols = getColMap();
  const c0 = rect.c0, c1 = rect.c1, r0 = rect.r0, r1 = rect.r1;
  // Header line: include selected columns, skip the selection checkbox column (ci=0)
  const ths = Array.from(thead.children);
  const headerCells = [];
  for (let c = c0; c <= c1; c++){
    if (c === 0) continue; // skip checkbox column
    const th = ths[c];
    headerCells.push(sanitizeForTsv(th ? th.textContent : ''));
  }
  const lines = [];
  // Only include header if the selection started on a header cell (user intent)
  if (dragSel && dragSel.header){
    lines.push(headerCells.join('\t'));
  }
  // Data lines
  for (let r = r0; r <= r1; r++){
    const row = rows[r]; if (!row) continue;
    const cells = [];
    for (let c = c0; c <= c1; c++){
      if (c === 0) continue; // skip checkbox column
      const spec = cols[c];
      const v = textForCell(row, spec);
      cells.push(sanitizeForTsv(v));
    }
    lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

function buildTsvFromSelectedRows(){
  // Selected rows should export regardless of virtualization window / scroll position.
  const ordered = computeDisplayOrderRows();
  const selected = ordered.filter(r => r && r._sel);
  if (!selected.length) return '';
  const cols = getColMap();
  const ths = Array.from(thead.children);
  // Header: all visible columns except the checkbox column (index 0)
  const header = [];
  for (let c = 1; c < ths.length; c++){
    const th = ths[c];
    header.push(sanitizeForTsv(th ? th.textContent : ''));
  }
  const lines = [ header.join('\t') ];
  // Rows
  for (const row of selected){
    const cells = [];
    for (let c = 1; c < cols.length; c++){
      const spec = cols[c];
      cells.push(sanitizeForTsv(textForCell(row, spec)));
    }
    lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

async function copyTextToClipboard(text){
  try{
    if (navigator.clipboard && navigator.clipboard.writeText){
      await navigator.clipboard.writeText(text);
      return true;
    }
  }catch(_){ }
  // Fallback via hidden textarea + execCommand
  try{
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand && document.execCommand('copy');
    ta.remove();
    return !!ok;
  }catch(_){ return false; }
}

function hasAnyRowSelected(){
  try{
    const ordered = (typeof computeDisplayOrderRows === 'function') ? computeDisplayOrderRows() : null;
    const rows = Array.isArray(ordered) ? ordered : (state.rows || []);
    return rows.some(r => r && r._sel);
  }catch(_){ return false; }
}

async function handleCopyGesture(){
  // Priority: selected rows via checkboxes -> rectangular range -> no-op
  let tsv = '';
  if (hasAnyRowSelected()){
    tsv = buildTsvFromSelectedRows();
  } else if (dragSel.rect){
    tsv = buildTsvFromRect(dragSel.rect);
  }
  if (!tsv) return;
  await copyTextToClipboard(tsv);
}

// Intercept Ctrl/Cmd+C for robust copying without native text selection
document.addEventListener('keydown', (e) => {
  try{
    const isMac = /Mac|iPod|iPhone|iPad/.test(navigator.platform);
    const combo = isMac ? e.metaKey : e.ctrlKey;
    if (!(combo && (e.key === 'c' || e.key === 'C'))) return;

    // If the browser has an active DOM selection (e.g., user highlighted text in a cell),
    // let the default copy behavior win.
    if (_mdHasDomTextSelection()) return;

    const selectionExists = hasAnyRowSelected() || !!(dragSel && dragSel.rect);
    if (!selectionExists) return; // allow default copy when no table selection exists

    e.preventDefault();
    handleCopyGesture();
  }catch(_){ }
});

// Intercept Ctrl/Cmd+V so paste works from the active selected cell without activating a cell editor.
document.addEventListener('keydown', (e) => {
  try{
    if (!dragSel || !dragSel.rect) return;

    const ae = document.activeElement;
    try{
      // Do not hijack while editing a cell or other contenteditable/input outside the grid.
      if (ae && ae.closest && ae.closest('#tbl [contenteditable=\"true\"]')) return;
      if (ae && ae.closest && ae.closest('input, textarea, select') && !ae.closest('#mainGrid')) return;
      if (ae && ae.closest && ae.closest('[contenteditable=\"true\"]') && !ae.closest('#mainGrid')) return;
    }catch(_){ }

    const isMac = /Mac|iPod|iPhone|iPad/.test(navigator.platform);
    const combo = isMac ? e.metaKey : e.ctrlKey;
    const key = e.key;
    const isPasteKey = combo && (key === 'v' || key === 'V');
    const isShiftInsert = (!isMac && e.shiftKey && (key === 'Insert'));
    if (!(isPasteKey || isShiftInsert)) return;

    _mdFocusPasteCatcher();
  }catch(_){ }
});

// Clear editable cells in the current range via Delete/Backspace (Excel-like).
document.addEventListener('keydown', (e) => {
  try{
    if (!e || e.defaultPrevented) return;
    const key = String(e.key || '');
    const isDeleteKey = (key === 'Delete' || key === 'Backspace');
    if (!isDeleteKey) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!dragSel || !dragSel.rect) return;

    const ae = document.activeElement || null;
    const pasteFocused = !!(_mdPasteCatcher && ae === _mdPasteCatcher);
    try{
      if (ae && ae.closest && ae.closest('#tbl [contenteditable="true"]')) return;
      if (ae && ae.isContentEditable) return;
      if (ae && ae.closest && ae.closest('input, textarea, select, button') && !pasteFocused) return;
    }catch(_){ }

    const inGrid = !!(ae && ae.closest && ae.closest('#mainGrid'));
    const bodyLike = !ae || ae === document.body || ae === document.documentElement || (_mdPasteCatcher && ae === _mdPasteCatcher);
    if (!(inGrid || bodyLike)) return;

    const cleared = _mdClearEditableCellsInRect(dragSel.rect);
    e.preventDefault();
    try{ e.stopPropagation(); }catch(_){ }
    try{ _mdClearInCellTextSelectionMode(); }catch(_){ }
    try{ _mdFocusPasteCatcher(); }catch(_){ }

    if (cleared && cleared.changed){
      bumpRowsEpoch();
      render();
      _mdMarkDirtyActiveTab();
    }
  }catch(_){ }
});

// Typing on a selected editable cell starts inline edit immediately and replaces full value.
document.addEventListener('keydown', (e) => {
  try{
    if (!e || e.defaultPrevented) return;
    if (!_mdIsPlainPrintableKey(e)) return;
    if (!dragSel || !dragSel.rect) return;

    const ae = document.activeElement || null;
    const pasteFocused = !!(_mdPasteCatcher && ae === _mdPasteCatcher);
    try{
      if (ae && ae.closest && ae.closest('#tbl [contenteditable="true"]')) return;
      if (ae && ae.isContentEditable) return;
      if (ae && ae.closest && ae.closest('input, textarea, select, button') && !pasteFocused) return;
    }catch(_){ }

    const coord = _mdPasteAnchorCoord();
    if (!coord) return;
    const editableTarget = _mdEditableMetaTargetForCoord(coord);
    if (!editableTarget) return;

    e.preventDefault();
    try{ e.stopPropagation(); }catch(_){ }
    try{ _mdApplyGridKeyboardSelection(coord, coord, false); }catch(_){ _mdSelectSingleCell(coord); }
    try{ _mdEnsureGridCoordVisible(coord); }catch(_){ }
    try{ _mdClearInCellTextSelectionMode(); }catch(_){ }

    let started = false;
    try{
      if (typeof window._mdBeginMetaCellInlineEditByCoord === 'function'){
        started = !!window._mdBeginMetaCellInlineEditByCoord(coord, { replaceText: String(e.key || '') });
      }
    }catch(_){ started = false; }

    if (!started && _applyPasteToRowCell(editableTarget.row, editableTarget.spec, String(e.key || ''))){
      bumpRowsEpoch();
      render();
      _mdMarkDirtyActiveTab();
    }
  }catch(_){ }
});

// Excel-like keyboard selection/navigation:
// - Arrow keys move active cell
// - Shift+Arrow extends/shrinks range from the fixed anchor
document.addEventListener('keydown', (e) => {
  try{
    if (!e || e.defaultPrevented) return;
    const key = String(e.key || '');
    let dr = 0, dc = 0;
    if (key === 'ArrowUp') dr = -1;
    else if (key === 'ArrowDown') dr = 1;
    else if (key === 'ArrowLeft') dc = -1;
    else if (key === 'ArrowRight') dc = 1;
    else return;

    // Keep Ctrl/Meta/Alt arrow semantics untouched.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!_mdIsGridArrowNavigationContext()) return;

    const bounds = _mdGridNavBounds();
    if (bounds.rows <= 0 || bounds.cols <= 0) return;

    const anchor = _mdGridSelectionAnchorCoord(bounds);
    if (!anchor) return;
    const current = _mdGridSelectionCurrentCoord(anchor, bounds);
    const next = _mdClampGridCoord({ r: current.r + dr, c: current.c + dc }, bounds);

    e.preventDefault();
    try{ e.stopPropagation(); }catch(_){ }

    if (e.shiftKey){
      _mdApplyGridKeyboardSelection(anchor, next, true);
    } else {
      // Excel-like: collapse any range and move active cell by one step.
      _mdApplyGridKeyboardSelection(next, next, false);
    }
  }catch(_){ }
});

// Native copy event fallback to populate clipboard when the browser fires 'copy'
// Force plain-text clipboard for any DOM selection anywhere in the app (no HTML formatting).
document.addEventListener('copy', (e) => {
  try{
    const sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
    if (!sel || sel.isCollapsed) return;
    const text = String(sel.toString() || '');
    if (!text) return;

    const cd = e && e.clipboardData;
    if (!cd || typeof cd.setData !== 'function') return;

    cd.setData('text/plain', text);
    e.preventDefault();
    try{ e.stopImmediatePropagation && e.stopImmediatePropagation(); }catch(_){ }
    try{ e.stopPropagation && e.stopPropagation(); }catch(_){ }
  }catch(_){ }
}, true);

document.addEventListener('copy', (e) => {
  try{
    // If the browser is copying a real text selection, don't override it.
    if (_mdHasDomTextSelection()) return;

    const selectionExists = hasAnyRowSelected() || !!(dragSel && dragSel.rect);
    if (!selectionExists) return;
    const tsv = hasAnyRowSelected() ? buildTsvFromSelectedRows() : buildTsvFromRect(dragSel.rect);
    if (!tsv) return;
    if (e.clipboardData && e.clipboardData.setData){
      e.clipboardData.setData('text/plain', tsv);
      e.preventDefault();
    }
  }catch(_){ }
});

function parseClipboardTsv(text){
  try{
    const s = (text == null) ? '' : String(text)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/^\uFEFF/, ''); // strip BOM
    if (!s) return [];
    const lines = s.split('\n');
    // Drop trailing completely-empty rows (common with Excel copy)
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    const rows = lines.map(ln => ln.split('\t'));
    // Normalize row widths
    let maxC = 0;
    rows.forEach(r => { if (r && r.length > maxC) maxC = r.length; });
    rows.forEach(r => { while (r.length < maxC) r.push(''); });
    return rows;
  }catch(_){
    return [];
  }
}

function _sanitizeCellPasteValue(v){
  try{
    return (v == null) ? '' : String(v).replace(/[\t\r\n]+/g, ' ').trim();
  }catch(_){
    return '';
  }
}

function _isPasteEditableColSpec(colSpec){
  try{
    if (!colSpec || colSpec.type !== 'meta') return false;
    const col = (state.customCols && state.customCols[colSpec.j]) ? state.customCols[colSpec.j] : null;
    const key = col && col.key;
    if (!key) return false;
    // Skip computed/read-only add-data columns
    if (/^(prop:|id:|reg:|assay:)/.test(key)) return false;
    return true;
  }catch(_){
    return false;
  }
}

function _applyPasteToRowCell(row, colSpec, rawVal){
  try{
    if (!row || !colSpec) return false;
    if (colSpec.type !== 'meta') return false; // only editable data columns
    const col = (state.customCols && state.customCols[colSpec.j]) ? state.customCols[colSpec.j] : null;
    const key = col && col.key;
    if (!key) return false;
    // Skip computed/read-only add-data columns
    if (/^(prop:|id:|reg:|assay:)/.test(key)) return false;
    const kind = (col && col.kind) ? col.kind : 'num';

    const v = _sanitizeCellPasteValue(rawVal);
    row.meta = row.meta || {};

    if (kind === 'text') {
      if (v === '') {
        if (key in row.meta) { delete row.meta[key]; return true; }
        return false;
      }
      if (row.meta[key] !== v) { row.meta[key] = v; return true; }
      return false;
    }

    // numeric
    if (v === '') {
      if (key in row.meta) { delete row.meta[key]; return true; }
      return false;
    }
    const num = Number(v);
    if (Number.isFinite(num)) {
      if (row.meta[key] !== num) { row.meta[key] = num; return true; }
      return false;
    }
    if (key in row.meta) { delete row.meta[key]; return true; }
    return false;
  }catch(_){
    return false;
  }
}

function _mdEditableMetaTargetForCoord(coord){
  try{
    const r = Number(coord && coord.r);
    const c = Number(coord && coord.c);
    if (!Number.isInteger(r) || !Number.isInteger(c)) return null;

    let ordered = [];
    try{ ordered = computeDisplayOrderRows(); }catch(_){ ordered = Array.isArray(state.rows) ? state.rows : []; }
    if (!Array.isArray(ordered) || r < 0 || r >= ordered.length) return null;
    const row = ordered[r];
    if (!row) return null;

    const cols = getColMap();
    const spec = Array.isArray(cols) ? cols[c] : null;
    if (!spec || !_isPasteEditableColSpec(spec)) return null;

    return { row, spec, r, c };
  }catch(_){
    return null;
  }
}

function _mdClearEditableCellsInRect(rect){
  const out = { changed: false, editableCount: 0 };
  try{
    if (!rect) return out;
    let ordered = [];
    try{ ordered = computeDisplayOrderRows(); }catch(_){ ordered = Array.isArray(state.rows) ? state.rows : []; }
    const cols = getColMap();

    const r0 = Math.max(0, Math.min(Number(rect.r0) || 0, Number(rect.r1) || 0));
    const r1 = Math.max(0, Math.max(Number(rect.r0) || 0, Number(rect.r1) || 0));
    const c0 = Math.max(0, Math.min(Number(rect.c0) || 0, Number(rect.c1) || 0));
    const c1 = Math.max(0, Math.max(Number(rect.c0) || 0, Number(rect.c1) || 0));

    for (let r = r0; r <= r1; r++){
      const row = ordered[r];
      if (!row) continue;
      for (let c = c0; c <= c1; c++){
        const spec = Array.isArray(cols) ? cols[c] : null;
        if (!spec || !_isPasteEditableColSpec(spec)) continue;
        out.editableCount++;
        if (_applyPasteToRowCell(row, spec, '')) out.changed = true;
      }
    }
    return out;
  }catch(_){
    return out;
  }
}

function _mdPasteAnchorCoord(){
  try{
    if (!dragSel) return null;
    const candidates = [];
    if (dragSel.cur) candidates.push(dragSel.cur);
    if (dragSel.start) candidates.push(dragSel.start);
    if (dragSel.rect) candidates.push({ r: dragSel.rect.r0, c: dragSel.rect.c0 });
    for (const c of candidates){
      const r = Number(c && c.r);
      const ci = Number(c && c.c);
      if (Number.isInteger(r) && Number.isInteger(ci)) return { r, c: ci };
    }
  }catch(_){ }
  return null;
}

function applyClipboardRangePaste(text){
  try{
    if (!dragSel || !dragSel.rect) return false;
    const clip = parseClipboardTsv(text);
    if (!clip.length || !clip[0].length) return false;

    const anchor = _mdPasteAnchorCoord();
    if (!anchor) return false;

    const clipRows = clip.length;
    const clipCols = clip[0].length;

    const displayRows = computeDisplayOrderRows();
    const cols = getColMap();
    const availableRows = Math.max(0, displayRows.length - anchor.r);
    const availableCols = Math.max(0, cols.length - anchor.c);
    const targetRows = Math.min(clipRows, availableRows);
    const targetCols = Math.min(clipCols, availableCols);
    const wasTruncated = (clipRows > targetRows) || (clipCols > targetCols);
    if (targetRows <= 0 || targetCols <= 0) return false;

    let changed = false;
    let editableTargets = 0;
    let stoppedOnNonEditable = false;

    outer:
    for (let r = 0; r < targetRows; r++){
      const gi = anchor.r + r;
      if (gi < 0 || gi >= displayRows.length) break;
      const row = displayRows[gi];
      if (!row) continue;
      for (let c = 0; c < targetCols; c++){
        const ci = anchor.c + c;
        const spec = cols[ci];
        if (!spec || !_isPasteEditableColSpec(spec)) {
          stoppedOnNonEditable = true;
          break outer;
        }
        editableTargets++;
        const v = clip[r][c];
        if (_applyPasteToRowCell(row, spec, v)) changed = true;
      }
    }

    if (wasTruncated){
      try{ showInfoToast('Paste: data exceeded available visible grid space and was truncated.'); }catch(_){ }
    }
    if (stoppedOnNonEditable){
      try{ showInfoToast('Paste stopped: encountered a non-editable target cell.'); }catch(_){ }
    }

    if (changed){
      bumpRowsEpoch();
      render();
      return true;
    }
    if (!editableTargets && !stoppedOnNonEditable){
      try{ showInfoToast('Paste: no editable target cells from the active anchor.'); }catch(_){ }
    }
    return false;
  }catch(_){
    return false;
  }
}

// Excel-like Ctrl/Cmd+V paste from the active selected cell (ignores range size).
document.addEventListener('paste', (e) => {
  try{
    if (!dragSel || !dragSel.rect) return;
    // Don't hijack paste inside real editors/inputs/modals.
    try{
      if (e.target && e.target.closest && e.target.closest('input, textarea, select, button, [contenteditable=\"true\"]')){
        return;
      }
    }catch(_){ }
    const data = (e.clipboardData || window.clipboardData);
    if (!data) return;
    const text = data.getData('text');
    if (!text) return;
    if (applyClipboardRangePaste(text)){
      e.preventDefault();
    }
  }catch(_){ }
});

// Intercept Ctrl+C to copy TSV for the current selection
// Use keydown-based copy for reliability

function updateGridScrollbarGutter(){
  const grid = document.getElementById('mainGrid');
  if (!grid) return;
  // Determine if vertical overflow is present
  const needV = (grid.scrollHeight - 1) > grid.clientHeight; // small fudge
  // Avoid style writes on scroll; only update when overflow state changes.
  if (updateGridScrollbarGutter._needV === needV) return;
  updateGridScrollbarGutter._needV = needV;
  // Apply stable gutter only when needed to prevent layout jump, else no reserved gap
  grid.style.scrollbarGutter = needV ? 'stable' : 'auto';

  // Help CSS avoid tinting the vertical scrollbar gutter (Edge/Windows shows this as "scrollbar on header").
  // Note: #mainGrid has no border, so offsetWidth-clientWidth is the scrollbar width.
  let vscrollW = 0;
  if (needV){
    try{ vscrollW = Math.max(0, (grid.offsetWidth || 0) - (grid.clientWidth || 0)); }catch(_){ vscrollW = 0; }
  }
  grid.style.setProperty('--md-vscroll-w', vscrollW + 'px');
}

/**
 * Compute top offsets and z-indices for sticky rows (frozen header-like rows).
 * Assumes header has settled height; retries are handled by the caller.
 */
  function applyFrozenSticky(){
    const theadEl = document.querySelector('#tbl thead');
    const headerH = theadEl ? theadEl.getBoundingClientRect().height : 0;

    const trs = Array.from(tbody.querySelectorAll('tr.frozen-row'));
    if (!trs.length) return;

    let topAcc = headerH;
    trs.forEach((tr) => {
      const height = tr.getBoundingClientRect().height || 0;
      tr.querySelectorAll('td').forEach(td => {
        td.style.top = topAcc + 'px';
        // position is already 'sticky' via CSS class; z-index via CSS
      });
      topAcc += height;
    });
	  }

  /**
   * Apply sticky positioning to frozen columns.
   * Steps:
   * 1) Clear prior left/z-index values.
   * 2) Determine frozen column order and cumulative widths.
   * 3) Set left offsets for header/body cells and mark boundary.
   */
  function applyFrozenColumns(){
    // Ensure we have header cells
    const ths = Array.from(thead.children);
    if (!ths.length) return;

    // Always keep selection column frozen in state
    try{
      if (!state.frozenCols || typeof state.frozenCols.has !== 'function' || typeof state.frozenCols.add !== 'function'){
        state.frozenCols = new Set(['sel']);
      }
      state.frozenCols.add('sel');
    }catch(_){
      state.frozenCols = new Set(['sel']);
    }

    // Map headers to indices and keys
    const cols = ths.map((th, idx) => ({ th, idx, key: th.dataset.key || `idx:${idx}` }));
    const headerSig = cols.map(c => c.key).join('|');

    const prevHeaderSig = applyFrozenColumns._prevHeaderSig || '';
    const headerChanged = headerSig !== prevHeaderSig;

    // Collect existing frozen columns (by current on-screen order)
    const frozenList = cols
      .filter(c => state.frozenCols.has(c.key))
      .sort((a,b) => a.idx - b.idx);
    const frozenIdxs = frozenList.map(c => c.idx);

    const prevFrozenIdxs = headerChanged
      ? []
      : (Array.isArray(applyFrozenColumns._prevFrozenIdxs) ? applyFrozenColumns._prevFrozenIdxs : []);
    const prevBoundaryIdx = headerChanged ? null : applyFrozenColumns._prevBoundaryIdx;

    const curSet = new Set(frozenIdxs);
    const toUnfreeze = prevFrozenIdxs.filter(idx => !curSet.has(idx));

    const newBoundaryIdx = frozenList.length ? frozenList[frozenList.length - 1].idx : null;
    const shouldClearBoundary = (prevBoundaryIdx != null && prevBoundaryIdx !== newBoundaryIdx);

    // Header cleanup: clear only what could have been set previously (fast on scroll/viewport renders).
    try{
      if (headerChanged){
        cols.forEach(c => {
          c.th.classList.remove('frozen-col', 'frozen-boundary');
          c.th.style.left = '';
          c.th.style.zIndex = '';
        });
      } else {
        toUnfreeze.forEach(idx => {
          const th = ths[idx];
          if (!th) return;
          th.classList.remove('frozen-col', 'frozen-boundary');
          th.style.left = '';
          th.style.zIndex = '';
        });
        if (shouldClearBoundary){
          const th = ths[prevBoundaryIdx];
          if (th) th.classList.remove('frozen-boundary');
        }
      }
    }catch(_){ }

    const bodyRows = Array.from(tbody.rows || []).filter(tr => !(tr && tr.classList && tr.classList.contains('md-vspacer')));

    // Body cleanup: when headers reorder, TD nodes move with their classList, so we must
    // clear stale sticky/boundary classes across the visible viewport.
    try{
      if (headerChanged){
        for (const tr of bodyRows){
          const cells = tr && tr.children ? tr.children : null;
          const n = cells ? cells.length : 0;
          for (let i = 0; i < n; i++){
            const td = cells[i];
            if (!td) continue;
            td.classList.remove('frozen-col', 'frozen-boundary');
            td.style.left = '';
            td.style.zIndex = '';
          }
        }
      } else {
        toUnfreeze.forEach(idx => {
          for (const tr of bodyRows){
            const td = tr.children[idx];
            if (!td) continue;
            td.classList.remove('frozen-col', 'frozen-boundary');
            td.style.left = '';
            td.style.zIndex = '';
          }
        });
        if (shouldClearBoundary && Number.isInteger(prevBoundaryIdx)){
          for (const tr of bodyRows){
            const td = tr.children[prevBoundaryIdx];
            if (td) td.classList.remove('frozen-boundary');
          }
        }
      }
    }catch(_){ }

    // Compute left offsets by packing frozen columns into a contiguous block starting at the left edge.
    let needRetry = false;
    let accLeft = 0;
    frozenList.forEach((c) => {
      const rect = c.th.getBoundingClientRect();
      const w = rect.width || c.th.offsetWidth || c.th.clientWidth || 0;
      if (!w || w <= 0) needRetry = true;
      const left = accLeft;

      // Header cell
      c.th.classList.add('frozen-col');
      c.th.style.left = left + 'px';
      c.th.style.zIndex = 30; // above body (reinforce CSS)

      // Body cells for this column
      for (const tr of bodyRows){
        const td = tr.children[c.idx];
        if (!td) continue;
        td.classList.add('frozen-col');
        td.style.left = left + 'px';
        // z-index for body cells comes from CSS and applyFrozenSticky for frozen rows
      }

      accLeft += w;
    });

    // Mark boundary (last frozen column)
    if (newBoundaryIdx != null){
      const th = ths[newBoundaryIdx];
      if (th) th.classList.add('frozen-boundary');
      for (const tr of bodyRows){
        const td = tr.children[newBoundaryIdx];
        if (td) td.classList.add('frozen-boundary');
      }
    }

    // Cache state for the next call (avoid N-cols x N-rows clears on scroll)
    applyFrozenColumns._prevHeaderSig = headerSig;
    applyFrozenColumns._prevFrozenIdxs = frozenIdxs;
    applyFrozenColumns._prevBoundaryIdx = newBoundaryIdx;

    // If widths were zero (layout not settled), retry once on the next frame
    try{
      if (needRetry && !applyFrozenColumns._rafScheduled){
        applyFrozenColumns._rafScheduled = true;
        requestAnimationFrame(() => { applyFrozenColumns._rafScheduled = false; applyFrozenColumns(); });
      }
    }catch(_){ }
	  }
  
  // Dedicated helper for the side-pane Ketcher instance (quick-add tool, global scope)
  async function waitForSidePaneKetcherEditor(maxMs = 6000) {
    const frame = document.getElementById('ketcherSideFrame');
    if (!frame) return null;
    // Ensure the iframe is pointed at KETCHER_URL once
    try{
      const curAttr = frame.getAttribute('src') || '';
      if (!curAttr) frame.setAttribute('src', KETCHER_URL);
    }catch(_){}
    const t0 = performance.now();
    return new Promise((resolve) => {
      (function tick(){
        try {
          const w = frame.contentWindow;
          const candidates = [
            w && w.ketcher,
            w && w.editor,
            w && w.Ketcher,
            w && w.KetcherEditor
          ].filter(Boolean);
          const ed = candidates.find(x =>
            x && (typeof x.getSmiles === 'function' || typeof x.setMolecule === 'function' || typeof x.setStruct === 'function')
          );
          if (ed) return resolve(ed);
        } catch(_) {}
        if (performance.now() - t0 > maxMs) return resolve(null);
        setTimeout(tick, 50);
      })();
    });
  }
  
  function getStagedResidue(row, pos){
  return (row && row._staged && row._staged[pos]) || null;
}
// 

//