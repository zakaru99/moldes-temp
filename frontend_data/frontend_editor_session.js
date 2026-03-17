// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ======= Residue Editor State =======
const editorModal     = document.getElementById('editorModal');
const editorSubtitle  = document.getElementById('editorSubtitle');
const btnCancelEdit   = document.getElementById('btnCancelEdit');
const btnApplyEdit    = document.getElementById('btnApplyEdit');
const fallbackSmilesEl= document.getElementById('fallbackSmiles');

let editCtx = null; // { rowIndex, pos, structureId, moleculeSmiles, residueSmiles }

// Open modal & load current residue into the in-page editor

/**
 * Apply staged per-residue edits to the original peptide by calling the
 * assembly API sequentially, then insert a new virtual row with updated_smiles
 * directly beneath the parent. Leaves the parent intact.
 */
async function assembleOneRow(r){
  // Confirm server is up
  if(!(await checkServer(true))){
    showErrorModal('Local API is not running', 'Please start moldes_api_server.py; the status will update automatically.');
    return;
  }
  if (!r) return;

  const edits = Array.isArray(r._pendingEdits) ? r._pendingEdits.slice() : [];
  if (!edits.length){
    try{ showInfoToast("No staged residue edits to assemble."); }catch(_){ }
    return;
  }

  // Base peptide is the ORIGINAL (pre-staging)
  const baseSmiles = r._basePeptideSmiles || r._smilesBackup || r.smiles || '';
  if (!baseSmiles){
    showErrorModal('Assemble failed', 'Could not determine original peptide SMILES for assembly.');
    return;
  }

  try{
    let currentSmiles = baseSmiles;
    let lastAnn = null;

    // Apply staged edits sequentially
    for (let i = 0; i < edits.length; i++){
      const e = edits[i];
      const payload = {
        structure_id: r.id || '',
        molecule_smiles: currentSmiles,
        position: e.pos,
        residue_smiles: e.residueSmiles,
        structures: true,
        ..._svgLabelPayload()
      };

      const resp = await fetch(API + "/assembly/replace_sidechain", {
        method: "POST",
        headers: {"Content-Type":"application/json"},
        body: JSON.stringify(payload)
      });

      if (!resp.ok){
        const raw = await resp.text().catch(()=> '');
        let msg = `Step ${i+1} of ${edits.length} failed (pos=${e.pos}).`;
        try {
          const j = raw ? JSON.parse(raw) : null;
          msg = formatApiErrorPayload(msg, j, raw);
        } catch { msg += (raw ? `\n${raw}` : ''); }
        showErrorModal('Assemble failed', msg);
        return; // do not alter parent or create virtual row
      }

      const data = await resp.json();

      // Update currentSmiles + normalize ann for the next step / final virtual row
      currentSmiles = data.updated_smiles || currentSmiles;

      const ann = data.annotation || {};
      let residues = Array.isArray(ann.residues) ? ann.residues.slice() : [];
      residues = residues.map((x, idx) => {
        const p = x && (x.pos ?? x.position);
        const num = Number(p);
        return { ...x, pos: Number.isFinite(num) ? num : (idx + 1) };
      });
      ann.residues = residues;
      ann.maxPos = Math.max(0, ann.maxPos || 0, ...residues.map(rr => Number(rr.pos) || 0), residues.length);
      if (!Array.isArray(ann.staples)) ann.staples = [];
      lastAnn = ann;  // keep the latest
    }

    // Create the new virtual row (custom numeric columns are empty)
    const vpRow = {
      id: '',                    // resolve via ACAS
      smiles: currentSmiles,
      ann: lastAnn || deepClone(r.ann || {}),
      meta: {},                   // cleared per spec
      _sel: false,
      _frozen: false,
      _idPending: true           // show pending while ACAS resolves
    };

    // Insert the virtual row directly below parent in state order (one-shot unsorted render will show it right below)
    const parentIdx = state.rows.indexOf(r);
    const insertAt = (parentIdx >= 0) ? parentIdx + 1 : state.rows.length;
    state.rows.splice(insertAt, 0, vpRow);
    bumpRowsEpoch();

    // Restore the original parent molecule to pre-staging state
    if (r._annBackup)   r.ann   = deepClone(r._annBackup);
    if (r._smilesBackup != null) r.smiles = r._smilesBackup;

    // Clear staging on the parent
    r._needsAssemble = false;
    r._pendingEdits = [];
    r._staged = {};
    delete r._annBackup;
    delete r._smilesBackup;

    // Show the new virtual row under parent for THIS render only
    suppressSortOnce = true;

    render();

    // Compute properties for the newly created virtual row if property columns are active
    try{ if (typeof PropCalc !== 'undefined' && PropCalc) PropCalc.scheduleForRows([vpRow]); }catch(_){ }

    // ACAS for the freshly created virtual row (strictly background)
    try { if (typeof _acasSchedule === 'function') _acasSchedule([vpRow]); else setTimeout(() => { try { updateAcasForRows([vpRow]); } catch(_){ } }, 30); } catch(_){ }

  } catch (e){
    console.error(e);
    showErrorModal('Assemble failed', String(e));
  }
}

