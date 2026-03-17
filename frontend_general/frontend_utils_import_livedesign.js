// MD_FILE_VERSION: 1.0.004 | CHANGED: 2026-02-25 12-40-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

(function initLiveDesignImport(){
  const LD_SUFFIX = ' (LiveDesign import)';
  const LD_SMILES_IDENTIFIERS = new Set(['SMILES', 'Compound Structure', 'Canonical Smiles (Canonical Smiles)']);

  const LD_EXACT_MAPPING_ROWS = [
    ['ARE-LUC activation assay (Comment)', 'ARE-LUC activation assay (Comment)'],
    ['ARE-LUC activation assay (cytotox IC50) [\u00B5M]', 'ARE-LUC activation assay (cytotox IC50), \u00B5M'],
    ['ARE-LUC activation assay (EC50) [uM]', 'ARE-LUC activation assay (EC50), uM'],
    ['Lot Corp Name', 'Calibr ID'],
    ['Chiral Counter (AlogP)', 'cLogP'],
    ['cLogP (cLogP)', 'cLogP'],
    ['CNS Desirability MPO (logP)', 'cLogP'],
    ['CNS Desirability MPO (T0_logP)', 'cLogP'],
    ['Quick Properties (AlogP)', 'cLogP'],
    ['Chiral Counter (FractionCSP3)', 'Fraction sp3'],
    ['Chiral Counter (HBA)', 'HBA Count'],
    ['Quick Properties (HBA(canvas))', 'HBA Count'],
    ['Quick Properties (HBA(maestro))', 'HBA Count'],
    ['CNS Desirability MPO (HBD)', 'HBD Count'],
    ['CNS Desirability MPO (T0_HBD)', 'HBD Count'],
    ['Quick Properties (HBD(canvas))', 'HBD Count'],
    ['Quick Properties (HBD(Lipinsky))', 'HBD Count'],
    ['Quick Properties (HBD(maestro))', 'HBD Count'],
    ['Lot Comments', 'Lot Comment'],
    ['Parent Molecular Formula', 'Molecular Formula'],
    ['Chiral Counter (MW)', 'Molecular Weight'],
    ['Chiral Counter (MWexact)', 'Molecular Weight'],
    ['CNS Desirability MPO (MW)', 'Molecular Weight'],
    ['CNS Desirability MPO (T0_MW)', 'Molecular Weight'],
    ['Lot Mol. Weight', 'Molecular Weight'],
    ['Lot Notebook Page', 'Notebook Page'],
    ['Parent Comments', 'Parent Comment'],
    ['Lot Project', 'Project'],
    ['Lot Chemist', 'Registered By'],
    ['Lot Date Registered', 'Registered On'],
    ['Lot Registration Date', 'Registered On'],
    ['Quick Properties (Ring Count)', 'Rings Count'],
    ['SMILES', 'SMILES'],
    ['Parent Stereo Category', 'Stereo Category'],
    ['LicensePlate', 'Structure ID'],
    ['Lot Supplier', 'Supplier'],
    ['Lot Vendor', 'Supplier'],
    ['Lot Supplier Compound ID', 'Supplier ID'],
    ['Lot Supplier ID', 'Supplier ID'],
    ['Lot Supplier Lot', 'Supplier ID'],
    ['Quick Properties (Heavy Atoms)', 'Heavy Atom Count'],
    ['Epik (Total Charge)', 'Total Charge'],
    ['Ligand Preparation (Formal Charge)', 'Total Charge'],
    ['CNS Desirability MPO (T0_TPSA)', 'Total Polar Surface Area'],
    ['CNS Desirability MPO (TPSA)', 'Total Polar Surface Area'],
  ];

  const LD_TARGET_KEY_MAP = new Map([
    ['Molecular Weight', 'prop:mw'],
    ['Molecular Formula', 'prop:formula'],
    ['Total Polar Surface Area', 'prop:tpsa'],
    ['HBD Count', 'prop:hbd'],
    ['HBA Count', 'prop:hba'],
    ['cLogP', 'prop:clogp'],
    ['Fraction sp3', 'prop:fsp3'],
    ['Rings Count', 'prop:rings'],
    ['Heavy Atom Count', 'prop:heavy_atoms'],
    ['Total Charge', 'prop:charge'],
    ['SMILES', 'id:smiles'],
    ['Structure ID', 'id:structure_id'],
    ['Calibr ID', 'id:calibr_id'],
    ['Stereo Category', 'id:stereo'],
    ['Registered By', 'reg:chemist'],
    ['Registered On', 'reg:reg_date'],
    ['Supplier', 'reg:vendor'],
    ['Supplier ID', 'reg:supplier_id'],
    ['Notebook Page', 'reg:notebook_page'],
    ['Lot Comment', 'reg:lot_comments'],
    ['Parent Comment', 'reg:parent_comments'],
    ['Project', 'reg:project'],
  ]);

  const inputLd = document.getElementById('importFileLiveDesign');

  const modeModal = document.getElementById('ldImportModeModal');
  const btnModeYes = document.getElementById('btnLdModeYes');
  const btnModeNo = document.getElementById('btnLdModeNo');
  const btnModeCancel = document.getElementById('btnLdModeCancel');

  const sheetModal = document.getElementById('ldSheetPickerModal');
  const sheetSub = document.getElementById('ldSheetPickerSubtitle');
  const sheetList = document.getElementById('ldSheetPickerList');
  const btnSheetCancel = document.getElementById('btnLdSheetCancel');

  const missingModal = document.getElementById('ldMissingIdModal');
  const missingText = document.getElementById('ldMissingIdText');
  const btnMissingYes = document.getElementById('btnLdMissingYes');
  const btnMissingNo = document.getElementById('btnLdMissingNo');
  const btnMissingCancel = document.getElementById('btnLdMissingCancel');

  const finalModal = document.getElementById('ldFinalModal');
  const finalSummaryText = document.getElementById('ldFinalSummaryText');
  const finalMappedList = document.getElementById('ldFinalMappedList');
  const finalUnmappedList = document.getElementById('ldFinalUnmappedList');
  const finalDestNew = document.getElementById('ldDestinationNew');
  const finalDestAppend = document.getElementById('ldDestinationAppend');
  const btnFinalMappedOnly = document.getElementById('btnLdFinalMappedOnly');
  const btnFinalMappedPlusUnmapped = document.getElementById('btnLdFinalMappedPlusUnmapped');
  const btnFinalMappedPlusAll = document.getElementById('btnLdFinalMappedPlusAll');
  const btnFinalAbort = document.getElementById('btnLdFinalAbort');
  const btnFinalClose = document.getElementById('btnLdFinalClose');

  let _ldBusy = false;

  function _lockScroll(lock){
    try{
      if (typeof lockScroll === 'function') return lockScroll(lock);
    }catch(_){ }
    try{ document.body.style.overflow = lock ? 'hidden' : ''; }catch(_){ }
  }

  function _showError(title, text){
    try{
      if (typeof showErrorModal === 'function') return showErrorModal(title, text);
    }catch(_){ }
    try{ alert(String(title || 'Import failed') + '\n\n' + String(text || '')); }catch(__){ }
  }

  function _showInfo(msg){
    try{ if (typeof showInfoToast === 'function') showInfoToast(msg); }catch(_){ }
  }

  function _trimCell(v){
    return String(v == null ? '' : v).trim();
  }

  function _cleanCell(v){
    return String(v == null ? '' : v).replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  }

  function _cleanTableCell(v){
    return _cleanCell(v).replace(/\n/g, ' ');
  }

  function _hasDbAccess(){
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

  function _stripLdSuffix(name){
    return _trimCell(name).replace(/\s*\(LiveDesign import(?:\s+\d+)?\)\s*$/i, '').trim();
  }

  function _uniqueLdImportedName(base, existingLower){
    const core = _stripLdSuffix(base) || 'Column';
    const have = existingLower instanceof Set ? existingLower : new Set();
    let cand = core + LD_SUFFIX;
    if (!have.has(cand.toLowerCase())){
      have.add(cand.toLowerCase());
      return cand;
    }
    let i = 2;
    while (true){
      cand = core + ' (LiveDesign import ' + String(i) + ')';
      if (!have.has(cand.toLowerCase())){
        have.add(cand.toLowerCase());
        return cand;
      }
      i += 1;
    }
  }

  function _safeHeaderName(name, idx){
    const t = _trimCell(name);
    return t || ('Column ' + String(Number(idx) + 1));
  }

  function _trimSmilesPipeSuffix(smiles){
    let out = _trimCell(smiles);
    while (/\|[^|]*\|\s*$/.test(out)){
      out = out.replace(/\|[^|]*\|\s*$/, '').trim();
    }
    return out;
  }

  function _isImportLocked(){
    try{
      return !!(window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive());
    }catch(_){
      return false;
    }
  }

  function _normExt(filename){
    const t = _trimCell(filename).toLowerCase();
    const i = t.lastIndexOf('.');
    return i >= 0 ? t.slice(i + 1) : '';
  }

  function _safeTabNameFromFile(name){
    const raw = _trimCell(name);
    const base = raw.replace(/\.[^.]+$/, '').trim();
    return base || 'LiveDesign Import';
  }

  function _arrayBufferToBase64(buf){
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk){
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function _modalClose(modal){
    if (!modal) return;
    try{ modal.style.display = 'none'; }catch(_){ }
    _lockScroll(false);
  }

  function _modalOpen(modal){
    if (!modal) return;
    try{ modal.style.display = 'flex'; }catch(_){ }
    _lockScroll(true);
  }

  function _askLiveDesignMode(){
    return new Promise((resolve) => {
      if (!modeModal || !btnModeYes || !btnModeNo){
        let ok = false;
        try{ ok = !!confirm('Is this a LiveDesign-based import?'); }catch(_){ ok = false; }
        resolve(ok ? 'yes' : 'no');
        return;
      }

      function cleanup(){
        try{ document.removeEventListener('keydown', onKey, true); }catch(_){ }
        try{ if (btnModeYes) btnModeYes.removeEventListener('click', onYes); }catch(_){ }
        try{ if (btnModeNo) btnModeNo.removeEventListener('click', onNo); }catch(_){ }
        try{ if (btnModeCancel) btnModeCancel.removeEventListener('click', onCancel); }catch(_){ }
        _modalClose(modeModal);
      }

      function finish(v){ cleanup(); resolve(v); }
      function onYes(){ finish('yes'); }
      function onNo(){ finish('no'); }
      function onCancel(){ finish(null); }
      function onKey(ev){ if (ev && ev.key === 'Escape') onCancel(); }

      try{ btnModeYes.addEventListener('click', onYes); }catch(_){ }
      try{ btnModeNo.addEventListener('click', onNo); }catch(_){ }
      try{ if (btnModeCancel) btnModeCancel.addEventListener('click', onCancel); }catch(_){ }
      try{ document.addEventListener('keydown', onKey, true); }catch(_){ }
      // Intentionally do not close this modal on outside clicks.
      _modalOpen(modeModal);
      try{ btnModeYes.focus(); }catch(_){ }
    });
  }

  function _askMissingIdentifiersWarning(msg){
    return new Promise((resolve) => {
      if (!missingModal || !btnMissingYes || !btnMissingNo || !missingText){
        let ok = false;
        try{ ok = !!confirm(msg); }catch(_){ ok = false; }
        resolve(ok);
        return;
      }

      try{ missingText.textContent = String(msg || ''); }catch(_){ }

      function cleanup(){
        try{ document.removeEventListener('keydown', onKey, true); }catch(_){ }
        try{ if (btnMissingYes) btnMissingYes.removeEventListener('click', onYes); }catch(_){ }
        try{ if (btnMissingNo) btnMissingNo.removeEventListener('click', onNo); }catch(_){ }
        try{ if (btnMissingCancel) btnMissingCancel.removeEventListener('click', onCancel); }catch(_){ }
        try{ missingModal.removeEventListener('mousedown', onBackdrop, true); }catch(_){ }
        _modalClose(missingModal);
      }

      function finish(v){ cleanup(); resolve(v); }
      function onYes(){ finish(true); }
      function onNo(){ finish(false); }
      function onCancel(){ finish(false); }
      function onKey(ev){ if (ev && ev.key === 'Escape') onCancel(); }
      function onBackdrop(ev){ try{ if (ev && ev.target === missingModal) onCancel(); }catch(_){ onCancel(); } }

      try{ btnMissingYes.addEventListener('click', onYes); }catch(_){ }
      try{ btnMissingNo.addEventListener('click', onNo); }catch(_){ }
      try{ if (btnMissingCancel) btnMissingCancel.addEventListener('click', onCancel); }catch(_){ }
      try{ document.addEventListener('keydown', onKey, true); }catch(_){ }
      try{ missingModal.addEventListener('mousedown', onBackdrop, true); }catch(_){ }
      _modalOpen(missingModal);
      try{ btnMissingYes.focus(); }catch(_){ }
    });
  }

  function _pickExcelSheet(filename, sheets){
    return new Promise((resolve) => {
      const names = Array.isArray(sheets) ? sheets.map(x => _trimCell(x)).filter(Boolean) : [];
      if (!names.length){ resolve(null); return; }
      if (names.length === 1){ resolve(names[0]); return; }

      if (!sheetModal || !sheetList){
        let out = null;
        try{ out = prompt('Select sheet:\n\n' + names.map((n, i) => String(i + 1) + ') ' + n).join('\n'), '1'); }catch(_){ out = null; }
        const n = Number.parseInt(_trimCell(out), 10);
        if (Number.isFinite(n) && n >= 1 && n <= names.length) resolve(names[n - 1]);
        else resolve(null);
        return;
      }

      try{ if (sheetSub) sheetSub.textContent = _trimCell(filename); }catch(_){ }
      try{ sheetList.innerHTML = ''; }catch(_){ }
      names.forEach((name) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'primary';
        btn.style.textAlign = 'left';
        btn.textContent = name;
        btn.addEventListener('click', () => finish(name));
        try{ sheetList.appendChild(btn); }catch(_){ }
      });

      function cleanup(){
        try{ document.removeEventListener('keydown', onKey, true); }catch(_){ }
        try{ if (btnSheetCancel) btnSheetCancel.removeEventListener('click', onCancel); }catch(_){ }
        try{ sheetModal.removeEventListener('mousedown', onBackdrop, true); }catch(_){ }
        _modalClose(sheetModal);
      }

      function finish(v){ cleanup(); resolve(v); }
      function onCancel(){ finish(null); }
      function onKey(ev){ if (ev && ev.key === 'Escape') onCancel(); }
      function onBackdrop(ev){ try{ if (ev && ev.target === sheetModal) onCancel(); }catch(_){ onCancel(); } }

      try{ if (btnSheetCancel) btnSheetCancel.addEventListener('click', onCancel); }catch(_){ }
      try{ document.addEventListener('keydown', onKey, true); }catch(_){ }
      try{ sheetModal.addEventListener('mousedown', onBackdrop, true); }catch(_){ }
      _modalOpen(sheetModal);
    });
  }

  function _askFinalImportDecision(summary){
    return new Promise((resolve) => {
      if (!finalModal || !btnFinalMappedOnly || !btnFinalMappedPlusUnmapped || !btnFinalMappedPlusAll || !btnFinalAbort){
        const ok = confirm(String(summary && summary.summaryText ? summary.summaryText : 'Proceed with LiveDesign import?'));
        resolve(ok ? { action: 'mapped_only', destination: 'new' } : null);
        return;
      }

      try{ if (finalSummaryText) finalSummaryText.textContent = String(summary && summary.summaryText ? summary.summaryText : ''); }catch(_){ }
      try{ if (finalMappedList) finalMappedList.value = String(summary && summary.mappedText ? summary.mappedText : ''); }catch(_){ }
      try{ if (finalUnmappedList) finalUnmappedList.value = String(summary && summary.unmappedText ? summary.unmappedText : ''); }catch(_){ }
      try{ if (finalDestNew) finalDestNew.checked = true; }catch(_){ }
      try{ if (finalDestAppend) finalDestAppend.checked = false; }catch(_){ }

      function destination(){
        try{
          if (finalDestAppend && finalDestAppend.checked) return 'append';
        }catch(_){ }
        return 'new';
      }

      function cleanup(){
        try{ document.removeEventListener('keydown', onKey, true); }catch(_){ }
        try{ btnFinalMappedOnly.removeEventListener('click', onMappedOnly); }catch(_){ }
        try{ btnFinalMappedPlusUnmapped.removeEventListener('click', onMappedPlusUnmapped); }catch(_){ }
        try{ btnFinalMappedPlusAll.removeEventListener('click', onMappedPlusAll); }catch(_){ }
        try{ btnFinalAbort.removeEventListener('click', onAbort); }catch(_){ }
        try{ if (btnFinalClose) btnFinalClose.removeEventListener('click', onAbort); }catch(_){ }
        _modalClose(finalModal);
      }

      function finish(v){ cleanup(); resolve(v); }
      function onMappedOnly(){ finish({ action:'mapped_only', destination: destination() }); }
      function onMappedPlusUnmapped(){ finish({ action:'mapped_unmapped', destination: destination() }); }
      function onMappedPlusAll(){ finish({ action:'mapped_all', destination: destination() }); }
      function onAbort(){ finish(null); }
      function onKey(ev){ if (ev && ev.key === 'Escape') onAbort(); }

      try{ btnFinalMappedOnly.addEventListener('click', onMappedOnly); }catch(_){ }
      try{ btnFinalMappedPlusUnmapped.addEventListener('click', onMappedPlusUnmapped); }catch(_){ }
      try{ btnFinalMappedPlusAll.addEventListener('click', onMappedPlusAll); }catch(_){ }
      try{ btnFinalAbort.addEventListener('click', onAbort); }catch(_){ }
      try{ if (btnFinalClose) btnFinalClose.addEventListener('click', onAbort); }catch(_){ }
      try{ document.addEventListener('keydown', onKey, true); }catch(_){ }
      // Intentionally do not close this modal on outside clicks.
      _modalOpen(finalModal);
      try{ btnFinalMappedOnly.focus(); }catch(_){ }
    });
  }

  function _detectDelimiter(text){
    const s = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/^\uFEFF/, '');
    const lines = s.split('\n').map(v => String(v || '')).filter(v => _trimCell(v) !== '').slice(0, 40);
    if (!lines.length) return null;

    function _countDelimsOutsideQuotes(line, delim){
      const ln = String(line || '');
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < ln.length; i++){
        const ch = ln[i];
        if (ch === '"'){
          const next = ln[i + 1];
          if (inQuotes && next === '"'){
            i += 1;
            continue;
          }
          inQuotes = !inQuotes;
          continue;
        }
        if (!inQuotes && ch === delim) count += 1;
      }
      return count;
    }

    const candidates = ['\t', ',', ';', '|'];
    let best = null;
    let bestScore = -1;

    for (const delim of candidates){
      const perLine = lines.map(ln => _countDelimsOutsideQuotes(ln, delim));
      const headerCount = Number(perLine[0] || 0);
      if (headerCount <= 0) continue;

      let withDelims = 0;
      let totalFields = 0;
      for (const c of perLine){
        if (c > 0){
          withDelims += 1;
          totalFields += (c + 1);
        }
      }
      if (!withDelims) continue;

      const avgFields = totalFields / withDelims;
      const score = (avgFields * 1000) + (withDelims * 10) + headerCount;
      if (score > bestScore){
        bestScore = score;
        best = delim;
      }
    }

    return best;
  }

  function _parseDelimited(text, delim){
    const out = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    const s = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/^\uFEFF/, '');

    for (let i = 0; i < s.length; i++){
      const ch = s[i];
      if (inQuotes){
        if (ch === '"'){
          const next = s[i + 1];
          if (next === '"'){
            field += '"';
            i += 1;
          } else {
            inQuotes = false;
          }
          continue;
        }
        field += ch;
        continue;
      }

      if (ch === '"'){
        inQuotes = true;
        continue;
      }
      if (ch === delim){
        row.push(field);
        field = '';
        continue;
      }
      if (ch === '\n'){
        row.push(field);
        field = '';
        out.push(row);
        row = [];
        continue;
      }
      field += ch;
    }

    row.push(field);
    out.push(row);

    while (out.length && out[out.length - 1].every(c => _trimCell(c) === '')) out.pop();
    return out;
  }

  function _parseTsvRows(tsv){
    const lines = String(tsv || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const rows = [];
    for (const ln of lines){
      if (_trimCell(ln) === '') continue;
      rows.push(String(ln || '').split('\t'));
    }
    return rows;
  }

  function _parseSdfRecords(text){
    const lines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const records = [];

    function parseRecord(recLines){
      const out = { molblock: '', tags: {} };
      const idxEnd = recLines.findIndex(l => _trimCell(l) === 'M  END');
      if (idxEnd < 0) return out;

      out.molblock = recLines.slice(0, idxEnd + 1).join('\n') + '\n';
      const tags = {};
      let i = idxEnd + 1;
      while (i < recLines.length){
        const line = String(recLines[i] || '');
        const m = line.match(/^>\s*<([^>]+)>/);
        if (!m){ i += 1; continue; }
        const tag = _trimCell(m[1]);
        i += 1;
        const valueLines = [];
        while (i < recLines.length){
          const v = String(recLines[i] || '');
          if (_trimCell(v) === '') break;
          valueLines.push(v);
          i += 1;
        }
        while (i < recLines.length && _trimCell(recLines[i]) === '') i += 1;
        tags[tag] = valueLines.join('\n');
      }
      out.tags = tags;
      return out;
    }

    let buf = [];
    for (let i = 0; i < lines.length; i++){
      const line = lines[i];
      if (_trimCell(line) === '$$$$'){
        const rec = parseRecord(buf);
        if (rec && rec.molblock) records.push(rec);
        buf = [];
      } else {
        buf.push(line);
      }
    }
    if (buf.some(x => _trimCell(x) !== '')){
      const rec = parseRecord(buf);
      if (rec && rec.molblock) records.push(rec);
    }
    return records;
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

  async function _fetchExcelSheets(base64Data, filename){
    const resp = await fetch(API + '/import/tabular', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ kind: 'excel', mode: 'sheets', filename, data_base64: base64Data })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      throw new Error(msg || 'Excel import failed');
    }
    return Array.isArray(data.sheets) ? data.sheets : [];
  }

  async function _fetchExcelSheetTsv(base64Data, filename, sheet){
    const resp = await fetch(API + '/import/tabular', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ kind: 'excel', mode: 'sheet', filename, sheet, data_base64: base64Data })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      throw new Error(msg || 'Excel sheet import failed');
    }
    return String(data.tsv || '');
  }

  async function _resolveIdentifierMap(tokens){
    const uniq = [];
    const seen = new Set();
    for (const tok0 of (tokens || [])){
      const tok = _trimCell(tok0);
      if (!tok || seen.has(tok)) continue;
      seen.add(tok);
      uniq.push(tok);
    }
    if (!uniq.length) return new Map();

    const resp = await fetch(API + '/well_data/resolve_identifiers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ identifiers: uniq })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      const err = new Error(msg || 'Identifier resolution failed');
      try{ err.code = String((data && data.code) || ''); }catch(_){ }
      throw err;
    }

    const out = new Map();
    const items = Array.isArray(data.items) ? data.items : [];
    for (const item of items){
      const tok = _trimCell(item && item.identifier);
      if (!tok) continue;
      const res = Array.isArray(item && item.results) ? item.results : [];
      out.set(tok, res);
    }
    return out;
  }

  async function _normalizeSmilesBatch(smilesList){
    const rows = (Array.isArray(smilesList) ? smilesList : []).map((s, i) => ({ id: String(i), smiles: _trimCell(s) }));
    const resp = await fetch(API + '/structure/normalize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ rows })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      throw new Error(msg || 'SMILES normalization failed');
    }
    const results = Array.isArray(data.results) ? data.results : [];
    const byIdx = new Map();
    for (let i = 0; i < results.length; i++){
      const r = results[i] || {};
      const idx = Number.isFinite(Number(r.index)) ? Number(r.index) : i;
      byIdx.set(idx, r);
    }
    const out = [];
    for (let i = 0; i < rows.length; i++) out.push(byIdx.get(i) || {});
    return out;
  }

  async function _loadAssayLabelMap(){
    const map = new Map();
    try{
      const resp = await fetch('/assays/catalog', { method:'GET', cache:'no-store' });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data || !data.ok || !data.catalog) return map;
      const items = Array.isArray(data.catalog.items) ? data.catalog.items : [];
      for (const it of items){
        const label = _trimCell(it && it.label);
        const protocol = _trimCell(it && it.protocol);
        const assay = _trimCell(it && it.assay);
        if (!label || !protocol || !assay) continue;
        if (!map.has(label)) map.set(label, { type:'assay', label, protocol, assay });
      }
    }catch(_){ }
    return map;
  }

  function _ldAssayLabelCandidate(srcHeader){
    const src = _trimCell(srcHeader);
    const m = src.match(/^(.*)\s+\[([^\]]+)\]$/);
    if (!m) return src;
    const core = _trimCell(m[1]);
    const unit = _trimCell(m[2]);
    if (!core || !unit) return src;
    return core + ', ' + unit;
  }

  function _firstNonEmptyByIndexes(values, idxs){
    const arr = Array.isArray(values) ? values : [];
    const ids = Array.isArray(idxs) ? idxs : [];
    for (const idx of ids){
      const i = Number(idx);
      if (!Number.isInteger(i) || i < 0 || i >= arr.length) continue;
      const v = _trimCell(arr[i]);
      if (v) return v;
    }
    return '';
  }

  function _asArrayRow(row, width){
    const w = Math.max(0, Number(width) || 0);
    const src = Array.isArray(row) ? row : [];
    const out = new Array(w).fill('');
    for (let i = 0; i < w; i++) out[i] = _cleanTableCell(src[i]);
    return out;
  }

  function _collectExistingDedupe(rows){
    const hashes = new Set();
    const sids = new Set();
    const src = Array.isArray(rows) ? rows : [];

    for (const r of src){
      if (!r || typeof r !== 'object') continue;
      const sid = _trimCell(r.id);
      const smi = _trimCell(r.smiles);
      if (smi){
        const h = _trimCell(r._structHash || (r._structureIdentity && r._structureIdentity.comparison_key));
        hashes.add(h || ('smiles::' + smi));
      } else if (sid){
        sids.add(sid);
      }
      const ids = Array.isArray(r._structureIds) ? r._structureIds : [];
      for (const v of ids){
        const t = _trimCell(v);
        if (t) sids.add(t);
      }
    }
    return { hashes, sids };
  }

  function _rowsNeedAcas(rows){
    const out = [];
    for (const r of (rows || [])){
      const smi = _trimCell(r && r.smiles);
      const sid = _trimCell(r && r.id);
      if (smi && !sid) out.push(r);
    }
    return out;
  }

  function _tabCloneImportState(tab){
    const out = tab || {};
    try{
      out.customCols = Array.isArray(state.customCols) ? state.customCols.map(c => {
        const col = (c && typeof c === 'object') ? { key:c.key, name:c.name, kind:c.kind || 'text' } : null;
        if (!col) return c;
        try{
          const k = String(c && c.key || '');
          if (k.startsWith('assay:') && c && c.assay && typeof c.assay === 'object'){
            col.assay = { protocol: String(c.assay.protocol || ''), assay: String(c.assay.assay || '') };
            col.lotView = !!c.lotView;
            col.autoLotView = false;
            if (c.assayView && typeof c.assayView === 'object'){
              col.assayView = {
                mode: String(c.assayView.mode || (col.lotView ? 'lot' : 'unagg')),
                mode_user: c.assayView.mode_user === true,
                avg_dp: Number(c.assayView.avg_dp != null ? c.assayView.avg_dp : 3),
                sd_dp: Number(c.assayView.sd_dp != null ? c.assayView.sd_dp : 3),
                avg_kind: String(c.assayView.avg_kind || 'arith'),
                sd_kind: String(c.assayView.sd_kind || 'arith'),
                ext_mode: String(c.assayView.ext_mode || 'default'),
                ext_custom: String(c.assayView.ext_custom || ''),
              };
            }
          }
        }catch(_){ }
        return col;
      }) : [];
    }catch(_){ }

    try{ out.colWidths = JSON.parse(JSON.stringify(state.colWidths || {})); }catch(_){ out.colWidths = {}; }
    try{ out.colWidthsUser = new Set(state.colWidthsUser || []); }catch(_){ out.colWidthsUser = new Set(); }
    out.rowHeightPx = (Number.isFinite(Number(state.rowHeightPx)) && Number(state.rowHeightPx) > 0) ? Number(state.rowHeightPx) : null;
    try{ out.frozenCols = new Set(state.frozenCols || new Set(['sel'])); out.frozenCols.add('sel'); }catch(_){ out.frozenCols = new Set(['sel']); }
    try{ out.colOrderFrozen = Array.isArray(state.colOrderFrozen) ? state.colOrderFrozen.slice() : []; }catch(_){ out.colOrderFrozen = []; }
    try{ out.colOrderNormal = Array.isArray(state.colOrderNormal) ? state.colOrderNormal.slice() : []; }catch(_){ out.colOrderNormal = []; }

    try{
      out.resFilters = {};
      const srcFilters = (state.resFilters && typeof state.resFilters === 'object') ? state.resFilters : {};
      for (const k of Object.keys(srcFilters)){
        const vals = srcFilters[k];
        if (vals && (vals instanceof Set) && vals.size) out.resFilters[k] = new Set(vals);
      }
    }catch(_){ out.resFilters = {}; }

    out.masterOn = false;
    out.sortSpec = { index: null, asc: true, key: null };
    out.prevCols = { maxPos: 0, maxStaples: 0, customCount: Array.isArray(out.customCols) ? out.customCols.length : 0 };
    try{ if (typeof resMode !== 'undefined' && resMode) out.resModeValue = resMode.value; }catch(_){ }
  }

  function _getImportLimits(){
    const s = (window.MD_SETTINGS && typeof window.MD_SETTINGS === 'object') ? window.MD_SETTINGS : {};
    function clamp(v, min, max, fallback){
      const n = Math.floor(Number(v));
      if (!Number.isFinite(n)) return fallback;
      if (Number.isFinite(min) && n < min) return min;
      if (Number.isFinite(max) && n > max) return max;
      return n;
    }
    return {
      maxRowsPerTab: clamp(s.maxRowsPerTab, 1000, 200000, 20000),
      maxTabs: clamp(s.maxTabs, 1, 100, 20),
    };
  }

  function _columnExistsByKey(key){
    return !!(Array.isArray(state.customCols) && state.customCols.some(c => c && c.key === key));
  }

  function _columnExistsAssay(protocol, assay){
    const p = _trimCell(protocol);
    const a = _trimCell(assay);
    if (!p || !a) return null;
    const cols = Array.isArray(state.customCols) ? state.customCols : [];
    for (const c of cols){
      const k = _trimCell(c && c.key);
      if (!k || !k.startsWith('assay:')) continue;
      const cc = c && c.assay && typeof c.assay === 'object' ? c.assay : null;
      if (!cc) continue;
      if (_trimCell(cc.protocol) === p && _trimCell(cc.assay) === a) return k;
    }
    return null;
  }

  function _ensureDataColumnByKey(key, fallbackLabel){
    const k = _trimCell(key);
    if (!k) return null;
    if (_columnExistsByKey(k)) return k;
    try{
      if (typeof ensureColumnForKey === 'function'){
        ensureColumnForKey(k);
        return k;
      }
    }catch(_){ }
    try{
      if (!Array.isArray(state.customCols)) state.customCols = [];
      state.customCols.push({ key: k, name: _trimCell(fallbackLabel) || k, kind: 'text' });
      return k;
    }catch(_){
      return null;
    }
  }

  function _addSuffixedColumns(colDescs){
    const cols = Array.isArray(colDescs) ? colDescs : [];
    const idxToKey = new Map();
    if (!cols.length) return idxToKey;

    const existingLower = new Set();
    try{
      (state.customCols || []).forEach(c => {
        const n = _trimCell(c && c.name);
        if (n) existingLower.add(n.toLowerCase());
      });
    }catch(_){ }

    for (const desc of cols){
      const idx = Number(desc && desc.idx);
      if (!Number.isInteger(idx) || idx < 0) continue;
      let key = '';
      try{ key = (typeof genUniqueMetaKey === 'function') ? String(genUniqueMetaKey()) : ('meta:' + String(Date.now()) + '_' + String(idx)); }catch(_){ key = 'meta:' + String(Date.now()) + '_' + String(idx); }
      const baseName = _safeHeaderName(desc && desc.header, idx);
      const colName = _uniqueLdImportedName(baseName, existingLower);
      try{
        if (!Array.isArray(state.customCols)) state.customCols = [];
        state.customCols.push({ key, name: colName, kind: 'text' });
        idxToKey.set(idx, key);
      }catch(_){ }
    }
    return idxToKey;
  }

  function _resolveMappedTarget(sourceHeader, assayLabelMap){
    const src = _trimCell(sourceHeader);
    if (!src) return null;

    const exact = new Map(LD_EXACT_MAPPING_ROWS);
    if (exact.has(src)){
      const targetLabel = _trimCell(exact.get(src));
      if (!targetLabel) return null;
      const key = LD_TARGET_KEY_MAP.get(targetLabel) || '';
      if (key) return { type: 'key', key, targetLabel, source: 'exact' };
      if (assayLabelMap && assayLabelMap.has(targetLabel)){
        const assay = assayLabelMap.get(targetLabel);
        return { type:'assay', protocol:assay.protocol, assay:assay.assay, targetLabel, source:'exact' };
      }
      return null;
    }

    const assayCandidate = _ldAssayLabelCandidate(src);
    if (assayLabelMap && assayLabelMap.has(assayCandidate)){
      const assay = assayLabelMap.get(assayCandidate);
      return { type:'assay', protocol:assay.protocol, assay:assay.assay, targetLabel:assayCandidate, source:'assay_rule' };
    }
    if (assayLabelMap && assayLabelMap.has(src)){
      const assay = assayLabelMap.get(src);
      return { type:'assay', protocol:assay.protocol, assay:assay.assay, targetLabel:src, source:'assay_rule' };
    }
    return null;
  }

  async function _parseLiveDesignFile(file){
    const ext = _normExt(file && file.name);

    if (ext === 'csv'){
      const raw = await file.text();
      const delim = _detectDelimiter(raw) || ',';
      const rows = _parseDelimited(raw, delim);
      if (!rows.length) throw new Error('LiveDesign CSV has no rows.');
      return { headers: rows[0] || [], rows: rows.slice(1), sheetName: '' };
    }

    if (ext === 'xlsx' || ext === 'xls' || ext === 'xlsm' || ext === 'xltx' || ext === 'xltm'){
      const b64 = _arrayBufferToBase64(await file.arrayBuffer());
      const sheets = await _fetchExcelSheets(b64, file.name);
      if (!sheets.length) throw new Error('Excel file has no sheets.');
      const chosen = await _pickExcelSheet(file.name, sheets);
      if (!chosen) throw new Error('Import canceled.');
      const tsv = await _fetchExcelSheetTsv(b64, file.name, chosen);
      const rows = _parseTsvRows(tsv);
      if (!rows.length) throw new Error('Selected sheet has no rows.');
      return { headers: rows[0] || [], rows: rows.slice(1), sheetName: chosen };
    }

    if (ext === 'sdf' || ext === 'sd'){
      const raw = await file.text();
      const records = _parseSdfRecords(raw);
      if (!records.length) throw new Error('SDF did not contain readable records.');

      const headers = [];
      const seen = new Set();
      for (const rec of records){
        const tags = (rec && rec.tags && typeof rec.tags === 'object') ? rec.tags : {};
        for (const key of Object.keys(tags)){
          const tag = _trimCell(key);
          if (!tag || seen.has(tag)) continue;
          seen.add(tag);
          headers.push(tag);
        }
      }

      let primarySmilesIdx = -1;
      for (let i = 0; i < headers.length; i++){
        if (LD_SMILES_IDENTIFIERS.has(_trimCell(headers[i]))){
          primarySmilesIdx = i;
          break;
        }
      }
      if (primarySmilesIdx < 0){
        headers.unshift('SMILES');
        primarySmilesIdx = 0;
      }

      const rows = records.map((rec) => {
        const arr = new Array(headers.length).fill('');
        const tags = (rec && rec.tags && typeof rec.tags === 'object') ? rec.tags : {};
        for (let i = 0; i < headers.length; i++){
          const h = headers[i];
          if (Object.prototype.hasOwnProperty.call(tags, h)) arr[i] = String(tags[h] == null ? '' : tags[h]);
        }
        return arr;
      });

      const needIdx = [];
      const molblocks = [];
      for (let i = 0; i < rows.length; i++){
        const row = rows[i];
        let hasSmiles = false;
        for (let c = 0; c < headers.length; c++){
          const h = _trimCell(headers[c]);
          if (!LD_SMILES_IDENTIFIERS.has(h)) continue;
          const v = _trimSmilesPipeSuffix(_trimCell(row[c]));
          if (v){
            row[c] = v;
            hasSmiles = true;
            break;
          }
        }
        if (!hasSmiles){
          needIdx.push(i);
          molblocks.push(String((records[i] && records[i].molblock) || ''));
        }
      }

      if (needIdx.length){
        const items = await _molblocksToSmiles(molblocks);
        for (let j = 0; j < needIdx.length; j++){
          const idx = needIdx[j];
          const it = items[j] || {};
          const smi = (it && it.ok) ? _trimSmilesPipeSuffix(_trimCell(it.smiles)) : '';
          if (smi) rows[idx][primarySmilesIdx] = smi;
        }
      }

      return { headers, rows, sheetName: '' };
    }

    throw new Error('Unsupported LiveDesign file format: .' + String(ext || '?'));
  }

  async function _runLiveDesignImport(file){
    const ext = _normExt(file && file.name);
    const allowed = new Set(['csv', 'xlsx', 'xls', 'xlsm', 'xltx', 'xltm', 'sdf', 'sd']);
    if (!allowed.has(ext)){
      throw new Error('LiveDesign mode supports only .csv, .xlsx, .xls, .sdf, and .sd files.');
    }

    if (!(await checkServer(true))){
      throw new Error('Please start moldes_api_server.py; the status will update automatically.');
    }

    try{
      if (window.MD_AUTH && typeof window.MD_AUTH.ensure === 'function'){
        const okAuth = await window.MD_AUTH.ensure({ message: 'Login or choose Guest to import LiveDesign reports.' });
        if (!okAuth) throw new Error('Import canceled.');
      }
    }catch(e){
      throw e;
    }

    const parsed = await _parseLiveDesignFile(file);
    const headersRaw = Array.isArray(parsed.headers) ? parsed.headers : [];
    const colCount = headersRaw.length;
    if (!colCount) throw new Error('Import file does not contain header columns.');

    const headers = headersRaw.map((h, i) => _safeHeaderName(_cleanTableCell(h), i));
    const tableRows = (Array.isArray(parsed.rows) ? parsed.rows : []).map(r => _asArrayRow(r, colCount));

    const assayLabelMap = await _loadAssayLabelMap();

    const colDescs = headers.map((h, idx) => {
      const mapped = _resolveMappedTarget(h, assayLabelMap);
      return { idx, header: h, mapped };
    });

    const mappedCols = colDescs.filter(c => !!c.mapped);
    const unmappedCols = colDescs.filter(c => !c.mapped);

    const mappedLines = mappedCols.length
      ? mappedCols.map(c => _safeHeaderName(c.header, c.idx) + ' -> ' + _trimCell(c.mapped.targetLabel))
      : ['(none)'];

    const unmappedLines = unmappedCols.length
      ? unmappedCols.map(c => _safeHeaderName(c.header, c.idx))
      : ['(none)'];

    const summaryText = String(mappedCols.length) + ' out of ' + String(colDescs.length) + ' imported column were successfully mapped, OK to proceed?';
    const finalDecision = await _askFinalImportDecision({
      summaryText,
      mappedText: mappedLines.join('\n'),
      unmappedText: unmappedLines.join('\n')
    });
    if (!finalDecision) throw new Error('Import canceled.');

    const destinationMode = finalDecision.destination === 'append' ? 'append' : 'new';

    const licenseIdxs = colDescs.filter(c => c.header === 'LicensePlate').map(c => c.idx);
    const lotIdxs = colDescs.filter(c => c.header === 'Lot Corp Name').map(c => c.idx);
    const smilesIdxs = colDescs.filter(c => LD_SMILES_IDENTIFIERS.has(c.header)).map(c => c.idx);

    const rowInfo = tableRows.map((row, i) => {
      const license = _firstNonEmptyByIndexes(row, licenseIdxs);
      const lot = _firstNonEmptyByIndexes(row, lotIdxs);
      const smilesRaw = _trimSmilesPipeSuffix(_firstNonEmptyByIndexes(row, smilesIdxs));
      return {
        line: i + 2,
        rowValues: row,
        license,
        lot,
        smilesRaw,
        missingIdentifiers: (!license && !lot && !smilesRaw),
      };
    });

    const missingRows = rowInfo.filter(r => r.missingIdentifiers);
    if (missingRows.length){
      const msg = String(missingRows.length) + ' out of ' + String(rowInfo.length) + ' rows will not be added because they are missing compounds identifiers, OK to proceed?';
      const okMissing = await _askMissingIdentifiersWarning(msg);
      if (!okMissing) throw new Error('Import canceled.');
    }

    const usableRows = rowInfo.filter(r => !r.missingIdentifiers);
    if (!usableRows.length) throw new Error('No rows remain after removing rows with missing identifiers.');

    const dbAccess = _hasDbAccess();
    let byLicense = new Map();
    let byLot = new Map();

    if (dbAccess){
      const licenseTokens = usableRows.map(r => r.license).filter(Boolean);
      const lotTokens = usableRows.map(r => r.lot).filter(Boolean);
      if (licenseTokens.length) byLicense = await _resolveIdentifierMap(licenseTokens);
      if (lotTokens.length) byLot = await _resolveIdentifierMap(lotTokens);
    }

    const candidates = [];
    for (const r of usableRows){
      let used = false;
      if (dbAccess && r.license){
        const rows = byLicense.get(r.license) || [];
        if (rows.length){
          for (const hit of rows){
            const sid = _trimCell(hit && hit.structure_id);
            const smi = _trimSmilesPipeSuffix(_trimCell(hit && hit.smiles));
            if (!sid && !smi) continue;
            candidates.push({ line:r.line, rowValues:r.rowValues, sid, smilesRaw:smi, source:'LicensePlate' });
          }
          used = true;
        }
      }
      if (!used && dbAccess && r.lot){
        const rows = byLot.get(r.lot) || [];
        if (rows.length){
          for (const hit of rows){
            const sid = _trimCell(hit && hit.structure_id);
            const smi = _trimSmilesPipeSuffix(_trimCell(hit && hit.smiles));
            if (!sid && !smi) continue;
            candidates.push({ line:r.line, rowValues:r.rowValues, sid, smilesRaw:smi, source:'Lot Corp Name' });
          }
          used = true;
        }
      }
      if (!used && r.smilesRaw){
        candidates.push({ line:r.line, rowValues:r.rowValues, sid:'', smilesRaw:r.smilesRaw, source:'SMILES' });
      }
    }

    if (!candidates.length) throw new Error('No structures could be resolved from the selected LiveDesign file.');

    const normalizeInput = [];
    const normalizeIdx = [];
    for (let i = 0; i < candidates.length; i++){
      const smi = _trimSmilesPipeSuffix(_trimCell(candidates[i].smilesRaw));
      if (!smi) continue;
      normalizeInput.push(smi);
      normalizeIdx.push(i);
      candidates[i].smilesInput = smi;
    }

    if (normalizeInput.length){
      const norm = await _normalizeSmilesBatch(normalizeInput);
      for (let j = 0; j < norm.length; j++){
        const idx = normalizeIdx[j];
        const rec = norm[j] || {};
        const std = _trimCell(rec.standardized_smiles || rec.smiles);
        const hash = _trimCell(rec.comparison_key || rec.hash);
        if (std){
          candidates[idx].smiles = std;
          candidates[idx].identity = rec;
          candidates[idx].hash = hash || ('smiles::' + std);
        }
      }
    }

    const prepared = [];
    let rejected = 0;
    for (const c of candidates){
      const sid = _trimCell(c.sid);
      const smi = _trimCell(c.smiles);
      if (!smi && !sid){
        rejected += 1;
        continue;
      }
      prepared.push({
        line: c.line,
        rowValues: c.rowValues,
        sid,
        smiles: smi,
        smilesInput: _trimCell(c.smilesInput || c.smilesRaw),
        hash: _trimCell(c.hash),
        identity: c.identity || null,
      });
    }

    if (!prepared.length) throw new Error('No valid compounds remained after SMILES normalization.');

    const limits = _getImportLimits();
    const fileBase = _safeTabNameFromFile(file && file.name);

    const mappedUniqueTargets = [];
    const mappedSeen = new Set();
    for (const c of mappedCols){
      const m = c.mapped;
      const id = (m.type === 'assay')
        ? ('assay::' + _trimCell(m.protocol) + '::' + _trimCell(m.assay))
        : ('key::' + _trimCell(m.key));
      if (mappedSeen.has(id)) continue;
      mappedSeen.add(id);
      mappedUniqueTargets.push(m);
    }

    let suffixSourceCols = [];
    if (finalDecision.action === 'mapped_unmapped') suffixSourceCols = unmappedCols;
    else if (finalDecision.action === 'mapped_all') suffixSourceCols = colDescs;

    let lockToken = null;
    try{
      if (window.ImportLock && typeof window.ImportLock.begin === 'function'){
        lockToken = window.ImportLock.begin({ reason: 'Importing LiveDesign report' });
      }
    }catch(_){ lockToken = null; }

    try{
      let targetTab = null;
      let continuationCount = 1;

      if (destinationMode === 'append'){
        targetTab = (typeof getActiveTab === 'function') ? getActiveTab() : null;
        if (!targetTab){
          throw new Error('No active tab is available for append import.');
        }
      } else {
        const have = (Array.isArray(tabs) ? tabs.length : 0);
        if (have + 1 > limits.maxTabs){
          throw new Error('Import would exceed the maximum number of tabs (' + String(limits.maxTabs) + ').');
        }

        let snapshot = null;
        try{
          if (typeof createNewTabSnapshot === 'function') snapshot = await createNewTabSnapshot(fileBase, { reason:'LiveDesign import' });
        }catch(_){ snapshot = null; }
        if (!snapshot) snapshot = makeEmptyTabSnapshot(fileBase);

        const current = (typeof getActiveTab === 'function') ? getActiveTab() : null;
        if (current) snapshotActiveTab(current);
        tabs.push(snapshot);
        applyTabSnapshot(snapshot);
        render();
        renderTabStrip();
        targetTab = snapshot;
      }

      const mappedPropKeys = [];
      const mappedWellKeys = [];
      const mappedAssayKeys = [];

      for (const m of mappedUniqueTargets){
        if (m.type === 'key'){
          const key = _ensureDataColumnByKey(m.key, m.targetLabel);
          if (!key) continue;
          if (key.startsWith('prop:')) mappedPropKeys.push(key);
          else if (key.startsWith('reg:')) mappedWellKeys.push(key);
          else if (key.startsWith('id:') && key !== 'id:smiles' && key !== 'id:structure_id') mappedWellKeys.push(key);
          continue;
        }

        if (m.type === 'assay'){
          let assayKey = _columnExistsAssay(m.protocol, m.assay);
          if (!assayKey){
            try{
              if (window.MD_ASSAYS && typeof window.MD_ASSAYS.addAssayColumnInstance === 'function'){
                assayKey = window.MD_ASSAYS.addAssayColumnInstance(m.protocol, m.assay, m.targetLabel || (m.protocol + ' (' + m.assay + ')'));
              }
            }catch(_){ assayKey = null; }
          }
          if (assayKey) mappedAssayKeys.push(assayKey);
        }
      }

      const suffixIdxToKey = _addSuffixedColumns(suffixSourceCols);

      const dedupe = _collectExistingDedupe(state.rows || []);
      const insertedRows = [];
      let duplicates = 0;
      let capacitySkipped = 0;

      async function ensureRoom(){
        if (!Array.isArray(state.rows)) state.rows = [];
        if (state.rows.length < limits.maxRowsPerTab) return true;
        if (!Array.isArray(tabs) || tabs.length >= limits.maxTabs) return false;

        continuationCount += 1;
        const nextName = fileBase + ' (import ' + String(continuationCount) + ')';

        let snapshot = null;
        try{
          if (typeof createNewTabSnapshot === 'function') snapshot = await createNewTabSnapshot(nextName, { reason:'LiveDesign import continuation' });
        }catch(_){ snapshot = null; }
        if (!snapshot) snapshot = makeEmptyTabSnapshot(nextName);

        const current = (typeof getActiveTab === 'function') ? getActiveTab() : null;
        if (current) snapshotActiveTab(current);
        _tabCloneImportState(snapshot);

        tabs.push(snapshot);
        applyTabSnapshot(snapshot);
        render();
        renderTabStrip();
        return true;
      }

      for (const rec of prepared){
        const sid = _trimCell(rec.sid);
        const smi = _trimCell(rec.smiles);
        const hash = _trimCell(rec.hash) || (smi ? ('smiles::' + smi) : '');

        if (smi){
          if (dedupe.hashes.has(hash)){
            duplicates += 1;
            continue;
          }
        } else if (sid){
          if (dedupe.sids.has(sid)){
            duplicates += 1;
            continue;
          }
        }

        const hasRoom = await ensureRoom();
        if (!hasRoom){
          capacitySkipped += 1;
          continue;
        }

        const row = { id: sid, smiles: smi, meta: {} };
        if (rec.identity){
          try{
            if (typeof _siApplyToRow === 'function') _siApplyToRow(row, rec.identity, rec.smilesInput || smi);
          }catch(_){ }
        }
        if (smi){
          if (!row._structHash) row._structHash = hash;
        }

        for (const [idx, key] of suffixIdxToKey.entries()){
          const val = _cleanCell((rec.rowValues || [])[idx]);
          if (val !== '') row.meta[key] = val;
        }

        try{ if (!Object.keys(row.meta).length) delete row.meta; }catch(_){ }

        state.rows.push(row);
        insertedRows.push(row);

        if (smi) dedupe.hashes.add(hash);
        else if (sid) dedupe.sids.add(sid);
      }

      bumpRowsEpoch();
      render();
      renderTabStrip();

      if (insertedRows.length){
        try{
          const pKeys = Array.from(new Set(mappedPropKeys));
          if (pKeys.length && typeof PropCalc !== 'undefined' && PropCalc && typeof PropCalc.scheduleForRows === 'function'){
            PropCalc.scheduleForRows(insertedRows.slice(), pKeys);
          }
        }catch(_){ }

        try{
          const wKeys = Array.from(new Set(mappedWellKeys));
          if (wKeys.length && window.WellData && typeof window.WellData.scheduleForRows === 'function'){
            window.WellData.scheduleForRows(insertedRows.slice(), wKeys);
          }
        }catch(_){ }

        try{
          const aKeys = Array.from(new Set(mappedAssayKeys));
          if (aKeys.length && window.AssayData && typeof window.AssayData.scheduleForRows === 'function'){
            window.AssayData.scheduleForRows(insertedRows.slice(), aKeys);
          }
        }catch(_){ }

        if (_hasDbAccess()){
          try{
            const acasRows = _rowsNeedAcas(insertedRows);
            if (acasRows.length && typeof _acasSchedule === 'function') _acasSchedule(acasRows);
          }catch(_){ }
        }
      }

      if (!insertedRows.length){
        throw new Error(
          'No new rows were inserted (all rows were duplicates, invalid, or over capacity).'
          + ' Duplicates skipped: ' + String(duplicates)
          + '; Rejected after normalization: ' + String(rejected)
          + '; Skipped by capacity: ' + String(capacitySkipped) + '.'
        );
      }

      const msgParts = [];
      msgParts.push('LiveDesign import complete. Inserted: ' + String(insertedRows.length));
      if (duplicates) msgParts.push('Duplicates skipped: ' + String(duplicates));
      if (rejected) msgParts.push('Rejected after normalization: ' + String(rejected));
      if (capacitySkipped) msgParts.push('Skipped by capacity: ' + String(capacitySkipped));
      _showInfo(msgParts.join(' | '));
    } finally {
      try{
        if (lockToken != null && window.ImportLock && typeof window.ImportLock.end === 'function'){
          window.ImportLock.end(lockToken);
        }
      }catch(_){ }
    }
  }

  async function _onLiveDesignFilePicked(){
    if (!inputLd || !inputLd.files || !inputLd.files.length) return;

    const file = inputLd.files[0];
    try{ inputLd.value = ''; }catch(_){ }
    if (!file) return;

    if (_ldBusy){
      _showInfo('Import in progress. Please wait until it finishes.');
      return;
    }

    const ext = _normExt(file.name);
    if (ext === 'json'){
      _showError('Import failed', 'LiveDesign mode does not accept JSON files. Choose No in the first step to import JSON tabs.');
      return;
    }

    _ldBusy = true;
    try{
      await _runLiveDesignImport(file);
    }catch(e){
      const msg = String(e && e.message ? e.message : e);
      if (msg === 'Import canceled.' || msg === 'Import canceled') return;
      _showError('LiveDesign import failed', msg);
    }finally{
      _ldBusy = false;
    }
  }

  async function mdOpenThirdPartyImportPicker(){
    if (_isImportLocked()){
      _showInfo('Import in progress. Please wait until it finishes.');
      return;
    }

    const mode = await _askLiveDesignMode();
    if (mode === 'no'){
      try{
        if (typeof window.mdOpenJsonImportPicker === 'function') window.mdOpenJsonImportPicker();
      }catch(_){ }
      return;
    }
    if (mode !== 'yes') return;

    if (!inputLd){
      _showError('Import failed', 'LiveDesign import picker is unavailable in this build.');
      return;
    }

    _showInfo('Select one LiveDesign export (.csv, .xlsx, .xls, .sdf)...');
    try{ inputLd.value = ''; }catch(_){ }
    try{ inputLd.click(); }catch(_){ }
  }

  try{
    window.mdOpenThirdPartyImportPicker = mdOpenThirdPartyImportPicker;
  }catch(_){ }

  try{
    if (inputLd) inputLd.addEventListener('change', () => { void _onLiveDesignFilePicked(); });
  }catch(_){ }
})();
