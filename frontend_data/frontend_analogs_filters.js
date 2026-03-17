// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


function getDataBoundsForKey(key){
  const vals = [];
  (analogsPageData || []).forEach(r => {
    let v = null;
    if (key === 'similarity') v = r.similarity;
    else if (key in r) v = r[key];
    if (v == null) return;
    const n = Number(v);
    if (Number.isFinite(n)) vals.push(n);
  });
  if (!vals.length) return { min: 0, max: 0 };
  let min = Math.min(...vals), max = Math.max(...vals);
  const clamp = FILTER_CFG[key]?.clamp;
  if (clamp) { min = Math.max(clamp[0], min); max = Math.min(clamp[1], max); }
  return { min, max };
}

function positionPopover(x, y){
  const pad = 8, vw = window.innerWidth, vh = window.innerHeight;
  const rect = rgEl.getBoundingClientRect();
  const W = rect.width || 340, H = rect.height || 160;
  rgEl.style.left = Math.min(x, vw - W - pad) + 'px';
  rgEl.style.top  = Math.min(y, vh - H - pad) + 'px';
}

function updateRangeFill(){
  const a = parseFloat(rgMin.min), b = parseFloat(rgMin.max);
  const lo = Math.min(parseFloat(rgMin.value), parseFloat(rgMax.value));
  const hi = Math.max(parseFloat(rgMin.value), parseFloat(rgMax.value));
  const pct = v => b === a ? 0 : ((v - a) / (b - a)) * 100;
  const p1 = pct(lo), p2 = pct(hi);

  const track = rgMin.parentElement;               // .rg-track
const fill  = track.querySelector('.rg-fill');   // Range fill element
  if (!fill) return; // Defensive: if markup changes, avoid errors
  fill.style.left  = p1 + '%';
  fill.style.width = Math.max(0, p2 - p1) + '%';
}

function clampToBounds(v, lo, hi){ return Math.min(hi, Math.max(lo, v)); }