async function openResidueEditor(rowObj, pos, resSmiles) {
  // context + UI
  editCtx = {
    mode: 'residue',
    rowIndex: state.rows.indexOf(rowObj),
    pos,
    structureId: rowObj.id || '',
    moleculeSmiles: rowObj.smiles || '',
    residueSmiles: resSmiles || '',
    sessionId: newEditorSession(),
    _fetchCtl: null
  };
  try{
    const titleEl = document.getElementById('editorTitle'); if (titleEl) titleEl.textContent = 'Edit Residue';
    try{ if (editorSubtitle) editorSubtitle.style.display = ''; }catch(_){ }
    editorSubtitle.textContent = 'Structure ID: ' + (editCtx.structureId || '(no ID)') + ' | Residue position: ' + pos;
  }catch(_){}
  fallbackSmilesEl.value = resSmiles || '';
  if (typeof hideCtxMenu === 'function') hideCtxMenu();
  if (!rowObj._baseMoleculeSmiles) rowObj._baseMoleculeSmiles = rowObj.smiles || '';
  if (!rowObj._smilesBackup) rowObj._smilesBackup = rowObj.smiles || '';
  if (!rowObj._annBackup)    rowObj._annBackup    = deepClone(rowObj.ann || {});

  // show modal and lock page scroll
  editorModal.style.display = 'flex';
  lockScroll(true);

  // load the residue into Ketcher
  if (document.getElementById('editorWarn')) {
    document.getElementById('editorWarn').style.display = 'none';
  }
  try {
    const sid = editCtx.sessionId;
    await ketcherSetSmiles(resSmiles || '');
    if (!editCtx || editCtx.sessionId !== sid) return;
  } catch (e) {
    console.warn('Ketcher not reachable; use fallback SMILES box', e);
    const warn = document.getElementById('editorWarn');
    if (warn) warn.style.display = 'block';
  }

}

btnCancelEdit.onclick = () => { try{ teardownEditorSession(); }catch(_){ } };

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (rgEl.style.display === 'block') { closeRangePopover(); return; }
  if (hdrMenuEl.style.display === 'block') { closeHdrMenu(); return; }
  if (rowMenuEl.style.display === 'block') { closeRowMenu(); return; }
  if (ctxMenu.style.display === 'block') { hideCtxMenu(); return; }
  if (analogsModal.style.display === 'flex') { closeAnalogsModal(); return; }
  if (editorModal.style.display === 'flex') { btnCancelEdit.click(); return; }
  if (errModal.style.display === 'flex') { hideErrorModal(); return; }
});

