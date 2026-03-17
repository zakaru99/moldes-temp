// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


  function _truncateText(s, maxLen){
    const t = _cellText(s);
    const n = Math.max(1, Math.floor(Number(maxLen || 0) || 0)) || 60;
    if (t.length <= n) return t;
    return t.slice(0, Math.max(0, n - 3)) + '...';
  }

  async function _structureNormalize(smilesList){
    const payload = {
      rows: (smilesList || []).map((s, idx) => ({ id: String(idx), smiles: _cellText(s) }))
    };
    const resp = await fetch(API + "/structure/normalize", {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json().catch(() => ({}));
    return Array.isArray(data.results) ? data.results : [];
  }

  function _siApi(){
    try{ return (window && window.MD_STRUCTURE_IDENTITY) ? window.MD_STRUCTURE_IDENTITY : null; }catch(_){ return null; }
  }
  function _siFromAny(v){
    const api = _siApi();
    if (api && typeof api.fromAny === 'function') return api.fromAny(v || {});
    const s = (v && typeof v === 'object') ? v : {};
    const std = _trimCell(s.standardized_smiles || s.smiles);
    const h = _trimCell(s.comparison_key || s.hash || s._structHash);
    return {
      input_smiles: _trimCell(s.input_smiles),
      standardized_smiles: std,
      comparison_key: h,
      comparison_key_level: _trimCell(s.comparison_key_level),
      structure_identity_sha256_hash_strict: _trimCell(s.structure_identity_sha256_hash_strict)
    };
  }
  function _siApplyToRow(row, identityLike, inputSmiles){
    const api = _siApi();
    if (api && typeof api.applyToRow === 'function') return api.applyToRow(row, identityLike || {}, _trimCell(inputSmiles));
    const idn = _siFromAny(identityLike);
    if (row && typeof row === 'object'){
      row._structureIdentity = idn;
      row._structHash = _trimCell(idn.comparison_key) || null;
      row._structHashRequested = true;
      if (_trimCell(idn.standardized_smiles)) row.smiles = _trimCell(idn.standardized_smiles);
      if (_trimCell(inputSmiles)) row.input_smiles = _trimCell(inputSmiles);
    }
    return idn;
  }
  function _siEquals(a, b){
    const api = _siApi();
    if (api && typeof api.equals === 'function') return !!api.equals(a || {}, b || {});
    const ia = _siFromAny(a), ib = _siFromAny(b);
    return _trimCell(ia.comparison_key) && _trimCell(ia.comparison_key) === _trimCell(ib.comparison_key);
  }
  function _siTokens(v){
    const api = _siApi();
    if (api && typeof api.tokens === 'function') return api.tokens(v || {}) || [];
    const idn = _siFromAny(v);
    const h = _trimCell(idn.comparison_key);
    const s = _trimCell(idn.standardized_smiles);
    const out = [];
    if (h) out.push('hash::' + h);
    if (s) out.push('smiles::' + s);
    return out;
  }
  function _siBuildIndex(rows){
    const byToken = new Map();
    function add(row, identityLike){
      if (!row) return;
      const idn = _siFromAny(identityLike || (row._structureIdentity || row));
      const toks = _siTokens(idn);
      if (!toks.length) return;
      for (const tok of toks){
        let arr = byToken.get(tok);
        if (!arr){
          arr = [];
          byToken.set(tok, arr);
        }
        arr.push(row);
      }
    }
    function findDuplicate(identityLike){
      const idn = _siFromAny(identityLike);
      const toks = _siTokens(idn);
      if (!toks.length) return null;
      const seen = new Set();
      for (const tok of toks){
        const arr = byToken.get(tok) || [];
        for (const row of arr){
          if (!row || seen.has(row)) continue;
          seen.add(row);
          const rowIdn = _siFromAny(row._structureIdentity || row);
          if (_siEquals(rowIdn, idn)) return row;
        }
      }
      return null;
    }
    for (const row of (rows || [])) add(row, row && (row._structureIdentity || row));
    return { add, findDuplicate };
  }

  function _showSmilesColPickerModal(items, opts){
    return new Promise((resolve) => {
      const modal = document.getElementById('smilesColModal');
      const titleEl = document.getElementById('smilesColTitle');
      const subtitleEl = document.getElementById('smilesColSubtitle');
      const optionsEl = document.getElementById('smilesColOptions');
      const btnCancel = document.getElementById('btnCloseSmilesCol');

      const useHeaders = !!(opts && opts.useHeaders);
      const title = (opts && opts.title) ? String(opts.title) : 'Select SMILES Column';
      const subtitle = (opts && opts.subtitle)
        ? String(opts.subtitle)
        : (useHeaders ? 'Multiple columns look like SMILES. Choose one by header name.' : 'Multiple columns look like SMILES. Choose one.');

      // Hard fallback if modal is not present.
      if (!modal || !optionsEl){
        try{
          const labels = (items || []).map((it, i) => `${i + 1}) ${it && it.label ? it.label : ''}`).join('\n');
          const pick = prompt(`${title}\n\n${labels}\n\nEnter the number:`);
          const n = parseInt(String(pick || '').trim(), 10);
          if (Number.isFinite(n) && n >= 1 && n <= items.length){
            return resolve(items[n - 1].col);
          }
        }catch(_){}
        return resolve(null);
      }

      try{ if (titleEl) titleEl.textContent = title; }catch(_){ }
      try{ if (subtitleEl) subtitleEl.textContent = subtitle; }catch(_){ }

      optionsEl.innerHTML = '';
      (items || []).forEach((it) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.style.width = '100%';
        b.style.textAlign = 'left';
        b.style.padding = '10px 12px';
        b.style.border = '1px solid var(--line-dark)';
        b.style.borderRadius = '10px';
        b.style.background = 'var(--row)';
        b.style.cursor = 'pointer';

        const top = document.createElement('div');
        top.style.fontWeight = '600';
        top.textContent = (it && it.label) ? String(it.label) : '';
        b.appendChild(top);

        if (!useHeaders && it && it.sub){
          const sub = document.createElement('div');
          sub.className = 'muted';
          sub.style.fontSize = '12px';
          sub.style.marginTop = '4px';
          sub.textContent = String(it.sub);
          b.appendChild(sub);
        }

        b.addEventListener('mouseenter', () => { try{ b.style.background = 'var(--row-alt)'; }catch(_){ } });
        b.addEventListener('mouseleave', () => { try{ b.style.background = 'var(--row)'; }catch(_){ } });
        b.addEventListener('click', () => finish(it ? it.col : null));
        optionsEl.appendChild(b);
      });

      function cleanup(){
        try{ modal.style.display = 'none'; }catch(_){ }
        try{ lockScroll(false); }catch(_){ }
        try{ document.removeEventListener('keydown', onKey, true); }catch(_){ }
        try{ modal.removeEventListener('mousedown', onBackdrop, true); }catch(_){ }
        try{ if (btnCancel) btnCancel.removeEventListener('click', onCancel); }catch(_){ }
      }

      function finish(val){
        cleanup();
        resolve(val);
      }

      function onCancel(){ finish(null); }

      function onKey(ev){
        if (!ev) return;
        if (ev.key === 'Escape'){
          try{ ev.preventDefault(); }catch(_){ }
          onCancel();
        }
      }

      function onBackdrop(ev){
        try{
          if (ev && ev.target === modal) onCancel();
        }catch(_){ onCancel(); }
      }

      try{ if (btnCancel) btnCancel.addEventListener('click', onCancel); }catch(_){ }
      try{ document.addEventListener('keydown', onKey, true); }catch(_){ }
      try{ modal.addEventListener('mousedown', onBackdrop, true); }catch(_){ }

      try{ modal.style.display = 'flex'; }catch(_){ }
      try{ lockScroll(true); }catch(_){ }
      try{ const first = optionsEl.querySelector('button'); if (first) first.focus(); }catch(_){ }
    });
  }

  function _showPasteHeaderConfirmModal(previewText, opts){
    return new Promise((resolve) => {
      const modal = document.getElementById('pasteHeaderConfirmModal');
      const titleEl = document.getElementById('pasteHeaderConfirmTitle');
      const textEl = document.getElementById('pasteHeaderConfirmText');
      const previewEl = document.getElementById('pasteHeaderConfirmPreview');
      const btnYes = document.getElementById('btnPasteHeaderYes');
      const btnNo = document.getElementById('btnPasteHeaderNo');
      const btnCancel = document.getElementById('btnClosePasteHeaderConfirm');

      const title = (opts && opts.title) ? String(opts.title) : 'Treat First Row As Headers?';
      const text = (opts && opts.text) ? String(opts.text) : "We couldn't confidently determine whether the first row is headers.";

      // Fallback if modal is not present.
      if (!modal || !btnYes || !btnNo){
        try{
          const ok = confirm(`${title}\n\n${text}`);
          return resolve(!!ok);
        }catch(_){ return resolve(false); }
      }

      try{ if (titleEl) titleEl.textContent = title; }catch(_){ }
      try{ if (textEl) textEl.textContent = text; }catch(_){ }
      try{ if (previewEl) previewEl.value = String(previewText || ''); }catch(_){ }

      function cleanup(){
        try{ modal.style.display = 'none'; }catch(_){ }
        try{ lockScroll(false); }catch(_){ }
        try{ document.removeEventListener('keydown', onKey, true); }catch(_){ }
        try{ if (btnYes) btnYes.removeEventListener('click', onYes); }catch(_){ }
        try{ if (btnNo) btnNo.removeEventListener('click', onNo); }catch(_){ }
        try{ if (btnCancel) btnCancel.removeEventListener('click', onCancel); }catch(_){ }
      }

      function onYes(){ cleanup(); resolve(true); }
      function onNo(){ cleanup(); resolve(false); }
      function onCancel(){ cleanup(); resolve(null); }
      function onKey(ev){
        if (!ev) return;
        if (ev.key === 'Escape'){
          try{ ev.preventDefault(); }catch(_){ }
          onCancel();
        }
      }

      try{ if (btnYes) btnYes.addEventListener('click', onYes); }catch(_){ }
      try{ if (btnNo) btnNo.addEventListener('click', onNo); }catch(_){ }
      try{ if (btnCancel) btnCancel.addEventListener('click', onCancel); }catch(_){ }
      try{ document.addEventListener('keydown', onKey, true); }catch(_){ }

      try{ modal.style.display = 'flex'; }catch(_){ }
      try{ lockScroll(true); }catch(_){ }
      try{ if (btnYes) btnYes.focus(); }catch(_){ }
    });
  }

  function _buildHeaderConfirmPreview(table, smilesCol, maxCols){
    const rows = Array.isArray(table) ? table : [];
    const mc = Math.max(0, Math.floor(Number(maxCols || 0) || 0));
    const col = Math.max(0, Math.floor(Number(smilesCol || 0) || 0));
    const label = _colLabel(col) ? `Column ${_colLabel(col)}` : `Column ${col + 1}`;

    const head = rows[0] || [];
    const r1 = _trimCell(head[col]);
    const r2 = rows.length > 1 ? _trimCell((rows[1] || [])[col]) : '';
    const r3 = rows.length > 2 ? _trimCell((rows[2] || [])[col]) : '';

    const firstRowFlat = (head || []).slice(0, mc || head.length).map(x => _truncateText(_trimCell(x), 80)).join('\t');

    const out = [];
    out.push(`Detected SMILES column: ${label} (index ${col + 1})`);
    out.push('');
    out.push(`Row 1 @ SMILES column: ${r1 || '(empty)'}`);
    if (rows.length > 1) out.push(`Row 2 @ SMILES column: ${r2 || '(empty)'}`);
    if (rows.length > 2) out.push(`Row 3 @ SMILES column: ${r3 || '(empty)'}`);
    out.push('');
    out.push('First row (full, tab-separated):');
    out.push(firstRowFlat);
    return out.join('\n');
  }

  function _buildHeaderConfirmPreviewIdentifiers(table, identCol, maxCols){
    const rows = Array.isArray(table) ? table : [];
    const mc = Math.max(0, Math.floor(Number(maxCols || 0) || 0));
    const col = Math.max(0, Math.floor(Number(identCol || 0) || 0));
    const label = _colLabel(col) ? `Column ${_colLabel(col)}` : `Column ${col + 1}`;

    const head = rows[0] || [];
    const r1 = _trimCell(head[col]);
    const r2 = rows.length > 1 ? _trimCell((rows[1] || [])[col]) : '';
    const r3 = rows.length > 2 ? _trimCell((rows[2] || [])[col]) : '';

    const firstRowFlat = (head || []).slice(0, mc || head.length).map(x => _truncateText(_trimCell(x), 80)).join('\t');

    const out = [];
    out.push(`Detected identifier column: ${label} (index ${col + 1})`);
    out.push('');
    out.push(`Row 1 @ identifier column: ${r1 || '(empty)'}`);
    if (rows.length > 1) out.push(`Row 2 @ identifier column: ${r2 || '(empty)'}`);
    if (rows.length > 2) out.push(`Row 3 @ identifier column: ${r3 || '(empty)'}`);
    out.push('');
    out.push('First row (full, tab-separated):');
    out.push(firstRowFlat);
    return out.join('\n');
  }

  async function _detectSmilesColumn(table){
    const rows = Array.isArray(table) ? table : [];
    const maxCols = rows.reduce((m, r) => Math.max(m, (Array.isArray(r) ? r.length : 0)), 0);
    const stats = Array.from({ length: maxCols }, () => ({ total: 0, valid: 0, samples: [], validSamples: [], row0Value: null, row0Ok: null }));

    if (!rows.length || maxCols <= 0) return { cancelled:false, maxCols, smilesCol: 0, stats };

    const SAMPLE_PER_COL = 25;
    const SAMPLE_MAX_ROWS = 250;
    const rowLimit = Math.min(rows.length, SAMPLE_MAX_ROWS);

    const samples = []; // [{ col, row, value }]
    for (let c = 0; c < maxCols; c++){
      let taken = 0;
      for (let r = 0; r < rowLimit && taken < SAMPLE_PER_COL; r++){
        const v = _trimCell((rows[r] || [])[c]);
        if (!v) continue;
        samples.push({ col: c, row: r, value: v });
        taken += 1;
      }
    }

    if (!samples.length){
      return { cancelled:false, maxCols, smilesCol: 0, stats };
    }

    const results = await _structureNormalize(samples.map(s => s.value));
    for (let i = 0; i < samples.length; i++){
      const s = samples[i];
      const res = results[i] || {};
      const st = stats[s.col];
      st.total += 1;
      if (st.samples.length < 6) st.samples.push(s.value);
      if (s.row === 0 && st.row0Value == null){
        st.row0Value = s.value;
        st.row0Ok = !!(res && res.ok);
      }
      if (res && res.ok){
        st.valid += 1;
        if (st.validSamples.length < 6) st.validSamples.push(s.value);
      }
    }

    const candidateCols = [];
    for (let c = 0; c < maxCols; c++){
      if (stats[c].valid >= 2) candidateCols.push(c);
    }

    let smilesCol = 0;
    if (candidateCols.length >= 2){
      const headerRow = rows[0] || [];
      const useHeaders = candidateCols.some(c => {
        const st = stats[c];
        return st && st.row0Value != null && st.row0Ok === false && _looksLikeHeaderLabel(st.row0Value);
      });

      const items = candidateCols.map((c) => {
        if (useHeaders){
          const lbl = _trimCell((headerRow || [])[c]) || `Column ${_colLabel(c)}`;
          return { col: c, label: lbl };
        }
        const letter = _colLabel(c) || String(c + 1);
        const sampleVals = (stats[c].validSamples.length ? stats[c].validSamples : stats[c].samples)
          .slice(0, 3)
          .map(x => _truncateText(x, 48));
        const sampleText = sampleVals.length ? sampleVals.join(' | ') : '';
        const sub = `Valid SMILES: ${stats[c].valid}${stats[c].total ? ' / ' + stats[c].total : ''}${sampleText ? '  •  ' + sampleText : ''}`;
        return { col: c, label: `Column ${letter}`, sub };
      });

      if (useHeaders){
        // Disambiguate duplicate header labels by appending the column letter.
        const counts = new Map();
        items.forEach(it => {
          const k = String(it.label || '').trim().toLowerCase();
          counts.set(k, (counts.get(k) || 0) + 1);
        });
        items.forEach(it => {
          const k = String(it.label || '').trim().toLowerCase();
          if ((counts.get(k) || 0) > 1){
            it.label = `${it.label} (Column ${_colLabel(it.col)})`;
          }
        });
      }

      const picked = await _showSmilesColPickerModal(items, { useHeaders });
      if (picked == null) return { cancelled:true, maxCols, smilesCol: 0, stats };
      smilesCol = picked;
    } else if (candidateCols.length === 1){
      smilesCol = candidateCols[0];
    } else {
      // No strong candidate: pick the column with the most valid SMILES in the sample.
      let bestCol = 0;
      let bestValid = -1;
      for (let c = 0; c < maxCols; c++){
        if (stats[c].valid > bestValid){
          bestValid = stats[c].valid;
          bestCol = c;
        }
      }
      smilesCol = bestCol;
    }

    return { cancelled:false, maxCols, smilesCol, stats };
  }

  async function _detectIdentifierColumns(table){
    const rows = Array.isArray(table) ? table : [];
    const maxCols = rows.reduce((m, r) => Math.max(m, (Array.isArray(r) ? r.length : 0)), 0);
    if (!rows.length || maxCols <= 0) return { maxCols, cols: [], stats: [] };

    const SAMPLE_PER_COL = 25;
    const SAMPLE_MAX_ROWS = 250;
    const rowLimit = Math.min(rows.length, SAMPLE_MAX_ROWS);

    const byCol = Array.from({ length: maxCols }, () => ({ total: 0, resolved: 0, samples: [], resolvedSamples: [] }));
    const tokensByCol = Array.from({ length: maxCols }, () => []);
    const allTokens = [];
    const allSeen = new Set();

    for (let c = 0; c < maxCols; c++){
      let taken = 0;
      for (let r = 0; r < rowLimit && taken < SAMPLE_PER_COL; r++){
        const v0 = _trimCell((rows[r] || [])[c]);
        if (!v0) continue;
        const toks = _extractIdentifierTokens(v0);
        if (!toks.length) continue;
        for (const t of toks){
          if (!t) continue;
          tokensByCol[c].push(t);
          taken += 1;
          if (!allSeen.has(t)){
            allSeen.add(t);
            allTokens.push(t);
          }
          if (taken >= SAMPLE_PER_COL) break;
        }
      }
      const st = byCol[c];
      st.total = tokensByCol[c].length;
      st.samples = tokensByCol[c].slice(0, 6);
    }

    if (!allTokens.length) return { maxCols, cols: [], stats: byCol };

    let items = [];
    try{
      const res = await _resolveWellIdentifiers(allTokens);
      items = Array.isArray(res && res.items) ? res.items : [];
    }catch(_){
      return { maxCols, cols: [], stats: byCol };
    }

    const okSet = new Set();
    const typeByTok = new Map();
    for (const it of items){
      const tok = _trimCell(it && it.identifier);
      if (!tok) continue;
      const results = Array.isArray(it && it.results) ? it.results : [];
      const ok = results.some(r => _trimCell(r && r.structure_id));
      if (ok) okSet.add(tok);
      typeByTok.set(tok, _trimCell(it && it.type));
    }

    for (let c = 0; c < maxCols; c++){
      const st = byCol[c];
      let ok = 0;
      const rs = [];
      for (const t of tokensByCol[c]){
        if (okSet.has(t)){
          ok += 1;
          if (rs.length < 6) rs.push(t);
        }
      }
      st.resolved = ok;
      st.resolvedSamples = rs;
    }

    const cols = [];
    for (let c = 0; c < maxCols; c++){
      const st = byCol[c];
      if (!st.total) continue;
      // Require at least some evidence of resolvability; relax for tiny pastes.
      const minOk = (st.total <= 2) ? 1 : 2;
      if (st.resolved >= minOk){
        cols.push({ col: c, total: st.total, resolved: st.resolved, samples: st.samples, resolvedSamples: st.resolvedSamples });
      }
    }

    // Sort by resolved count desc, then total desc.
    cols.sort((a, b) => (b.resolved - a.resolved) || (b.total - a.total) || (a.col - b.col));
    return { maxCols, cols, stats: byCol, typeByTok };
  }

  async function _decideHeaderMode(table, smilesCol){
    const rows = Array.isArray(table) ? table : [];
    if (!rows.length) return { hasHeaders:false, certain:true };

    const row0 = rows[0] || [];
    if (_rowHasHeaderHints(row0)) return { hasHeaders:true, certain:true };

    // Validate first cell in SMILES column and a few subsequent rows.
    const col = Math.max(0, Math.floor(Number(smilesCol || 0) || 0));
    const first = _trimCell(row0[col]);
    const next = [];
    for (let r = 1; r < rows.length && next.length < 12; r++){
      const v = _trimCell((rows[r] || [])[col]);
      if (v) next.push(v);
    }

    // Single-row pastes: validate the SMILES cell so we don't misclassify small/simple SMILES as headers.
    if (rows.length < 2){
      try{
        const res1 = await _structureNormalize([first]);
        const ok1 = !!(res1[0] && res1[0].ok);
        if (ok1) return { hasHeaders:false, certain:true };
      }catch(_){ /* ignore */ }
      if (_looksLikeHeaderLabel(first)) return { hasHeaders:true, certain:false };
      return { hasHeaders:false, certain:true };
    }

    const vals = [first].concat(next);
    const res = await _structureNormalize(vals);
    const firstOk = !!(res[0] && res[0].ok);
    if (firstOk) return { hasHeaders:false, certain:true };

    const nextTotal = next.length;
    const nextOk = res.slice(1).filter(x => x && x.ok).length;
    if (nextTotal === 0) return { hasHeaders:false, certain:false };

    if (nextOk >= 2){
      const rate = nextOk / nextTotal;
      if (rate >= 0.8) return { hasHeaders:true, certain:true };
      return { hasHeaders:true, certain:false };
    }

    if (_looksLikeHeaderLabel(first)) return { hasHeaders:true, certain:false };
    return { hasHeaders:false, certain:false };
  }

  async function _decideHeaderModeIdentifiers(table, identCol){
    const rows = Array.isArray(table) ? table : [];
    if (!rows.length) return { hasHeaders:false, certain:true };

    const row0 = rows[0] || [];
    if (_rowHasHeaderHints(row0)) return { hasHeaders:true, certain:true };

    const col = Math.max(0, Math.floor(Number(identCol || 0) || 0));
    const firstCell = _trimCell((row0 || [])[col]);
    const firstTok = _extractIdentifierTokens(firstCell)[0] || '';

    const nextToks = [];
    for (let r = 1; r < rows.length && nextToks.length < 12; r++){
      const v = _trimCell((rows[r] || [])[col]);
      const t = _extractIdentifierTokens(v)[0] || '';
      if (t) nextToks.push(t);
    }

    // Single-row pastes: no strong basis; lean "no headers" unless it clearly looks like one.
    if (rows.length < 2){
      if (firstCell && /\b(smiles|structure|calibr|barcode|well)\b/i.test(firstCell)) return { hasHeaders:true, certain:false };
      return { hasHeaders:false, certain:false };
    }

    const vals = [];
    if (firstTok) vals.push(firstTok);
    vals.push(...nextToks);
    if (!vals.length) return { hasHeaders:false, certain:false };

    let items = [];
    try{
      const res = await _resolveWellIdentifiers(vals);
      items = Array.isArray(res && res.items) ? res.items : [];
    }catch(_){
      return { hasHeaders:false, certain:false };
    }

    const ok = items.map(it => {
      const rs = Array.isArray(it && it.results) ? it.results : [];
      return rs.some(r => _trimCell(r && r.structure_id));
    });
    const firstOk = !!ok[0];
    if (firstOk) return { hasHeaders:false, certain:true };

    const nextOk = ok.slice(1).filter(Boolean).length;
    const nextTotal = Math.max(0, ok.length - 1);
    if (!nextTotal) return { hasHeaders:false, certain:false };

    if (nextOk >= 2){
      const rate = nextOk / nextTotal;
      if (rate >= 0.8) return { hasHeaders:true, certain:true };
      return { hasHeaders:true, certain:false };
    }

    if (firstCell && /\b(smiles|structure|calibr|barcode|well)\b/i.test(firstCell)) return { hasHeaders:true, certain:false };
    return { hasHeaders:false, certain:false };
  }