// MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ===== SDF import (drag/drop via Paste pane; adds new tab) =====
(function initSdfImport(){
  // Modal elements
  const modal = document.getElementById('sdfImportModal');
  const subtitleEl = document.getElementById('sdfImportSubtitle');
  const selSmiles = document.getElementById('sdfSmilesSource');
  const inpSearch = document.getElementById('sdfTagSearch');
  const hintEl = document.getElementById('sdfTagHint');
  const listEl = document.getElementById('sdfTagList');
  const btnCancel = document.getElementById('btnCancelSdfImport');
  const btnAll = document.getElementById('btnSdfTagsAll');
  const btnNone = document.getElementById('btnSdfTagsNone');
  const btnDo = document.getElementById('btnDoSdfImport');

  let _pending = null; // { file, fileName, records:[{title,molblock,tags}], tagOrder:[...], tagStats:{ tag -> {maxLen,num} } }

  function _lockScroll(lock){
    try{
      if (typeof lockScroll === 'function') return lockScroll(lock);
    }catch(_){ }
    try{ document.body.style.overflow = lock ? 'hidden' : ''; }catch(_){ }
  }

  function _open(){
    if (!modal) return;
    modal.style.display = 'flex';
    _lockScroll(true);
    try{ if (inpSearch) inpSearch.value = ''; }catch(_){ }
  }
  function _close(){
    if (!modal) return;
    modal.style.display = 'none';
    _lockScroll(false);
    _pending = null;
    try{ if (selSmiles) selSmiles.innerHTML = ''; }catch(_){ }
    try{ if (listEl) listEl.innerHTML = ''; }catch(_){ }
    try{ if (hintEl) hintEl.textContent = ''; }catch(_){ }
  }

  function _normNl(s){
    return String(s == null ? '' : s).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  function _parseSdf(text){
    const t = _normNl(text || '');
    const lines = t.split('\n');
    const records = [];
    const tagOrder = [];
    const seen = new Set();

    function parseRecord(recLines){
      const out = { title:'', molblock:'', tags:{} };
      const idxEnd = recLines.findIndex(l => String(l || '').trim() === 'M  END');
      if (idxEnd < 0) return out;
      const molLines = recLines.slice(0, idxEnd + 1);
      out.title = String(molLines[0] || '');
      out.molblock = molLines.join('\n') + '\n';

      const tags = {};
      let i = idxEnd + 1;
      while (i < recLines.length){
        const line = String(recLines[i] || '');
        const m = line.match(/^>\s*<([^>]+)>/);
        if (!m){
          i++;
          continue;
        }
        const tag = String(m[1] || '').trim();
        i++;
        const valLines = [];
        while (i < recLines.length){
          const vline = String(recLines[i] || '');
          if (vline.trim() === '') break;
          valLines.push(vline);
          i++;
        }
        // Skip blank separators
        while (i < recLines.length && String(recLines[i] || '').trim() === '') i++;
        tags[tag] = valLines.join('\n');
        if (tag && !seen.has(tag)){
          seen.add(tag);
          tagOrder.push(tag);
        }
      }
      out.tags = tags;
      return out;
    }

    let buf = [];
    for (let i = 0; i < lines.length; i++){
      const line = lines[i];
      if (String(line || '').trim() === '$$$$'){
        const rec = parseRecord(buf);
        // Keep records that at least have a molblock.
        if (rec && rec.molblock) records.push(rec);
        buf = [];
      } else {
        buf.push(line);
      }
    }
    if (buf.some(x => String(x || '').trim().length > 0)){
      const rec = parseRecord(buf);
      if (rec && rec.molblock) records.push(rec);
    }

    return { records, tagOrder };
  }

  function _looksNumeric(s){
    const t = String(s == null ? '' : s).trim();
    if (!t) return false;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) return false;
    const n = Number(t);
    return Number.isFinite(n);
  }

  function _buildTagStats(records, tagOrder){
    const stats = {};
    for (const tag of tagOrder){
      let maxLen = 0;
      let any = false;
      let allNum = true;
      for (const r of records){
        const v = (r && r.tags && Object.prototype.hasOwnProperty.call(r.tags, tag)) ? String(r.tags[tag] || '') : '';
        const txt = String(v || '');
        maxLen = Math.max(maxLen, txt.length);
        const trimmed = txt.trim();
        if (!trimmed) continue;
        any = true;
        if (!_looksNumeric(trimmed)) allNum = false;
      }
      stats[tag] = { maxLen, numeric: !!(any && allNum) };
    }
    return stats;
  }

  function _guessDefaultSmilesSource(tagOrder){
    const tags = Array.isArray(tagOrder) ? tagOrder : [];
    const low = tags.map(t => String(t || ''));
    // Prefer common SMILES tags.
    const prefer = ['smiles', 'smiles_canonical', 'canonical_smiles', 'smiles_isomeric', 'isosmiles'];
    for (const p of prefer){
      const hit = tags.find(t => String(t || '').toLowerCase() === p);
      if (hit) return 'tag:' + hit;
    }
    // Otherwise first tag containing "smiles".
    const hit2 = tags.find(t => String(t || '').toLowerCase().includes('smiles'));
    if (hit2) return 'tag:' + hit2;
    return '__molblock__';
  }

  function _renderTagList(){
    if (!listEl || !_pending) return;
    listEl.innerHTML = '';

    const { records, tagOrder, tagStats } = _pending;
    const rows = [];

    // Always include a pseudo-field for the SDF record title line.
    rows.push({
      key: '_title',
      label: 'SDF Title',
      tip: 'Record title line (Molfile first line).'
    });
    (tagOrder || []).forEach(tag => {
      const st = (tagStats && tagStats[tag]) ? tagStats[tag] : { maxLen:0, numeric:false };
      const maxLen = Number(st.maxLen || 0) || 0;
      const numeric = !!st.numeric;
      rows.push({
        key: tag,
        label: tag,
        tip: `Max ${maxLen} chars${numeric ? ' • numeric' : ''}`
      });
    });

    // Default selection: include all except very large fields (or known heavy tags).
    const LARGE_LEN = 2000;
    const defaultUncheck = (key, tip) => {
      try{
        const name = String(key || '').toLowerCase();
        if (name === 't_tmp_mol' || name.includes('tmp_mol')) return true;
        const m = String(tip || '').match(/Max\s+(\d+)\s+chars/i);
        const n = m ? Number(m[1]) : 0;
        return Number.isFinite(n) && n > LARGE_LEN;
      }catch(_){ return false; }
    };

    rows.forEach(item => {
      const div = document.createElement('div');
      div.className = 'md-sdf-tag-row';
      div.dataset.tag = item.key;
      div.dataset.label = String(item.label || '');

      const label = document.createElement('label');
      label.className = 'md-sdf-tag-label';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'md-sdf-tag-cb';
      cb.dataset.tag = item.key;
      cb.checked = !defaultUncheck(item.key, item.tip);

      const name = document.createElement('span');
      name.className = 'md-sdf-tag-name';
      name.textContent = String(item.label || '');

      const meta = document.createElement('span');
      meta.className = 'md-sdf-tag-meta muted';
      meta.textContent = String(item.tip || '');

      label.appendChild(cb);
      label.appendChild(name);
      label.appendChild(meta);
      div.appendChild(label);
      listEl.appendChild(div);
    });

    _syncHint();
  }

  function _syncHint(){
    if (!hintEl || !listEl) return;
    try{
      const cbs = Array.from(listEl.querySelectorAll('input.md-sdf-tag-cb'));
      const total = cbs.length;
      const checked = cbs.filter(cb => cb.checked).length;
      hintEl.textContent = `Selected ${checked}/${total} tags. Large fields (>2000 chars) are unchecked by default.`;
    }catch(_){ hintEl.textContent = ''; }
  }

  function _applySearchFilter(){
    if (!listEl || !inpSearch) return;
    const q = String(inpSearch.value || '').trim().toLowerCase();
    try{
      const rows = Array.from(listEl.querySelectorAll('.md-sdf-tag-row'));
      rows.forEach(row => {
        const label = String(row.dataset.label || '').toLowerCase();
        row.style.display = (!q || label.includes(q)) ? '' : 'none';
      });
    }catch(_){ }
  }

  function _setAllVisible(on){
    if (!listEl) return;
    try{
      const rows = Array.from(listEl.querySelectorAll('.md-sdf-tag-row'));
      rows.forEach(row => {
        if (row.style.display === 'none') return;
        const cb = row.querySelector('input.md-sdf-tag-cb');
        if (cb) cb.checked = !!on;
      });
    }catch(_){ }
    _syncHint();
  }

  function _selectedTagSet(){
    const out = new Set();
    if (!listEl) return out;
    try{
      const cbs = Array.from(listEl.querySelectorAll('input.md-sdf-tag-cb'));
      cbs.forEach(cb => {
        if (cb && cb.checked){
          const k = String(cb.dataset.tag || '').trim();
          if (k) out.add(k);
        }
      });
    }catch(_){ }
    return out;
  }

  async function _molblocksToSmiles(molblocks){
    const resp = await fetch(API + '/molecule/smiles_from_molfile_batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ molblocks: molblocks || [] })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      throw new Error(msg || 'Molfile -> SMILES failed');
    }
    return Array.isArray(data.items) ? data.items : [];
  }

  function _safeTabNameFromFile(name){
    const raw = String(name || '').trim();
    const base = raw.replace(/\.[^.]+$/, '').trim();
    return base || 'New Tab';
  }

  async function _doImport(){
    if (!_pending) return;

    // Enforce max tabs from settings (avoid accidental huge session growth).
    try{
      const maxTabs = (window.MD_SETTINGS && Number.isFinite(Number(window.MD_SETTINGS.maxTabs)))
        ? Math.max(1, Math.floor(Number(window.MD_SETTINGS.maxTabs)))
        : 20;
      const have = (typeof tabs !== 'undefined' && Array.isArray(tabs)) ? tabs.length : 0;
      if (have + 1 > maxTabs){
        showErrorModal('Import failed', `Import would exceed the maximum number of tabs (${maxTabs}).`);
        return;
      }
    }catch(_){ }

    const records = Array.isArray(_pending.records) ? _pending.records : [];
    if (!records.length){
      try{ showInfoToast('Nothing to import.'); }catch(_){ }
      return;
    }

    const smilesSrc = (selSmiles && selSmiles.value != null) ? String(selSmiles.value || '') : '';
    if (!smilesSrc){
      try{ showInfoToast('Select a SMILES source first.'); }catch(_){ }
      return;
    }

    const selected = _selectedTagSet();
    const includeTitle = selected.has('_title');
    const tagsToInclude = Array.from(selected).filter(k => k !== '_title');

    // SMILES extraction plan
    const smilesArr = new Array(records.length).fill('');
    const needMolIdx = [];
    const needMolblocks = [];

    if (smilesSrc === '__molblock__'){
      for (let i = 0; i < records.length; i++){
        needMolIdx.push(i);
        needMolblocks.push(String(records[i].molblock || ''));
      }
    } else if (smilesSrc.startsWith('tag:')){
      const tag = smilesSrc.slice(4);
      for (let i = 0; i < records.length; i++){
        const rec = records[i] || {};
        const raw = (rec.tags && Object.prototype.hasOwnProperty.call(rec.tags, tag)) ? rec.tags[tag] : '';
        const firstLine = String(raw == null ? '' : raw).split(/\r?\n/)[0].trim();
        if (firstLine){
          smilesArr[i] = firstLine;
        } else {
          needMolIdx.push(i);
          needMolblocks.push(String(rec.molblock || ''));
        }
      }
    } else {
      // Fallback: treat as molblock
      for (let i = 0; i < records.length; i++){
        needMolIdx.push(i);
        needMolblocks.push(String(records[i].molblock || ''));
      }
    }

    // Convert molblocks only when needed.
    const errors = [];
    if (needMolIdx.length){
      const okServer = await checkServer(true);
      if (!okServer){
        showErrorModal('Local API is not running', 'Please start moldes_api_server.py; the status will update automatically.');
        return;
      }
      // Require a session (guest is OK) because this endpoint is POST-protected.
      try{
        if (window.MD_AUTH && typeof window.MD_AUTH.ensure === 'function'){
          const okAuth = await window.MD_AUTH.ensure({ message: 'Login or choose Guest to import SDF.' });
          if (!okAuth) return;
        }
      }catch(_){ }

      let items = [];
      try{
        items = await _molblocksToSmiles(needMolblocks);
      }catch(e){
        showErrorModal('Import failed', String(e));
        return;
      }
      for (let j = 0; j < needMolIdx.length; j++){
        const idx = needMolIdx[j];
        const it = items[j] || {};
        if (it && it.ok && it.smiles){
          smilesArr[idx] = String(it.smiles || '').trim();
        } else {
          const msg = (it && it.error) ? String(it.error) : 'Molfile -> SMILES failed';
          errors.push(`#${idx + 1}: ${msg}`);
          smilesArr[idx] = '';
        }
      }
    }

    let lockToken = null;
    try{
      if (window.ImportLock && typeof window.ImportLock.begin === 'function'){
        lockToken = window.ImportLock.begin({ reason: 'Importing SDF' });
      }
    }catch(_){ lockToken = null; }

    try{
      const tabName = _safeTabNameFromFile(_pending.fileName);
      let snapshot = null;
      try{
        if (typeof createNewTabSnapshot === 'function'){
          snapshot = await createNewTabSnapshot(tabName, { reason:'SDF import' });
        }
      }catch(_){ snapshot = null; }
      if (!snapshot) snapshot = makeEmptyTabSnapshot(tabName);

      // Build SDF-derived custom columns (stable order: title then first-seen tag order).
      // IMPORTANT: Use `meta:<n>` so these columns are editable/deletable like Excel imports.
      const existingLower = new Set();
      try{
        (snapshot.customCols || []).forEach(c => {
          const nm = (c && c.name != null) ? String(c.name).trim() : '';
          if (nm) existingLower.add(nm.toLowerCase());
        });
      }catch(_){ }

      function _uniqueImportedName(base){
        try{
          if (typeof _mdUniqueImportedName === 'function') return _mdUniqueImportedName(base, existingLower);
        }catch(_){ }
        // Fallback (should match _mdUniqueImportedName behavior)
        function _stripImportedSuffix(name){
          try{
            return String(name || '').replace(/\s*\(imported(?:\s+\d+)?\)\s*$/i, '').trim();
          }catch(_){ return ''; }
        }
        const core = _stripImportedSuffix(base) || 'Column';
        let cand = `${core} (imported)`;
        let k = cand.toLowerCase();
        if (!existingLower.has(k)){ existingLower.add(k); return cand; }
        let i = 2;
        while (true){
          cand = `${core} (imported ${i})`;
          k = cand.toLowerCase();
          if (!existingLower.has(k)){ existingLower.add(k); return cand; }
          i++;
        }
      }

      const usedMetaNums = new Set();
      try{
        (snapshot.customCols || []).forEach(c => {
          const k = (c && c.key != null) ? String(c.key).trim() : '';
          const m = k.match(/^meta:(\d+)$/);
          if (m) usedMetaNums.add(parseInt(m[1], 10));
        });
      }catch(_){ }
      function _allocMetaKey(){
        let n = 1;
        while (usedMetaNums.has(n)) n++;
        usedMetaNums.add(n);
        return 'meta:' + String(n);
      }

      let titleKey = null;
      if (includeTitle){
        titleKey = _allocMetaKey();
        snapshot.customCols.push({ key: titleKey, name: _uniqueImportedName('SDF Title'), kind: 'text' });
      }

      const tagKey = new Map(); // tag name -> key
      for (const tag of tagsToInclude){
        const key = _allocMetaKey();
        tagKey.set(tag, key);

        // Infer kind from tag stats when available.
        let kind = 'text';
        try{
          const st = (_pending.tagStats && _pending.tagStats[tag]) ? _pending.tagStats[tag] : null;
          if (st && st.numeric) kind = 'num';
          // SMILES-like tags should always be treated as text.
          if (String(tag || '').toLowerCase().includes('smiles')) kind = 'text';
        }catch(_){ kind = 'text'; }
        snapshot.customCols.push({ key, name: _uniqueImportedName(tag), kind });
      }

      // Rows
      snapshot.rows = records.map((rec, i) => {
        const row = { smiles: String(smilesArr[i] || '').trim() };
        let meta = null;
        try{ meta = {}; }catch(_){ meta = null; }

        if (meta){
          if (includeTitle && titleKey){
            meta[titleKey] = String((rec && rec.title) ? rec.title : '');
          }
          for (const tag of tagsToInclude){
            const key = tagKey.get(tag);
            if (!key) continue;
            const v = (rec && rec.tags && Object.prototype.hasOwnProperty.call(rec.tags, tag)) ? rec.tags[tag] : '';
            meta[key] = (v == null) ? '' : String(v);
          }
          row.meta = meta;
        }

        return row;
      });

      // Insert as a new tab and activate it.
      tabs.push(snapshot);
      const current = getActiveTab();
      if (current) snapshotActiveTab(current);
      applyTabSnapshot(snapshot);
      render();
      renderTabStrip();

      // Start background Structure ID resolution for imported rows needing it.
      try{
        const need = snapshot.rows.filter(r => {
          const smi = (r && r.smiles != null) ? String(r.smiles).trim() : '';
          if (!smi) return false;
          const sid = (r && r.id != null) ? String(r.id).trim() : '';
          return !sid;
        });
        if (need.length){
          if (typeof _acasSchedule === 'function') _acasSchedule(need);
          else if (typeof updateAcasForRows === 'function') setTimeout(() => { try{ updateAcasForRows(need); }catch(_){ } }, 30);
        }
      }catch(_){ }

      if (errors.length){
        try{ showErrorModal('SDF import warnings', errors.slice(0, 100).join('\n')); }catch(_){ }
      }
      try{ showInfoToast(`SDF import complete: created 1 tab with ${snapshot.rows.length} row(s).`); }catch(_){ }
      _close();
    }catch(e){
      showErrorModal('Import failed', String(e));
    } finally {
      try{
        if (lockToken != null && window.ImportLock && typeof window.ImportLock.end === 'function'){
          window.ImportLock.end(lockToken);
        }
      }catch(_){ }
    }
  }

  async function openFromFile(file){
    const f = file || null;
    if (!f) return;
    const text = await f.text();
    const parsed = _parseSdf(text);
    if (!parsed || !Array.isArray(parsed.records) || !parsed.records.length){
      try{ showInfoToast('This SDF did not contain any readable records.'); }catch(_){ }
      return;
    }

    const recs = parsed.records;
    const order = parsed.tagOrder || [];
    const stats = _buildTagStats(recs, order);
    _pending = { file: f, fileName: f.name || 'import.sdf', records: recs, tagOrder: order, tagStats: stats };

    if (subtitleEl){
      try{
        const nRec = recs.length;
        const nTags = order.length + 1; // + title
        subtitleEl.textContent = `${String(f.name || 'import.sdf')} • ${nRec} record(s) • ${nTags} fields`;
      }catch(_){ }
    }

    // Populate SMILES source selector.
    if (selSmiles){
      selSmiles.innerHTML = '';
      const optMol = document.createElement('option');
      optMol.value = '__molblock__';
      optMol.textContent = 'Molfile block (structure)';
      selSmiles.appendChild(optMol);
      for (const tag of order){
        const o = document.createElement('option');
        o.value = 'tag:' + tag;
        o.textContent = tag;
        selSmiles.appendChild(o);
      }
      selSmiles.value = _guessDefaultSmilesSource(order);
    }

    _renderTagList();
    _applySearchFilter();
    _open();
  }

  // Wire modal events
  if (btnCancel) btnCancel.onclick = _close;
  if (btnAll) btnAll.onclick = () => _setAllVisible(true);
  if (btnNone) btnNone.onclick = () => _setAllVisible(false);
  if (btnDo) btnDo.onclick = () => { try{ void _doImport(); }catch(_){ } };
  if (inpSearch){
    inpSearch.addEventListener('input', () => {
      _applySearchFilter();
      _syncHint();
    });
  }
  if (listEl){
    listEl.addEventListener('change', (ev) => {
      const cb = ev && ev.target && ev.target.matches ? (ev.target.matches('input.md-sdf-tag-cb') ? ev.target : null) : null;
      if (!cb) return;
      _syncHint();
    });
  }

  // Expose minimal hook for the file-input handler.
  window.SdfImportFlow = { openFromFile };
})();