async function openMoleculeEditor(rowObj){
  if (!rowObj) return;
  // Build cache key (row-local): just use trimmed SMILES and defaults
  const s = String(rowObj.smiles || '').trim();
  const key = s + '|v3000:1|coordgen:1';
  editCtx = { mode:'molecule', rowIndex: state.rows.indexOf(rowObj), structureId: rowObj.id || '', moleculeSmiles: s, sessionId: newEditorSession(), _fetchCtl: null };
  try{
    const titleEl = document.getElementById('editorTitle'); if (titleEl) titleEl.textContent = 'Edit Molecule';
    try{ if (editorSubtitle) editorSubtitle.style.display = ''; }catch(_){ }
    editorSubtitle.textContent = 'Structure ID: ' + (editCtx.structureId || '(no ID)');
  }catch(_){}
  if (typeof hideCtxMenu === 'function') hideCtxMenu();
  editorModal.style.display = 'flex'; lockScroll(true);

  // Fetch or reuse molfile
  let mol = (rowObj._fullMolCache && rowObj._fullMolCache.key === key) ? rowObj._fullMolCache.mol : '';
  if (!mol){
    try{
      const ok = await checkServer(true);
      if (!ok) throw new Error('Local API offline');
      const ctl = new AbortController(); editCtx._fetchCtl = ctl;
      const resp = await fetch(API + '/molecule/molfile', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ smiles: s, v3000:true, coordgen:true }), signal: ctl.signal });
      if (resp.ok){ const j = await resp.json(); mol = (j && j.mol) || ''; }
    }catch(e){ console.warn('molfile fetch failed:', e); }
    if (mol){ try{ rowObj._fullMolCache = { key, mol }; }catch(_){ } }
  }

  // Load into Ketcher
  try{
    const frame = document.getElementById('ketcherFrame');
    await ensureKetcherLoaded();
    const ed = await waitForKetcherEditor();
    let ok = false;

    async function tryLoadMol(molText){
      const seq = [
        async () => ed.setMolecule && ed.setMolecule(molText),                          // autodetect format
        async () => ed.setMolecule && ed.setMolecule({ struct: molText, format: 'molfile' }),
        async () => ed.setMolecule && ed.setMolecule(molText, { format: 'molfile' }),
        async () => ed.setStruct && ed.setStruct(molText, 'molfile'),
        async () => ed.setMolecule && ed.setMolecule({ struct: molText, format: 'mol' }),
        async () => ed.setMolecule && ed.setMolecule(molText, { format: 'mol' }),
        async () => ed.setStruct && ed.setStruct(molText, 'mol')
      ];
      for (const fn of seq){ try{ await fn(); return true; }catch(_){ } }
      // postMessage fallbacks
      try{ frame.contentWindow.postMessage({ type:'ket:load', payload:{ format:'molfile', struct: molText } }, KETCHER_ORIGIN); return true; }catch(_){ }
      try{ frame.contentWindow.postMessage({ type:'ket:load', payload:{ format:'mol', struct: molText } }, KETCHER_ORIGIN); return true; }catch(_){ }
      return false;
    }

    ok = await tryLoadMol(mol);

    // If V3000 failed to load, try V2000 from server
    if (!ok){
      try{
        const resp2 = await fetch(API + '/molecule/molfile', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ smiles: s, v3000:false, coordgen:true }) });
        if (resp2.ok){ const j2 = await resp2.json(); const mol2 = (j2 && j2.mol) || '';
          if (mol2){ try{ rowObj._fullMolCache = { key: s + '|v3000:0|coordgen:1', mol: mol2 }; }catch(_){ }
            ok = await tryLoadMol(mol2);
          }
        }
      }catch(_){ }
    }
    if (!ok) throw new Error('Ketcher load failed');
  }catch(e){ console.warn('Ketcher not reachable; using fallback input', e); const warn = document.getElementById('editorWarn'); if (warn) warn.style.display = 'block'; fallbackSmilesEl.value = s; }
}

async function getEditedResidueSmilesFromKetcher() {
  try {
    const frame = document.getElementById('ketcherFrame');
    const ed = frame.contentWindow && frame.contentWindow.ketcher;

    if (ed && typeof ed.getSmiles === 'function') {
      const s = await ed.getSmiles();
      if (s) return s.trim();
    }

    // fallback to our old postMessage method
    const s2 = await ketcherGetSmiles();
    if (s2) return s2;
  } catch (_) {}

  // last fallback: manual text box
  return (fallbackSmilesEl.value || '').trim();
}

