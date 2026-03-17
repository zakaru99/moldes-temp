// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ===== Molecule SVG render queue (concurrency-limited) + lazy loading =====
(function(){
  const MAX = Math.max(1, Number(window.RENDER_CONCURRENCY || 10) || 10);
  const TIMEOUT_MS = Math.max(1000, Number(window.RENDER_TIMEOUT_MS || 15000) || 15000);
  const CACHE_MAX = Math.max(0, Number(window.SVG_CACHE_MAX || 2000) || 2000);
  const RETRY_BASE_MS = Math.max(50, Number(window.RENDER_RETRY_BASE_MS || 250) || 250);
  const RETRY_MAX_MS  = Math.max(RETRY_BASE_MS, Number(window.RENDER_RETRY_MAX_MS || 15000) || 15000);

  // Bounded LRU cache of rendered SVG strings (key -> SVG markup).
  const svgCache = new Map();
  function cacheGet(key){
    try{
      const v = svgCache.get(key);
      if (v == null) return null;
      // Refresh LRU
      svgCache.delete(key);
      svgCache.set(key, v);
      return v;
    }catch(_){ return null; }
  }
  function cacheSet(key, svg){
    try{
      if (!svg) return;
      if (svgCache.has(key)) svgCache.delete(key);
      svgCache.set(key, svg);
      while (svgCache.size > CACHE_MAX){
        const first = svgCache.keys().next().value;
        if (first == null) break;
        svgCache.delete(first);
      }
    }catch(_){ }
  }

  // Keep async work stable even for 10k+ jobs:
  // - no Array.shift() (O(n))
  // - dedupe queued keys before start
  // - retry until success (never "give up" with permanent blanks)
  // - throttle during imports to avoid contention (but still render visible SVGs)
  const activeKeys = new Set();         // keys currently being fetched
  const pending = new Map();            // key -> { promise, resolve, attempts, pri, job }
  const queuedPri = new Map();          // key -> 0/1 (enqueued priority)
  const hiQ = []; let hiHead = 0;
  const loQ = []; let loHead = 0;
  let active = 0;

  function isImportPaused(){
    try{
      return !!(window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive());
    }catch(_){ return false; }
  }
  function importConcurrencyCap(){
    const raw = Number(window.RENDER_CONCURRENCY_IMPORT || 5) || 5;
    const n = Math.floor(raw);
    if (!Number.isFinite(n) || n <= 0) return 5;
    return n;
  }
  function maxActiveNow(){
    if (isImportPaused()){
      return Math.max(1, Math.min(MAX, importConcurrencyCap()));
    }
    return MAX;
  }
  function trimQueues(){
    try{
      if (hiHead > 2000 && hiHead > (hiQ.length >> 1)){
        hiQ.splice(0, hiHead); hiHead = 0;
      }
      if (loHead > 2000 && loHead > (loQ.length >> 1)){
        loQ.splice(0, loHead); loHead = 0;
      }
    }catch(_){ }
  }

  function enqueueKey(key, pri){
    const p = pri ? 1 : 0;
    const prev = queuedPri.get(key);
    if (prev == null){
      (p ? hiQ : loQ).push(key);
      queuedPri.set(key, p);
      return;
    }
    if (p > prev){
      hiQ.push(key);
      queuedPri.set(key, p);
    }
  }

  function keyForMolecule(smiles){
    const L = (typeof _svgLabelKnobs === 'function') ? _svgLabelKnobs() : { atom: 1.0, other: 1.0 };
    const als = (Number.isFinite(L.atom) ? L.atom : 1.0).toFixed(3);
    const ols = (Number.isFinite(L.other) ? L.other : 1.0).toFixed(3);
    const key = 'pep|' + String(smiles||'').trim() + '|als:' + als + '|ols:' + ols;
    return { key, als, ols };
  }
  function keyForResidue(smiles, cip){
    const L = (typeof _svgLabelKnobs === 'function') ? _svgLabelKnobs() : { atom: 1.0, other: 1.0 };
    const als = (Number.isFinite(L.atom) ? L.atom : 1.0).toFixed(3);
    const ols = (Number.isFinite(L.other) ? L.other : 1.0).toFixed(3);
    const key = 'res|' + String(smiles||'').trim() + '|cip:' + String(cip||'').trim() + '|als:' + als + '|ols:' + ols;
    return { key, als, ols };
  }

  function ensurePending(key, job, pri){
    const existing = pending.get(key);
    if (existing){
      existing.pri = Math.max(existing.pri || 0, pri ? 1 : 0);
      if (job) existing.job = job;
      return existing;
    }
    let resolve;
    const promise = new Promise(res => { resolve = res; });
    const rec = { promise, resolve, attempts: 0, pri: pri ? 1 : 0, job };
    pending.set(key, rec);
    return rec;
  }

  async function fetchWithTimeout(url, payload){
    const ac = new AbortController();
    const t = setTimeout(() => { try{ ac.abort(); }catch(_){} }, TIMEOUT_MS);
    try{
      const resp = await fetch(url, {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify(payload),
        signal: ac.signal
      });
      const text = resp.ok ? await resp.text() : '';
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const s = (text || '').trim();
      // Expect actual SVG markup; treat non-SVG (e.g. HTML) as failure so it retries.
      if (!(s.startsWith('<svg') || s.startsWith('<?xml'))) throw new Error('empty-svg');
      return text;
    } finally {
      clearTimeout(t);
    }
  }

  async function fetchJob(job){
    const atom_label_scale = Number.parseFloat(job.als);
    const other_label_scale = Number.parseFloat(job.ols);
    const als = (Number.isFinite(atom_label_scale) ? atom_label_scale : 1.0);
    const ols = (Number.isFinite(other_label_scale) ? other_label_scale : 1.0);

    if (job.kind === 'pep'){
      return fetchWithTimeout(API + '/render/molecule_svg', {
        smiles: job.smiles,
        width: job.w,
        height: job.h,
        atom_label_scale: als,
        other_label_scale: ols
      });
    }
    const payload = (typeof job.cip === 'string' && job.cip)
      ? { smiles: job.smiles, cip: job.cip }
      : { smiles: job.smiles };
    payload.atom_label_scale = als;
    payload.other_label_scale = ols;
    return fetchWithTimeout(API + '/render/residue_svg', payload);
  }

  function scheduleRetry(key){
    const rec = pending.get(key);
    if (!rec) return;
    const attempts = Math.max(0, rec.attempts|0);
    const pow = Math.min(8, attempts);
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * Math.pow(2, pow));
    setTimeout(() => {
      if (!pending.has(key)) return;
      if (activeKeys.has(key)) return;
      enqueueKey(key, rec.pri || 0);
      pump();
    }, delay);
  }

  function nextQueuedKey(){
    trimQueues();
    while (hiHead < hiQ.length){
      const key = hiQ[hiHead++];
      if (!key) continue;
      const pri = queuedPri.get(key);
      if (pri !== 1) continue; // stale
      queuedPri.delete(key);
      return key;
    }
    while (loHead < loQ.length){
      const key = loQ[loHead++];
      if (!key) continue;
      const pri = queuedPri.get(key);
      if (pri !== 0) continue; // stale or promoted
      queuedPri.delete(key);
      return key;
    }
    return null;
  }

  function pump(){
    const cap = maxActiveNow();
    while (active < cap){
      const key = nextQueuedKey();
      if (!key) break;

      const cached = cacheGet(key);
      if (cached){
        const rec0 = pending.get(key);
        if (rec0){
          try{ rec0.resolve(cached); }catch(_){ }
          pending.delete(key);
        }
        continue;
      }

      const rec = pending.get(key);
      if (!rec || !rec.job) continue;
      if (activeKeys.has(key)) continue;

      active += 1;
      activeKeys.add(key);
      (async () => {
        try{
          const svg = await fetchJob(rec.job);
          if (svg){
            cacheSet(key, svg);
            try{ rec.resolve(svg); }catch(_){ }
            pending.delete(key);
          } else {
            rec.attempts = (rec.attempts|0) + 1;
            scheduleRetry(key);
          }
        }catch(_){
          rec.attempts = (rec.attempts|0) + 1;
          scheduleRetry(key);
        } finally {
          activeKeys.delete(key);
          active = Math.max(0, (active|0) - 1);
          pump();
        }
      })();
    }
  }

  // Peek helpers (used to synchronously paint cached SVGs in cells)
  window.peekMoleculeSvg = function(smiles){
    try{
      const { key } = keyForMolecule(smiles);
      return cacheGet(key) || '';
    }catch(_){ return ''; }
  };
  window.peekResidueSvg = function(smiles, cip){
    try{
      const { key } = keyForResidue(smiles, cip);
      return cacheGet(key) || '';
    }catch(_){ return ''; }
  };
  window.seedMoleculeSvg = function(smiles, svg){
    try{
      const { key } = keyForMolecule(smiles);
      cacheSet(key, String(svg || ''));
    }catch(_){ }
  };
  window.seedResidueSvg = function(smiles, cip, svg){
    try{
      const { key } = keyForResidue(smiles, cip);
      cacheSet(key, String(svg || ''));
    }catch(_){ }
  };

  // Residue SVG queue
  window.queueResidueSvg = function(smiles, cip, opts){
    const o = (opts && typeof opts === 'object') ? opts : {};
    const pri = (o.priority === 'low' || o.low) ? 0 : 1;
    const { key, als, ols } = keyForResidue(smiles, cip);
    const cached = cacheGet(key);
    if (cached) return Promise.resolve(cached);
    const rec = ensurePending(key, { key, kind: 'res', smiles, w:0, h:0, cip: (cip||''), als, ols }, pri);
    enqueueKey(key, Math.max(pri, rec.pri || 0));
    pump();
    return rec.promise;
  };

  // Molecule SVG queue for Structure thumbnails
  window.queueMoleculeSvg = function(smiles, width, height, opts){
    const o = (opts && typeof opts === 'object') ? opts : {};
    const pri = (o.priority === 'low' || o.low) ? 0 : 1;
    const { key, als, ols } = keyForMolecule(smiles);
    const cached = cacheGet(key);
    if (cached) return Promise.resolve(cached);
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    const rec = ensurePending(key, { key, kind: 'pep', smiles, w, h, cip:'', als, ols }, pri);
    enqueueKey(key, Math.max(pri, rec.pri || 0));
    pump();
    return rec.promise;
  };

  const rootEl = document.getElementById('mainGrid');
  const obs = (typeof IntersectionObserver !== 'undefined')
    ? new IntersectionObserver((entries) => {
        entries.forEach(e => {
          if (!e.isIntersecting) return;
          try{ obs.unobserve(e.target); }catch(_){ }
          try{
            const fn = e.target && (e.target._mdFetchFn || e.target._resFetchFn || e.target._peptFetchFn);
            if (typeof fn === 'function') fn();
          }catch(_){ }
        });
      }, { root: rootEl || null, rootMargin: '200px 0px', threshold: 0.01 })
    : null;

  window.scheduleResidueFetch = function(objWithSvg, td){
    try{ if (td) td.classList.add('loading'); }catch(_){ }
    const updater = async () => {
      let rendered = false;
      try{
        const svg = await queueResidueSvg(
          objWithSvg.smiles || '',
          (objWithSvg && (objWithSvg.ca_cip || objWithSvg.cip)) || ''
        );
        if (svg) objWithSvg.svg = svg;
      }catch(_){ }
      try{
        // Replace only this cell's content with the proper svg box
        const useSm = td.classList.contains('col-cap');
        const box = useSm ? svgBoxSm(objWithSvg.svg || '') : svgBox(objWithSvg.svg || '');
        td.innerHTML = '';
        td.append(box);
        rendered = true;
      }catch(_){ }
      try{ if (rendered && td) td.classList.remove('loading'); }catch(_){ }
    };
    if (obs && td){
      try{ obs.observe(td); td._mdFetchFn = updater; }catch(_){ updater(); }
      return;
    }
    updater();
  };
})();