function mdOpenJsonImportPicker(){
  try{
    if (window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive()){
      try{ window.showInfoToast('Import in progress. Please wait until it finishes.'); }catch(_){ }
      return;
    }
  }catch(_){ }
  try{ if (typeof window.showInfoToast === 'function') window.showInfoToast('Select one or more JSON report(s) to import… Import adds new tab(s); existing tabs are not modified.'); }catch(_){ }
  importFileInp.value = '';
  importFileInp.click();
}
try{ window.mdOpenJsonImportPicker = mdOpenJsonImportPicker; }catch(_){ }

function _mdTabNameForConfirm(tabLike, idx){
  try{
    const nm = String(tabLike && tabLike.name != null ? tabLike.name : '').trim();
    if (nm) return nm;
  }catch(_){ }
  return `Tab ${Number(idx) + 1}`;
}

function mdConfirmExternalTabImportNames(namesIn){
  const names = Array.isArray(namesIn) ? namesIn : [];
  for (let i = 0; i < names.length; i++){
    const nm = String(names[i] || '').trim() || `Tab ${i + 1}`;
    const msg = `The external tab ${nm} will be saved to your current user folder, OK to proceed?`;
    let ok = false;
    try{ ok = !!confirm(msg); }catch(_){ ok = false; }
    if (!ok) return false;
  }
  return true;
}
try{ window.mdConfirmExternalTabImportNames = mdConfirmExternalTabImportNames; }catch(_){ }

