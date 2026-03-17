// MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== Add Molecules Data (modal + properties) =====
// Config-driven categories so you can add/reorder later easily
const PROP_MAP = {
  'prop:mw':            { field:'mw',            label:'Molecular Weight',          kind:'num',  tip:'Average molecular weight; key PK/ADME driver.' },
  'prop:formula':       { field:'formula',      label:'Molecular Formula',         kind:'text', tip:'Sum formula; useful for HRMS and registration.' },
  'prop:tpsa':          { field:'tpsa',         label:'Total Polar Surface Area',  kind:'num',  tip:'Correlates with permeability; lower often improves uptake.' },
  'prop:hbd':           { field:'hbd',          label:'HBD Count',                 kind:'num',  tip:'Hydrogen bond donors; impacts solubility/permeability.' },
  'prop:hba':           { field:'hba',          label:'HBA Count',                 kind:'num',  tip:'Hydrogen bond acceptors; affects binding and ADME.' },
  'prop:clogp':         { field:'clogp',        label:'cLogP',                     kind:'num',  tip:'Hydrophobicity; influences permeability and solubility.' },
  'prop:rotb':          { field:'rotb',         label:'Rotatable Bonds Count',     kind:'num',  tip:'Flexibility; fewer may aid oral bioavailability.' },
  'prop:amide':         { field:'amide',        label:'Amide Bonds Count',         kind:'num',  tip:'Backbone/side-chain amides; stability vs proteolysis.' },
  'prop:fsp3':          { field:'fsp3',         label:'Fraction sp3',              kind:'num',  tip:'3D character; higher may improve specificity/solubility.' },
  'prop:rings':         { field:'rings',        label:'Rings Count',               kind:'num',  tip:'Rigidity indicator; affects conformational freedom.' },
  'prop:largest_ring':  { field:'largest_ring', label:'Largest Ring Size',         kind:'num',  tip:'Macrocycle size; impacts permeability and stability.' },
  'prop:heavy_atoms':   { field:'heavy_atoms',  label:'Heavy Atom Count',          kind:'num',  tip:'Size proxy; relates to MW and complexity.' },
  'prop:nh_oh':         { field:'nh_oh',        label:'NH/OH Count',               kind:'num',  tip:'H donors; affects solubility and permeability.' },
  'prop:no_count':      { field:'no_count',     label:'N/O Count',                 kind:'num',  tip:'Total polar atoms; solubility and ADME relevance.' },
  'prop:charge':        { field:'charge',       label:'Total Charge',              kind:'num',  tip:'Formal charge; critical for solubility/permeability.' }
};

// Identifiers and Registration Info are driven by the backend catalog (`GET /well_data/catalog`).
// Most `id:*` / `reg:*` fields are populated via `POST /well_data/batch` (clearbox well.php).
// Structure ID (`id:structure_id`) is a special case: it is resolved via the smiles.cgi
// pipeline (`POST /acas/match`) and is not populated by well.php.
// The lists are updated in-place so DATA_CATEGORIES always sees the latest items.
const IDENT_ITEMS = []; // [{ key, label, tip }]
const REG_ITEMS = [];   // [{ key, label, tip }]

const ASSAY_ITEMS = [
  // Populated from /assays/catalog (protocols_assays_cache.txt).
];

// Special assay-list item that adds a per-row selector column (one per tab).
const AVAILABLE_ASSAYS_KEY = 'assay:available';
const AVAILABLE_ASSAYS_ITEM = Object.freeze({
  key: AVAILABLE_ASSAYS_KEY,
  label: 'Available assays',
  tip: 'Adds a column that lists all available protocol/assay pairs per Structure ID (click any line in a cell to add that assay column).'
});
// Show immediately (even before /assays/catalog finishes or if it fails).
try{ ASSAY_ITEMS.push({ ...AVAILABLE_ASSAYS_ITEM }); }catch(_){ }

