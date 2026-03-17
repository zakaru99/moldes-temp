// MD_FILE_VERSION: 1.0.020 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

const thead = document.getElementById('theadRow');
const tbody = document.getElementById('tbody');
const tabStripShell = document.getElementById('tabStripShell');
const tabStrip = document.getElementById('tabStrip');
const tabStripNav = document.getElementById('tabStripNav');
const tabStripNavLeft = document.getElementById('tabStripNavLeft');
const tabStripNavRight = document.getElementById('tabStripNavRight');
const resMode = document.getElementById('resMode');
const structRenderMode = document.getElementById('structRenderMode');
// no separate staple mode; staples follow resMode

let lastPopoverPosByKey = {};   // { key: {x,y} } remember per-column popover anchor
let rgCtx = null;               // { key, dataMin, dataMax } for Reset

// --- selection & sorting state ---
// No default sort: preserve insertion order until user clicks a header.
let sortSpec = { index: null, asc: true, key: null };

let prevCols = { maxPos: 0, maxStaples: 0, customCount: 0 };