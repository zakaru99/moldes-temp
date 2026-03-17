// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ---- Tabs UI helpers ----
function getActiveTab(){
  return tabs.find(t => t.id === activeTabId) || null;
}

// Tab-strip UI animation state (view-only; does not affect tab data model).
let _tabStripPendingOpenId = null;
let _tabTitleMeasureEl = null;
let _tabTitleWidthCache = new Map();
let _tabTitleCacheFontSig = '';
let _tabStripNavInstalled = false;
let _tabStripSelectGuardInstalled = false;
let _tabRenameMenuEl = null;
let _tabRenameMenuTabId = null;
let _tabRenamePopoverEl = null;
let _tabRenamePopoverTabId = null;
let _tabRenameUiInstalled = false;

function _tabStripAnimDurationMs(){
  try{
    const el = tabStrip || document.documentElement;
    const v = getComputedStyle(el).getPropertyValue('--anim-duration');
    const n = parseFloat(v);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n * 1000);
  }catch(_){ }
  return 300;
}

function _tabStripVarPx(stripStyle, name, fallback){
  try{
    const raw = stripStyle ? stripStyle.getPropertyValue(name) : '';
    const n = parseFloat(String(raw || '').trim());
    if (Number.isFinite(n)) return n;
  }catch(_){ }
  return fallback;
}

function _ensureTabTitleMeasureEl(){
  try{
    if (_tabTitleMeasureEl && _tabTitleMeasureEl.isConnected) return _tabTitleMeasureEl;
    const host = tabStrip || document.body || document.documentElement;
    if (!host) return null;
    const el = document.createElement('span');
    el.className = 'tabtitle';
    el.setAttribute('aria-hidden', 'true');
    el.style.position = 'absolute';
    el.style.left = '-100000px';
    el.style.top = '-100000px';
    el.style.visibility = 'hidden';
    el.style.pointerEvents = 'none';
    el.style.whiteSpace = 'nowrap';
    el.style.width = 'max-content';
    el.style.maxWidth = 'none';
    el.style.overflow = 'visible';
    el.style.textOverflow = 'clip';
    el.style.flex = 'none';
    host.appendChild(el);
    _tabTitleMeasureEl = el;
    return _tabTitleMeasureEl;
  }catch(_){
    return null;
  }
}

function _tabTitleFontSig(measureEl){
  try{
    if (!measureEl) return '';
    const cs = getComputedStyle(measureEl);
    return [
      cs.fontFamily,
      cs.fontSize,
      cs.fontWeight,
      cs.fontStyle,
      cs.letterSpacing,
      cs.textTransform
    ].join('|');
  }catch(_){
    return '';
  }
}

function _tabTitleWidthPx(text){
  const key = String(text || '');
  try{
    const el = _ensureTabTitleMeasureEl();
    if (!el){
      return Math.max(0, key.length * 8);
    }

    const fontSig = _tabTitleFontSig(el);
    if (fontSig !== _tabTitleCacheFontSig){
      _tabTitleCacheFontSig = fontSig;
      _tabTitleWidthCache.clear();
    }

    const cached = _tabTitleWidthCache.get(key);
    if (Number.isFinite(cached) && cached > 0){
      return cached;
    }

    el.textContent = key;
    const measured = Number(el.getBoundingClientRect().width || 0);
    if (Number.isFinite(measured) && measured > 0){
      if (_tabTitleWidthCache.size >= 1024){
        _tabTitleWidthCache.clear();
      }
      _tabTitleWidthCache.set(key, measured);
      return measured;
    }
  }catch(_){ }
  return Math.max(0, key.length * 8);
}

