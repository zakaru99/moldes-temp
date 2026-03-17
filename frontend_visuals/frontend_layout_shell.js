// MD_FILE_VERSION: 1.0.004 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


function applySidePaneHeaderActionsMode(kind){
  try{
    const sidePaneEl = document.getElementById('sidePane');
    const controlsEl = document.getElementById('sidePaneHeaderControls');
    if (!sidePaneEl || !controlsEl) return;
    const k = String(kind || '').toLowerCase();
    const groups = Array.from(controlsEl.querySelectorAll('.md-pane-header-actions'));
    let hasActiveGroup = false;
    groups.forEach(group => {
      try{
        const pane = String(group.getAttribute('data-pane-header') || '').toLowerCase();
        const active = !!pane && pane === k;
        group.classList.toggle('is-active', active);
        if (active) hasActiveGroup = true;
      }catch(_){ }
    });
    if (hasActiveGroup) sidePaneEl.setAttribute('data-header-actions', 'true');
    else sidePaneEl.removeAttribute('data-header-actions');
  }catch(_){ }
}

function updateSidePaneHeaderTitleSlotWidth(){
  try{
    const sidePaneEl = document.getElementById('sidePane');
    const titleEl = document.getElementById('sidePaneHeaderTitle');
    const headerEl = document.getElementById('sidePaneHeader');
    if (!sidePaneEl || !titleEl || !headerEl) return;
    const hasHeaderActions = String(sidePaneEl.getAttribute('data-header-actions') || '') === 'true';
    if (!hasHeaderActions){
      sidePaneEl.style.removeProperty('--sidepane-header-title-slot-width');
      return;
    }

    const text = String(titleEl.textContent || '').trim();
    if (!text){
      sidePaneEl.style.setProperty('--sidepane-header-title-slot-width', '148px');
      return;
    }

    const probe = document.createElement('span');
    const cs = window.getComputedStyle(titleEl);
    probe.textContent = text;
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.pointerEvents = 'none';
    probe.style.whiteSpace = 'nowrap';
    probe.style.font = cs.font;
    probe.style.fontWeight = cs.fontWeight;
    probe.style.fontSize = cs.fontSize;
    probe.style.fontFamily = cs.fontFamily;
    probe.style.letterSpacing = cs.letterSpacing;
    probe.style.lineHeight = cs.lineHeight;
    document.body.appendChild(probe);
    let slotWidth = Math.ceil(probe.getBoundingClientRect().width) + 18;
    probe.remove();

    const headerWidth = Math.max(0, headerEl.clientWidth || 0);
    const maxSlot = Math.max(120, Math.floor(headerWidth * 0.45));
    slotWidth = Math.min(slotWidth, maxSlot);
    slotWidth = Math.max(110, slotWidth);
    sidePaneEl.style.setProperty('--sidepane-header-title-slot-width', `${slotWidth}px`);
  }catch(_){ }
}

// Observe tab-strip height changes and keep #mainGrid sized correctly.
let _shellResizeObs = null;
let _shellLast = { tabsH: null, sidePaneW: null };
function installShellResizeObserver(){
  try{
    if (_shellResizeObs) return;
    if (typeof ResizeObserver === 'undefined') return;

    const tabsEl = document.getElementById('tabStrip');
    const sidePaneEl = document.getElementById('sidePane');
    if (!tabsEl && !sidePaneEl) return;

    // Seed last known sizes
    try{ _shellLast.tabsH = tabsEl.getBoundingClientRect().height; }catch(_){}
    try{ _shellLast.sidePaneW = sidePaneEl.getBoundingClientRect().width; }catch(_){}

    _shellResizeObs = new ResizeObserver((entries) => {
      try{
        let tabsChanged = false;
        let sidePaneChanged = false;
        for (const entry of entries){
          const t = entry && entry.target;
          if (!t) continue;
          if (t === tabsEl){
            const h = entry.contentRect ? entry.contentRect.height : t.getBoundingClientRect().height;
            if (_shellLast.tabsH == null || Math.abs(h - _shellLast.tabsH) > 0.5){
              _shellLast.tabsH = h;
              tabsChanged = true;
            }
          }else if (t === sidePaneEl){
            const w = entry.contentRect ? entry.contentRect.width : t.getBoundingClientRect().width;
            if (_shellLast.sidePaneW == null || Math.abs(w - _shellLast.sidePaneW) > 0.5){
              _shellLast.sidePaneW = w;
              sidePaneChanged = true;
            }
          }
        }
        if (tabsChanged) requestShellRelayout();
        if (sidePaneChanged) updateSidePaneHeaderTitleSlotWidth();
      }catch(_){ }
    });

    if (tabsEl) _shellResizeObs.observe(tabsEl);
    if (sidePaneEl) _shellResizeObs.observe(sidePaneEl);
  }catch(_){ }
}

// Install early (defer scripts run after DOM parse); keep layout stable without relying on window.resize.
try{ installShellResizeObserver(); }catch(_){ }