async function mdImportTabsFromObject(objIn, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const preserveTabIds = !!o.preserveTabIds;
  const toastOn = (o.toast === false) ? false : true;
  const reason = String(o.reason || (preserveTabIds ? 'Displaying tabs' : 'Importing JSON snapshot'));

  // Normalize per-tab storage JSON -> moldes_export-like
  let obj = objIn;
  try{
    if (objIn && typeof objIn === 'object' && String(objIn.__type || '') === 'moldes_tab' && objIn.tab && typeof objIn.tab === 'object'){
      obj = { __type:'moldes_export', version: 999, timestamp: new Date().toISOString(), user:'', tabs: [objIn.tab] };
    }
  }catch(_){ obj = objIn; }

  if (!obj || obj.__type !== 'moldes_export' || !Array.isArray(obj.tabs)) {
    throw new Error('This JSON does not look like a Molecular Designer export.');
  }
  if (!obj.tabs.length){
    return { created: [], activatedId: null };
  }

  let lockToken = null;
  try{
    if (window.ImportLock && typeof window.ImportLock.begin === 'function'){
      const isActive = (typeof window.ImportLock.isActive === 'function') ? window.ImportLock.isActive() : false;
      if (!isActive) lockToken = window.ImportLock.begin({ reason });
    }
  }catch(_){ lockToken = null; }

  try{
    const maxTabs = (window.MD_SETTINGS && Number.isFinite(Number(window.MD_SETTINGS.maxTabs)))
      ? Math.max(1, Math.floor(Number(window.MD_SETTINGS.maxTabs)))
      : 20;
    const have = (typeof tabs !== 'undefined' && Array.isArray(tabs)) ? tabs.length : 0;

    function _importCustomCols(srcCols){
      const arr = Array.isArray(srcCols) ? srcCols : [];
      return arr.map(c => {
        const col = { key: c.key, name: c.name, kind: c.kind || 'num' };
        try{
          const k = String((c && c.key) || '');
          if (k.startsWith('assay:')){
            const a = c && c.assay ? c.assay : null;
            if (a && typeof a === 'object'){
              col.assay = { protocol: String(a.protocol || ''), assay: String(a.assay || '') };
            }
            col.lotView = !!(c && c.lotView);
            // Lot view is explicit-only; never auto-toggle on import.
            col.autoLotView = false;

            // Data view mode settings (per assay column instance).
            if (k !== 'assay:available'){
              try{
                const av = (c && c.assayView && typeof c.assayView === 'object') ? c.assayView : null;
                if (av){
                  col.assayView = {
                    mode: (av.mode != null) ? String(av.mode) : (col.lotView ? 'lot' : 'unagg'),
                    mode_user: (av.mode_user === true),
                    avg_dp: (av.avg_dp != null) ? Number(av.avg_dp) : 3,
                    sd_dp: (av.sd_dp != null) ? Number(av.sd_dp) : 3,
                    avg_kind: (av.avg_kind != null) ? String(av.avg_kind) : 'arith',
                    sd_kind: (av.sd_kind != null) ? String(av.sd_kind) : 'arith',
                    ext_mode: (av.ext_mode != null) ? String(av.ext_mode) : 'default',
                    ext_custom: (av.ext_custom != null) ? String(av.ext_custom) : ''
                  };
                } else {
                  col.assayView = { mode: col.lotView ? 'lot' : 'unagg', avg_dp: 3, sd_dp: 3, avg_kind: 'arith', sd_kind: 'arith', ext_mode: 'default', ext_custom: '' };
                }
                try{ col.lotView = String(col.assayView && col.assayView.mode || '').trim() === 'lot'; }catch(_){ }
              }catch(_){ }
            }
          }
        }catch(_){ }
        return col;
      });
    }

    function _importResFilters(src){
      const out = {};
      const obj0 = (src && typeof src === 'object') ? src : {};
      try{
        for (const k of Object.keys(obj0)){
          const key = String(k || '').trim();
          if (!key) continue;
          const vals = Array.isArray(obj0[key]) ? obj0[key] : [];
          const norm = vals.map(x => String(x || '').trim()).filter(Boolean);
          if (norm.length) out[key] = new Set(norm);
        }
      }catch(_){ }
      return out;
    }

    function _importRowFilters(src){
      const arr = Array.isArray(src) ? src : [];
      const out = [];
      let maxId = 0;

      function _normType(raw){
        const t = String(raw || '').toLowerCase();
        if (t === 'text' || t === 'values' || t === 'enum') return 'text';
        if (t === 'structure' || t === 'struct') return 'structure';
        return 'range';
      }

      function _normJoin(v){
        return (String(v || '').toLowerCase() === 'or') ? 'or' : 'and';
      }

      function _normStructItems(items){
        const srcItems = Array.isArray(items) ? items : [];
        const outItems = [];
        let maxItemId = 0;
        for (const it of srcItems){
          const smi = (it && it.smiles != null) ? String(it.smiles).trim() : '';
          if (!smi) continue;
          let id = Number(it && it.id);
          if (!Number.isFinite(id) || id <= 0) id = 0;
          maxItemId = Math.max(maxItemId, id);
          outItems.push({ id, smiles: smi, wide: !!(it && it.wide) });
        }
        // Backfill missing/zero IDs deterministically.
        let next = maxItemId;
        for (const it of outItems){
          if (it.id > 0) continue;
          next += 1;
          it.id = next;
        }
        return { items: outItems, maxItemId: next };
      }

      for (const f of arr){
        if (!f || f.key == null) continue;
        const key = String(f.key || '').trim();
        if (!key) continue;
        const id = Math.max(0, Math.floor(Number(f.id) || 0));
        maxId = Math.max(maxId, id);
        const type = _normType(f.type);

        if (type === 'structure'){
          const d = _normStructItems(f.draftItems);
          const a = _normStructItems(f.appliedItems);
          const itemSeq = Math.max(Number(f.itemSeq) || 0, d.maxItemId, a.maxItemId);
          out.push({
            id,
            type: 'structure',
            key,
            name: (f.name != null) ? String(f.name) : 'Structure',
            draftItems: d.items,
            appliedItems: a.items,
            draftInverted: !!f.draftInverted,
            appliedInverted: !!f.appliedInverted,
            draftJoin: _normJoin(f.draftJoin),
            appliedJoin: _normJoin(f.appliedJoin),
            draftMatch: (String(f.draftMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure',
            appliedMatch: (String(f.appliedMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure',
            draftActive: !!f.draftActive,
            appliedActive: !!f.appliedActive,
            uiHeightPx: (Number.isFinite(Number(f.uiHeightPx)) && Number(f.uiHeightPx) > 0) ? Math.floor(Number(f.uiHeightPx)) : undefined,
            uiScrollTop: (Number.isFinite(Number(f.uiScrollTop)) && Number(f.uiScrollTop) >= 0) ? Math.floor(Number(f.uiScrollTop)) : 0,
            _itemSeq: (itemSeq|0),
          });
          continue;
        }

        if (type === 'text'){
          out.push({
            id,
            type: 'text',
            key,
            name: (f.name != null) ? String(f.name) : key,
            draftValues: Array.isArray(f.draftValues) ? f.draftValues.map(v => (v == null) ? '' : String(v)) : [],
            appliedValues: Array.isArray(f.appliedValues) ? f.appliedValues.map(v => (v == null) ? '' : String(v)) : [],
            draftInverted: !!f.draftInverted,
            appliedInverted: !!f.appliedInverted,
            draftJoin: _normJoin(f.draftJoin),
            appliedJoin: _normJoin(f.appliedJoin),
            draftActive: !!f.draftActive,
            appliedActive: !!f.appliedActive,
            uiHeightPx: (Number.isFinite(Number(f.uiHeightPx)) && Number(f.uiHeightPx) > 0) ? Math.floor(Number(f.uiHeightPx)) : undefined,
            uiQuery: (f.uiQuery != null) ? String(f.uiQuery) : '',
          });
          continue;
        }

        // range
        out.push({
          id,
          type: 'range',
          key,
          name: (f.name != null) ? String(f.name) : key,
          dataMin: (Number.isFinite(Number(f.dataMin)) ? Number(f.dataMin) : undefined),
          dataMax: (Number.isFinite(Number(f.dataMax)) ? Number(f.dataMax) : undefined),
          step: (Number.isFinite(Number(f.step)) ? Number(f.step) : undefined),
          decimals: (Number.isFinite(Number(f.decimals)) ? Number(f.decimals) : undefined),
          draftMin: (Number.isFinite(Number(f.draftMin)) ? Number(f.draftMin) : undefined),
          draftMax: (Number.isFinite(Number(f.draftMax)) ? Number(f.draftMax) : undefined),
          draftInverted: !!f.draftInverted,
          draftActive: !!f.draftActive,
          appliedMin: (Number.isFinite(Number(f.appliedMin)) ? Number(f.appliedMin) : undefined),
          appliedMax: (Number.isFinite(Number(f.appliedMax)) ? Number(f.appliedMax) : undefined),
          appliedInverted: !!f.appliedInverted,
          appliedActive: !!f.appliedActive,
        });
      }

      // Caller is responsible for setting `snapshot._rowFilterSeq`.
      return { filters: out, maxId };
    }

    const created = [];
    const acasNeed = [];
    let firstTarget = null;
    const reserveQueue = [];
    function _srcTabStorageRevision(srcTab){
      try{
        const a = Math.floor(Number(srcTab && srcTab.base_revision));
        if (Number.isFinite(a) && a >= 0) return a;
      }catch(_){ }
      try{
        const b = Math.floor(Number(srcTab && srcTab.revision));
        if (Number.isFinite(b) && b >= 0) return b;
      }catch(_){ }
      return 0;
    }
    const authReadyNow = (typeof _tabIdAuthReady === 'function') ? _tabIdAuthReady() : true;
    const reserveQueueSource = authReadyNow ? 'reserved' : 'fallback';
    if (!preserveTabIds){
      try{
        if (typeof reserveNextTabIds === 'function'){
          const ids = await reserveNextTabIds(Math.max(1, Number(obj.tabs.length) || 1), { reason });
          if (Array.isArray(ids)){
            for (const v of ids){
              const id = Math.floor(Number(v));
              if (Number.isFinite(id) && id > 0) reserveQueue.push(id);
            }
          }
        }
      }catch(_){ }
    }

    for (let i = 0; i < obj.tabs.length; i++){
      const srcTab = obj.tabs[i] || {};
      const tabName = (srcTab && srcTab.name != null) ? String(srcTab.name).trim() || 'New Tab' : 'New Tab';
      const storageRevision = _srcTabStorageRevision(srcTab);

      let desiredId = null;
      if (preserveTabIds){
        try{
          const id0 = Number(srcTab && srcTab.id);
          if (Number.isFinite(id0) && id0 > 0) desiredId = Math.floor(id0);
        }catch(_){ desiredId = null; }
      }

      if (preserveTabIds && desiredId != null){
        try{
          const existing = (typeof tabs !== 'undefined' && Array.isArray(tabs)) ? tabs.find(t => t && t.id === desiredId) : null;
          if (existing){
            if (!firstTarget) firstTarget = existing;
            continue;
          }
        }catch(_){ }
      }

      if (have + created.length + 1 > maxTabs){
        throw new Error(`Import would exceed the maximum number of tabs (${maxTabs}).`);
      }

      let snapshot = null;
      if (preserveTabIds && desiredId != null){
        snapshot = makeEmptyTabSnapshot(tabName, {
          id: desiredId,
          idSource: 'preserved',
          tabUid: (srcTab && srcTab.tab_uid != null) ? String(srcTab.tab_uid) : '',
          storageRevision
        });
      } else {
        const queuedId = reserveQueue.length ? Math.floor(Number(reserveQueue.shift())) : null;
        if (Number.isFinite(Number(queuedId)) && Number(queuedId) > 0){
          snapshot = makeEmptyTabSnapshot(tabName, {
            id: Number(queuedId),
            idSource: reserveQueueSource,
            tabUid: (srcTab && srcTab.tab_uid != null) ? String(srcTab.tab_uid) : '',
            storageRevision
          });
        } else if (typeof createNewTabSnapshot === 'function'){
          try{
            snapshot = await createNewTabSnapshot(tabName, {
              reason,
              tabUid: (srcTab && srcTab.tab_uid != null) ? String(srcTab.tab_uid) : ''
            });
            if (snapshot && typeof snapshot === 'object'){
              try{ snapshot._storageRevision = storageRevision; }catch(_){ }
            }
          }catch(_){ snapshot = null; }
        }
        if (!snapshot){
          snapshot = makeEmptyTabSnapshot(tabName, {
            tabUid: (srcTab && srcTab.tab_uid != null) ? String(srcTab.tab_uid) : '',
            storageRevision
          });
        }
      }
      if (!firstTarget) firstTarget = snapshot;

      // Rows
      const rowsIn = Array.isArray(srcTab.rows) ? srcTab.rows : [];
      snapshot.rows = rowsIn.map(r0 => {
        const c = deepClone(r0);
        // Ensure `smiles` is populated from canonical export field.
        try{
          const smi0 = (c && c.smiles != null) ? String(c.smiles) : '';
          const struct0 = (c && c.Structure != null) ? String(c.Structure) : '';
          if (!smi0.trim() && struct0.trim()) c.smiles = struct0;
          if (!struct0.trim() && (c && c.smiles != null)) c.Structure = String(c.smiles);
        }catch(_){ }
        // Virtual ID is on hold: strip any imported values.
        try{
          if (Object.prototype.hasOwnProperty.call(c, 'virtualId')) delete c.virtualId;
        }catch(_){ try{ c.virtualId = ''; }catch(__){ } }
        // Hygiene: ignore stacked `id:structure_id` values on import.
        try{
          if (c && c.meta && typeof c.meta === 'object'){
            if (Object.prototype.hasOwnProperty.call(c.meta, 'id:structure_id')) delete c.meta['id:structure_id'];
            try{ if (Object.keys(c.meta).length === 0) delete c.meta; }catch(_){ }
          }
        }catch(_){ }
        // Drop cached structure thumbnails from exports.
        try{
          if (Object.prototype.hasOwnProperty.call(c, '_structThumbSvg')){
            try{ delete c._structThumbSvg; }catch(_){ c._structThumbSvg = null; }
          }
        }catch(_){ }
        return c;
      });

      // Per-tab UI/grid state
      snapshot.customCols = _importCustomCols(srcTab.customCols);
      snapshot.colWidths = (srcTab.colWidths && typeof srcTab.colWidths === 'object') ? deepClone(srcTab.colWidths) : {};
      snapshot.colWidthsUser = new Set(Array.isArray(srcTab.colWidthsUser) ? srcTab.colWidthsUser.map(k => String(k || '').trim()).filter(Boolean) : []);
      snapshot.rowHeightPx = (Number.isFinite(Number(srcTab.rowHeightPx)) && Number(srcTab.rowHeightPx) > 0) ? Math.floor(Number(srcTab.rowHeightPx)) : null;
      snapshot.frozenCols = new Set(Array.isArray(srcTab.frozenCols) ? srcTab.frozenCols.map(k => String(k || '').trim()).filter(Boolean) : ['sel']);
      snapshot.frozenCols.add('sel');
      snapshot.colOrderFrozen = Array.isArray(srcTab.colOrderFrozen) ? srcTab.colOrderFrozen.map(k => String(k || '').trim()).filter(Boolean) : [];
      snapshot.colOrderNormal = Array.isArray(srcTab.colOrderNormal) ? srcTab.colOrderNormal.map(k => String(k || '').trim()).filter(Boolean) : [];
      snapshot.structIdLotView = !!srcTab.structIdLotView;
      snapshot.masterOn = !!srcTab.masterOn;

      // Filters (per tab)
      snapshot.resFilters = _importResFilters(srcTab.resFilters);
      const rf = _importRowFilters(srcTab.rowFilters);
      snapshot.rowFilters = rf.filters;
      snapshot._rowFilterSeq = Math.max((Number(srcTab.rowFilterSeq) || 0) | 0, rf.maxId | 0);

      // Misc per-tab state
      snapshot._virtualCounter = 0;
      snapshot._rowsEpoch = 0;
      snapshot._resUniqueCache = new Map();
      snapshot.prevCols = { maxPos: 0, maxStaples: 0, customCount: snapshot.customCols.length };

      // Modes + sort
      if (srcTab.resMode) snapshot.resModeValue = String(srcTab.resMode);
      if (srcTab.structRenderMode) snapshot.structRenderModeValue = String(srcTab.structRenderMode);
      if (srcTab.sortSpec && typeof srcTab.sortSpec === 'object'){
        const ss = srcTab.sortSpec;
        const key = (ss.key != null && String(ss.key).trim()) ? String(ss.key) : null;
        snapshot.sortSpec = {
          index: key && Number.isInteger(ss.index) ? ss.index : null,
          asc: !!ss.asc,
          key
        };
      } else {
        snapshot.sortSpec = { index: null, asc: true, key: null };
      }

      // Migrate legacy SDF-imported columns (`sdf:*`) into normal editable custom columns (`meta:*`)
      // so JSON snapshots created by older builds import cleanly.
      try{
        if (typeof _migrateSdfImportedColumns === 'function') _migrateSdfImportedColumns(snapshot);
      }catch(_){ }

      created.push(snapshot);

      // ACAS scheduling: gather rows that have SMILES but no Structure ID yet.
      try{
        const need = snapshot.rows.filter(r => {
          const smi = (r && r.smiles != null) ? String(r.smiles).trim() : '';
          if (!smi) return false;
          const ids = (r && Array.isArray(r._structureIds)) ? r._structureIds : [];
          const haveIds = ids.some(x => (x == null) ? false : String(x).trim().length > 0);
          if (haveIds) return false;
          const sid = (r && r.id != null) ? String(r.id).trim() : '';
          return !sid;
        });
        acasNeed.push(...need);
      }catch(_){ }
    }

    if (!created.length){
      if (firstTarget){
        const current = getActiveTab();
        if (current) snapshotActiveTab(current);
        applyTabSnapshot(firstTarget);
        render();
        renderTabStrip();
        return { created: [], activatedId: firstTarget.id };
      }
      if (toastOn) try{ showInfoToast('Nothing to import.'); }catch(_){ }
      return { created: [], activatedId: null };
    }

    // Append imported tabs (do not disturb existing ones beyond activating the first import).
    created.forEach(t => tabs.push(t));

    const current = getActiveTab();
    if (current) snapshotActiveTab(current);
    const target = firstTarget || created[0];
    applyTabSnapshot(target);
    render();
    renderTabStrip();

    // Start background Structure ID resolution for all imported rows needing it.
    try{
      if (acasNeed.length){
        if (typeof _acasSchedule === 'function') _acasSchedule(acasNeed);
        else if (typeof updateAcasForRows === 'function') setTimeout(() => { try{ updateAcasForRows(acasNeed); }catch(_){ } }, 30);
      }
    }catch(_){ }

    if (toastOn) try{ showInfoToast(`Import complete: created ${created.length} tab(s).`); }catch(_){ }
    return { created, activatedId: target ? target.id : null };
  } finally {
    try{
      if (lockToken != null && window.ImportLock && typeof window.ImportLock.end === 'function'){
        window.ImportLock.end(lockToken);
      }
    }catch(_){ }
  }
}
try{ window.mdImportTabsFromObject = mdImportTabsFromObject; }catch(_){ }

async function _mdSaveOwnedTabsFromSnapshots(tabSnaps){
  const arr = Array.isArray(tabSnaps) ? tabSnaps : [];
  if (!arr.length) return { ok:true, saved:0 };

  // Require local API + a session (guest is OK) because this endpoint is POST-protected.
  try{
    const okServer = await checkServer(true);
    if (!okServer){
      try{ showInfoToast('Imported, but the local API is offline so tabs were not saved to disk.'); }catch(_){ }
      return { ok:false, error:'server_offline' };
    }
  }catch(_){ }

  try{
    if (window.MD_AUTH && typeof window.MD_AUTH.ensure === 'function'){
      const okAuth = await window.MD_AUTH.ensure({ message: 'Login or choose Guest to import JSON tabs.' });
      if (!okAuth) return { ok:false, error:'auth_required' };
    }
  }catch(_){ }

  // Ensure tabs folder exists and bump nextTabId if needed.
  try{
    const rInit = await fetch('/tabs/init', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:'{}', credentials:'same-origin' });
    const dInit = await rInit.json().catch(() => null);
    if (rInit.ok && dInit && dInit.ok && Number.isFinite(Number(dInit.max_tab_id))){
      try{
        const mx = Math.max(0, Math.floor(Number(dInit.max_tab_id)));
        if (typeof nextTabId !== 'undefined') nextTabId = Math.max(Number(nextTabId) || 1, mx + 1);
      }catch(_){ }
    }
  }catch(_){ }

  let snapObj = null;
  try{
    const snapText = buildJsonSnapshot(arr);
    snapObj = JSON.parse(String(snapText || ''));
  }catch(_){ snapObj = null; }
  const exportTabs = (snapObj && Array.isArray(snapObj.tabs)) ? snapObj.tabs : [];
  if (!exportTabs.length) return { ok:true, saved:0 };

  try{
    const resp = await fetch('/tabs/save_owned', {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body: JSON.stringify({ tabs: exportTabs }),
      credentials:'same-origin',
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data || !data.ok){
      const err = (data && data.error) ? String(data.error) : `HTTP ${resp.status}`;
      throw new Error(err);
    }

    // Apply any id remaps (rare; collision fallback).
    try{
      const idMap = (data.id_map && typeof data.id_map === 'object') ? data.id_map : null;
      if (idMap && typeof applyTabIdMap === 'function'){
        applyTabIdMap(idMap);
      }
    }catch(_){ }

    // Mark imported tabs as persisted so autosave won't skip them when empty.
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markSaved === 'function'){
        arr.forEach(t => {
          const id = (t && t.id != null) ? Number(t.id) : null;
          if (!Number.isFinite(Number(id)) || Number(id) <= 0) return;
          window.MD_TABS_AUTOSAVE.markSaved(Number(id));
        });
      }
    }catch(_){ }

    try{
      if (Number.isFinite(Number(data.max_tab_id)) && typeof nextTabId !== 'undefined'){
        const mx = Math.max(0, Math.floor(Number(data.max_tab_id)));
        nextTabId = Math.max(Number(nextTabId) || 1, mx + 1);
      }
    }catch(_){ }

    try{
      document.dispatchEvent(new CustomEvent('md:tabs-storage-updated', { detail: { saved: Array.isArray(data.saved) ? data.saved.length : 0 } }));
    }catch(_){ }

    return { ok:true, saved: Array.isArray(data.saved) ? data.saved.length : 0 };
  }catch(e){
    try{ showInfoToast(`Imported, but could not save tabs to disk: ${String(e && e.message ? e.message : e)}`); }catch(_){ }
    return { ok:false, error:String(e && e.message ? e.message : e) };
  }
}

importFileInp.onchange = async () => {
  const files = (importFileInp && importFileInp.files) ? Array.from(importFileInp.files) : [];
  if (!files.length) return;

  try{
    const jsonFiles = [];
    let sawSdf = false;
    for (const f of files){
      const name = String(f && f.name || '').toLowerCase();
      const isSdf = name.endsWith('.sdf') || name.endsWith('.sd');
      if (isSdf){ sawSdf = true; continue; }
      jsonFiles.push(f);
    }
    if (sawSdf){
      try{
        const msg = 'SDF import has moved. Open Compounds → Paste Compounds Data and drag & drop the SDF file there.';
        if (typeof showErrorModal === 'function') showErrorModal('Import failed', msg);
        else if (typeof showInfoToast === 'function') showInfoToast(msg);
      }catch(_){ }
    }
    if (!jsonFiles.length) return;

    const mergedTabs = [];
    for (const f of jsonFiles){
      let obj = null;
      try{
        const text = await f.text();
        obj = JSON.parse(text);
      }catch(_){
        try{ showInfoToast(`Skipped ${String(f && f.name || 'file')}: invalid JSON.`); }catch(__){ }
        continue;
      }

      let tabsSrc = null;
      try{
        if (obj && obj.__type === 'moldes_export' && Array.isArray(obj.tabs)) tabsSrc = obj.tabs;
        else if (obj && obj.__type === 'moldes_tab' && obj.tab && typeof obj.tab === 'object') tabsSrc = [obj.tab];
        else if (obj && obj.tab && typeof obj.tab === 'object') tabsSrc = [obj.tab];
      }catch(_){ tabsSrc = null; }

      if (!tabsSrc || !tabsSrc.length){
        try{ showInfoToast(`Skipped ${String(f && f.name || 'file')}: not a Molecular Designer export.`); }catch(__){ }
        continue;
      }
      mergedTabs.push(...tabsSrc);
    }

    if (!mergedTabs.length){
      try{ showInfoToast('Nothing to import.'); }catch(_){ }
      return;
    }

    try{
      const names = mergedTabs.map((t, i) => _mdTabNameForConfirm(t, i));
      const okImport = (typeof mdConfirmExternalTabImportNames === 'function')
        ? mdConfirmExternalTabImportNames(names)
        : true;
      if (!okImport){
        try{ showInfoToast('Import canceled.'); }catch(_){ }
        return;
      }
    }catch(_){
      try{ showInfoToast('Import canceled.'); }catch(__){ }
      return;
    }

    const mergedObj = { __type:'moldes_export', version: 999, timestamp: new Date().toISOString(), user:'', tabs: mergedTabs };
    const res = await mdImportTabsFromObject(mergedObj, { preserveTabIds:false, reason:'Importing JSON snapshot(s)' });
    await _mdSaveOwnedTabsFromSnapshots(res && res.created ? res.created : []);
  } catch (e) {
    try{ showErrorModal('Import failed', String(e)); }catch(_){ }
  } finally {
    // Allow re-selecting the same file(s).
    try{ importFileInp.value = ''; }catch(_){ }
  }
};