function _tabDesiredWidthPx(tabName, stripStyle){
  const minW0 = _tabStripVarPx(stripStyle, '--tab-width-min', 200);
  const maxW0 = _tabStripVarPx(stripStyle, '--tab-width-max', 500);
  const minW = Math.max(1, Math.floor(minW0));
  const maxW = Math.max(minW, Math.floor(maxW0));

  const padX = _tabStripVarPx(stripStyle, '--tab-pad-x', 12);
  const fav = _tabStripVarPx(stripStyle, '--tab-favicon-size', 12);
  const favGap = _tabStripVarPx(stripStyle, '--tab-favicon-gap', 8);
  const closeW = _tabStripVarPx(stripStyle, '--tab-btn-size', 18);
  const closeGap = _tabStripVarPx(stripStyle, '--tab-close-gap', 4);

  const text = String(tabName || 'New Tab');
  const textW = _tabTitleWidthPx(text);

  // Reserve close-button space at all times so label width does not jump on hover.
  // Add a small safety margin to avoid sub-pixel measurement underestimation that
  // can truncate the last glyph even when a tab is below max width.
  const chromeW = (2 * padX) + fav + favGap + closeW + closeGap + 2;
  const textSafetyPx = 8;
  const target = Math.ceil(textW + chromeW + textSafetyPx);
  return Math.max(minW, Math.min(maxW, target));
}

function _tabStripMaxScrollLeft(){
  try{
    if (!tabStrip) return 0;
    return Math.max(0, (tabStrip.scrollWidth || 0) - (tabStrip.clientWidth || 0));
  }catch(_){
    return 0;
  }
}

function _tabStripClampScrollLeft(left){
  const n = Number(left);
  if (!Number.isFinite(n)) return 0;
  const max = _tabStripMaxScrollLeft();
  return Math.max(0, Math.min(max, Math.round(n)));
}

function _tabStripScrollStepPx(){
  try{
    if (!tabStrip) return 320;
    const w = Math.floor(tabStrip.clientWidth || 0);
    if (w > 0) return Math.max(140, Math.floor(w * 0.7));
  }catch(_){ }
  return 320;
}

function _clearDocumentSelection(){
  try{
    const sel = (typeof window.getSelection === 'function') ? window.getSelection() : null;
    if (!sel) return;
    if (typeof sel.removeAllRanges === 'function') sel.removeAllRanges();
  }catch(_){ }
}

function _isImportLockActive(){
  try{
    return !!(window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive());
  }catch(_){
    return false;
  }
}

function _showImportLockToast(){
  try{ window.showInfoToast('Import in progress. Please wait until it finishes.'); }catch(_){ }
}

function _tabRenameMenuVisible(){
  try{
    return !!(_tabRenameMenuEl && _tabRenameMenuEl.style.display !== 'none');
  }catch(_){
    return false;
  }
}

function _hideTabRenameMenu(){
  try{
    if (_tabRenameMenuEl) _tabRenameMenuEl.style.display = 'none';
  }catch(_){ }
  _tabRenameMenuTabId = null;
}

function _hideTabRenamePopover(){
  try{
    if (_tabRenamePopoverEl && _tabRenamePopoverEl.parentNode){
      _tabRenamePopoverEl.parentNode.removeChild(_tabRenamePopoverEl);
    }
  }catch(_){ }
  _tabRenamePopoverEl = null;
  _tabRenamePopoverTabId = null;
}

function _positionFixedPopupNear(el, x, y){
  if (!el) return;
  try{
    const vw = Math.max(0, window.innerWidth || document.documentElement.clientWidth || 0);
    const vh = Math.max(0, window.innerHeight || document.documentElement.clientHeight || 0);
    const gap = 8;
    const r = el.getBoundingClientRect();
    let nx = Math.round(Number(x) || 0);
    let ny = Math.round(Number(y) || 0);
    if (nx + r.width + gap > vw) nx = Math.max(gap, vw - r.width - gap);
    if (ny + r.height + gap > vh) ny = Math.max(gap, vh - r.height - gap);
    nx = Math.max(gap, nx);
    ny = Math.max(gap, ny);
    el.style.left = `${nx}px`;
    el.style.top = `${ny}px`;
  }catch(_){ }
}

function _commitTabRename(tabId, rawName){
  const id = Number(tabId);
  const tab = tabs.find(t => t && Number(t.id) === id) || null;
  if (!tab) return;
  const prevName = String(tab.name || 'New Tab');
  const typed = String(rawName || '').trim();
  // User requested: empty input keeps the current tab name.
  const nextName = typed ? typed : prevName;
  if (nextName === prevName) return;
  tab.name = nextName;
  try{
    if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
      window.MD_TABS_AUTOSAVE.markDirty(tab.id);
    }
  }catch(_){ }
  renderTabStrip();
}

