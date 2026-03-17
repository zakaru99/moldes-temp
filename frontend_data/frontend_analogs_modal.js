// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== Analogs modal basics (populate in Chunk 2B) =====
const analogsModal = document.getElementById('analogsModal');
const analogsSubtitle = document.getElementById('analogsSubtitle');
const analogsCount = document.getElementById('analogsCount');
const analogsStatus = document.getElementById('analogsStatus');
const btnCloseAnalogs = document.getElementById('btnCloseAnalogs');
const analogsThead = document.getElementById('analogsThead');  // will fill in 2B
const analogsTbody = document.getElementById('analogsTbody');  // will fill in 2B

let analogsPage = 1;
let analogsPerPage = 9999;
// simple sort state: { key, asc }, keys will be defined in 2B
let analogsSort = { key: 'similarity', asc: false };
// Full-library DOM cache state (in-session)
let _libCacheBuilt = false;           // true when library tbody finished building
let _libCacheMtime = 0;               // server-reported db_mtime used for invalidation

// Open/close modal
function openAnalogsModal(ctx) {
  try{
    if (window.MD_AUTH && typeof window.MD_AUTH.hasDbAccess === 'function' && !window.MD_AUTH.hasDbAccess()){
      try{ showInfoToast("Analogs are disabled in the guest mode."); }catch(_){ }
      return;
    }
  }catch(_){ }
  try{
    const sid = (ctx && ctx.row && (ctx.row.id || '(no ID)')) || '(no ID)';
    const pos = (ctx && (ctx.pos != null)) ? ctx.pos : '';
    analogsSubtitle.textContent = 'Structure ID: ' + sid + ' | Residue position: ' + pos;
  }catch(_){ analogsSubtitle.textContent = 'Structure ID: (no ID)'; }
  analogsCount.textContent = '';
  // If we are going to show the library and we have a fully-built DOM
  // kept from the previous open, do not clear the table; this makes
  // reopening instant and preserves background completion.
  const reuseLibraryDom = (analogsMode === 'library' && analogsTbody && analogsTbody.childElementCount > 0);
  if (!reuseLibraryDom){
    analogsThead.innerHTML = '';
    analogsTbody.innerHTML = '';
  }
  analogsPage = 1;
  // Preserve current analogsMode and visibility of the original row.
  // Keep existing sort unless not yet initialized.
  if (!analogsSort || !analogsSort.key) { analogsSort = { key: 'similarity', asc: false }; }
  try{ const btn = document.getElementById('btnAnalogsToggle'); if (btn){ btn.textContent = 'Full Library'; btn.style.display=''; } }catch(_){ }
  try{ if (analogsStatus) analogsStatus.textContent=''; }catch(_){ }
  analogsModal.style.display = 'flex';
  lockScroll(true);

  // Kick off fetching when modal opens; also reset per-open caches/filters.
  try{
    analogsSubstructureActive = false;
    analogsSubHits = null;
    analogsSubstructureSmiles = '';
    analogsPinnedOriginalRow = null;
    analogsBaseKey = '';
    analogsBaseData = null;
  }catch(_){ /* no-op */ }

  try{ loadAnalogsFilters(); }catch(_){ }
  try{ updateFilterChips(); }catch(_){ }
  try{ void fetchAnalogsPage(analogsPage); }catch(_){ }
}

function closeAnalogsModal() {
  analogsModal.style.display = 'none';
  lockScroll(false);
  analogsCtx = null;
}

btnCloseAnalogs.onclick = closeAnalogsModal;

function stackLinks(arr){
  const wrap = document.createElement('div');
  wrap.className = 'stack-links';
  (arr || []).forEach(x => {
    if (!x || !x.code) return;
    const code = x.code;
    let url = x.url || '';
    // Derive URL for known prefixes if backend did not provide it
    const up = String(code).toUpperCase();
    if (!url) {
      if (up.startsWith('STA-')) {
        url = `https://tides.wuxiapptec.com/catalog-product/product/${code}`;
      } else if (up.startsWith('CSSB') || up.startsWith('CSSS')) {
        url = `https://chem-space.com/${code}`;
      }
    }
    if (url) {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = code;
      wrap.appendChild(a);
    } else {
      const s = document.createElement('span');
      s.textContent = code;
      wrap.appendChild(s);
    }
  });
  return wrap;
}

