// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// Batch property computation manager
window.MOLPROP_BATCH_SIZE = 50;            // change here to adjust batch size
window.MOLPROP_BATCH_DELAY_MS = 75;        // inter-batch delay

const PropCalc = (function(){
  function activePropKeys(){ return state.customCols.filter(c => (c.key||'').startsWith('prop:')).map(c => c.key); }
  function fieldOf(k){ const m = PROP_MAP[k]; return m ? m.field : null; }

  function _activeTabTouchedByRows(rows){
    try{
      const curRows = (typeof state !== 'undefined' && state && Array.isArray(state.rows)) ? state.rows : [];
      for (const r of (Array.isArray(rows) ? rows : [])){
        if (curRows.indexOf(r) >= 0) return true;
      }
      return false;
    }catch(_){
      // Fallback: preserve previous behavior (render) on any unexpected state.
      return true;
    }
  }

  function markPending(rows, propKeys){
    (rows||[]).forEach(r => {
      if (!r || !(r.smiles||'').trim()) return;
      r._propPending = r._propPending || {};
      propKeys.forEach(k => { r._propPending[k] = true; });
    });
  }

  function rowNeedsAny(r, propKeys){
    if (!r || !(r.smiles||'').trim()) return false;
    const cache = r._propCache || {};
    for (const k of propKeys){
      if (!cache[k] || cache[k] !== r.smiles || (r.meta && (r.meta[k] === undefined || r.meta[k] === ''))){
        return true;
      }
    }
    return false;
  }

  async function requestBatch(rowsBatch, fields){
    let changed = false;
    let activeTouched = false;
    try{
      const resp = await fetch(API + "/calc/molecule_props", {
        method: "POST",
        headers: {"Content-Type":"application/json"},
        body: JSON.stringify({ rows: rowsBatch.map(r => ({ id: r.id || '', smiles: r.smiles || '' })), fields })
      });
      if (!resp.ok){
        // Mark all fields as ERROR for batch
        rowsBatch.forEach(r => {
          if (!r) return;
          r._propCache = r._propCache || {};
          activePropKeys().forEach(k => {
            if (!fields.includes(fieldOf(k))) return;
            r.meta = r.meta || {};
            const prev = r.meta[k];
            if (prev !== 'ERROR'){
              r.meta[k] = 'ERROR';
              changed = true;
            }
            if (r._propPending) r._propPending[k] = false;
          });
        });
        return;
      }
      const data = await resp.json();
      const items = Array.isArray(data.items) ? data.items : [];
      // Map results back by the request order (index-based), not id+smiles,
      // so duplicate/blank IDs and identical SMILES are handled correctly.
      for (let k = 0; k < items.length; k++){
        const it = items[k] || {};
        const r = rowsBatch[k];
        if (!r) continue;
        const vals = it.values || {};
        const err  = it.error || '';
        r.meta = r.meta || {};
        for (const k of Object.keys(PROP_MAP)){
          const f = fieldOf(k);
          if (!fields.includes(f)) continue;
          if (err){
            const prev = r.meta[k];
            if (prev !== 'ERROR') changed = true;
            r.meta[k] = 'ERROR';
          } else if (f in vals){
            const next = vals[f];
            const prev = r.meta[k];
            if (prev !== next) changed = true;
            r.meta[k] = next;
          }
          r._propCache = r._propCache || {};
          r._propCache[k] = r.smiles || '';
          if (r._propPending) r._propPending[k] = false;
        }
      }
    } catch (e){
      // Network or parse error: set ERROR for batch
      rowsBatch.forEach(r => {
        if (!r) return;
        r.meta = r.meta || {};
        activePropKeys().forEach(k => {
          if (!fields.includes(fieldOf(k))) return;
          const prev = r.meta[k];
          if (prev !== 'ERROR'){
            r.meta[k] = 'ERROR';
            changed = true;
          }
          if (r._propPending) r._propPending[k] = false;
        });
      });
    } finally {
      if (changed){
        try{
          if (typeof bumpRowsEpochForRows === 'function'){
            const info = bumpRowsEpochForRows(rowsBatch);
            activeTouched = !!(info && info.activeTouched);
          } else {
            bumpRowsEpoch();
            activeTouched = true;
          }
        }catch(_){ activeTouched = true; }
      }
    }
    // Even if values didn't change, pending flags may have flipped; re-render only if the
    // current active tab includes any of these rows.
    try{
      if (!activeTouched) activeTouched = _activeTabTouchedByRows(rowsBatch);
    }catch(_){ }
    return { changed, activeTouched };
  }

  async function scheduleForRows(rows, onlyPropKeys){
    const keys = (onlyPropKeys && onlyPropKeys.length) ? onlyPropKeys.slice() : activePropKeys();
    if (!keys.length) return;
    const fields = Array.from(new Set(keys.map(fieldOf).filter(Boolean)));
    if (!fields.length) return;
    const targets = (rows||[]).filter(r => rowNeedsAny(r, keys));
    if (!targets.length) return;
    markPending(targets, keys);
    const pendingActive = _activeTabTouchedByRows(targets);
    if (pendingActive){
      try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
    }
    const B = Number(window.MOLPROP_BATCH_SIZE || 50);
    const D = Number(window.MOLPROP_BATCH_DELAY_MS || 75);
    for (let i=0; i<targets.length; i += B){
      const batch = targets.slice(i, i+B);
      const res = await requestBatch(batch, fields);
      if (res && res.activeTouched){
        try{ render({ viewportOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
      }
      if (i + B < targets.length) await new Promise(res => setTimeout(res, D));
    }
  }

  function scheduleForAll(onlyPropKeys){ return scheduleForRows(state.rows.slice(), onlyPropKeys); }
  return { scheduleForRows, scheduleForAll, activePropKeys };
})();