const DATA_CATEGORIES = [
  // `cols` controls how many columns are rendered in the grid for this category.
  // Supported range: 1..5 (values outside are clamped).
  { key:'ident',  title:'Identifiers',        cols: 2, items: IDENT_ITEMS },
  { key:'reg',    title:'Registration Info',  cols: 2, items: REG_ITEMS },
  { key:'props',  title:'General Properties', cols: 2, items: Object.keys(PROP_MAP).map(k=>({ key:k, label: PROP_MAP[k].label, tip: PROP_MAP[k].tip })) },
  { key:'assay',  title:'Assays',             cols: 1, items: ASSAY_ITEMS }
];

const propsTbody   = document.getElementById('propsTbody');
const propsSearch  = document.getElementById('propsSearch');
const propsSearchNotice = document.getElementById('propsSearchNotice');

// Search mode toggle:
// - Default: label-only search (as requested).
// - Set to true to also match the tooltip descriptions (`tip`).
const MD_PROPS_SEARCH_INCLUDE_DESCRIPTIONS = false;

if (propsSearch) propsSearch.addEventListener('input', renderPropsTable);
// Some browsers fire 'search' when the built-in clear (X) is used.
if (propsSearch) propsSearch.addEventListener('search', renderPropsTable);

function _mdHasDbAccess(){
  try{
    if (window.MD_AUTH && typeof window.MD_AUTH.hasDbAccess === 'function'){
      return !!window.MD_AUTH.hasDbAccess();
    }
    const st = window.MD_AUTH_STATE || null;
    return !!(st && st.db_access);
  }catch(_){
    return false;
  }
}


/**
 * Render the properties catalog modal table with optional query highlighting.
 * Layout:
 * - One header row per category (full width).
 * - Items rendered as an N-column grid (N is per-category `cols`).
 *
 * Search:
 * - Keeps entire *grid rows* that contain a hit (other rows are hidden).
 * - Highlights label substring matches like before.
 * - When enabled, description-only hits tint the whole label and show a notice.
 */