// ===== End: Molecule render queue =====

function _mdSanitizeCellText(v){
  try{
    return (v == null) ? '' : String(v).replace(/[\t\r\n]+/g, ' ').trim();
  }catch(_){
    return '';
  }
}

function _mdMakeScrollBox(text, innerClass){
  const box = document.createElement('div');
  box.className = 'md-cell-scroll';
  const center = document.createElement('div');
  center.className = 'md-cell-center';
  const inner = document.createElement('div');
  inner.className = innerClass ? ('md-cell-inner ' + innerClass) : 'md-cell-inner';
  inner.textContent = (text == null) ? '' : String(text);
  center.append(inner);
  box.append(center);
  return { box, inner };
}

const _MD_STRUCT_CELL_HINT = 'Click once to select the cell, click twice to open the zoomed structure';

function buildSmilesCell(row, cellClass){
  const td = document.createElement('td');
  const cls = cellClass || 'col-smis';
  td.classList.add(cls);
    // For Structure column in SMILES-mode, mark so CSS can reserve space for the eye icon
    if (cls === 'col-struct'){
      try{ td.classList.add('smiles-mode'); }catch(_){}
    }

    const mode = resMode.value;
    // read-only SMILES box (wrap + vertical scroll; row height stays fixed)
    const smi = row.smiles || '';
    const sb = _mdMakeScrollBox(smi, 'mono');
    // In the Structure column, show the UX hint instead of the full SMILES tooltip.
    if (cls !== 'col-struct' && smi) sb.inner.title = smi;
    td.append(sb.box);
    try { if (!(mode === 'struct' && row && row.ann)) td.classList.add('has-text'); } catch(_) { }
  // Eye icon (top-right) to open zoomed molecule image
  try{
    const btn = document.createElement('button');
    btn.className = 'btn-eye';
    btn.title = 'View structure';
    btn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
    btn.onclick = (e)=>{ e.preventDefault(); e.stopPropagation(); try{ openMolecularZoom(row); }catch(_){ } };
    td.append(btn);
  }catch(_){ }
  // Structure column SMILES-mode should behave like a thumbnail: click opens zoom.
  if (cls === 'col-struct'){
    td.style.cursor = 'pointer';
    try{ td.title = _MD_STRUCT_CELL_HINT; }catch(_){ }
    td.ondblclick = (e)=>{ try{ e.preventDefault(); e.stopPropagation(); }catch(_){ } try{ openMolecularZoom(row); }catch(_){ } };
  }
  // Right-click on the molecule SMILES cell to open molecule-level editor menu
  try{
    td.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      showCtxMenu(ev.clientX, ev.clientY, { row });
      return false;
    });
  }catch(_){ }
  return td;
}

// ===== MW helper for Structure column (uses /calc/molecule_props with mw only) =====
const MwCalc = (function(){
  const pending = new Set();
  let scheduled = false;

  function scheduleForRow(row){
    try{
      if (!row || !(row.smiles||'').trim()) return;
      if (row._mwResolved || row._mwPending) return;
      row._mwPending = true;
      pending.add(row);
      if (!scheduled){
        scheduled = true;
        setTimeout(flush, 50);
      }
    }catch(_){}
  }

  async function flush(){
    scheduled = false;
    const batch = Array.from(pending);
    pending.clear();
    if (!batch.length) return;

    const rowsPayload = [];
    const rowRefs = [];
    for (const r of batch){
      try{
        const s = (r.smiles || '').trim();
        if (!s){
          r._mw = null; r._mwResolved = true; r._mwPending = false;
          continue;
        }
        rowRefs.push(r);
        rowsPayload.push({ id: r.id || '', smiles: s });
      }catch(_){}
    }
    if (!rowRefs.length) return;

    try{
      const resp = await fetch(API + "/calc/molecule_props", {
        method: "POST",
        headers: {"Content-Type":"application/json"},
        body: JSON.stringify({ rows: rowsPayload, fields: ["mw"] })
      });
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      const data = await resp.json();
      const items = Array.isArray(data.items) ? data.items : [];
      for (let i = 0; i < rowRefs.length; i++){
        const row = rowRefs[i];
        const it = items[i] || {};
        const vals = it.values || {};
        const err  = it.error || '';
        let mw = null;
        if (!err && vals && (vals.mw !== undefined && vals.mw !== null)){
          const num = Number(vals.mw);
          if (Number.isFinite(num)) mw = num;
        }
        row._mw = mw;
        row._mwResolved = true;
        row._mwPending = false;
      }
    }catch(_){
      rowRefs.forEach(r => {
        r._mw = null;
        r._mwResolved = true;
        r._mwPending = false;
      });
    }
    try{ render(); }catch(_){}
  }

  return { scheduleForRow };
})();

  function tdStructureCell(row){
    const td = document.createElement('td');
    td.classList.add('col-struct');

  const staged = !!(row && row._needsAssemble && Array.isArray(row._pendingEdits) && row._pendingEdits.length > 0);
    if (staged){
      // Override the right padding reserved for the eye icon so the button
      // can be truly centered within the visible cell.
      try{ td.style.paddingRight = '8px'; }catch(_){}
      const wrap = document.createElement('div');
      wrap.style.display = 'flex';
      wrap.style.alignItems = 'center';
      wrap.style.justifyContent = 'center';
      wrap.style.width = '100%';
      const btn = document.createElement('button');
      btn.textContent = 'Assemble';
      btn.className = 'primary';
      btn.onclick = async (e) => {
        e.preventDefault();
        await assembleOneRow(row);
      };
      wrap.append(btn);
      td.append(wrap);
      return td;
    }

    const s = (row && row.smiles || '').trim();
    if (!s){
      const missing = !!(row && (row._structMissing || row._structureMissing));
      if (missing){
        // Override the right padding reserved for the eye icon so the message
        // can be truly centered within the visible cell.
        try{ td.style.paddingRight = '8px'; }catch(_){}
        const wrap = document.createElement('div');
        wrap.style.display = 'flex';
        wrap.style.alignItems = 'center';
        wrap.style.justifyContent = 'center';
        wrap.style.width = '100%';
        wrap.style.height = '100%';
        const msg = document.createElement('div');
        msg.className = 'muted';
        msg.style.fontSize = '12px';
        msg.style.textAlign = 'center';
        msg.style.lineHeight = '1.2';
        msg.textContent = 'Structure is not available in the database';
        wrap.append(msg);
        td.append(wrap);
      }
      return td;
    }

    if (_structureColumnForcedSmilesMode()){
      return buildSmilesCell(row, 'col-struct');
    }

    // Use MW threshold to decide between thumbnail and SMILES-mode
    const THRESH = 8000;
    const mwKnown = !!row._mwResolved;
    const mw = row._mw;

  if (!mwKnown){
      // Request MW in the background; behave like SMILES until known
      try{ MwCalc.scheduleForRow(row); }catch(_){}
      return buildSmilesCell(row, 'col-struct');
    }

    if (!Number.isFinite(mw) || mw >= THRESH){
      // Large/unknown: behave exactly like SMILES column
      return buildSmilesCell(row, 'col-struct');
    }

    // Small molecule: render full structure thumbnail from SMILES.
    // Row height is controlled only by the user (row resize handle) or the
    // per-theme default `--row-h`; thumbnail rendering never auto-expands it.
    const boxHolder = document.createElement('div');
    boxHolder.style.display = 'flex';
    boxHolder.style.alignItems = 'center';
    boxHolder.style.justifyContent = 'center';
    boxHolder.style.width = '100%';

    let existing = '';
    try{
      if (typeof window.peekMoleculeSvg === 'function'){
        existing = window.peekMoleculeSvg(s) || '';
      }
    }catch(_){ }
    // Migration: if older code stored per-row cached SVGs, seed LRU and drop the row copy.
    try{
      if (!existing && row && typeof row._structThumbSvg === 'string' && row._structThumbSvg.trim().startsWith('<')){
        existing = row._structThumbSvg;
        try{ if (typeof window.seedMoleculeSvg === 'function') window.seedMoleculeSvg(s, existing); }catch(_){ }
        try{ delete row._structThumbSvg; }catch(_){ row._structThumbSvg = null; }
      }
    }catch(_){ }

    if (existing){
      boxHolder.append(svgBox(existing));
    } else {
      td.classList.add('loading');
      const ph = document.createElement('span');
      ph.className = 'ellipsis';
      boxHolder.append(ph);

      // Lazy-load thumbnail via molecule SVG queue (high priority for on-screen rows).
      try{
        // Cache thumb dims (avoid repeated getComputedStyle during scroll virtualization).
        const now = Date.now();
        const cache = tdStructureCell._thumbDims;
        if (!(cache && (now - (cache.t || 0)) < 1000)){
          let w = 150, h = 100;
          try{
            const cs = getComputedStyle(document.documentElement);
            const vw = parseInt(cs.getPropertyValue('--molecule-thumb-w'));
            const vh = parseInt(cs.getPropertyValue('--molecule-thumb-h'));
            if (Number.isFinite(vw) && vw > 0) w = vw;
            if (Number.isFinite(vh) && vh > 0) h = vh;
          }catch(_){ }
          tdStructureCell._thumbDims = { w, h, t: now };
        }
        const dims = tdStructureCell._thumbDims || { w:150, h:100 };
        const w = dims.w || 150;
        const h = dims.h || 100;

        const token = ((td._mdThumbToken = (td._mdThumbToken || 0) + 1));
        (async () => {
          try{
            const svg = await queueMoleculeSvg(s, w, h, { priority: 'high' });
            if (!svg) return;
            if (!td.isConnected) return;
            if ((td._mdThumbToken || 0) !== token) return;
            td.classList.remove('loading');
            const box = svgBox(svg);
            boxHolder.innerHTML = '';
            boxHolder.append(box);
          }catch(_){ }
        })();
      }catch(_){ }
    }

    td.append(boxHolder);
    // Click/ctx-menu behavior mirrors SMILES column (open zoom / context menu)
    td.style.cursor = 'pointer';
    try{ td.title = _MD_STRUCT_CELL_HINT; }catch(_){ }
    td.ondblclick = (e)=>{ try{ e.preventDefault(); e.stopPropagation(); }catch(_){ } try{ openMolecularZoom(row); }catch(_){ } };
    try{
      td.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        showCtxMenu(ev.clientX, ev.clientY, { row });
        return false;
      });
    }catch(_){}
    return td;
}

