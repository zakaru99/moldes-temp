// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ====== Chunk 2B: populate analogs modal ======

// Table columns config
const ANALOG_COLS = [
  { key: 'id',        title: 'ID',            width: '100px' },
  { key: 'struct',    title: 'Structure',     width: '160px' },  // svg thumbnail
  { key: 'similarity',title: 'Similarity',    width: '100px', numeric: true },
  { key: 'MW',        title: 'MW',            width: '90px',  numeric: true },
  { key: 'TPSA',      title: 'TPSA',          width: '90px',  numeric: true },
  { key: 'logP',      title: 'logP',          width: '90px',  numeric: true },
  { key: 'fsp3',      title: 'Fraction sp3',  width: '120px', numeric: true },
  { key: 'HBD',       title: 'HBD',           width: '70px',  numeric: true },
  { key: 'HBA',       title: 'HBA',           width: '70px',  numeric: true },
  { key: 'boc',       title: 'Boc Reagents',  width: '160px' },
  { key: 'fmoc',      title: 'Fmoc Reagents', width: '160px' },
  { key: 'action',    title: 'Action',        width: '100px' },
];

// ---- Filters config (numeric columns only) ----
const FILTER_CFG = {
  similarity: { title: 'Similarity', min: 0, max: 1, step: 0.01, decimals: 2, clamp:[0,1] },
  MW:         { title: 'MW',         step: 1,    decimals: 0 },
  TPSA:       { title: 'TPSA',       step: 1,    decimals: 0 },
  logP:       { title: 'logP',       step: 0.1,  decimals: 2 },
  fsp3:       { title: 'Fraction sp3', min: 0, max: 1, step: 0.01, decimals: 2, clamp:[0,1] },
  HBD:        { title: 'HBD',        step: 1,    decimals: 0 },
  HBA:        { title: 'HBA',        step: 1,    decimals: 0 },
};
let analogsFilters = {};      // { key: {min, max} }
// Substructure filter state (UI-only; results still come from DB via API)
let analogsSubstructureActive = false;
let analogsSubstructureSmiles = '';
let analogsPinnedOriginalRow = null;   // normalized original row from last standard search
// Base analogs dataset cache (for current analogsCtx.smiles)
let analogsBaseKey = '';
let analogsBaseData = null; // { total:number, rows:[normalized rows excluding original] }
// Substructure hits cache (normalized rows excluding original)
let analogsSubHits = null;
let hdrMenuColKey = null;     // which header we right-clicked
let lastMenuXY = { x: 0, y: 0 }; // screen coords for popover placement

// State for last fetched page
let analogsTotal = 0;
let analogsPageData = [];   // includes original at index 0 (we freeze it)