function renderPropsTable(){
  if (!propsTbody) return;
  propsTbody.innerHTML = '';

  function _setNotice(msg){
    if (!propsSearchNotice) return;
    const t = (msg == null) ? '' : String(msg).trim();
    propsSearchNotice.textContent = t;
    propsSearchNotice.style.display = t ? '' : 'none';
  }
  _setNotice('');

  const q = (propsSearch && propsSearch.value) ? String(propsSearch.value).trim() : '';
  const ql = q.toLowerCase();

  const clampCols = (n) => {
    const v = Math.floor(Number(n));
    if (!Number.isFinite(v)) return 2;
    return Math.max(1, Math.min(5, v));
  };
  const normCatTitle = (s) => {
    try { return String(s || '').toUpperCase(); } catch(_) { return String(s || ''); }
  };
  const escapeHtml = (s) => String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c]));
  const highlightLabel = (text, query) => {
    const t = String(text||'');
    const qq = String(query||'');
    if (!qq) return escapeHtml(t);
    const esc = qq.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(esc, 'ig');
    let out = '', last = 0; let m;
    while ((m = re.exec(t))){
      out += escapeHtml(t.slice(last, m.index)) + '<mark>' + escapeHtml(m[0]) + '</mark>';
      last = m.index + m[0].length;
    }
    out += escapeHtml(t.slice(last));
    return out;
  };

  let anyDescOnlyHit = false;

  const dbAccess = _mdHasDbAccess();
  const cats = dbAccess ? DATA_CATEGORIES : [
    { key:'ident', title:'IDENTIFIERS - disabled in a guest mode', cols: 2, items: [] },
    { key:'reg',   title:'REGISTRATION INFO - disabled in the guest mode', cols: 2, items: [] },
    { key:'props', title:'General Properties', cols: 2, items: Object.keys(PROP_MAP).map(k=>({ key:k, label: PROP_MAP[k].label, tip: PROP_MAP[k].tip })) },
    { key:'assay', title:'ASSAYS - disabled in the guest mode', cols: 1, items: [] }
  ];

  cats.forEach(cat => {
    const cols = clampCols(cat && cat.cols);
    const rawItems = (cat && Array.isArray(cat.items)) ? cat.items : [];
    const items = rawItems.map(it => ({
      ...it,
      key: it.key,
      label: it.label || (PROP_MAP[it.key]?.label) || String(it.key),
      tip: it.tip || (PROP_MAP[it.key]?.tip) || ''
    }));

    // Compute match info per cell and which grid rows should be shown.
    const rowCount = Math.ceil(items.length / cols);
    const rowKeep = new Array(rowCount).fill(!q);
    const matchInfo = new Array(items.length);

    for (let i = 0; i < items.length; i++){
      const it = items[i];
      const label = String(it.label || '');
      const tip = String(it.tip || '');
      const labelHit = !!(q && label.toLowerCase().includes(ql));
      const tipHit = !!(q && MD_PROPS_SEARCH_INCLUDE_DESCRIPTIONS && tip.toLowerCase().includes(ql));
      const anyHit = labelHit || tipHit;
      const rowIndex = Math.floor(i / cols);
      if (anyHit) rowKeep[rowIndex] = true;
      matchInfo[i] = { labelHit, tipHit, rowIndex };
    }

    const hasAnyRows = rowKeep.some(Boolean);

    // Build a per-category table (stable grid columns).
    const table = document.createElement('table');
    table.className = 'md-props-cat-table';
    table.setAttribute('role', 'presentation');

    const thead = document.createElement('thead');
    const trh = document.createElement('tr');
    const th = document.createElement('th');
    th.className = 'md-props-cat-hdr';
    th.colSpan = cols;
    th.textContent = normCatTitle(cat.title || cat.key || '');
    trh.appendChild(th);
    thead.appendChild(trh);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    if (!items.length){
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = cols;
      td.className = 'md-props-empty';
      td.textContent = '';
      tr.appendChild(td);
      tbody.appendChild(tr);
      table.appendChild(tbody);
      propsTbody.appendChild(table);
      return;
    }

    if (!hasAnyRows) return;
    for (let r = 0; r < rowCount; r++){
      if (!rowKeep[r]) continue;
      const tr = document.createElement('tr');
      tr.className = (r % 2) ? 'md-props-row-alt' : '';

      for (let c = 0; c < cols; c++){
        const idx = (r * cols) + c;
        const td = document.createElement('td');
        td.className = 'md-props-item-cell';

        if (idx >= items.length){
          td.classList.add('md-props-empty');
          td.textContent = '';
          tr.appendChild(td);
          continue;
        }

        const it = items[idx];
        const mi = matchInfo[idx] || { labelHit:false, tipHit:false };
        const isDescOnly = !!(mi.tipHit && !mi.labelHit);
        if (isDescOnly) {
          td.classList.add('md-props-hit-desc');
          anyDescOnlyHit = true;
        }

        // Tooltip is the description only (label stays visible as the cell text).
        td.title = String(it.tip || '');
        td.tabIndex = 0;
        td.setAttribute('role', 'button');

        // Highlight label matches; description-only hits tint the whole label via CSS.
        if (mi.labelHit){
          td.innerHTML = highlightLabel(it.label, q);
        } else {
          td.innerHTML = escapeHtml(it.label);
        }

        td.addEventListener('click', () => onAddDataItem(it));
        td.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' '){
            e.preventDefault();
            onAddDataItem(it);
          }
        });

        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    propsTbody.appendChild(table);
  });

  // Notice for description-only hits (only possible if tooltip searching is enabled).
  if (q && MD_PROPS_SEARCH_INCLUDE_DESCRIPTIONS && anyDescOnlyHit){
    _setNotice('Search hit was found in the description of the highlighted data element.');
  }
}

// Initial render (the catalog lives in the side pane now; no modal open needed).
try{ renderPropsTable(); }catch(_){ }
try{
  window.addEventListener('md-auth-changed', () => { try{ renderPropsTable(); }catch(_){ } });
}catch(_){ }