function _mdSplitStructureIdTokens(v){
  const s = (v == null) ? '' : String(v).trim();
  if (!s) return [];
  return s.split(/[,\s;]+/).map(t => t.trim()).filter(Boolean);
}

function _mdCollectRowStructureIds(row){
  const out = [];
  const seen = new Set();
  const raw = (row && Array.isArray(row._structureIds)) ? row._structureIds : [];
  for (const x of raw){
    for (const t of _mdSplitStructureIdTokens(x)){
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(t);
    }
  }
  const fallbackRaw = (row && row.id != null) ? String(row.id).trim() : '';
  for (const t of _mdSplitStructureIdTokens(fallbackRaw)){
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function _mdStructureIdLotViewText(row){
  try{
    const wd = (typeof window !== 'undefined') ? window.WellData : null;
    const idx = (wd && typeof wd.ensureRowIndex === 'function') ? wd.ensureRowIndex(row) : (row && row._wellIndex) ? row._wellIndex : null;
    const lines = (idx && Array.isArray(idx.lines)) ? idx.lines : [];
    if (!lines.length) return '';
    return lines
      .map(line => (line && line.kind === 'sep') ? '' : String((line && line.structure_id) || '').trim())
      .join('\n');
  }catch(_){
    return '';
  }
}

const GUEST_UNAVAILABLE_TEXT = 'Data unavailable in the guest mode';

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

function tdStructureId(row){
  const td = document.createElement('td');
  td.classList.add('col-id');
  const sidMsg = (row && (row._sidComment || row._acasComment)) ? String(row._sidComment || row._acasComment).trim() : '';
  const dbAccess = _mdHasDbAccess();

  // Guest mode: never show a spinner; show cached values if present, otherwise a placeholder.
  if (!dbAccess){
    if (sidMsg){
      const sb = _mdMakeScrollBox(sidMsg, 'sid-message');
      sb.inner.title = sidMsg;
      td.append(sb.box);
      return td;
    }
    const ids = _mdCollectRowStructureIds(row);
    let txt = ids.length ? ids.join('\n') : '';
    if (state.structIdLotView){
      const lotTxt = _mdStructureIdLotViewText(row);
      if (lotTxt) txt = lotTxt;
    }
    const shown = txt || '';
    const finalTxt = shown ? shown : GUEST_UNAVAILABLE_TEXT;
    const sb = _mdMakeScrollBox(finalTxt, shown ? 'mono sid-stack' : 'data-value');
    try{ if (!shown) sb.inner.classList.add('muted'); }catch(_){ }
    if (shown){
      try{ sb.inner.title = ids.length ? ids.join('\n') : 'Structure ID (read-only)'; }catch(_){ }
    } else {
      try{ sb.inner.title = GUEST_UNAVAILABLE_TEXT; }catch(_){ }
    }
    td.append(sb.box);
    return td;
  }
  if (sidMsg){
    const sb = _mdMakeScrollBox(sidMsg, 'sid-message');
    sb.inner.title = sidMsg;
    td.append(sb.box);
  } else if (row && row._idPending){
    td.classList.add('loading');
    const sb = _mdMakeScrollBox('', 'data-value');
    const span = document.createElement('span');
    span.className = 'ellipsis';
    span.title = 'Resolving Structure ID...';
    sb.inner.append(span);
    td.append(sb.box);
  } else {
    const ids = _mdCollectRowStructureIds(row);
    const txtDefault = ids.length ? ids.join('\n') : '';
    let txt = txtDefault;
    if (state.structIdLotView){
      try{
        const wd = (typeof window !== 'undefined') ? window.WellData : null;
        const ready = (wd && typeof wd.isLotLayoutReady === 'function') ? !!wd.isLotLayoutReady(row) : true;
        if (!ready){
          const msg = txtDefault ? ('Loading lot view...\n' + txtDefault) : 'Loading lot view...';
          const sb = _mdMakeScrollBox(msg, 'mono sid-stack');
          try{ sb.inner.classList.add('md-stack'); }catch(_){ }
          try{ sb.inner.title = 'Loading lot view...'; }catch(_){ }
          td.append(sb.box);
          return td;
        }
      }catch(_){ }
      const lotTxt = _mdStructureIdLotViewText(row);
      if (lotTxt) txt = lotTxt;
    }
    const sb = _mdMakeScrollBox(txt, 'mono sid-stack');
    if (txt) sb.inner.title = ids.length ? ids.join('\n') : 'Structure ID (read-only)';
    td.append(sb.box);
  }
  return td;
}

function tdVirtualId(row){
  const e = document.createElement('td');
  e.classList.add('col-id');
  const v = ((row && row.virtualId) || '').trim();
  const dbAccess = _mdHasDbAccess();
  const txt = v ? v : (dbAccess ? '' : GUEST_UNAVAILABLE_TEXT);
  const sb = _mdMakeScrollBox(txt, v ? 'mono' : 'data-value');
  if (v) sb.inner.title = 'Virtual ID (read-only)';
  else if (!dbAccess) { try{ sb.inner.classList.add('muted'); sb.inner.title = GUEST_UNAVAILABLE_TEXT; }catch(_){ } }
  e.append(sb.box);
  return e;
}

let _rowCheckboxAnchorRow = null;
let _rowCheckboxAnchorTabId = null;

function _mdVisibleRowsForCheckboxSelection(){
  try{
    const ordered = (typeof computeDisplayOrderRows === 'function') ? computeDisplayOrderRows() : null;
    if (Array.isArray(ordered)) return ordered;
  }catch(_){ }
  try{ return Array.isArray(state.rows) ? state.rows : []; }catch(_){ return []; }
}

function _mdSyncMasterSelectionFromVisibleRows(ordered){
  const vis = Array.isArray(ordered) ? ordered : _mdVisibleRowsForCheckboxSelection();
  try{
    state.masterOn = !!(vis.length && vis.every(r => r && r._sel));
  }catch(_){
    try{ state.masterOn = false; }catch(__){ }
  }
}

function _mdSyncRenderedRowSelectionUi(ordered){
  const vis = Array.isArray(ordered) ? ordered : _mdVisibleRowsForCheckboxSelection();
  try{
    const trs = Array.from(tbody.querySelectorAll('tr.md-row'));
    for (const tr of trs){
      let selected = false;
      try{
        const gi = Number(tr && tr.dataset ? tr.dataset.gi : NaN);
        const rowRef = Number.isFinite(gi) ? vis[gi] : null;
        selected = !!(rowRef && rowRef._sel);
      }catch(_){ selected = false; }
      try{ tr.classList.toggle('sel-row', selected); }catch(_){ }
      try{
        const box = tr.querySelector('td.col-sel input[type="checkbox"]');
        if (box) box.checked = selected;
      }catch(_){ }
    }
  }catch(_){ }

  try{
    const master = thead && thead.querySelector ? thead.querySelector('th.col-sel input[type="checkbox"]') : null;
    if (master) master.checked = !!state.masterOn;
  }catch(_){ }
  try{ if (typeof applyMasterHeaderHighlight === 'function') applyMasterHeaderHighlight(); }catch(_){ }
}

function _mdClearRectSelectionIfPresent(){
  try{
    if (typeof dragSel === 'undefined' || !dragSel || !dragSel.rect) return;
    if (typeof clearRectSelection === 'function'){
      clearRectSelection();
      return;
    }
    // Defensive fallback when interactions module hasn't loaded yet.
    dragSel.active = false;
    dragSel.start = null;
    dragSel.cur = null;
    dragSel.rect = null;
    dragSel.header = false;
    dragSel.anchorHeader = false;
  }catch(_){ }
}

function _mdSelectCheckboxRangeInclusive(anchorRow, targetRow){
  const vis = _mdVisibleRowsForCheckboxSelection();
  let i0 = -1;
  let i1 = -1;
  try{
    i0 = vis.indexOf(anchorRow);
    i1 = vis.indexOf(targetRow);
  }catch(_){
    i0 = -1;
    i1 = -1;
  }

  if (i0 < 0 || i1 < 0){
    try{ if (targetRow) targetRow._sel = true; }catch(_){ }
    _mdSyncMasterSelectionFromVisibleRows(vis);
    _mdSyncRenderedRowSelectionUi(vis);
    return;
  }

  const lo = Math.min(i0, i1);
  const hi = Math.max(i0, i1);
  for (let i = lo; i <= hi; i++){
    const r = vis[i];
    if (!r) continue;
    try{ r._sel = true; }catch(_){ }
  }
  _mdSyncMasterSelectionFromVisibleRows(vis);
  _mdSyncRenderedRowSelectionUi(vis);
}

function tdSelect(row, globalGi){
  const e = document.createElement('td');
  e.classList.add('col-sel');
  e.style.textAlign = 'center';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = !!row._sel;
  cb.addEventListener('click', (ev) => {
    try{ cb._mdShiftClick = !!(ev && ev.shiftKey); }catch(_){ cb._mdShiftClick = false; }
  });
  cb.addEventListener('change', () => {
    const shift = !!cb._mdShiftClick;
    cb._mdShiftClick = false;

    let sameTabAnchor = true;
    try{
      sameTabAnchor = (_rowCheckboxAnchorTabId == null) || (_rowCheckboxAnchorTabId === activeTabId);
    }catch(_){ sameTabAnchor = true; }
    const anchorRow = sameTabAnchor ? _rowCheckboxAnchorRow : null;

    if (shift){
      // Shift+click always selects in this UI (no range unselect behavior).
      try{ row._sel = true; }catch(_){ }
      try{ cb.checked = true; }catch(_){ }
      _mdClearRectSelectionIfPresent();
      // Remove persistent native checkbox focus ring after Shift+click range-select.
      try{ if (cb && typeof cb.blur === 'function') cb.blur(); }catch(_){ }
      if (anchorRow && anchorRow !== row){
        _mdSelectCheckboxRangeInclusive(anchorRow, row);
      } else {
        const ordered = _mdVisibleRowsForCheckboxSelection();
        _mdSyncMasterSelectionFromVisibleRows(ordered);
        _mdSyncRenderedRowSelectionUi(ordered);
      }
    } else {
      row._sel = cb.checked;
      if (row && row._sel) _mdClearRectSelectionIfPresent();
      // Avoid re-rendering the virtualized grid on checkbox toggle: rebuilding the tbody can
      // cause some browsers to reset the scroll position to the top.
      try{
        const tr = cb.closest ? cb.closest('tr') : null;
        if (tr && tr.classList) tr.classList.toggle('sel-row', !!row._sel);
      }catch(_){ }
      const ordered = _mdVisibleRowsForCheckboxSelection();
      _mdSyncMasterSelectionFromVisibleRows(ordered);
      _mdSyncRenderedRowSelectionUi(ordered);
    }

    // The most recently clicked checkbox becomes the anchor (Excel-like).
    _rowCheckboxAnchorRow = row || null;
    try{ _rowCheckboxAnchorTabId = activeTabId; }catch(_){ _rowCheckboxAnchorTabId = null; }
  });
  e.append(cb);
  // Row index (absolute in current display order)
  try{
    const gi = Number(globalGi);
    if (Number.isFinite(gi)){
      const num = document.createElement('div');
      num.className = 'row-num';
      num.textContent = String(gi + 1);
      e.append(num);
    }
  }catch(_){ }
  // Row height resize handle (bottom edge of the checkbox cell)
  try{
    const handle = document.createElement('div');
    handle.className = 'row-resize-handle';
    handle.title = 'Drag to change row height';
    handle.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0) return;   // left button only
      if (ev.detail > 1) return;     // ignore double-click
      ev.preventDefault();
      ev.stopPropagation();
      const minH = ensureMinRowHeightPx();
      let current = Number(state.rowHeightPx);
      if (!Number.isFinite(current) || current <= 0){
        try{ current = _gridRowHeightPx(); }catch(_){ current = minH; }
      }
      if (!Number.isFinite(current) || current <= 0) current = minH;
      current = Math.max(minH, current);
      let anchorRowFloat = null;
      try{
        const st0 = (mainGridEl && Number.isFinite(mainGridEl.scrollTop)) ? mainGridEl.scrollTop : 0;
        anchorRowFloat = st0 / Math.max(1, current);
      }catch(_){ anchorRowFloat = null; }
      rowResizeState = {
        startY: ev.clientY,
        startHeight: current,
        minHeight: minH,
        active: false,
        anchorRowFloat
      };
      document.addEventListener('mousemove', onRowResizeMove);
      document.addEventListener('mouseup', onRowResizeEnd);
    });
    e.append(handle);
  }catch(_){ }
  // Right-click on selection cell opens row actions menu
  e.oncontextmenu = (ev) => {
    ev.preventDefault();
    openRowMenu(ev.clientX, ev.clientY, row);
    return false;
  };
  return e;
}