// Fetch page from API and render
async function fetchAnalogsPage(page) {
  try{
    if (window.MD_AUTH && typeof window.MD_AUTH.hasDbAccess === 'function' && !window.MD_AUTH.hasDbAccess()){
      try{ showInfoToast("Analogs are disabled in the guest mode."); }catch(_){ }
      return;
    }
  }catch(_){ }
  if (!analogsCtx) return;
  if (!(await checkServer(true))) {
    try{ showInfoToast("Local API is not running. Please start moldes_api_server.py; the status will update automatically."); }catch(_){ }
    return;
  }
  try {
    const keyNow = String(analogsCtx.smiles || "");
    // Reuse cached full library if present for this query (still show brief status)
    if (analogsMode === 'library' && analogsLibraryCache && analogsLibraryCacheKey === keyNow){
      if (analogsStatus){
        analogsStatus.innerHTML = 'Loading the full amino acids database<span class="dots"><span>.</span><span>.</span><span>.</span></span>';
      }
      analogsTotal = Number(analogsLibraryCache.total || 0);
      analogsPage = 1;
      analogsPageData = (analogsLibraryCache.pageData || []).slice();
      // Yield to allow the status to paint before heavy DOM work
      await new Promise(requestAnimationFrame);
      renderAnalogsTable();
      if (analogsStatus) analogsStatus.textContent = '';
      return;
    }
    // Show status while fetching
    if (analogsStatus){
      const msg = (analogsMode === 'library') ? 'Loading the full amino acids database' : 'Loading the analogs database';
      analogsStatus.innerHTML = `${msg}<span class="dots"><span>.</span><span>.</span><span>.</span></span>`;
    }
    const url = (analogsMode === 'library') ? (API + "/analogs/library") : (API + "/analogs/search");
    const resp = await fetch(url, {
      method: "POST",
      headers: {"Content-Type":"application/json"},
      body: JSON.stringify({ smiles: analogsCtx.smiles || "", page, per_page: analogsPerPage, ..._svgLabelPayload() })
    });

  if (!resp.ok) {
    const t = await resp.text().catch(() => '');
    showErrorModal('Analogs search failed', t || `HTTP ${resp.status}`);
    return;
  }
    const data = await resp.json();

    analogsTotal = Number(data.total || 0);
    const original = data.original || {};
    const hits = Array.isArray(data.hits) ? data.hits : [];
    analogsPage = Number(data.page || page);
    if (analogsMode === 'library'){
      _libCacheMtime = Number(data.db_mtime || 0) || 0;
    }

    analogsCount.textContent = `${analogsTotal} total hits`;

    // Normalize rows to uniform shape
    const normalizedOriginal = normalizeAnalogRow(original, /*isOriginal=*/true);
    const normalizedHits = hits.map(h => normalizeAnalogRow(h, false));
    analogsPageData = [ normalizedOriginal, ...normalizedHits ];

    // Remember the pinned original from a standard analogs search (not library, not substructure)
    if (analogsMode === 'analogs' && !analogsSubstructureActive) {
      analogsPinnedOriginalRow = normalizedOriginal;
      // Update base analogs cache for current key
      try{
        analogsBaseKey = String(analogsCtx.smiles || '');
        analogsBaseData = { total: analogsTotal, rows: normalizedHits };
      }catch(_){ }
    }

    renderAnalogsTable();

    // Cache the full library result for this query so toggling back is instant
    if (analogsMode === 'library'){
      analogsLibraryCacheKey = keyNow;
      analogsLibraryCache = { total: analogsTotal, pageData: analogsPageData.slice(), db_mtime: _libCacheMtime };
    }
    if (analogsStatus) analogsStatus.textContent = '';
  } catch (e) {
    console.error(e);
    try{ showInfoToast("Analogs search failed due to network/server error."); }catch(_){ }
    if (analogsStatus) analogsStatus.textContent = '';
  }
}


function normalizeAnalogRow(src, isOriginal) {
  const p = (src.props || {});
  return {
    _original: !!isOriginal,
    id: (src.id ?? '').toString(),
    smiles: (src.smiles || '').toString(),
    svg: (src.svg || ''),
    similarity: Number(src.similarity ?? (isOriginal ? 1.0 : 0)) || 0,
    MW: numOrNull(p.MW),
    TPSA: numOrNull(p.TPSA),
    logP: numOrNull(p.logP),
    fsp3: numOrNull(p.fsp3),
    HBD: intOrNull(p.HBD),
    HBA: intOrNull(p.HBA),
    boc: Array.isArray(src.boc) ? src.boc.slice() : [],
    fmoc: Array.isArray(src.fmoc) ? src.fmoc.slice() : [],
  };
}
function numOrNull(x){ const n = Number(x); return Number.isFinite(n) ? n : null; }
function intOrNull(x){ const n = Number(x); return Number.isInteger(n) ? n : (Number.isFinite(n)? Math.round(n): null); }

// Render table header + body
function renderAnalogsTable() {
  // Header
  analogsThead.innerHTML = '';
  const trh = document.createElement('tr');
  ANALOG_COLS.forEach(col => {
    const th = document.createElement('th');
    th.textContent = col.title;
    // Allow browser to auto-size columns; do not force widths here

    // left-click: sort
    th.onclick = () => {
      if (analogsSort.key === col.key) analogsSort.asc = !analogsSort.asc;
      else { analogsSort.key = col.key; analogsSort.asc = true; }
      renderAnalogsBody();
      Array.from(analogsThead.querySelectorAll('th')).forEach(x => x.classList.remove('sort-asc','sort-desc'));
      th.classList.add(analogsSort.asc ? 'sort-asc':'sort-desc');
    };

    // right-click: header menu (numeric columns only)
    if (col.numeric) {
      th.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        hdrMenuColKey = col.key;
        lastMenuXY = { x: ev.clientX, y: ev.clientY };
        openHdrMenu(ev.clientX, ev.clientY);
      });
    } else if (col.key === 'struct') {
      // Structure column: offer Substructure Search
      th.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        hdrMenuColKey = col.key;
        lastMenuXY = { x: ev.clientX, y: ev.clientY };
        openHdrMenu(ev.clientX, ev.clientY);
      });
    }
    trh.appendChild(th);
  });
  analogsThead.appendChild(trh);
  // Measure header height for sticky offset and apply once per render
  requestAnimationFrame(() => updateAnalogsStickyOffset());

  // Ensure column widths are stable to avoid visual jumps
  requestAnimationFrame(() => ensureAnalogsColgroup(/*measureIfMissing=*/true));

  renderAnalogsBody();
}

