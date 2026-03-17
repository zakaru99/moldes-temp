// MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-24 10-19-39
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


  function _colLabel(idx){
    let n = Math.floor(Number(idx));
    if (!Number.isFinite(n) || n < 0) return '';
    let out = '';
    while (n >= 0){
      out = String.fromCharCode(65 + (n % 26)) + out;
      n = Math.floor(n / 26) - 1;
    }
    return out;
  }

  function _cellText(x){
    return (x == null) ? '' : String(x);
  }
  function _trimCell(x){
    return _cellText(x).trim();
  }

  function _stripImportedSuffix(name){
    return _trimCell(name).replace(/\s*\(imported(?:\s+\d+)?\)\s*$/i, '').trim();
  }

  function _uniqueImportedName(base, existingLower){
    const core = _stripImportedSuffix(base) || 'Column';
    const have = existingLower || new Set();
    let cand = `${core} (imported)`;
    if (!have.has(cand.toLowerCase())){
      have.add(cand.toLowerCase());
      return cand;
    }
    let i = 2;
    while (true){
      cand = `${core} (imported ${i})`;
      const k = cand.toLowerCase();
      if (!have.has(k)){
        have.add(k);
        return cand;
      }
      i++;
    }
  }

  function _addImportedColumn(baseLabel, existingLower){
    const name = _uniqueImportedName(baseLabel, existingLower);
    const col = { key: genUniqueMetaKey(), name, kind: 'text' };
    state.customCols.push(col);
    return col;
  }

  function _clampInt(v, min, max, fallback){
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n)) return fallback;
    if (Number.isFinite(min) && n < min) return min;
    if (Number.isFinite(max) && n > max) return max;
    return n;
  }

  function _getImportLimits(){
    const s = (window.MD_SETTINGS && typeof window.MD_SETTINGS === 'object') ? window.MD_SETTINGS : {};
    return {
      maxRowsPerTab: _clampInt(s.maxRowsPerTab, 1000, 200000, 20000),
      maxTabs: _clampInt(s.maxTabs, 1, 100, 20),
    };
  }

  function _rtumsStatus(msg){
    try{
      const m = (msg == null) ? '' : String(msg);
      if (window.RTUMs && typeof window.RTUMs.status === 'function'){
        window.RTUMs.status(m, { sticky:true, log:false });
      } else if (window.RTUMs && typeof window.RTUMs.push === 'function'){
        window.RTUMs.push(m);
      }
    }catch(_){ }
  }

  function _rtumsClearStatus(){
    try{
      if (window.RTUMs && typeof window.RTUMs.status === 'function'){
        window.RTUMs.status('', { sticky:false, log:false });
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

  function _nextFrame(){
    return new Promise((resolve) => {
      try{ requestAnimationFrame(() => resolve()); }catch(_){ setTimeout(resolve, 0); }
    });
  }

  function _extractIdentifierTokens(value){
    const s0 = _cellText(value);
    if (!s0) return [];
    const s = s0
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .trim();
    if (!s) return [];
    // Keep typical identifier characters: letters/digits, "_", "-", ":".
    // Everything else becomes a separator.
    const parts = s.split(/[^A-Za-z0-9:_-]+/).map(t => t.trim()).filter(Boolean);
    // Also strip surrounding quotes from each token (handles copy/paste artifacts).
    return parts.map(t => {
      if (t.length >= 2 && t[0] === t[t.length - 1] && (t[0] === '"' || t[0] === "'")){
        return t.slice(1, -1).trim();
      }
      return t;
    }).filter(Boolean);
  }

  async function _resolveWellIdentifiers(identifiers){
    const ids = Array.isArray(identifiers) ? identifiers.map(x => _cellText(x).trim()).filter(Boolean) : [];
    if (!ids.length) return { items: [], stats: { input: 0, resolved: 0, not_found: 0, results: 0 } };

    const resp = await fetch(API + '/well_data/resolve_identifiers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ identifiers: ids })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      const code = (data && data.code) ? String(data.code) : '';
      const err = new Error(msg || 'Identifier resolution failed');
      err.code = code;
      throw err;
    }
    return {
      items: Array.isArray(data.items) ? data.items : [],
      stats: (data && typeof data.stats === 'object') ? data.stats : {}
    };
  }

  async function _resolvePubChemQueries(queries, opts){
    const list = Array.isArray(queries) ? queries.map(x => _cellText(x).trim()).filter(Boolean) : [];
    const maxCandidatesRaw = (opts && opts.maxCandidates != null) ? Number(opts.maxCandidates) : 3;
    const maxCandidates = Math.max(1, Math.min(10, Math.floor(maxCandidatesRaw) || 3));
    if (!list.length){
      return {
        items: [],
        stats: { input: 0, resolved: 0, ambiguous: 0, not_found: 0, errors: 0, worst_throttle_status: 'Green' }
      };
    }

    const resp = await fetch(API + '/pubchem/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ queries: list, max_candidates: maxCandidates })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data || !data.ok){
      const msg = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
      const code = (data && data.code) ? String(data.code) : '';
      const err = new Error(msg || 'PubChem lookup failed');
      err.code = code;
      throw err;
    }
    return {
      items: Array.isArray(data.items) ? data.items : [],
      stats: (data && typeof data.stats === 'object') ? data.stats : {}
    };
  }

  function _rowHasHeaderHints(row){
    const arr = Array.isArray(row) ? row : [];
    for (const c of arr){
      const t = _trimCell(c).toLowerCase();
      if (!t) continue;
      const tNorm = t.replace(/[_-]+/g, ' ').trim();
      if (tNorm && tNorm.length <= 40 && /\bsmiles\b/.test(tNorm)) return true;
      if (t === 'id' || t === 'structure id' || t === 'structure_id' || t === 'compound id' || t === 'compound_id') return true;
      if (t === 'name' || t === 'vendor' || t === 'supplier') return true;
      if (t === 'mw' || t === 'tpsa' || t === 'logp' || t === 'clogp' || t === 'formula') return true;
    }
    return false;
  }

  function _looksLikeHeaderLabel(text){
    const s = _trimCell(text);
    if (!s) return false;
    if (s.length > 80) return false;
    if (!/[A-Za-z]/.test(s)) return false;
    // SMILES-like punctuation strongly suggests this is data, not a header label.
    if (/[\[\]#@=()\/\\]/.test(s)) return false;
    return true;
  }

  function installPasteAreaFileDrop(){
    const ta = document.getElementById('pasteArea');
    const wrap = ta ? ta.closest('.md-paste-wrap') : null;
    if (!ta || !wrap) return;

    const EXCEL_EXTS = new Set(['xlsx','xlsm','xltx','xltm']);
    const TEXT_EXTS = new Set(['txt','tsv','tab','csv']);

    function normNewlines(s){
      return (s || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    }

    function getExt(filename){
      const t = (filename || '').toLowerCase();
      const i = t.lastIndexOf('.');
      return (i >= 0) ? t.slice(i + 1) : '';
    }

    function arrayBufferToBase64(buf){
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk){
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(binary);
    }

    function detectDelimiter(text){
      const sample = (text || '').slice(0, 5000);
      if (sample.includes('\t')) return '\t';
      const cComma = (sample.match(/,/g) || []).length;
      const cSemi = (sample.match(/;/g) || []).length;
      const cPipe = (sample.match(/\|/g) || []).length;
      const best = Math.max(cComma, cSemi, cPipe);
      if (best === 0) return null;
      if (best === cSemi) return ';';
      if (best === cPipe) return '|';
      return ',';
    }

    function parseDelimited(text, delim){
      const out = [];
      let row = [];
      let field = '';
      let inQuotes = false;
      const s = normNewlines(text).replace(/^\uFEFF/, '');

      for (let i = 0; i < s.length; i++){
        const ch = s[i];
        if (inQuotes){
          if (ch === '"'){
            const next = s[i + 1];
            if (next === '"'){
              field += '"';
              i++;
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

      // Drop trailing completely-empty rows.
      while (out.length && out[out.length - 1].every(c => (c == null ? '' : String(c)).trim() === '')){
        out.pop();
      }
      return out;
    }

    function rowsToTsv(rows){
      return (rows || [])
        .map(r => (r || []).map(c => (c == null ? '' : String(c)).replace(/\t/g, ' ').replace(/\r?\n/g, ' ')).join('\t'))
        .join('\n');
    }

    function applyPasteText(tsvText){
      ta.value = normNewlines(tsvText || '');
    }

    function ensureSheetPicker(){
      let el = document.getElementById('pasteSheetPicker');
      if (el) return el;
      el = document.createElement('div');
      el.id = 'pasteSheetPicker';
      el.className = 'md-sheet-picker';
      el.style.display = 'none';
      el.innerHTML = `
        <div class="md-sheet-picker-title"></div>
        <div class="md-sheet-picker-list"></div>
      `;
      wrap.appendChild(el);
      return el;
    }

    let sheetPickerDismiss = null;
    function closeSheetPicker(){
      const el = document.getElementById('pasteSheetPicker');
      if (el) el.style.display = 'none';
      if (typeof sheetPickerDismiss === 'function') sheetPickerDismiss();
      sheetPickerDismiss = null;
    }

    function openSheetPicker(filename, sheets, onPick){
      const el = ensureSheetPicker();
      const title = el.querySelector('.md-sheet-picker-title');
      const list = el.querySelector('.md-sheet-picker-list');
      if (title) title.textContent = `Select sheet (${filename || 'Excel'})`;
      if (list){
        list.innerHTML = '';
        (sheets || []).forEach((name) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'md-sheet-picker-item';
          btn.textContent = name;
          btn.onclick = () => { closeSheetPicker(); onPick(name); };
          list.appendChild(btn);
        });
      }

      el.style.display = 'flex';

      const onDocDown = (ev) => {
        try{
          if (!el.contains(ev.target)) closeSheetPicker();
        }catch(_){ closeSheetPicker(); }
      };
      const onKey = (ev) => {
        if (ev && ev.key === 'Escape') closeSheetPicker();
      };
      document.addEventListener('mousedown', onDocDown, true);
      document.addEventListener('keydown', onKey, true);
      sheetPickerDismiss = () => {
        document.removeEventListener('mousedown', onDocDown, true);
        document.removeEventListener('keydown', onKey, true);
      };
    }

    async function excelFetchSheets(base64Data, filename){
      const base = (typeof API === 'string' && API) ? API : '';
      const res = await fetch(base + '/import/tabular', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'excel', mode: 'sheets', filename, data_base64: base64Data })
      });
      const obj = await res.json().catch(() => ({}));
      if (!res.ok || !obj || !obj.ok){
        throw new Error((obj && obj.error) ? obj.error : `Excel import failed (${res.status})`);
      }
      return Array.isArray(obj.sheets) ? obj.sheets : [];
    }

    async function excelFetchSheetTsv(base64Data, filename, sheet){
      const base = (typeof API === 'string' && API) ? API : '';
      const res = await fetch(base + '/import/tabular', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'excel', mode: 'sheet', filename, sheet, data_base64: base64Data })
      });
      const obj = await res.json().catch(() => ({}));
      if (!res.ok || !obj || !obj.ok){
        throw new Error((obj && obj.error) ? obj.error : `Excel sheet import failed (${res.status})`);
      }
      return String(obj.tsv || '');
    }

    async function importExcelFile(file){
      closeSheetPicker();
      const ext = getExt(file.name);
      if (!EXCEL_EXTS.has(ext)){
        try{ showInfoToast(`Unsupported Excel format: .${ext || '?'}`); }catch(_){ }
        return;
      }

      const base64Data = arrayBufferToBase64(await file.arrayBuffer());
      const sheets = await excelFetchSheets(base64Data, file.name);
      if (!sheets.length){
        try{ showInfoToast('No sheets found in this Excel file.'); }catch(_){ }
        return;
      }

      const loadSheet = async (sheetName) => {
        try{
          const tsv = await excelFetchSheetTsv(base64Data, file.name, sheetName);
          applyPasteText(tsv);
          try{ showInfoToast(`Loaded ${file.name} (${sheetName})`); }catch(_){ }
        }catch(e){
          try{ showInfoToast(String(e && e.message ? e.message : e)); }catch(_){ }
        }
      };

      if (sheets.length === 1){
        await loadSheet(sheets[0]);
      } else {
        openSheetPicker(file.name, sheets, (sheetName) => { void loadSheet(sheetName); });
      }
    }

    async function importTextFile(file){
      closeSheetPicker();
      const ext = getExt(file.name);
      const raw = await file.text();
      const text = normNewlines(raw);

      // If it's already TSV-ish, keep it as-is.
      if (text.includes('\t') || ext === 'tsv' || ext === 'tab'){
        applyPasteText(text);
        try{ showInfoToast(`Loaded ${file.name}`); }catch(_){ }
        return;
      }

      // Best-effort CSV/DSV -> TSV conversion.
      const delim = detectDelimiter(text);
      if (!delim){
        applyPasteText(text);
        try{ showInfoToast(`Loaded ${file.name}`); }catch(_){ }
        return;
      }

      const rows = parseDelimited(text, delim);
      const tsv = rowsToTsv(rows);
      applyPasteText(tsv);
      try{ showInfoToast(`Loaded ${file.name}`); }catch(_){ }
    }

    async function importDroppedFile(file){
      const ext = getExt(file.name);
      if (ext === 'sdf' || ext === 'sd'){
        closeSheetPicker();
        try{
          if (window.SdfImportFlow && typeof window.SdfImportFlow.openFromFile === 'function'){
            await window.SdfImportFlow.openFromFile(file);
          } else {
            const msg = 'SDF import UI is not available.';
            try{
              if (typeof showErrorModal === 'function') showErrorModal('SDF import failed', msg);
              else if (typeof showInfoToast === 'function') showInfoToast(msg);
            }catch(_){ }
          }
        }catch(e){
          const msg = String((e && e.message) ? e.message : e);
          try{
            if (typeof showErrorModal === 'function') showErrorModal('SDF import failed', msg);
            else if (typeof showInfoToast === 'function') showInfoToast(msg);
          }catch(_){ }
        }
        return;
      }
      if (EXCEL_EXTS.has(ext)) return importExcelFile(file);
      if (TEXT_EXTS.has(ext) || (file.type && file.type.startsWith('text/'))) return importTextFile(file);
      // Fallback: try as text first.
      try{
        return await importTextFile(file);
      }catch(_){
        try{ showInfoToast(`Unsupported file type: ${file.name}`); }catch(_){ }
      }
    }

    function setDropActive(on){
      try{
        wrap.classList.toggle('md-drop-active', !!on);
      }catch(_){ /* no-op */ }
    }

    wrap.addEventListener('dragenter', (e) => {
      e.preventDefault();
      setDropActive(true);
    });
    wrap.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      setDropActive(true);
    });
    wrap.addEventListener('dragleave', (e) => {
      if (e.relatedTarget && wrap.contains(e.relatedTarget)) return;
      setDropActive(false);
    });
    wrap.addEventListener('drop', async (e) => {
      e.preventDefault();
      setDropActive(false);

      const files = e.dataTransfer && e.dataTransfer.files ? e.dataTransfer.files : null;
      if (!files || !files.length) return;
      try{
        if (files.length > 1) showInfoToast('Multiple files dropped; using the first file.');
      }catch(_){ }

      const f = files[0];
      try{
        await importDroppedFile(f);
      }catch(err){
        try{ showInfoToast(String(err && err.message ? err.message : err)); }catch(_){ }
      }
    });
  }