// Auto-fit row numbers in the selection column: keep one line when possible,
// shrink font size only when needed, and fall back to wrapping if the min size
// would still overflow.
const ROW_NUM_MIN_FONT_PX = 6;
function _gridFitRowNums(){
  try{
    if (!tbody) return;
    const nums = Array.from(tbody.querySelectorAll('td.col-sel .row-num'));
    if (!nums.length) return;
    nums.forEach((el) => {
      try{
        if (!el) return;
        el.classList.remove('row-num-wrap');
        el.style.fontSize = '';
        const cw = el.clientWidth || 0;
        const sw = el.scrollWidth || 0;
        if (!cw || !sw || sw <= cw + 0.5) return;

        const cs = getComputedStyle(el);
        const base = parseFloat(cs.fontSize) || 13;
        if (!Number.isFinite(base) || base <= 0) return;

        let target = Math.floor(base * cw / sw);
        if (!Number.isFinite(target) || target <= 0) target = ROW_NUM_MIN_FONT_PX;

        if (target < ROW_NUM_MIN_FONT_PX){
          // Too small to be readable; fall back to wrapping at the normal size.
          el.classList.add('row-num-wrap');
          return;
        }

        target = Math.max(ROW_NUM_MIN_FONT_PX, Math.min(Math.floor(base), target));
        el.style.fontSize = target + 'px';

        while (target > ROW_NUM_MIN_FONT_PX && (el.scrollWidth > el.clientWidth + 0.5)){
          target -= 1;
          el.style.fontSize = target + 'px';
        }

        if (el.scrollWidth > el.clientWidth + 0.5){
          // Still doesn't fit at min size; wrap at normal size.
          el.style.fontSize = '';
          el.classList.add('row-num-wrap');
        }
      }catch(_){ }
    });
  }catch(_){ }
}

function residueKey(row, pos){
  // Prefer staged view if present
  const st = getStagedResidue(row, pos);
  const mode = resMode.value;
  if (st) {
    if (mode==='one')   return st.one   || "";
    if (mode==='three') return st.three || "";
    if (mode==='mixed') {
      const one = st.one || '';
      const baseOne = one.endsWith('*') ? one.slice(0,-1) : one;
      return (baseOne === 'X') ? (st.three || '') : (one || st.smiles || '');
    }
    return st.smiles || "";
  }
  // Fallback to original
  const ann = row.ann; if(!ann) return "";
  const res = getResAt(ann, pos); if(!res) return "";
  if (mode==='one')   return res.one   || "";
  if (mode==='three') return res.three || "";
  if (mode==='mixed'){
    const lbl = labelForMode(res, 'mixed');
    return lbl || (res.smiles || "");
  }
  return res.smiles || "";
}