function _siApi(){
  try{ return (window && window.MD_STRUCTURE_IDENTITY) ? window.MD_STRUCTURE_IDENTITY : null; }catch(_){ return null; }
}
function _siTrim(v){ return (v == null) ? '' : String(v).trim(); }
function _siFromAny(v){
  const api = _siApi();
  if (api && typeof api.fromAny === 'function') return api.fromAny(v || {});
  const s = (v && typeof v === 'object') ? v : {};
  const std = _siTrim(s.standardized_smiles || s.smiles);
  return {
    input_smiles: _siTrim(s.input_smiles),
    standardized_smiles: std,
    comparison_key: _siTrim(s.comparison_key || s.hash || s._structHash),
    structure_identity_sha256_hash_strict: _siTrim(s.structure_identity_sha256_hash_strict)
  };
}
function _siApplyToRow(row, identityLike, inputSmiles){
  const api = _siApi();
  if (api && typeof api.applyToRow === 'function') return api.applyToRow(row, identityLike || {}, _siTrim(inputSmiles));
  const idn = _siFromAny(identityLike);
  if (row && typeof row === 'object'){
    row._structureIdentity = idn;
    row._structHash = _siTrim(idn.comparison_key) || null;
    row._structHashRequested = true;
    if (_siTrim(idn.standardized_smiles)) row.smiles = _siTrim(idn.standardized_smiles);
    if (_siTrim(inputSmiles)) row.input_smiles = _siTrim(inputSmiles);
  }
  return idn;
}
function _siEquals(a, b){
  const api = _siApi();
  if (api && typeof api.equals === 'function') return !!api.equals(a || {}, b || {});
  return _siTrim((_siFromAny(a) || {}).comparison_key) === _siTrim((_siFromAny(b) || {}).comparison_key);
}
function _siTokens(v){
  const api = _siApi();
  if (api && typeof api.tokens === 'function') return api.tokens(v || {}) || [];
  const idn = _siFromAny(v);
  const out = [];
  if (_siTrim(idn.comparison_key)) out.push('hash::' + _siTrim(idn.comparison_key));
  if (_siTrim(idn.standardized_smiles)) out.push('smiles::' + _siTrim(idn.standardized_smiles));
  return out;
}
function _siBuildIndex(rows){
  const byToken = new Map();
  function add(row, identityLike){
    if (!row) return;
    const idn = _siFromAny(identityLike || row._structureIdentity || row);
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
        if (_siEquals(row._structureIdentity || row, idn)) return row;
      }
    }
    return null;
  }
  for (const r of (rows || [])) add(r, r && (r._structureIdentity || r));
  return { add, findDuplicate };
}

// Compare original vs edited SMILES using backend canonicalization when available.
// Falls back to simple trimmed string comparison if server is unreachable.
async function isSmilesStructurallyDifferent(orig, edited){
  const a = String(orig || '').trim();
  const b = String(edited || '').trim();
  // Fast path
  if (!a && !b) return false;
  if (a === b) return false; // quick reject before network
  try{
    const payload = { rows: [{ id:'A', smiles:a }, { id:'B', smiles:b }] };
    const resp = await fetch(API + '/validate/smiles_batch', {
      method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload)
    });
    if (resp.ok){
      const j = await resp.json();
      const res = Array.isArray(j.results) ? j.results : [];
      const ra = res[0] || {}; const rb = res[1] || {};
      if (ra.ok && rb.ok){
        return !_siEquals(ra, rb);
      }
      const ca = (ra.ok && typeof ra.smiles === 'string') ? ra.smiles : a;
      const cb = (rb.ok && typeof rb.smiles === 'string') ? rb.smiles : b;
      return ca !== cb;
    }
  }catch(_){ /* ignore and fall back */ }
  // Fallback: trimmed string compare
  return a !== b;
}

// --- Global helper: hide all menus/popovers ---
function hideAllMenus(){
  try{ hideCtxMenu(); }catch(_){ }
  try{ closeRowMenu(); }catch(_){ }
  try{ closeColHdrMenu(); }catch(_){ }
  try{ closeHdrMenu(); }catch(_){ }
  try{ closeRangePopover(); }catch(_){ }
}

