// MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// Track server status so other lock states can layer on top.
let _serverOnline = false;
const _HEALTH_POLL_MS = 5000;
const _HEALTH_TIMEOUT_MS = 2500;
let _healthPromise = null;
let _healthLastError = null;

function setOnline(isOn){
  const wasOn = !!_serverOnline;
  const nextOn = !!isOn;
  apiStatus.textContent = isOn ? "Live" : "Offline";
  apiStatus.classList.toggle('ok',  isOn);
  apiStatus.classList.toggle('bad', !isOn);
  _serverOnline = nextOn;
  applyGlobalActionLocks();
  // Notify listeners only on transitions (avoids per-poll churn).
  try{
    if (wasOn !== nextOn){
      document.dispatchEvent(new CustomEvent('md:server-online-changed', { detail: { online: nextOn } }));
    }
  }catch(_){ }
}

async function _checkServerOnce(){
  try{
    const controller = (typeof AbortController === 'function') ? new AbortController() : null;
    const fetchTask = fetch(API + "/health", {
      method: "GET",
      cache: "no-store",
      signal: controller ? controller.signal : undefined,
    }).then(
      (r) => ({ type: "response", response: r }),
      (e) => ({ type: "error", error: e })
    );

    let timeoutId = null;
    const timeoutTask = new Promise((resolve) => {
      timeoutId = setTimeout(() => resolve({ type: "timeout" }), _HEALTH_TIMEOUT_MS);
    });

    const result = await Promise.race([fetchTask, timeoutTask]);
    if (timeoutId != null) clearTimeout(timeoutId);

    if (!result || result.type === "timeout"){
      try{ if (controller) controller.abort(); }catch(_){ }
      _healthLastError = new Error("health timeout");
      setOnline(false);
      return false;
    }

    if (result.type === "error"){
      _healthLastError = result.error;
      setOnline(false);
      return false;
    }

    const r = result.response;
    if (!r || !r.ok) throw new Error("status " + (r ? r.status : "unknown"));
    _healthLastError = null;
    setOnline(true);
    return true;
  }catch(e){
    _healthLastError = e;
    setOnline(false);
    return false;
  }
}

async function checkServer(silent=false){
  const p = _healthPromise || (_healthPromise = _checkServerOnce());
  const ok = await p;
  if (_healthPromise === p) _healthPromise = null;
  if (!ok && !silent && _healthLastError) console.warn(_healthLastError);
  return ok;
}

// run once and then every 5s
checkServer();
setInterval(()=>checkServer(true), _HEALTH_POLL_MS);

// ===== Global action locks (imports, long operations) =====
const MD_LOCKS = window.MD_LOCKS || (window.MD_LOCKS = { import: { busy:false, token:0, tabId:null, reason:'' } });

function applyGlobalActionLocks(){
  // Break Down button depends on server availability and must be disabled during imports.
  try{
    if (typeof btnBreak !== 'undefined' && btnBreak){
      btnBreak.disabled = !_serverOnline || !!(MD_LOCKS.import && MD_LOCKS.import.busy);
    }
  }catch(_){ }

  // Disable add-row entry points during import to avoid concurrent mutations.
  try{
    const on = !!(MD_LOCKS.import && MD_LOCKS.import.busy);
    const ids = ['btnPasteRows', 'btnDrawAddRow', 'btnImport', 'btnExport'];
    for (const id of ids){
      const el = document.getElementById(id);
      if (!el) continue;
      // Allow Export while importing (does not mutate state), but keep Import disabled.
      if (id === 'btnExport') { el.disabled = false; continue; }
      el.disabled = on;
    }
  }catch(_){ }

  // Export pane: disable the actual export action button during import.
  try{
    if (window.ExportPane && typeof window.ExportPane.updateLockUi === 'function'){
      window.ExportPane.updateLockUi();
    }
  }catch(_){ }
}

function beginImportLock(opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const info = MD_LOCKS.import || (MD_LOCKS.import = { busy:false, token:0, tabId:null, reason:'' });
  info.busy = true;
  info.token = ((info.token || 0) + 1) >>> 0;
  info.tabId = (o.tabId != null) ? Number(o.tabId) : (activeTabId != null ? Number(activeTabId) : null);
  info.reason = String(o.reason || 'Import in progress');
  applyGlobalActionLocks();
  return info.token;
}

