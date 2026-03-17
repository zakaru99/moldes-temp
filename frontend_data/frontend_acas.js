// MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// --- Structure ID resolution (smiles.cgi via POST /acas/match) ---
// Non-blocking, concurrency-limited, and batch-aware.
// IMPORTANT: we only look up when SMILES changes to avoid redundant calls.

const SMILES_CGI_UNAVAILABLE_TEXT = 'Could not look up a Structure ID, smiles.cgi is not available';
const SMILES_CGI_LOGIN_FAILED_TEXT = 'smiles.cgi login failed';

// Virtual ID logic is intentionally on hold until a dedicated Virtual ID DB is integrated.
// Keep the code paths in place for future re-enable, but do not generate/clear Virtual IDs now.
const MD_VIRTUAL_ID_ENABLED = false;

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

function _uniqNonEmptyStrings(xs){
  const out = [];
  const seen = new Set();
  (Array.isArray(xs) ? xs : []).forEach(x => {
    const t = (x == null) ? '' : String(x).trim();
    if (!t) return;
    if (seen.has(t)) return;
    seen.add(t);
    out.push(t);
  });
  return out;
}

function _extractStructureIds(matchesOrIds){
  if (!Array.isArray(matchesOrIds)) return [];
  function splitTokens(v){
    const s = (v == null) ? '' : String(v).trim();
    if (!s) return [];
    return s.split(/[,\s;]+/).map(t => t.trim()).filter(Boolean);
  }
  const parts = [];
  matchesOrIds.forEach(m => {
    if (typeof m === 'string'){
      parts.push(...splitTokens(m));
      return;
    }
    if (m && typeof m === 'object'){
      parts.push(...splitTokens(m.structure_id || m.id || ''));
      return;
    }
  });
  return _uniqNonEmptyStrings(parts);
}

// Concurrency and render coalescing
let _acasQueue = new Set(); // Set<rowRef>
let _acasInFlight = 0;
let _acasInFlightRows = new Set(); // Set<rowRef>

// Strict concurrency cap for background Structure ID lookup.
// Keep conservative defaults to avoid overwhelming smiles.cgi.
const _ACAS_CONC = Math.max(1, Number(window.STRUCTURE_ID_CONCURRENCY || 1) || 1);
const _ACAS_BATCH_MAX = Math.max(1, Number(window.STRUCTURE_ID_BATCH_MAX || 50) || 50);
let _acasRenderScheduled = false;
let _acasHold = 0; // >0 when higher-priority tasks (e.g., Break Down) are running
let _acasControllers = new Set(); // Set<AbortController>
let _acasNeedsRender = false; // accumulate UI changes during holds
let _acasReqSeq = 0;
let _acasRetry = new Map(); // Map<rowRef, { nextMs:number }>

function _acasScheduleRender(){
  _acasNeedsRender = true;
  if (_acasRenderScheduled || _acasHold > 0) return; // defer until hold released
  _acasRenderScheduled = true;
  setTimeout(() => {
    _acasRenderScheduled = false;
    _acasNeedsRender = false;
    try{ render(); }catch(_){ }
  }, 0);
}

function _acasAbortAll(){
  try{
    for (const ctrl of _acasControllers){
      try{ ctrl.abort(); }catch(_){ }
    }
  }catch(_){ }
}

function _acasPlanPoll(rowRef, baseMs = 1000){
  try{
    const row = rowRef;
    if (!row) return;
    const now = Date.now();
    const st0 = _acasRetry.get(row) || { nextMs: Math.max(250, Number(baseMs) || 1000) };
    const delay = Math.max(250, st0.nextMs || 1000);
    const next = Math.min(30000, Math.floor(delay * 1.7 + 200));
    _acasRetry.set(row, { nextMs: next });
    setTimeout(() => {
      try{
        const loc = (typeof _findTabAndIndexForRow === 'function') ? _findTabAndIndexForRow(row) : null;
        if (!loc) { _acasRetry.delete(row); return; }
        const smi = (row.smiles || '').trim();
        if (!smi) { _acasRetry.delete(row); return; }
        if (!row._idPending) return;
        if (_acasQueue.has(row) || _acasInFlightRows.has(row)) return;
        _acasQueue.add(row);
        _acasPump();
      }catch(_){ }
    }, delay);
  }catch(_){ }
}