// Hide menus on viewport/scrolling interactions
try{
  window.addEventListener('resize', () => { try{ hideAllMenus(); }catch(_){ } }, { passive: true });
  // Capture scroll on any ancestor; also attach to main grid explicitly
  window.addEventListener('scroll', () => { try{ hideAllMenus(); }catch(_){ } }, true);
  document.addEventListener('wheel', () => { try{ hideAllMenus(); }catch(_){ } }, { passive: true });
  const mg = document.getElementById('mainGrid');
  if (mg) mg.addEventListener('scroll', () => { try{ hideAllMenus(); }catch(_){ } }, { passive: true });
}catch(_){ }

// --- Editor teardown helpers ---
function sleep(ms){ return new Promise(r=>setTimeout(r, ms)); }
async function resetKetcherCanvas(softTimeoutMs = 350){
  try{
    const frame = document.getElementById('ketcherFrame');
    await ensureKetcherLoaded();
    const ed = await waitForKetcherEditor();
    let ok = false;
    const seq = [
      async () => ed.setMolecule && ed.setMolecule(''),
      async () => ed.setStruct && ed.setStruct('', 'molfile'),
    ];
    for (const fn of seq){ try{ await fn(); ok = true; break; }catch(_){ } }
    try{ frame.contentWindow.postMessage({ type:'ket:load', payload:{ format:'molfile', struct: '' } }, KETCHER_ORIGIN); ok = true; }catch(_){ }
    await sleep(softTimeoutMs);
    return ok;
  }catch(_){ return false; }
}
async function reloadKetcherIframe(){
  try{
    const frame = document.getElementById('ketcherFrame');
    return await new Promise((resolve)=>{
      const onload = ()=>{ try{ frame.removeEventListener('load', onload); }catch(_){ } resolve(); };
      try{ frame.addEventListener('load', onload, { once:true }); }catch(_){ }
      try{ frame.setAttribute('src', 'about:blank'); }catch(_){ }
      try{ frame.setAttribute('src', KETCHER_URL); }catch(_){ resolve(); }
    });
  }catch(_){ }
}
async function teardownEditorSession(){
  try{ if (editCtx && editCtx._fetchCtl) { try{ editCtx._fetchCtl.abort(); }catch(_){ } } }catch(_){ }
  let cleared = await resetKetcherCanvas(300);
  if (!cleared){ try{ await reloadKetcherIframe(); }catch(_){ } }
  try{ editorModal.style.display = 'none'; }catch(_){ }
  try{ lockScroll(false); }catch(_){ }
  editCtx = null;
}