function openHdrMenu(x, y){
  // Toggle items based on the column we right-clicked
  try{
    if (hdrMenuColKey === 'struct'){
      if (hdrMenuRangeBtn) hdrMenuRangeBtn.style.display = 'none';
      if (hdrMenuSubBtn)   hdrMenuSubBtn.style.display = 'block';
    } else if (FILTER_CFG[hdrMenuColKey]){
      if (hdrMenuRangeBtn) hdrMenuRangeBtn.style.display = 'block';
      if (hdrMenuSubBtn)   hdrMenuSubBtn.style.display = 'none';
    } else {
      if (hdrMenuRangeBtn) hdrMenuRangeBtn.style.display = 'none';
      if (hdrMenuSubBtn)   hdrMenuSubBtn.style.display = 'none';
    }
  }catch(_){ }

  const pad = 6, vw = window.innerWidth, vh = window.innerHeight, W = 220, H = 88;
  hdrMenuEl.style.left = Math.min(x, vw - W - pad) + 'px';
  hdrMenuEl.style.top  = Math.min(y, vh - H - pad) + 'px';
  hdrMenuEl.style.display = 'block';
  try{
    const focusBtn = (hdrMenuColKey === 'struct') ? hdrMenuSubBtn : hdrMenuRangeBtn;
    focusBtn && focusBtn.focus();
  }catch(_){ }
}
function closeHdrMenu(){ hdrMenuEl.style.display = 'none'; }
document.addEventListener('click', (e)=>{ if (hdrMenuEl.style.display==='block' && !hdrMenuEl.contains(e.target)) closeHdrMenu(); });
document.addEventListener('keydown', (e)=>{ if (e.key==='Escape') closeHdrMenu(); });

// Menu action  open slider
hdrMenuRangeBtn.onclick = () => {
  if (!hdrMenuColKey) return;
  // Guard: only allow numeric columns (present in FILTER_CFG)
  if (!FILTER_CFG[hdrMenuColKey]) { closeHdrMenu(); return; }
  closeHdrMenu();
  openRangePopover(hdrMenuColKey, lastMenuXY.x, lastMenuXY.y);
};

// Menu action  substructure search (Structure column only)
if (hdrMenuSubBtn){
  hdrMenuSubBtn.onclick = async () => {
    closeHdrMenu();
    try{
      if (hdrMenuColKey !== 'struct') return;
      if (!analogsCtx) { try{ showInfoToast('Open the analogs table first.'); }catch(_){ } return; }
      await openSubstructureEditor();
    }catch(_){ }
  };
}

// ---- Substructure search helpers ----
async function openSubstructureEditor(){
  // Start a lightweight editor session using the existing modal and Ketcher iframe
  try{
    const titleEl = document.getElementById('editorTitle'); if (titleEl) titleEl.textContent = 'Substructure Search';
    const subtitle = document.getElementById('editorSubtitle');
    if (subtitle){
      subtitle.textContent = 'Draw a query pattern';
      subtitle.style.display = '';
    }
  }catch(_){ }
  // Minimal editCtx used only to route Done handler
  editCtx = { mode: 'substructure', sessionId: newEditorSession() };
  try{ const warn = document.getElementById('editorWarn'); if (warn) warn.style.display = 'none'; }catch(_){ }
  try{ const fb = document.getElementById('fallbackSmiles'); if (fb) fb.value=''; }catch(_){ }
  editorModal.style.display = 'flex';
  lockScroll(true);
  try{ await resetKetcherCanvas(300); }catch(_){ }
}