function _openTabRenamePopoverById(tabId){
  const id = Number(tabId);
  if (!Number.isFinite(id) || id <= 0) return;
  const tab = tabs.find(t => t && Number(t.id) === id) || null;
  if (!tab) return;
  if (_isImportLockActive()){
    _showImportLockToast();
    return;
  }
  _hideTabRenameMenu();
  _hideTabRenamePopover();

  try{
    const pop = document.createElement('div');
    pop.className = 'md-tab-rename-popover';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Rename tab');

    const title = document.createElement('div');
    title.className = 'md-tab-rename-title';
    title.textContent = 'Rename tab';
    pop.appendChild(title);

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'md-tab-rename-input';
    input.value = String(tab.name || 'New Tab');
    input.setAttribute('aria-label', 'Tab name');
    pop.appendChild(input);

    const row = document.createElement('div');
    row.className = 'md-tab-rename-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'md-tab-rename-btn';
    cancelBtn.textContent = 'Cancel';
    row.appendChild(cancelBtn);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'md-tab-rename-btn primary';
    saveBtn.textContent = 'Save';
    row.appendChild(saveBtn);

    pop.appendChild(row);
    document.body.appendChild(pop);

    const close = () => {
      _hideTabRenamePopover();
    };
    const commit = () => {
      const value = input.value;
      close();
      _commitTabRename(id, value);
    };

    cancelBtn.addEventListener('click', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      close();
    });
    saveBtn.addEventListener('click', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      commit();
    });
    input.addEventListener('keydown', (ev) => {
      try{
        if (ev.key === 'Escape'){
          ev.preventDefault();
          ev.stopPropagation();
          close();
          return;
        }
        if (ev.key === 'Enter'){
          ev.preventDefault();
          ev.stopPropagation();
          commit();
        }
      }catch(_){ }
    });

    _tabRenamePopoverEl = pop;
    _tabRenamePopoverTabId = id;

    let px = Math.floor((window.innerWidth || 0) * 0.5);
    let py = Math.floor((window.innerHeight || 0) * 0.5);
    try{
      const sel = '.tab-wrapper[data-tab-id=\"' + String(id) + '\"]';
      const anchor = tabStrip ? tabStrip.querySelector(sel) : null;
      if (anchor){
        const ar = anchor.getBoundingClientRect();
        px = Math.floor(ar.left + (ar.width * 0.5) - 130);
        py = Math.floor(ar.bottom + 8);
      }
    }catch(_){ }
    _positionFixedPopupNear(pop, px, py);

    try{
      input.focus({ preventScroll: true });
      input.select();
    }catch(_){ }
  }catch(_){ }
}

function _ensureTabRenameMenuEl(){
  try{
    if (_tabRenameMenuEl && _tabRenameMenuEl.isConnected) return _tabRenameMenuEl;
    const menu = document.createElement('div');
    menu.className = 'md-menu';
    menu.id = 'tabRenameMenu';
    menu.style.display = 'none';
    menu.setAttribute('role', 'menu');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Rename the tab';
    btn.setAttribute('role', 'menuitem');
    btn.addEventListener('click', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      const id = _tabRenameMenuTabId;
      _hideTabRenameMenu();
      _openTabRenamePopoverById(id);
    });
    menu.appendChild(btn);
    document.body.appendChild(menu);
    _tabRenameMenuEl = menu;
    return _tabRenameMenuEl;
  }catch(_){
    return null;
  }
}

function _showTabRenameMenu(tabId, x, y){
  const id = Number(tabId);
  if (!Number.isFinite(id) || id <= 0) return;
  if (_isImportLockActive()){
    _showImportLockToast();
    return;
  }
  const menu = _ensureTabRenameMenuEl();
  if (!menu) return;
  _hideTabRenamePopover();
  _tabRenameMenuTabId = id;
  menu.style.display = 'block';
  _positionFixedPopupNear(menu, x, y);
}