function _acasClearPoll(rowRef){
  try{ _acasRetry.delete(rowRef); }catch(_){ }
}

function _applyStructureIdResult(rowRef, smilesUsed, result){
  try{
    const loc = (typeof _findTabAndIndexForRow === 'function') ? _findTabAndIndexForRow(rowRef) : null;
    if (!loc) return { applied:false, changed:false, stale:true, tabId:null };
    const tab = loc.tab;
    const idx = loc.idx;
    const tabId = (tab && tab.id != null) ? Number(tab.id) : null;
    if (!tab || !Array.isArray(tab.rows) || idx < 0) return { applied:false, changed:false, stale:true, tabId };
    const row = tab.rows[idx];

    const currentSmiles = (row.smiles || '').trim();
    if (!currentSmiles || currentSmiles !== String(smilesUsed || '').trim()){
      // SMILES changed while request was in flight; do not apply stale results.
      return { applied:false, changed:false, stale:true, tabId };
    }

    const pending = !!(result && result.pending);
    const unavailable = !!(result && result.unavailable);
    const authFailed = !!(result && (result.auth_failed || result.authFailed));

    // Pending: keep the row pending and poll again with backoff. Never convert
    // timeouts/slow responses into "unavailable".
    if (pending){
      const wasPending = !!row._idPending;
      const hadMsg = !!(row._sidComment || '').trim();
      if (hadMsg) row._sidComment = '';
      row._idPending = true;
      row._sidLastSmiles = currentSmiles;
      if (!wasPending || hadMsg){
        try{
          if (typeof bumpRowsEpochForTabId === 'function') bumpRowsEpochForTabId(tabId);
          else bumpRowsEpoch();
        }catch(_){ }
        return { applied:true, changed:true, stale:false, pending:true, tabId };
      }
      return { applied:true, changed:false, stale:false, pending:true, tabId };
    }

    const ids = _extractStructureIds((result && (result.structure_ids || result.matches)) || []);
    let msg = '';
    if (unavailable){
      msg = (result && result.message) ? String(result.message) : SMILES_CGI_UNAVAILABLE_TEXT;
    } else if (authFailed){
      msg = (result && result.message) ? String(result.message) : SMILES_CGI_LOGIN_FAILED_TEXT;
    }

    row._structureIds = ids;
    row.id = ids.length ? ids[0] : '';
    row._sidComment = msg;
    row._idPending = false;
    row._sidLastSmiles = currentSmiles;

    // Completed: clear polling backoff state.
    _acasClearPoll(row);

    if (MD_VIRTUAL_ID_ENABLED){
      if (ids.length){
        try{ if (row.virtualId) delete row.virtualId; }catch(_){ row.virtualId = ''; }
      } else {
        // No match OR definitive failure: ensure Virtual ID is assigned.
        if (!row.virtualId) row.virtualId = nextVirtualId();
      }
    }

    try{
      if (typeof bumpRowsEpochForTabId === 'function') bumpRowsEpochForTabId(tabId);
      else bumpRowsEpoch();
    }catch(_){ }

    // If the user added well-data columns (id:/reg:), refresh them now that Structure IDs changed.
    try{
      if (window.WellData && typeof window.WellData.scheduleForRows === 'function'){
        // Tab-aware: WellData resolves keys per owning tab.
        window.WellData.scheduleForRows([row]);
      }
    }catch(_){ }

    // Refresh CMG inventory columns (calibr_location.cgi) if present.
    try{
      if (window.InventoryData && typeof window.InventoryData.scheduleForRows === 'function'){
        // Tab-aware: InventoryData resolves keys per owning tab.
        window.InventoryData.scheduleForRows([row]);
      }
    }catch(_){ }

    // Refresh any visible assay columns now that Structure IDs changed.
    try{
      if (window.AssayData && typeof window.AssayData.scheduleForRows === 'function'){
        // Tab-aware: schedule only the owning tab's assay:* columns.
        const cols = (tab && Array.isArray(tab.customCols)) ? tab.customCols : [];
        const keys = cols
          .map(c => c && c.key)
          .filter(k => (typeof k === 'string') && k.startsWith('assay:') && k !== 'assay:available');
        if (keys && keys.length) window.AssayData.scheduleForRows([row], keys);
      }
    }catch(_){ }

    // Refresh the special "Available assays" selector column if present in this tab.
    try{
      if (window.AvailableAssaysData && typeof window.AvailableAssaysData.scheduleForRows === 'function'){
        const cols = (tab && Array.isArray(tab.customCols)) ? tab.customCols : [];
        const hasAvail = cols.some(c => c && c.key === 'assay:available');
        if (hasAvail) window.AvailableAssaysData.scheduleForRows([row]);
      }
    }catch(_){ }
    return { applied:true, changed:true, stale:false, pending:false, tabId };
  }catch(_){
    return { applied:false, changed:false, stale:false, tabId:null };
  }
}

