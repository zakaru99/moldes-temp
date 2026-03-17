// MD_FILE_VERSION: 1.0.005 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ===== CMG inventory (calibr_location.cgi) =====
// Adds two Registration Info columns:
// - reg:cmg_inventory_solid  -> current weight (mg) + barcode
// - reg:cmg_inventory_liquid -> volume (μL) + barcode
//
// Data source: backend `POST /inventory/batch` which queries calibr_location.cgi
// (Structure ID-based; "Vial Preference: available only").
//
// Design goals:
// - Safe for large tabs (10k+ rows): bounded batching + debounced scheduling.
// - Align to existing WellData lot-line layout in lot view.
// - Minimal coupling: stores results in row.meta[key] and uses row._wellPending[key]
//   for the standard ellipsis UI.

window.InventoryData = (function(){
  const KEY_SOLID  = 'reg:cmg_inventory_solid';
  const KEY_LIQUID = 'reg:cmg_inventory_liquid';
  const INV_KEYS = new Set([KEY_SOLID, KEY_LIQUID]);

  // Cache: structure_id -> { rows:Array<dict>, ts:number }
  const CACHE_MAX = Math.max(64, Number(window.INVENTORY_CACHE_MAX || 20000) || 20000);
  const CACHE_TTL_S = Math.max(0, Number(window.INVENTORY_CACHE_TTL_S || 300) || 300);
  const _structCache = new Map();

  // Request batching (to the *local* API). The server further batches/throttles
  // remote calibr_location.cgi calls.
  const BATCH_IDS = Math.max(1, Number(window.INVENTORY_UI_BATCH_SIZE || 200) || 200);
  const MAX_CONC  = Math.max(1, Number(window.INVENTORY_UI_MAX_CONC || 2) || 2);
  const DELAY_MS  = Math.max(0, Number(window.INVENTORY_UI_BATCH_DELAY_MS || 40) || 40);

  // Debounced scheduler state
  let _timer = null;
  let _inFlight = false;
  const _pendingRows = new Set(); // Set<rowRef>
  const _pendingKeys = new Set(); // Set<string>

  function _touchCache(structureId, rows){
    const sid = String(structureId || '').trim();
    if (!sid) return;
    if (_structCache.has(sid)) _structCache.delete(sid);
    _structCache.set(sid, { rows: Array.isArray(rows) ? rows : [], ts: Date.now() });
    while (_structCache.size > CACHE_MAX){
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
    // TTL
    try{
      if (CACHE_TTL_S > 0){
        const ageMs = Date.now() - Number(hit.ts || 0);
        if (Number.isFinite(ageMs) && ageMs > (CACHE_TTL_S * 1000)){
          _structCache.delete(sid);
          return null;
        }
      }
    }catch(_){ }
    // bump LRU
    _structCache.delete(sid);
    _structCache.set(sid, hit);
    return hit.rows || [];
  }

  function activeKeys(){
    try{
      return (state.customCols || [])
        .map(c => c && c.key)
        .filter(k => typeof k === 'string' && INV_KEYS.has(k));
    }catch(_){ return []; }
  }

  function _activeKeysForTab(tab){
    try{
      const cols = (tab && Array.isArray(tab.customCols)) ? tab.customCols : [];
      return cols
        .map(c => c && c.key)
        .filter(k => typeof k === 'string' && INV_KEYS.has(k));
    }catch(_){ return []; }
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

  function _ensureInvNum(row){
    try{
      if (!row || typeof row !== 'object') return null;
      if (!row._invNum || typeof row._invNum !== 'object') row._invNum = {};
      return row._invNum;
    }catch(_){
      return null;
    }
  }

  function _ensureInvCalibrSums(row){
    try{
      if (!row || typeof row !== 'object') return null;
      if (!row._invCalibrSums || typeof row._invCalibrSums !== 'object') row._invCalibrSums = {};
      return row._invCalibrSums;
    }catch(_){
      return null;
    }
  }

  function _computeCalibrSumsFromCache(row, key){
    const k = String(key || '').trim();
    if (!INV_KEYS.has(k)) return null;
    const r = row || null;
    if (!r) return null;
    const sids = _rowStructureIds(r);
    if (!sids.length) return null;
    const sums = new Map(); // calibr_id -> number
    let sawAny = false;
    for (const sid of sids){
      const recs = _getCached(sid);
      if (!Array.isArray(recs) || !recs.length) continue;
      for (const rec of recs){
        try{
          if (!rec || typeof rec !== 'object') continue;
          const cid = (rec.calibr_id == null) ? '' : String(rec.calibr_id).trim();
          if (!cid) continue;
          const qtyRaw = (k === KEY_SOLID) ? rec.current_weight_mg : rec.volume_ul;
          const qty = _coerceNum(qtyRaw);
          if (qty == null || qty <= 0) continue;
          sawAny = true;
          const prev = Number(sums.get(cid) || 0);
          sums.set(cid, prev + qty);
        }catch(_){ }
      }
    }
    if (!sawAny || !sums.size) return null;
    return sums;
  }

  // Numeric filter helper:
  // - For a given row and inventory key, compute max(sum(values) per calibr_id).
  // - Ignores blanks/non-numeric and <=0 values (treated as missing).
  // - Independent of lot-view mode (filter logic only).
  function getFilterNumberForRow(row, key){
    const k = String(key || '').trim();
    if (!INV_KEYS.has(k)) return null;
    const r = row || null;
    if (!r) return null;
    try{
      const inv = (r._invNum && typeof r._invNum === 'object') ? r._invNum : null;
      if (inv && Object.prototype.hasOwnProperty.call(inv, k)){
        const n = Number(inv[k]);
        return Number.isFinite(n) ? n : null;
      }
    }catch(_){ }
    try{
      const byCid = (r._invCalibrSums && typeof r._invCalibrSums === 'object' && r._invCalibrSums[k] && typeof r._invCalibrSums[k] === 'object')
        ? r._invCalibrSums[k]
        : null;
      if (byCid){
        let best = null;
        for (const v of Object.values(byCid)){
          const n = Number(v);
          if (!Number.isFinite(n) || n <= 0) continue;
          if (best == null || n > best) best = n;
        }
        if (best != null) return best;
      }
    }catch(_){ }
    try{
      const sums = _computeCalibrSumsFromCache(r, k);
      if (!sums) return null;
      let best = null;
      for (const v of sums.values()){
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) continue;
        if (best == null || n > best) best = n;
      }
      return (best == null) ? null : best;
    }catch(_){
      return null;
    }
  }

  // Bounds helper for range sliders (special inventory behavior):
  // - min/max MUST match the row-level numeric value used by filtering:
  //   rowValue = max(SUM within each calibr_id for that row).
  // - This avoids confusing bounds like "10 .. 556895" when the filter
  //   actually operates on the row-level max.
  function getFilterBoundsForKey(key, rows){
    const k = String(key || '').trim();
    if (!INV_KEYS.has(k)) return { min: 0, max: 0, count: 0 };
    const rs = Array.isArray(rows) ? rows : (Array.isArray(state.rows) ? state.rows : []);
    let min = null, max = null, count = 0;
    for (const r of rs){
      if (!r) continue;
      const rowN = getFilterNumberForRow(r, k);
      const n = Number(rowN);
      if (!Number.isFinite(n) || n <= 0) continue;
      count++;
      if (min == null || n < min) min = n;
      if (max == null || n > max) max = n;
    }
    if (min == null || max == null) return { min: 0, max: 0, count: 0 };
    return { min, max, count };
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

  function _setPending(rows, keys, on){
    (rows || []).forEach(row => {
      if (!row) return;
      try{
        row._wellPending = row._wellPending || {};
        (keys || []).forEach(k => { row._wellPending[k] = !!on; });
      }catch(_){ }
    });
  }

  function _setInventoryCellState(row, key, state){
    try{
      if (!row || !key) return;
      row._inventoryState = row._inventoryState || {};
      row._inventoryState[String(key)] = String(state || '');
    }catch(_){ }
  }

  function _coerceNum(v){
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function _fmtQty(n, unit, barcode){
    const x = _coerceNum(n);
    if (x == null || x <= 0) return '';
    const b = String(barcode || '').trim();
    if (x > 0 && x < 0.01){
      return b ? `<0.01 ${unit} (${b})` : `<0.01 ${unit}`;
    }
    const txt = x.toFixed(2);
    return b ? `${txt} ${unit} (${b})` : `${txt} ${unit}`;
  }

  function _valueForKeyFromRec(key, rec){
    if (!rec || typeof rec !== 'object') return '';
    const barcode = (rec.barcode == null) ? '' : String(rec.barcode).trim();
    if (key === KEY_SOLID){
      return _fmtQty(rec.current_weight_mg, 'mg', barcode);
    }
    if (key === KEY_LIQUID){
      return _fmtQty(rec.volume_ul, 'μL', barcode);
    }
    return '';
  }

  function _byCalibrId(rows, key){
    const out = new Map(); // calibr_id -> Array<string>
    (Array.isArray(rows) ? rows : []).forEach(rec => {
      const cid = (rec && rec.calibr_id != null) ? String(rec.calibr_id).trim() : '';
      if (!cid) return;
      const v = _valueForKeyFromRec(key, rec);
      if (!v) return;
      if (!out.has(cid)) out.set(cid, []);
      const arr = out.get(cid);
      // De-dupe within a calibr_id to avoid repeats from the CGI.
      if (arr && !arr.includes(v)) arr.push(v);
    });
    return out;
  }

	  function _formatNonLotView(row, key){
	    const sids = _rowStructureIds(row);
	    if (!sids.length) return '';
	    const outLines = [];
	    for (let i = 0; i < sids.length; i++){
	      const sid = sids[i];
	      const recs = _getCached(sid) || [];
	      const lines = [];
	      if (key === KEY_SOLID){
	        const entries = [];
	        for (const rec of recs){
	          if (!rec || typeof rec !== 'object') continue;
	          const qty = _coerceNum(rec.current_weight_mg);
	          if (qty == null || qty <= 0) continue;
	          const barcode = (rec.barcode == null) ? '' : String(rec.barcode).trim();
	          const text = _fmtQty(qty, 'mg', barcode);
	          if (!text) continue;
	          entries.push({ qty, barcode, text });
	        }
	        entries.sort((a, b) => {
	          const dq = (Number(b.qty) - Number(a.qty));
	          if (dq !== 0) return dq;
	          const ba = String(a.barcode || '');
	          const bb = String(b.barcode || '');
	          return bb.localeCompare(ba);
	        });
	        entries.forEach(e => { lines.push(e.text); });
	      }else{
	        for (const rec of recs){
	          const v = _valueForKeyFromRec(key, rec);
	          if (!v) continue;
	          lines.push(v);
	        }
	      }
	      if (lines.length){
	        outLines.push(...lines);
	      }
	      // Separator between Structure ID blocks (match WellData style).
	      if (i < sids.length - 1){
        outLines.push('');
      }
    }
    // Remove trailing separators.
    while (outLines.length && !String(outLines[outLines.length - 1] || '').trim()){
      // keep a single trailing blank only if there was content after it (not the case here)
      outLines.pop();
    }
    return outLines.join('\n');
  }

  function _formatLotView(row, key){
    const idx = (window.WellData && typeof window.WellData.ensureRowIndex === 'function')
      ? window.WellData.ensureRowIndex(row)
      : null;
    const lines = (idx && Array.isArray(idx.lines)) ? idx.lines : [];
    if (!lines.length){
      // Fallback to non-lot view if no lot layout exists.
      return _formatNonLotView(row, key);
    }

    // Build lookup maps per Structure ID block (keeps multi-structure rows correct).
    const bySid = new Map(); // structure_id -> Map<calibr_id, Array<string>>
    try{
      const sids = Array.isArray(idx.structureIds) ? idx.structureIds : _rowStructureIds(row);
      sids.forEach(sid => {
        const recs = _getCached(sid) || [];
        bySid.set(String(sid || '').trim(), _byCalibrId(recs, key));
      });
    }catch(_){ }

    const out = [];
    for (const line of lines){
      if (!line || line.kind === 'sep'){
        out.push('');
        continue;
      }
      const sid = String(line.structure_id || '').trim();
      const cid = String(line.calibr_id || '').trim();
      if (!sid || !cid){
        out.push('');
        continue;
      }
      const m = bySid.get(sid);
      const arr = m ? (m.get(cid) || []) : [];
      out.push((arr && arr.length) ? arr.join('; ') : '');
    }
    return out.join('\n');
  }

  async function _fetchStructureIds(structIds){
    const ids = (structIds || []).map(s => String(s || '').trim()).filter(Boolean);
    if (!ids.length) return;
    const resp = await fetch(API + '/inventory/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ structure_ids: ids })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      throw new Error(msg || 'Inventory request failed');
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
        if (_getCached(k) != null) return;
        _touchCache(k, []);
      }catch(_){ }
    });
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

	    let pendingKeys = Array.from(_pendingKeys);
	    _pendingKeys.clear();
	    const wantActive = pendingKeys.includes('@@active@@');
	    pendingKeys = pendingKeys.filter(k => k !== '@@active@@');
	    pendingKeys = pendingKeys.filter(k => typeof k === 'string' && INV_KEYS.has(k));
	    if (!rows.length){
	      _inFlight = false;
	      return;
	    }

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
	      const active = _activeKeysForTab(tab);
	      const activeSet = new Set(active);
	      const keys = (wantActive || !pendingKeys.length) ? active : pendingKeys.filter(k => activeSet.has(k));
	      const info = { tab, keys, colByKey, rows: [] };
	      tabInfoByTab.set(tab, info);
	      return info;
	    }

	    rowLocs.forEach(({ tab, row }) => {
	      const info = _tabInfo(tab);
	      info.rows.push(row);
	    });

	    // If none of the involved tabs has the inventory columns visible, do nothing.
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

	    // Mark pending now (renders as ellipsis in cells) for tabs that actually have these columns.
	    let pendingActive = false;
	    tabInfoByTab.forEach(info => {
	      try{
	        const ks = Array.isArray(info.keys) ? info.keys : [];
	        if (!ks.length) return;
	        _setPending(info.rows, ks, true);
	        if (info.tab && info.tab.id === activeTabId) pendingActive = true;
	      }catch(_){ }
	    });
	    if (pendingActive){
	      try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
	    }

    // Gather unique Structure IDs we need.
    const need = [];
    const needSet = new Set();
	    try{
	      rowLocs.forEach(({ row }) => {
	        const sids = _rowStructureIds(row);
	        sids.forEach(sid => {
	          if (!sid) return;
	          if (_getCached(sid) != null) return;
          if (needSet.has(sid)) return;
          needSet.add(sid);
          need.push(sid);
        });
      });
    }catch(_){ }

    // Fetch missing IDs in bounded batches (local API), with light concurrency.
	    async function runBatches(ids){
	      if (!ids.length) return true;
	      if (_hasFetchCoordinator()){
	        const out = await window.MDFetchCoordinator.fetchIds({
	          source: 'inventory',
	          ids,
	          fetchBatch: _fetchStructureIds,
	          parseError: _parseCoordinatorErrorDirective,
	          batchSize: BATCH_IDS,
	          minBatchSize: 1,
	          maxBatchSize: Math.max(1, Math.max(500, BATCH_IDS)),
	          maxConcurrency: MAX_CONC,
	          delayMs: DELAY_MS,
	          adaptive: true
	        });
	        if (!out || !out.ok){
	          try{
	            const e0 = (out && Array.isArray(out.errors) && out.errors.length && out.errors[0] && out.errors[0].message)
	              ? String(out.errors[0].message)
	              : 'Inventory request failed';
	            console.warn('Inventory batch failed:', e0);
	          }catch(_){ }
	          return false;
	        }
	        return true;
	      }
	      let i = 0;
	      const inFlight = new Set();
	      let hadError = false;

      async function launchOne(batch){
        const p = (async () => {
          try{
            await _fetchStructureIds(batch);
          }catch(e){
            hadError = true;
            try{ console.warn('Inventory batch failed:', e); }catch(_){ }
          }
        })();
        inFlight.add(p);
        try{ await p; } finally { inFlight.delete(p); }
	    }

      while (i < ids.length){
        while (i < ids.length && inFlight.size < MAX_CONC){
          const batch = ids.slice(i, i + BATCH_IDS);
          i += batch.length;
          // Fire and yield; do not block UI thread between batches.
          void launchOne(batch).catch(() => {});
          if (DELAY_MS) await new Promise(res => setTimeout(res, DELAY_MS));
        }
        if (inFlight.size){
          await Promise.race(Array.from(inFlight));
        }
      }
      if (inFlight.size) await Promise.all(Array.from(inFlight));
      return !hadError;
    }

    let fetchComplete = true;
    if (need.length){
      fetchComplete = await runBatches(need);
    }

	    // If any of the requested keys are in lot view, ensure WellData lot layout is available
	    // so calibr_id alignment works (even when no other id:/reg: columns are present).
	    try{
	      const lotRows = new Set();
	      tabInfoByTab.forEach(info => {
	        try{
	          const ks = Array.isArray(info.keys) ? info.keys : [];
	          if (!ks.length) return;
	          const colByKey = info.colByKey || new Map();
	          const needsLot = ks.some(k => {
	            const col = colByKey.get(k) || null;
	            return !!(col && col.lotView);
	          });
	          if (!needsLot) return;
	          (info.rows || []).forEach(r => { if (r) lotRows.add(r); });
	        }catch(_){ }
	      });
	      if (lotRows.size){
	        if (window.WellData && typeof window.WellData.ensureLotLayoutForRows === 'function'){
	          await window.WellData.ensureLotLayoutForRows(Array.from(lotRows));
	        }
	      }
	    }catch(_){ }

	    // Apply values into row.meta.
	    const changedTabIds = new Set();
	    tabInfoByTab.forEach(info => {
	      try{
        const ks = Array.isArray(info.keys) ? info.keys : [];
        if (!ks.length) return;
        const colByKey = info.colByKey || new Map();
        (info.rows || []).forEach(row => {
          try{
            if (!row) return;
            const sids = _rowStructureIds(row);
            let unresolved = false;
            for (let i = 0; i < sids.length; i++){
              const sid = sids[i];
              if (!sid) continue;
              if (_getCached(sid) == null){
                unresolved = true;
                break;
              }
            }
            if (unresolved && !fetchComplete){
              ks.forEach(key => {
                try{
                  row._inventoryError = row._inventoryError || {};
                  row._inventoryError[key] = true;
                  _setInventoryCellState(row, key, 'error');
                }catch(_){ }
              });
              return;
            }
            row.meta = row.meta || {};
            const invNum = _ensureInvNum(row);
            const invSums = _ensureInvCalibrSums(row);

            ks.forEach(key => {
              try{
                if (row && row._inventoryError && row._inventoryError[key]){
                  delete row._inventoryError[key];
                }
              }catch(_){ }
              const col = colByKey.get(key) || null;
              const lotView = !!(col && col.lotView);
              const text = lotView ? _formatLotView(row, key) : _formatNonLotView(row, key);

	          // Preserve placeholders in lot view when there are multiple lines.
	          if (lotView){
            try{
              const idx = (window.WellData && typeof window.WellData.ensureRowIndex === 'function')
                ? window.WellData.ensureRowIndex(row)
                : null;
              const lineCount = (idx && Array.isArray(idx.lines)) ? idx.lines.length : 0;
              if (lineCount > 1 || String(text || '').trim()){
                row.meta[key] = text;
              } else {
                try{ delete row.meta[key]; }catch(_){ row.meta[key] = ''; }
              }
	            }catch(_){
	              if (String(text || '').trim()) row.meta[key] = text;
	              else { try{ delete row.meta[key]; }catch(__){ row.meta[key] = ''; } }
	            }
              _setInventoryCellState(row, key, String(text || '').trim() ? 'resolved' : 'empty');
	            try{
	              const sums = _computeCalibrSumsFromCache(row, key);
              if (invSums){
                if (!sums){
                  try{ delete invSums[key]; }catch(_){ invSums[key] = {}; }
                } else {
                  const obj = {};
                  for (const [cid, v] of sums.entries()){
                    const n = Number(v);
                    if (Number.isFinite(n) && n > 0) obj[String(cid)] = n;
                  }
                  invSums[key] = obj;
                }
              }
              if (invNum){
                const v = getFilterNumberForRow(row, key);
                if (v == null) { try{ delete invNum[key]; }catch(_){ invNum[key] = null; } }
                else invNum[key] = v;
              }
            }catch(_){ }
	            return;
	          }

	          if (String(text || '').trim()){
	            row.meta[key] = text;
              _setInventoryCellState(row, key, 'resolved');
	            try{
              const sums = _computeCalibrSumsFromCache(row, key);
              if (invSums){
                if (!sums){
                  try{ delete invSums[key]; }catch(_){ invSums[key] = {}; }
                } else {
                  const obj = {};
                  for (const [cid, v] of sums.entries()){
                    const n = Number(v);
                    if (Number.isFinite(n) && n > 0) obj[String(cid)] = n;
                  }
                  invSums[key] = obj;
                }
              }
              if (invNum){
                const v = getFilterNumberForRow(row, key);
                if (v == null) { try{ delete invNum[key]; }catch(_){ invNum[key] = null; } }
                else invNum[key] = v;
              }
            }catch(_){ }
	          } else {
	            try{ delete row.meta[key]; }catch(_){ row.meta[key] = ''; }
	            try{ if (invNum && Object.prototype.hasOwnProperty.call(invNum, key)) delete invNum[key]; }catch(_){ }
	            try{ if (invSums && Object.prototype.hasOwnProperty.call(invSums, key)) delete invSums[key]; }catch(_){ }
              _setInventoryCellState(row, key, 'empty');
		          }
		        });
	            const tid = Number(info.tab && info.tab.id);
	            if (Number.isFinite(tid) && tid > 0) changedTabIds.add(tid);
	          }catch(_){ }
	        });
	      }catch(_){ }
	    });

	    // Auto-widen inventory columns after values are populated (widen-only; respects user widths).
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
	        const ks = Array.isArray(info.keys) ? info.keys : [];
	        if (!ks.length) return;
	        _setPending(info.rows, ks, false);
	      }catch(_){ }
	    });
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
	      // Pending flags were cleared for the active tab; repaint to drop ellipsis.
	      try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
	    }

    _inFlight = false;
    if (_pendingRows.size){
      try{ _pump(); }catch(_){ }
    }
  }

  function scheduleForRows(rows, onlyKeys){
    if (!_mdHasDbAccess()) return;
    const rs = Array.isArray(rows) ? rows : [];
    const ks = (onlyKeys && Array.isArray(onlyKeys) && onlyKeys.length) ? onlyKeys.slice() : [];
    rs.forEach(r => { if (r) _pendingRows.add(r); });
    if (ks.length){
      ks.forEach(k => { if (k) _pendingKeys.add(String(k)); });
    } else {
      _pendingKeys.add('@@active@@');
    }
    if (_timer) clearTimeout(_timer);
    _timer = setTimeout(_pump, 60);
  }

  function scheduleForAll(onlyKeys){
    if (!_mdHasDbAccess()) return;
    try{ scheduleForRows((state.rows || []).slice(), onlyKeys); }catch(_){ }
  }

  return { activeKeys, scheduleForRows, scheduleForAll, getFilterNumberForRow, getFilterBoundsForKey, keys: { solid: KEY_SOLID, liquid: KEY_LIQUID } };
})();