// MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== Structure filter editor (Filter pane) =====
// Reuses the global editor modal and Ketcher iframe; the subtitle row is hidden
// to match the "Edit Structure Filter" design.
async function openStructureFilterEditor(opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const initial = String(o.smiles || '').trim();
  const onDone = (typeof o.onDone === 'function') ? o.onDone : null;

  editCtx = { mode:'structure_filter', sessionId: newEditorSession(), onDone, _fetchCtl: null };
  try{
    const titleEl = document.getElementById('editorTitle'); if (titleEl) titleEl.textContent = 'Edit Structure Filter';
    try{
      if (editorSubtitle){
        editorSubtitle.textContent = '';
        editorSubtitle.style.display = 'none';
      }
    }catch(_){ }
  }catch(_){ }

  try{ if (typeof hideCtxMenu === 'function') hideCtxMenu(); }catch(_){ }
  try{ const warn = document.getElementById('editorWarn'); if (warn) warn.style.display = 'none'; }catch(_){ }
  try{ if (fallbackSmilesEl) fallbackSmilesEl.value = initial || ''; }catch(_){ }

  editorModal.style.display = 'flex';
  lockScroll(true);

  try{
    const sid = editCtx.sessionId;
    await ketcherSetSmiles(initial || '');
    if (!editCtx || editCtx.sessionId !== sid) return;
  }catch(e){
    console.warn('Ketcher not reachable; use fallback SMILES box', e);
    try{ const warn = document.getElementById('editorWarn'); if (warn) warn.style.display = 'block'; }catch(_){ }
  }
}