function _installTabRenameUi(){
  try{
    if (_tabRenameUiInstalled) return;
    _ensureTabRenameMenuEl();
    document.addEventListener('mousedown', (ev) => {
      try{
        const t = ev && ev.target;
        const inMenu = !!(_tabRenameMenuEl && t && _tabRenameMenuEl.contains(t));
        const inPopover = !!(_tabRenamePopoverEl && t && _tabRenamePopoverEl.contains(t));
        if (!inMenu) _hideTabRenameMenu();
        if (!inPopover && !_tabRenameMenuVisible()) _hideTabRenamePopover();
      }catch(_){ }
    }, true);
    document.addEventListener('keydown', (ev) => {
      try{
        if (!ev || ev.key !== 'Escape') return;
        _hideTabRenameMenu();
        _hideTabRenamePopover();
      }catch(_){ }
    }, true);
    window.addEventListener('resize', () => {
      _hideTabRenameMenu();
      _hideTabRenamePopover();
    });
    if (tabStrip){
      tabStrip.addEventListener('scroll', () => {
        _hideTabRenameMenu();
      }, { passive: true });
    }
    _tabRenameUiInstalled = true;
  }catch(_){ }
}

function _updateTabStripNavState(){
  try{
    if (!tabStripNavLeft || !tabStripNavRight || !tabStrip) return;
    const max = _tabStripMaxScrollLeft();
    const left = Number(tabStrip.scrollLeft) || 0;
    const hasOverflow = max > 1;
    try{
      if (tabStripNav) tabStripNav.classList.toggle('is-overflowing', hasOverflow);
    }catch(_){ }
    tabStripNavLeft.disabled = !hasOverflow || left <= 1;
    tabStripNavRight.disabled = !hasOverflow || left >= (max - 1);
  }catch(_){ }
}

function _installTabStripSelectionGuard(){
  try{
    if (_tabStripSelectGuardInstalled) return;
    if (!tabStripShell) return;

    // Prevent browser text selection on rapid multi-clicks in the tab-strip shell
    // (especially empty strip area and nav arrows), which can select header text below.
    tabStripShell.addEventListener('selectstart', (ev) => {
      try{ ev.preventDefault(); }catch(_){ }
      _clearDocumentSelection();
    }, true);

    tabStripShell.addEventListener('mousedown', (ev) => {
      try{
        if (!ev || ev.button !== 0) return;
        const t = ev.target;
        const hasClosest = !!(t && typeof t.closest === 'function');
        const inTabWrapper = hasClosest ? !!t.closest('.tab-wrapper') : false;
        const inAddBtn = hasClosest ? !!t.closest('.add-btn') : false;
        if (inTabWrapper || inAddBtn){
          // Keep tab click/drag behavior intact; just clear stale selection ranges.
          _clearDocumentSelection();
          return;
        }
        try{ ev.preventDefault(); }catch(_){ }
        _clearDocumentSelection();
      }catch(_){ }
    }, true);

    _tabStripSelectGuardInstalled = true;
  }catch(_){ }
}

function _ensureActiveTabVisible(opts){
  try{
    if (!tabStrip) return;
    const active = tabStrip.querySelector('.tab-wrapper.active');
    if (!active) return;
    const sr = tabStrip.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
    const pad = 8;
    let next = Number(tabStrip.scrollLeft) || 0;
    if (ar.left < (sr.left + pad)){
      next += (ar.left - (sr.left + pad));
    } else if (ar.right > (sr.right - pad)){
      next += (ar.right - (sr.right - pad));
    } else {
      return;
    }
    next = _tabStripClampScrollLeft(next);
    const behavior = (opts && opts.behavior) ? String(opts.behavior) : 'auto';
    try{
      tabStrip.scrollTo({ left: next, behavior });
    }catch(_){
      tabStrip.scrollLeft = next;
    }
  }catch(_){ }
}

