// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ===== CAS SciFinder Info (on-demand) =====
// Adds Registration Info column:
// - reg:cas_scifinder_info -> per-row "Request" button, then shows SciFinder links.
//
// Backend: POST /cas/scifinder { smiles } -> { status, normalized_smiles, hits:[{similarity_score, scifinder_link}] }
//
// Design goals:
// - Safe for CAS servers: the backend enforces throttling + caching.
// - UX: per-row Request/Retry, no auto-fetch.
// - Security: links are rendered by the grid renderer via DOM APIs (no innerHTML).

window.CasSciFinderData = (function(){
  const KEY = 'reg:cas_scifinder_info';
  const MAX_CONC = Math.max(1, Number(window.CAS_SCI_UI_MAX_CONC || 1) || 1);
  const DELAY_MS = Math.max(0, Number(window.CAS_SCI_UI_DELAY_MS || 25) || 25);

  let _timer = null;
  let _active = 0;
  const _queue = [];
  const _queued = new Set(); // Set<rowRef>

  function _fmtSim(v){
    const n = Number(v);
    if (!Number.isFinite(n)) return '0.00';
    return n.toFixed(2);
  }

  function _buildMetaText(st){
    try{
      if (!st || typeof st !== 'object') return '';
      const status = (st.status == null) ? '' : String(st.status).trim();
      const hits = Array.isArray(st.hits) ? st.hits : [];

      if (status === 'exact'){
        return 'Exact match was found, more info is HERE';
      }
      if (status === 'similar'){
        if (!hits.length) return 'No match found';
        const lines = [];
        for (let i = 0; i < hits.length; i++){
          const h = hits[i] || {};
          lines.push('#' + String(i + 1) + ' analog (' + _fmtSim(h.similarity_score) + ' similarity), more info is HERE');
        }
        return lines.join('\n');
      }
      if (status === 'none'){
        return 'No match found';
      }
      if (status === 'error'){
        return 'CAS info request error';
      }
      return '';
    }catch(_){
      return '';
    }
  }

  function _syncMeta(row){
    if (!row) return;
    try{
      const st = (row._casSciFinder && typeof row._casSciFinder === 'object') ? row._casSciFinder : null;
      const txt = _buildMetaText(st);
      if (!row.meta || typeof row.meta !== 'object') row.meta = {};

      if (String(txt || '').trim()){
        row.meta[KEY] = txt;
      } else {
        try{ if (Object.prototype.hasOwnProperty.call(row.meta, KEY)) delete row.meta[KEY]; }catch(_){ row.meta[KEY] = ''; }
      }
    }catch(_){ }
  }

  function _autoWidenIfNeeded(row){
    try{
      const txt = (row && row.meta && Object.prototype.hasOwnProperty.call(row.meta, KEY)) ? String(row.meta[KEY] || '').trim() : '';
      if (!txt) return;
      if (window.MD_COL_SIZING && typeof window.MD_COL_SIZING.widenColumns === 'function'){
        window.MD_COL_SIZING.widenColumns([KEY], { rows:[row] });
      }
    }catch(_){ }
  }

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

  function _kickRender(){
    try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
  }

  function _setPending(row, on){
    if (!row) return;
    try{
      row._casPending = row._casPending || {};
      row._casPending[KEY] = !!on;
    }catch(_){ }
  }

  function _setState(row, next){
    if (!row) return;
    try{
      row._casSciFinder = next && (typeof next === 'object') ? next : null;
    }catch(_){ }
    try{ _syncMeta(row); }catch(_){ }
  }

  function requestRow(row){
    if (!row) return;
    if (!_mdHasDbAccess()) return;

    const smiles = String((row && row.smiles) ? row.smiles : '').trim();
    if (!smiles){
      // UI renders this as a disabled button; no network call needed.
      _setPending(row, false);
      _setState(row, { status:'invalid_smiles', input_smiles:'', normalized_smiles:'', hits:[], error:'Empty SMILES' });
      _kickRender();
      return;
    }

    // Mark pending immediately for responsive UI.
    _setPending(row, true);
    _setState(row, { status:'pending', input_smiles:smiles, normalized_smiles:'', hits:[], error:'' });

    try{
      row._casReqSeq = (row._casReqSeq|0) + 1;
    }catch(_){ }

    if (!_queued.has(row)){
      _queued.add(row);
      _queue.push(row);
    }
    if (_timer) clearTimeout(_timer);
    _timer = setTimeout(_pump, DELAY_MS);
    _kickRender();
  }

  async function _doOne(row){
    const seq = (row && (row._casReqSeq|0)) || 0;
    const smiles = String((row && row.smiles) ? row.smiles : '').trim();
    if (!smiles){
      _setPending(row, false);
      _setState(row, { status:'invalid_smiles', input_smiles:'', normalized_smiles:'', hits:[], error:'Empty SMILES' });
      return;
    }

    try{
      const resp = await fetch(API + '/cas/scifinder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ smiles })
      });
      const data = await resp.json().catch(() => ({}));
      // Ignore stale responses if the user clicked again or changed the row.
      try{ if (((row._casReqSeq|0) !== seq) || String((row.smiles||'')).trim() !== smiles) return; }catch(_){ }

      if (!resp.ok || !data || !data.ok){
        const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
        _setState(row, { status:'error', input_smiles:smiles, normalized_smiles:'', hits:[], error: msg || 'CAS info request error' });
        _autoWidenIfNeeded(row);
        return;
      }

      const status = (data.status == null) ? 'error' : String(data.status);
      const hits = Array.isArray(data.hits) ? data.hits : [];
      const norm = (data.normalized_smiles == null) ? '' : String(data.normalized_smiles);
      const err = (data.error == null) ? '' : String(data.error);
      _setState(row, { status, input_smiles:smiles, normalized_smiles:norm, hits, error: err });
      _autoWidenIfNeeded(row);
    }catch(e){
      try{ if ((row._casReqSeq|0) !== seq) return; }catch(_){ }
      _setState(row, { status:'error', input_smiles:smiles, normalized_smiles:'', hits:[], error:'CAS info request error' });
      _autoWidenIfNeeded(row);
    } finally {
      _setPending(row, false);
      _kickRender();
    }
  }

  function _pump(){
    _timer = null;
    while (_active < MAX_CONC && _queue.length){
      const row = _queue.shift();
      _queued.delete(row);
      if (!row) continue;
      _active += 1;
      (async () => {
        try{
          await _doOne(row);
        } finally {
          _active = Math.max(0, (_active|0) - 1);
          _pump();
        }
      })();
    }
  }

  function clearRow(row){
    if (!row) return;
    try{ delete row._casSciFinder; }catch(_){ }
    try{ if (row._casPending && Object.prototype.hasOwnProperty.call(row._casPending, KEY)) delete row._casPending[KEY]; }catch(_){ }
    try{ _syncMeta(row); }catch(_){ }
  }

  return { KEY, requestRow, clearRow };
})();