function svgBoxSm(svgInput, strokeMode){
  return _makeSvgBox(svgInput, 'svgbox-sm', strokeMode);
}

function starBadge(){
  const b = document.createElement('div');
  b.className = 'star-badge';
  // Use code point to avoid embedding non-ASCII in the file
  b.textContent = String.fromCharCode(0x2605);
  b.title = 'Stapled residue';
  return b;
}

function isStarred(res){
  const has = s => typeof s === 'string' && s.includes('*');
  return has(res.one) || has(res.three) || has(res.mixed) || has(res.name);
}

function stripTrailingStar(s){
  if (typeof s !== 'string') return s;
  return s.endsWith('*') ? s.slice(0, -1) : s;
}

function tag(t){ const s=document.createElement('span'); s.className='tag'; s.textContent=t; return s; }

function smilesBox(t){ return _mdMakeScrollBox(t||'', 'mono').box; }

function formatCapLabel(raw){
  const s = (raw || '').trim();
  if (!s) return '';
  // Normalize hyphens to non-breaking hyphen for compact labeling
  let t = s.replace(/-\s*/g, '\u2011');
  // Subscript digits using Unicode subscripts (screen only)
  const subMap = { '0':'\u2080','1':'\u2081','2':'\u2082','3':'\u2083','4':'\u2084','5':'\u2085','6':'\u2086','7':'\u2087','8':'\u2088','9':'\u2089' };
  t = t.replace(/[0-9]/g, d => subMap[d] || d);
  return t;
}

function tdResidue(row, pos) {
  const e = document.createElement('td');
  e.classList.add('col-res');

  const ann = row.ann;
  const orig = ann ? getResAt(ann, pos) : null;
  const staged = getStagedResidue(row, pos);
  const res = staged || orig;

  if (!res) { e.append(document.createTextNode("")); return e; }

  const mode   = resMode.value;
  const smiles = res.smiles || "";

  if (mode === 'one' && res.one) {
    const clean = stripTrailingStar(res.one);
    const wrap = document.createElement('div');
    wrap.className = 'res-wrap';
    wrap.append(tag(clean));
    if (isStarred(res)) { const sb = starBadge(); sb.classList.add('cell'); e.append(sb); }
    e.append(wrap);

  } else if (mode === 'three' && res.three) {
    const clean = stripTrailingStar(res.three);
    const wrap = document.createElement('div');
    wrap.className = 'res-wrap';
    wrap.append(tag(clean));
    if (isStarred(res)) { const sb = starBadge(); sb.classList.add('cell'); e.append(sb); }
    e.append(wrap);

  } else if (mode === 'mixed') {
    const label = labelForMode(res, 'mixed');
    if (label) {
      const clean = stripTrailingStar(label);
      const wrap = document.createElement('div');
      wrap.className = 'res-wrap';
      wrap.append(tag(clean));
      if (isStarred(res)) { const sb = starBadge(); sb.classList.add('cell'); e.append(sb); }
      e.append(wrap);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'res-wrap';
      wrap.append(smilesBox(smiles));
      e.append(wrap);
      if (isStarred(res)) { const sb = starBadge(); sb.classList.add('cell'); e.append(sb); }
    }

  } else if (mode === 'smiles') {
    const sb = _mdMakeScrollBox(smiles, 'mono');
    if (smiles) sb.inner.title = smiles;
    e.append(sb.box);
    if (isStarred(res)) { const sb = starBadge(); sb.classList.add('cell'); e.append(sb); }

  } else if (mode === 'struct') {
    if (res.svg) {
      const box = svgBox(res.svg);
      if (isStarred(res)) box.append(starBadge());
      e.append(box);
    } else {
      const ph = document.createElement('div'); ph.className = 'ellipsis'; ph.textContent = '.';
      e.append(ph);
      try{ scheduleResidueFetch(res, e); }catch(_){ }
    }
  } else {
    const wrap = document.createElement('div');
    wrap.className = 'res-wrap';
    wrap.append(smilesBox(smiles));
    e.append(wrap);
    if (isStarred(res)) { const sb = starBadge(); sb.classList.add('cell'); e.append(sb); }
  }

  // Diff highlight vs compare ref  use the *visible* (staged-or-orig) smiles
  const refRow = state.rows.find(rr => rr._compareRef);
  if (refRow && !row._compareRef) {
    const refRes  = refRow.ann ? getResAt(refRow.ann, pos) : null;
    const refSmi  = (refRes && refRes.smiles || '').trim();
    const curSmi  = (res && res.smiles || '').trim();
    const diff = refSmi && curSmi && (refSmi !== curSmi);
    if (diff) e.classList.add('diff');
  }

  // Right click on residue opens residue-aware context menu (edit/select analogs)
  e.oncontextmenu = (ev) => {
    ev.preventDefault();
    try{ showCtxMenu(ev.clientX, ev.clientY, { row, pos, smiles }); }catch(_){ }
    return false;
  };

  return e;
}

function tdStaple(row, idx){
  const e=document.createElement('td');
  e.classList.add('col-stp');     
  const ann = row.ann;
  if(!ann){ e.append(document.createTextNode("")); return e; }
  const st = (ann.staples||[])[idx-1];
  if(!st){ e.append(document.createTextNode("")); return e; }
  const mode = resMode.value;
  if(mode!=='struct'){
    // render like SMILES column: single-line input with horizontal scroll on caret
    const smi = st.smiles || '';
    const sb = _mdMakeScrollBox(smi, 'mono');
    sb.inner.title = smi;       // full SMILES on hover
    try { sb.box.style.paddingRight = '34px'; } catch(_) { }
    e.append(sb.box);
    try { e.classList.add('has-text'); } catch(_) { }
  }
  else if(mode==='struct'){
    if (st.svg) {
      e.append(svgBox(st.svg));
    } else {
      const ph = document.createElement('div'); ph.className = 'ellipsis'; ph.textContent = '.';
      e.append(ph);
      try{ scheduleResidueFetch(st, e); }catch(_){ }
    }
  }
  // Eye button (top-right) to open staple zoom
  try{
    if ((st.smiles || '').trim()){
      const btn = document.createElement('button');
      btn.className = 'btn-eye';
      btn.title = 'View staple';
      btn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
      btn.onclick = (ev)=>{ ev.preventDefault(); try{ openStapleZoom(row, st.smiles || ''); }catch(_){ } };
      e.append(btn);
    }
  }catch(_){ }
  // Right-click on a staple opens only the staple-aware item, which triggers full peptide editor
  e.oncontextmenu = (ev) => {
    ev.preventDefault();
    try{ showCtxMenu(ev.clientX, ev.clientY, { row, stapleIdx: idx }); }catch(_){ }
    return false;
  };
  return e;
}

function tdTermCap(row, which){
  const e = document.createElement('td');
  e.classList.add('col-cap');
  const ann = row.ann || {};
  const cap = (which === 'n') ? (ann.ncap || {}) : (ann.ccap || {});
  const label = (cap && cap.label) ? String(cap.label) : '';
  const mode = resMode.value;
  if (mode === 'struct'){
    if (cap && cap.svg){
      e.append(svgBoxSm(cap.svg));
    } else if (cap && cap.smiles){
      const ph = document.createElement('div'); ph.className = 'ellipsis'; ph.textContent = '.';
      e.append(ph);
      try{ scheduleResidueFetch(cap, e); }catch(_){ }
    } else {
      const sb = _mdMakeScrollBox(formatCapLabel(label), 'cap-label');
      e.append(sb.box);
    }
  } else {
    const sb = _mdMakeScrollBox(formatCapLabel(label), 'cap-label');
    e.append(sb.box);
  }
  return e;
}

function _mdParseProtocolAssayLabel(label){
  const s = (label == null) ? '' : String(label).trim();
  if (!s) return null;
  const close = s.lastIndexOf(')');
  if (close < 0) return null;
  // Allow optional trailing units: "Protocol (Assay), uM"
  const suffix = s.slice(close + 1).trim();
  let units = '';
  if (suffix){
    if (!suffix.startsWith(',')) return null;
    units = suffix.slice(1).trim();
    if (!units) units = '';
  }
  const open = s.lastIndexOf('(', close);
  if (open < 0 || open >= close) return null;
  const protocol = s.slice(0, open).trim();
  const assay = s.slice(open + 1, close).trim();
  if (!protocol || !assay) return null;
  const base = protocol + ' (' + assay + ')';
  return { protocol, assay, units, label: units ? (base + ', ' + units) : base };
}

// ===== Available assays cell scroll persistence =====
// The grid is virtualized and re-renders cell DOM frequently; preserve the user's
// per-row scroll position for the "Available assays" cell list across renders.
const _mdAvailAssaysScroll = (typeof WeakMap === 'function') ? new WeakMap() : null;

function _mdAvailAssaysGetScroll(row){
  try{
    if (!_mdAvailAssaysScroll || !row) return null;
    const v = _mdAvailAssaysScroll.get(row);
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }catch(_){
    return null;
  }
}

