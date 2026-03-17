// MD_FILE_VERSION: 1.0.006 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== Structure ID-based registration data (clearbox well.php) =====
// Populates "Identifiers" (id:*) and "Registration Info" (reg:*) columns in the main grid,
// EXCEPT for `id:structure_id` which mirrors the smiles.cgi pipeline (see onAddDataItem).
//
// Key requirements:
// - Query is Structure ID-based.
// - If a Structure ID resolves to multiple lots (calibr_id), values are stacked as newline-separated lines.
// - Lot order is stable: reg_date DESC (newest first), missing/invalid last, tie-break calibr_id.
// - Rows with multiple Structure IDs are stacked by Structure ID blocks with a blank separator line between blocks.
// - Once a row establishes its (structure_id, calibr_id) line index, future field additions reuse it to keep lines aligned.
//
// Backend endpoint: POST /well_data/batch  { structure_ids:[...] } -> { items:[{structure_id, rows:[...]}...] }
window.WellData = (function(){
  const CACHE_BASE_MAX = Math.max(64, Number(window.WELL_DATA_CACHE_MAX || 2048) || 2048);
  const CACHE_HARD_MAX = Math.max(CACHE_BASE_MAX, Number(window.WELL_DATA_CACHE_HARD_MAX || 200000) || 200000);
  let _cacheMax = CACHE_BASE_MAX;
  const FETCH_BATCH = Math.max(1, Number(window.WELL_DATA_FETCH_BATCH_SIZE || 200) || 200);
  const FETCH_CONC = Math.max(1, Number(window.WELL_DATA_FETCH_CONCURRENCY || 2) || 2);
  const FETCH_DELAY_MS = Math.max(0, Number(window.WELL_DATA_FETCH_DELAY_MS || 0) || 0);
  const _structCache = new Map(); // structure_id -> { rows:Array<dict>, ts:number }
  // Keys that look like Registration Info but are NOT sourced from well-data lots.
  // These are handled by other modules (e.g., calibr_location.cgi inventory).
  const WELL_DATA_EXCLUDE_KEYS = new Set([
    'reg:cmg_inventory_solid',
    'reg:cmg_inventory_liquid',
    'reg:cas_scifinder_info'
  ]);

  // Debounced scheduler state
  let _timer = null;
  let _inFlight = false;
  const _pendingRows = new Set(); // Set<rowRef>
  const _pendingKeys = new Set(); // Set<string>

  // Lot-layout prefetch scheduler (for lot view alignment even when no `id:*` / `reg:*`
  // columns are visible). This fetches lots into the internal cache and refreshes
  // `row._wellIndex`, but it does NOT populate any `row.meta[id:*]` values.
  let _lotTimer = null;
  let _lotInFlight = false;
  const _lotPendingRows = new Set(); // Set<rowRef>
  const _lotSidsInFlight = new Set(); // Set<structure_id>
  let _lotWaiters = []; // Array<Function>

  function _touchCache(structureId, rows){
    const sid = String(structureId || '').trim();
    if (!sid) return;
    // LRU via Map insertion order: delete+set moves to end
    if (_structCache.has(sid)) _structCache.delete(sid);
    _structCache.set(sid, { rows: Array.isArray(rows) ? rows : [], ts: Date.now() });
    while (_structCache.size > _cacheMax){
      const k0 = _structCache.keys().next().value;
      if (!k0) break;
      _structCache.delete(k0);
    }
  }

  function _getCached(structureId){
    const sid = String(structureId || '').trim();
    if (!sid) return null;
    const hit = _structCache.get(sid);
    if (!hit) return null;
    // bump LRU
    _structCache.delete(sid);
    _structCache.set(sid, hit);
    return hit.rows || [];
  }

  function _raiseCacheCapForIds(structureIds){
    const ids = Array.isArray(structureIds) ? structureIds : [];
    if (!ids.length) return;
    let uncached = 0;
    const seen = new Set();
    for (let i = 0; i < ids.length; i++){
      const sid = String(ids[i] || '').trim();
      if (!sid) continue;
      if (seen.has(sid)) continue;
      seen.add(sid);
      if (_structCache.has(sid)) continue;
      uncached++;
    }
    if (!uncached) return;
    const want = _structCache.size + uncached + 64;
    const next = Math.max(_cacheMax, Math.min(CACHE_HARD_MAX, want));
    if (next > _cacheMax) _cacheMax = next;
  }

	  function activeKeys(){
	    try{
	      return (state.customCols || [])
	        .map(c => c && c.key)
	        .filter(k => typeof k === 'string'
	          && (/^(id:|reg:)/.test(k))
	          && k !== 'id:smiles'
	          && k !== 'id:structure_id'
	          && !WELL_DATA_EXCLUDE_KEYS.has(k)
	        );
	    }catch(_){ return []; }
	  }

	  function _activeKeysForTab(tab){
	    try{
	      const cols = (tab && Array.isArray(tab.customCols)) ? tab.customCols : [];
	      return cols
	        .map(c => c && c.key)
	        .filter(k => typeof k === 'string'
	          && (/^(id:|reg:)/.test(k))
	          && k !== 'id:smiles'
	          && k !== 'id:structure_id'
	          && !WELL_DATA_EXCLUDE_KEYS.has(k)
	        );
	    }catch(_){ return []; }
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

  function _parseIsoDateMs(s){
    const t = (s == null) ? '' : String(s).trim();
    if (!t) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (!Number.isFinite(y) || !Number.isFinite(mo) || !Number.isFinite(d)) return null;
    const ms = Date.UTC(y, mo - 1, d);
    return Number.isFinite(ms) ? ms : null;
  }

  function _sortedLotsForStructure(structureId){
    const sid = String(structureId || '').trim();
    const rows = _getCached(sid) || [];
    // Make a shallow copy and tag original order for stable tie-breaks.
    const lots = rows.map((r, idx) => {
      const obj = (r && typeof r === 'object') ? r : {};
      if (obj && typeof obj === 'object') obj.__md_idx = idx;
      return obj;
    });
    lots.sort((a, b) => {
      const da = _parseIsoDateMs(a && a.reg_date);
      const db = _parseIsoDateMs(b && b.reg_date);
      const aHas = (da != null);
      const bHas = (db != null);
      if (aHas !== bHas) return aHas ? -1 : 1;      // dates first
      if (aHas && bHas && da !== db) return db - da; // DESC (newest first)
      const ca = String((a && a.calibr_id) ? a.calibr_id : '');
      const cb = String((b && b.calibr_id) ? b.calibr_id : '');
      if (ca < cb) return -1;
      if (ca > cb) return 1;
      const ia = Number(a && a.__md_idx);
      const ib = Number(b && b.__md_idx);
      if (Number.isFinite(ia) && Number.isFinite(ib) && ia !== ib) return ia - ib;
      return 0;
    });
    return lots;
  }

  function _cacheSigForSids(sids){
    const xs = Array.isArray(sids) ? sids : [];
    return xs.map(sid => {
      const s = String(sid || '').trim();
      if (!s) return '@0';
      const hit = _structCache.get(s);
      const ts = hit ? Number(hit.ts || 0) : 0;
      return s + '@' + (Number.isFinite(ts) ? String(ts) : '0');
    }).join('|');
  }

  function _ensureRowIndex(row){
    const sids = _rowStructureIds(row);
    const sig = sids.join('|');
    const cacheSig = _cacheSigForSids(sids);
    const prev = row && row._wellIndex;
    if (prev && prev.sig === sig && prev.cacheSig === cacheSig && Array.isArray(prev.lines)){
      return prev;
    }

    const lines = [];
    for (let i = 0; i < sids.length; i++){
      const sid = sids[i];
      let lots = _sortedLotsForStructure(sid);
      if (!lots.length){
        lots = [{ structure_id: sid, calibr_id: '', reg_date: '' }];
      }
      for (const lot of lots){
        const cid = (lot && lot.calibr_id != null) ? String(lot.calibr_id).trim() : '';
        lines.push({ kind:'lot', structure_id: sid, calibr_id: cid, row: lot });
      }
      // Visual separator between Structure ID blocks.
      if (i < sids.length - 1){
        lines.push({ kind:'sep', structure_id: sid });
      }
    }

    const idx = { sig, cacheSig, structureIds: sids, lines };
    try{ row._wellIndex = idx; }catch(_){ }
    return idx;
  }

  function _normalizeValue(v){
    if (v == null) return '';
    if (typeof v === 'string'){
      const t = v.trim();
      if (!t) return '';
      if (t.toLowerCase() === 'null') return '';
      return t;
    }
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    try{ return String(v); }catch(_){ return ''; }
  }

  function _valueForKey(row, line, key){
    if (!line || line.kind === 'sep') return '';
    const sid = String(line.structure_id || '').trim();
    const lot = (line && line.row && typeof line.row === 'object') ? line.row : {};
    if (key === 'id:calibr_id'){
      return _normalizeValue((lot && lot.calibr_id != null) ? lot.calibr_id : (line.calibr_id || ''));
    }

    const field = key.startsWith('id:') ? key.slice(3) : key.startsWith('reg:') ? key.slice(4) : '';
    if (!field) return '';
    return _normalizeValue(lot[field]);
  }

  function _formatNonLotView(row, idx, key){
    const lines = (idx && Array.isArray(idx.lines)) ? idx.lines : [];
    const seen = new Set();
    const out = [];
    for (const line of lines){
      if (!line || line.kind === 'sep') continue;
      const v = _valueForKey(row, line, key);
      if (!v) continue;
      if (seen.has(v)) continue;
      seen.add(v);
      out.push(v);
    }
    return out.join('\n');
  }

  function _setPending(rows, keys, on){
    (rows || []).forEach(row => {
      if (!row) return;
      try{
        row._wellPending = row._wellPending || {};
        (keys || []).forEach(k => { row._wellPending[k] = !!on; });
      }catch(_){ }
    });
  }

  function _setWellCellState(row, key, state){
    try{
      if (!row || !key) return;
      row._wellState = row._wellState || {};
      row._wellState[String(key)] = String(state || '');
    }catch(_){ }
  }

  function _hasFetchCoordinator(){
    try{
      return !!(window.MDFetchCoordinator && typeof window.MDFetchCoordinator.fetchIds === 'function');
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

  function _parseCoordinatorErrorDirective(error, batch){
    const cap = _extractMaxIdsFromError(error);
    if (cap && cap > 0) return { maxIds: cap };
    if (_isTimeoutLikeError(error) && Array.isArray(batch) && batch.length > 1){
      return { retrySplit: true };
    }
    return null;
  }

  async function _fetchStructureIdsChunk(idsIn){
    const ids = (idsIn || []).map(s => String(s || '').trim()).filter(Boolean);
    if (!ids.length) return;

    const resp = await fetch(API + '/well_data/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ structure_ids: ids })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      throw new Error(msg || 'Well data request failed');
    }

    const items = Array.isArray(data.items) ? data.items : [];
    const got = new Set();
    items.forEach(it => {
      try{
        const sid = String(it && it.structure_id ? it.structure_id : '').trim();
        if (!sid) return;
        const rows = Array.isArray(it.rows) ? it.rows : [];
        _touchCache(sid, rows);
        got.add(sid);
      }catch(_){ }
    });
    // Treat omitted IDs as resolved-empty for this fetch pass.
    ids.forEach(sid => {
      try{
        const k = String(sid || '').trim();
        if (!k) return;
        if (got.has(k)) return;
        if (_structCache.has(k)) return;
        _touchCache(k, []);
      }catch(_){ }
    });
  }

  async function _fetchStructureIds(structIds){
    const ids = [];
    const seen = new Set();
    (structIds || []).forEach(raw => {
      const sid = String(raw || '').trim();
      if (!sid) return;
      if (seen.has(sid)) return;
      seen.add(sid);
      ids.push(sid);
    });
    if (!ids.length) return;

    if (_hasFetchCoordinator()){
      const out = await window.MDFetchCoordinator.fetchIds({
        source: 'well_data',
        ids,
        fetchBatch: _fetchStructureIdsChunk,
        parseError: _parseCoordinatorErrorDirective,
        batchSize: Math.max(1, Math.min(500, Math.floor(FETCH_BATCH))),
        minBatchSize: 1,
        maxBatchSize: 500,
        maxConcurrency: FETCH_CONC,
        delayMs: FETCH_DELAY_MS,
        adaptive: true
      });
      if (!out || !out.ok){
        const msg = (out && Array.isArray(out.errors) && out.errors.length && out.errors[0] && out.errors[0].message)
          ? String(out.errors[0].message)
          : 'Well data request failed';
        throw new Error(msg);
      }
      return;
    }

    const queue = [];
    function pushChunks(arr, size){
      const step = Math.max(1, Math.floor(Number(size) || 1));
      for (let i = 0; i < arr.length; i += step){
        queue.push(arr.slice(i, i + step));
      }
    }

    // Keep batches below common server limits; retry logic below handles stricter caps if configured.
    pushChunks(ids, Math.max(1, Math.min(500, Math.floor(FETCH_BATCH))));

    let cursor = 0;
    let firstError = null;

    async function worker(){
      while (true){
        if (firstError) return;
        if (cursor >= queue.length) return;
        const idx = cursor++;
        const batch = queue[idx];
        if (!Array.isArray(batch) || !batch.length) continue;
        try{
          await _fetchStructureIdsChunk(batch);
        }catch(e){
          const cap = _extractMaxIdsFromError(e);
          // If server cap is smaller than this batch, split and retry.
          if (cap && cap > 0 && batch.length > cap){
            pushChunks(batch, cap);
            continue;
          }
          firstError = e;
          return;
        }
        if (FETCH_DELAY_MS > 0){
          try{ await new Promise(resolve => setTimeout(resolve, FETCH_DELAY_MS)); }catch(_){ }
        }
      }
    }

    const workers = [];
    for (let i = 0; i < FETCH_CONC; i++) workers.push(worker());
    await Promise.all(workers);
    if (firstError) throw firstError;
  }

  function scheduleForRows(rows, onlyKeys){
    if (!_mdHasDbAccess()) return;
    const rs = Array.isArray(rows) ? rows : [];
    const ks = (onlyKeys && Array.isArray(onlyKeys) && onlyKeys.length) ? onlyKeys.slice() : [];
    rs.forEach(r => { if (r) _pendingRows.add(r); });
    if (ks.length){
      ks.forEach(k => { if (k) _pendingKeys.add(String(k)); });
    } else {
      // Defer to active keys at pump time.
      _pendingKeys.add('@@active@@');
    }
    if (_timer) clearTimeout(_timer);
    _timer = setTimeout(_pump, 60);
  }

  function scheduleForAll(onlyKeys){
    if (!_mdHasDbAccess()) return;
    try{
      scheduleForRows((state.rows || []).slice(), onlyKeys);
    }catch(_){ }
  }

  function invalidateRow(row){
    try{ if (row && row._wellIndex) delete row._wellIndex; }catch(_){ try{ row._wellIndex = null; }catch(__){} }
    try{ if (row && row._wellPending) delete row._wellPending; }catch(_){ try{ row._wellPending = null; }catch(__){} }
  }

  function ensureRowIndex(row){
    try{
      return _ensureRowIndex(row);
    }catch(_){
      const sids = _rowStructureIds(row);
      return { sig: sids.join('|'), cacheSig: '', structureIds: sids, lines: [] };
    }
  }

  function isLotLayoutReady(row){
    try{
      const sids = _rowStructureIds(row);
      if (!sids.length) return true;
      for (const sid of sids){
        if (!_structCache.has(sid)) return false;
      }
      return true;
    }catch(_){
      return false;
    }
  }

  function ensureLotLayoutForRows(rows){
    if (!_mdHasDbAccess()) return Promise.resolve(false);
    const rs = Array.isArray(rows) ? rows : [];
    rs.forEach(r => { if (r) _lotPendingRows.add(r); });
    return new Promise(resolve => {
      try{ _lotWaiters.push(resolve); }catch(_){ }
      if (_lotTimer) clearTimeout(_lotTimer);
      _lotTimer = setTimeout(_lotPump, 80);
    });
  }

  async function _lotPump(){
    if (!_mdHasDbAccess()){
      _lotPendingRows.clear();
      const ws = _lotWaiters; _lotWaiters = [];
      try{ (ws || []).forEach(fn => { try{ fn(false); }catch(_){ } }); }catch(_){ }
      _lotInFlight = false;
      if (_lotTimer) { clearTimeout(_lotTimer); _lotTimer = null; }
      return;
    }
    if (_lotInFlight) return;
    _lotInFlight = true;
    if (_lotTimer) { clearTimeout(_lotTimer); _lotTimer = null; }

    const rows = Array.from(_lotPendingRows);
    _lotPendingRows.clear();

    const need = new Set();
    try{
      rows.forEach(r => {
        const sids = _rowStructureIds(r);
        sids.forEach(sid => {
          if (!sid) return;
          if (_structCache.has(sid)) return;
          if (_lotSidsInFlight.has(sid)) return;
          need.add(sid);
          _lotSidsInFlight.add(sid);
        });
      });
    }catch(_){ }

    if (need.size){
      const want = Array.from(need);
      _raiseCacheCapForIds(want);
      try{
        await _fetchStructureIds(want);
      }catch(e){
        try{ console.warn('Lot layout fetch failed:', e); }catch(_){ }
      }finally{
        try{ want.forEach(sid => _lotSidsInFlight.delete(sid)); }catch(_){ }
      }
    }

    let changed = false;
    try{
      rows.forEach(rowRef => {
        const loc = (typeof _findTabAndIndexForRow === 'function') ? _findTabAndIndexForRow(rowRef) : null;
        if (!loc) return;
        const row = loc.tab.rows[loc.idx];
        if (!row) return;
        _ensureRowIndex(row);
        changed = true;
      });
    }catch(_){ }

	    if (changed){
	      let activeTouched = true;
	      try{
	        if (typeof bumpRowsEpochForRows === 'function'){
	          const info = bumpRowsEpochForRows(rows);
	          activeTouched = !!(info && info.activeTouched);
	        } else {
	          bumpRowsEpoch();
	          activeTouched = true;
	        }
	      }catch(_){ activeTouched = true; }
	      if (activeTouched){
	        try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
	      }
	    }

    _lotInFlight = false;
    const ws = _lotWaiters; _lotWaiters = [];
    try{ (ws || []).forEach(fn => { try{ fn(true); }catch(_){ } }); }catch(_){ }

    if (_lotPendingRows.size){
      try{ _lotPump(); }catch(_){ }
    }
  }

  async function _pump(){
    if (!_mdHasDbAccess()){
      _pendingRows.clear();
      _pendingKeys.clear();
      _inFlight = false;
      if (_timer) { clearTimeout(_timer); _timer = null; }
      return;
    }
    if (_inFlight) return;
    _inFlight = true;
    if (_timer) { clearTimeout(_timer); _timer = null; }

	    const rows = Array.from(_pendingRows);
	    _pendingRows.clear();

	    // Drain keys (legacy); resolution is now per-tab to avoid cross-tab pollution.
	    try{ _pendingKeys.clear(); }catch(_){ }

	    // Resolve row->tab mapping once (robust to tab switches).
	    const rowLocs = [];
	    rows.forEach(rowRef => {
	      try{
	        const loc = (typeof _findTabAndIndexForRow === 'function') ? _findTabAndIndexForRow(rowRef) : null;
	        if (!loc || !loc.tab || !Array.isArray(loc.tab.rows)) return;
	        const row = loc.tab.rows[loc.idx];
	        if (!row) return;
	        rowLocs.push({ tab: loc.tab, row });
	      }catch(_){ }
	    });
	    if (!rowLocs.length){
	      _inFlight = false;
	      return;
	    }

	    // Per-tab config (keys + lotView settings).
	    const tabInfoByTab = new Map(); // tabRef -> { tab, keys, colByKey, rows }
	    function _tabInfo(tab){
	      if (tabInfoByTab.has(tab)) return tabInfoByTab.get(tab);
	      const cols = (tab && Array.isArray(tab.customCols)) ? tab.customCols : [];
	      const colByKey = new Map();
	      cols.forEach(c => {
	        try{
	          const k = c && c.key;
	          if (typeof k === 'string' && k) colByKey.set(k, c);
	        }catch(_){ }
	      });
	      const info = { tab, keys: _activeKeysForTab(tab), colByKey, rows: [] };
	      tabInfoByTab.set(tab, info);
	      return info;
	    }

		    rowLocs.forEach(({ tab, row }) => {
		      const info = _tabInfo(tab);
		      info.rows.push(row);
		    });

		    // If none of the involved tabs has any visible well-data-backed columns, there is
		    // nothing to populate (lot-layout prefetch is handled separately).
		    let anyKeys = false;
		    try{
		      tabInfoByTab.forEach(info => {
		        if (anyKeys) return;
		        const ks = Array.isArray(info && info.keys) ? info.keys : [];
		        if (ks.length) anyKeys = true;
		      });
		    }catch(_){ anyKeys = true; }
		    if (!anyKeys){
		      _inFlight = false;
		      return;
		    }

	    // Mark pending now (renders as ellipsis in cells) for tabs that actually have well-data columns.
	    let pendingActive = false;
	    tabInfoByTab.forEach(info => {
	      try{
	        const keys = Array.isArray(info.keys) ? info.keys : [];
	        if (!keys.length) return;
	        _setPending(info.rows, keys, true);
	        if (info.tab && info.tab.id === activeTabId) pendingActive = true;
	      }catch(_){ }
	    });
	    if (pendingActive){
	      try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
	    }

	    // Fetch missing structure IDs across all rows.
	    const need = new Set();
	    try{
	      rowLocs.forEach(({ row }) => {
	        const sids = _rowStructureIds(row);
	        sids.forEach(sid => { if (!_structCache.has(sid)) need.add(sid); });
	      });
	    }catch(_){ }

    let fetchComplete = true;
    const needList = Array.from(need);
    if (needList.length){
      _raiseCacheCapForIds(needList);
      try{
        await _fetchStructureIds(needList);
      }catch(e){
        fetchComplete = false;
        // Keep values blank on failures; do not surface per-row errors.
        try{ console.warn('Well data fetch failed:', e); }catch(_){ }
      }
    }

    // One targeted retry for still-unresolved IDs. This closes gaps when a cache cap
    // would otherwise evict just-fetched IDs before apply.
    if (fetchComplete){
      const retryMissing = new Set();
      try{
        rowLocs.forEach(({ row }) => {
          const sids = _rowStructureIds(row);
          sids.forEach(sid => { if (sid && !_structCache.has(sid)) retryMissing.add(sid); });
        });
      }catch(_){ }
      if (retryMissing.size){
        const retryIds = Array.from(retryMissing);
        _raiseCacheCapForIds(retryIds);
        try{
          await _fetchStructureIds(retryIds);
        }catch(e){
          fetchComplete = false;
          try{ console.warn('Well data retry fetch failed:', e); }catch(_){ }
        }
      }
    }

	    // Build/apply stacked values for requested keys.
	    const changedTabIds = new Set();
	    tabInfoByTab.forEach(info => {
	      try{
        const keys = Array.isArray(info.keys) ? info.keys : [];
        if (!keys.length) return;
        const colByKey = info.colByKey || new Map();
        (info.rows || []).forEach(row => {
          try{
            const sids = _rowStructureIds(row);
            let unresolved = false;
            for (let i = 0; i < sids.length; i++){
              const sid = sids[i];
              if (!sid) continue;
              if (!_structCache.has(sid)){
                unresolved = true;
                break;
              }
            }
            if (unresolved){
              keys.forEach(key => {
                try{
                  row._wellError = row._wellError || {};
                  row._wellError[key] = true;
                  _setWellCellState(row, key, 'error');
                }catch(_){ }
              });
              return;
            }
            const idx = _ensureRowIndex(row);
            row.meta = row.meta || {};

            keys.forEach(key => {
              try{
                if (row && row._wellError && row._wellError[key]){
                  delete row._wellError[key];
                }
              }catch(_){ }
              const col = colByKey.get(key) || null;
              const lotView = !!(col && col.lotView);
              if (!lotView){
                const text = _formatNonLotView(row, idx, key);
                if (text){
                  row.meta[key] = text;
                } else {
                  try{ delete row.meta[key]; }catch(_){ row.meta[key] = ''; }
                }
                _setWellCellState(row, key, text ? 'resolved' : 'empty');
                return;
              }

              const vals = (idx.lines || []).map(line => _valueForKey(row, line, key));
              const text = vals.join('\n');
	              // Always set the key when the line structure has >1 lines (even if blank),
	              // so empty placeholders stay visually aligned across columns.
              if (vals.length > 1 || text !== ''){
                row.meta[key] = text;
              } else {
                // Single-line empty: keep cell empty without retaining a meta key.
                try{ delete row.meta[key]; }catch(_){ row.meta[key] = ''; }
              }
              _setWellCellState(row, key, String(text || '').trim() ? 'resolved' : 'empty');
            });
            const tid = Number(info.tab && info.tab.id);
            if (Number.isFinite(tid) && tid > 0) changedTabIds.add(tid);
          }catch(_){ }
        });
	      }catch(_){ }
	    });

	    // Auto-widen well-data columns now that stacked values are populated.
	    // Widen-only; respects user-dragged widths (handled in frontend_main_grid_render.js).
	    try{
	      if (changedTabIds.has(activeTabId) && window.MD_COL_SIZING && typeof window.MD_COL_SIZING.widenColumns === 'function'){
	        let activeTabRef = null;
	        try{ if (typeof getActiveTab === 'function') activeTabRef = getActiveTab(); }catch(_){ activeTabRef = null; }
	        const info = activeTabRef ? (tabInfoByTab.get(activeTabRef) || null) : null;
	        const keys = (info && Array.isArray(info.keys)) ? info.keys : activeKeys();
	        const rs = (typeof state !== 'undefined' && state && Array.isArray(state.rows)) ? state.rows.slice() : [];
	        if (keys && keys.length) window.MD_COL_SIZING.widenColumns(keys, { rows: rs });
	      }
	    }catch(_){ }

	    // Clear pending + repaint
	    tabInfoByTab.forEach(info => {
	      try{
	        const keys = Array.isArray(info.keys) ? info.keys : [];
	        if (!keys.length) return;
	        _setPending(info.rows, keys, false);
	      }catch(_){ }
	    });
	    if (changedTabIds.size){
	      let activeTouched = false;
	      try{
	        for (const id of changedTabIds){
	          if (!Number.isFinite(id) || id <= 0) continue;
	          try{ if (typeof bumpRowsEpochForTabId === 'function') bumpRowsEpochForTabId(id); else bumpRowsEpoch(); }catch(_){ }
	          if (id === activeTabId) activeTouched = true;
	        }
	      }catch(_){ activeTouched = true; }
	      if (activeTouched || pendingActive){
	        try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
	      }
	    } else if (pendingActive){
	      // Pending flags were cleared for the active tab; repaint to drop ellipsis.
	      try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
	    }

    _inFlight = false;
    // Drain anything queued while we were running.
    if (_pendingRows.size){
      try{ _pump(); }catch(_){ }
    }
  }

  return { scheduleForRows, scheduleForAll, invalidateRow, ensureRowIndex, activeKeys, ensureLotLayoutForRows, isLotLayoutReady };
})();