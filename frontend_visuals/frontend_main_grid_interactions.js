// MD_FILE_VERSION: 1.0.010 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ===== Excel-like selection + copy (TSV) =====
let dragSel = {
  active: false,
  start: null,   // { r, c }
  cur: null,     // { r, c }
  rect: null,    // { r0,r1,c0,c1 }
  header: false, // whether the selection includes the header row (include header in copy)
  anchorHeader: false // whether the active anchor started on a header cell
};

// In-cell native text-selection mode (Excel-like): only enabled for one body cell
// after explicit double-click; single click/drag remains cell-range selection.
let _mdInCellTextSel = { active:false, r:null, c:null };