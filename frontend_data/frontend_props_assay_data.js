// MD_FILE_VERSION: 1.0.004 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== ACAS assay data (get_acas_data.py via /acas/assay/batch) =====
// Populates assay:* columns in the main grid based on row Structure ID(s).
window.AssayData = (function(){
  const CACHE_MAX = Math.max(64, Number(window.ASSAY_CACHE_MAX || 1024) || 1024);
  const FETCH_BATCH = Math.max(1, Number(window.ASSAY_FETCH_BATCH_SIZE || 50) || 50);
  const FETCH_CONC  = Math.max(1, Number(window.ASSAY_FETCH_CONCURRENCY || 2) || 2);
  const LOT_VIEW_LOADING_TEXT = 'Loading lot view...';

  // specKey -> Map(structure_id -> { calibr_ids:[...], results:[...], ts:number })
  const _specCache = new Map();
  // specKey -> { hasNumeric: boolean, unitsHint: string }
  const _specSummary = new Map();
  // specKey -> number (monotonic counter; used to invalidate filter caches when assay cache changes)
  const _specEpoch = new Map();
  // rowRef -> Map(assayColKey -> { epoch:number, dp:number, specEpoch:number, val:number|null })
  const _filterAvgCache = new WeakMap();

  const _NUM_RE = /^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*$/;
  const _ASSAY_VIEW_MODES = new Set(['unagg', 'unagg_date', 'lot', 'avg', 'sd', 'count', 'latest', 'earliest', 'min', 'max', 'report']);
  const _ASSAY_VIEW_KINDS = new Set(['arith', 'geo']);

  function _specEpochGet(specKey){
    const k = (specKey == null) ? '' : String(specKey);
    if (!k) return 0;
    const n = Number(_specEpoch.get(k) || 0);
    return Number.isFinite(n) ? n : 0;
  }

  function _specEpochBump(specKey){
    const k = (specKey == null) ? '' : String(specKey);
    if (!k) return;
    const cur = _specEpochGet(k);
    _specEpoch.set(k, (cur + 1) >>> 0);
  }

  function _clampDp(v, fallback = 3){
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(9, n));
  }

  function _parseNumericStrict(v){
    const s = (v == null) ? '' : String(v).trim();
    if (!s) return null;
    if (!_NUM_RE.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function _fmtFixed(n, dp){
    const d = _clampDp(dp, 3);
    if (!Number.isFinite(Number(n))) return '';
    try{
      return Number(n).toFixed(d);
    }catch(_){
      return '';
    }
  }

  function _normAssayViewKind(v){
    try{
      const s = String(v == null ? '' : v).trim().toLowerCase();
      return (s === 'geo' || s === 'geometric') ? 'geo' : 'arith';
    }catch(_){
      return 'arith';
    }
  }

  function _ymdFromMs(ms){
    const t = Number(ms);
    if (!Number.isFinite(t) || t <= 0) return '';
    try{
      const d = new Date(t);
      const y = d.getUTCFullYear();
      const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
      const da = String(d.getUTCDate()).padStart(2, '0');
      return `${y}-${mo}-${da}`;
    }catch(_){
      return '';
    }
  }

  // Debounced scheduler state
  let _timer = null;
  let _inFlight = false;
  const _pendingRows = new Set(); // Set<rowRef>
  const _pendingKeys = new Set(); // Set<string> (assay:* column keys)

  function activeKeys(){
    try{
      return (state.customCols || [])
        .map(c => c && c.key)
        .filter(k => typeof k === 'string' && k.startsWith('assay:') && k !== AVAILABLE_ASSAYS_KEY);
    }catch(_){
      return [];
    }
  }

  function _specForCol(col){
    const a = col && col.assay;
    const protocol = (a && a.protocol != null) ? String(a.protocol).trim() : '';
    const assay = (a && a.assay != null) ? String(a.assay).trim() : '';
    if (!protocol || !assay) return null;
    return { specKey: protocol + '\u0000' + assay, protocol, assay };
  }

  function _ensureSpecCache(specKey){
    if (_specCache.has(specKey)) return _specCache.get(specKey);
    const m = new Map();
    _specCache.set(specKey, m);
    while (_specCache.size > CACHE_MAX){
      const k0 = _specCache.keys().next().value;
      if (!k0) break;
      _specCache.delete(k0);
      try{ _specSummary.delete(k0); }catch(_){ }
      try{ _specEpoch.delete(k0); }catch(_){ }
    }
    return m;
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

  function _rowHasStructureId(row){
    try{
      const ids = _rowStructureIds(row);
      return !!(ids && ids.length);
    }catch(_){
      return false;
    }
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

  function _parseRecordedMs(s){
    const t = (s == null) ? '' : String(s).trim();
    // Expected: YYYY-MM-DD HH:MM:SS
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(t);
    if (!m) return 0;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const hh = Number(m[4]), mm = Number(m[5]), ss = Number(m[6]);
    if (![y, mo, d, hh, mm, ss].every(Number.isFinite)) return 0;
    const ms = Date.UTC(y, mo - 1, d, hh, mm, ss);
    return Number.isFinite(ms) ? ms : 0;
  }

  function _valText(v){
    if (v == null) return '';
    const s = String(v).trim();
    return s;
  }

  function _lotLineCount(row){
    try{
      if (!window.WellData || typeof window.WellData.ensureRowIndex !== 'function') return 0;
      const idx = window.WellData.ensureRowIndex(row);
      const lines = (idx && Array.isArray(idx.lines)) ? idx.lines : [];
      return lines.filter(l => l && l.kind !== 'sep').length;
    }catch(_){
      return 0;
    }
  }

  function _assayViewState(col){
    const v = (col && col.assayView && typeof col.assayView === 'object') ? col.assayView : {};
    const raw = (v && v.mode != null) ? String(v.mode).trim() : '';
    const fallbackMode = (col && col.lotView) ? 'lot' : 'unagg';
    const avgKind = _normAssayViewKind(v && v.avg_kind);
    const sdKind = _normAssayViewKind(v && v.sd_kind);
    let mode = (raw && _ASSAY_VIEW_MODES.has(raw)) ? raw : fallbackMode;
    // Report requires Average and SD to use the same mode; if mismatched, fall back to Average.
    if (mode === 'report' && avgKind !== sdKind) mode = 'avg';
    const extRaw = (v && v.ext_mode != null) ? String(v.ext_mode).trim() : '';
    const extMode = (extRaw === 'none' || extRaw === 'default' || extRaw === 'custom') ? extRaw : 'default';
    return {
      mode,
      avgDp: _clampDp(v && v.avg_dp, 3),
      sdDp: _clampDp(v && v.sd_dp, 3),
      avgKind,
      sdKind,
      extMode,
      extCustom: (v && v.ext_custom != null) ? String(v.ext_custom) : ''
    };
  }

  function _trimTrailingEmptyBlocks(blocks){
    const out = Array.isArray(blocks) ? blocks.slice() : [];
    while (out.length > 1){
      const last = out[out.length - 1];
      if (last && String(last).trim()) break;
      out.pop();
    }
    return out;
  }

  function _recordsBySid(row, specKey){
    const m = _specCache.get(specKey);
    if (!m) return [];
    const sids = _rowStructureIds(row);
    const out = [];
    for (const sid of sids){
      const rec = m.get(sid);
      const rs = rec && Array.isArray(rec.results) ? rec.results : [];
      out.push({ sid, results: rs });
    }
    return out;
  }

  function _unitsHintForResults(results){
    const rs = Array.isArray(results) ? results : [];
    for (let i = 0; i < rs.length; i++){
      const r = rs[i] || {};
      const u = (r && r.units != null) ? String(r.units).trim() : '';
      if (u) return u;
    }
    return '';
  }

  function _formatUnaggregated(results, withDate){
    const lines = [];
    const rs = Array.isArray(results) ? results : [];
    for (let i = 0; i < rs.length; i++){
      const r = rs[i] || {};
      const value = _valText(r && r.value);
      if (!value) continue;
      if (!withDate){
        lines.push(value);
        continue;
      }
      const ms = _parseRecordedMs(r && r.acas_recorded_date);
      const ymd = _ymdFromMs(ms);
      lines.push(ymd ? `${value} (${ymd})` : value);
    }
    return lines.join('\n');
  }

  function _numericEntries(results){
    const out = [];
    const rs = Array.isArray(results) ? results : [];
    for (let i = 0; i < rs.length; i++){
      const r = rs[i] || {};
      const value = _valText(r && r.value);
      if (!value) continue;
      const n = _parseNumericStrict(value);
      if (n == null) continue;
      const ms = _parseRecordedMs(r && r.acas_recorded_date);
      const ymd = _ymdFromMs(ms);
      out.push({ n, value, ms, ymd });
    }
    return out;
  }

  function _avgNumberForResults(results, avgDp, avgKindRaw){
    const nums = _numericEntries(results);
    const count = nums.length;
    if (!count) return null;
    const avgKind = _normAssayViewKind(avgKindRaw);
    let mean = null;
    if (avgKind === 'geo'){
      let used = 0;
      let sumLog10 = 0.0;
      for (let i = 0; i < nums.length; i++){
        const x = Number(nums[i].n);
        if (!(x > 0)) continue; // ignore non-positive values for geometric calculations
        sumLog10 += Math.log10(x);
        used += 1;
      }
      if (!used) return null;
      mean = Math.pow(10, (sumLog10 / used));
    } else {
      let sum = 0.0;
      for (let i = 0; i < nums.length; i++) sum += nums[i].n;
      mean = sum / count;
    }
    const txt = _fmtFixed(mean, avgDp);
    if (!txt) return null;
    const n = Number(txt);
    return Number.isFinite(n) ? n : null;
  }

  function _formatAggregatedForSid(results, view){
    const mode = (view && view.mode) ? String(view.mode) : 'unagg';
    if (mode === 'unagg') return { text: _formatUnaggregated(results, false), title: '' };
    if (mode === 'unagg_date') return { text: _formatUnaggregated(results, true), title: '' };

    if (mode === 'lot'){
      // Lot view is handled at the row level (needs WellData lot layout).
      return { text: '', title: '' };
    }

    const nums = _numericEntries(results);
    const count = nums.length;
    if (mode === 'count'){
      return { text: count ? String(count) : '', title: '' };
    }
    if (!count){
      return { text: '', title: '' };
    }

	    if (mode === 'latest' || mode === 'earliest'){
	      let best = null;
	      for (let i = 0; i < nums.length; i++){
	        const e = nums[i];
	        if (!best){
	          best = e;
	          continue;
	        }
	        const bestMs = Number(best.ms) || 0;
	        const eMs = Number(e.ms) || 0;
	        const bestHasDate = bestMs > 0;
	        const eHasDate = eMs > 0;
	        if (bestHasDate && !eHasDate) continue;
	        if (!bestHasDate && eHasDate){ best = e; continue; }
	        if (!bestHasDate && !eHasDate) continue;
	        if (mode === 'latest'){
	          if (eMs > bestMs) best = e;
	        } else {
	          if (eMs < bestMs) best = e;
	        }
	      }
	      const value = best ? String(best.value || '').trim() : '';
	      const title = best ? String(best.ymd || '').trim() : '';
	      return { text: value, title };
	    }

    if (mode === 'min' || mode === 'max'){
      let best = null;
      for (let i = 0; i < nums.length; i++){
        const e = nums[i];
        if (!best){
          best = e;
          continue;
        }
        if (mode === 'min'){
          if (e.n < best.n) best = e;
        } else {
          if (e.n > best.n) best = e;
        }
      }
      return { text: best ? String(best.value || '').trim() : '', title: '' };
    }

    const avgKind = _normAssayViewKind(view && view.avgKind);
    const sdKind = _normAssayViewKind(view && view.sdKind);

    // avg, sd, report
    let sum = 0.0;
    for (let i = 0; i < nums.length; i++) sum += nums[i].n;
    const mean = sum / count;

    if (mode === 'avg'){
      if (avgKind === 'geo'){
        let used = 0;
        let sumLog10 = 0.0;
        for (let i = 0; i < nums.length; i++){
          const x = Number(nums[i].n);
          if (!(x > 0)) continue;
          sumLog10 += Math.log10(x);
          used += 1;
        }
        if (!used) return { text: '', title: (count ? 'Geometric mean: no positive values.' : '') };
        const gm = Math.pow(10, (sumLog10 / used));
        return { text: _fmtFixed(gm, view && view.avgDp), title: '' };
      }
      return { text: _fmtFixed(mean, view && view.avgDp), title: '' };
    }

    if (mode === 'sd'){
      if (sdKind === 'geo'){
        let used = 0;
        let sumLog10 = 0.0;
        for (let i = 0; i < nums.length; i++){
          const x = Number(nums[i].n);
          if (!(x > 0)) continue;
          sumLog10 += Math.log10(x);
          used += 1;
        }
        if (used < 2){
          const title = (count && used === 0)
            ? 'Geometric SD: no positive values.'
            : ((count && used === 1) ? 'Geometric SD requires at least two positive values.' : '');
          return { text: '', title };
        }
        const meanLog10 = sumLog10 / used;
        let ss = 0.0;
        for (let i = 0; i < nums.length; i++){
          const x = Number(nums[i].n);
          if (!(x > 0)) continue;
          const d = Math.log10(x) - meanLog10;
          ss += d * d;
        }
        const sdLog10 = Math.sqrt(ss / used); // population SD
        const gsd = Math.pow(10, sdLog10);
        return { text: _fmtFixed(gsd, view && view.sdDp), title: '' };
      }

      if (count < 2) return { text: '', title: '' };
      let ss = 0.0;
      for (let i = 0; i < nums.length; i++){
        const d = nums[i].n - mean;
        ss += d * d;
      }
      const sd = Math.sqrt(ss / count); // population SD
      return { text: _fmtFixed(sd, view && view.sdDp), title: '' };
    }

    if (mode === 'report'){
      if (avgKind !== sdKind){
        return { text: '', title: '' };
      }

      let avg = '';
      let sdStr = '';
      let reportCount = count;
      let title = '';

      if (avgKind === 'geo'){
        let used = 0;
        let sumLog10 = 0.0;
        for (let i = 0; i < nums.length; i++){
          const x = Number(nums[i].n);
          if (!(x > 0)) continue;
          sumLog10 += Math.log10(x);
          used += 1;
        }
        if (!used) return { text: '', title: (count ? 'Geometric report: no positive values.' : '') };
        reportCount = used;
        const meanLog10 = sumLog10 / used;
        const gm = Math.pow(10, meanLog10);
        avg = _fmtFixed(gm, view && view.avgDp);
        if (!avg) return { text: '', title: '' };

        if (used >= 2){
          let ss = 0.0;
          for (let i = 0; i < nums.length; i++){
            const x = Number(nums[i].n);
            if (!(x > 0)) continue;
            const d = Math.log10(x) - meanLog10;
            ss += d * d;
          }
          const sdLog10 = Math.sqrt(ss / used);
          const gsd = Math.pow(10, sdLog10);
          sdStr = _fmtFixed(gsd, view && view.sdDp);
        }
      } else {
        avg = _fmtFixed(mean, view && view.avgDp);
        if (!avg) return { text: '', title: '' };

        if (count >= 2){
          let ss = 0.0;
          for (let i = 0; i < nums.length; i++){
            const d = nums[i].n - mean;
            ss += d * d;
          }
          const sd = Math.sqrt(ss / count);
          sdStr = _fmtFixed(sd, view && view.sdDp);
        }
      }

      let ext = '';
      const extMode = (view && view.extMode) ? String(view.extMode) : 'default';
      if (extMode === 'custom'){
        ext = String(view && view.extCustom ? view.extCustom : '').trim();
      } else if (extMode === 'default'){
        ext = _unitsHintForResults(results);
      } else {
        ext = '';
      }

      const isGeo = (avgKind === 'geo');
      let base = '';
      if (isGeo){
        base = sdStr ? `${avg} ×/÷ ${sdStr}` : `${avg}`;
      } else {
        base = sdStr ? `${avg} ± ${sdStr}` : `${avg}`;
      }
      if (ext) base = base + ' ' + ext;
      return { text: `${base} (${reportCount})`, title };
    }

    return { text: '', title: '' };
  }

  function _formatLotViewBySid(row, bySid){
    // Prefer WellData lot ordering when available (aligns with Calibr ID column).
    let lines = null;
    try{
      if (window.WellData && typeof window.WellData.ensureRowIndex === 'function'){
        const idx = window.WellData.ensureRowIndex(row);
        const ls = (idx && Array.isArray(idx.lines)) ? idx.lines : [];
        if (ls && ls.length) lines = ls;
      }
    }catch(_){ lines = null; }

    // If WellData exists but has no calibr_id-bearing lines (e.g., no lots),
    // fall back to showing values grouped by calibr_id so cells never go blank.
    try{
      if (lines && lines.length){
        const hasCid = lines.some(l => l && l.kind !== 'sep' && String(l.calibr_id || '').trim());
        if (!hasCid) lines = null;
      }
    }catch(_){ }

    function _fallback(){
      const blocks = [];
      try{
        const sids = _rowStructureIds(row);
        for (const sid of sids){
          const byCid = bySid.get(sid) || new Map();
          const cids = Array.from(byCid.keys());
          if (!cids.length){ blocks.push(''); continue; }
          const lines0 = cids.map(cid => (byCid.get(cid) || []).map(x => x.value).join('; '));
          blocks.push(lines0.join('\n'));
        }
      }catch(_){ }
      return _trimTrailingEmptyBlocks(blocks).join('\n\n');
    }

    if (!lines){
      return _fallback();
    }

    const outLines = [];
    for (const line of lines){
      if (!line || line.kind === 'sep'){
        outLines.push('');
        continue;
      }
      const sid = (line.structure_id != null) ? String(line.structure_id).trim() : '';
      const cid = (line.calibr_id != null) ? String(line.calibr_id).trim() : '';
      if (!sid || !cid){
        outLines.push('');
        continue;
      }
      const byCid = bySid.get(sid) || new Map();
      const vals = byCid.get(cid) || [];
      outLines.push(vals.map(x => x.value).join('; '));
    }
    const joined = outLines.join('\n');
    // If we had values but none matched the lot layout, fall back to stacked values.
    try{
      let hadAny = false;
      for (const byCid of bySid.values()){
        if (byCid && byCid.size){ hadAny = true; break; }
      }
      if (hadAny && String(joined).trim() === '') return _fallback();
    }catch(_){ }
    return joined;
  }

  function _formatLotView(row, specKey){
    // Build per-structure-id map: sid -> cid -> [{ms,value}]
    const bySid = new Map();
    const recs = _recordsBySid(row, specKey);
    for (const blk of recs){
      const sid = String(blk && blk.sid ? blk.sid : '').trim();
      if (!sid) continue;
      const byCid = new Map();
      const rs = Array.isArray(blk.results) ? blk.results : [];
      for (let i = 0; i < rs.length; i++){
        const r = rs[i] || {};
        const cid = (r && r.calibr_id != null) ? String(r.calibr_id).trim() : '';
        const value = _valText(r && r.value);
        if (!cid || !value) continue;
        const ms = _parseRecordedMs(r && r.acas_recorded_date);
        if (!byCid.has(cid)) byCid.set(cid, []);
        byCid.get(cid).push({ ms, value });
      }
      for (const [cid, arr] of byCid.entries()){
        arr.sort((a, b) => (b.ms || 0) - (a.ms || 0));
        byCid.set(cid, arr);
      }
      bySid.set(sid, byCid);
    }
    return _formatLotViewBySid(row, bySid);
  }

  function _formatAssayCell(row, specKey, view){
    const mode = (view && view.mode) ? String(view.mode) : 'unagg';
    if (mode === 'lot'){
      return { text: _formatLotView(row, specKey), title: '' };
    }

    const blocks = [];
    const titleBlocks = [];
    const recs = _recordsBySid(row, specKey);
    for (const blk of recs){
      const out = _formatAggregatedForSid(blk.results, view);
      blocks.push(out.text || '');
      titleBlocks.push(out.title || '');
    }

    const text = _trimTrailingEmptyBlocks(blocks).join('\n\n');
    const title = _trimTrailingEmptyBlocks(titleBlocks).join('\n\n');
    return { text, title };
  }

  function _setPending(rows, keys, on){
    (rows || []).forEach(row => {
      if (!row) return;
      try{
        row._assayPending = row._assayPending || {};
        (keys || []).forEach(k => { row._assayPending[k] = !!on; });
      }catch(_){ }
    });
  }

  function _setAssayCellState(row, colKey, state){
    try{
      if (!row || !colKey) return;
      row._assayState = row._assayState || {};
      row._assayState[String(colKey)] = String(state || '');
    }catch(_){ }
  }

  async function _fetchBatch(protocol, assay, sids){
    const ids = (sids || []).map(s => String(s || '').trim()).filter(Boolean);
    if (!ids.length) return [];

    const resp = await fetch(API + '/acas/assay/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ structure_ids: ids, protocol, assay })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      throw new Error(msg || 'Assay data request failed');
    }
    return Array.isArray(data.items) ? data.items : [];
  }

  async function _fetchSpecMissing(spec, missingSids){
    const m = _ensureSpecCache(spec.key);
    const missing = (missingSids || []).map(s => String(s || '').trim()).filter(Boolean);
    if (!missing.length){
      return true;
    }

    function applyItems(batch, items){
      const now = Date.now();
      (Array.isArray(items) ? items : []).forEach(it => {
        try{
          const sid = String(it && it.structure_id ? it.structure_id : '').trim();
          if (!sid) return;
          const rec = {
            calibr_ids: Array.isArray(it && it.calibr_ids) ? it.calibr_ids : [],
            results: Array.isArray(it && it.results) ? it.results : [],
            ts: now
          };
          m.set(sid, rec);

          // Update per-spec summary (numeric detection + default units hint).
          try{
            const specKey = String(spec && spec.key ? spec.key : '');
            if (specKey){
              const cur = _specSummary.get(specKey) || { hasNumeric: false, unitsHint: '' };
              let hasNumeric = !!cur.hasNumeric;
              let unitsHint = (cur.unitsHint == null) ? '' : String(cur.unitsHint);
              const rs = rec.results || [];
              for (let i = 0; i < rs.length; i++){
                const r = rs[i] || {};
                if (!unitsHint){
                  const u = (r && r.units != null) ? String(r.units).trim() : '';
                  if (u) unitsHint = u;
                }
                if (!hasNumeric){
                  const n = _parseNumericStrict(_valText(r && r.value));
                  if (n != null) hasNumeric = true;
                }
                if (hasNumeric && unitsHint) break;
              }
              _specSummary.set(specKey, { hasNumeric, unitsHint });
            }
          }catch(_){ }
        }catch(_){ }
      });
      // Treat omitted IDs as resolved-empty for this spec.
      (Array.isArray(batch) ? batch : []).forEach(sid => {
        try{
          const k = String(sid || '').trim();
          if (!k) return;
          if (m.has(k)) return;
          m.set(k, { calibr_ids: [k], results: [], ts: now });
        }catch(_){ }
      });
    }

    let hadError = false;
    if (_hasFetchCoordinator()){
      const out = await window.MDFetchCoordinator.fetchIds({
        source: 'assay:' + String(spec && spec.key ? spec.key : ''),
        ids: missing,
        fetchBatch: async (batch) => {
          const items = await _fetchBatch(spec.protocol, spec.assay, batch);
          applyItems(batch, items);
        },
        parseError: _parseCoordinatorErrorDirective,
        batchSize: FETCH_BATCH,
        minBatchSize: 1,
        maxBatchSize: Math.max(1, Math.max(500, FETCH_BATCH)),
        maxConcurrency: FETCH_CONC,
        delayMs: 0,
        adaptive: true
      });
      hadError = !(out && out.ok);
      if (hadError){
        try{
          const e0 = (out && Array.isArray(out.errors) && out.errors.length && out.errors[0] && out.errors[0].message)
            ? String(out.errors[0].message)
            : 'Assay data request failed';
          console.warn('Assay data batch failed:', e0);
        }catch(_){ }
      }
      try{ _specEpochBump(spec && spec.key); }catch(_){ }
      return !hadError;
    }

    const batches = [];
    for (let i = 0; i < missing.length; i += FETCH_BATCH){
      batches.push(missing.slice(i, i + FETCH_BATCH));
    }
    let cursor = 0;
    async function worker(){
      while (cursor < batches.length){
        const idx = cursor++;
        const batch = batches[idx];
        try{
          const items = await _fetchBatch(spec.protocol, spec.assay, batch);
          applyItems(batch, items);
        }catch(e){
          hadError = true;
          try{ console.warn('Assay data batch failed:', e); }catch(_){ }
        }
      }
    }
    const workers = [];
    for (let w = 0; w < FETCH_CONC; w++) workers.push(worker());
    await Promise.all(workers);
    try{ _specEpochBump(spec && spec.key); }catch(_){ }
    return !hadError;
  }

  function scheduleForRows(rows, onlyKeys){
    if (!_mdHasDbAccess()) return;
    const rs = Array.isArray(rows) ? rows : [];
    const ks = (onlyKeys && Array.isArray(onlyKeys) && onlyKeys.length) ? onlyKeys.slice() : [];
    rs.forEach(r => { if (r) _pendingRows.add(r); });
    if (ks.length){
      ks.forEach(k => { if (k) _pendingKeys.add(String(k)); });
    } else {
      try{ activeKeys().forEach(k => { if (k) _pendingKeys.add(String(k)); }); }catch(_){ }
    }
    if (_timer) clearTimeout(_timer);
    _timer = setTimeout(_pump, 80);
  }

  function scheduleForAll(onlyKeys){
    if (!_mdHasDbAccess()) return;
    try{
      scheduleForRows((state.rows || []).slice(), onlyKeys);
    }catch(_){ }
  }

  function invalidateRow(row){
    try{ if (row && row._assayPending) delete row._assayPending; }catch(_){ try{ row._assayPending = null; }catch(__){} }
  }

  function rebuildColumn(colKey){
    try{
      scheduleForAll([colKey]);
    }catch(_){ }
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

    let keys = Array.from(_pendingKeys);
    _pendingKeys.clear();
    keys = keys.filter(k => typeof k === 'string' && k.startsWith('assay:'));
    if (!rows.length || !keys.length){
      _inFlight = false;
      return;
    }

    // Resolve row->tab mapping once (robust to tab switching during awaits).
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

    // Per-tab column/spec lookup (assay:* keys are per-tab and may collide across tabs).
    const tabInfoByTab = new Map(); // tabRef -> { tab, colByKey, specByKey, keys, specKeys }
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
      const info = { tab, colByKey, specByKey: new Map(), keys: [], specKeys: new Set() };
      tabInfoByTab.set(tab, info);
      return info;
    }

    const specDetailBySpecKey = new Map(); // specKey -> { protocol, assay }
    for (const { tab } of rowLocs){
      const info = _tabInfo(tab);
      if (info._specBuilt) continue;
      info._specBuilt = true;
      keys.forEach(k => {
        const col = info.colByKey.get(k) || null;
        if (!col) return;
        const spec = _specForCol(col);
        if (!spec) return;
        info.keys.push(k);
        info.specByKey.set(k, spec);
        info.specKeys.add(spec.specKey);
        if (!specDetailBySpecKey.has(spec.specKey)){
          specDetailBySpecKey.set(spec.specKey, { protocol: spec.protocol, assay: spec.assay });
        }
      });
    }

	    // Collect all Structure IDs needed across the requested rows (by assay spec).
	    const needSidsBySpec = new Map(); // specKey -> Set<sid>
	    rowLocs.forEach(({ tab, row }) => {
	      const sids = _rowStructureIds(row);
	      if (!sids.length) return;
      const info = tabInfoByTab.get(tab);
      if (!info || !info.specKeys || !info.specKeys.size) return;
      for (const specKey of info.specKeys){
        if (!needSidsBySpec.has(specKey)) needSidsBySpec.set(specKey, new Set());
        const set0 = needSidsBySpec.get(specKey);
	        sids.forEach(sid => { if (sid) set0.add(sid); });
	      }
	    });

	    // Determine which Structure IDs are missing per spec.
	    const missingListBySpecKey = new Map(); // specKey -> string[]
	    const missingSetBySpecKey = new Map();  // specKey -> Set<string>
	    for (const [specKey, setSids] of needSidsBySpec.entries()){
	      try{
	        const det = specDetailBySpecKey.get(specKey) || null;
	        if (!det) continue;
	        const m = _ensureSpecCache(specKey);
	        const missing = [];
	        for (const sid of setSids.values()){
	          if (!m.has(sid)) missing.push(sid);
	        }
	        if (missing.length){
	          missingListBySpecKey.set(specKey, missing);
	          missingSetBySpecKey.set(specKey, new Set(missing));
	        }
	      }catch(_){ }
	    }

		    // Mark pending now (renders as ellipsis) only for cells that actually need a fetch.
		    const pendingEntries = []; // { row, keys }
		    let didMarkPending = false;
		    let pendingActive = false;
		    const changedTabIds = new Set();
		    const dirtyTabIds = new Set();
		    if (missingListBySpecKey.size){
		      rowLocs.forEach(({ tab, row }) => {
		        try{
		          if (!_rowHasStructureId(row)) return;
	          const info = tabInfoByTab.get(tab);
	          if (!info || !info.keys.length) return;
	          const sids = _rowStructureIds(row);
	          const pKeys = [];
	          for (const colKey of info.keys){
	            const spec = info.specByKey.get(colKey) || null;
	            if (!spec) continue;
	            const missSet = missingSetBySpecKey.get(spec.specKey);
	            if (!missSet || !missSet.size) continue;
	            let hit = false;
	            for (let i = 0; i < sids.length; i++){
	              if (missSet.has(sids[i])) { hit = true; break; }
	            }
	            if (hit) pKeys.push(colKey);
	          }
		          if (!pKeys.length) return;
		          _setPending([row], pKeys, true);
		          pendingEntries.push({ row, keys: pKeys });
		          didMarkPending = true;
		          if (tab && tab.id === activeTabId) pendingActive = true;
		        }catch(_){ }
		      });
		      if (didMarkPending && pendingActive){
		        try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
		      }
		    }

    // Fetch missing Structure IDs per spec (batched + concurrency-limited).
    const fetchOkBySpecKey = new Map();
    for (const [specKey, missing] of missingListBySpecKey.entries()){
      const det = specDetailBySpecKey.get(specKey) || null;
      if (!det) continue;
      const ok = await _fetchSpecMissing({ key: specKey, protocol: det.protocol, assay: det.assay }, missing);
      fetchOkBySpecKey.set(specKey, !!ok);
    }

		    // Default numeric assay columns to Average (once numeric is detected), unless the user
		    // explicitly chose a data view mode.
		    try{
	      let needsHdrRefresh = false;
	      const activeTab = (typeof getActiveTab === 'function') ? getActiveTab() : null;
	      for (const [tab, info] of tabInfoByTab.entries()){
	        if (!info || !info.keys || !info.keys.length) continue;
	        for (const colKey of info.keys){
	          const col = info.colByKey.get(colKey) || null;
	          const spec = info.specByKey.get(colKey) || null;
	          if (!col || !spec) continue;
	          const sum = _specSummary.get(spec.specKey) || null;
	          if (!sum || !sum.hasNumeric) continue;
	          const av0 = (col.assayView && typeof col.assayView === 'object') ? col.assayView : {};
	          if (av0 && av0.mode_user === true) continue;
	          const view0 = _assayViewState(col);
	          if (view0.mode !== 'unagg') continue;
	          if (!col.assayView || typeof col.assayView !== 'object') col.assayView = {};
	          col.assayView.mode = 'avg';
	          const keepUser = !!(col.assayView && col.assayView.mode_user === true);
	          const norm = _assayViewState(col);
	          col.assayView = { mode: norm.mode, avg_dp: norm.avgDp, sd_dp: norm.sdDp, ext_mode: norm.extMode, ext_custom: norm.extCustom };
	          if (keepUser) col.assayView.mode_user = true;
		          col.lotView = (norm.mode === 'lot');
		          col.autoLotView = false;
		          try{
		            const tid = Number(tab && tab.id);
		            if (Number.isFinite(tid) && tid > 0) dirtyTabIds.add(tid);
		          }catch(_){ }
		          if (activeTab && tab && tab === activeTab) needsHdrRefresh = true;
		        }
		      }
	      if (needsHdrRefresh){
	        try{ if (typeof syncCustomHeaderNames === 'function') syncCustomHeaderNames(); }catch(_){ }
	      }
	    }catch(_){ }

	    // Apply values per column key.
		    let changed = false;
		    const lotPrefetchRows = new Set(); // Set<rowRef> (tab row objects)
		    const lotPrefetchKeys = new Set(); // Set<assayColKey>
	    function _lotReady(row){
      try{
        if (window.WellData && typeof window.WellData.isLotLayoutReady === 'function'){
          return !!window.WellData.isLotLayoutReady(row);
        }
      }catch(_){ }
	      return true;
	    }

	    function _applyCellMeta(row, colKey, keepKey, text){
	      try{
	        row.meta = row.meta || {};
	        const meta = row.meta;
	        const has = Object.prototype.hasOwnProperty.call(meta, colKey);
	        if (keepKey){
	          const prev = has ? String(meta[colKey] == null ? '' : meta[colKey]) : '';
	          if (!has || prev !== text){
	            meta[colKey] = text;
	            return true;
	          }
	          return false;
	        }
	        if (has){
	          try{ delete meta[colKey]; }catch(_){ meta[colKey] = ''; }
	          return true;
	        }
	      }catch(_){ }
	      return false;
	    }

	    function _applyCellTitle(row, colKey, title){
	      try{
	        const hasTitle = !!(title && String(title).trim());
	        const t = row._assayTitle || null;
	        const has = !!(t && Object.prototype.hasOwnProperty.call(t, colKey));
	        if (hasTitle){
	          const next = String(title).trim();
	          const prev = has ? String(t[colKey] == null ? '' : t[colKey]) : '';
	          if (!has || prev !== next){
	            row._assayTitle = row._assayTitle || {};
	            row._assayTitle[colKey] = next;
	            return true;
	          }
	          return false;
	        }
	        if (has){
	          try{ delete row._assayTitle[colKey]; }catch(_){ try{ row._assayTitle[colKey] = ''; }catch(__){ } }
	          try{ if (row._assayTitle && Object.keys(row._assayTitle).length === 0) delete row._assayTitle; }catch(_){ }
	          return true;
	        }
	      }catch(_){ }
	      return false;
	    }

	    rowLocs.forEach(({ tab, row }) => {
	      try{
	        const info = tabInfoByTab.get(tab);
        if (!info || !info.keys || !info.keys.length) return;
        row.meta = row.meta || {};
        info.keys.forEach(colKey => {
          const col = info.colByKey.get(colKey) || null;
          const spec = info.specByKey.get(colKey) || null;
          if (!col || !spec) return;

          const view = _assayViewState(col);
          const wantLot = (view.mode === 'lot');
          const specMap = _specCache.get(spec.specKey) || null;
          const sidsForRow = _rowStructureIds(row);
          let unresolved = false;
          for (let i = 0; i < sidsForRow.length; i++){
            const sid = sidsForRow[i];
            if (!sid) continue;
            if (!specMap || !specMap.has(sid)){
              unresolved = true;
              break;
            }
          }
          const fetchOk = !fetchOkBySpecKey.has(spec.specKey) || !!fetchOkBySpecKey.get(spec.specKey);
          if (unresolved && !fetchOk){
            _setAssayCellState(row, colKey, 'error');
            try{
              row._assayError = row._assayError || {};
              row._assayError[colKey] = true;
            }catch(_){ }
            return;
          }
          try{
            if (row && row._assayError && row._assayError[colKey]){
              delete row._assayError[colKey];
            }
          }catch(_){ }

          // If there are no results at all for any Structure ID in this row, keep blank.
          let hasAnyResults = false;
          try{
            const recs = _recordsBySid(row, spec.specKey);
            for (let i = 0; i < recs.length; i++){
              const rs = recs[i] && Array.isArray(recs[i].results) ? recs[i].results : [];
              if (rs && rs.length){ hasAnyResults = true; break; }
            }
		          }catch(_){ hasAnyResults = false; }
			          if (!hasAnyResults){
			            _setAssayCellState(row, colKey, 'empty');
			            const metaChanged = _applyCellMeta(row, colKey, false, '');
			            const titleChanged = _applyCellTitle(row, colKey, '');
			            if (metaChanged || titleChanged){
		              changed = true;
		              try{
		                const tid = Number(tab && tab.id);
		                if (Number.isFinite(tid) && tid > 0) changedTabIds.add(tid);
		              }catch(_){ }
		            }
		            return;
		          }

		          if (wantLot && !_lotReady(row)){
		            const fallbackOut = _formatAssayCell(row, spec.specKey, { ...view, mode: 'unagg' });
		            const fallback = (fallbackOut && fallbackOut.text) ? String(fallbackOut.text) : '';
		            const msg = fallback ? (LOT_VIEW_LOADING_TEXT + '\n' + fallback) : LOT_VIEW_LOADING_TEXT;
		            lotPrefetchRows.add(row);
		            lotPrefetchKeys.add(colKey);
		            const metaChanged = _applyCellMeta(row, colKey, true, msg);
		            const titleChanged = _applyCellTitle(row, colKey, '');
		            if (metaChanged || titleChanged){
		              changed = true;
		              try{
		                const tid = Number(tab && tab.id);
		                if (Number.isFinite(tid) && tid > 0) changedTabIds.add(tid);
		              }catch(_){ }
		            }
		            return;
		          }

		          const out = _formatAssayCell(row, spec.specKey, view);
		          const txt = out && out.text ? String(out.text) : '';
		          const title = out && out.title ? String(out.title) : '';
              _setAssayCellState(row, colKey, txt ? 'resolved' : 'empty');

			          const keepMetaKey = !!(txt || (wantLot && (txt === '' && (_lotLineCount(row) > 1))));
		          const metaChanged = _applyCellMeta(row, colKey, keepMetaKey, txt);
		          const titleChanged = _applyCellTitle(row, colKey, title);
		          if (metaChanged || titleChanged){
		            changed = true;
		            try{
		              const tid = Number(tab && tab.id);
		              if (Number.isFinite(tid) && tid > 0) changedTabIds.add(tid);
		            }catch(_){ }
		          }
		        });
		      }catch(_){ }
		    });

		    if (didMarkPending){
		      pendingEntries.forEach(({ row, keys }) => {
		        try{ _setPending([row], keys, false); }catch(_){ }
		      });
		    }
		    let activeTouched = false;
    if (changedTabIds.size){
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
		    }
		    // Column view auto-defaults are tab state changes (not row-epoch changes).
		    try{
		      if (dirtyTabIds.size && window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
		        for (const id of dirtyTabIds){
		          const tid = Number(id);
		          if (!Number.isFinite(tid) || tid <= 0) continue;
		          if (changedTabIds.has(tid)) continue;
		          try{ window.MD_TABS_AUTOSAVE.markDirty(tid); }catch(_){ }
		          if (tid === activeTabId) activeTouched = true;
		        }
		      }
    }catch(_){ }
    if (activeTouched || pendingActive){
      try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
    }

    // If lot view was requested but we don't yet have well.php lot layout, prefetch it
    // in the background and reformat once ready (without auto-adding any ID columns).
    try{
      if (lotPrefetchRows.size && window.WellData && typeof window.WellData.ensureLotLayoutForRows === 'function'){
        const rs = Array.from(lotPrefetchRows);
        const ks = Array.from(lotPrefetchKeys);
        window.WellData.ensureLotLayoutForRows(rs).then(() => {
          try{
            if (!window.WellData || typeof window.WellData.isLotLayoutReady !== 'function') return;
            const readyRows = rs.filter(r => {
              try{ return !!window.WellData.isLotLayoutReady(r); }catch(_){ return false; }
            });
            if (!readyRows.length) return;
            if (ks && ks.length) scheduleForRows(readyRows, ks);
          }catch(_){ }
        }).catch(() => { /* ignore */ });
      }
    }catch(_){ }

    _inFlight = false;
    if (_pendingRows.size){
      try{ _pump(); }catch(_){ }
    }
  }

  function getColumnView(colKey){
    try{
      const key = String(colKey || '').trim();
      const col = (state.customCols || []).find(c => c && c.key === key) || null;
      if (!col) return null;
      return _assayViewState(col);
    }catch(_){
      return null;
    }
  }

	  function getColumnSummary(colKey){
    try{
      const key = String(colKey || '').trim();
      const col = (state.customCols || []).find(c => c && c.key === key) || null;
      if (!col) return { hasNumeric: false, unitsHint: '', specKey: '' };
      const spec = _specForCol(col);
      if (!spec) return { hasNumeric: false, unitsHint: '', specKey: '' };
      const sum = _specSummary.get(spec.specKey) || { hasNumeric: false, unitsHint: '' };
      // If a column is already configured into a numeric aggregation mode (e.g., imported snapshot),
      // treat it as eligible even before we see numeric values in the cache.
      let forcedNumeric = false;
      try{
        const m = (col.assayView && col.assayView.mode != null) ? String(col.assayView.mode).trim() : '';
        forcedNumeric = /^(avg|sd|count|latest|earliest|min|max|report)$/.test(m);
      }catch(_){ forcedNumeric = false; }
      return {
        hasNumeric: !!(sum.hasNumeric || forcedNumeric),
        unitsHint: (sum.unitsHint == null) ? '' : String(sum.unitsHint),
        specKey: String(spec.specKey || '')
      };
    }catch(_){
      return { hasNumeric: false, unitsHint: '', specKey: '' };
	    }
	  }

	  // Export support: fetch assay cache so Average-mode numbers can be embedded in JSON snapshots demonstrating
	  // stable filter behavior without requiring a re-fetch on import.
	  async function prefetchForExport(rows, onlyKeys, customColsOverride){
	    const rs = Array.isArray(rows) ? rows : [];
	    let keys = [];
	    try{
	      if (onlyKeys && Array.isArray(onlyKeys) && onlyKeys.length){
	        keys = onlyKeys.map(k => String(k == null ? '' : k).trim()).filter(Boolean);
	      } else {
	        keys = activeKeys();
	      }
	    }catch(_){
	      keys = [];
	    }
	    keys = keys.filter(k => typeof k === 'string' && k.startsWith('assay:') && k !== AVAILABLE_ASSAYS_KEY);
	    if (!rs.length || !keys.length) return;

	    const cols0 = Array.isArray(customColsOverride) ? customColsOverride : (Array.isArray(state.customCols) ? state.customCols : []);
	    const specDetailBySpecKey = new Map(); // specKey -> { protocol, assay }
	    const specKeys = [];
	    for (const colKey of keys){
	      const col = cols0.find(c => c && c.key === colKey) || null;
	      if (!col) continue;
	      const spec = _specForCol(col);
	      if (!spec) continue;
	      if (!specDetailBySpecKey.has(spec.specKey)){
	        specDetailBySpecKey.set(spec.specKey, { protocol: spec.protocol, assay: spec.assay });
	        specKeys.push(spec.specKey);
	      }
	    }
	    if (!specKeys.length) return;

	    // Collect all Structure IDs needed across the exported rows (by assay spec).
	    const needSidsBySpec = new Map(); // specKey -> Set<sid>
	    specKeys.forEach(specKey => { needSidsBySpec.set(specKey, new Set()); });
	    for (const row of rs){
	      if (!row) continue;
	      const sids = _rowStructureIds(row);
	      if (!sids.length) continue;
	      for (const specKey of specKeys){
	        const set0 = needSidsBySpec.get(specKey);
	        if (!set0) continue;
	        for (let i = 0; i < sids.length; i++){
	          const sid = sids[i];
	          if (sid) set0.add(sid);
	        }
	      }
	    }

	    // Determine which Structure IDs are missing per spec.
	    const missingListBySpecKey = new Map(); // specKey -> string[]
	    for (const [specKey, setSids] of needSidsBySpec.entries()){
	      const m = _ensureSpecCache(specKey);
	      const missing = [];
	      for (const sid of setSids.values()){
	        if (!m.has(sid)) missing.push(sid);
	      }
	      if (missing.length) missingListBySpecKey.set(specKey, missing);
	    }

	    // Fetch missing Structure IDs per spec (batched + concurrency-limited).
	    if (missingListBySpecKey.size && !_mdHasDbAccess()) throw new Error('No database access');
	    for (const [specKey, missing] of missingListBySpecKey.entries()){
	      const det = specDetailBySpecKey.get(specKey) || null;
	      if (!det) continue;
	      await _fetchSpecMissing({ key: specKey, protocol: det.protocol, assay: det.assay }, missing);

	      // Some backends may omit entries for Structure IDs with no assay records; cache empty blocks so
	      // future attempts don't keep re-fetching and export can still proceed with null averages.
	      let didInsert = false;
	      try{
	        const m = _ensureSpecCache(specKey);
	        const now = Date.now();
	        for (let i = 0; i < missing.length; i++){
	          const sid = missing[i];
	          if (!sid) continue;
	          if (m.has(sid)) continue;
	          m.set(sid, { calibr_ids: [], results: [], ts: now });
	          didInsert = true;
	        }
	      }catch(_){ }
	      if (didInsert){
	        try{ _specEpochBump(specKey); }catch(_){ }
	      }
	    }
	  }

	  // Export helper: compute the numeric value used by range filters for a given assay column
	  // without requiring that column to exist in the *active* tab's `state.customCols`.
	  function getFilterNumberForRowWithCols(row, colKey, customColsOverride){
	    try{
	      const key = String(colKey || '').trim();
	      if (!key || !key.startsWith('assay:') || key === AVAILABLE_ASSAYS_KEY) return null;
	      const r = row;
	      if (!r || (typeof r !== 'object' && typeof r !== 'function')) return null;

	      const cols0 = Array.isArray(customColsOverride) ? customColsOverride : (state.customCols || []);
	      const col = cols0.find(c => c && c.key === key) || null;
	      if (!col) return null;

	      // JSON exports may embed Average-mode assay values under row.meta._assayAvg[assayKey] to allow
	      // filtering to work immediately on import (before any assay cache fetch completes).
	      try{
	        const embedded = (r && r.meta && r.meta._assayAvg && typeof r.meta._assayAvg === 'object')
	          ? r.meta._assayAvg[key]
	          : null;
	        const n0 = (embedded == null) ? null : Number(embedded);
	        if (n0 != null && Number.isFinite(n0)) return n0;
	      }catch(_){ }

	      const view = _assayViewState(col);
	      const dp = (view && view.avgDp != null) ? view.avgDp : 3;
	      const avgKind = (view && view.avgKind != null) ? view.avgKind : 'arith';
	      const spec0 = _specForCol(col);
	      if (!spec0) return null;

	      const recs = _recordsBySid(r, spec0.specKey);
	      for (let i = 0; i < recs.length; i++){
	        const rs = (recs[i] && Array.isArray(recs[i].results)) ? recs[i].results : [];
	        const n = _avgNumberForResults(rs, dp, avgKind);
	        if (n != null) return n;
	      }
	      return null;
	    }catch(_){
	      return null;
	    }
	  }

		  function getFilterNumberForRow(row, colKey){
		    try{
		      const key = String(colKey || '').trim();
		      if (!key || !key.startsWith('assay:') || key === AVAILABLE_ASSAYS_KEY) return null;
	      const r = row;
      if (!r || (typeof r !== 'object' && typeof r !== 'function')) return null;

	      const col = (state.customCols || []).find(c => c && c.key === key) || null;
	      if (!col) return null;

	      const view = _assayViewState(col);
	      const dp = (view && view.avgDp != null) ? view.avgDp : 3;
	      const avgKind = (view && view.avgKind != null) ? view.avgKind : 'arith';
	      const epoch = Number(state._rowsEpoch || 0);
	      const spec0 = _specForCol(col);
	      const specEpoch = spec0 ? _specEpochGet(spec0.specKey) : 0;

      let byKey = _filterAvgCache.get(r);
	      if (!byKey){
	        byKey = new Map();
	        _filterAvgCache.set(r, byKey);
	      }

		      const cached = byKey.get(key) || null;
		      if (cached && cached.epoch === epoch && cached.dp === dp && cached.avgKind === avgKind && cached.specEpoch === specEpoch){
		        if (cached.val != null) return cached.val;
		      }

		      // JSON exports may embed Average-mode assay values under row.meta._assayAvg[assayKey] to allow
		      // filtering to work immediately on import (before any assay cache fetch completes).
		      try{
		        const embedded = (r && r.meta && r.meta._assayAvg && typeof r.meta._assayAvg === 'object')
		          ? r.meta._assayAvg[key]
		          : null;
		        const n = (embedded == null) ? null : Number(embedded);
		        if (n != null && Number.isFinite(n)){
		          byKey.set(key, { epoch, dp, avgKind, specEpoch, val: n });
		          return n;
		        }
		      }catch(_){ }

		      if (!spec0){
		        byKey.set(key, { epoch, dp, avgKind, specEpoch, val: null });
		        return null;
		      }

	      const recs = _recordsBySid(r, spec0.specKey);
	      let val = null;
	      for (let i = 0; i < recs.length; i++){
	        const rs = (recs[i] && Array.isArray(recs[i].results)) ? recs[i].results : [];
	        const n = _avgNumberForResults(rs, dp, avgKind);
        if (n == null) continue;
        val = n;
        break;
		  }

	      byKey.set(key, { epoch, dp, avgKind, specEpoch, val });
	      return val;
	    }catch(_){
	      return null;
	    }
	  }

		  function setColumnView(colKey, patch, opts){
		    try{
		      const key = String(colKey || '').trim();
		      const col = (state.customCols || []).find(c => c && c.key === key) || null;
		      if (!col) return null;
		      let prevMode = '';
		      try{ prevMode = _assayViewState(col).mode; }catch(_){ prevMode = (col && col.lotView) ? 'lot' : 'unagg'; }
		      const o = (opts && typeof opts === 'object') ? opts : {};
		      const userAction = (o.user === false) ? false : true;
		      if (!col.assayView || typeof col.assayView !== 'object') col.assayView = {};
		      const v = col.assayView;
		      const p = (patch && typeof patch === 'object') ? patch : {};
		      const modeUser = !!(v && v.mode_user === true);
		      const clearsEmbeddedAvg = Object.prototype.hasOwnProperty.call(p, 'avg_dp') || Object.prototype.hasOwnProperty.call(p, 'avg_kind');

	      if (Object.prototype.hasOwnProperty.call(p, 'mode')){
	        try{ v.mode = String(p.mode || '').trim(); }catch(_){ v.mode = 'unagg'; }
	        if (userAction) v.mode_user = true;
	      }
	      if (Object.prototype.hasOwnProperty.call(p, 'avg_dp')){
	        v.avg_dp = _clampDp(p.avg_dp, 3);
	      }
      if (Object.prototype.hasOwnProperty.call(p, 'sd_dp')){
        v.sd_dp = _clampDp(p.sd_dp, 3);
      }
      if (Object.prototype.hasOwnProperty.call(p, 'avg_kind')){
        v.avg_kind = _normAssayViewKind(p.avg_kind);
      }
      if (Object.prototype.hasOwnProperty.call(p, 'sd_kind')){
        v.sd_kind = _normAssayViewKind(p.sd_kind);
      }
      if (Object.prototype.hasOwnProperty.call(p, 'ext_mode')){
        try{ v.ext_mode = String(p.ext_mode || '').trim(); }catch(_){ v.ext_mode = 'default'; }
      }
      if (Object.prototype.hasOwnProperty.call(p, 'ext_custom')){
        try{ v.ext_custom = String(p.ext_custom == null ? '' : p.ext_custom); }catch(_){ v.ext_custom = ''; }
      }

	      // If requested, clear any embedded assay averages for this key so range filters use live (kind-aware) values.
	      if (clearsEmbeddedAvg){
	        try{
	          const rows = Array.isArray(state.rows) ? state.rows : [];
	          for (const r of rows){
	            const m = (r && r.meta && r.meta._assayAvg && typeof r.meta._assayAvg === 'object') ? r.meta._assayAvg : null;
	            if (!m) continue;
	            if (Object.prototype.hasOwnProperty.call(m, key)) delete m[key];
	          }
	        }catch(_){ }
	      }

	      // Normalize into the supported surface.
		      const norm = _assayViewState(col);
		      const modeUser2 = !!(v && v.mode_user === true) || modeUser;
		      col.assayView = { mode: norm.mode, avg_dp: norm.avgDp, sd_dp: norm.sdDp, avg_kind: norm.avgKind, sd_kind: norm.sdKind, ext_mode: norm.extMode, ext_custom: norm.extCustom };
		      if (modeUser2) col.assayView.mode_user = true;
		      // Keep legacy `lotView` in sync for header labeling.
		      col.lotView = (norm.mode === 'lot');
		      col.autoLotView = false;
		      if (prevMode !== norm.mode){
		        try{ if (typeof syncCustomHeaderNames === 'function') syncCustomHeaderNames(); }catch(_){ }
		      }

	      try{ rebuildColumn(key); }catch(_){ }
	      try{
	        window.dispatchEvent(new CustomEvent('md:assay-column-view-changed', { detail: { colKey: key, view: norm } }));
	      }catch(_){ }
	      return norm;
	    }catch(_){
	      return null;
	    }
	  }

  return { scheduleForRows, scheduleForAll, activeKeys, invalidateRow, rebuildColumn, getColumnView, getColumnSummary, prefetchForExport, getFilterNumberForRowWithCols, getFilterNumberForRow, setColumnView };
	})();