// Expose for modules loaded earlier (Filter pane lives in frontend_main_grid_interactions.js).
try{ window.openStructureFilterEditor = openStructureFilterEditor; }catch(_){ }

  // Quick-add from the side-pane Ketcher: draw -> validate -> append new row
  (function(){
    const btnDrawAdd = document.getElementById('btnDrawAddRow');
    if (!btnDrawAdd) return;
    const statusEl = document.getElementById('drawAddStatus');
    const warnEl   = document.getElementById('drawKetcherWarn');

    // Status text is routed to RTUMs (top bar). Keep statusEl as a silent fallback.
    function rtum(msg){
      const t = (msg == null) ? '' : String(msg);
      const clean = t.trim();
      if (!clean){
        try{ if (statusEl) statusEl.textContent = ''; }catch(_){}
        return;
      }
      try{
        if (window.RTUMs && typeof window.RTUMs.push === 'function'){
          window.RTUMs.push(clean);
          return;
        }
      }catch(_){}
      try{ if (statusEl) statusEl.textContent = clean; }catch(_){}
    }
    function rtumClear(){
      try{ if (window.RTUMs && typeof window.RTUMs.clear === 'function') window.RTUMs.clear(); }catch(_){}
      try{ if (statusEl) statusEl.textContent = ''; }catch(_){}
    }
    function _rowHasDbStructureIdForIdentitySkip(row){
      if (!row || typeof row !== 'object') return false;
      if (_siTrim(row.id)) return true;
      const ids = Array.isArray(row._structureIds) ? row._structureIds : [];
      for (const id of ids){
        if (_siTrim(id)) return true;
      }
      return false;
    }

    btnDrawAdd.onclick = async () => {
      // Clear any previous status/warning
      rtumClear();
      try{ if (warnEl) warnEl.style.display = 'none'; }catch(_){}

      // Ensure main API is up (needed for normalization + ACAS proxy)
      try{
        const ok = await checkServer(true);
        if (!ok){
          rtum('Local API is not running. Please start moldes_api_server.py.');
          return;
        }
      }catch(_){}

      try{
        rtum('Reading sketch...');
        const ed = await waitForSidePaneKetcherEditor(6000);
        if (!ed || typeof ed.getSmiles !== 'function'){
          if (warnEl) warnEl.style.display = 'block';
          rtumClear();
          rtum('Sketcher is not available. Please use Paste Rows instead.');
          return;
        }
        const raw = await ed.getSmiles();
        const sRaw = (raw || '').trim();
        if (!sRaw){
          rtum('No structure provided. Please draw a molecule first.');
          return;
        }

        // Normalize + validate SMILES via the same structure pipeline used by Paste Rows
        rtum('Normalizing...');
        let normSmiles = sRaw;
        let normIdentity = null;
        try{
          const payload = { rows: [{ id: '0', smiles: sRaw }] };
          const resp = await fetch(API + "/structure/normalize", {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          const data = await resp.json();
           const res = (Array.isArray(data.results) && data.results[0]) || {};
           if (!res || !res.ok){
             const msg = (res && res.error) || 'invalid';
             rtum('Structure could not be accepted: ' + msg);
             return;
           }
          normIdentity = _siFromAny(res);
          normSmiles = _siTrim(normIdentity.standardized_smiles || res.smiles);
          if (!normSmiles){
            rtum('Structure could not be accepted: missing standardized_smiles');
            return;
          }
         }catch(e){
           console.error(e);
           rtum('Validation failed: ' + e);
           return;
         }

        // Deduplicate against existing rows in this tab using structure identity hierarchy.
        try{
          const existing = state.rows.filter(r => (r && (r.smiles || '').trim()));
          const missingExisting = existing.filter(r => {
            try{
              if (_rowHasDbStructureIdForIdentitySkip(r)) return false;
              const idn = _siFromAny(r._structureIdentity || {});
              const hasIdentity = !!(r._structureIdentity && typeof r._structureIdentity === 'object');
              const hasKey = !!_siTrim(idn.comparison_key);
              const hasStd = !!_siTrim(idn.standardized_smiles);
              return !(hasIdentity && hasKey && hasStd);
            }catch(_){ return true; }
          });
          if (missingExisting.length){
            const CHUNK = 250;
            for (let off = 0; off < missingExisting.length; off += CHUNK){
              const batch = missingExisting.slice(off, off + CHUNK);
              const payload = { rows: batch.map((r, idx) => ({ id: String(off + idx), smiles: r.smiles || '' })) };
              const resp = await fetch(API + "/structure/normalize", {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
              });
              if (!resp.ok){
                for (const row of batch){ try{ row._structHashRequested = true; }catch(_){ } }
                continue;
              }
              const data = await resp.json().catch(() => ({}));
              const results = Array.isArray(data.results) ? data.results : [];
              for (let i = 0; i < batch.length; i++){
                const row = batch[i];
                const res = results[i] || {};
                if (res && res.ok){
                  _siApplyToRow(row, res, _siTrim(row.input_smiles || row.smiles));
                } else {
                  _siApplyToRow(
                    row,
                    { smiles: _siTrim(row.smiles), hash: _siTrim(row._structHash), input_smiles: _siTrim(row.input_smiles || row.smiles) },
                    _siTrim(row.input_smiles || row.smiles)
                  );
                  row._structHashRequested = true;
                }
              }
            }
          }

          const index = _siBuildIndex([]);
          for (const row of existing){
            if (!row._structureIdentity){
              _siApplyToRow(
                row,
                { smiles: _siTrim(row.smiles), hash: _siTrim(row._structHash), input_smiles: _siTrim(row.input_smiles || row.smiles) },
                _siTrim(row.input_smiles || row.smiles)
              );
            }
            index.add(row, row._structureIdentity || row);
          }

          if (normIdentity && index.findDuplicate(normIdentity)){
            const msg = 'This structure is already present in this tab.';
            rtum(msg);
            return;
          }
        }catch(e){
          console.error(e);
          // On any identity error, fall back to adding the row without dedup; non-fatal.
        }

        // Insert a new row at the bottom; sorting logic will place it as needed
        const row = { id: '', smiles: normSmiles, meta: {}, _idPending: true };
        _siApplyToRow(row, normIdentity || { standardized_smiles: normSmiles }, sRaw);
        const idxBefore = state.rows.length;
        state.rows.push(row);
        bumpRowsEpoch();
        render();

        // Schedule properties calculation for this row if active
        try{ if (typeof PropCalc !== 'undefined' && PropCalc) PropCalc.scheduleForRows([row]); }catch(_){}

        // Schedule Structure ID lookup for this row only (smiles.cgi via POST /acas/match)
        try{ if (typeof _acasSchedule === 'function') _acasSchedule([row]); else setTimeout(() => { try{ updateAcasForRows([row]); }catch(_){ } }, 30); }catch(_){}

        const idx = state.rows.indexOf(row);
        const label = (idx >= 0) ? ('Row ' + (idx + 1)) : (idxBefore + 1);
        rtum('Added ' + label + '. Click Break Down to annotate.');
       }catch(e){
         console.error(e);
         rtum('Failed to add row from sketcher: ' + e);
       }
     };
   })();