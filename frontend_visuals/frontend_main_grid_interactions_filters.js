// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ===== Filter pane: row filters (per tab) =====
const btnFilterAdd = document.getElementById('btnFilterAdd');
const btnFilterActivateAll = document.getElementById('btnFilterActivateAll');
const btnFilterDeactivateAll = document.getElementById('btnFilterDeactivateAll');
const btnFilterDeleteAll = document.getElementById('btnFilterDeleteAll');
const filterCards = document.getElementById('filterCards');
const colHdrFilterSelection = document.getElementById('colHdrFilterSelection');

let _filterColMenuOpen = false;

// Cache: unique text values per (tab, colKey) for text filters.
// Avoid storing large arrays inside tab snapshots; recompute when rows change.
const _mdTextFilterValuesCache = new Map(); // cacheKey -> { epoch:number, values:string[] }
function _mdTextFilterCacheKey(colKey){
  const tabId = (typeof activeTabId !== 'undefined' && activeTabId != null) ? Number(activeTabId) : 0;
  return String(tabId) + ':' + String(colKey || '');
}
function _mdSplitTextCellForFilter(raw){
  try{
    const s0 = (raw == null) ? '' : String(raw);
    const s = s0.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const parts = s
      .split('\n')
      .map(x => (x == null) ? '' : String(x).trim())
      .filter(x => x !== '');
    // Blank cell => represent as a single empty token so "(blank)" can be selected.
    return parts.length ? parts : [''];
  }catch(_){
    return [''];
  }
}
function _mdTextFilterLabel(v){
  const s = (v == null) ? '' : String(v);
  return s ? s : '(blank)';
}
function _mdTextFilterSortAtoZ(values){
  const arr = Array.isArray(values) ? values.slice() : [];
  // Keep blank at the top (first) if present.
  const hasBlank = arr.includes('');
  const rest = arr.filter(v => v !== '');
  rest.sort((a, b) => {
    const al = String(a).toLowerCase();
    const bl = String(b).toLowerCase();
    if (al < bl) return -1;
    if (al > bl) return 1;
    // Deterministic tie-breaker (case-sensitive).
    const as = String(a);
    const bs = String(b);
    if (as < bs) return -1;
    if (as > bs) return 1;
    return 0;
  });
  return (hasBlank ? [''] : []).concat(rest);
}

function _mdIsAnchorAssayTextColKey(colKey){
  try{
    const key = String(colKey || '').trim();
    if (!key) return false;
    const cols = (state && Array.isArray(state.customCols)) ? state.customCols : [];
    const col = cols.find(c => c && String(c.key || '').trim() === key) || null;
    if (!col) return false;
    const a = (col && col.assay && typeof col.assay === 'object') ? col.assay : null;
    const p = a && a.protocol != null ? String(a.protocol).trim() : '';
    const s = a && a.assay != null ? String(a.assay).trim() : '';
    if (p || s){
      return (p === 'PK report' && s === 'Study Exists') || (p === 'QC Results' && s === 'QC Data');
    }
    const name = col.name != null ? String(col.name).trim() : '';
    return (name === 'PK report (Study Exists)') || (name === 'QC Results (QC Data)');
  }catch(_){
    return false;
  }
}

function _mdComputeUniqueTextValuesForColKey(colKey){
  const key = String(colKey || '').trim();
  const rows = Array.isArray(state.rows) ? state.rows : [];
  const set = new Set();
  const normalizeAnchors = _mdIsAnchorAssayTextColKey(key) && (typeof _mdNormalizeAssayAnchorText === 'function');
  for (const r of rows){
    let raw = _mdRowValueForColKey(r, key);
    if (normalizeAnchors) raw = _mdNormalizeAssayAnchorText(raw);
    const parts = _mdSplitTextCellForFilter(raw);
    for (const v of parts){
      set.add(String(v));
    }
  }
  return _mdTextFilterSortAtoZ(Array.from(set));
}
function _mdGetUniqueTextValuesForColKey(colKey){
  const key = String(colKey || '');
  const epoch = Number(state._rowsEpoch || 0);
  const ck = _mdTextFilterCacheKey(key);
  const cached = _mdTextFilterValuesCache.get(ck);
  if (cached && cached.epoch === epoch && Array.isArray(cached.values)) return cached.values;
  const values = _mdComputeUniqueTextValuesForColKey(key);
  _mdTextFilterValuesCache.set(ck, { epoch, values });
  // Simple LRU-ish cap (drop oldest insertions).
  try{
    const MAX = 40;
    if (_mdTextFilterValuesCache.size > MAX){
      const firstKey = _mdTextFilterValuesCache.keys().next().value;
      if (firstKey != null) _mdTextFilterValuesCache.delete(firstKey);
    }
  }catch(_){ }
  return values;
}

function _mdRowFilterType(f){
  const t = (f && f.type != null) ? String(f.type).toLowerCase() : '';
  if (t === 'text' || t === 'values' || t === 'enum') return 'text';
  if (t === 'structure' || t === 'struct') return 'structure';
  return 'range'; // default (legacy numeric filters)
}

// Coalesce row-filter driven grid updates (e.g., slider drags) to at most once per frame.
let _mdRowFilterGridRaf = null;
function _mdScheduleRowFilterGridUpdate(){
  try{
    if (_mdRowFilterGridRaf) return;
    _mdRowFilterGridRaf = requestAnimationFrame(() => {
      _mdRowFilterGridRaf = null;
      try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
    });
  }catch(_){
    try{ _mdRenderGridRowsOnlyForce(); }catch(__){ }
  }
}

function _mdSyncMasterHeaderCheckbox(){
  try{
    const master = thead && thead.querySelector ? thead.querySelector('th.col-sel input[type="checkbox"]') : null;
    if (master) master.checked = !!state.masterOn;
  }catch(_){ }
  try{ applyMasterHeaderHighlight(); }catch(_){ }
}

function _mdEnsureRowFilterState(){
  try{ if (!Array.isArray(state.rowFilters)) state.rowFilters = []; }catch(_){ state.rowFilters = []; }
  try{ if (!Number.isInteger(state._rowFilterSeq)) state._rowFilterSeq = 0; }catch(_){ state._rowFilterSeq = 0; }
}

