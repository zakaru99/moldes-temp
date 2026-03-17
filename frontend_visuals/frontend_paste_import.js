// MD_FILE_VERSION: 1.0.007 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// Thin orchestrator for Paste Compounds Data workflows.
//
// Concrete logic now lives in:
// - frontend_paste_import_common.js
// - frontend_paste_import_detection.js
// - frontend_paste_import_rows.js

function _mdPasteImportOnReady(fn){
  // With defer scripts, readyState can be "interactive" while downstream split
  // files are still loading; always wait for DOMContentLoaded unless complete.
  if (document.readyState === 'complete') setTimeout(fn, 0);
  else document.addEventListener('DOMContentLoaded', fn, { once: true });
}

function _mdInitPasteImportHandlers(attempt){
  const n = Number.isFinite(attempt) ? attempt : 0;
  const canDrop = (typeof installPasteAreaFileDrop === 'function');
  const canRows = (typeof installPasteRowsHandler === 'function');

  if (canDrop){
    try{ installPasteAreaFileDrop(); }catch(_){ }
  }
  if (canRows){
    try{ installPasteRowsHandler(); }catch(_){ }
  }

  // Guard against future script-order changes: retry briefly until both handlers
  // exist, then stop. This preserves behavior without hard-failing the UI.
  if (!(canDrop && canRows) && n < 80){
    setTimeout(() => { _mdInitPasteImportHandlers(n + 1); }, 25);
  }
}

_mdPasteImportOnReady(() => { _mdInitPasteImportHandlers(0); });