function _mdAvailAssaysSetScroll(row, scrollTop){
  try{
    if (!_mdAvailAssaysScroll || !row) return;
    const n = Math.max(0, Math.floor(Number(scrollTop)));
    if (!Number.isFinite(n)) return;
    _mdAvailAssaysScroll.set(row, n);
  }catch(_){ }
}

function _gridRestoreAvailableAssaysScroll(){
  try{
    if (!_mdAvailAssaysScroll) return;
    if (!tbody) return;
    const boxes = Array.from(tbody.querySelectorAll('td.md-avail-assays .md-cell-scroll'));
    if (!boxes.length) return;
    const rowsAll = (_gridCache && Array.isArray(_gridCache.rowsAll)) ? _gridCache.rowsAll : [];
    boxes.forEach(box => {
      try{
        const tr = box.closest('tr.md-row');
        const giRaw = tr && tr.dataset ? tr.dataset.gi : null;
        const gi = Number(giRaw);
        if (!Number.isFinite(gi) || gi < 0 || gi >= rowsAll.length) return;
        const row = rowsAll[gi];
        if (!row) return;
        const st = _mdAvailAssaysGetScroll(row);
        if (st == null) return;
        if (Math.abs((box.scrollTop || 0) - st) > 0.5) box.scrollTop = st;
      }catch(_){ }
    });
  }catch(_){ }
}

function tdAvailableAssays(row, key){
  const td = document.createElement('td');
  td.classList.add('col-meta', 'md-avail-assays');

  const dbAccess = _mdHasDbAccess();
  const val = (row && row.meta && Object.prototype.hasOwnProperty.call(row.meta, key)) ? row.meta[key] : '';

  // Guest mode behavior matches other DB-backed columns: show cached values if present,
  // otherwise show the standard placeholder, and never allow clicks.
  if (!dbAccess){
    let hasVal = false;
    try{
      if (val == null) hasVal = false;
      else if (typeof val === 'string') hasVal = !!String(val).trim();
      else hasVal = true;
    }catch(_){ hasVal = false; }
    if (!hasVal){
      const sb = _mdMakeScrollBox(GUEST_UNAVAILABLE_TEXT, 'data-value');
      try{ sb.inner.classList.add('muted'); sb.inner.title = GUEST_UNAVAILABLE_TEXT; }catch(_){ }
      td.append(sb.box);
      return td;
    }
    const txt0 = String(val ?? '');
    const sb = _mdMakeScrollBox(txt0, 'data-value');
    try{ if (typeof txt0 === 'string' && txt0.includes('\n')) sb.inner.classList.add('md-stack'); }catch(_){ }
    td.append(sb.box);
    return td;
  }

  // If there is no Structure ID yet, keep the cell blank.
  const sids = _mdCollectRowStructureIds(row);
  if (!sids.length){
    return td;
  }

  const txt = (val == null) ? '' : String(val);
  const lines = txt ? txt.split('\n').map(x => String(x || '').trim()).filter(Boolean) : [];

  const isPending = !!(row && row._assayPending && row._assayPending[key]);
  const showPendingEllipsis = !!(isPending && !lines.length);
  if (showPendingEllipsis) td.classList.add('loading');

  const box = document.createElement('div');
  box.className = 'md-cell-scroll';
  const center = document.createElement('div');
  center.className = 'md-cell-center';
  const inner = document.createElement('div');
  inner.className = 'md-cell-inner data-value';
  const isNoAssays = (lines.length === 1) && (String(lines[0] || '').trim().toLowerCase() === 'no assays found');
  if (lines.length && !isNoAssays) inner.classList.add('md-avail-assays-inner');

  // Render each line as a clickable item when it looks like "Protocol (Assay)" or "Protocol (Assay), units".
  for (const line of lines){
    const div = document.createElement('div');
    div.className = 'md-avail-assays-line';
    div.textContent = line;

    const parsed = _mdParseProtocolAssayLabel(line);
    if (parsed && parsed.protocol && parsed.assay){
      div.classList.add('clickable');
      div.setAttribute('role', 'button');
      div.tabIndex = 0;
      div.title = 'Click to add this assay column';

      const add = () => {
        try{
          // Preserve the user's scroll positions (cell list + main grid) across the
          // full re-render triggered by adding a new assay column.
          try{ _mdAvailAssaysSetScroll(row, box.scrollTop); }catch(_){ }
          const gridEl = document.getElementById('mainGrid');
          const gridTop = (gridEl && Number.isFinite(gridEl.scrollTop)) ? gridEl.scrollTop : null;

          const api = (window.MD_ASSAYS && typeof window.MD_ASSAYS === 'object') ? window.MD_ASSAYS : null;
          const fn = api && typeof api.addAssayColumnInstance === 'function' ? api.addAssayColumnInstance : null;
          if (!fn) return;
          fn(parsed.protocol, parsed.assay, parsed.label, { afterKey: key });

          // Edge can clamp main-grid scrollTop to 0 during the column-add re-render.
          // Restore it in the same animation frame (after render's RAF) and re-render
          // the viewport so rows match the restored scrollTop before paint.
          if (gridEl && gridTop != null){
            requestAnimationFrame(() => {
              try{ gridEl.scrollTop = gridTop; }catch(_){ }
              try{ _gridRenderViewport(); }catch(_){ try{ render({ viewportOnly:true }); }catch(__){ } }
            });
          }
        }catch(_){ }
      };

      div.addEventListener('mousedown', (ev) => { try{ ev.stopPropagation(); }catch(_){ } });
      div.addEventListener('click', (ev) => { try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ } add(); });
      div.addEventListener('keydown', (ev) => {
        if (!ev) return;
        if (ev.key === 'Enter' || ev.key === ' '){
          try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
          add();
        }
      });
    } else {
      // Non-clickable lines (e.g., "No assays found").
      if (String(line || '').trim().toLowerCase() === 'no assays found'){
        try{ div.classList.add('muted'); }catch(_){ }
      }
    }
    inner.append(div);
  }

  if (showPendingEllipsis){
    const sp = document.createElement('span');
    sp.className = 'ellipsis';
    sp.title = 'Loading...';
    inner.append(sp);
  }

  center.append(inner);
  box.append(center);
  td.append(box);

  // Persist scroll position whenever the user scrolls inside the list.
  try{
    box.addEventListener('scroll', () => {
      try{ _mdAvailAssaysSetScroll(row, box.scrollTop); }catch(_){ }
    }, { passive:true });
  }catch(_){ }
  return td;
}

