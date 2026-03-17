// MD_FILE_VERSION: 1.0.004 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// Final bootstrap step (loaded last; ensures the app has an active tab before the first render).

function _mdGuardrailNote(msg){
  const t = String(msg || '').trim();
  if (!t) return;
  try{
    if (window.RTUMs && typeof window.RTUMs.push === 'function') window.RTUMs.push(t);
  }catch(_){ }
  try{ console.warn(t); }catch(_){ }
}

function _mdHasFn(name){
  try{
    return (typeof window[name] === 'function') || (typeof globalThis[name] === 'function');
  }catch(_){
    return false;
  }
}

function _mdRunSplitGuardrails(attempt){
  const n = Number.isFinite(attempt) ? attempt : 0;
  const status = {
    attempt: n,
    checks: {},
    missing: [],
    errors: [],
    ok: false,
  };

  status.checks.render = _mdHasFn('render');
  status.checks.renderTabStrip = _mdHasFn('renderTabStrip');
  status.checks.applyTabSnapshot = _mdHasFn('applyTabSnapshot');
  status.checks.makeEmptyTabSnapshot = _mdHasFn('makeEmptyTabSnapshot');
  status.checks.installPasteRowsHandler = _mdHasFn('installPasteRowsHandler');
  status.checks.installPasteAreaFileDrop = _mdHasFn('installPasteAreaFileDrop');

  const btnPasteRows = document.getElementById('btnPasteRows');
  status.checks.pasteButtonPresent = !!btnPasteRows;
  status.checks.pasteButtonBound = !!btnPasteRows && (typeof btnPasteRows.onclick === 'function');

  // Self-heal critical wiring if the symbol exists but the button was left unbound.
  if (btnPasteRows && !status.checks.pasteButtonBound && status.checks.installPasteRowsHandler){
    try{ installPasteRowsHandler(); }catch(e){ status.errors.push(`installPasteRowsHandler: ${e}`); }
    status.checks.pasteButtonBound = (typeof btnPasteRows.onclick === 'function');
  }

  if (!status.checks.render) status.missing.push('render');
  if (!status.checks.renderTabStrip) status.missing.push('renderTabStrip');
  if (!status.checks.applyTabSnapshot) status.missing.push('applyTabSnapshot');
  if (!status.checks.makeEmptyTabSnapshot) status.missing.push('makeEmptyTabSnapshot');
  if (!status.checks.installPasteRowsHandler) status.missing.push('installPasteRowsHandler');
  if (!status.checks.installPasteAreaFileDrop) status.missing.push('installPasteAreaFileDrop');
  if (btnPasteRows && !status.checks.pasteButtonBound) status.missing.push('btnPasteRows.onclick');

  status.ok = (status.missing.length === 0);
  try{ window.MD_SPLIT_GUARDRAILS_STATUS = status; }catch(_){ }

  if (!status.ok && n < 40){
    setTimeout(() => { _mdRunSplitGuardrails(n + 1); }, 50);
    return;
  }

  if (!status.ok){
    const msg = `Guardrails: startup wiring check failed (${status.missing.join(', ')})`;
    try{ if (!window.__MD_GUARDRAILS_REPORTED){ _mdGuardrailNote(msg); window.__MD_GUARDRAILS_REPORTED = true; } }catch(_){ _mdGuardrailNote(msg); }
    try{ console.error('MD_SPLIT_GUARDRAILS_STATUS', status); }catch(_){ }
  }
}

(async function initMolecularDesignerApp(){
  try{
    // Tabs are normally initialized in the layout layer on `window.load`, but the grid
    // can render earlier. Ensure the initial tab snapshot is applied now so default
    // data-pane columns (including Structure ID) are visible immediately on startup.
    if (typeof tabs !== 'undefined' && Array.isArray(tabs)){
      const hasActive = (typeof activeTabId !== 'undefined') && (activeTabId != null);
      if (!tabs.length && typeof makeEmptyTabSnapshot === 'function' && typeof applyTabSnapshot === 'function'){
        let initial = null;
        try{
          if (typeof createNewTabSnapshot === 'function'){
            initial = await createNewTabSnapshot('New Tab', { reason:'Bootstrap' });
          }
        }catch(_){ initial = null; }
        if (!initial) initial = makeEmptyTabSnapshot('New Tab');
        tabs.push(initial);
        applyTabSnapshot(initial);
      } else if (!hasActive && tabs.length && typeof applyTabSnapshot === 'function'){
        applyTabSnapshot(tabs[0]);
      }
    }
  }catch(_){ }

  try{ if (typeof renderTabStrip === 'function') renderTabStrip(); }catch(_){ }

  try{ setColumns(0, 0); }catch(_){ }
  try{ render(); }catch(_){ }
  try{ _mdRunSplitGuardrails(0); }catch(_){ }
})();