btnApplyEdit.onclick = async () => {
  if (!editCtx) return;

  const editedSmiles = await getEditedResidueSmilesFromKetcher();
  if (!editedSmiles) { try{ showInfoToast('No structure provided.'); }catch(_){ } return; }

  // Structure filter editor mode (Filter pane: Structure column).
  // Done returns the drawn SMILES to the caller via a callback.
  if (editCtx.mode === 'structure_filter'){
    const cb = editCtx.onDone;
    try{ await teardownEditorSession(); }catch(_){ try{ editorModal.style.display='none'; lockScroll(false); }catch(__){ } editCtx=null; }
    try{
      if (typeof cb === 'function') cb(String(editedSmiles || '').trim());
    }catch(_){ }
    return;
  }
  // Substructure capture mode: use drawn pattern to filter analogs
  if (editCtx.mode === 'substructure'){
    try{ await teardownEditorSession(); }catch(_){ }
    try{ await runSubstructureFilter(String(editedSmiles || '').trim()); }catch(_){ }
    return;
  }
  if (editCtx.mode === 'molecule'){
    // Guard: if user made no structural changes, treat Done as Cancel
    try{
      const changed = await isSmilesStructurallyDifferent(editCtx.moleculeSmiles, editedSmiles);
      if (!changed){ await teardownEditorSession(); return; }
    }catch(_){ /* non-fatal */ }
    // Create a new virtual molecule row under the parent, using edited full SMILES
    const row = state.rows[editCtx.rowIndex];
    if (!row) { try{ await teardownEditorSession(); }catch(_){ editorModal.style.display='none'; lockScroll(false); editCtx=null; } return; }
    try{
      const ok = await checkServer(true);
      let ann = null;
      if (ok){
        const resp = await fetch(API + "/annotate", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ rows: [{ id: row.id || '', smiles: editedSmiles }], structures: true, ..._svgLabelPayload() }) });
        if (resp.ok){ const data = await resp.json(); ann = (data.items && data.items[0]) || null; }
      }
      const vpRow = { id:'', smiles: editedSmiles, ann: ann || {}, meta:{}, _sel:false, _frozen:false, _idPending:true };
      const parentIdx = state.rows.indexOf(row); const insertAt = (parentIdx>=0)? parentIdx+1 : state.rows.length;
      state.rows.splice(insertAt, 0, vpRow); bumpRowsEpoch(); suppressSortOnce = true; render();
      // Compute properties for the newly created virtual row if property columns are active
      try{ if (typeof PropCalc !== 'undefined' && PropCalc) PropCalc.scheduleForRows([vpRow]); }catch(_){ }
      try { if (typeof _acasSchedule === 'function') _acasSchedule([vpRow]); else setTimeout(() => { try{ updateAcasForRows([vpRow]); }catch(_){ } }, 30); } catch(_){ }
    }catch(e){ console.error(e); try{ showInfoToast('Failed to create edited molecule row: ' + e); }catch(_){ } }
    try{ await teardownEditorSession(); }catch(_){ editorModal.style.display='none'; lockScroll(false); editCtx=null; } return;
  }

  const row = state.rows[editCtx.rowIndex];
  if (!row) return;

  // Guard: if residue structure unchanged, treat Done as Cancel
  try{
    const changed = await isSmilesStructurallyDifferent(editCtx.residueSmiles, editedSmiles);
    if (!changed){ await teardownEditorSession(); return; }
  }catch(_){ /* non-fatal */ }

  // TAKE BACKUPS FIRST (BEFORE touching row.ann/residues)
  if (!row._baseMoleculeSmiles) row._baseMoleculeSmiles = editCtx.moleculeSmiles || row.smiles || '';
  if (!row._smilesBackup)      row._smilesBackup      = row.smiles || '';
  if (!row._annBackup)         row._annBackup         = deepClone(row.ann || {});

  // Now its safe to mutate for the staged view
  if (row.ann && Array.isArray(row.ann.residues)) {
    const resObj = getResAt(row.ann, editCtx.pos);
    if (resObj) {
      resObj.smiles = editedSmiles;
      resObj.one = ""; resObj.three = ""; resObj.svg = "";

      try {
        const ok = await checkServer(true);
        if (ok) {
          const rc = await fetch(API + "/classify/residue_code", {
            method: "POST", headers: {"Content-Type":"application/json"},
            body: JSON.stringify({ smiles: editedSmiles })
          });
          if (rc.ok) {
            const j = await rc.json();
            if (j && (j.one || j.three)) {
              resObj.one = j.one || ""; resObj.three = j.three || "";
            }
          }
          const rr = await fetch(API + "/render/residue_svg", {
            method: "POST", headers: {"Content-Type":"application/json"},
            body: JSON.stringify({ smiles: editedSmiles, ..._svgLabelPayload() })
          });
          if (rr.ok) {
            const svg = await rr.text();
            if (svg && svg.trim().startsWith('<')) resObj.svg = svg;
          }
        }
      } catch(_) { /* non-fatal */ }
    }
  }

  // Stage for Assemble
  if (!Array.isArray(row._pendingEdits)) row._pendingEdits = [];
  const k = row._pendingEdits.findIndex(e => Number(e.pos) === Number(editCtx.pos));
  const rec = { pos: Number(editCtx.pos), residueSmiles: editedSmiles };
  if (k >= 0) row._pendingEdits[k] = rec; else row._pendingEdits.push(rec);

  row.smiles = "";
  row._needsAssemble = true;

  editorModal.style.display = 'none';
  lockScroll(false);
  editCtx = null;
  bumpRowsEpoch();
  render();
};