function endImportLock(token){
  const info = MD_LOCKS.import;
  if (!info) return;
  // Only the active token can unlock (guards against late async completions).
  if (token != null && token !== info.token) return;
  info.busy = false;
  info.tabId = null;
  info.reason = '';
  applyGlobalActionLocks();
}

function isImportLocked(){
  try{ return !!(MD_LOCKS.import && MD_LOCKS.import.busy); }catch(_){ return false; }
}

function getImportLockInfo(){
  const info = (MD_LOCKS && MD_LOCKS.import) ? MD_LOCKS.import : {};
  return { busy: !!info.busy, token: info.token || 0, tabId: info.tabId, reason: info.reason || '' };
}

window.ImportLock = { begin: beginImportLock, end: endImportLock, isActive: isImportLocked, info: getImportLockInfo };

const state = {
  rows: [],
  maxPos: 0,
  maxStaples: 0,
  frozenCols: new Set(['sel','structure','id:structure_id']),
  resFilters: {},
  rowFilters: [],
  _rowFilterSeq: 0,
  compoundSearchFilters: [],
  _compoundSearchFilterSeq: 0,
  masterOn: false,
  colWidths: {},
  colWidthsUser: new Set(),
  rowHeightPx: null,
  structIdLotView: false,
  colOrderFrozen: [],
  colOrderNormal: [],
};
// Perf: simple epoch to invalidate caches on any row data change
state._rowsEpoch = state._rowsEpoch || 0;
state._resUniqueCache = state._resUniqueCache || new Map(); // pos -> { epoch, items }
function bumpRowsEpoch(){
  return bumpRowsEpochForTabId(activeTabId);
}

function bumpRowsEpochForTabId(tabId){
  const id = Number(tabId);
  if (!Number.isFinite(id) || id <= 0) return null;

  let nextEpoch = null;
  try{
    const tab = _findTabById(id);
    if (tab){
      const cur = Number.isFinite(Number(tab._rowsEpoch)) ? Number(tab._rowsEpoch) : 0;
      nextEpoch = ((cur | 0) + 1) >>> 0;
      tab._rowsEpoch = nextEpoch;
      // Keep the active state's epoch in sync for cache invalidation.
      if (id === activeTabId){
        state._rowsEpoch = nextEpoch;
      }
    } else if (id === activeTabId){
      // Best-effort fallback for early init / unexpected state.
      state._rowsEpoch = (state._rowsEpoch|0) + 1;
      nextEpoch = state._rowsEpoch;
    }
  }catch(_){ nextEpoch = null; }

  if (nextEpoch == null) return null;

  // Notify UI helpers that row data changed (e.g., Filter pane needs to refresh bounds).
  try{
    document.dispatchEvent(new CustomEvent('md:rows-epoch-bumped', { detail: { tabId: id, rowsEpoch: nextEpoch } }));
  }catch(_){ }
  return nextEpoch;
}

function bumpRowsEpochForRows(rows){
  const ids = new Set();
  try{
    for (const rowRef of (Array.isArray(rows) ? rows : [])){
      const loc = (typeof _findTabAndIndexForRow === 'function') ? _findTabAndIndexForRow(rowRef) : null;
      if (!loc || !loc.tab) continue;
      const id = Number(loc.tab.id);
      if (Number.isFinite(id) && id > 0) ids.add(id);
    }
  }catch(_){ }
  let activeTouched = false;
  try{
    for (const id of ids){
      bumpRowsEpochForTabId(id);
      if (id === activeTabId) activeTouched = true;
    }
  }catch(_){ }
  return { tabIds: ids, activeTouched };
}

// Session-scoped virtual id counter + one-shot placement control
state._virtualCounter = state._virtualCounter || 0;    // starts from 0 -> first Virtual ID will be V0000001
let suppressSortOnce = false;                // if true, skip sorting once (to show virtual under parent)
let sortEpoch = 0;                           // increments on every sort change

function nextVirtualId(){
  // 1-based sequential virtual ID: V + 7 digits
  state._virtualCounter += 1;
  const n = state._virtualCounter;
  return `V${String(n).padStart(7, '0')}`;
}

function deepClone(x){
  try { return (typeof structuredClone === 'function') ? structuredClone(x) : JSON.parse(JSON.stringify(x)); }
  catch(_) { return JSON.parse(JSON.stringify(x)); }
}