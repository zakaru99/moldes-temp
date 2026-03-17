// MD_FILE_VERSION: 1.0.004 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


function makeEmptyTabSnapshot(name, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  let id = Math.floor(Number(o.id));
  if (!Number.isFinite(id) || id <= 0){
    id = _fallbackTabIdAlloc();
  } else {
    nextTabId = Math.max(Number(nextTabId) || 1, id + 1);
  }
  const tabIdSource = _normalizeTabIdSource(o.idSource, (o.id != null ? 'reserved' : 'fallback'));
  const tabUidRaw = String((o.tabUid == null) ? '' : o.tabUid).trim();
  const rev0 = Math.floor(Number(o.storageRevision));
  const storageRevision = (Number.isFinite(rev0) && rev0 >= 0) ? rev0 : 0;
  return {
    id,
    tab_uid: tabUidRaw || _nextTabUid(),
    _storageRevision: storageRevision,
    _tabIdSource: tabIdSource,
    name: name || 'New Tab',
    rows: [],
    customCols: [
      // Default add-data column: Structure ID behaves like any other data-pane column
      // (deletable/re-addable per tab, read-only, and lot-view capable).
      { key:'id:structure_id', name:'Structure ID', kind:'text' }
    ],
    colWidths: {},
    colWidthsUser: new Set(),
    rowHeightPx: null,
    // Default frozen columns: selection checkbox + Structure + Structure ID
    frozenCols: new Set(['sel','structure','id:structure_id']),
    colOrderFrozen: [],
    colOrderNormal: [],
    resFilters: {},
    rowFilters: [],
    _rowFilterSeq: 0,
    compoundSearchFilters: [],
    _compoundSearchFilterSeq: 0,
    masterOn: false,
    structIdLotView: false,
    _rowsEpoch: 0,
    _resUniqueCache: new Map(),
    _virtualCounter: 0,
    sortSpec: { index: null, asc: true, key: null },
    prevCols: { maxPos: 0, maxStaples: 0, customCount: 0 },
    suppressSortOnce: false,
    sortEpoch: 0,
    cellSelRect: null,
    cellSelHeader: false,
    // New tabs always start in default residue display mode (struct),
    // regardless of the currently active tab's mode.
    resModeValue: 'struct',
    // Per-tab structure rendering mode; resets on reload (session only).
    structRenderModeValue: 'colored'
  };
}

function _migrateLegacyStructureIdColumn(tab){
  if (!tab) return;
  const legacyKey = 'id';
  const newKey = 'id:structure_id';

  let hasLegacy = false;
  try{ if (tab.sortSpec && tab.sortSpec.key === legacyKey) hasLegacy = true; }catch(_){ }
  try{ if (tab.frozenCols && (tab.frozenCols instanceof Set) && tab.frozenCols.has(legacyKey)) hasLegacy = true; }catch(_){ }
  try{ if (tab.colWidths && Object.prototype.hasOwnProperty.call(tab.colWidths, legacyKey)) hasLegacy = true; }catch(_){ }
  try{ if (tab.colWidthsUser && (tab.colWidthsUser instanceof Set) && tab.colWidthsUser.has(legacyKey)) hasLegacy = true; }catch(_){ }
  if (!hasLegacy) return;

  try{
    tab.customCols = Array.isArray(tab.customCols) ? tab.customCols : [];
    const have = tab.customCols.some(c => c && c.key === newKey);
    if (!have) tab.customCols.unshift({ key:newKey, name:'Structure ID', kind:'text' });
  }catch(_){ }

  try{
    if (tab.frozenCols && (tab.frozenCols instanceof Set) && tab.frozenCols.has(legacyKey)){
      tab.frozenCols.delete(legacyKey);
      tab.frozenCols.add(newKey);
    }
  }catch(_){ }
  try{
    if (tab.colWidths && Object.prototype.hasOwnProperty.call(tab.colWidths, legacyKey) && !Object.prototype.hasOwnProperty.call(tab.colWidths, newKey)){
      tab.colWidths[newKey] = tab.colWidths[legacyKey];
    }
    if (tab.colWidths && Object.prototype.hasOwnProperty.call(tab.colWidths, legacyKey)){
      delete tab.colWidths[legacyKey];
    }
  }catch(_){ }
  try{
    if (tab.colWidthsUser && (tab.colWidthsUser instanceof Set) && tab.colWidthsUser.has(legacyKey)){
      tab.colWidthsUser.delete(legacyKey);
      tab.colWidthsUser.add(newKey);
    }
  }catch(_){ }
  try{
    if (tab.sortSpec && tab.sortSpec.key === legacyKey){
      tab.sortSpec.key = newKey;
      if (!Number.isInteger(tab.sortSpec.index)) tab.sortSpec.index = null;
    }
  }catch(_){ }
}