async function runSubstructureFilter(patternSmiles){
  const s = String(patternSmiles || '').trim();
  if (!s) return;
  if (!(await checkServer(true))) {
    try{ showInfoToast('Local API is not running. Please start moldes_api_server.py.'); }catch(_){ }
    return;
  }
  try{
    if (analogsStatus){
      analogsStatus.innerHTML = 'Substructure: searching<span class="dots"><span>.</span><span>.</span><span>.</span></span>';
    }
  }catch(_){ }
  try{
    // Preserve current original row if available
    if (!analogsPinnedOriginalRow && Array.isArray(analogsPageData) && analogsPageData.length > 0 && analogsPageData[0]._original){
      analogsPinnedOriginalRow = analogsPageData[0];
    }
    const resp = await fetch(API + '/analogs/search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ smiles: s, page: 1, per_page: analogsPerPage, ..._svgLabelPayload() })
    });
    if (!resp.ok){
      const t = await resp.text().catch(()=> '');
      showErrorModal('Substructure search failed', t || `HTTP ${resp.status}`);
      return;
    }
    const data = await resp.json();
    const hits = Array.isArray(data.hits) ? data.hits : [];
    analogsSubHits = hits.map(h => normalizeAnalogRow(h, false));
    analogsSubstructureActive = true;
    analogsSubstructureSmiles = s;
    await rebuildAnalogsDataForCurrentMode();
    renderAnalogsTable();
    updateFilterChips();
  } finally {
    try{ if (analogsStatus) analogsStatus.textContent=''; }catch(_){ }
  }
}

async function ensureBaseAnalogsLoaded(){
  const keyNow = String(analogsCtx && analogsCtx.smiles || '');
  if (analogsBaseData && analogsBaseKey === keyNow) return;
  // Fetch analogs for the current row context
  try{
    const resp = await fetch(API + '/analogs/search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ smiles: keyNow, page: 1, per_page: analogsPerPage, ..._svgLabelPayload() })
    });
    if (!resp.ok){ return; }
    const data = await resp.json();
    const hits = Array.isArray(data.hits) ? data.hits : [];
    analogsBaseKey = keyNow;
    analogsBaseData = { total: Number(data.total || hits.length || 0), rows: hits.map(h => normalizeAnalogRow(h, false)) };
    // Update pinned original if missing
    if (!analogsPinnedOriginalRow){
      const normalizedOriginal = normalizeAnalogRow((data.original || {}), /*isOriginal=*/true);
      analogsPinnedOriginalRow = normalizedOriginal;
    }
  }catch(_){ }
}

async function rebuildAnalogsDataForCurrentMode(){
  // Decide head (pinned original) first
  const head = analogsPinnedOriginalRow || (analogsPageData && analogsPageData[0] && analogsPageData[0]._original ? analogsPageData[0] : null);
  const pinned = head ? head : null;
  const smiHead = (pinned && pinned.smiles) ? String(pinned.smiles) : '';

  if (analogsMode === 'analogs'){
    await ensureBaseAnalogsLoaded();
    const baseRows = (analogsBaseData && Array.isArray(analogsBaseData.rows)) ? analogsBaseData.rows : [];
    const subSet = new Set((analogsSubHits || []).map(r => String(r.smiles || '')));
    const inter = baseRows.filter(r => subSet.has(String(r.smiles || '')) && String(r.smiles||'') !== smiHead);
    analogsPageData = pinned ? [pinned, ...inter] : inter.slice();
    analogsTotal = inter.length;
  } else {
    // library mode: show all substructure hits (exclude duplicate of head)
    const libRows = (analogsSubHits || []).filter(r => String(r.smiles||'') !== smiHead);
    analogsPageData = pinned ? [pinned, ...libRows] : libRows.slice();
    analogsTotal = libRows.length;
  }
}

function clearSubstructureFilter(){
  const was = analogsSubstructureActive;
  analogsSubstructureActive = false;
  analogsSubstructureSmiles = '';
  try{ const btn = document.getElementById('btnAnalogsToggle'); if (btn){ btn.disabled = false; btn.removeAttribute('title'); } }catch(_){ }
  updateFilterChips();
  renderAnalogsBody();
  if (was) { try{ fetchAnalogsPage(1); }catch(_){ } }
}