async function _acasCallBatch(rows){
  const batch = Array.isArray(rows) ? rows.slice() : [];
  if (!batch.length) return;

  const tokenToRow = new Map(); // token -> { row, smiles }
  const payload = [];
  for (const row of batch){
    try{
      const loc = (typeof _findTabAndIndexForRow === 'function') ? _findTabAndIndexForRow(row) : null;
      if (!loc) continue;
      const smi = (row && row.smiles) ? String(row.smiles).trim() : '';
      if (!smi){
        // Blank SMILES: clear pending but do not assign Virtual ID.
        try{ row._idPending = false; }catch(_){ }
        continue;
      }

      // Skip redundant lookups (SMILES unchanged since last completion).
      const last = (row && row._sidLastSmiles) ? String(row._sidLastSmiles).trim() : '';
      if (last && last === smi && !row._idPending) continue;

      // Generate a stable token for this request/row pairing.
      _acasReqSeq = (_acasReqSeq + 1) >>> 0;
      const token = 'r' + String(_acasReqSeq);
      tokenToRow.set(token, { row, smiles: smi });
      payload.push({ id: token, smiles: smi });
    }catch(_){ }
  }
  if (!payload.length) return;

  const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  if (ctrl) _acasControllers.add(ctrl);

  let changedActive = false;
  try{
	    const resp = await fetch(API + "/acas/match", {
	      method: 'POST',
	      headers: { 'Content-Type':'application/json' },
	      body: JSON.stringify({ rows: payload }),
	      signal: ctrl ? ctrl.signal : undefined
	    });
	    if (!resp.ok){
	      // Auth/session issues: stop polling and let the global auth handler show the modal.
	      if (resp.status === 401 || resp.status === 403){
	        for (const [_token, info] of tokenToRow.entries()){
	          const row = info && info.row;
	          _acasInFlightRows.delete(row);
	          try{ if (row) row._idPending = false; }catch(_){ }
	          try{ _acasClearPoll(row); }catch(_){ }
	        }
	        return;
	      }
	      throw new Error('HTTP ' + resp.status);
	    }

    const j = await resp.json().catch(() => null);
    const items = (j && Array.isArray(j.items)) ? j.items : [];
    const byId = new Map();
    items.forEach(it => {
      try{ byId.set(String(it && it.id), it); }catch(_){}
    });

    for (const [token, info] of tokenToRow.entries()){
      const row = info && info.row;
      const smi = info && info.smiles;
      const it = byId.has(token) ? byId.get(token) : null;
      // If the sidecar did not return an item for this token, keep it pending.
      const res = it || { pending: true };
      const r = _applyStructureIdResult(row, smi, res);
      try{
        const tabId = (r && r.tabId != null) ? Number(r.tabId) : null;
        if (r && r.changed && tabId != null && tabId === activeTabId) changedActive = true;
      }catch(_){ }
      _acasInFlightRows.delete(row);
      if (res && res.pending){
        // Poll again with backoff until the sidecar cache is filled.
        _acasPlanPoll(row, 1000);
      }
      if (r.stale){
        // Row changed while this batch was in flight; reschedule for its current SMILES.
        try{
          const loc = (typeof _findTabAndIndexForRow === 'function') ? _findTabAndIndexForRow(row) : null;
          if (loc && row && (row.smiles || '').trim()){
            row._idPending = true;
            _acasQueue.add(row);
          }
        }catch(_){ }
      }
    }
  }catch(e){
    const name = (e && e.name) ? String(e.name) : '';
    const msg = (e && e.message) ? String(e.message) : '';
    const aborted = /Abort/i.test(name) || /aborted/i.test(msg);

    for (const [_token, info] of tokenToRow.entries()){
      const row = info && info.row;
      const smi = info && info.smiles;
      _acasInFlightRows.delete(row);
      try{
        const loc = (typeof _findTabAndIndexForRow === 'function') ? _findTabAndIndexForRow(row) : null;
        if (!loc || !row) continue;
        if (aborted){
          row._idPending = true;
          _acasQueue.add(row);
        } else {
          // Local API/server busy: keep pending and poll again (do not surface as smiles.cgi unavailable).
          const currentSmiles = (row.smiles || '').trim();
          if (!currentSmiles || currentSmiles !== String(smi || '').trim()) continue;
          try{ row._idPending = true; }catch(_){ }
          _acasPlanPoll(row, 1500);
        }
      }catch(_){ }
    }
  }finally{
    // Ensure we never leak "in-flight" markers for rows that were skipped (blank/missing)
    // or for any unexpected early-return paths.
    try{ batch.forEach(r => _acasInFlightRows.delete(r)); }catch(_){ }
    if (ctrl) _acasControllers.delete(ctrl);
    if (changedActive) _acasScheduleRender();
  }
}