function _migrateAvailableAssaysColumn(tab){
  if (!tab) return;
  const key = 'assay:available';

  // Enforce a single instance per tab (imports/legacy snapshots may contain duplicates).
  try{
    tab.customCols = Array.isArray(tab.customCols) ? tab.customCols : [];
    let seen = false;
    const out = [];
    for (const col of tab.customCols){
      const c = (col && typeof col === 'object') ? col : null;
      const k = (c && c.key != null) ? String(c.key) : '';
      if (k === key){
        if (seen) continue;
        seen = true;
        try{ if (!c.name || !String(c.name).trim()) c.name = 'Available assays'; }catch(_){ }
        try{ if (!c.kind) c.kind = 'text'; }catch(_){ }
      }
      out.push(col);
    }
    if (out.length !== tab.customCols.length) tab.customCols = out;
  }catch(_){ }

  function _dedupeOrder(arr){
    const xs = Array.isArray(arr) ? arr : [];
    const out = [];
    const seen = new Set();
    for (const v of xs){
      const s = (v == null) ? '' : String(v).trim();
      if (!s) continue;
      if (seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  // Keep column order lists sane if the key appeared multiple times.
  try{ if (Array.isArray(tab.colOrderFrozen)) tab.colOrderFrozen = _dedupeOrder(tab.colOrderFrozen); }catch(_){ }
  try{ if (Array.isArray(tab.colOrderNormal)) tab.colOrderNormal = _dedupeOrder(tab.colOrderNormal); }catch(_){ }
}

// ===== SDF import legacy migration =====
// Older versions of the SDF importer created custom columns with keys `sdf:*`.
// Those keys are not treated as normal editable/deletable custom columns by the UI
// (which expects `meta:<n>`). Migrate `sdf:*` -> `meta:<n>` and rename to
// "<name> (imported)" to match Excel/TSV imports.
function _mdStripImportedSuffix(name){
  try{
    return String(name || '').replace(/\s*\(imported(?:\s+\d+)?\)\s*$/i, '').trim();
  }catch(_){
    return '';
  }
}

function _mdUniqueImportedName(base, existingLower){
  const have = (existingLower instanceof Set) ? existingLower : new Set();
  const core = _mdStripImportedSuffix(base) || 'Column';
  let cand = `${core} (imported)`;
  const key0 = cand.toLowerCase();
  if (!have.has(key0)){
    have.add(key0);
    return cand;
  }
  let i = 2;
  while (true){
    cand = `${core} (imported ${i})`;
    const k = cand.toLowerCase();
    if (!have.has(k)){
      have.add(k);
      return cand;
    }
    i++;
  }
}

function _migrateSdfImportedColumns(tab){
  const t = tab || null;
  if (!t) return;
  const cols0 = Array.isArray(t.customCols) ? t.customCols : [];
  if (!cols0.length) return;

  // Discover legacy SDF columns.
  const sdfCols = [];
  try{
    for (const col of cols0){
      const c = (col && typeof col === 'object') ? col : null;
      const k = (c && c.key != null) ? String(c.key).trim() : '';
      if (k && k.startsWith('sdf:')) sdfCols.push(c);
    }
  }catch(_){ }
  if (!sdfCols.length) return;

  // Existing column names (non-SDF) for unique naming.
  const existingLower = new Set();
  try{
    for (const col of cols0){
      const c = (col && typeof col === 'object') ? col : null;
      const k = (c && c.key != null) ? String(c.key).trim() : '';
      if (k && k.startsWith('sdf:')) continue;
      const nm = (c && c.name != null) ? String(c.name).trim() : '';
      if (nm) existingLower.add(nm.toLowerCase());
    }
  }catch(_){ }

  // Track used meta:<n> keys so we can allocate new ones inside this tab.
  const usedMetaNums = new Set();
  try{
    for (const col of cols0){
      const c = (col && typeof col === 'object') ? col : null;
      const k = (c && c.key != null) ? String(c.key).trim() : '';
      const m = k.match(/^meta:(\d+)$/);
      if (m) usedMetaNums.add(parseInt(m[1], 10));
    }
  }catch(_){ }
  function _allocMetaKey(){
    let n = 1;
    while (usedMetaNums.has(n)) n++;
    usedMetaNums.add(n);
    return 'meta:' + String(n);
  }

  const keyMap = new Map();      // oldKey -> newKey
  const nameByKey = new Map();   // newKey -> newName

  // Migrate column definitions in-place, preserving their order and kinds.
  try{
    for (const col of cols0){
      const c = (col && typeof col === 'object') ? col : null;
      if (!c) continue;
      const oldKey = (c.key != null) ? String(c.key).trim() : '';
      if (!oldKey.startsWith('sdf:')) continue;
      const newKey = _allocMetaKey();
      keyMap.set(oldKey, newKey);
      c.key = newKey;

      const rawName = (c.name != null) ? String(c.name).trim() : '';
      const base = _mdStripImportedSuffix(rawName) || 'Column';
      const newName = _mdUniqueImportedName(base, existingLower);
      c.name = newName;
      nameByKey.set(newKey, newName);

      // Default legacy columns to text if kind is missing.
      try{
        if (!c.kind) c.kind = 'text';
      }catch(_){ }
    }
  }catch(_){ }

  if (!keyMap.size) return;

  // Helper: map a key via keyMap if present.
  function _mapKey(k){
    const s = (k == null) ? '' : String(k).trim();
    return keyMap.has(s) ? keyMap.get(s) : s;
  }

  // Migrate tab-level maps/sets that are keyed by column key.
  try{
    if (t.colWidths && typeof t.colWidths === 'object'){
      for (const [oldKey, newKey] of keyMap.entries()){
        try{
          if (Object.prototype.hasOwnProperty.call(t.colWidths, oldKey) && !Object.prototype.hasOwnProperty.call(t.colWidths, newKey)){
            t.colWidths[newKey] = t.colWidths[oldKey];
          }
          if (Object.prototype.hasOwnProperty.call(t.colWidths, oldKey)) delete t.colWidths[oldKey];
        }catch(_){ }
      }
    }
  }catch(_){ }

  try{
    if (t.colWidthsUser && (t.colWidthsUser instanceof Set)){
      for (const [oldKey, newKey] of keyMap.entries()){
        try{
          if (t.colWidthsUser.has(oldKey)){
            t.colWidthsUser.delete(oldKey);
            t.colWidthsUser.add(newKey);
          }
        }catch(_){ }
      }
    }
  }catch(_){ }

  try{
    if (t.frozenCols && (t.frozenCols instanceof Set)){
      for (const [oldKey, newKey] of keyMap.entries()){
        try{
          if (t.frozenCols.has(oldKey)){
            t.frozenCols.delete(oldKey);
            t.frozenCols.add(newKey);
          }
        }catch(_){ }
      }
    }
  }catch(_){ }

  function _dedupeOrderKeys(arr){
    const xs = Array.isArray(arr) ? arr : [];
    const out = [];
    const seen = new Set();
    for (const v of xs){
      const s = (v == null) ? '' : String(v).trim();
      if (!s) continue;
      if (seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  try{
    if (Array.isArray(t.colOrderFrozen)){
      t.colOrderFrozen = _dedupeOrderKeys(t.colOrderFrozen.map(_mapKey));
    }
  }catch(_){ }
  try{
    if (Array.isArray(t.colOrderNormal)){
      t.colOrderNormal = _dedupeOrderKeys(t.colOrderNormal.map(_mapKey));
    }
  }catch(_){ }

  try{
    if (t.sortSpec && typeof t.sortSpec === 'object' && t.sortSpec.key != null){
      const mapped = _mapKey(t.sortSpec.key);
      if (mapped && mapped !== t.sortSpec.key) t.sortSpec.key = mapped;
    }
  }catch(_){ }

  // Row filters (Filter pane) reference column keys.
  try{
    if (Array.isArray(t.rowFilters)){
      for (const f0 of t.rowFilters){
        const f = (f0 && typeof f0 === 'object') ? f0 : null;
        if (!f) continue;
        const k = (f.key != null) ? String(f.key).trim() : '';
        const mapped = _mapKey(k);
        if (mapped && mapped !== k){
          f.key = mapped;
          // Keep filter name aligned to the renamed column (nice UX; matches "no difference" spec).
          try{
            const nm = nameByKey.get(mapped) || '';
            if (nm) f.name = nm;
          }catch(_){ }
        }
      }
    }
  }catch(_){ }

  // Rows: move values from meta[oldKey] -> meta[newKey].
  try{
    const oldKeys = Array.from(keyMap.keys());
    if (Array.isArray(t.rows) && oldKeys.length){
      for (const r0 of t.rows){
        const r = (r0 && typeof r0 === 'object') ? r0 : null;
        if (!r) continue;
        const meta = (r.meta && typeof r.meta === 'object') ? r.meta : null;
        if (!meta) continue;
        for (const oldKey of oldKeys){
          if (!Object.prototype.hasOwnProperty.call(meta, oldKey)) continue;
          const newKey = keyMap.get(oldKey);
          if (!newKey) continue;
          meta[newKey] = meta[oldKey];
          try{ delete meta[oldKey]; }catch(_){ meta[oldKey] = undefined; }
        }
      }
    }
  }catch(_){ }
}

function snapshotActiveTab(tab){
  if (!tab) return;
  tab.rows = state.rows;
  tab.customCols = state.customCols || [];
   tab.colWidths = state.colWidths || {};
  tab.colWidthsUser = state.colWidthsUser || new Set();
   tab.rowHeightPx = (Number.isFinite(state.rowHeightPx) && state.rowHeightPx > 0) ? state.rowHeightPx : null;
  tab.frozenCols = state.frozenCols || new Set(['sel']);
  tab.colOrderFrozen = Array.isArray(state.colOrderFrozen) ? state.colOrderFrozen.slice() : [];
  tab.colOrderNormal = Array.isArray(state.colOrderNormal) ? state.colOrderNormal.slice() : [];
  tab.resFilters = state.resFilters || {};
  tab.rowFilters = state.rowFilters || [];
  tab._rowFilterSeq = state._rowFilterSeq || 0;
  tab.compoundSearchFilters = state.compoundSearchFilters || [];
  tab._compoundSearchFilterSeq = state._compoundSearchFilterSeq || 0;
  tab.masterOn = !!state.masterOn;
  tab.structIdLotView = !!state.structIdLotView;
  tab._rowsEpoch = state._rowsEpoch || 0;
  tab._resUniqueCache = state._resUniqueCache || new Map();
  tab._virtualCounter = state._virtualCounter || 0;
  tab.sortSpec = { index: sortSpec.index, asc: sortSpec.asc, key: sortSpec.key || null };
  tab.suppressSortOnce = suppressSortOnce;
  tab.sortEpoch = sortEpoch;
  try{
    if (typeof dragSel !== 'undefined' && dragSel && dragSel.rect){
      const r = dragSel.rect;
      tab.cellSelRect = { r0: r.r0, r1: r.r1, c0: r.c0, c1: r.c1 };
      tab.cellSelHeader = !!dragSel.header;
    } else {
      tab.cellSelRect = null;
      tab.cellSelHeader = false;
    }
  }catch(_){
    tab.cellSelRect = null;
    tab.cellSelHeader = false;
  }
  if (typeof resMode !== 'undefined' && resMode) tab.resModeValue = resMode.value;
  if (typeof structRenderMode !== 'undefined' && structRenderMode) tab.structRenderModeValue = structRenderMode.value;
}

function applyTabSnapshot(tab){
  if (!tab) return;
  try{ _migrateLegacyStructureIdColumn(tab); }catch(_){ }
  try{ _migrateAvailableAssaysColumn(tab); }catch(_){ }
  try{ _migrateSdfImportedColumns(tab); }catch(_){ }
  activeTabId = tab.id;
  state.rows = tab.rows || [];
  state.customCols = tab.customCols || [];
  state.colWidths = tab.colWidths || {};
  state.colWidthsUser = tab.colWidthsUser || new Set();
   state.rowHeightPx = (Number.isFinite(tab.rowHeightPx) && tab.rowHeightPx > 0) ? tab.rowHeightPx : null;
  state.frozenCols = tab.frozenCols || new Set(['sel']);
  state.colOrderFrozen = Array.isArray(tab.colOrderFrozen) ? tab.colOrderFrozen.slice() : [];
  state.colOrderNormal = Array.isArray(tab.colOrderNormal) ? tab.colOrderNormal.slice() : [];
  state.resFilters = tab.resFilters || {};
  state.rowFilters = tab.rowFilters || [];
  state._rowFilterSeq = tab._rowFilterSeq || 0;
  state.compoundSearchFilters = tab.compoundSearchFilters || [];
  state._compoundSearchFilterSeq = tab._compoundSearchFilterSeq || 0;
  state.masterOn = !!tab.masterOn;
  state.structIdLotView = !!tab.structIdLotView;
  state._rowsEpoch = tab._rowsEpoch || 0;
  state._resUniqueCache = tab._resUniqueCache || new Map();
  state._virtualCounter = tab._virtualCounter || 0;
  sortSpec.index = (tab.sortSpec && Number.isInteger(tab.sortSpec.index)) ? tab.sortSpec.index : null;
  sortSpec.asc   = tab.sortSpec ? !!tab.sortSpec.asc : true;
  sortSpec.key   = (tab.sortSpec && tab.sortSpec.key) ? String(tab.sortSpec.key) : null;
  suppressSortOnce = !!tab.suppressSortOnce;
  sortEpoch = tab.sortEpoch || 0;
  if (typeof resMode !== 'undefined' && resMode && tab.resModeValue){
    try{ resMode.value = tab.resModeValue; }catch(_){}
    try{ if (typeof updateResModeButtons === 'function') updateResModeButtons(); }catch(_){}
  }
  if (typeof structRenderMode !== 'undefined' && structRenderMode && tab.structRenderModeValue){
    try{ structRenderMode.value = tab.structRenderModeValue; }catch(_){}
    try{ if (typeof updateStructRenderButtons === 'function') updateStructRenderButtons(); }catch(_){}
    try{ if (typeof applyStructRenderMode === 'function') applyStructRenderMode(structRenderMode.value); }catch(_){}
  } else {
    try{ if (typeof applyStructRenderMode === 'function') applyStructRenderMode('colored'); }catch(_){}
  }
  try{
    if (typeof dragSel !== 'undefined' && dragSel){
      dragSel.active = false;
      dragSel.start = null;
      dragSel.cur = null;
      // Per-session view state: the anchor cell cannot be reconstructed reliably on tab switches.
      // Reset so Shift+click uses a safe fallback (top-left of the current rect).
      try{ dragSel.anchorHeader = false; }catch(_){ }
      if (tab.cellSelRect){
        const r = tab.cellSelRect;
        dragSel.rect = { r0: r.r0, r1: r.r1, c0: r.c0, c1: r.c1 };
        dragSel.header = !!tab.cellSelHeader;
      } else {
        dragSel.rect = null;
        dragSel.header = false;
      }
      try{ clearCellSelection(); }catch(_){ }
      try{ applyMasterHeaderHighlight(); }catch(_){ }
    }
  }catch(_){ }

  // Update any global lock-driven UI (Break Down / Import / Export buttons) and
  // notify per-tab panes (Filter pane, etc.) immediately on tab switches.
  try{ applyGlobalActionLocks(); }catch(_){ }
  try{ scheduleIdentityBackfillForTab(activeTabId); }catch(_){ }
  try{
    document.dispatchEvent(new CustomEvent('md:tab-snapshot-applied', { detail: { tabId: activeTabId } }));
  }catch(_){ }
}