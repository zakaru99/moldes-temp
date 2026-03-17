// MD_FILE_VERSION: 1.0.011 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

  const apiStatus = document.getElementById('apiStatus');
  const btnBreak = document.getElementById('btnBreak');
	const colHdrMenu = document.getElementById('colHdrMenu');
	const btnColToggle = document.getElementById('btnColToggle');
	const btnColLotView = document.getElementById('btnColLotView');
	const btnColRename = document.getElementById('btnColRename');
	const btnColAddRight = document.getElementById('btnColAddRight');
	const btnColDuplicate = document.getElementById('btnColDuplicate');
	const btnColResFilter = document.getElementById('btnColResFilter');
	const btnColDelete = document.getElementById('btnColDelete');
let hdrCtxKey = null;          // semantic key of the header we right-clicked
let hdrCtxXY = {x:0, y:0};    // last menu position

// ===== Export / Import wiring =====
 const btnImport     = document.getElementById('btnImport');
 const importFileInp = document.getElementById('importFile');

// Export pane (side pane section)
const btnExportDo         = document.getElementById('btnExportDo');
const exportHelp          = document.getElementById('exportHelp');
const exportLockNotice    = document.getElementById('exportLockNotice');
const exportFormatButtons = document.getElementById('exportFormatButtons');
const exportScopeButtons  = document.getElementById('exportScopeButtons');
const exportActionsRow    = (exportScopeButtons && exportScopeButtons.closest) ? exportScopeButtons.closest('.md-export-actions') : null;

// Word (DOCX) export options UI
const wordExportOptions      = document.getElementById('wordExportOptions');
const wordColModeButtons     = document.getElementById('wordColModeButtons');
const wordColumnsHint        = document.getElementById('wordColumnsHint');
const wordOrientationButtons = document.getElementById('wordOrientationButtons');
const wordStructModeButtons  = document.getElementById('wordStructModeButtons');
const btnWordExportDo        = document.getElementById('btnWordExportDo');

// Session-scoped Word export state
const WORD_EXPORT_STATE = {
  colMode: 'all',          // 'all' | 'custom'
  orientation: 'portrait', // 'portrait' | 'landscape'
  structureMode: 'pictures', // 'pictures' | 'smiles' (Structure column only)
  selectedKeys: new Set(), // Set<string> of column keys (when colMode === 'custom')
};