function _mdParseFiniteNumberStrict(v){
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function _mdRowValueForColKey(row, colKey){
  const r = row || {};
  const key = String(colKey || '');
  if (!key) return null;
  // Match the grid's meta-cell mapping semantics (see computeDisplayOrderRows).
  if (key === 'id:smiles') return r.smiles ?? null;
  if (key === 'id:structure_id') return r.id ?? null;
  if (key === 'id:virtual') return r.virtualId ?? null;
  if (key === 'structure') return r.smiles ?? null;
  if (key === 'reg:cmg_inventory_solid' || key === 'reg:cmg_inventory_liquid'){
    try{
      if (window.InventoryData && typeof window.InventoryData.getFilterNumberForRow === 'function'){
        const v = window.InventoryData.getFilterNumberForRow(r, key);
        if (v != null) return v;
      }
    }catch(_){ }
  }
  if (key.startsWith('assay:') && key !== 'assay:available'){
    try{
      if (window.AssayData && typeof window.AssayData.getFilterNumberForRow === 'function'){
        const v = window.AssayData.getFilterNumberForRow(r, key);
        if (v != null) return v;
      }
    }catch(_){ }
  }
  return (r && r.meta) ? r.meta[key] : null;
}

function _mdRowFilterNextId(){
  _mdEnsureRowFilterState();
  state._rowFilterSeq = ((state._rowFilterSeq || 0) + 1) >>> 0;
  return state._rowFilterSeq;
}

function _mdFindRowFilterByKey(colKey){
  _mdEnsureRowFilterState();
  const key = String(colKey || '');
  if (!key) return null;
  return (state.rowFilters || []).find(f => f && String(f.key || '') === key) || null;
}

function _mdIsNumericColumn(col){
  const c = col || {};
  const kind = String(c.kind || '').toLowerCase();
  if (kind === 'num' || kind === 'number' || kind === 'numeric') return true;
  // Heuristic fallback: consider numeric only if we can find numeric values and never see non-numeric non-empty.
  const key = String(c.key || '');
  if (!key) return false;
  if (key === 'reg:cmg_inventory_solid' || key === 'reg:cmg_inventory_liquid') return true;
  if (key.startsWith('assay:') && key !== 'assay:available'){
    try{
      const sum = _assayColSummary(key);
      return !!(sum && sum.hasNumeric);
    }catch(_){
      return false;
    }
  }
  let sawNum = false;
  let checked = 0;
  const rows = Array.isArray(state.rows) ? state.rows : [];
  const lim = Math.min(rows.length, 400);
  for (let i = 0; i < lim; i++){
    const raw = _mdRowValueForColKey(rows[i], key);
    const s = (raw == null) ? '' : String(raw).trim();
    if (!s) continue;
    checked++;
    const n = _mdParseFiniteNumberStrict(s);
    if (n == null) return false;
    sawNum = true;
    if (checked >= 40 && sawNum) break; // enough confidence
  }
  return sawNum;
}

function _mdComputeBoundsForColKey(colKey){
  const key = String(colKey || '');
  const rows = Array.isArray(state.rows) ? state.rows : [];
  if (key === 'reg:cmg_inventory_solid' || key === 'reg:cmg_inventory_liquid'){
    try{
      if (window.InventoryData && typeof window.InventoryData.getFilterBoundsForKey === 'function'){
        const b = window.InventoryData.getFilterBoundsForKey(key, rows);
        if (b && Number.isFinite(Number(b.min)) && Number.isFinite(Number(b.max)) && Number(b.count) > 0){
          return { min: Number(b.min), max: Number(b.max), count: Number(b.count) };
        }
      }
    }catch(_){ }
  }
  let min = null, max = null, count = 0;
  for (const r of rows){
    const n = _mdParseFiniteNumberStrict(_mdRowValueForColKey(r, key));
    if (n == null) continue;
    count++;
    if (min == null || n < min) min = n;
    if (max == null || n > max) max = n;
  }
  if (min == null || max == null) return { min: 0, max: 0, count: 0 };
  return { min, max, count };
}

// ===== Structure Filter (Structure column) =====
// Matching is done server-side (RDKit) via POST /filter/structure.
// The frontend stores the computed match map (smiles -> bool) on the filter object
// and applies it in computeDisplayOrderRows().

// Structure Filter card UI sizing (only affects the Structure Filter dashed card).
// Note: this is the height of the filter "frame" (the inner scrollable grid region),
// not the entire card including the bottom toggle row.
const MD_STRUCT_FILTER_DEFAULT_HEIGHT_PX = 130;
const MD_STRUCT_FILTER_MIN_HEIGHT_PX = 130;

function _mdEnsureStructureFilterState(f){
  if (!f || typeof f !== 'object') return;
  try{
    if (!Array.isArray(f.draftItems)) f.draftItems = [];
    if (!Array.isArray(f.appliedItems)) f.appliedItems = [];
    const dj = String(f.draftJoin || '').toLowerCase();
    if (dj !== 'and' && dj !== 'or') f.draftJoin = 'and';
    const aj = String(f.appliedJoin || '').toLowerCase();
    if (aj !== 'and' && aj !== 'or') f.appliedJoin = f.draftJoin;
    const dm = String(f.draftMatch || '').toLowerCase();
    if (dm !== 'exact' && dm !== 'substructure') f.draftMatch = 'substructure';
    const am = String(f.appliedMatch || '').toLowerCase();
    if (am !== 'exact' && am !== 'substructure') f.appliedMatch = f.draftMatch;
    if (typeof f.draftActive !== 'boolean') f.draftActive = false;
    if (typeof f.appliedActive !== 'boolean') f.appliedActive = false;
    if (typeof f.draftInverted !== 'boolean') f.draftInverted = false;
	    if (typeof f.appliedInverted !== 'boolean') f.appliedInverted = false;
	    if (!Number.isInteger(f._itemSeq)) f._itemSeq = 0;
	    if (!Number.isFinite(Number(f.uiHeightPx)) || Number(f.uiHeightPx) <= 0) f.uiHeightPx = MD_STRUCT_FILTER_DEFAULT_HEIGHT_PX;
	    if (!Number.isFinite(Number(f.uiScrollTop)) || Number(f.uiScrollTop) < 0) f.uiScrollTop = 0;
	    if (!(f._matchBySmiles instanceof Map)) f._matchBySmiles = new Map();
	    if (!Number.isInteger(f._matchReqSeq)) f._matchReqSeq = 0;
	    if (!Number.isInteger(f._matchRowsEpoch)) f._matchRowsEpoch = -1;
    if (typeof f._matchSig !== 'string') f._matchSig = '';
  }catch(_){ }
}

function _mdStructFilterNextItemId(f){
  _mdEnsureStructureFilterState(f);
  f._itemSeq = ((f._itemSeq || 0) + 1) >>> 0;
  return f._itemSeq;
}

function _mdStructFilterTrimSmiles(s){
  try{ return String(s || '').trim(); }catch(_){ return ''; }
}

function _mdStructFilterItemsSmiles(items){
  const out = [];
  const arr = Array.isArray(items) ? items : [];
  for (const it of arr){
    const s = _mdStructFilterTrimSmiles(it && it.smiles);
    if (s) out.push(s);
  }
  return out;
}

function _mdStructFilterItemsPayload(items){
  const out = [];
  const arr = Array.isArray(items) ? items : [];
  for (const it of arr){
    const s = _mdStructFilterTrimSmiles(it && it.smiles);
    if (!s) continue;
    out.push({ smiles: s, wide: !!(it && it.wide) });
  }
  return out;
}

function _mdStructFilterSigForApplied(f, rowsEpoch){
  _mdEnsureStructureFilterState(f);
  const mode = String(f.appliedMatch || 'substructure').toLowerCase();
  const join = String(f.appliedJoin || 'and').toLowerCase();
  const pats = [];
  const items = Array.isArray(f.appliedItems) ? f.appliedItems : [];
  for (const it of items){
    const s = _mdStructFilterTrimSmiles(it && it.smiles);
    if (!s) continue;
    if (mode === 'exact') pats.push(s);
    else pats.push(s + ((it && it.wide) ? '^w' : '^d'));
  }
  // Order does not change semantics; but keep stable to avoid churn.
  const key = mode + '|' + join + '|' + pats.join('||') + '|e:' + String(rowsEpoch || 0);
  return key;
}

function _mdStructFilterClearMatches(f){
  _mdEnsureStructureFilterState(f);
  try{ f._matchBySmiles = new Map(); }catch(_){ try{ f._matchBySmiles && f._matchBySmiles.clear && f._matchBySmiles.clear(); }catch(__){ } }
  f._matchRowsEpoch = -1;
  f._matchSig = '';
  try{ f._matchPending = false; }catch(_){ }
}

function _mdStructFilterSyncPendingUi(f){
  try{
    if (!f || typeof f !== 'object') return;
    const el = f._uiPendingEl;
    if (!el || !el.style) return;
    el.style.display = f._matchPending ? 'flex' : 'none';
  }catch(_){ }
}

async function _mdStructFilterFetchMatches(f, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  _mdEnsureStructureFilterState(f);

  if (!f.appliedActive){
    _mdStructFilterClearMatches(f);
    return { ok:true, skipped:true };
  }

  const patterns = _mdStructFilterItemsPayload(f.appliedItems);
  if (!patterns.length){
    // Active but empty: treat as no constraint.
    _mdStructFilterClearMatches(f);
    return { ok:true, skipped:true };
  }

  const epoch = Number(state._rowsEpoch || 0);
  const sig = _mdStructFilterSigForApplied(f, epoch);
  if (!o.force && f._matchSig === sig && f._matchRowsEpoch === epoch && (f._matchBySmiles instanceof Map) && f._matchBySmiles.size){
    return { ok:true, cached:true };
  }

  // Deduplicate in-flight work per filter.
  if (!o.force && f._matchPromise && f._matchPromiseSig === sig){
    return f._matchPromise;
  }

  const reqSeq = (f._matchReqSeq = ((f._matchReqSeq || 0) + 1) >>> 0);
  const thisReq = reqSeq;
  f._matchPending = true;
  _mdStructFilterSyncPendingUi(f);

  const promise = (async () => {
    // Ensure server is reachable before spending time building a large payload.
    try{
      const okSrv = await checkServer(true);
      if (!okSrv) throw new Error('Local API offline');
    }catch(e){
      f._matchPending = false;
      _mdStructFilterSyncPendingUi(f);
      try{ window.showInfoToast && window.showInfoToast('Structure filter: local API is offline.'); }catch(_){ }
      return { ok:false, error:String(e && e.message ? e.message : e) };
    }

    // Build unique target smiles list (avoid repeated RDKit work server-side).
    const idToSmiles = new Map();
    const targets = [];
    try{
      const rows = Array.isArray(state.rows) ? state.rows : [];
      const seen = new Set();
      let n = 0;
      for (const r of rows){
        const smi = _mdStructFilterTrimSmiles(r && r.smiles);
        if (!smi) continue;
        if (seen.has(smi)) continue;
        seen.add(smi);
        const id = 't' + String(n++);
        idToSmiles.set(id, smi);
        targets.push({ id, smiles: smi });
      }
    }catch(_){ }

	    // If there are no targets (empty grid), keep empty map.
	    if (!targets.length){
	      if (f._matchReqSeq !== thisReq) return { ok:false, stale:true };
	      f._matchPending = false;
	      _mdStructFilterSyncPendingUi(f);
	      f._matchBySmiles = new Map();
	      f._matchRowsEpoch = epoch;
	      f._matchSig = sig;
	      return { ok:true, empty:true };
	    }

    const mode = String(f.appliedMatch || 'substructure').toLowerCase() === 'exact' ? 'exact' : 'substructure';
    const join = String(f.appliedJoin || 'and').toLowerCase() === 'or' ? 'or' : 'and';

    const map = new Map();
    let statsLast = null;
    const BATCH_MAX = Math.max(200, Math.min(8000, Number(window.STRUCTURE_FILTER_BATCH_MAX || 2000) || 2000));

    for (let i = 0; i < targets.length; i += BATCH_MAX){
      // Drop stale results when newer request superseded this one.
      if (f._matchReqSeq !== thisReq) { return { ok:false, stale:true }; }

      const batch = targets.slice(i, i + BATCH_MAX);
      let resp = null;
      let data = null;
      try{
        resp = await fetch(API + '/filter/structure', {
          method:'POST',
          headers:{ 'Content-Type':'application/json' },
          cache:'no-store',
          body: JSON.stringify({ targets: batch, patterns, mode, join, use_chirality: false })
        });
        if (f._matchReqSeq !== thisReq) { return { ok:false, stale:true }; }
        data = await resp.json().catch(() => ({}));
        if (f._matchReqSeq !== thisReq) { return { ok:false, stale:true }; }
      }catch(e){
        if (f._matchReqSeq !== thisReq) { return { ok:false, stale:true }; }
        f._matchPending = false;
        _mdStructFilterSyncPendingUi(f);
        return { ok:false, error:String(e && e.message ? e.message : e) };
      }

      if (!resp || !resp.ok || !data || !data.ok){
        if (f._matchReqSeq !== thisReq) { return { ok:false, stale:true }; }
        f._matchPending = false;
        _mdStructFilterSyncPendingUi(f);
        const msg = (data && data.error) ? String(data.error) : ('HTTP ' + (resp ? resp.status : ''));
        return { ok:false, error: msg || 'Structure filter failed' };
      }

      statsLast = (data && data.stats) ? data.stats : statsLast;
      try{
        const res = Array.isArray(data.results) ? data.results : [];
        for (const rec of res){
          const id = (rec && rec.id != null) ? String(rec.id) : '';
          if (!id) continue;
          const smi = idToSmiles.get(id);
          if (!smi) continue;
          map.set(smi, !!(rec && rec.match));
        }
      }catch(_){ }
    }

    if (f._matchReqSeq !== thisReq) { return { ok:false, stale:true }; }
    f._matchBySmiles = map;
    f._matchRowsEpoch = epoch;
    f._matchSig = sig;
    f._matchPending = false;
    _mdStructFilterSyncPendingUi(f);
    return { ok:true, stats: statsLast };
  })();

  f._matchPromise = promise;
  f._matchPromiseSig = sig;
  return promise.finally(() => {
    try{
      if (f._matchPromise === promise) f._matchPromise = null;
      if (f._matchPromiseSig === sig) f._matchPromiseSig = '';
    }catch(_){ }
  });
}

function _mdScheduleStructFilterRecalc(f, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  _mdEnsureStructureFilterState(f);
  const delay = Number.isFinite(Number(o.delay)) ? Math.max(0, Number(o.delay)) : 80;
  try{
    if (f._matchTimer) return;
	    f._matchTimer = setTimeout(() => {
	      f._matchTimer = null;
	      const p = _mdStructFilterFetchMatches(f, { force: !!o.force });
	      void p
	        .then((res) => {
	          // Apply filter to the grid as soon as matches are updated.
	          if (res && res.ok){
	            try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
	            try{ clearRectSelection(); }catch(_){ }
	            try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
	            try{ _mdSyncMasterHeaderCheckbox(); }catch(_){ }
	          }
	        })
	        .catch((e) => {
	          try{ window.showInfoToast && window.showInfoToast('Structure filter failed: ' + String(e && e.message ? e.message : e)); }catch(_){ }
	        });
	    }, delay);
	  }catch(_){
	    // Best-effort immediate.
	    void _mdStructFilterFetchMatches(f, { force: !!o.force });
  }
}

// Right-click menu for structure filter grid cells (Edit/Delete per cell).
let _mdStructFilterMenu = null;
let _mdStructFilterMenuCtx = null; // { filterKey:'structure', itemId:number }

function _mdEnsureStructFilterMenu(){
  if (_mdStructFilterMenu && _mdStructFilterMenu.parentNode) return _mdStructFilterMenu;
  const m = document.createElement('div');
  m.id = 'mdStructFilterMenu';
  m.className = 'md-menu';
  m.style.display = 'none';
  m.innerHTML = `
    <button type="button" data-act="edit">Edit Structure Filter</button>
    <button type="button" data-act="delete" class="md-menu-danger">Delete Structure Filter</button>
  `;
  document.body.appendChild(m);

  m.addEventListener('click', (ev) => {
    const btn = ev && ev.target && ev.target.closest ? ev.target.closest('button[data-act]') : null;
    if (!btn) return;
    const act = String(btn.getAttribute('data-act') || '');
    const ctx = _mdStructFilterMenuCtx;
    _mdHideStructFilterMenu();
    if (!ctx || !ctx.filterRef) return;
    const f = ctx.filterRef;
    const itemId = ctx.itemId;
    _mdEnsureStructureFilterState(f);
    const items = Array.isArray(f.draftItems) ? f.draftItems : [];
    const idx = items.findIndex(it => it && Number(it.id) === Number(itemId));
    if (idx < 0) return;
    const item = items[idx];
    if (act === 'delete'){
      items.splice(idx, 1);
      // Keep applied in sync if active.
      if (f.appliedActive){
        f.appliedItems = items.map(x => x); // same objects
        _mdStructFilterClearMatches(f);
        _mdScheduleStructFilterRecalc(f, { delay: 0, force: true });
      }
      _mdMarkDirtyActiveTab();
      _mdRenderFilterPane();
      return;
    }
    if (act === 'edit'){
      const smi0 = _mdStructFilterTrimSmiles(item && item.smiles);
      if (typeof window.openStructureFilterEditor !== 'function'){
        try{ window.showInfoToast && window.showInfoToast('Structure editor is not ready yet.'); }catch(_){ }
        return;
      }
      window.openStructureFilterEditor({
        smiles: smi0,
        onDone: (nextSmiles) => {
          const smi = _mdStructFilterTrimSmiles(nextSmiles);
          if (!smi) return;
          item.smiles = smi;
          item.svg = '';
          if (f.appliedActive){
            f.appliedItems = items.map(x => x);
            _mdStructFilterClearMatches(f);
            _mdScheduleStructFilterRecalc(f, { delay: 0, force: true });
          }
          _mdMarkDirtyActiveTab();
          _mdRenderFilterPane();
        }
      });
      return;
    }
  });

  // Click-away close
  document.addEventListener('mousedown', (ev) => {
    if (!_mdStructFilterMenu) return;
    if ((_mdStructFilterMenu.style.display || '') === 'none') return;
    const t = ev && ev.target;
    if (!t) return;
    if (t === _mdStructFilterMenu || (_mdStructFilterMenu.contains && _mdStructFilterMenu.contains(t))) return;
    _mdHideStructFilterMenu();
  }, true);
  document.addEventListener('keydown', (ev) => {
    if (!_mdStructFilterMenu) return;
    if ((_mdStructFilterMenu.style.display || '') === 'none') return;
    if (ev.key === 'Escape') _mdHideStructFilterMenu();
  }, true);

  _mdStructFilterMenu = m;
  return m;
}

function _mdHideStructFilterMenu(){
  if (!_mdStructFilterMenu) return;
  try{ _mdStructFilterMenu.style.display = 'none'; }catch(_){ }
  _mdStructFilterMenuCtx = null;
}

function _mdShowStructFilterMenu(x, y, ctx){
  const m = _mdEnsureStructFilterMenu();
  _mdStructFilterMenuCtx = ctx || null;
  try{
    const pad = 8;
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    m.style.visibility = 'hidden';
    m.style.display = 'block';
    const W = m.offsetWidth || 220;
    const H = m.offsetHeight || 80;
    let left = Number(x) || 0;
    let top = Number(y) || 0;
    if (left + W + pad > vw) left = Math.max(pad, vw - W - pad);
    if (top + H + pad > vh) top = Math.max(pad, vh - H - pad);
    m.style.left = `${Math.round(left)}px`;
    m.style.top  = `${Math.round(top)}px`;
    m.style.visibility = 'visible';
  }catch(_){
    try{ m.style.visibility = 'visible'; }catch(__){ }
  }
}

// Keep filter slider bounds (dataMin/dataMax) in sync with tab row data.
// When bounds change, reset selection to full span and apply immediately.
let _mdRowFilterBoundsLastEpoch = null;
let _mdRowFilterBoundsRefreshTimer = null;
let _mdRowFilterBoundsForceNext = false;
let _mdRowFilterBoundsPreserveNext = false;

function _mdScheduleRowFilterBoundsRefresh(opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  if (o.force) _mdRowFilterBoundsForceNext = true;
  if (o.preserve) _mdRowFilterBoundsPreserveNext = true;
  if (_mdRowFilterBoundsRefreshTimer) return;
  const delay = Number.isFinite(Number(o.delay)) ? Math.max(0, Number(o.delay)) : 80;
  _mdRowFilterBoundsRefreshTimer = setTimeout(() => {
    _mdRowFilterBoundsRefreshTimer = null;
    const force = !!_mdRowFilterBoundsForceNext;
    _mdRowFilterBoundsForceNext = false;
    const preserve = !!_mdRowFilterBoundsPreserveNext;
    _mdRowFilterBoundsPreserveNext = false;
    try{ _mdRefreshRowFilterBoundsNow({ force, preserve }); }catch(_){ }
  }, delay);
}

function _mdRefreshRowFilterBoundsNow(opts){
  _mdEnsureRowFilterState();
  const o = (opts && typeof opts === 'object') ? opts : {};
  const force = !!o.force;
  const preserve = !!o.preserve;
  const epoch = Number(state._rowsEpoch || 0);
  if (!force && _mdRowFilterBoundsLastEpoch === epoch) return;
  _mdRowFilterBoundsLastEpoch = epoch;

  const filters = Array.isArray(state.rowFilters) ? state.rowFilters : [];
  if (!filters.length) return;

  const rows = Array.isArray(state.rows) ? state.rows : [];
  const rangeKeys = [];
  const rangeStats = new Map(); // key -> { min, max, count }
  for (const f of filters){
    if (!f || !f.key) continue;
    if (_mdRowFilterType(f) !== 'range') continue;
    const key = String(f.key || '');
    if (!key) continue;
    if (rangeStats.has(key)) continue;
    rangeStats.set(key, { min: null, max: null, count: 0 });
    rangeKeys.push(key);
  }

  // Single pass across rows to compute bounds for all range filter keys.
  if (rangeKeys.length){
    // Special-case CMG inventory bounds: based on per-(row, calibr_id) sums.
    try{
      const invKeys = rangeKeys.filter(k => k === 'reg:cmg_inventory_solid' || k === 'reg:cmg_inventory_liquid');
      if (invKeys.length && window.InventoryData && typeof window.InventoryData.getFilterBoundsForKey === 'function'){
        for (const key of invKeys){
          const st = rangeStats.get(key);
          if (!st) continue;
          const b = window.InventoryData.getFilterBoundsForKey(key, rows);
          st.min = (b && Number.isFinite(Number(b.min))) ? Number(b.min) : null;
          st.max = (b && Number.isFinite(Number(b.max))) ? Number(b.max) : null;
          st.count = (b && Number.isFinite(Number(b.count))) ? Number(b.count) : 0;
        }
      }
    }catch(_){ }

    const scanKeys = rangeKeys.filter(k => k !== 'reg:cmg_inventory_solid' && k !== 'reg:cmg_inventory_liquid');
    if (!scanKeys.length){
      // inventory-only bounds already computed above
    } else {
    for (const r of rows){
      if (!r) continue;
      for (const key of scanKeys){
        const st = rangeStats.get(key);
        if (!st) continue;
        const n = _mdParseFiniteNumberStrict(_mdRowValueForColKey(r, key));
        if (n == null) continue;
        st.count++;
        if (st.min == null || n < st.min) st.min = n;
        if (st.max == null || n > st.max) st.max = n;
      }
    }
    }
  }

  let paneChanged = false;
  let gridNeedsRefilter = false;

  for (const f of filters){
    if (!f || !f.key) continue;
    const key = String(f.key || '');
    const fType = _mdRowFilterType(f);

    if (fType === 'text'){
      // Auto-refresh unique value set; drop selected values that no longer exist.
      const allNow = new Set(_mdGetUniqueTextValuesForColKey(key));
      const beforeDraft = Array.isArray(f.draftValues) ? f.draftValues.slice() : [];
      const beforeApplied = Array.isArray(f.appliedValues) ? f.appliedValues.slice() : [];
      const afterDraft = beforeDraft.filter(v => allNow.has(String(v)));
      const afterApplied = beforeApplied.filter(v => allNow.has(String(v)));

      const draftChanged = afterDraft.length !== beforeDraft.length || afterDraft.some((v, i) => v !== beforeDraft[i]);
      const appliedChanged = afterApplied.length !== beforeApplied.length || afterApplied.some((v, i) => v !== beforeApplied[i]);

      if (draftChanged){
        paneChanged = true;
        f.draftValues = afterDraft;
      }
      if (appliedChanged){
        paneChanged = true;
        f.appliedValues = afterApplied;
        if (f.appliedActive) gridNeedsRefilter = true;
      }
      continue;
    }

    // Range/numeric filters
    const st = rangeStats.get(key);
    if (!st) continue;

    if (!(st.count > 0)){
      // No numeric values => auto-disable filter so it doesn't hide everything.
      const wasApplied = !!f.appliedActive;
      const wasDraft = !!f.draftActive;
      if (wasApplied || wasDraft) paneChanged = true;
      if (wasApplied) gridNeedsRefilter = true;
      f.draftActive = false;
      f.appliedActive = false;
      try{ f.draftInverted = false; }catch(_){ }
      try{ f.appliedInverted = false; }catch(_){ }
      continue;
    }

    const newMin = Number(st.min);
    const newMax = Number(st.max);
    if (!Number.isFinite(newMin) || !Number.isFinite(newMax)) continue;

    const oldMin = Number(f.dataMin);
    const oldMax = Number(f.dataMax);
    const boundsChanged = (!Number.isFinite(oldMin) || !Number.isFinite(oldMax) || oldMin !== newMin || oldMax !== newMax);
    if (!boundsChanged) continue;

    paneChanged = true;
    if (f.appliedActive) gridNeedsRefilter = true;

    // Update data bounds and keep selection valid.
    f.dataMin = newMin;
    f.dataMax = newMax;
    const step = _mdFilterStepForBounds(newMin, newMax);
    f.step = step;
    f.decimals = _mdFilterDecimalsForStep(step);

    if (preserve){
      const clamp = (x) => _mdClamp(x, newMin, newMax);
      const clampPair = (a, b) => {
        let x0 = Number(a), y0 = Number(b);
        if (!Number.isFinite(x0)) x0 = newMin;
        if (!Number.isFinite(y0)) y0 = newMax;
        x0 = clamp(x0);
        y0 = clamp(y0);
        const lo = Math.min(x0, y0);
        const hi = Math.max(x0, y0);
        return { lo, hi };
      };

      const d = clampPair(f.draftMin, f.draftMax);
      f.draftMin = d.lo;
      f.draftMax = d.hi;
      // Preserve inversion/active state; only clamp values.

      if (f.appliedActive){
        const a = clampPair(f.appliedMin, f.appliedMax);
        f.appliedMin = a.lo;
        f.appliedMax = a.hi;
      }
    } else {
      // Legacy behavior: reset selection to full span (applied immediately).
      f.draftMin = newMin;
      f.draftMax = newMax;
      f.draftInverted = false;

      f.appliedMin = newMin;
      f.appliedMax = newMax;
      f.appliedInverted = false;
    }

    // Bounds changes are auto-applied; keep the visible (draft) state in sync.
    if (f.appliedActive) f.draftActive = true;
  }

  if (paneChanged){
    try{ _mdRenderFilterPane(); }catch(_){ }
  }
  if (gridNeedsRefilter){
    try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
    try{ clearRectSelection(); }catch(_){ }
    try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
  }
}

function _mdFilterStepForBounds(min, max){
  const a = Number(min), b = Number(max);
  const span = Math.abs(b - a);
  if (!Number.isFinite(span) || span <= 0) return 0.01;
  return (span <= 1) ? 0.001 : 0.01;
}

function _mdFilterDecimalsForStep(step){
  const s = String(step || '');
  const m = s.match(/\.(\d+)/);
  return m ? m[1].length : 0;
}

function _mdClamp(n, lo, hi){
  const x = Number(n);
  if (!Number.isFinite(x)) return lo;
  return Math.min(hi, Math.max(lo, x));
}

function _mdFormatNum(n, decimals){
  const d = Math.max(0, Math.min(10, Number(decimals) || 0));
  const x = Number(n);
  if (!Number.isFinite(x)) return '';
  if (d === 0) return String(Math.round(x));
  // trim trailing zeros for display friendliness
  const s = x.toFixed(d);
  return s.replace(/(\.\d*?[1-9])0+$/,'$1').replace(/\.0+$/,'');
}

function _mdPruneRowSelectionToVisibleRows(){
  // Hidden rows should behave like they don't exist in the UI: never stay selected.
  let ordered = [];
  try{ ordered = computeDisplayOrderRows(); }catch(_){ ordered = Array.isArray(state.rows) ? state.rows.slice() : []; }
  const visSet = new Set(ordered || []);
  try{
    const rows = Array.isArray(state.rows) ? state.rows : [];
    for (const r of rows){
      if (!r || !r._sel) continue;
      if (!visSet.has(r)) r._sel = false;
    }
  }catch(_){ }
  // Master checkbox reflects visible (ordered) rows only.
  try{
    const vis = Array.isArray(ordered) ? ordered : [];
    state.masterOn = !!(vis.length && vis.every(r => r && r._sel));
  }catch(_){ state.masterOn = false; }
}

function _mdRenderGridRowsOnlyForce(){
  // Row filters change only the display order; avoid full reflow/header rebuild.
  try{
    if (typeof _gridCache !== 'undefined' && _gridCache) _gridCache.sourceLen = -1;
  }catch(_){ }
  try{ render({ rowsOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
  // Keep header visuals in sync without a full header rebuild.
  try{
    const master = thead && thead.querySelector ? thead.querySelector('th.col-sel input[type="checkbox"]') : null;
    if (master) master.checked = !!state.masterOn;
  }catch(_){ }
  try{ applyMasterHeaderHighlight(); }catch(_){ }
}

function _mdRenderFilterPane(){
  if (!filterCards) return;
  _mdEnsureRowFilterState();
  const filters = Array.isArray(state.rowFilters) ? state.rowFilters : [];
  filterCards.innerHTML = '';

  const frag = document.createDocumentFragment();
  // Some card UIs (text filters) rely on accurate layout measurements (e.g. clientHeight).
  // When building into a DocumentFragment, elements are disconnected and layout is 0.
  // Queue any such work to run after the fragment is appended.
  const postAttach = [];

  filters.forEach(f => {
    if (!f || !f.key) return;
    const colKey = String(f.key || '');
	    const fType = _mdRowFilterType(f);
	    const card = document.createElement('div');
	    card.className = 'side-pane-card md-filter-card';
	    card.dataset.key = colKey;

	    const legend = document.createElement('div');
	    legend.className = 'side-pane-card-legend side-pane-card-legend--deletable';

	    const title = document.createElement('div');
	    title.className = 'side-pane-card-title';
	    title.textContent = String(f.name || colKey) + ' Filter';

	    const btnDelTop = document.createElement('button');
	    btnDelTop.type = 'button';
	    btnDelTop.className = 'side-pane-card-title side-pane-card-delete';
	    btnDelTop.textContent = 'Delete';
	    btnDelTop.title = 'Delete this filter';

	    function _deleteThisFilter(){
	      _mdEnsureRowFilterState();
	      state.rowFilters = (state.rowFilters || []).filter(x => x && String(x.key || '') !== colKey);
	      _mdMarkDirtyActiveTab();
	      _mdRenderFilterPane();
	      try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
	      try{ clearRectSelection(); }catch(_){ }
	      try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
	    }
	    btnDelTop.onclick = _deleteThisFilter;

	    legend.append(title, btnDelTop);
	    card.appendChild(legend);

    const body = document.createElement('div');
    body.className = 'side-pane-card-body';

    // ===== Structure filter card (Structure column) =====
    if (fType === 'structure'){
      _mdEnsureStructureFilterState(f);

      body.classList.add('md-filter-struct-body');

	      const frame = document.createElement('div');
	      frame.className = 'md-structfilter-frame';

	      const defaultH = MD_STRUCT_FILTER_DEFAULT_HEIGHT_PX;
	      const minH = MD_STRUCT_FILTER_MIN_HEIGHT_PX;
	      let h0 = Number(f.uiHeightPx);
	      if (!Number.isFinite(h0) || h0 <= 0) h0 = defaultH;
	      h0 = Math.max(minH, Math.floor(h0));
	      f.uiHeightPx = h0;
	      frame.style.height = `${h0}px`;

	      const status = document.createElement('div');
	      status.className = 'md-structfilter-status';
	      status.textContent = 'Applying filter…';
	      status.style.display = f._matchPending ? 'flex' : 'none';
	      frame.appendChild(status);
	      try{ f._uiPendingEl = status; }catch(_){ }

      function _renderSvgInto(targetEl, svgText){
        if (!targetEl) return;
        const raw = String(svgText || '').trim();
        if (!raw || !raw.startsWith('<')) return;
        try{
          const safe = (typeof sanitizeSvgMarkup === 'function') ? sanitizeSvgMarkup(raw) : raw;
          targetEl.innerHTML = safe;
          const svg = targetEl.querySelector && targetEl.querySelector('svg');
          if (svg){ svg.setAttribute('width','100%'); svg.setAttribute('height','100%'); }
        }catch(_){ }
      }

	      function _scheduleThumbRender(item, targetEl){
	        const smi = _mdStructFilterTrimSmiles(item && item.smiles);
	        if (!smi) return;
	        if (item && item._thumbInFlight) return;
	        try{ item._thumbInFlight = true; }catch(_){ }

        (async () => {
          try{
            const svgKnobs = (typeof _svgLabelPayload === 'function') ? _svgLabelPayload() : {};
            const resp = await fetch(API + '/render/molecule_svg', {
              method:'POST',
              headers:{ 'Content-Type':'application/json' },
              body: JSON.stringify({ smiles: smi, ...svgKnobs })
            });
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const svg = await resp.text();
            if (svg && svg.trim().startsWith('<')){
              try{ item.svg = svg; }catch(_){ }
              if (targetEl && targetEl.isConnected) _renderSvgInto(targetEl, svg);
            }
          }catch(_){ /* non-fatal */ }
          try{ item._thumbInFlight = false; }catch(_){ }
	        })();
	      }

	      function _wideToggleLabelForItem(item){
	        return (item && item.wide) ? 'wide match (click to change)' : 'default match (click to change)';
	      }

	      function _openEditorForItem(itemOrNull){
	        if (typeof window.openStructureFilterEditor !== 'function'){
	          try{ window.showInfoToast && window.showInfoToast('Structure editor is not ready yet.'); }catch(_){ }
	          return;
	        }
        const existing = itemOrNull ? _mdStructFilterTrimSmiles(itemOrNull.smiles) : '';
        window.openStructureFilterEditor({
          smiles: existing,
          onDone: (nextSmiles) => {
            const smi = _mdStructFilterTrimSmiles(nextSmiles);
            if (!smi) return;
            const items = Array.isArray(f.draftItems) ? f.draftItems : (f.draftItems = []);

	            if (itemOrNull){
	              itemOrNull.smiles = smi;
	              itemOrNull.svg = '';
	            } else {
	              items.push({ id: _mdStructFilterNextItemId(f), smiles: smi, svg: '', wide: false });
	            }

            // Keep applied state in sync when active (apply immediately).
            if (f.appliedActive){
              f.appliedItems = items.slice();
              f.appliedInverted = !!f.draftInverted;
              f.appliedJoin = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
              f.appliedMatch = (String(f.draftMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure';
              _mdStructFilterClearMatches(f);
              _mdScheduleStructFilterRecalc(f, { delay: 0, force: true });
            }

            _mdMarkDirtyActiveTab();
            _mdRenderFilterPane();
          }
        });
      }

	      // Build cell grid: existing items + one "add new" placeholder.
	      const items = Array.isArray(f.draftItems) ? f.draftItems : [];

	      // Empty state (no internal cards): show just the hint text.
	      if (items.length === 0){
	        try{ frame.classList.add('md-structfilter-frame--empty'); }catch(_){ }
	        const emptySurface = document.createElement('div');
	        emptySurface.className = 'md-structfilter-empty-surface';
	        emptySurface.tabIndex = 0;
	        emptySurface.setAttribute('role', 'button');
	        emptySurface.setAttribute('aria-label', 'Click to draw a first structure filter');
	        emptySurface.innerHTML = '<div class="md-structfilter-empty-big"><div class="md-structfilter-empty-big-main">Click here to draw a first filter</div><div class="md-structfilter-empty-big-sub">(multiple filters can be added later)</div></div>';
	        emptySurface.addEventListener('click', (ev) => {
	          try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
	          _mdHideStructFilterMenu();
	          _openEditorForItem(null);
	        });
	        emptySurface.addEventListener('keydown', (ev) => {
	          if (!ev) return;
	          if (ev.key === 'Enter' || ev.key === ' '){
	            try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
	            _mdHideStructFilterMenu();
	            _openEditorForItem(null);
	          }
	        });
	        frame.appendChild(emptySurface);
	      } else {
	        const scroller = document.createElement('div');
	        scroller.className = 'md-structfilter-scroller';
	        frame.appendChild(scroller);

	        const grid = document.createElement('div');
	        grid.className = 'md-structfilter-grid';
	        scroller.appendChild(grid);

	        // Keep scroll position stable across re-renders.
	        try{
	          scroller.addEventListener('scroll', () => {
	            try{ f.uiScrollTop = Math.max(0, Number(scroller.scrollTop) || 0); }catch(_){ }
	          }, { passive:true });
	          postAttach.push(() => {
	            try{
	              const top = Number(f.uiScrollTop) || 0;
	              if (top > 0) scroller.scrollTop = top;
	            }catch(_){ }
	          });
	        }catch(_){ }

	        // Clicking empty space inside the grey structure region should also open the editor.
	        try{
	          scroller.addEventListener('click', (ev) => {
	            try{
	              const t = ev && ev.target;
	              if (t && t.closest && t.closest('.md-structfilter-cell')) return;
	            }catch(_){ }
	            // Ignore clicks on the vertical scrollbar area (prevents accidental editor opens).
	            try{
	              const r = scroller.getBoundingClientRect();
	              const x = (ev && Number.isFinite(ev.clientX)) ? (ev.clientX - r.left) : 0;
	              if (x > (r.width - 24)) return;
	            }catch(_){ }
	            _mdHideStructFilterMenu();
	            _openEditorForItem(null);
	          });
	        }catch(_){ }

	        for (const it of items){
	          if (!it || !it.id) continue;
	          const cell = document.createElement('div');
	          cell.className = 'md-structfilter-cell';
	          cell.tabIndex = 0;
	          cell.dataset.itemId = String(it.id);

	          const inner = document.createElement('div');
	          inner.className = 'md-structfilter-cell-inner';
	          cell.appendChild(inner);

	          const svg0 = String(it.svg || '').trim();
	          if (svg0 && svg0.startsWith('<')) _renderSvgInto(inner, svg0);
	          else {
	            inner.textContent = 'Rendering…';
	            _scheduleThumbRender(it, inner);
	          }

	          const wideToggle = document.createElement('button');
	          wideToggle.type = 'button';
	          wideToggle.className = 'md-structfilter-cell-toggle';
	          wideToggle.textContent = _wideToggleLabelForItem(it);
          wideToggle.addEventListener('click', (ev) => {
            try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
            try{ it.wide = !it.wide; }catch(_){ }
            try{ wideToggle.textContent = _wideToggleLabelForItem(it); }catch(_){ }
            _mdMarkDirtyActiveTab();

            // Apply immediately if active + in substructure mode.
            if (!f.appliedActive) return;
            const m = (String(f.appliedMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure';
            if (m !== 'substructure') return;
	            f.appliedItems = items.slice();
	            _mdStructFilterClearMatches(f);
	            _mdScheduleStructFilterRecalc(f, { delay: 0, force: true });
	          });
	          wideToggle.addEventListener('keydown', (ev) => {
	            if (!ev) return;
	            if (ev.key === 'Enter' || ev.key === ' '){
	              try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
	              try{ wideToggle.click(); }catch(_){ }
	            }
	          });
	          cell.appendChild(wideToggle);

	          cell.addEventListener('click', (ev) => {
	            try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
	            _mdHideStructFilterMenu();
	            _openEditorForItem(it);
	          });
	          cell.addEventListener('keydown', (ev) => {
	            if (!ev) return;
	            if (ev.key === 'Enter' || ev.key === ' '){
	              try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
	              _mdHideStructFilterMenu();
	              _openEditorForItem(it);
	            }
	          });
	          cell.addEventListener('contextmenu', (ev) => {
	            try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
	            _mdShowStructFilterMenu(ev.clientX, ev.clientY, { filterRef: f, itemId: Number(it.id) });
	          });

	          grid.appendChild(cell);
	        }

	        const emptyCell = document.createElement('div');
	        emptyCell.className = 'md-structfilter-cell md-structfilter-cell--empty';
	        emptyCell.tabIndex = 0;
	        emptyCell.innerHTML = '<div class="md-structfilter-empty-msg">Click here to draw a new filter</div>';
	        emptyCell.addEventListener('click', (ev) => {
	          try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
	          _mdHideStructFilterMenu();
	          _openEditorForItem(null);
	        });
	        emptyCell.addEventListener('keydown', (ev) => {
	          if (!ev) return;
	          if (ev.key === 'Enter' || ev.key === ' '){
	            try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
	            _mdHideStructFilterMenu();
	            _openEditorForItem(null);
	          }
	        });
	        grid.appendChild(emptyCell);
	      }

      // Toggle/footer row
      const toggles = document.createElement('div');
      toggles.className = 'rg-toggles';

      const gMode = document.createElement('div');
      gMode.className = 'rg-toggle-group md-filter-toggle-left';
      gMode.setAttribute('aria-label', 'Structure filter mode');

      const btnInv = document.createElement('button');
      btnInv.type = 'button';
      btnInv.className = 'rg-btn rg-toggle md-filter-toggle-green';
      btnInv.title = 'Toggle Regular/Inverted';

	      const btnJoin = document.createElement('button');
	      btnJoin.type = 'button';
	      btnJoin.className = 'rg-btn rg-toggle md-filter-toggle-green';
	      btnJoin.title = 'Toggle AND/OR';

	      const btnMatch = document.createElement('button');
	      btnMatch.type = 'button';
	      btnMatch.className = 'rg-btn rg-toggle md-filter-toggle-green';
	      btnMatch.title = 'Toggle Substructure/Exact';

	      gMode.append(btnInv, btnJoin, btnMatch);

      const gAct = document.createElement('div');
      gAct.className = 'rg-toggle-group md-filter-toggle-right';
      gAct.setAttribute('aria-label', 'Filter active');
      const btnOn = document.createElement('button');
      btnOn.type = 'button';
      btnOn.className = 'rg-btn rg-toggle';
      const btnOff = document.createElement('button');
      btnOff.type = 'button';
      btnOff.className = 'rg-btn rg-toggle md-filter-toggle-inactive';
      gAct.append(btnOff, btnOn);

      toggles.append(gMode, gAct);

      const resizeHandle = document.createElement('div');
      resizeHandle.className = 'md-filter-resize-handle';
      resizeHandle.title = 'Drag to resize';

      body.append(frame, toggles);
      card.append(body, resizeHandle);

      function _setPressed(btn, on){
        if (!btn) return;
        try{ btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }catch(_){ }
      }
	      function _syncToggles(){
	        const inv = !!f.draftInverted;
	        const join = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
	        const match = (String(f.draftMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure';
	        const on = !!f.draftActive;
	        try{ card.dataset.structMatch = match; }catch(_){ }
	        try{ btnInv.textContent = inv ? 'Inverted' : 'Regular'; }catch(_){ }
	        try{ btnJoin.textContent = (join === 'or') ? 'OR' : 'AND'; }catch(_){ }
	        try{ btnMatch.textContent = (match === 'exact') ? 'Exact' : 'Substructure'; }catch(_){ }
	        _setPressed(btnInv, true);
	        _setPressed(btnJoin, true);
	        _setPressed(btnMatch, true);
	        _setPressed(btnOn, on);
	        _setPressed(btnOff, !on);
	        try{
	          btnOn.textContent = on ? 'Active' : 'Activate';
	          btnOff.textContent = on ? 'Deactivate' : 'Not active';
        }catch(_){ }
      }

      function _applyDraftToApplied(){
        _mdEnsureStructureFilterState(f);
        f.appliedItems = Array.isArray(f.draftItems) ? f.draftItems.slice() : [];
        f.appliedInverted = !!f.draftInverted;
        f.appliedJoin = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
        f.appliedMatch = (String(f.draftMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure';
        f.appliedActive = true;
      }

      // Resize handler
      resizeHandle.addEventListener('pointerdown', (ev) => {
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
        const startY = ev.clientY;
        const startH = Math.max(minH, Math.floor(frame.getBoundingClientRect().height || h0));
        const onMove = (e2) => {
          const dy = (e2 && Number.isFinite(e2.clientY)) ? (e2.clientY - startY) : 0;
          const nextH = Math.max(minH, Math.floor(startH + dy));
          frame.style.height = `${nextH}px`;
          f.uiHeightPx = nextH;
        };
        const onUp = () => {
          try{ document.removeEventListener('pointermove', onMove, true); }catch(_){ }
          try{ document.removeEventListener('pointerup', onUp, true); }catch(_){ }
          _mdMarkDirtyActiveTab();
        };
        try{ document.addEventListener('pointermove', onMove, true); }catch(_){ }
        try{ document.addEventListener('pointerup', onUp, true); }catch(_){ }
      });

      // Toggle handlers
      btnInv.onclick = () => {
        f.draftInverted = !f.draftInverted;
        _syncToggles();
        _mdMarkDirtyActiveTab();
        if (f.appliedActive){
          f.appliedInverted = !!f.draftInverted;
          try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
          try{ clearRectSelection(); }catch(_){ }
          try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
        }
      };
		      btnJoin.onclick = () => {
		        const cur = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
		        f.draftJoin = (cur === 'or') ? 'and' : 'or';
		        _syncToggles();
		        _mdMarkDirtyActiveTab();
		        if (f.appliedActive){
		          f.appliedJoin = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
		          _mdStructFilterClearMatches(f);
		          _mdScheduleStructFilterRecalc(f, { delay: 0, force: true });
		        }
		      };
		      btnMatch.onclick = () => {
		        const cur = (String(f.draftMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure';
		        f.draftMatch = (cur === 'exact') ? 'substructure' : 'exact';
		        _syncToggles();
		        _mdMarkDirtyActiveTab();
		        if (f.appliedActive){
		          f.appliedMatch = (String(f.draftMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure';
		          _mdStructFilterClearMatches(f);
		          _mdScheduleStructFilterRecalc(f, { delay: 0, force: true });
		        }
		      };

      btnOn.onclick = () => {
        f.draftActive = true;
        _syncToggles();
        _applyDraftToApplied();
        _mdStructFilterClearMatches(f);
        _mdScheduleStructFilterRecalc(f, { delay: 0, force: true });
        _mdMarkDirtyActiveTab();
      };
      btnOff.onclick = () => {
        f.draftActive = false;
        _syncToggles();
        f.appliedActive = false;
        _mdStructFilterClearMatches(f);
        _mdMarkDirtyActiveTab();
        try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
        try{ clearRectSelection(); }catch(_){ }
        try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
      };

      _syncToggles();

      // If active, ensure we have match results (async).
      if (f.appliedActive){
        postAttach.push(() => { try{ _mdScheduleStructFilterRecalc(f, { delay: 0 }); }catch(_){ } });
      }

      frag.appendChild(card);
      return;
    }

    // ===== Text/value filter card =====
		    if (fType === 'text'){
	      // Normalize/migrate state
	      try{
	        if (!Array.isArray(f.draftValues)) f.draftValues = [];
	        if (!Array.isArray(f.appliedValues)) f.appliedValues = [];
	        if (typeof f.draftActive !== 'boolean') f.draftActive = false;
	        if (typeof f.appliedActive !== 'boolean') f.appliedActive = false;
	        if (typeof f.draftInverted !== 'boolean') f.draftInverted = false;
	        if (typeof f.appliedInverted !== 'boolean') f.appliedInverted = false;
	        // Join mode: 'and' (default) or 'or'
	        const dj = String(f.draftJoin || '').toLowerCase();
	        if (dj !== 'and' && dj !== 'or') f.draftJoin = 'and';
	        const aj = String(f.appliedJoin || '').toLowerCase();
	        if (aj !== 'and' && aj !== 'or') f.appliedJoin = f.draftJoin;
	        if (typeof f.uiQuery !== 'string') f.uiQuery = '';
	      }catch(_){ }

      body.classList.add('md-filter-text-body');

      const frame = document.createElement('div');
      frame.className = 'md-filter-values-frame';
      const defaultH = 420; // ~header + 11 rows (tuned via CSS row height)
      const minH = 200;     // ~header + 4 rows
      let h0 = Number(f.uiHeightPx);
      if (!Number.isFinite(h0) || h0 <= 0) h0 = defaultH;
      h0 = Math.max(minH, Math.floor(h0));
      f.uiHeightPx = h0;
      frame.style.height = `${h0}px`;

      const hdr = document.createElement('div');
      hdr.className = 'md-filter-values-hdr';

      const searchWrap = document.createElement('div');
      searchWrap.className = 'md-filter-values-search';
      const searchLbl = document.createElement('span');
      searchLbl.textContent = 'Search:';
      const searchInp = document.createElement('input');
      searchInp.type = 'search';
      searchInp.placeholder = 'type to filter...';
      try{ searchInp.value = String(f.uiQuery || ''); }catch(_){ }
      searchWrap.append(searchLbl, searchInp);

      const countEl = document.createElement('div');
      countEl.className = 'md-filter-values-count';

      hdr.append(searchWrap, countEl);

      const scroller = document.createElement('div');
      scroller.className = 'md-filter-values-scroller';
      const inner = document.createElement('div');
      inner.className = 'md-filter-values-inner';
      scroller.appendChild(inner);

      const emptyMsg = document.createElement('div');
      emptyMsg.className = 'md-filter-values-empty';
      emptyMsg.textContent = 'No matches';
      emptyMsg.style.display = 'none';
      scroller.appendChild(emptyMsg);

      frame.append(hdr, scroller);

      // Reuse the same toggle/footer row as numeric filters.
      const toggles = document.createElement('div');
      toggles.className = 'rg-toggles';

      const gMode = document.createElement('div');
      gMode.className = 'rg-toggle-group md-filter-toggle-left';
      gMode.setAttribute('aria-label', 'Filter mode');
	      const btnInv = document.createElement('button');
	      btnInv.type = 'button';
	      btnInv.className = 'rg-btn rg-toggle md-filter-toggle-green';
	      btnInv.textContent = 'Regular';
	      btnInv.title = 'Toggle Regular/Inverted';

	      const btnJoin = document.createElement('button');
	      btnJoin.type = 'button';
	      btnJoin.className = 'rg-btn rg-toggle md-filter-toggle-green';
	      btnJoin.textContent = 'AND';
	      btnJoin.title = 'Toggle AND/OR';

	      gMode.append(btnInv, btnJoin);

      const gAct = document.createElement('div');
      gAct.className = 'rg-toggle-group md-filter-toggle-right';
      gAct.setAttribute('aria-label', 'Filter active');
      const btnOn = document.createElement('button');
      btnOn.type = 'button';
      btnOn.className = 'rg-btn rg-toggle';
      btnOn.textContent = 'Active';
	      const btnOff = document.createElement('button');
	      btnOff.type = 'button';
	      btnOff.className = 'rg-btn rg-toggle md-filter-toggle-inactive';
	      btnOff.textContent = 'Not active';
	      gAct.append(btnOff, btnOn);

	      toggles.append(gMode, gAct);

      const resizeHandle = document.createElement('div');
      resizeHandle.className = 'md-filter-resize-handle';
      resizeHandle.title = 'Drag to resize';

      body.append(frame, toggles);
      card.append(body, resizeHandle);

      function _setPressed(btn, on){
        if (!btn) return;
        try{ btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }catch(_){ }
      }
	      function _syncToggles(){
	        const inv = !!f.draftInverted;
	        const join = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
	        const on = !!f.draftActive;
	        // Always-green buttons: label reflects current state.
	        try{ btnInv.textContent = inv ? 'Inverted' : 'Regular'; }catch(_){ }
	        try{ btnJoin.textContent = (join === 'or') ? 'OR' : 'AND'; }catch(_){ }
	        _setPressed(btnInv, true);
	        _setPressed(btnJoin, true);
	        _setPressed(btnOn, on);
	        _setPressed(btnOff, !on);
	        try{
	          btnOn.textContent = on ? 'Active' : 'Activate';
	          btnOff.textContent = on ? 'Deactivate' : 'Not active';
	        }catch(_){ }
	      }
      function _syncCount(){
        const n = Array.isArray(f.draftValues) ? f.draftValues.length : 0;
        countEl.textContent = `${n} value${n === 1 ? '' : 's'} selected`;
      }

	      const ROW_H = 34; // must match CSS
	      let _lastItems = [];
	      let _lastSelectedSet = new Set();
	      let _scrollRaf = null;
	      let _deferredViewportOnce = false;

      function _buildOrderedItems(){
        const all = _mdGetUniqueTextValuesForColKey(colKey);
        const selArr = Array.isArray(f.draftValues) ? f.draftValues.slice() : [];
        const selSet = new Set(selArr);

        const q = String(searchInp.value || '').trim();
        const ql = q.toLowerCase();
        try{ f.uiQuery = q; }catch(_){ }

        let matches = all;
        if (ql){
          matches = all.filter(v => _mdTextFilterLabel(v).toLowerCase().includes(ql));
        }
        const matchSet = new Set(matches);
        const pinned = selArr.filter(v => matchSet.has(v));
        const rest = matches.filter(v => !selSet.has(v));
        return { items: pinned.concat(rest), selSet };
      }

      function _refreshItems(){
        const { items, selSet } = _buildOrderedItems();
        _lastItems = items;
        _lastSelectedSet = selSet;

        // Empty-state
        if (!items.length){
          inner.style.height = '0px';
          inner.innerHTML = '';
          emptyMsg.style.display = '';
          return;
        }
        emptyMsg.style.display = 'none';
        inner.style.height = `${items.length * ROW_H}px`;
      }

	      function _renderViewport(){
	        const items = Array.isArray(_lastItems) ? _lastItems : [];
	        const selSet = (_lastSelectedSet && typeof _lastSelectedSet.has === 'function') ? _lastSelectedSet : new Set();

	        if (!items.length){
	          inner.innerHTML = '';
	          return;
	        }

	        const scrollTop = Number.isFinite(Number(scroller.scrollTop)) ? Number(scroller.scrollTop) : 0;
	        const viewH = scroller.clientHeight || 0;
	        // When disconnected (e.g., mid re-render), clientHeight is 0. Rendering in that
	        // state produces a truncated viewport until the next user interaction (scroll/resize).
	        // Bail out and retry once the card is attached.
	        if (!scroller.isConnected){
	          if (_deferredViewportOnce) return;
	          _deferredViewportOnce = true;
	          try{
	            requestAnimationFrame(() => {
	              if (!scroller.isConnected) return;
	              _deferredViewportOnce = false;
	              _renderViewport();
	            });
	          }catch(_){ }
	          return;
	        }
	        const overscan = 6;
	        const start = Math.max(0, Math.floor(scrollTop / ROW_H) - overscan);
	        const end = Math.min(items.length, Math.ceil((scrollTop + viewH) / ROW_H) + overscan);

        inner.innerHTML = '';
        const frag2 = document.createDocumentFragment();
        for (let i = start; i < end; i++){
          const v = items[i];
          const rowEl = document.createElement('div');
          rowEl.className = 'md-filter-val-row' + (selSet.has(v) ? ' md-selected' : '');
          rowEl.style.top = `${i * ROW_H}px`;
          rowEl.style.height = `${ROW_H}px`;
          rowEl.textContent = _mdTextFilterLabel(v);
          rowEl.title = _mdTextFilterLabel(v);
          try{ rowEl.dataset.value = String(v); }catch(_){ }
          rowEl.addEventListener('click', () => {
            const cur = Array.isArray(f.draftValues) ? f.draftValues.slice() : [];
            const idx = cur.indexOf(v);
            if (idx >= 0){
              cur.splice(idx, 1);
            } else {
              // Pin to top (most recently clicked first).
              cur.unshift(v);
            }
            f.draftValues = cur;
            _mdMarkDirtyActiveTab();
	    _syncCount();
	    _refreshItems();
	    // Re-render the virtual list immediately so pin/highlight changes are instant.
	    // _renderViewport() already self-defers when disconnected.
	    _renderViewport();
            if (f.appliedActive){
              f.appliedValues = cur.slice();
              try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
              try{ clearRectSelection(); }catch(_){ }
              try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
            }
          });
          frag2.appendChild(rowEl);
        }
        inner.appendChild(frag2);
      }

	      function _applyDraftToApplied(){
	        f.appliedValues = Array.isArray(f.draftValues) ? f.draftValues.slice() : [];
	        f.appliedInverted = !!f.draftInverted;
	        f.appliedJoin = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
	        f.appliedActive = !!f.draftActive;
	      }

      // Search handlers
      searchInp.addEventListener('input', () => {
        try{ scroller.scrollTop = 0; }catch(_){ }
        _refreshItems();
        _renderViewport();
      });
      searchInp.addEventListener('search', () => {
        try{ scroller.scrollTop = 0; }catch(_){ }
        _refreshItems();
        _renderViewport();
      });

      scroller.addEventListener('scroll', () => {
        if (_scrollRaf) return;
        try{
          _scrollRaf = requestAnimationFrame(() => {
            _scrollRaf = null;
            _renderViewport();
          });
        }catch(_){
          _scrollRaf = null;
          _renderViewport();
        }
      }, { passive:true });

      // Resize handlers
      resizeHandle.addEventListener('pointerdown', (ev) => {
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
        const startY = ev.clientY;
        const startH = Math.max(minH, Math.floor(frame.getBoundingClientRect().height || h0));
        // Compute min based on current header height + 4 rows (requirement).
        let minDyn = minH;
        try{
          const hdrH = Math.ceil(hdr.getBoundingClientRect().height || 0);
          if (hdrH) minDyn = Math.max(minH, hdrH + ROW_H * 4);
        }catch(_){ }
        const onMove = (e2) => {
          const dy = (e2 && Number.isFinite(e2.clientY)) ? (e2.clientY - startY) : 0;
          const nextH = Math.max(minDyn, Math.floor(startH + dy));
          frame.style.height = `${nextH}px`;
          f.uiHeightPx = nextH;
          _renderViewport();
        };
        const onUp = () => {
          try{ document.removeEventListener('pointermove', onMove, true); }catch(_){ }
          try{ document.removeEventListener('pointerup', onUp, true); }catch(_){ }
          _mdMarkDirtyActiveTab();
        };
        try{ document.addEventListener('pointermove', onMove, true); }catch(_){ }
        try{ document.addEventListener('pointerup', onUp, true); }catch(_){ }
      });

	      // Toggle handlers
		      btnInv.onclick = () => {
		        f.draftInverted = !f.draftInverted;
		        _syncToggles();
		        _mdMarkDirtyActiveTab();
		        if (f.appliedActive){
		          f.appliedInverted = !!f.draftInverted;
		          try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
		          try{ clearRectSelection(); }catch(_){ }
		          try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
		        }
		      };
		      btnJoin.onclick = () => {
		        const cur = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
		        f.draftJoin = (cur === 'or') ? 'and' : 'or';
		        _syncToggles();
		        _mdMarkDirtyActiveTab();
		        if (f.appliedActive){
		          f.appliedJoin = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
		          try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
		          try{ clearRectSelection(); }catch(_){ }
		          try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
		        }
		      };
		      btnOn.onclick = () => {
		        f.draftActive = true;
		        _syncToggles();
		        _applyDraftToApplied();
		        _mdMarkDirtyActiveTab();
		        try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
	        try{ clearRectSelection(); }catch(_){ }
	        try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
	      };
	      btnOff.onclick = () => {
	        f.draftActive = false;
	        _syncToggles();
	        f.appliedActive = false;
	        _mdMarkDirtyActiveTab();
	        try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
	        try{ clearRectSelection(); }catch(_){ }
	        try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
	      };

	      // Initial UI sync + first render.
	      _syncToggles();
      _syncCount();
      // Prune stale selected values against current unique list (auto-refresh contract).
      try{
        const allNow = new Set(_mdGetUniqueTextValuesForColKey(colKey));
        const curDraft = Array.isArray(f.draftValues) ? f.draftValues.filter(v => allNow.has(String(v))) : [];
        const curApplied = Array.isArray(f.appliedValues) ? f.appliedValues.filter(v => allNow.has(String(v))) : [];
        f.draftValues = curDraft;
        f.appliedValues = curApplied;
      }catch(_){ }
      _syncCount();
      _refreshItems();
      _renderViewport();

      // If active, keep applied in sync with draft on initial render (migration).
      if (f.draftActive && !f.appliedActive){
        try{
          f.appliedActive = true;
          _applyDraftToApplied();
        }catch(_){ }
      }

      frag.appendChild(card);
      return;
    }

    // ===== Numeric/range filter card (legacy) =====
    const row = document.createElement('div');
    row.className = 'rg-row';

    const boxL = document.createElement('div');
    boxL.className = 'rg-box';
    const minBox = document.createElement('input');
    minBox.type = 'number';
    minBox.inputMode = 'decimal';

    const boxR = document.createElement('div');
    boxR.className = 'rg-box';
    const maxBox = document.createElement('input');
    maxBox.type = 'number';
    maxBox.inputMode = 'decimal';

    const track = document.createElement('div');
    track.className = 'rg-track';
    const fill = document.createElement('div');
    fill.className = 'rg-fill';
    const rMin = document.createElement('input');
    rMin.type = 'range';
    const rMax = document.createElement('input');
    rMax.type = 'range';
    track.append(fill, rMin, rMax);

    boxL.appendChild(minBox);
    boxR.appendChild(maxBox);
    row.append(boxL, track, boxR);

    const toggles = document.createElement('div');
    toggles.className = 'rg-toggles';

    const gMode = document.createElement('div');
    gMode.className = 'rg-toggle-group md-filter-toggle-left';
    gMode.setAttribute('aria-label', 'Range mode');
    const btnInv = document.createElement('button');
    btnInv.type = 'button';
    btnInv.className = 'rg-btn rg-toggle md-filter-toggle-green';
    btnInv.textContent = 'Regular';
    btnInv.title = 'Toggle Regular/Inverted';
    gMode.append(btnInv);

    const gAct = document.createElement('div');
    gAct.className = 'rg-toggle-group md-filter-toggle-right';
    gAct.setAttribute('aria-label', 'Filter active');
    const btnOn = document.createElement('button');
    btnOn.type = 'button';
    btnOn.className = 'rg-btn rg-toggle';
    btnOn.textContent = 'Active';
	    const btnOff = document.createElement('button');
	    btnOff.type = 'button';
	    btnOff.className = 'rg-btn rg-toggle md-filter-toggle-inactive';
	    btnOff.textContent = 'Not active';
	    gAct.append(btnOff, btnOn);

	    toggles.append(gMode, gAct);

    // Assay columns: clarify that range filtering uses the column's Average kind (arith/geo).
    try{
      if (colKey.startsWith('assay:') && colKey !== 'assay:available'){
        const st = _assayColView(colKey) || {};
        const k = String(st.avgKind || 'arith').toLowerCase();
        const note = document.createElement('div');
        note.className = 'md-filter-assay-note';
        note.textContent = `avg: ${(k === 'geo') ? 'geometric' : 'arithmetic'}`;
        body.appendChild(note);
      }
    }catch(_){ }

    body.append(row, toggles);
    card.appendChild(body);

    // ---- UI state + handlers (draft values; applied updates when Active) ----
	    const dataMin = Number(f.dataMin);
	    const dataMax = Number(f.dataMax);
	    const step = Number(f.step || _mdFilterStepForBounds(dataMin, dataMax));
	    const decimals = Number.isInteger(f.decimals) ? f.decimals : _mdFilterDecimalsForStep(step);

	    const clamp = (x) => _mdClamp(x, dataMin, dataMax);
	    const _snapToEdge = (v, edge) => {
	      if (!Number.isFinite(v) || !Number.isFinite(edge)) return v;
	      const s = Number.isFinite(step) && step > 0 ? step : 0;
	      const eps = (s > 0 ? (s / 2) : 0) + 1e-12;
	      return (Math.abs(v - edge) <= eps) ? edge : v;
	    };
	    const normalize = (x) => _snapToEdge(_snapToEdge(clamp(x), dataMin), dataMax);

	    function _setPressed(btn, on){
	      if (!btn) return;
	      try{ btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }catch(_){ }
	    }
		    function _syncToggles(){
		      const inv = !!f.draftInverted;
		      const on  = !!f.draftActive;
		      try{ btnInv.textContent = inv ? 'Inverted' : 'Regular'; }catch(_){ }
		      _setPressed(btnInv, true);
		      _setPressed(btnOn, on);
		      _setPressed(btnOff, !on);
		      try{
		        btnOn.textContent = on ? 'Active' : 'Activate';
		        btnOff.textContent = on ? 'Deactivate' : 'Not active';
		      }catch(_){ }
		    }

    function _syncFill(){
      const a = parseFloat(rMin.min), b = parseFloat(rMin.max);
      const lo = Math.min(parseFloat(rMin.value), parseFloat(rMax.value));
      const hi = Math.max(parseFloat(rMin.value), parseFloat(rMax.value));
      const pct = (v) => (b === a) ? 0 : ((v - a) / (b - a)) * 100;
      const p1 = pct(lo), p2 = pct(hi);
      fill.style.left  = p1 + '%';
      fill.style.width = Math.max(0, p2 - p1) + '%';
    }

	    function _applyDraftToControls(){
	      const lo = normalize(f.draftMin);
	      const hi = normalize(f.draftMax);
	      const vMin = Math.min(lo, hi);
	      const vMax = Math.max(lo, hi);
	      f.draftMin = vMin;
	      f.draftMax = vMax;

      rMin.value = String(vMin);
      rMax.value = String(vMax);
      minBox.value = _mdFormatNum(vMin, decimals);
      maxBox.value = _mdFormatNum(vMax, decimals);
      _syncFill();
      _syncToggles();
    }

    function _commitDraftToApplied(){
      f.appliedMin = f.draftMin;
      f.appliedMax = f.draftMax;
      f.appliedInverted = !!f.draftInverted;
      f.appliedActive = !!f.draftActive;
    }

    function _applyToGridNow(){
      try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
      try{ clearRectSelection(); }catch(_){ }
      try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
    }

    function _applyToGridCoalesced(){
      try{ _mdScheduleRowFilterGridUpdate(); }catch(_){ }
    }

    // Initialize control ranges + values
	    [rMin, rMax].forEach(inp => { inp.min = String(dataMin); inp.max = String(dataMax); inp.step = String(step || 0.01); });
	    // Allow typing more than 2 decimals; we still display rounded on blur.
	    [minBox, maxBox].forEach(inp => { inp.step = 'any'; });
    // Migration/normalization: without an explicit Apply button, "Active" means applied.
    try{
      if (typeof f.draftActive !== 'boolean') f.draftActive = !!f.appliedActive;
      if (typeof f.draftInverted !== 'boolean') f.draftInverted = !!f.appliedInverted;
      const dm = Number(f.draftMin);
      const dx = Number(f.draftMax);
      if (!Number.isFinite(dm)) f.draftMin = Number.isFinite(Number(f.appliedMin)) ? Number(f.appliedMin) : dataMin;
      if (!Number.isFinite(dx)) f.draftMax = Number.isFinite(Number(f.appliedMax)) ? Number(f.appliedMax) : dataMax;
    }catch(_){ }
    _applyDraftToControls();
    if (f.draftActive){
      _commitDraftToApplied();
    } else {
      f.appliedActive = false;
    }

    // Typing UX: never rewrite inputs while typing (lets users type decimals like "1.5").
    // We only normalize/clamp + format on blur / Enter / Apply.
    let _lastValidMin = Number(f.draftMin);
    let _lastValidMax = Number(f.draftMax);
    if (!Number.isFinite(_lastValidMin)) _lastValidMin = dataMin;
    if (!Number.isFinite(_lastValidMax)) _lastValidMax = dataMax;

	    function _liveSyncFromBoxes(which){
	      const nMinRaw = _mdParseFiniteNumberStrict(minBox.value);
	      const nMaxRaw = _mdParseFiniteNumberStrict(maxBox.value);
	      if (which === 'min' && nMinRaw == null) return;
	      if (which === 'max' && nMaxRaw == null) return;

	      let nMin = (nMinRaw == null) ? _lastValidMin : normalize(nMinRaw);
	      let nMax = (nMaxRaw == null) ? _lastValidMax : normalize(nMaxRaw);

      // Preserve min/max semantics: edited side clamps to the other side.
      if (which === 'min' && nMin > nMax) nMin = nMax;
      if (which === 'max' && nMax < nMin) nMax = nMin;

      f.draftMin = nMin;
      f.draftMax = nMax;
      _lastValidMin = nMin;
      _lastValidMax = nMax;

      rMin.value = String(nMin);
      rMax.value = String(nMax);
      _syncFill();
    }

	    function _commitBoxesFromTyping(which){
	      const nMinRaw = _mdParseFiniteNumberStrict(minBox.value);
	      const nMaxRaw = _mdParseFiniteNumberStrict(maxBox.value);

	      let nMin = (nMinRaw == null) ? _lastValidMin : normalize(nMinRaw);
	      let nMax = (nMaxRaw == null) ? _lastValidMax : normalize(nMaxRaw);

      if (which === 'min' && nMin > nMax) nMin = nMax;
      if (which === 'max' && nMax < nMin) nMax = nMin;

      f.draftMin = nMin;
      f.draftMax = nMax;
      _lastValidMin = nMin;
      _lastValidMax = nMax;

      rMin.value = String(nMin);
      rMax.value = String(nMax);
      minBox.value = _mdFormatNum(nMin, decimals);
      maxBox.value = _mdFormatNum(nMax, decimals);
      _syncFill();

	      if (f.appliedActive){
	        _commitDraftToApplied();
	        _applyToGridNow();
	      }
	      _mdMarkDirtyActiveTab();
	    }

		    function _syncFromSlider(which){
	      let vMin = normalize(parseFloat(rMin.value));
	      let vMax = normalize(parseFloat(rMax.value));
	      if (which === 'min' && vMin > vMax){ vMin = vMax; }
	      if (which === 'max' && vMax < vMin){ vMax = vMin; }
      f.draftMin = vMin;
      f.draftMax = vMax;
      _lastValidMin = vMin;
      _lastValidMax = vMax;
      minBox.value = _mdFormatNum(vMin, decimals);
      maxBox.value = _mdFormatNum(vMax, decimals);
      rMin.value = String(vMin);
      rMax.value = String(vMax);
      _syncFill();

	      if (f.appliedActive){
	        // While active, slider changes are applied immediately (coalesced).
	        f.appliedMin = vMin;
	        f.appliedMax = vMax;
	        _applyToGridCoalesced();
	      }
	      _mdMarkDirtyActiveTab();
	    }

    rMin.oninput = () => _syncFromSlider('min');
    rMax.oninput = () => _syncFromSlider('max');
    minBox.oninput = () => _liveSyncFromBoxes('min');
    maxBox.oninput = () => _liveSyncFromBoxes('max');
    minBox.addEventListener('blur', () => _commitBoxesFromTyping('min'));
    maxBox.addEventListener('blur', () => _commitBoxesFromTyping('max'));
    minBox.addEventListener('keydown', (ev) => {
      try{
        if (!ev) return;
        if (ev.key === 'Enter'){
          ev.preventDefault();
          ev.stopPropagation();
          minBox.blur();
        }
      }catch(_){ }
    });
    maxBox.addEventListener('keydown', (ev) => {
      try{
        if (!ev) return;
        if (ev.key === 'Enter'){
          ev.preventDefault();
          ev.stopPropagation();
          maxBox.blur();
        }
      }catch(_){ }
    });

    // keep grabbed thumb on top
    rMin.onpointerdown = () => { rMin.style.zIndex = 3; rMax.style.zIndex = 2; };
    rMax.onpointerdown = () => { rMax.style.zIndex = 3; rMin.style.zIndex = 2; };
    card.onpointerup    = () => { rMin.style.zIndex = 2; rMax.style.zIndex = 2; };

    // After drag commits, prune hidden selection and sync master checkbox once.
    rMin.addEventListener('change', () => {
      if (!f.appliedActive) return;
      try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
      try{ clearRectSelection(); }catch(_){ }
      _mdSyncMasterHeaderCheckbox();
    });
    rMax.addEventListener('change', () => {
      if (!f.appliedActive) return;
      try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
      try{ clearRectSelection(); }catch(_){ }
      _mdSyncMasterHeaderCheckbox();
    });

		    btnInv.onclick = () => {
		      f.draftInverted = !f.draftInverted;
		      _syncToggles();
		      _mdMarkDirtyActiveTab();
		      if (f.appliedActive){
		        f.appliedInverted = !!f.draftInverted;
		        _applyToGridNow();
		      }
		    };
	    btnOn.onclick  = () => {
	      f.draftActive = true;
	      _syncToggles();
	      _commitDraftToApplied();
	      _mdMarkDirtyActiveTab();
	      _applyToGridNow();
	    };
	    btnOff.onclick = () => {
	      f.draftActive = false;
	      _syncToggles();
	      f.appliedActive = false;
	      _mdMarkDirtyActiveTab();
	      _applyToGridNow();
	    };

		    frag.appendChild(card);
		  });

	  filterCards.appendChild(frag);
	  // Run any post-attach renders now that DOM layout is available.
	  try{
	    for (const fn of postAttach){
	      try{ if (typeof fn === 'function') fn(); }catch(_){ }
	    }
	  }catch(_){ }
}

	function _mdCloseFilterColMenu(){
	  if (!colHdrFilterSelection) return;
	  _filterColMenuOpen = false;
	  try{ colHdrFilterSelection.style.display = 'none'; }catch(_){ }
}

function _mdPlaceFilterColMenu(anchorEl){
  if (!colHdrFilterSelection || !anchorEl) return;
  const rect = anchorEl.getBoundingClientRect();
  const pad = 8;
  const vw = window.innerWidth || 0;
  const vh = window.innerHeight || 0;
  try{
    colHdrFilterSelection.style.visibility = 'hidden';
    colHdrFilterSelection.style.display = 'block';
    const W = colHdrFilterSelection.offsetWidth || 320;
    const H = colHdrFilterSelection.offsetHeight || 200;
    let left = rect.left;
    let top = rect.bottom + 6;
    if (left + W + pad > vw) left = Math.max(pad, vw - W - pad);
    if (top + H + pad > vh) top = Math.max(pad, rect.top - H - 6);
    colHdrFilterSelection.style.left = `${Math.round(left)}px`;
    colHdrFilterSelection.style.top  = `${Math.round(top)}px`;
    colHdrFilterSelection.style.visibility = 'visible';
  }catch(_){
    try{ colHdrFilterSelection.style.visibility = 'visible'; }catch(__){ }
  }
}

function _mdOpenFilterColMenu(){
  if (!btnFilterAdd || !colHdrFilterSelection) return;
  _mdEnsureRowFilterState();

  // Build menu items (preserve the sticky header row as the first child)
  try{
    while (colHdrFilterSelection.children.length > 1){
      colHdrFilterSelection.removeChild(colHdrFilterSelection.lastChild);
    }
  }catch(_){ }

  // Include the fixed Structure column (not part of state.customCols).
  const cols = [{ key:'structure', name:'Structure', kind:'structure' }].concat(Array.isArray(state.customCols) ? state.customCols.slice() : []);
  cols.forEach(col => {
    const key = String(col && col.key || '');
    if (!key) return;
    // Exclusions: selection column.
    if (key === 'sel') return;

    const isNumeric = _mdIsNumericColumn(col);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.colKey = key;
    btn.textContent = String(col.name || key);
    btn.addEventListener('click', (ev) => {
	      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
	      _mdCloseFilterColMenu();
	      const existed = _mdFindRowFilterByKey(key);
	      if (existed){
	        return;
	      }

      // Structure filter (single card per tab; multi-pattern inside)
      if (key === 'structure'){
        const id = _mdRowFilterNextId();
        const filter = {
          id,
          type: 'structure',
          key,
          name: 'Structure',
          draftItems: [],
          appliedItems: [],
          draftInverted: false,
          appliedInverted: false,
          draftJoin: 'and',
          appliedJoin: 'and',
	          draftMatch: 'substructure',
	          appliedMatch: 'substructure',
	          draftActive: false,
	          appliedActive: false,
	          uiHeightPx: MD_STRUCT_FILTER_DEFAULT_HEIGHT_PX,
		          uiScrollTop: 0
			        };
			        state.rowFilters.push(filter);
			        _mdMarkDirtyActiveTab();
			        _mdRenderFilterPane();
		        return;
		      }

      if (isNumeric){
        const b = _mdComputeBoundsForColKey(key);
        if (!b || b.count <= 0){
          try{ window.showInfoToast && window.showInfoToast('This column has no numeric values.'); }catch(_){ }
          return;
        }
        const step = _mdFilterStepForBounds(b.min, b.max);
        const decimals = _mdFilterDecimalsForStep(step);
        const id = _mdRowFilterNextId();
        const filter = {
          id,
          type: 'range',
          key,
          name: String(col.name || key),
          dataMin: b.min,
          dataMax: b.max,
          step,
          decimals,
          draftMin: b.min,
          draftMax: b.max,
          draftInverted: false,
          draftActive: true,
          appliedMin: b.min,
          appliedMax: b.max,
          appliedInverted: false,
          // New range filters start Active and apply immediately.
          appliedActive: true
		        };
		        state.rowFilters.push(filter);
		        _mdMarkDirtyActiveTab();
		        _mdRenderFilterPane();
		        try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
		        try{ clearRectSelection(); }catch(_){ }
		        try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
		        return;
	      }

      // Text/value filter (starts inactive; applies on Activate).
      const id = _mdRowFilterNextId();
	      const filter = {
	        id,
	        type: 'text',
	        key,
	        name: String(col.name || key),
	        draftValues: [],
	        appliedValues: [],
	        draftInverted: false,
	        appliedInverted: false,
	        draftJoin: 'and',
	        appliedJoin: 'and',
	        draftActive: false,
	        appliedActive: false,
	        uiHeightPx: 200,
	        uiQuery: ''
			      };
		      state.rowFilters.push(filter);
		      _mdMarkDirtyActiveTab();
		      _mdRenderFilterPane();
		    });
	    colHdrFilterSelection.appendChild(btn);
	  });

  try{ mdSyncMenuLastVisible(colHdrFilterSelection); }catch(_){ }

  _filterColMenuOpen = true;
  _mdPlaceFilterColMenu(btnFilterAdd);
}

// Global Filter pane actions
try{
  if (btnFilterAdd){
    btnFilterAdd.addEventListener('click', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      if (!colHdrFilterSelection) return;
      const on = (colHdrFilterSelection.style.display === 'block');
      if (on) { _mdCloseFilterColMenu(); return; }
      try{ hideAllMenus && hideAllMenus(); }catch(_){ }
      _mdOpenFilterColMenu();
    });
  }
	  if (btnFilterActivateAll){
	    btnFilterActivateAll.addEventListener('click', () => {
	      _mdEnsureRowFilterState();
	      (state.rowFilters || []).forEach(f => {
        if (!f) return;
        // Use currently-edited draft values, and apply immediately.
        f.draftActive = true;
	        const t = _mdRowFilterType(f);
	        if (t === 'structure'){
	          _mdEnsureStructureFilterState(f);
	          f.appliedItems = Array.isArray(f.draftItems) ? f.draftItems.slice() : [];
	          f.appliedInverted = !!f.draftInverted;
	          f.appliedJoin = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
	          f.appliedMatch = (String(f.draftMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure';
	          f.appliedActive = true;
	          _mdStructFilterClearMatches(f);
	          _mdScheduleStructFilterRecalc(f, { delay: 0, force: true });
	          return;
	        }
	        if (t === 'text'){
	          f.appliedValues = Array.isArray(f.draftValues) ? f.draftValues.slice() : [];
	          f.appliedInverted = !!f.draftInverted;
	          f.appliedJoin = (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and';
	          f.appliedActive = true;
	        } else {
          f.appliedMin = f.draftMin;
          f.appliedMax = f.draftMax;
          f.appliedInverted = !!f.draftInverted;
          f.appliedActive = true;
        }
      });
	      _mdRenderFilterPane();
	      try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
	      try{ clearRectSelection(); }catch(_){ }
	      try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
	      _mdMarkDirtyActiveTab();
	    });
	  }
	  if (btnFilterDeactivateAll){
	    btnFilterDeactivateAll.addEventListener('click', () => {
      _mdEnsureRowFilterState();
      (state.rowFilters || []).forEach(f => {
        if (!f) return;
        f.draftActive = false;
        f.appliedActive = false;
        try{
          if (_mdRowFilterType(f) === 'structure'){
            _mdStructFilterClearMatches(f);
          }
        }catch(_){ }
      });
	      _mdRenderFilterPane();
	      try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
	      try{ clearRectSelection(); }catch(_){ }
	      try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
	      _mdMarkDirtyActiveTab();
	    });
	  }
	  if (btnFilterDeleteAll){
	    btnFilterDeleteAll.addEventListener('click', () => {
      _mdEnsureRowFilterState();
      if (!(state.rowFilters || []).length) return;
      const ok = confirm('Delete all filters in this tab?');
      if (!ok) return;
	      state.rowFilters = [];
	      _mdMarkDirtyActiveTab();
	      _mdRenderFilterPane();
	      try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
	      try{ clearRectSelection(); }catch(_){ }
	      try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
	    });
	  }
}catch(_){ }

// Close column picker on outside click / Escape
try{
  document.addEventListener('mousedown', (ev) => {
    if (!_filterColMenuOpen) return;
    const t = ev && ev.target;
    if (!t) return;
    if (btnFilterAdd && (t === btnFilterAdd || (t.closest && t.closest('#btnFilterAdd')))) return;
    if (colHdrFilterSelection && (t === colHdrFilterSelection || (t.closest && t.closest('#colHdrFilterSelection')))) return;
    _mdCloseFilterColMenu();
  }, true);
  document.addEventListener('keydown', (ev) => {
    if (!_filterColMenuOpen) return;
    if (ev.key === 'Escape') _mdCloseFilterColMenu();
  }, true);
}catch(_){ }

// Re-render filter pane when switching tabs (state snapshot applied)
try{
  document.addEventListener('md:tab-snapshot-applied', () => {
    try{ _mdRenderFilterPane(); }catch(_){ }
    try{ _mdScheduleRowFilterBoundsRefresh({ force:true }); }catch(_){ }
    // Recompute Structure filter matches for the new tab snapshot (async; no-op if inactive).
    try{
      const sf = _mdFindRowFilterByKey('structure');
      if (sf && _mdRowFilterType(sf) === 'structure' && sf.appliedActive){
        _mdScheduleStructFilterRecalc(sf, { delay: 0, force: true });
      }
    }catch(_){ }
    // Keep the column picker open if the user is interacting with it; just refresh its items.
    try{ if (_filterColMenuOpen) _mdOpenFilterColMenu(); }catch(_){ }
  });
}catch(_){ }

// Row data change (rows added/removed or cell values updated): refresh filter bounds.
try{
  document.addEventListener('md:rows-epoch-bumped', (ev) => {
    // Ignore background tab updates: filter bounds depend on the active tab only.
    try{
      const tabId = (ev && ev.detail && ev.detail.tabId != null) ? Number(ev.detail.tabId) : null;
      if (tabId != null && activeTabId != null && Number(tabId) !== Number(activeTabId)) return;
    }catch(_){ }
    try{ _mdScheduleRowFilterBoundsRefresh(); }catch(_){ }
    // Keep Structure filter matches aligned with row.smiles changes.
    try{
      const sf = _mdFindRowFilterByKey('structure');
      if (sf && _mdRowFilterType(sf) === 'structure' && sf.appliedActive){
        _mdScheduleStructFilterRecalc(sf, { delay: 120 });
      }
    }catch(_){ }
  });
}catch(_){ }

// Assay view changes (avg kind/dp) can affect range filters without bumping the rows epoch.
try{
  window.addEventListener('md:assay-column-view-changed', (ev) => {
    const key = String(ev && ev.detail && ev.detail.colKey ? ev.detail.colKey : '').trim();
    if (!key || !key.startsWith('assay:') || key === 'assay:available') return;
    try{ _mdScheduleRowFilterBoundsRefresh({ force:true, preserve:true, delay: 0 }); }catch(_){ }
    try{
      const f = _mdFindRowFilterByKey(key);
      if (f && f.appliedActive){
        try{ _mdPruneRowSelectionToVisibleRows(); }catch(_){ }
        try{ clearRectSelection(); }catch(_){ }
        try{ _mdRenderGridRowsOnlyForce(); }catch(_){ }
      }
    }catch(_){ }
    try{ _mdRenderFilterPane(); }catch(_){ }
  });
}catch(_){ }

// When the local API comes back online, re-run Structure filter matching for the active tab.
try{
  document.addEventListener('md:server-online-changed', (ev) => {
    try{
      const on = !!(ev && ev.detail && ev.detail.online);
      if (!on) return;
      const sf = _mdFindRowFilterByKey('structure');
      if (sf && _mdRowFilterType(sf) === 'structure' && sf.appliedActive){
        _mdScheduleStructFilterRecalc(sf, { delay: 0, force: true });
      }
    }catch(_){ }
  });
}catch(_){ }

// Initial render
try{ _mdRenderFilterPane(); }catch(_){ }