function _acasPump(){
  try{
    // Do not pause Structure ID lookup during other operations; it must continue
    // in parallel even while annotation/SVG work is running.
    while (_acasInFlight < _ACAS_CONC && _acasQueue.size > 0){
      const batch = [];
      for (const row of _acasQueue){
        batch.push(row);
        if (batch.length >= _ACAS_BATCH_MAX) break;
      }
      if (!batch.length) break;
      batch.forEach(r => { _acasQueue.delete(r); _acasInFlightRows.add(r); });

      _acasInFlight++;
      setTimeout(async () => {
        try{ await _acasCallBatch(batch); } finally { _acasInFlight--; _acasPump(); }
      }, 0);
    }
  }catch(_){ /* best effort */ }
}

// Global resolver (accepts row objects or indices). Non-blocking/background.
async function updateAcasForRows(targets){
  if (!_mdHasDbAccess()) return;
  if (!Array.isArray(targets) || !targets.length) return;
  const uniq = new Set();
  for (const t of targets){
    try{
      const row = (typeof t === 'number') ? state.rows[t] : t;
      if (!row || uniq.has(row)) continue;
      const smi = (row.smiles || '').trim();
      if (!smi) continue;

      // Skip if already queued or in-flight.
      if (_acasQueue.has(row) || _acasInFlightRows.has(row)) continue;

      // Skip if we've already completed lookup for this exact SMILES.
      const last = (row._sidLastSmiles || '').trim();
      if (last && last === smi && !row._idPending) continue;

      // If SMILES changed since last completion, clear prior Structure ID display.
      if (last && last !== smi){
        try{ row._structureIds = []; }catch(_){ }
        try{ row.id = ''; }catch(_){ }
        try{ row._sidComment = ''; }catch(_){ }
        // Clear stale assay values (they depend on Structure ID).
        try{
          if (row.meta && typeof row.meta === 'object'){
            Object.keys(row.meta).forEach(k => { if (String(k || '').startsWith('assay:')) delete row.meta[k]; });
            try{ if (Object.keys(row.meta).length === 0) delete row.meta; }catch(_){ }
          }
        }catch(_){ }
        try{ if (row._assayPending) delete row._assayPending; }catch(_){ }
      }
      // Migration: drop old ACAS comment field if present.
      try{ if (row._acasComment) delete row._acasComment; }catch(_){ row._acasComment = ''; }

      row._idPending = true;
      uniq.add(row);
    }catch(_){ }
  }
  if (!uniq.size) return;
  for (const r of uniq) _acasQueue.add(r);
  _acasPump();
}

function _acasSchedule(targets){
  if (!_mdHasDbAccess()) return;
  if (!Array.isArray(targets) || !targets.length) return;
  try{
    const runner = () => updateAcasForRows(targets);
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => runner(), { timeout: 500 });
    else setTimeout(runner, 30);
  }catch(_){ /*noop*/ }
}

// Session-only custom numeric columns created from paste (Column 1, Column 2, )
state.customCols = state.customCols || [];  // [{ key:'meta:1', name:'Column 1' }, ]

// Frozen column state (session-only). Keep selection column always frozen.
state.frozenCols = state.frozenCols || new Set(['sel']);