function _installTabStripNavControls(){
  try{
    if (_tabStripNavInstalled) return;
    if (!tabStrip || !tabStripNavLeft || !tabStripNavRight) return;
    const scrollByDir = (dir) => {
      try{
        const delta = Math.max(1, _tabStripScrollStepPx()) * dir;
        try{
          tabStrip.scrollBy({ left: delta, behavior: 'smooth' });
        }catch(_){
          tabStrip.scrollLeft = _tabStripClampScrollLeft((tabStrip.scrollLeft || 0) + delta);
        }
      }catch(_){ }
      requestAnimationFrame(_updateTabStripNavState);
    };
    tabStripNavLeft.addEventListener('click', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      _clearDocumentSelection();
      scrollByDir(-1);
    });
    tabStripNavRight.addEventListener('click', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      _clearDocumentSelection();
      scrollByDir(1);
    });
    tabStrip.addEventListener('scroll', _updateTabStripNavState, { passive: true });
    window.addEventListener('resize', _updateTabStripNavState);
    _tabStripNavInstalled = true;
    _updateTabStripNavState();
  }catch(_){ }
}

// Worksheet tabs UI (new design; based on new_tab_code.html). This is view-only:
// tab data processing, switching, rename prompts, and DnD logic remain unchanged.
function renderTabStrip(){
  if (!tabStrip) return;
  const prevScrollLeft = _tabStripClampScrollLeft(tabStrip.scrollLeft || 0);
  try{ _installTabRenameUi(); }catch(_){ }
  _hideTabRenameMenu();
  _hideTabRenamePopover();
  try{ _installTabStripSelectionGuard(); }catch(_){ }
  try{ _installTabStripNavControls(); }catch(_){ }
  try{ tabStrip.classList.add('tab-bar'); }catch(_){ }
  tabStrip.innerHTML = '';
  const stripStyle = getComputedStyle(tabStrip);
  const frag = document.createDocumentFragment();

  tabs.forEach(tab => {
    const wrapper = document.createElement('div');
    wrapper.className = 'tab-wrapper';
    if (tab.id === activeTabId) wrapper.classList.add('active');
    if (_tabStripPendingOpenId === tab.id) wrapper.classList.add('closed'); // open animation
    wrapper.dataset.tabId = String(tab.id);
    try{
      wrapper.setAttribute('role', 'tab');
      wrapper.setAttribute('aria-selected', tab.id === activeTabId ? 'true' : 'false');
    }catch(_){ }

    const tabEl = document.createElement('div');
    tabEl.className = 'tab';

    const shape = document.createElement('div');
    shape.className = 'tab-shape';
    tabEl.appendChild(shape);

    const favicon = document.createElement('div');
    favicon.className = 'favicon';
    tabEl.appendChild(favicon);

    const title = document.createElement('span');
    title.className = 'tabtitle';
    const tabName = tab.name || 'New Tab';
    title.textContent = tabName;
    tabEl.appendChild(title);

    const closeBtn = document.createElement('div');
    closeBtn.className = 'close-btn';
    closeBtn.title = 'Close tab';
    closeBtn.innerHTML = '<svg viewBox="0 0 10 10"><path d="M1 1L9 9M9 1L1 9"/></svg>';
    closeBtn.onclick = (ev) => {
      ev.stopPropagation();
      try{
        if (window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive()){
          try{ window.showInfoToast('Import in progress. Please wait until it finishes.'); }catch(_){ }
          return;
        }
      }catch(_){ }
      try{
        if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.flush === 'function'){
          void window.MD_TABS_AUTOSAVE.flush(tab.id);
        }
      }catch(_){ }
      try{ wrapper.classList.add('closed'); }catch(_){ }
      setTimeout(() => { void closeTab(tab.id); }, _tabStripAnimDurationMs());
    };
    tabEl.appendChild(closeBtn);

    try{
      const tabW = _tabDesiredWidthPx(tabName, stripStyle);
      wrapper.style.setProperty('--tab-item-w', `${tabW}px`);
    }catch(_){ }

    wrapper.appendChild(tabEl);

    wrapper.onclick = () => {
      _hideTabRenameMenu();
      _hideTabRenamePopover();
      try{
        if (window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive()){
          try{ window.showInfoToast('Import in progress. Please wait until it finishes.'); }catch(_){ }
          return;
        }
      }catch(_){ }
      if (tab.id === activeTabId) return;
      const current = getActiveTab();
      if (current) snapshotActiveTab(current);
      applyTabSnapshot(tab);
      render();
      renderTabStrip();
    };

    // Left-button double-click rename is disabled by request.
    wrapper.ondblclick = (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
    };
    wrapper.addEventListener('contextmenu', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      _showTabRenameMenu(tab.id, ev.clientX, ev.clientY);
    });

    // Drag & drop reorder
    wrapper.draggable = true;
    wrapper.addEventListener('dragstart', (ev) => {
      try{
        if (window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive()){
          try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
          return;
        }
      }catch(_){ }
      ev.dataTransfer?.setData('text/plain', String(tab.id));
      ev.dataTransfer?.setDragImage(wrapper, 40, 12);
    });
    wrapper.addEventListener('dragover', (ev) => {
      ev.preventDefault();
    });
    wrapper.addEventListener('drop', (ev) => {
      ev.preventDefault();
      try{
        if (window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive()){
          try{ window.showInfoToast('Import in progress. Please wait until it finishes.'); }catch(_){ }
          return;
        }
      }catch(_){ }
      const fromId = Number(ev.dataTransfer?.getData('text/plain') || '');
      if (!fromId || fromId === tab.id) return;
      moveTab(fromId, tab.id);
    });

    frag.appendChild(wrapper);
  });

  // Plus button for new tab
  const addBtn = document.createElement('div');
  addBtn.className = 'add-btn';
  addBtn.title = 'New tab';
  addBtn.innerHTML = '<svg viewBox="0 0 10 10"><path d="M5 1V9M1 5H9"/></svg>';
  addBtn.onclick = async () => {
    try{
      if (window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive()){
        try{ window.showInfoToast('Import in progress. Please wait until it finishes.'); }catch(_){ }
        return;
      }
    }catch(_){ }
    const current = getActiveTab();
    if (current) snapshotActiveTab(current);
    let tab = null;
    try{
      if (typeof createNewTabSnapshot === 'function'){
        tab = await createNewTabSnapshot('New Tab', { reason:'New tab button' });
      }
    }catch(_){ tab = null; }
    if (!tab) tab = makeEmptyTabSnapshot('New Tab');
    tabs.push(tab);
    applyTabSnapshot(tab);
    _tabStripPendingOpenId = tab.id;
    render();
    renderTabStrip();
  };
  frag.appendChild(addBtn);

  tabStrip.appendChild(frag);
  try{
    tabStrip.scrollLeft = _tabStripClampScrollLeft(prevScrollLeft);
  }catch(_){ }
  try{ _ensureActiveTabVisible({ behavior: 'auto' }); }catch(_){ }
  try{ _updateTabStripNavState(); }catch(_){ }

  // Animate newly-added tab open (sliding-door effect from new_tab_code.html).
  if (_tabStripPendingOpenId != null){
    const id = _tabStripPendingOpenId;
    _tabStripPendingOpenId = null;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        try{
          const sel = '.tab-wrapper[data-tab-id=\"' + String(id) + '\"]';
          const elNew = tabStrip.querySelector(sel);
          if (elNew) elNew.classList.remove('closed');
          _ensureActiveTabVisible({ behavior: 'smooth' });
          _updateTabStripNavState();
        }catch(_){ }
      });
    });
  }
}