function openRangePopover(key, x, y){
  // bounds from current data
  const cfg = FILTER_CFG[key] || { step: 0.01, decimals: 2 };
  const b = getDataBoundsForKey(key);
  const dataMin = (cfg.clamp ? Math.max(cfg.clamp[0], b.min) : b.min);
  const dataMax = (cfg.clamp ? Math.min(cfg.clamp[1], b.max) : b.max);

  // current (saved) range or full data span
  const f0 = analogsFilters[key] || null;
  let curMin = f0 ? f0.min : null;
  let curMax = f0 ? f0.max : null;
  if (curMin == null || curMax == null) { curMin = dataMin; curMax = dataMax; }

  // set UI
  rgTitle.textContent = (cfg.title || key) + ' Range';
  [rgMin, rgMax].forEach(inp => { inp.min = dataMin; inp.max = dataMax; inp.step = cfg.step || 1; });
  [rgMinBox, rgMaxBox].forEach(inp => { inp.step = cfg.step || 1; });

  rgMin.value = clampToBounds(curMin, dataMin, dataMax);
  rgMax.value = clampToBounds(curMax, dataMin, dataMax);
  rgMinBox.value = rgMin.value;
  rgMaxBox.value = rgMax.value;

  // remember bounds for Reset
  rgCtx = { key, dataMin, dataMax };

  // Toggle state (saved per filter key; defaults: Regular + Active).
  let uiInverted = !!(f0 && f0.inverted);
  let uiActive = true;
  try{
    if (f0 && Object.prototype.hasOwnProperty.call(f0, 'active')) uiActive = !!f0.active;
  }catch(_){ uiActive = true; }

  function _setPressed(btn, on){
    if (!btn) return;
    try{ btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }catch(_){ }
  }
  function _syncToggles(){
    _setPressed(rgModeRegular, !uiInverted);
    _setPressed(rgModeInverted, uiInverted);
    _setPressed(rgStateActive, uiActive);
    _setPressed(rgStateInactive, !uiActive);
  }
  _syncToggles();

  updateRangeFill();
  rgEl.style.display = 'block';
  // Prefer explicit coords; otherwise reuse last per-column position; else fall back to lastMenuXY
  const px = (typeof x === 'number') ? x : (lastPopoverPosByKey[key]?.x ?? lastMenuXY.x);
  const py = (typeof y === 'number') ? y : (lastPopoverPosByKey[key]?.y ?? lastMenuXY.y);
  positionPopover(px, py);
  // remember for next time
  lastPopoverPosByKey[key] = { x: px, y: py };

  // sync handlers (no swapping; clamp the active thumb so handles never cross)
  function syncFromSlider(which){
    let vMin = parseFloat(rgMin.value);
    let vMax = parseFloat(rgMax.value);

    if (which === 'min' && vMin > vMax) { vMin = vMax; rgMin.value = vMin; }
    if (which === 'max' && vMax < vMin) { vMax = vMin; rgMax.value = vMax; }

    rgMinBox.value = rgMin.value;
    rgMaxBox.value = rgMax.value;
    updateRangeFill();
  }
  function syncFromBoxes(){
    const lo = clampToBounds(parseFloat(rgMinBox.value), dataMin, dataMax);
    const hi = clampToBounds(parseFloat(rgMaxBox.value), dataMin, dataMax);
    rgMin.value = Math.min(lo, hi);
    rgMax.value = Math.max(lo, hi);
    updateRangeFill();
  }

  // attach listeners
  rgMin.oninput = () => syncFromSlider('min');
  rgMax.oninput = () => syncFromSlider('max');
  rgMinBox.oninput = rgMaxBox.oninput = syncFromBoxes;

  // Toggle buttons (UI only; Apply commits).
  try{
    if (rgModeRegular) rgModeRegular.onclick = () => { uiInverted = false; _syncToggles(); };
    if (rgModeInverted) rgModeInverted.onclick = () => { uiInverted = true; _syncToggles(); };
    if (rgStateActive) rgStateActive.onclick = () => { uiActive = true; _syncToggles(); };
    if (rgStateInactive) rgStateInactive.onclick = () => { uiActive = false; _syncToggles(); };
  }catch(_){ }

  // ensure the thumb you grab stays on top (prevents wrong thumb jumping)
  rgMin.onpointerdown = () => { rgMin.style.zIndex = 3; rgMax.style.zIndex = 2; };
  rgMax.onpointerdown = () => { rgMax.style.zIndex = 3; rgMin.style.zIndex = 2; };
  rgEl.onpointerup    = () => { rgMin.style.zIndex = 2; rgMax.style.zIndex = 2; };

  rgReset.onclick = () => {
    if (!rgCtx) return;
    const { dataMin, dataMax } = rgCtx;
    rgMin.value = dataMin;  rgMax.value = dataMax;
    rgMinBox.value = dataMin; rgMaxBox.value = dataMax;
    updateRangeFill();
    // (intentionally not auto-applying; click Apply to commit)
  };

  rgClear.onclick = () => { delete analogsFilters[key]; saveAnalogsFilters(); updateFilterChips(); closeRangePopover(); renderAnalogsBody(); };
  rgApply.onclick = () => {
    analogsFilters[key] = {
      min: parseFloat(rgMin.value),
      max: parseFloat(rgMax.value),
      inverted: !!uiInverted,
      active: !!uiActive
    };
    saveAnalogsFilters();
    updateFilterChips();
    closeRangePopover();
    renderAnalogsBody(); // filtering effect comes in Chunk 3
  };
}

function closeRangePopover(){
  // detach ephemeral handlers so they don't accumulate between opens
  rgMin.oninput = null;
  rgMax.oninput = null;
  rgMinBox.oninput = null;
  rgMaxBox.oninput = null;
  try{ if (rgModeRegular) rgModeRegular.onclick = null; }catch(_){ }
  try{ if (rgModeInverted) rgModeInverted.onclick = null; }catch(_){ }
  try{ if (rgStateActive) rgStateActive.onclick = null; }catch(_){ }
  try{ if (rgStateInactive) rgStateInactive.onclick = null; }catch(_){ }
  rgMin.onpointerdown = null;
  rgMax.onpointerdown = null;
  rgEl.onpointerup = null;
  rgEl.style.display = 'none';
}

function effectiveRange(key){
  const f = analogsFilters[key];
  if (!f || f.min == null || f.max == null) return null;
  try{
    if (Object.prototype.hasOwnProperty.call(f, 'active') && !f.active) return null;
  }catch(_){ }
  // Clamp the saved range to current data bounds so filters still work across residues/sessions
  const bounds = getDataBoundsForKey(key);
  let lo = Math.min(f.min, f.max);
  let hi = Math.max(f.min, f.max);
  if (bounds) {
    lo = Math.max(bounds.min, lo);
    hi = Math.min(bounds.max, hi);
  }
  const inverted = !!(f && f.inverted);
  return (lo <= hi) ? { min: lo, max: hi, inverted } : null;
}