// Load the (Identifiers + Registration Info) catalog from the backend map file.
// This is a GET endpoint and is safe to call even before auth is established.
(async function initWellDataCatalog(){
  try{
    const r = await fetch('/well_data/catalog', { method:'GET', cache:'no-store' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j || !j.ok || !j.catalog){
      const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
      throw new Error(msg);
    }
    const cat = j.catalog || {};
    const ident = Array.isArray(cat.identifiers) ? cat.identifiers : [];
    const reg   = Array.isArray(cat.registration) ? cat.registration : [];
    IDENT_ITEMS.splice(0, IDENT_ITEMS.length, ...ident);
    REG_ITEMS.splice(0, REG_ITEMS.length, ...reg);
    renderPropsTable();
  }catch(e){
    console.warn('Well data catalog unavailable:', e);
  }
})();

function ensureColumnForKey(key){
  if (!key) return null;
  const have = state.customCols.find(c => c.key === key);
  if (have) return have;
  let name = key;
  let kind = 'text';
  if (key.startsWith('prop:')) { const p = PROP_MAP[key]; if (p){ name = p.label; kind = p.kind || 'num'; } }
  else if (key === AVAILABLE_ASSAYS_KEY) { name = 'Available assays'; kind = 'text'; }
  else if (key === 'id:structure_id') { name = 'Structure ID'; }
  else if (key.startsWith('id:')) { const it = IDENT_ITEMS.find(x=>x.key===key); if (it) name = it.label; }
  else if (key.startsWith('reg:')) { const it = REG_ITEMS.find(x=>x.key===key); if (it) name = it.label; }
  const col = { key, name, kind };
  try{
    const plan = _mdPlanDataPaneColumnInsert(key);
    _mdInsertCustomColBeforeKey(col, plan.beforeKey);
    if (Array.isArray(plan.colOrderNormalNext)) state.colOrderNormal = plan.colOrderNormalNext;
  }catch(_){
    state.customCols.push(col);
  }
  return col;
}

let _ASSAY_COL_SEQ = 0;
function _genUniqueAssayColKey(){
  try{
    _ASSAY_COL_SEQ = (_ASSAY_COL_SEQ + 1) >>> 0;
    const k = 'assay:' + String(_ASSAY_COL_SEQ);
    if (!state.customCols.some(c => c && c.key === k)) return k;
  }catch(_){ }
  // Fallback: scan for the next free key.
  let n = 1;
  const have = new Set((state.customCols || []).map(c => c && c.key).filter(Boolean));
  while (have.has('assay:' + String(n))) n++;
  return 'assay:' + String(n);
}

function _mdRemoveKeyFromOrderLists(key){
  if (!key) return;
  try{
    if (Array.isArray(state.colOrderFrozen)) state.colOrderFrozen = state.colOrderFrozen.filter(k => k !== key);
  }catch(_){ }
  try{
    if (Array.isArray(state.colOrderNormal)) state.colOrderNormal = state.colOrderNormal.filter(k => k !== key);
  }catch(_){ }
}

function _mdEnsureKeyTrackedInOrder(key){
  if (!key || key === 'sel') return;
  try{
    const hasAny = (Array.isArray(state.colOrderFrozen) && state.colOrderFrozen.length) || (Array.isArray(state.colOrderNormal) && state.colOrderNormal.length);
    if (!hasAny) return; // default ordering (no custom reorder) is driven by state.customCols
    const frozen = !!(state.frozenCols && state.frozenCols.has(key));
    const list = frozen ? state.colOrderFrozen : state.colOrderNormal;
    if (!Array.isArray(list)) return;
    if (!list.includes(key)) list.push(key);
  }catch(_){ }
}

function _mdInsertKeyAfterInOrder(afterKey, newKey){
  if (!afterKey || !newKey) return;
  try{
    const hasAny = (Array.isArray(state.colOrderFrozen) && state.colOrderFrozen.length) || (Array.isArray(state.colOrderNormal) && state.colOrderNormal.length);
    if (!hasAny) return; // default ordering; state.customCols insertion already handles adjacency

    _mdRemoveKeyFromOrderLists(newKey);
    _mdEnsureKeyTrackedInOrder(afterKey);

    const afterFrozen = !!(state.frozenCols && state.frozenCols.has(afterKey));
    if (afterFrozen){
      // New assay column must NOT be frozen; place it at the far left of the normal region.
      if (!Array.isArray(state.colOrderNormal)) state.colOrderNormal = [];
      state.colOrderNormal = [newKey].concat(state.colOrderNormal.filter(k => k !== newKey));
      return;
    }

    if (!Array.isArray(state.colOrderNormal)) state.colOrderNormal = [];
    const idx = state.colOrderNormal.indexOf(afterKey);
    if (idx >= 0){
      state.colOrderNormal.splice(idx + 1, 0, newKey);
    } else {
      state.colOrderNormal.push(newKey);
    }
  }catch(_){ }
}

function addAssayColumnInstance(protocol, assay, label, opts){
  const p = (protocol == null) ? '' : String(protocol).trim();
  const a = (assay == null) ? '' : String(assay).trim();
  if (!p || !a) return null;

  const name = String(label || (p + ' (' + a + ')') || '').trim() || (p + ' (' + a + ')');
  const colKey = _genUniqueAssayColKey();
  const col = {
    key: colKey,
    name,
    kind: 'text',
    assay: { protocol: p, assay: a },
    lotView: false,
    // Lot view should only ever be enabled explicitly by the user (header menu).
    autoLotView: false,
    assayView: { mode: 'unagg', avg_dp: 3, sd_dp: 3, ext_mode: 'default', ext_custom: '' }
  };

  const o = (opts && typeof opts === 'object') ? opts : {};
  const afterKey = (o.afterKey != null) ? String(o.afterKey) : '';

  // Insert position:
  // - When adding via the Available Assays cell (afterKey provided), keep adjacency behavior.
  // - When adding from the Data pane (no afterKey), insert as the first normal column(s)
  //   immediately after the frozen region, preserving click order.
  try{
    if (afterKey){
      let insertAt = (state.customCols || []).length;
      try{
        const j = (state.customCols || []).findIndex(c => c && c.key === afterKey);
        if (j >= 0) insertAt = j + 1;
      }catch(_){ }
      try{
        state.customCols.splice(insertAt, 0, col);
      }catch(_){
        state.customCols.push(col);
      }
    } else {
      const plan = _mdPlanDataPaneColumnInsert(colKey);
      _mdInsertCustomColBeforeKey(col, plan.beforeKey);
      if (Array.isArray(plan.colOrderNormalNext)) state.colOrderNormal = plan.colOrderNormalNext;
    }
  }catch(_){
    state.customCols.push(col);
  }

  // New assay column must not be frozen, even if the anchor column is frozen.
  try{ if (state.frozenCols && state.frozenCols.has(colKey)) state.frozenCols.delete(colKey); }catch(_){ }
  try{ if (afterKey) _mdInsertKeyAfterInOrder(afterKey, colKey); }catch(_){ }

  try{ render(); }catch(_){ }
  try{
    if (window.AssayData && typeof window.AssayData.scheduleForAll === 'function'){
      window.AssayData.scheduleForAll([colKey]);
    }
  }catch(_){ }
  return colKey;
}

window.MD_ASSAYS = window.MD_ASSAYS || {};
window.MD_ASSAYS.addAssayColumnInstance = addAssayColumnInstance;

function _mdDataPaneHeaderKeys(){
  try{
    return Array.from(document.querySelectorAll('#tbl thead th'))
      .map(th => String((th && th.dataset && th.dataset.key) ? th.dataset.key : '').trim())
      .filter(Boolean);
  }catch(_){
    return [];
  }
}

function _mdFrozenKeysForInsert(){
  try{
    const frozenSet = (state && state.frozenCols && typeof state.frozenCols.has === 'function') ? state.frozenCols : new Set(['sel']);
    const frozenKeys = new Set(Array.from(frozenSet));
    frozenKeys.add('sel');
    return frozenKeys;
  }catch(_){
    return new Set(['sel']);
  }
}

function _mdNormalHeaderKeysForInsert(){
  const keys = _mdDataPaneHeaderKeys();
  const frozenKeys = _mdFrozenKeysForInsert();
  let frozenCount = 0;
  for (const k of keys){
    if (k && frozenKeys.has(k)) frozenCount += 1;
    else break;
  }
  return { keys, frozenCount, normalKeys: keys.slice(frozenCount) };
}

function _mdPlanDataPaneColumnInsert(newKey){
  const key = String(newKey || '').trim();
  const { normalKeys } = _mdNormalHeaderKeysForInsert();

  // Newest-first: always insert at the far left of the normal region (right after frozen columns).
  const beforeKey = normalKeys.length ? normalKeys[0] : null;

  // If the user has any explicit column order lists, ensure the newly added key is tracked
  // and placed at the correct position in the normal region.
  const hasAnyOrder = !!(
    (Array.isArray(state.colOrderFrozen) && state.colOrderFrozen.length) ||
    (Array.isArray(state.colOrderNormal) && state.colOrderNormal.length)
  );
  let colOrderNormalNext = null;
  if (hasAnyOrder){
    const base = normalKeys.filter(k => k !== key);
    base.unshift(key);
    colOrderNormalNext = base;
  }
  return { beforeKey, colOrderNormalNext };
}

function _mdInsertCustomColBeforeKey(col, beforeKey){
  if (!col || !col.key) return;
  if (!Array.isArray(state.customCols)) state.customCols = [];
  const k = String(beforeKey || '').trim();
  if (!k){
    state.customCols.push(col);
    return;
  }
  const j = (state.customCols || []).findIndex(c => c && c.key === k);
  if (j >= 0){
    state.customCols.splice(j, 0, col);
  } else {
    state.customCols.push(col);
  }
}

function onAddDataItem(itemOrKey){
  const it = (itemOrKey && typeof itemOrKey === 'object') ? itemOrKey : { key: itemOrKey };
  const key = String(it && it.key || '');

  // Assays: allow adding the same assay multiple times (each click creates a new column instance).
  if (it && typeof it === 'object' && typeof it.protocol === 'string' && typeof it.assay === 'string'){
    const protocol = String(it.protocol || '').trim();
    const assay = String(it.assay || '').trim();
    const label = String(it.label || (protocol + ' (' + assay + ')')).trim();
    if (!protocol || !assay) return;
    addAssayColumnInstance(protocol, assay, label);
    return;
  }

  // Non-assays: prevent duplicates (clicking again does nothing).
  const existed = !!state.customCols.find(c => c.key === key);
  if (existed) return;
  const col = ensureColumnForKey(key);
  if (!col) return;
  render();

  // For properties: compute for ALL rows in grid (batching) with ellipsis animation
  if (key.startsWith('prop:')){
    PropCalc && PropCalc.scheduleForAll([key]);
    return;
  }

  // Structure ID column: resolve via the smiles.cgi pipeline.
  // Do NOT populate via well.php to avoid lot-stacked duplicates.
  if (key === 'id:structure_id'){
    try{
      // Hygiene: drop any legacy well-data-backed values for this key so exports/sorts are clean.
      (state.rows || []).forEach(r => {
        if (!r) return;
        try{ if (r.meta && Object.prototype.hasOwnProperty.call(r.meta, key)) delete r.meta[key]; }catch(_){ }
        try{ if (r._wellPending && Object.prototype.hasOwnProperty.call(r._wellPending, key)) delete r._wellPending[key]; }catch(_){ }
      });
    }catch(_){ }
    try{ bumpRowsEpoch(); }catch(_){ }
    try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
    return;
  }

  // For identifiers (except SMILES and Structure ID) and registration info: fetch Structure ID-based lots and fill stacked cells.
  if ((key.startsWith('id:') && key !== 'id:smiles' && key !== 'id:structure_id') || key.startsWith('reg:')){
    // CMG inventory columns are resolved via calibr_location.cgi (not via the well DB).
    if (key === 'reg:cmg_inventory_solid' || key === 'reg:cmg_inventory_liquid'){
      try{
        if (window.InventoryData && typeof window.InventoryData.scheduleForAll === 'function'){
          window.InventoryData.scheduleForAll([key]);
        }
      }catch(_){ }
      return;
    }
    // CAS SciFinder Info is on-demand per-row (cell shows Request/Retry); do not auto-fetch.
    if (key === 'reg:cas_scifinder_info'){
      return;
    }
    try{
      if (window.WellData && typeof window.WellData.scheduleForAll === 'function'){
        window.WellData.scheduleForAll([key]);
      }
    }catch(_){ }
    return;
  }

  // Available assays column: populate per-Structure-ID protocol/assay pairs.
  if (key === AVAILABLE_ASSAYS_KEY){
    try{
      if (window.AvailableAssaysData && typeof window.AvailableAssaysData.scheduleForAll === 'function'){
        window.AvailableAssaysData.scheduleForAll();
      }
    }catch(_){ }
    return;
  }
}

// Load the assay catalog from the backend file cache (fast; DB is not queried here).
let _assaysCatalogPromise = null;
let _lastAssaysCatalogError = '';
async function loadAssaysCatalog(opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const force = !!o.force;
  if (!force && _assaysCatalogPromise) return _assaysCatalogPromise;
  _assaysCatalogPromise = (async () => {
    try{
      const r = await fetch('/assays/catalog', { method:'GET', cache:'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j || !j.ok || !j.catalog){
        const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
        throw new Error(msg);
      }
      const items = (j.catalog && Array.isArray(j.catalog.items)) ? j.catalog.items : [];
      const out = [];
      // Always keep "Available assays" at the top of the Assays list.
      out.push({ ...AVAILABLE_ASSAYS_ITEM });
      for (let i = 0; i < items.length; i++){
        const row = items[i] || {};
        const protocol = (row.protocol == null) ? '' : String(row.protocol).trim();
        const assay = (row.assay == null) ? '' : String(row.assay).trim();
        if (!protocol || !assay) continue;
        const label = (row.label == null) ? (protocol + ' (' + assay + ')') : String(row.label);
        // key is only used for identity in the list; the click handler passes the full object.
        out.push({ key: 'assaydef:' + String(i + 1), label, tip: '', protocol, assay });
      }
      ASSAY_ITEMS.splice(0, ASSAY_ITEMS.length, ...out);
      _lastAssaysCatalogError = '';
      renderPropsTable();
    }catch(e){
      ASSAY_ITEMS.splice(0, ASSAY_ITEMS.length, { ...AVAILABLE_ASSAYS_ITEM });
      renderPropsTable();
      const msg = String((e && e.message) ? e.message : e || 'Unknown error');
      const fullMsg = 'Assays catalog unavailable: ' + msg;
      console.warn(fullMsg);
      if (_lastAssaysCatalogError !== fullMsg){
        _lastAssaysCatalogError = fullMsg;
        try{
          if (typeof showErrorModal === 'function'){
            showErrorModal('Assays Catalog Error', fullMsg);
          } else if (typeof window.showErrorToast === 'function'){
            window.showErrorToast(fullMsg);
          }
        }catch(_){ }
      }
    }
  })();
  return _assaysCatalogPromise;
}

// Expose a small API so Settings can trigger a reload after a background refresh.
try{
  window.MD_ASSAYS_CATALOG = window.MD_ASSAYS_CATALOG || {};
  window.MD_ASSAYS_CATALOG.reload = () => loadAssaysCatalog({ force:true });
  window.MD_ASSAYS_CATALOG.load = () => loadAssaysCatalog({ force:false });
}catch(_){ }

(function initAssaysCatalog(){
  try{ loadAssaysCatalog({ force:false }); }catch(_){ }
})();