function tdCasSciFinder(row, key){
  const td = document.createElement('td');
  td.classList.add('col-meta');

  const dbAccess = _mdHasDbAccess();
  if (!dbAccess){
    const sb = _mdMakeScrollBox(GUEST_UNAVAILABLE_TEXT, 'data-value');
    try{ sb.inner.classList.add('muted'); sb.inner.title = GUEST_UNAVAILABLE_TEXT; }catch(_){ }
    td.append(sb.box);
    return td;
  }

  const curSmiles = (row && row.smiles != null) ? String(row.smiles).trim() : '';

  // If the underlying SMILES changed since the last CAS lookup, reset the cell.
  try{
    const st0 = (row && row._casSciFinder && typeof row._casSciFinder === 'object') ? row._casSciFinder : null;
    const last = (st0 && st0.input_smiles != null) ? String(st0.input_smiles).trim() : '';
    if (st0 && last && curSmiles && last !== curSmiles){
      try{ delete row._casSciFinder; }catch(_){ }
      try{ if (row._casPending && Object.prototype.hasOwnProperty.call(row._casPending, key)) delete row._casPending[key]; }catch(_){ }
      try{
        if (row && row.meta && typeof row.meta === 'object' && Object.prototype.hasOwnProperty.call(row.meta, key)){
          delete row.meta[key];
        }
      }catch(_){ try{ if (row && row.meta && typeof row.meta === 'object') row.meta[key] = ''; }catch(__){ } }
    }
  }catch(_){ }

  const st = (row && row._casSciFinder && typeof row._casSciFinder === 'object') ? row._casSciFinder : null;
  const status = (st && st.status != null) ? String(st.status).trim() : '';
  const err = (st && st.error != null) ? String(st.error) : '';
  const hits = (st && Array.isArray(st.hits)) ? st.hits : [];
  const pending = !!(row && row._casPending && row._casPending[key]);

  const box = document.createElement('div');
  box.className = 'md-cell-scroll';
  const center = document.createElement('div');
  center.className = 'md-cell-center';
  const inner = document.createElement('div');
  inner.className = 'md-cell-inner data-value md-cas-inner';

  function _stop(ev){
    try{ if (!ev) return; ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
  }

  function _mkBtn(label, opts){
    const o = (opts && typeof opts === 'object') ? opts : {};
    const btn = document.createElement('button');
    btn.className = 'md-cas-btn';
    btn.textContent = String(label || '');
    if (o.disabled) btn.disabled = true;
    if (o.title) btn.title = String(o.title || '');
    if (typeof o.onClick === 'function'){
      btn.addEventListener('mousedown', (ev) => { try{ ev.stopPropagation(); }catch(_){ } }, { passive:true });
      btn.addEventListener('click', (ev) => { _stop(ev); try{ o.onClick(ev); }catch(_){ } });
      btn.addEventListener('keydown', (ev) => {
        if (!ev) return;
        if (ev.key === 'Enter' || ev.key === ' '){
          _stop(ev);
          try{ o.onClick(ev); }catch(_){ }
        }
      });
    }
    return btn;
  }

  function _request(){
    try{
      const api = (window.CasSciFinderData && typeof window.CasSciFinderData.requestRow === 'function') ? window.CasSciFinderData : null;
      if (api) api.requestRow(row);
    }catch(_){ }
  }

  function _mkLink(url){
    const a = document.createElement('a');
    a.className = 'md-cas-link';
    a.href = String(url || '');
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = 'HERE';
    a.addEventListener('mousedown', (ev) => { try{ ev.stopPropagation(); }catch(_){ } }, { passive:true });
    a.addEventListener('click', (ev) => { try{ ev.stopPropagation(); }catch(_){ } });
    return a;
  }

  function _fmtSim(v){
    const n = Number(v);
    if (!Number.isFinite(n)) return '0.00';
    return n.toFixed(2);
  }

  // Empty SMILES: disabled Request with tooltip.
  if (!curSmiles){
    inner.append(_mkBtn('Request', { disabled:true, title:'No SMILES in this row' }));
    center.append(inner); box.append(center); td.append(box);
    return td;
  }

  // Invalid SMILES: disabled Request with tooltip (after backend validation).
  if (status === 'invalid_smiles'){
    inner.append(_mkBtn('Request', { disabled:true, title:'Invalid SMILES' }));
    center.append(inner); box.append(center); td.append(box);
    return td;
  }

  // Pending: show disabled Request + ellipsis.
  if (pending || status === 'pending'){
    td.classList.add('loading');
    const sb = _mdMakeScrollBox('', 'data-value');
    const span = document.createElement('span');
    span.className = 'ellipsis';
    span.title = 'Requesting CAS SciFinder info...';
    sb.inner.append(span);
    td.append(sb.box);
    return td;
  }

  // Error: show message + Retry button.
  if (status === 'error'){
    const msg = document.createElement('div');
    msg.className = 'md-cas-msg';
    msg.textContent = 'CAS info request error';
    if (err) msg.title = err;
    inner.append(msg);
    inner.append(_mkBtn('Retry', { onClick:_request }));
    center.append(inner); box.append(center); td.append(box);
    return td;
  }

  // Initial state: no lookup performed yet.
  if (!status){
    inner.append(_mkBtn('Request', { onClick:_request }));
    center.append(inner); box.append(center); td.append(box);
    return td;
  }

  // No hits (explicit).
  if (status === 'none'){
    const msg = document.createElement('div');
    msg.className = 'md-cas-msg';
    msg.textContent = 'No match found';
    inner.append(msg);
    center.append(inner); box.append(center); td.append(box);
    return td;
  }

  // Exact hit.
  if (status === 'exact'){
    const h0 = hits[0] || {};
    const url = (h0 && h0.scifinder_link != null) ? String(h0.scifinder_link) : '';
    const line = document.createElement('div');
    line.className = 'md-cas-line';
    line.append(document.createTextNode('Exact match was found, more info is '));
    if (url) line.append(_mkLink(url));
    inner.append(line);
    center.append(inner); box.append(center); td.append(box);
    return td;
  }

  // Similar hits (ranked).
  if (status === 'similar'){
    if (!hits.length){
      const msg = document.createElement('div');
      msg.className = 'md-cas-msg';
      msg.textContent = 'No match found';
      inner.append(msg);
      center.append(inner); box.append(center); td.append(box);
      return td;
    }
    for (let i = 0; i < hits.length; i++){
      const h = hits[i] || {};
      const sim = _fmtSim(h.similarity_score);
      const url = (h && h.scifinder_link != null) ? String(h.scifinder_link) : '';
      const line = document.createElement('div');
      line.className = 'md-cas-line';
      line.append(document.createTextNode('#' + String(i + 1) + ' analog (' + sim + ' similarity), more info is '));
      if (url) line.append(_mkLink(url));
      inner.append(line);
    }
    center.append(inner);
    box.append(center);
    td.append(box);
    return td;
  }

  // Unknown state: allow user to request again.
  inner.append(_mkBtn('Request', { onClick:_request }));
  center.append(inner);
  box.append(center);
  td.append(box);
  return td;
}

function _mdIsPkReportStudyExistsCol(col){
  try{
    if (!col || typeof col !== 'object') return false;
    const a = col.assay && typeof col.assay === 'object' ? col.assay : null;
    const p = a && a.protocol != null ? String(a.protocol).trim() : '';
    const s = a && a.assay != null ? String(a.assay).trim() : '';
    if (p || s) return (p === 'PK report' && s === 'Study Exists');
    const name = col.name != null ? String(col.name).trim() : '';
    return name === 'PK report (Study Exists)';
  }catch(_){
    return false;
  }
}

function _mdIsQcResultsQcDataCol(col){
  try{
    if (!col || typeof col !== 'object') return false;
    const a = col.assay && typeof col.assay === 'object' ? col.assay : null;
    const p = a && a.protocol != null ? String(a.protocol).trim() : '';
    const s = a && a.assay != null ? String(a.assay).trim() : '';
    if (p || s) return (p === 'QC Results' && s === 'QC Data');
    const name = col.name != null ? String(col.name).trim() : '';
    return name === 'QC Results (QC Data)';
  }catch(_){
    return false;
  }
}

function _mdExtractHttpLinksFromHtmlAnchors(raw){
  const out = [];
  const s = (raw == null) ? '' : String(raw);
  if (!s || !s.includes('<a')) return out;
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(s))){
    const attrs = m[1] || '';
    const body = m[2] || '';
    let href = '';
    try{
      const hm = attrs.match(/\bhref\s*=\s*(?:\"([^\"]*)\"|'([^']*)'|([^\s>]+))/i);
      href = hm ? (hm[1] || hm[2] || hm[3] || '') : '';
    }catch(_){ href = ''; }
    href = String(href || '').trim();
    if (!href) continue;
    const low = href.toLowerCase();
    if (!(low.startsWith('http://') || low.startsWith('https://'))) continue;

    let text = '';
    try{ text = String(body || '').replace(/<[^>]*>/g, '').trim(); }catch(_){ text = ''; }
    if (!text){
      try{
        const u = new URL(href);
        const q = u.searchParams.get('search');
        if (q) text = q;
      }catch(_){ }
    }
    if (!text) text = href;
    out.push({ href, text });
  }
  return out;
}

function _mdRenderStackedLinks(container, links){
  if (!container) return;
  const list = Array.isArray(links) ? links : [];
  if (!list.length) return;
  container.textContent = '';
  for (let i = 0; i < list.length; i++){
    const item = list[i] || {};
    const href = (item && item.href != null) ? String(item.href).trim() : '';
    if (!href) continue;
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = (item && item.text != null) ? String(item.text) : href;
    a.addEventListener('mousedown', (ev) => { try{ ev.stopPropagation(); }catch(_){ } }, { passive:true });
    a.addEventListener('click', (ev) => { try{ ev.stopPropagation(); }catch(_){ } });
    container.append(a);
    if (i !== list.length - 1) container.append(document.createElement('br'));
  }
}

function _mdIsEditableMetaColumn(col){
  try{
    if (!col) return false;
    const key = String(col.key || '').trim();
    if (!key) return false;
    // Add-data derived/system columns are read-only.
    if (/^(prop:|id:|reg:|assay:)/.test(key)) return false;
    return true;
  }catch(_){
    return false;
  }
}

function _mdCommitEditableMetaCellValue(row, col, rawText){
  try{
    if (!row || !_mdIsEditableMetaColumn(col)) return false;
    const key = String(col && col.key ? col.key : '').trim();
    if (!key) return false;
    const kind = (col && col.kind) ? String(col.kind) : 'num';

    row.meta = row.meta || {};
    const raw = _mdSanitizeCellText(rawText == null ? '' : String(rawText));

    if (kind === 'text'){
      if (raw === ''){
        if (Object.prototype.hasOwnProperty.call(row.meta, key)){
          delete row.meta[key];
          return true;
        }
        return false;
      }
      if (row.meta[key] !== raw){
        row.meta[key] = raw;
        return true;
      }
      return false;
    }

    if (raw === ''){
      if (Object.prototype.hasOwnProperty.call(row.meta, key)){
        delete row.meta[key];
        return true;
      }
      return false;
    }

    const num = Number(raw);
    if (Number.isFinite(num)){
      if (row.meta[key] !== num){
        row.meta[key] = num;
        return true;
      }
      return false;
    }

    if (Object.prototype.hasOwnProperty.call(row.meta, key)){
      delete row.meta[key];
      return true;
    }
    return false;
  }catch(_){
    return false;
  }
}

function _mdSelectAllNodeText(node){
  try{
    if (!node) return;
    const r = document.createRange();
    r.selectNodeContents(node);
    const sel = window.getSelection && window.getSelection();
    if (!sel) return;
    sel.removeAllRanges();
    sel.addRange(r);
  }catch(_){ }
}

function _mdPlaceCaretAtEnd(node){
  try{
    if (!node) return;
    const r = document.createRange();
    r.selectNodeContents(node);
    r.collapse(false);
    const sel = window.getSelection && window.getSelection();
    if (!sel) return;
    sel.removeAllRanges();
    sel.addRange(r);
  }catch(_){ }
}

function _mdOpenMetaInlineEditor(inner, row, col, opts){
  try{
    if (!inner || inner.isContentEditable) return false;
    if (!row || !_mdIsEditableMetaColumn(col)) return false;

    const cfg = opts || {};
    const hasReplaceText = Object.prototype.hasOwnProperty.call(cfg, 'replaceText');
    const replaceText = hasReplaceText ? _mdSanitizeCellText(cfg.replaceText == null ? '' : String(cfg.replaceText)) : '';
    const selectAllOnOpen = !hasReplaceText && (cfg.selectAllOnOpen !== false);

    const orig = inner.textContent || '';
    let canceled = false;

    function cleanup(){
      try{ inner.contentEditable = 'false'; }catch(_){ }
      try{ inner.removeEventListener('keydown', onKeyDown); }catch(_){ }
      try{ inner.removeEventListener('paste', onPaste); }catch(_){ }
      try{ inner.removeEventListener('blur', onBlur); }catch(_){ }
    }

    function commit(){
      const changed = _mdCommitEditableMetaCellValue(row, col, inner.textContent || '');
      if (changed){
        bumpRowsEpoch();
      }
      render();
    }

    function onKeyDown(e2){
      try{
        if (!e2) return;
        if (e2.key === 'Escape'){
          canceled = true;
          inner.textContent = orig;
          e2.preventDefault();
          e2.stopPropagation();
          inner.blur();
          return;
        }
        if (e2.key === 'Enter'){
          e2.preventDefault();
          e2.stopPropagation();
          inner.blur();
          return;
        }
      }catch(_){ }
    }

    function onPaste(e2){
      try{
        const data = (e2.clipboardData || window.clipboardData);
        if (!data) return;
        const text = data.getData('text');
        if (!text) return;
        e2.preventDefault();
        const clean = _mdSanitizeCellText(text);
        try{
          document.execCommand && document.execCommand('insertText', false, clean);
        }catch(_){
          inner.textContent = clean;
        }
      }catch(_){ }
    }

    function onBlur(){
      cleanup();
      if (!canceled) commit();
    }

    inner.contentEditable = 'true';
    inner.spellcheck = false;
    inner.addEventListener('keydown', onKeyDown);
    inner.addEventListener('paste', onPaste);
    inner.addEventListener('blur', onBlur, { once:true });

    if (hasReplaceText){
      inner.textContent = replaceText;
    }

    try{ inner.focus(); }catch(_){ }
    if (hasReplaceText){
      _mdPlaceCaretAtEnd(inner);
    } else if (selectAllOnOpen){
      _mdSelectAllNodeText(inner);
    }
    return true;
  }catch(_){
    return false;
  }
}

function _mdBeginMetaCellInlineEditByCoord(coord, opts){
  try{
    const r = Number(coord && coord.r);
    const c = Number(coord && coord.c);
    if (!Number.isInteger(r) || !Number.isInteger(c)) return false;

    const cols = (typeof getColMap === 'function') ? getColMap() : [];
    const spec = Array.isArray(cols) ? cols[c] : null;
    if (!spec || spec.type !== 'meta') return false;

    const col = (state.customCols && state.customCols[spec.j]) ? state.customCols[spec.j] : null;
    if (!_mdIsEditableMetaColumn(col)) return false;

    let ordered = [];
    try{ ordered = computeDisplayOrderRows(); }catch(_){ ordered = Array.isArray(state.rows) ? state.rows : []; }
    if (!Array.isArray(ordered) || r < 0 || r >= ordered.length) return false;
    const row = ordered[r];
    if (!row) return false;

    const findInner = () => {
      try{
        const tr = tbody ? tbody.querySelector('tr.md-row[data-gi="' + String(r) + '"]') : null;
        if (!tr) return null;
        const tds = Array.from(tr.children || []);
        const td = tds[c] || tr.querySelector('td[data-ci="' + String(c) + '"]');
        if (!td) return null;
        return td.querySelector('.md-cell-inner.md-editable');
      }catch(_){
        return null;
      }
    };

    let inner = findInner();
    if (!inner){
      try{ render({ viewportOnly:true }); }catch(_){ }
      inner = findInner();
    }
    if (!inner) return false;
    return !!_mdOpenMetaInlineEditor(inner, row, col, opts || {});
  }catch(_){
    return false;
  }
}

try{ window._mdBeginMetaCellInlineEditByCoord = _mdBeginMetaCellInlineEditByCoord; }catch(_){ }

function tdMeta(row, j){
  const col = state.customCols[j] || {};
  const key = col.key;
  const kind = col.kind || 'num';   // default old columns to numeric

  if (key === 'id:structure_id'){
    return tdStructureId(row);
  }

  if (key === 'assay:available'){
    return tdAvailableAssays(row, key);
  }

  if (key === 'reg:cas_scifinder_info'){
    return tdCasSciFinder(row, key);
  }

  const td = document.createElement('td');
  td.classList.add('col-meta');
  const val = (key === 'id:smiles') ? ((row && row.smiles) ? row.smiles : '') : ((row.meta && key in row.meta) ? row.meta[key] : '');

  // Show loading ellipsis for property cells being computed
  const dbAccess = _mdHasDbAccess();
  const isDbBacked = (/^(id:|reg:|assay:)/.test(key || '')) && key !== 'id:smiles' && key !== 'id:structure_id';

  // Guest mode placeholder for DB-backed columns (preserve previously fetched values).
  if (!dbAccess && isDbBacked){
    let hasVal = false;
    try{
      if (val == null) hasVal = false;
      else if (typeof val === 'string') hasVal = !!String(val).trim();
      else hasVal = true;
    }catch(_){ hasVal = false; }
    if (!hasVal){
      const sb = _mdMakeScrollBox(GUEST_UNAVAILABLE_TEXT, 'data-value');
      try{ sb.inner.classList.add('muted'); sb.inner.title = GUEST_UNAVAILABLE_TEXT; }catch(_){ }
      td.append(sb.box);
      return td;
    }
  }

  let isPending = (key === 'id:smiles') ? false : !!((row._propPending && row._propPending[key]) || (row._wellPending && row._wellPending[key]) || (row._assayPending && row._assayPending[key]));
  if (!dbAccess && isDbBacked) isPending = false;

  // For numeric columns, display 'ERROR' text if non-numeric error mark present
  const isErrorText = (typeof val === 'string') && val.toUpperCase && val.toUpperCase() === 'ERROR';
  const readOnlyAddData = /^(prop:|id:|reg:|assay:)/.test(key || '');

  // Read-only display value
  if ((kind !== 'text' && isErrorText) || readOnlyAddData) {
    let txt = '';
    let title = '';
    if (kind !== 'text' && isErrorText) {
      txt = 'ERROR';
      title = 'Property calculation failed';
    } else if (kind === 'text') {
      if ((key || '') === 'prop:formula') txt = formatCapLabel(val ?? '');
      else txt = (val ?? '');
    } else {
      txt = (val === '' || val == null) ? '' : String(val);
    }
    const sb = _mdMakeScrollBox(txt, 'data-value');
    // Special-case: some assay columns return HTML anchor strings in the DB.
    // Render safe clickable links instead of showing literal "<a ...>" text.
    try{
      const wantsLinks = _mdIsPkReportStudyExistsCol(col) || _mdIsQcResultsQcDataCol(col);
      if (wantsLinks && typeof txt === 'string' && txt.includes('<a')){
        const links = _mdExtractHttpLinksFromHtmlAnchors(txt);
        if (links.length) _mdRenderStackedLinks(sb.inner, links);
      }
    }catch(_){ }
    if (title) sb.inner.title = title;
    // Optional per-cell tooltip (used by Assay latest/earliest modes).
    try{
      const k0 = String(key || '');
      if (k0.startsWith('assay:') && k0 !== 'assay:available'){
        const tt = (row && row._assayTitle && Object.prototype.hasOwnProperty.call(row._assayTitle, k0))
          ? String(row._assayTitle[k0] || '').trim()
          : '';
        if (tt) sb.inner.title = tt;
      }
    }catch(_){ }
    // Multi-line stacked values (Structure IDs / lots) should preserve line breaks.
    try{
      if (typeof txt === 'string' && txt.includes('\n')){
        sb.inner.classList.add('md-stack');
      }
    }catch(_){ }
    td.append(sb.box);
    if (isPending){
      const hasVal = !!String(txt || '').trim();
      if (!hasVal){
        td.classList.add('loading');
        const sp = document.createElement('span');
        sp.className = 'ellipsis';
        sp.title = 'Loading...';
        sb.inner.append(sp);
      }
    }
    return td;
  }

  // Editable meta value (double-click to edit, Excel-like)
  const startText = (kind === 'text') ? _mdSanitizeCellText(val ?? '') : _mdSanitizeCellText((val === '' || val == null) ? '' : String(val));
  const sb = _mdMakeScrollBox(startText, 'data-value');
  sb.inner.classList.add('md-editable');
  td.append(sb.box);

  // Inline editor (contenteditable) to keep vertical centering possible.
  try{
    td.addEventListener('dblclick', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      try{ _mdOpenMetaInlineEditor(sb.inner, row, col, { selectAllOnOpen:true }); }catch(_){ }
    });
  }catch(_){ }

  if (isPending && !String(startText || '').trim()) {
    td.classList.add('loading');
    const sp = document.createElement('span');
    sp.className = 'ellipsis';
    sp.title = 'Calculation ongoing';
    sb.inner.append(sp);
  }
  return td;
}