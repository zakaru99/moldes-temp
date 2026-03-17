// MD_FILE_VERSION: 1.0.005 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== Available assays list (distinct protocol/assay(/units) tuples per Structure ID) =====
// Fetches from `POST /acas/assay/available/batch` and populates the special column `assay:available`.
window.AvailableAssaysData = (function(){
  const CACHE_BASE_MAX = Math.max(64, Number(window.ASSAY_AVAIL_CACHE_MAX || 2048) || 2048);
  const CACHE_HARD_MAX = Math.max(CACHE_BASE_MAX, Number(window.ASSAY_AVAIL_CACHE_HARD_MAX || 200000) || 200000);
  const FETCH_BATCH = Math.max(1, Number(window.ASSAY_AVAIL_FETCH_BATCH_SIZE || 150) || 150);
  const FETCH_CONC  = Math.max(1, Number(window.ASSAY_AVAIL_FETCH_CONCURRENCY || 3) || 3);
  const FETCH_DELAY_MS = Math.max(0, Number(window.ASSAY_AVAIL_FETCH_DELAY_MS || 0) || 0);
  const FETCH_PASS_MAX_IDS = Math.max(1, Number(window.ASSAY_AVAIL_FETCH_PASS_MAX_IDS || 600) || 600);
  const NO_ASSAYS_TEXT = 'No assays found';

  // structure_id -> [{protocol, assay, units?}, ...] (insertion-ordered map used as LRU)
  const _sidCache = new Map();
  let _cacheMax = CACHE_BASE_MAX;

  let _timer = null;
  let _inFlight = false;
  const _pendingRows = new Set(); // Set<rowRef>

  function _cacheGet(sid){
    const key = (sid == null) ? '' : String(sid).trim();
    if (!key) return null;
    if (!_sidCache.has(key)) return null;
    const v = _sidCache.get(key);
    // refresh LRU
    _sidCache.delete(key);
    _sidCache.set(key, v);
    return v;
  }

  function _cacheSet(sid, pairs){
    const key = (sid == null) ? '' : String(sid).trim();
    if (!key) return;
    const v = Array.isArray(pairs) ? pairs : [];
    if (_sidCache.has(key)) _sidCache.delete(key);
    _sidCache.set(key, v);
    while (_sidCache.size > _cacheMax){
      const first = _sidCache.keys().next().value;
      if (first == null) break;
      _sidCache.delete(first);
    }
  }

  function _raiseCacheCapForIds(sids){
    const ids = Array.isArray(sids) ? sids : [];
    if (!ids.length) return;
    let uncached = 0;
    const seen = new Set();
    for (let i = 0; i < ids.length; i++){
      const sid = String(ids[i] || '').trim();
      if (!sid) continue;
      if (seen.has(sid)) continue;
      seen.add(sid);
      if (_sidCache.has(sid)) continue;
      uncached++;
    }
    if (!uncached) return;
    const want = _sidCache.size + uncached + 64;
    const next = Math.max(_cacheMax, Math.min(CACHE_HARD_MAX, want));
    if (next > _cacheMax) _cacheMax = next;
  }

  function _rowStructureIds(row){
    const out = [];
    const seen = new Set();
    function splitTokens(v){
      const s = (v == null) ? '' : String(v).trim();
      if (!s) return [];
      return s.split(/[,\s;]+/).map(t => t.trim()).filter(Boolean);
    }
    try{
      const ids = (row && Array.isArray(row._structureIds)) ? row._structureIds : [];
      for (const x of ids){
        for (const s of splitTokens(x)){
          if (seen.has(s)) continue;
          seen.add(s);
          out.push(s);
        }
      }
    }catch(_){ }
    try{
      const fallback = (row && row.id) ? String(row.id).trim() : '';
      for (const s of splitTokens(fallback)){
        if (seen.has(s)) continue;
        seen.add(s);
        out.push(s);
      }
    }catch(_){ }
    return out;
  }

  function _tabHasColumn(tab){
    try{
      const cols = (tab && Array.isArray(tab.customCols)) ? tab.customCols : [];
      return cols.some(c => c && c.key === AVAILABLE_ASSAYS_KEY);
    }catch(_){
      return false;
    }
  }

  function _extractMaxIdsFromError(error){
    try{
      const msg = String((error && error.message) ? error.message : (error || '')).trim();
      // Example: "Too many structure_ids in one request (max 500)."
      const m = /max\s+(\d+)/i.exec(msg);
      if (!m) return null;
      const n = Math.floor(Number(m[1]));
      if (!Number.isFinite(n) || n <= 0) return null;
      return n;
    }catch(_){
      return null;
    }
  }

  function _isTimeoutLikeError(error){
    try{
      const msg = String((error && error.message) ? error.message : (error || '')).toLowerCase();
      return msg.includes('timeout')
        || msg.includes('querycanceled')
        || msg.includes('canceling statement')
        || msg.includes('statement timeout')
        || msg.includes('deadline');
    }catch(_){
      return false;
    }
  }

  function _setPending(rows, on){
    (rows || []).forEach(row => {
      if (!row) return;
      try{
        row._assayPending = row._assayPending || {};
        row._assayPending[AVAILABLE_ASSAYS_KEY] = !!on;
      }catch(_){ }
    });
  }

  function _setAvailState(row, state){
    try{
      if (!row) return;
      row._assayState = row._assayState || {};
      row._assayState[AVAILABLE_ASSAYS_KEY] = String(state || '');
    }catch(_){ }
  }

  function _cleanPair(obj){
    const p = (obj && obj.protocol != null) ? String(obj.protocol).trim() : '';
    const a = (obj && obj.assay != null) ? String(obj.assay).trim() : '';
    const u = (obj && obj.units != null) ? String(obj.units).trim() : '';
    if (!p || !a) return null;
    return { protocol: p, assay: a, units: u };
  }

  function _sortPairs(pairs){
    const arr = (Array.isArray(pairs) ? pairs : []).slice();
    arr.sort((x, y) => {
      const ap = String(x && x.protocol || '');
      const aa = String(x && x.assay || '');
      const au = String(x && x.units || '').trim();
      const bp = String(y && y.protocol || '');
      const ba = String(y && y.assay || '');
      const bu = String(y && y.units || '').trim();
      const c1 = ap.toLowerCase().localeCompare(bp.toLowerCase());
      if (c1) return c1;
      const c2 = aa.toLowerCase().localeCompare(ba.toLowerCase());
      if (c2) return c2;
      // Units: show unit-bearing tuples first; blank units last.
      const amiss = au ? 0 : 1;
      const bmiss = bu ? 0 : 1;
      if (amiss !== bmiss) return amiss - bmiss;
      const c3u = au.toLowerCase().localeCompare(bu.toLowerCase());
      if (c3u) return c3u;
      const c3 = ap.localeCompare(bp);
      if (c3) return c3;
      const c4 = aa.localeCompare(ba);
      if (c4) return c4;
      return au.localeCompare(bu);
    });
    return arr;
  }

  async function _fetchBatch(sids){
    const ids = (sids || []).map(s => String(s || '').trim()).filter(Boolean);
    if (!ids.length) return [];
    const resp = await fetch(API + '/acas/assay/available/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ structure_ids: ids })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      throw new Error(msg || 'Available assays request failed');
    }
    return Array.isArray(data.items) ? data.items : [];
  }

  async function _fetchMissing(missingSids){
    const missing = [];
    const seen = new Set();
    (missingSids || []).forEach(raw => {
      const sid = String(raw || '').trim();
      if (!sid) return;
      if (seen.has(sid)) return;
      seen.add(sid);
      missing.push(sid);
    });
    if (!missing.length) return { ok: true, failedIds: new Set() };

    function applyItems(batch, items){
      (Array.isArray(items) ? items : []).forEach(it => {
        try{
          const sid = String(it && it.structure_id ? it.structure_id : '').trim();
          if (!sid) return;
          const rawPairs = Array.isArray(it && it.pairs) ? it.pairs : [];
          const cleaned = [];
          rawPairs.forEach(p => {
            const c = _cleanPair(p);
            if (c) cleaned.push(c);
          });
          _cacheSet(sid, _sortPairs(cleaned));
        }catch(_){ }
      });
      // Ensure every requested sid is cached (even if empty).
      (Array.isArray(batch) ? batch : []).forEach(sid => {
        if (_cacheGet(sid) == null) _cacheSet(sid, []);
      });
    }

    const queue = [];
    function pushChunks(arr, size){
      const step = Math.max(1, Math.floor(Number(size) || 1));
      for (let i = 0; i < arr.length; i += step){
        queue.push(arr.slice(i, i + step));
      }
    }

    pushChunks(missing, FETCH_BATCH);
    let cursor = 0;
    let hadError = false;
    async function worker(){
      while (cursor < queue.length){
        const idx = cursor++;
        const batch = queue[idx];
        if (!Array.isArray(batch) || !batch.length) continue;
        try{
          const items = await _fetchBatch(batch);
          applyItems(batch, items);
        }catch(e){
          const cap = _extractMaxIdsFromError(e);
          if (cap && cap > 0 && batch.length > cap){
            pushChunks(batch, cap);
            continue;
          }
          if (_isTimeoutLikeError(e) && batch.length > 1){
            const half = Math.max(1, Math.floor(batch.length / 2));
            pushChunks(batch, half);
            continue;
          }
          hadError = true;
          try{ console.warn('Available assays batch failed:', e); }catch(_){ }
        }
        if (FETCH_DELAY_MS > 0){
          try{ await new Promise(resolve => setTimeout(resolve, FETCH_DELAY_MS)); }catch(_){ }
        }
      }
    }
    const workers = [];
    for (let w = 0; w < FETCH_CONC; w++) workers.push(worker());
    await Promise.all(workers);
    return { ok: !hadError, failedIds: new Set() };
  }

  function scheduleForRows(rows){
    if (!_mdHasDbAccess()) return;
    const rs = Array.isArray(rows) ? rows : [];
    rs.forEach(r => { if (r) _pendingRows.add(r); });
    if (_timer) clearTimeout(_timer);
    _timer = setTimeout(_pump, 80);
  }

  function scheduleForAll(){
    if (!_mdHasDbAccess()) return;
    try{
      if (typeof state === 'undefined' || !state || !Array.isArray(state.rows)) return;
      scheduleForRows((state.rows || []).slice());
    }catch(_){ }
  }

  async function _pump(){
    if (!_mdHasDbAccess()){
      _pendingRows.clear();
      _inFlight = false;
      if (_timer) { clearTimeout(_timer); _timer = null; }
      return;
    }
    if (_inFlight) return;
    _inFlight = true;
    if (_timer) { clearTimeout(_timer); _timer = null; }

    const rows = Array.from(_pendingRows);
    _pendingRows.clear();
    if (!rows.length){ _inFlight = false; return; }

    // Resolve row->tab mapping (robust to tab switches).
    const rowLocs = [];
    rows.forEach(rowRef => {
      try{
        const loc = (typeof _findTabAndIndexForRow === 'function') ? _findTabAndIndexForRow(rowRef) : null;
        if (!loc || !loc.tab || !Array.isArray(loc.tab.rows)) return;
        if (!_tabHasColumn(loc.tab)) return;
        const row = loc.tab.rows[loc.idx];
        if (!row) return;
        rowLocs.push({ tab: loc.tab, row });
      }catch(_){ }
	    });
	    if (!rowLocs.length){ _inFlight = false; return; }

	    let pendingActive = false;

	    // Mark pending now (renders as ellipsis in cells).
	    try{
	      rowLocs.forEach(({ tab, row }) => {
	        try{
	          const sids = _rowStructureIds(row);
	          if (sids.length){
	            _setPending([row], true);
	            if (tab && tab.id === activeTabId) pendingActive = true;
	          }
	        }catch(_){ }
	      });
	      if (pendingActive){
	        try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
	      }
	    }catch(_){ }

    // Collect needed Structure IDs across all requested rows.
    const needSids = new Set();
    rowLocs.forEach(({ row }) => {
      try{ _rowStructureIds(row).forEach(sid => { if (sid) needSids.add(sid); }); }catch(_){ }
    });

    const missing = [];
    for (const sid of needSids.values()){
      if (_cacheGet(sid) == null) missing.push(sid);
    }

    const deferredMissing = new Set();
    const fetchNow = (missing.length > FETCH_PASS_MAX_IDS) ? missing.slice(0, FETCH_PASS_MAX_IDS) : missing.slice();
    if (missing.length > fetchNow.length){
      missing.slice(fetchNow.length).forEach(sid => deferredMissing.add(sid));
    }

    let fetchResult = { ok: true, failedIds: new Set() };
    if (fetchNow.length){
      _raiseCacheCapForIds(fetchNow);
      fetchResult = await _fetchMissing(fetchNow);
    }
    const failedIds = new Set(fetchResult && fetchResult.failedIds ? fetchResult.failedIds : []);

    // One targeted retry for unresolved IDs from this pass.
    if (fetchResult && fetchResult.ok){
      const retryMissing = [];
      for (const sid of fetchNow){
        if (_cacheGet(sid) == null) retryMissing.push(sid);
      }
      if (retryMissing.length){
        _raiseCacheCapForIds(retryMissing);
        const retryResult = await _fetchMissing(retryMissing);
        if (!(retryResult && retryResult.ok)) fetchResult.ok = false;
        try{
          (retryResult && retryResult.failedIds ? retryResult.failedIds : []).forEach(sid => failedIds.add(String(sid || '').trim()));
        }catch(_){ }
      }
    }

		    // Apply values per row (union across Structure IDs).
		    let changed = false;
		    const changedTabIds = new Set();
    const retryRows = new Set();
		    rowLocs.forEach(({ tab, row }) => {
		      try{
		        const sids = _rowStructureIds(row);
        if (!sids.length){
          // No Structure ID yet: blank cell.
          if (row && row.meta && Object.prototype.hasOwnProperty.call(row.meta, AVAILABLE_ASSAYS_KEY)){
            try{ delete row.meta[AVAILABLE_ASSAYS_KEY]; }catch(_){ row.meta[AVAILABLE_ASSAYS_KEY] = ''; }
            changed = true;
	            try{
	              const tid = Number(tab && tab.id);
	              if (Number.isFinite(tid) && tid > 0) changedTabIds.add(tid);
	            }catch(_){ }
          }
          _setAvailState(row, 'empty');
          _setPending([row], false);
          return;
        }

	        const seen = new Set();
	        const pairs = [];
	        let unresolved = false;
          const unresolvedSids = [];
	        for (const sid of sids){
	          const hit = _cacheGet(sid);
	          if (hit == null){
	            unresolved = true;
              unresolvedSids.push(sid);
	            continue;
	          }
          const xs = Array.isArray(hit) ? hit : [];
          xs.forEach(p => {
            const c = _cleanPair(p);
            if (!c) return;
            const k = c.protocol + '\u0000' + c.assay + '\u0000' + String(c.units || '');
            if (seen.has(k)) return;
            seen.add(k);
            pairs.push(c);
          });
        }

	        if (unresolved){
	          let hasFailed = false;
            let hasDeferred = false;
            for (let i = 0; i < unresolvedSids.length; i++){
              const sid = unresolvedSids[i];
              if (!sid) continue;
              if (failedIds.has(sid)) hasFailed = true;
              if (deferredMissing.has(sid)) hasDeferred = true;
            }

            if (!hasFailed && hasDeferred){
              // Not yet attempted in this pass: keep pending and enqueue for the next pass.
              _setAvailState(row, 'pending');
              retryRows.add(row);
              return;
            }

	          try{
	            row._assayError = row._assayError || {};
	            row._assayError[AVAILABLE_ASSAYS_KEY] = true;
	          }catch(_){ }
	          _setAvailState(row, 'error');
	          // Unknown/missing cache data means lookup did not complete. Do not label as
	          // "No assays found" because that indicates a successful zero-result lookup.
	          try{
	            if (row && row.meta && Object.prototype.hasOwnProperty.call(row.meta, AVAILABLE_ASSAYS_KEY)){
	              try{ delete row.meta[AVAILABLE_ASSAYS_KEY]; }catch(_){ row.meta[AVAILABLE_ASSAYS_KEY] = ''; }
	              changed = true;
	              try{
	                const tid = Number(tab && tab.id);
	                if (Number.isFinite(tid) && tid > 0) changedTabIds.add(tid);
	              }catch(_){ }
	            }
	          }catch(_){ }
	          _setPending([row], false);
	          return;
	        }
        try{
          if (row && row._assayError && row._assayError[AVAILABLE_ASSAYS_KEY]){
            delete row._assayError[AVAILABLE_ASSAYS_KEY];
          }
        }catch(_){ }

        const sorted = _sortPairs(pairs);
        const txt = sorted.length
          ? sorted.map(p => (p.units ? `${p.protocol} (${p.assay}), ${p.units}` : `${p.protocol} (${p.assay})`)).join('\n')
          : NO_ASSAYS_TEXT;
        _setAvailState(row, sorted.length ? 'resolved' : 'empty');
        row.meta = row.meta || {};
	        if (row.meta[AVAILABLE_ASSAYS_KEY] !== txt){
	          row.meta[AVAILABLE_ASSAYS_KEY] = txt;
	          changed = true;
	          try{
	            const tid = Number(tab && tab.id);
	            if (Number.isFinite(tid) && tid > 0) changedTabIds.add(tid);
	          }catch(_){ }
	        }
	        _setPending([row], false);
	      }catch(_){
	        try{ _setPending([row], false); }catch(__){ }
	      }
		    });

    // Continue resolving rows that still have deferred (not-yet-fetched) IDs.
    try{
      retryRows.forEach(r => { if (r) _pendingRows.add(r); });
    }catch(_){ }

		    if (changedTabIds.size){
		      let activeTouched = false;
		      try{
	        for (const id of changedTabIds){
	          if (!Number.isFinite(Number(id)) || Number(id) <= 0) continue;
	          try{
	            if (typeof bumpRowsEpochForTabId === 'function') bumpRowsEpochForTabId(Number(id));
	            else bumpRowsEpoch();
	          }catch(_){ }
	          if (Number(id) === activeTabId) activeTouched = true;
	        }
	      }catch(_){ activeTouched = true; }
		      if (activeTouched || pendingActive){
		        try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
		      }
		    } else if (pendingActive){
          try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
        }

    _inFlight = false;
    if (_pendingRows.size){
      try{ _pump(); }catch(_){ }
    }
  }

  // When the session is upgraded (guest -> user), populate the active tab if the column exists.
  try{
    window.addEventListener('md-auth-changed', () => { try{ scheduleForAll(); }catch(_){ } });
  }catch(_){ }

  return { scheduleForRows, scheduleForAll };
})();