function selectButton(rowObj){
  const btn = document.createElement('button');
  btn.textContent = 'Select';
  btn.className = 'primary';
  btn.onclick = async () => {
    if (!analogsCtx) return;
    const parentRow = analogsCtx.row;
    const pos = analogsCtx.pos;
    const selectedSmiles = (rowObj.smiles || '').trim();
    if (!parentRow || !selectedSmiles) return;

    //  TAKE BACKUPS FIRST
    if (!parentRow._baseMoleculeSmiles) parentRow._baseMoleculeSmiles = parentRow.smiles || '';
    if (!parentRow._smilesBackup)      parentRow._smilesBackup      = parentRow.smiles || '';
    if (!parentRow._annBackup)         parentRow._annBackup         = deepClone(parentRow.ann || {});

    // Now its safe to mutate for the staged view
    if (parentRow.ann && Array.isArray(parentRow.ann.residues)) {
      const resObj = getResAt(parentRow.ann, pos);
      if (resObj) {
        resObj.smiles = selectedSmiles;
        resObj.one = ''; resObj.three = ''; resObj.svg = '';
        try {
          const ok = await checkServer(true);
          if (ok) {
            const rc = await fetch(API + "/classify/residue_code", {
              method:"POST", headers:{"Content-Type":"application/json"},
              body: JSON.stringify({ smiles: selectedSmiles })
            });
            if (rc.ok) {
              const j = await rc.json();
              if (j && (j.one || j.three)) {
                resObj.one = j.one || ""; resObj.three = j.three || "";
              }
            }
            const rr = await fetch(API + "/render/residue_svg", {
              method:"POST", headers:{"Content-Type":"application/json"},
              body: JSON.stringify(resObj && resObj.ca_cip ? { smiles: selectedSmiles, cip: String(resObj.ca_cip||''), ..._svgLabelPayload() } : { smiles: selectedSmiles, ..._svgLabelPayload() })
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
    if (!Array.isArray(parentRow._pendingEdits)) parentRow._pendingEdits = [];
    const k = parentRow._pendingEdits.findIndex(e => Number(e.pos) === Number(pos));
    const rec = { pos, residueSmiles: selectedSmiles };
    if (k >= 0) parentRow._pendingEdits[k] = rec; else parentRow._pendingEdits.push(rec);

    parentRow.smiles = "";
    parentRow._needsAssemble = true;

    closeAnalogsModal();
    render();
  };
  return btn;
}

// Toggle between Analogs and Full Library
const btnAnalogsToggle = document.getElementById('btnAnalogsToggle');
if (btnAnalogsToggle){
  btnAnalogsToggle.onclick = async () => {
    try{
      if (!analogsCtx) return;
      if (analogsMode === 'analogs'){
        analogsMode = 'library';
        btnAnalogsToggle.textContent = 'Show Analogs';
        analogsSort = { key: 'id', asc: true };
        analogsHideOriginal = false;  // keep original pinned in full library
      } else {
        analogsMode = 'analogs';
        btnAnalogsToggle.textContent = 'Full Library';
        analogsSort = { key: 'similarity', asc: false };
        analogsHideOriginal = false;  // show frozen original in analogs
      }
      analogsPage = 1;
      // If substructure filter is active, keep current hits and just re-render per mode
      if (analogsSubstructureActive) {
        await rebuildAnalogsDataForCurrentMode();
        renderAnalogsTable();
        updateFilterChips();
      } else {
        await fetchAnalogsPage(analogsPage);
      }
    }catch(_){ }
  };
}