function rowPassesFilters(row){
  // AND logic across all active filters; skip "original" handling here (caller keeps it visible)
  for (const key of Object.keys(analogsFilters || {})) {
    const range = effectiveRange(key);
    if (!range) continue; // nothing to apply
    let v = (key === 'similarity') ? row.similarity : row[key];
    if (v == null) return false;
    const n = Number(v);
    if (!Number.isFinite(n)) return false;
    if (range.inverted){
      if (n >= range.min && n <= range.max) return false;
    } else {
      if (n < range.min || n > range.max) return false;
    }
  }
  return true;
}

function hasActiveFilters(){
  return Object.keys(analogsFilters || {}).some(k => {
    const f = analogsFilters[k];
    if (!f || f.min == null || f.max == null) return false;
    if (Object.prototype.hasOwnProperty.call(f, 'active')) return !!f.active;
    return true;
  });
}
function updateHitsCount(filteredLen){
  if (!analogsCount) return;
  if (hasActiveFilters()) analogsCount.textContent = `${filteredLen} of ${analogsTotal} hits`;
  else analogsCount.textContent = `${analogsTotal} total hits`;
}

function renderAnalogsBody() {
  const myToken = (++_analogsRenderToken);
  analogsTbody.innerHTML = '';

  // Copy rows and optionally peel off the original (pinned)
  const rows = analogsPageData.slice();
  let head = null;
  if (!analogsHideOriginal) head = rows.shift();

  // Apply filters (AND across columns) to non-original rows
  const filtered = rows.filter(rowPassesFilters);
  updateHitsCount(filtered.length);

  // Sort filtered copy
  const sorted = filtered.sort((a,b)=>{
    const key = analogsSort.key;
    let va = valueForSort(a, key);
    let vb = valueForSort(b, key);
    const na = Number(va), nb = Number(vb);
    let cmp = 0;
    if (Number.isFinite(na) && Number.isFinite(nb)) {
      cmp = (na < nb) ? -1 : (na > nb) ? 1 : 0;
    } else {
      va = (va ?? '').toString().toLowerCase();
      vb = (vb ?? '').toString().toLowerCase();
      cmp = va < vb ? -1 : va > vb ? 1 : 0;
    }
    return analogsSort.asc ? cmp : -cmp;
  });

  const display = analogsHideOriginal ? sorted : (head ? [head, ...sorted] : sorted);

  // Chunked DOM insertion to keep UI responsive (no lazy loading)
  const BATCH = 180;
  let i = 0;
  function buildRow(r, idx){
    if (!r) {
      // Defensive: skip falsy rows (e.g., if head is missing)
      return document.createDocumentFragment();
    }
    const tr = document.createElement('tr');
    if (r && r._original) tr.classList.add('original-row');
    for (const col of ANALOG_COLS){
      const td = document.createElement('td');
      // Do not force widths; let the table auto-fit
      if (col.numeric) td.classList.add('num');
      if (col.key === 'struct') {
        td.append(svgBoxSm(r.svg));
      } else if (col.key === 'boc' || col.key === 'fmoc') {
        if (col.key === 'boc') td.classList.add('col-boc');
        if (col.key === 'fmoc') td.classList.add('col-fmoc');
        td.append(stackLinks(r[col.key]));
      } else if (col.key === 'action') {
        td.append(selectButton(r));
      } else {
        // Wrap plain text cells so they stay single-line with gentle truncation when needed
        const span = document.createElement('span');
        span.className = 'nowrap-ellipsis';
        if (col.key === 'id') {
          span.textContent = r.id || '';
        } else if (col.key === 'similarity') {
          span.textContent = (r.similarity != null) ? r.similarity.toFixed(3) : '';
        } else {
          span.textContent = (r[col.key] != null) ? r[col.key] : '';
        }
        td.append(span);
      }
      tr.appendChild(td);
    }
    return tr;
  }
  function step(){
    if (myToken !== _analogsRenderToken) return; // superseded by a newer render
    const frag = document.createDocumentFragment();
    for (let k=0; k<BATCH && i<display.length; k++, i++){
      const r = display[i];
      frag.appendChild(buildRow(r, i));
    }
    analogsTbody.appendChild(frag);
    if (myToken !== _analogsRenderToken) return; // superseded mid-chunk
    if (i < display.length) requestAnimationFrame(step);
    else {
      if (analogsMode === 'library') {
        try { _libCacheBuilt = true; } catch(_) {}
      }
      // After body is ready, re-apply the sticky offset (header height may differ)
      updateAnalogsStickyOffset();
    }
  }
  requestAnimationFrame(step);
}

function valueForSort(r, key) {
  if (key === 'struct') return r.smiles || '';
  if (key === 'boc' || key === 'fmoc') {
    const arr = r[key] || [];
    return arr.map(x => x.code || '').join('|');
  }
  if (key in r) return r[key];
  return '';
}