function setSidePaneSection(kind){
  try{
    const headerEl = document.getElementById('sidePaneHeaderTitle');
    const bodyEl = document.getElementById('sidePaneBody');
    if (!headerEl || !bodyEl) return;
    const k = String(kind||'').toLowerCase();
    try{
      const sidePaneEl = document.getElementById('sidePane');
      if (sidePaneEl) sidePaneEl.setAttribute('data-pane', k);
    }catch(_){ }
    let title = 'Tools';
		    if (k === 'compounds') title = 'Compounds';
		    else if (k === 'data') title = 'Add Molecules Data';
		    else if (k === 'pd') title = 'Peptide Designer Functions';
		    else if (k === 'filter') title = 'Filter';
		    else if (k === 'searchcompounds') title = 'Search Compounds';
		    else if (k === 'importtabs') title = 'Import Tabs';
		    else if (k === 'export') title = 'Data Export';
		    else if (k === 'about') title = 'About';
		    else if (k === 'settings') title = 'Settings';

    headerEl.textContent = title;
    applySidePaneHeaderActionsMode(k);
    updateSidePaneHeaderTitleSlotWidth();

    const sections = bodyEl.querySelectorAll('.side-pane-section');
    sections.forEach(sec => {
      try{
        const pane = String(sec.getAttribute('data-pane') || '').toLowerCase();
        sec.style.display = (pane === k) ? 'block' : 'none';
      }catch(_){}
    });
  }catch(_){ }
}
function sizeMainGrid(){
    const grid = document.getElementById('mainGrid');
    if (!grid) return;
  
    // Space left in the viewport under whatever sits above #mainGrid (header, tabs, margins)
    const rect = grid.getBoundingClientRect();
    const top = rect.top || 0;
    const h = Math.max(200, Math.floor(window.innerHeight - top));
    grid.style.height = h + 'px';
  }

window.addEventListener('load',  sizeMainGrid);
// Consolidated, rAF-coalesced resize handler to avoid thrash
let _resizeRaf = null;
function onResize(){
  if (_resizeRaf) return;
  _resizeRaf = requestAnimationFrame(() => {
    _resizeRaf = null;
    try{ sizeMainGrid(); }catch(_){ }
    try{ applyFrozenColumns(); }catch(_){ }
    try{ applyFrozenSticky(); }catch(_){ }
    try{ updateGridScrollbarGutter(); }catch(_){ }
    try{ scheduleSidePaneDefaultWidthAutofit(); }catch(_){ }
    try{ scheduleSideKetcherOverlayScrollbarAvoidance(); }catch(_){ }
    try{ updateSidePaneHeaderTitleSlotWidth(); }catch(_){ }
  });
}
window.addEventListener('resize', onResize);

// ---- Page zoom (Chromium/Edge/Opera) ----
// Set to 1 for no zoom; adjust (e.g. 0.8) if you want to start slightly zoomed out.
const PAGE_ZOOM = 1;

function applyPageZoom(){
  // CSS 'zoom' scales everything (fixed/sticky/modals included)
  document.body.style.zoom = String(PAGE_ZOOM);
}

// Apply once DOM is ready (covers cases before 'load')
if (document.readyState !== 'loading') applyPageZoom();
else document.addEventListener('DOMContentLoaded', applyPageZoom);

// Also ensure its applied after all assets load, and recompute sizes once post-zoom
window.addEventListener('load', async () => {
  applyPageZoom();
  sizeMainGrid();
  applyFrozenColumns();
  applyFrozenSticky();
  updateGridScrollbarGutter();
  try{
    try{ installSidePaneResizer(); }catch(_){ }
    try{ installResModeButtons(); }catch(_){ }
    try{ installStructRenderButtons(); }catch(_){ }

    const dockButtons = Array.from(document.querySelectorAll('#sideDock .dock-btn[data-pane]')) || [];
    let activeKind = 'compounds';
    function activateDock(kind){
      activeKind = kind || 'compounds';
      dockButtons.forEach(btn => {
        try{
          const k = String(btn.getAttribute('data-pane') || '').toLowerCase();
          if (k === activeKind) btn.classList.add('active');
          else btn.classList.remove('active');
        }catch(_){ }
      });
      setSidePaneSection(activeKind);
    }
    dockButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        try{
          const kind = String(btn.getAttribute('data-pane') || '').toLowerCase() || 'compounds';
          // If the pane is already open and the user clicked the active dock
          // button again, close the pane (keep the dock highlight).
          const isOpen = !!(document.body && document.body.classList.contains('sidepane-open'));
          if (isOpen && kind === activeKind){
            toggleSidePane(false);
            return;
          }
          activateDock(kind);
          toggleSidePane(true);
        }catch(_){ }
      });
    });
    if (dockButtons.length){
      activateDock('compounds');
    }
  }catch(_){ }
  // Initialize tabs after layout is ready
  if (!tabs.length){
    let initial = null;
    try{
      if (typeof createNewTabSnapshot === 'function'){
        initial = await createNewTabSnapshot('New Tab', { reason:'App startup' });
      }
    }catch(_){ initial = null; }
    if (!initial) initial = makeEmptyTabSnapshot('New Tab');
    tabs.push(initial);
    applyTabSnapshot(initial);
  }
  renderTabStrip();
});