async function closeTab(id){
  const idx = tabs.findIndex(t => t.id === id);
  if (idx < 0) return;
  // Cancel any in-flight operations (annotate, import re-annotate, etc.) bound to this tab
  _cancelOpsForTab(id);
  tabs.splice(idx, 1);
  if (!tabs.length){
    let tab = null;
    try{
      if (typeof createNewTabSnapshot === 'function'){
        tab = await createNewTabSnapshot('New Tab', { reason:'Close last tab fallback' });
      }
    }catch(_){ tab = null; }
    if (!tab) tab = makeEmptyTabSnapshot('New Tab');
    tabs.push(tab);
    applyTabSnapshot(tab);
  } else {
    const nextIdx = Math.min(idx, tabs.length - 1);
    const tab = tabs[nextIdx];
    applyTabSnapshot(tab);
  }
  render();
  renderTabStrip();
}

function moveTab(fromId, toId){
  if (fromId === toId) return;
  const fromIdx = tabs.findIndex(t => t.id === fromId);
  const toIdx   = tabs.findIndex(t => t.id === toId);
  if (fromIdx < 0 || toIdx < 0) return;
  const [tab] = tabs.splice(fromIdx, 1);
  tabs.splice(toIdx, 0, tab);
  renderTabStrip();
}

/** Build the table header row based on residues, staples, custom columns, and frozen state. */
function setColumns(maxPos, maxStaples){
  // Remember which column is currently sorted (by key) before we rebuild
  let prevSortKey = null;
  try{
    const prevThs = Array.from(thead.children);
    const prev = prevThs[sortSpec.index];
    if (prev && prev.dataset && prev.dataset.key){
      prevSortKey = String(prev.dataset.key);
    }
  }catch(_){}

  thead.innerHTML = "";
  // Ensure a comfortable default width for the Structure column that can
  // fully host thumbnails. Respect any user- or tab-saved width.
  try{
    const colWidths = ensureColWidthMap();
    const existing = Number(colWidths['structure']);
    if (!Number.isFinite(existing) || existing <= 0){
      const minStruct = getResidueStructMinWidth();
      if (Number.isFinite(minStruct) && minStruct > 0){
        colWidths['structure'] = minStruct;
      }
    }
  }catch(_){}
  const cols = [];
  const descs = getVisualColumnDescriptors(maxPos, maxStaples);

  descs.forEach(desc => {
    let h = null;
    switch (desc.kind){
      case 'sel': {
        // Master checkbox (always frozen; no context menu, no sort)
        h = th("");
        h.classList.add('col-sel');
        h.dataset.key = 'sel';
        const master = document.createElement('input');
        master.type = 'checkbox';
         master.title = 'Select all';
         master.checked = !!state.masterOn;
         master.onchange = ()=>{
           const v = master.checked;
           // Hidden rows (filters) should behave like they don't exist: select only visible rows.
           state.masterOn = !!v;
           try{
             const ordered = (typeof computeDisplayOrderRows === 'function') ? computeDisplayOrderRows() : null;
             const vis = Array.isArray(ordered) ? ordered : (state.rows || []);
             const visSet = new Set(vis);
             // Clear any hidden selections first.
             try{ (state.rows || []).forEach(r => { if (r) r._sel = false; }); }catch(_){ }
             // Apply selection only to visible rows.
             vis.forEach(r => { if (r && visSet.has(r)) r._sel = !!v; });
             state.masterOn = !!(v && vis.length);
           }catch(_){
             state.rows.forEach(r => r._sel = v);
             state.masterOn = !!v;
           }
           // Avoid full grid re-render on select-all to prevent scroll position jumps.
           try{
             const trs = Array.from(tbody.querySelectorAll('tr.md-row'));
             trs.forEach(tr => {
               try{
                 const cb = tr.querySelector('td.col-sel input[type="checkbox"]');
                 if (cb) cb.checked = !!v;
                 tr.classList.toggle('sel-row', !!v);
               }catch(_){ }
             });
           }catch(_){ }
           try{ if (typeof applyMasterHeaderHighlight === 'function') applyMasterHeaderHighlight(); }catch(_){ }
         };
        h.append(master);
        break;
      }
      case 'structure': {
        h = th("Structure");
        h.classList.add('col-struct');
        h.dataset.key = 'structure';
        break;
      }
      case 'id:virtual': {
        h = th("Virtual ID");
        h.classList.add('col-id');
        h.dataset.key = 'id:virtual';
        break;
      }
      case 'meta': {
        const colMeta = (Array.isArray(state.customCols) && state.customCols[desc.j]) || { name:'', key: desc.key };
        let label = (colMeta && colMeta.name != null) ? String(colMeta.name) : '';
        try{
          const k = (colMeta && colMeta.key != null) ? String(colMeta.key) : String(desc.key || '');
          if (k === 'id:structure_id'){
            label = state.structIdLotView ? 'Structure ID (lot view)' : 'Structure ID';
          } else if (/^assay:/.test(k || '')){
            const lv = !!(colMeta && colMeta.lotView);
            if (lv){
              label = (label || String(k)) + ' (lot view)';
            }
          } else if ((/^(id:|reg:)/.test(k || '')) && k !== 'id:smiles'){
            const lv = !!(colMeta && colMeta.lotView);
            if (lv){
              label = (label || String(k)) + ' (lot view)';
            }
          }
        }catch(_){ }
        h = th(label);
        h.classList.add('col-meta');
        h.dataset.key = colMeta.key || desc.key;
        // Style: Structure ID should use the fixed-column look.
        try{
          if ((h.dataset.key || '') === 'id:structure_id'){
            h.classList.remove('col-meta');
            h.classList.add('col-id');
          }
        }catch(_){ }
        break;
      }
      case 'ncap': {
        h = th('N-Term Cap');
        h.classList.add('col-cap');
        h.dataset.key = 'ncap';
        break;
      }
      case 'ccap': {
        h = th('C-Term Cap');
        h.classList.add('col-cap');
        h.dataset.key = 'ccap';
        break;
      }
      case 'res': {
        h = th(String(desc.pos));
        h.classList.add('col-res');
        h.dataset.key = 'res:' + String(desc.pos);
        break;
      }
      case 'staple': {
        h = th('Staple-' + String(desc.idx));
        h.classList.add('col-stp');
        h.dataset.key = 'staple:' + String(desc.idx);
        break;
      }
      default:
        break;
    }
    if (!h) return;

    const idx = cols.length;
    // All columns except the selection checkbox participate in sorting
    if (desc.kind !== 'sel'){
      try{ attachColDragHandle(h); }catch(_){ }
      h.addEventListener('dblclick', (ev) => {
        // Ignore clicks that originate from interactive header affordances.
        try{
          const t = ev && ev.target;
          if (t && t.closest && (t.closest('.col-resize-handle') || t.closest('.col-drag-handle'))){
            ev.preventDefault();
            ev.stopPropagation();
            return;
          }
        }catch(_){ }
        try{
          if (colDragState && colDragState.active){
            ev.preventDefault();
            ev.stopPropagation();
            return;
          }
        }catch(_){ }
        try{
          const now = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') ? performance.now() : Date.now();
          if (Number.isFinite(_colDragSuppressClickUntil) && now < _colDragSuppressClickUntil){
            ev.preventDefault();
            ev.stopPropagation();
            return;
          }
        }catch(_){ }
        let ci = null;
        try{
          const n = Number(h.dataset && h.dataset.ci);
          if (Number.isInteger(n)) ci = n;
        }catch(_){ ci = null; }
        setSort((ci != null) ? ci : idx);
      });
      h.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        openColHdrMenu(ev.clientX, ev.clientY, h.dataset.key);
      });
    }
    cols.push(h);
  });

  thead.append(...cols);

  const allTh = Array.from(thead.children);

  // Update sortSpec.index to track the same key after reorder
  try{
    const wantedKey = prevSortKey || sortSpec.key;
    if (wantedKey){
      const newIdx = allTh.findIndex(th => th && th.dataset && th.dataset.key === wantedKey);
      if (newIdx >= 0){
        sortSpec.index = newIdx;
        sortSpec.key = String(wantedKey);
      } else {
        // Key no longer exists (e.g., legacy Virtual ID column). Clear sorting to avoid a stale marker.
        sortSpec.index = null;
        sortSpec.key = null;
      }
    }
  }catch(_){}

  // apply current sort marker
  allTh.forEach((el,i)=>{
    el.classList.remove('sort-asc','sort-desc');
    if (i === sortSpec.index) el.classList.add(sortSpec.asc?'sort-asc':'sort-desc');
  });
  // ARIA: reflect current sort for assistive tech
  allTh.forEach((el,i)=>{
    const stateSort = (i === sortSpec.index) ? (sortSpec.asc ? 'ascending' : 'descending') : 'none';
    try{ el.setAttribute('aria-sort', stateSort); }catch(_){ }
  });

  // Assign column indices to headers for selection logic
  allTh.forEach((el,i)=>{ el.dataset.ci = String(i); });

  // Initialize per-column widths and Excel-like resizers for the main grid
  initColumnSizing();

  // Header right-side spacer: extend header visuals to the viewport edge when the table is narrow.
  try{ syncMainGridHeaderSpacer(); }catch(_){ }

  // Apply header highlight if master checkbox is active
  applyMasterHeaderHighlight();
}