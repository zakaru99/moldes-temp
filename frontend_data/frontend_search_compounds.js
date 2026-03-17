// MD_FILE_VERSION: 1.0.004 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// Search Compounds pane (UI + workflow)
(function(){
  const cardsHost = document.getElementById('searchCompoundsCards');
  const btnDock = document.getElementById('btnSearchCompoundsDock');
  const btnAdd = document.getElementById('btnSearchCompoundsAdd');
  const btnActivateAll = document.getElementById('btnSearchCompoundsActivateAll');
  const btnDeactivateAll = document.getElementById('btnSearchCompoundsDeactivateAll');
  const btnDeleteAll = document.getElementById('btnSearchCompoundsDeleteAll');
  const btnInitiate = document.getElementById('btnSearchCompoundsInitiate');
  const addMenu = document.getElementById('searchCompoundsFilterSelection');

  const btnRefreshCache = document.getElementById('btnRefreshCompoundsDatabaseFilters');
  const refreshStatusBox = document.getElementById('compoundsFiltersRefreshStatus');
  const refreshStatusMeta = document.getElementById('compoundsFiltersRefreshStatusMeta');
  const refreshErrEl = document.getElementById('compoundsFiltersRefreshError');

  if (!cardsHost || !btnAdd || !btnActivateAll || !btnDeactivateAll || !btnDeleteAll || !btnInitiate || !addMenu){
    return;
  }

  const SEARCH_FILTER_DEFS = Object.freeze([
    { key: 'structure', label: 'Structure', cardName: 'Structure', type: 'structure' },
    { key: 'stereo_category', label: 'Stereo Category', cardName: 'Stereo Category', type: 'text' },
    { key: 'registered_by', label: 'Registered By', cardName: 'Registered By', type: 'text' },
    { key: 'supplier', label: 'Supplier', cardName: 'Supplier', type: 'text' },
    { key: 'project', label: 'Project', cardName: 'Project', type: 'text' },
    { key: 'project_id', label: 'Project ID', cardName: 'Project ID', type: 'text' },
    { key: 'project_distribution_code', label: 'Project Distribution Code', cardName: 'Project Distribution Code', type: 'text' },
    { key: 'assays', label: 'Assays', cardName: 'Assays', type: 'text' },
  ]);

  const FILTER_DEF_BY_KEY = (() => {
    const m = new Map();
    SEARCH_FILTER_DEFS.forEach(def => m.set(def.key, def));
    return m;
  })();

  let _searchFilterMenuOpen = false;
  let _structMenu = null;
  let _structMenuCtx = null;

  let _catalog = null;
  let _catalogPromise = null;
  let _refreshPollTimer = null;
  let _refreshLastRunning = false;
  let _refreshLastDoneMs = 0;

  function _hasDbAccess(){
    try{
      if (window.MD_AUTH && typeof window.MD_AUTH.hasDbAccess === 'function'){
        return !!window.MD_AUTH.hasDbAccess();
      }
      const st = window.MD_AUTH_STATE || null;
      return !!(st && st.db_access);
    }catch(_){
      return false;
    }
  }

  function _toast(msg){
    try{
      if (typeof window.showInfoToast === 'function') window.showInfoToast(String(msg || ''));
    }catch(_){ }
  }

  function _error(title, text){
    try{
      if (typeof showErrorModal === 'function') showErrorModal(String(title || 'Error'), String(text || ''));
      else _toast(String(text || title || 'Error'));
    }catch(_){
      _toast(String(text || title || 'Error'));
    }
  }

  function _trim(v){
    return (v == null) ? '' : String(v).trim();
  }

  const _SEARCH_RESULT_INVALID_SIDS = new Set(['s', 'na', 'n/a', 'null', 'none', 'undefined']);
  function _isValidSearchResultStructureId(raw){
    const sid = _trim(raw);
    if (!sid) return false;
    if (sid.length <= 1) return false;
    if (_SEARCH_RESULT_INVALID_SIDS.has(sid.toLowerCase())) return false;
    return true;
  }

  function _splitIdTokens(v){
    const s = _trim(v);
    if (!s) return [];
    return s.split(/[\s,;]+/).map(x => _trim(x)).filter(Boolean);
  }

  function _markTabDirty(tabId){
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
        window.MD_TABS_AUTOSAVE.markDirty(Number(tabId));
      }
    }catch(_){ }
  }

  function _bumpRowsEpoch(tabId){
    try{
      if (typeof bumpRowsEpochForTabId === 'function') return bumpRowsEpochForTabId(Number(tabId));
      if (typeof bumpRowsEpoch === 'function') return bumpRowsEpoch();
    }catch(_){ }
    return null;
  }

  function _ensureSearchState(){
    try{ if (!Array.isArray(state.compoundSearchFilters)) state.compoundSearchFilters = []; }catch(_){ state.compoundSearchFilters = []; }
    try{ if (!Number.isInteger(state._compoundSearchFilterSeq)) state._compoundSearchFilterSeq = 0; }catch(_){ state._compoundSearchFilterSeq = 0; }
  }

  function _nextSearchFilterId(){
    _ensureSearchState();
    state._compoundSearchFilterSeq = ((state._compoundSearchFilterSeq || 0) + 1) >>> 0;
    return state._compoundSearchFilterSeq;
  }

  function _getSearchFilters(){
    _ensureSearchState();
    return state.compoundSearchFilters || [];
  }

  function _findSearchFilterByKey(key){
    const k = _trim(key);
    if (!k) return null;
    return _getSearchFilters().find(f => f && _trim(f.key) === k) || null;
  }

  function _sanitizeTextFilterValues(values){
    const out = [];
    const seen = new Set();
    const arr = Array.isArray(values) ? values : [];
    for (const raw of arr){
      const v = _trim(raw);
      if (!v) continue;
      if (seen.has(v)) continue;
      seen.add(v);
      out.push(v);
    }
    return out;
  }

  function _normalizeSearchFilterCard(f){
    if (!f || typeof f !== 'object') return null;
    const key = _trim(f.key);
    const def = FILTER_DEF_BY_KEY.get(key);
    if (!def) return null;

    const type = (def.type === 'structure') ? 'structure' : 'text';
    const out = {
      id: Number.isInteger(f.id) ? f.id : _nextSearchFilterId(),
      type,
      key,
      name: _trim(f.name) || def.cardName,
      active: !!f.active,
      inverted: !!f.inverted,
      join: (_trim(f.join).toLowerCase() === 'or') ? 'or' : 'and',
    };

    if (type === 'structure'){
      const arr = Array.isArray(f.items) ? f.items : [];
      let seq = 0;
      const items = [];
      for (const it of arr){
        const smi = _trim(it && it.smiles);
        if (!smi) continue;
        const id = Number.isInteger(it && it.id) ? Number(it.id) : (++seq);
        seq = Math.max(seq, id);
        items.push({
          id,
          smiles: smi,
          svg: _trim(it && it.svg),
          wide: !!(it && it.wide),
          _thumbInFlight: false,
        });
      }
      out.items = items;
      out._itemSeq = Math.max(seq, Number.isInteger(f._itemSeq) ? f._itemSeq : 0);
      out.match = (_trim(f.match).toLowerCase() === 'exact') ? 'exact' : 'substructure';
      out.uiHeightPx = Math.max(130, Math.floor(Number(f.uiHeightPx) || 130));
      out.uiScrollTop = Math.max(0, Math.floor(Number(f.uiScrollTop) || 0));
    } else {
      out.values = _sanitizeTextFilterValues(f.values);
      out.uiQuery = _trim(f.uiQuery || '');
      out.uiHeightPx = Math.max(200, Math.floor(Number(f.uiHeightPx) || 200));
    }
    return out;
  }

  function _normalizeAllSearchFilters(){
    _ensureSearchState();
    const src = Array.isArray(state.compoundSearchFilters) ? state.compoundSearchFilters : [];
    const out = [];
    const seen = new Set();
    for (const raw of src){
      const f = _normalizeSearchFilterCard(raw);
      if (!f) continue;
      if (seen.has(f.key)) continue;
      seen.add(f.key);
      out.push(f);
    }
    state.compoundSearchFilters = out;
  }

  function _sortTextValuesAtoZ(values){
    const arr = Array.isArray(values) ? values.slice() : [];
    arr.sort((a, b) => {
      const al = String(a || '').toLowerCase();
      const bl = String(b || '').toLowerCase();
      if (al < bl) return -1;
      if (al > bl) return 1;
      const as = String(a || '');
      const bs = String(b || '');
      if (as < bs) return -1;
      if (as > bs) return 1;
      return 0;
    });
    return arr;
  }

  function _catalogFilterValues(key){
    const cat = (_catalog && typeof _catalog === 'object') ? _catalog : null;
    const filters = cat && typeof cat.filters === 'object' ? cat.filters : null;
    if (!filters) return [];

    if (key === 'assays'){
      const arr = Array.isArray(filters.assays) ? filters.assays : [];
      const out = [];
      const seen = new Set();
      for (const rec of arr){
        const label = _trim(rec && rec.label);
        if (!label) continue;
        if (seen.has(label)) continue;
        seen.add(label);
        out.push(label);
      }
      return _sortTextValuesAtoZ(out);
    }

    const vals = Array.isArray(filters[key]) ? filters[key] : [];
    return _sortTextValuesAtoZ(_sanitizeTextFilterValues(vals));
  }

  async function _reloadCatalog(force){
    if (!_hasDbAccess()){
      _catalog = null;
      return null;
    }
    if (!force && _catalog) return _catalog;
    if (_catalogPromise) return _catalogPromise;

    _catalogPromise = (async () => {
      const r = await fetch(API + '/search_compounds/filters/catalog', {
        method: 'GET',
        cache: 'no-store',
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j || !j.ok){
        const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
        throw new Error(msg || 'Failed to load compounds search catalog');
      }
      const cat = (j && j.catalog && typeof j.catalog === 'object') ? j.catalog : null;
      if (!cat) throw new Error('Catalog payload is missing');
      _catalog = cat;
      return cat;
    })();

    try{
      const cat = await _catalogPromise;
      return cat;
    }finally{
      _catalogPromise = null;
    }
  }

  function _ensureStructMenu(){
    if (_structMenu && _structMenu.parentNode) return _structMenu;
    const m = document.createElement('div');
    m.id = 'mdSearchStructFilterMenu';
    m.className = 'md-menu';
    m.style.display = 'none';
    m.innerHTML = '' +
      '<button type="button" data-act="edit">Edit Structure Filter</button>' +
      '<button type="button" data-act="delete" class="md-menu-danger">Delete Structure Filter</button>';
    document.body.appendChild(m);

    m.addEventListener('click', (ev) => {
      const btn = ev && ev.target && ev.target.closest ? ev.target.closest('button[data-act]') : null;
      if (!btn) return;
      const act = _trim(btn.getAttribute('data-act'));
      const ctx = _structMenuCtx;
      _hideStructMenu();
      if (!ctx || !ctx.filter || !Number.isFinite(Number(ctx.itemId))) return;
      const f = ctx.filter;
      const itemId = Number(ctx.itemId);
      const items = Array.isArray(f.items) ? f.items : [];
      const idx = items.findIndex(it => it && Number(it.id) === itemId);
      if (idx < 0) return;
      const item = items[idx];

      if (act === 'delete'){
        items.splice(idx, 1);
        _markTabDirty(activeTabId);
        _renderSearchPane();
        return;
      }

      if (act === 'edit'){
        _openStructEditor(f, item);
      }
    });

    document.addEventListener('mousedown', (ev) => {
      if (!_structMenu) return;
      if ((_structMenu.style.display || '') === 'none') return;
      const t = ev && ev.target;
      if (!t) return;
      if (t === _structMenu || (_structMenu.contains && _structMenu.contains(t))) return;
      _hideStructMenu();
    }, true);

    document.addEventListener('keydown', (ev) => {
      if (!_structMenu) return;
      if ((_structMenu.style.display || '') === 'none') return;
      if (ev.key === 'Escape') _hideStructMenu();
    }, true);

    _structMenu = m;
    return m;
  }

  function _hideStructMenu(){
    if (!_structMenu) return;
    try{ _structMenu.style.display = 'none'; }catch(_){ }
    _structMenuCtx = null;
  }

  function _showStructMenu(x, y, ctx){
    const m = _ensureStructMenu();
    _structMenuCtx = ctx || null;
    try{
      const pad = 8;
      const vw = window.innerWidth || 0;
      const vh = window.innerHeight || 0;
      m.style.visibility = 'hidden';
      m.style.display = 'block';
      const W = m.offsetWidth || 220;
      const H = m.offsetHeight || 80;
      let left = Number(x) || 0;
      let top = Number(y) || 0;
      if (left + W + pad > vw) left = Math.max(pad, vw - W - pad);
      if (top + H + pad > vh) top = Math.max(pad, vh - H - pad);
      m.style.left = `${Math.round(left)}px`;
      m.style.top = `${Math.round(top)}px`;
      m.style.visibility = 'visible';
    }catch(_){
      try{ m.style.visibility = 'visible'; }catch(__){ }
    }
  }

  function _openStructEditor(filterObj, itemOrNull){
    if (typeof window.openStructureFilterEditor !== 'function'){
      _toast('Structure editor is not ready yet.');
      return;
    }
    const existing = _trim(itemOrNull && itemOrNull.smiles);
    window.openStructureFilterEditor({
      smiles: existing,
      onDone: (nextSmiles) => {
        const smi = _trim(nextSmiles);
        if (!smi) return;
        const f = filterObj;
        if (!f || f.type !== 'structure') return;
        const items = Array.isArray(f.items) ? f.items : (f.items = []);
        if (itemOrNull){
          itemOrNull.smiles = smi;
          itemOrNull.svg = '';
          itemOrNull._thumbInFlight = false;
        } else {
          f._itemSeq = ((Number(f._itemSeq) || 0) + 1) >>> 0;
          items.push({ id: f._itemSeq, smiles: smi, svg: '', wide: false, _thumbInFlight: false });
        }
        _markTabDirty(activeTabId);
        _renderSearchPane();
      }
    });
  }

  function _renderSvgInto(targetEl, svgText){
    if (!targetEl) return;
    const raw = _trim(svgText);
    if (!raw || !raw.startsWith('<')) return;
    try{
      const safe = (typeof sanitizeSvgMarkup === 'function') ? sanitizeSvgMarkup(raw) : raw;
      targetEl.innerHTML = safe;
      const svg = targetEl.querySelector && targetEl.querySelector('svg');
      if (svg){
        svg.setAttribute('width', '100%');
        svg.setAttribute('height', '100%');
      }
    }catch(_){ }
  }

  function _scheduleStructureThumb(item, targetEl){
    const smi = _trim(item && item.smiles);
    if (!smi) return;
    if (item && item._thumbInFlight) return;
    try{ item._thumbInFlight = true; }catch(_){ }

    (async () => {
      try{
        const svgKnobs = (typeof _svgLabelPayload === 'function') ? _svgLabelPayload() : {};
        const resp = await fetch(API + '/render/molecule_svg', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ smiles: smi, ...svgKnobs }),
        });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const svg = await resp.text();
        if (svg && _trim(svg).startsWith('<')){
          try{ item.svg = svg; }catch(_){ }
          if (targetEl && targetEl.isConnected) _renderSvgInto(targetEl, svg);
        }
      }catch(_){ }
      try{ item._thumbInFlight = false; }catch(_){ }
    })();
  }

  function _structureToggleText(item){
    return (item && item.wide) ? 'wide match (click to change)' : 'default match (click to change)';
  }

  function _renderStructureCard(card, body, f, postAttach){
    body.classList.add('md-filter-struct-body');

    const frame = document.createElement('div');
    frame.className = 'md-structfilter-frame';
    const minH = 130;
    const h0 = Math.max(minH, Math.floor(Number(f.uiHeightPx) || 130));
    f.uiHeightPx = h0;
    frame.style.height = `${h0}px`;

    const items = Array.isArray(f.items) ? f.items : (f.items = []);

    if (!items.length){
      try{ frame.classList.add('md-structfilter-frame--empty'); }catch(_){ }
      const emptySurface = document.createElement('div');
      emptySurface.className = 'md-structfilter-empty-surface';
      emptySurface.tabIndex = 0;
      emptySurface.setAttribute('role', 'button');
      emptySurface.setAttribute('aria-label', 'Click to draw a first structure filter');
      emptySurface.innerHTML = '<div class="md-structfilter-empty-big"><div class="md-structfilter-empty-big-main">Click here to draw a first filter</div><div class="md-structfilter-empty-big-sub">(multiple filters can be added later)</div></div>';
      emptySurface.addEventListener('click', (ev) => {
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
        _hideStructMenu();
        _openStructEditor(f, null);
      });
      emptySurface.addEventListener('keydown', (ev) => {
        if (!ev) return;
        if (ev.key === 'Enter' || ev.key === ' '){
          try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
          _hideStructMenu();
          _openStructEditor(f, null);
        }
      });
      frame.appendChild(emptySurface);
    } else {
      const scroller = document.createElement('div');
      scroller.className = 'md-structfilter-scroller';
      frame.appendChild(scroller);

      const grid = document.createElement('div');
      grid.className = 'md-structfilter-grid';
      scroller.appendChild(grid);

      try{
        scroller.addEventListener('scroll', () => {
          try{ f.uiScrollTop = Math.max(0, Number(scroller.scrollTop) || 0); }catch(_){ }
        }, { passive:true });
        postAttach.push(() => {
          try{
            const top = Number(f.uiScrollTop) || 0;
            if (top > 0) scroller.scrollTop = top;
          }catch(_){ }
        });
      }catch(_){ }

      try{
        scroller.addEventListener('click', (ev) => {
          try{
            const t = ev && ev.target;
            if (t && t.closest && t.closest('.md-structfilter-cell')) return;
          }catch(_){ }
          try{
            const r = scroller.getBoundingClientRect();
            const x = (ev && Number.isFinite(ev.clientX)) ? (ev.clientX - r.left) : 0;
            if (x > (r.width - 24)) return;
          }catch(_){ }
          _hideStructMenu();
          _openStructEditor(f, null);
        });
      }catch(_){ }

      for (const it of items){
        if (!it || !it.id) continue;
        const cell = document.createElement('div');
        cell.className = 'md-structfilter-cell';
        cell.tabIndex = 0;
        cell.dataset.itemId = String(it.id);

        const inner = document.createElement('div');
        inner.className = 'md-structfilter-cell-inner';
        cell.appendChild(inner);

        const svg0 = _trim(it.svg);
        if (svg0 && svg0.startsWith('<')) _renderSvgInto(inner, svg0);
        else {
          inner.textContent = 'Rendering...';
          _scheduleStructureThumb(it, inner);
        }

        const btnWide = document.createElement('button');
        btnWide.type = 'button';
        btnWide.className = 'md-structfilter-cell-toggle';
        btnWide.textContent = _structureToggleText(it);
        btnWide.addEventListener('click', (ev) => {
          try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
          it.wide = !it.wide;
          btnWide.textContent = _structureToggleText(it);
          _markTabDirty(activeTabId);
        });
        btnWide.addEventListener('keydown', (ev) => {
          if (!ev) return;
          if (ev.key === 'Enter' || ev.key === ' '){
            try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
            try{ btnWide.click(); }catch(_){ }
          }
        });
        cell.appendChild(btnWide);

        cell.addEventListener('click', (ev) => {
          try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
          _hideStructMenu();
          _openStructEditor(f, it);
        });
        cell.addEventListener('keydown', (ev) => {
          if (!ev) return;
          if (ev.key === 'Enter' || ev.key === ' '){
            try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
            _hideStructMenu();
            _openStructEditor(f, it);
          }
        });
        cell.addEventListener('contextmenu', (ev) => {
          try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
          _showStructMenu(ev.clientX, ev.clientY, { filter: f, itemId: Number(it.id) });
        });

        grid.appendChild(cell);
      }

      const emptyCell = document.createElement('div');
      emptyCell.className = 'md-structfilter-cell md-structfilter-cell--empty';
      emptyCell.tabIndex = 0;
      emptyCell.innerHTML = '<div class="md-structfilter-empty-msg">Click here to draw a new filter</div>';
      emptyCell.addEventListener('click', (ev) => {
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
        _hideStructMenu();
        _openStructEditor(f, null);
      });
      emptyCell.addEventListener('keydown', (ev) => {
        if (!ev) return;
        if (ev.key === 'Enter' || ev.key === ' '){
          try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
          _hideStructMenu();
          _openStructEditor(f, null);
        }
      });
      grid.appendChild(emptyCell);
    }

    const toggles = document.createElement('div');
    toggles.className = 'rg-toggles';

    const gMode = document.createElement('div');
    gMode.className = 'rg-toggle-group md-filter-toggle-left';
    gMode.setAttribute('aria-label', 'Structure filter mode');

    const btnInv = document.createElement('button');
    btnInv.type = 'button';
    btnInv.className = 'rg-btn rg-toggle md-filter-toggle-green';
    btnInv.title = 'Toggle Regular/Inverted';

    const btnJoin = document.createElement('button');
    btnJoin.type = 'button';
    btnJoin.className = 'rg-btn rg-toggle md-filter-toggle-green';
    btnJoin.title = 'Toggle AND/OR';

    const btnMatch = document.createElement('button');
    btnMatch.type = 'button';
    btnMatch.className = 'rg-btn rg-toggle md-filter-toggle-green';
    btnMatch.title = 'Toggle Substructure/Exact';

    gMode.append(btnInv, btnJoin, btnMatch);

    const gAct = document.createElement('div');
    gAct.className = 'rg-toggle-group md-filter-toggle-right';
    gAct.setAttribute('aria-label', 'Filter active');

    const btnOn = document.createElement('button');
    btnOn.type = 'button';
    btnOn.className = 'rg-btn rg-toggle';

    const btnOff = document.createElement('button');
    btnOff.type = 'button';
    btnOff.className = 'rg-btn rg-toggle md-filter-toggle-inactive';

    gAct.append(btnOff, btnOn);
    toggles.append(gMode, gAct);

    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'md-filter-resize-handle';
    resizeHandle.title = 'Drag to resize';

    body.append(frame, toggles);
    card.append(body, resizeHandle);

    function _setPressed(btn, on){
      if (!btn) return;
      try{ btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }catch(_){ }
    }

    function _sync(){
      const inv = !!f.inverted;
      const join = (_trim(f.join).toLowerCase() === 'or') ? 'or' : 'and';
      const match = (_trim(f.match).toLowerCase() === 'exact') ? 'exact' : 'substructure';
      const on = !!f.active;
      try{ card.dataset.structMatch = match; }catch(_){ }
      btnInv.textContent = inv ? 'Inverted' : 'Regular';
      btnJoin.textContent = (join === 'or') ? 'OR' : 'AND';
      btnMatch.textContent = (match === 'exact') ? 'Exact' : 'Substructure';
      _setPressed(btnInv, true);
      _setPressed(btnJoin, true);
      _setPressed(btnMatch, true);
      _setPressed(btnOn, on);
      _setPressed(btnOff, !on);
      btnOn.textContent = on ? 'Active' : 'Activate';
      btnOff.textContent = on ? 'Deactivate' : 'Not active';
    }

    btnInv.onclick = () => {
      f.inverted = !f.inverted;
      _sync();
      _markTabDirty(activeTabId);
    };

    btnJoin.onclick = () => {
      const cur = (_trim(f.join).toLowerCase() === 'or') ? 'or' : 'and';
      f.join = (cur === 'or') ? 'and' : 'or';
      _sync();
      _markTabDirty(activeTabId);
    };

    btnMatch.onclick = () => {
      const cur = (_trim(f.match).toLowerCase() === 'exact') ? 'exact' : 'substructure';
      f.match = (cur === 'exact') ? 'substructure' : 'exact';
      _sync();
      _markTabDirty(activeTabId);
    };

    btnOn.onclick = () => {
      f.active = true;
      _sync();
      _markTabDirty(activeTabId);
    };

    btnOff.onclick = () => {
      f.active = false;
      _sync();
      _markTabDirty(activeTabId);
    };

    _sync();

    resizeHandle.addEventListener('pointerdown', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      const startY = ev.clientY;
      const startH = Math.max(minH, Math.floor(frame.getBoundingClientRect().height || h0));
      const onMove = (e2) => {
        const dy = (e2 && Number.isFinite(e2.clientY)) ? (e2.clientY - startY) : 0;
        const nextH = Math.max(minH, Math.floor(startH + dy));
        frame.style.height = `${nextH}px`;
        f.uiHeightPx = nextH;
      };
      const onUp = () => {
        try{ document.removeEventListener('pointermove', onMove, true); }catch(_){ }
        try{ document.removeEventListener('pointerup', onUp, true); }catch(_){ }
        _markTabDirty(activeTabId);
      };
      try{ document.addEventListener('pointermove', onMove, true); }catch(_){ }
      try{ document.addEventListener('pointerup', onUp, true); }catch(_){ }
    });
  }

  function _renderTextCard(card, body, f){
    body.classList.add('md-filter-text-body');

    if (_trim(f && f.key) === 'assays'){
      const cat = (_catalog && typeof _catalog === 'object') ? _catalog : null;
      const assayError = _trim(cat && cat.assay_error);
      if (assayError){
        const note = document.createElement('div');
        note.className = 'md-filter-assay-note';
        note.textContent = 'Assay list unavailable: ' + assayError;
        body.appendChild(note);
      }
    }

    const frame = document.createElement('div');
    frame.className = 'md-filter-values-frame';
    const minH = 200;
    const defaultH = 420;
    const h0 = Math.max(minH, Math.floor(Number(f.uiHeightPx) || defaultH));
    f.uiHeightPx = h0;
    frame.style.height = `${h0}px`;

    const hdr = document.createElement('div');
    hdr.className = 'md-filter-values-hdr';

    const searchWrap = document.createElement('div');
    searchWrap.className = 'md-filter-values-search';
    const searchLbl = document.createElement('span');
    searchLbl.textContent = 'Search:';
    const searchInp = document.createElement('input');
    searchInp.type = 'search';
    searchInp.placeholder = 'type to filter...';
    searchInp.value = _trim(f.uiQuery);
    searchWrap.append(searchLbl, searchInp);

    const countEl = document.createElement('div');
    countEl.className = 'md-filter-values-count';

    hdr.append(searchWrap, countEl);

    const scroller = document.createElement('div');
    scroller.className = 'md-filter-values-scroller';

    const inner = document.createElement('div');
    inner.className = 'md-filter-values-inner';
    scroller.appendChild(inner);

    const emptyMsg = document.createElement('div');
    emptyMsg.className = 'md-filter-values-empty';
    emptyMsg.textContent = 'No matches';
    emptyMsg.style.display = 'none';
    scroller.appendChild(emptyMsg);

    frame.append(hdr, scroller);

    const toggles = document.createElement('div');
    toggles.className = 'rg-toggles';

    const gMode = document.createElement('div');
    gMode.className = 'rg-toggle-group md-filter-toggle-left';
    gMode.setAttribute('aria-label', 'Filter mode');

    const btnInv = document.createElement('button');
    btnInv.type = 'button';
    btnInv.className = 'rg-btn rg-toggle md-filter-toggle-green';

    const btnJoin = document.createElement('button');
    btnJoin.type = 'button';
    btnJoin.className = 'rg-btn rg-toggle md-filter-toggle-green';

    gMode.append(btnInv, btnJoin);

    const gAct = document.createElement('div');
    gAct.className = 'rg-toggle-group md-filter-toggle-right';
    gAct.setAttribute('aria-label', 'Filter active');

    const btnOn = document.createElement('button');
    btnOn.type = 'button';
    btnOn.className = 'rg-btn rg-toggle';

    const btnOff = document.createElement('button');
    btnOff.type = 'button';
    btnOff.className = 'rg-btn rg-toggle md-filter-toggle-inactive';

    gAct.append(btnOff, btnOn);
    toggles.append(gMode, gAct);

    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'md-filter-resize-handle';
    resizeHandle.title = 'Drag to resize';

    body.append(frame, toggles);
    card.append(body, resizeHandle);

    function _setPressed(btn, on){
      if (!btn) return;
      try{ btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }catch(_){ }
    }

    function _syncToggles(){
      const inv = !!f.inverted;
      const join = (_trim(f.join).toLowerCase() === 'or') ? 'or' : 'and';
      const on = !!f.active;
      btnInv.textContent = inv ? 'Inverted' : 'Regular';
      btnJoin.textContent = (join === 'or') ? 'OR' : 'AND';
      _setPressed(btnInv, true);
      _setPressed(btnJoin, true);
      _setPressed(btnOn, on);
      _setPressed(btnOff, !on);
      btnOn.textContent = on ? 'Active' : 'Activate';
      btnOff.textContent = on ? 'Deactivate' : 'Not active';
    }

    function _syncCount(){
      const n = Array.isArray(f.values) ? f.values.length : 0;
      countEl.textContent = `${n} value${n === 1 ? '' : 's'} selected`;
    }

    const ROW_H = 34;
    let _lastItems = [];
    let _lastSelectedSet = new Set();
    let _scrollRaf = null;

    function _buildOrderedItems(){
      const all = _catalogFilterValues(f.key);
      const selected = Array.isArray(f.values) ? f.values.slice() : [];
      const selSet = new Set(selected);
      const q = _trim(searchInp.value);
      const ql = q.toLowerCase();
      f.uiQuery = q;
      let matches = all;
      if (ql){
        matches = all.filter(v => String(v || '').toLowerCase().includes(ql));
      }
      const matchSet = new Set(matches);
      const pinned = selected.filter(v => matchSet.has(v));
      const rest = matches.filter(v => !selSet.has(v));
      return { items: pinned.concat(rest), selSet };
    }

    function _refreshItems(){
      const built = _buildOrderedItems();
      _lastItems = built.items;
      _lastSelectedSet = built.selSet;

      if (!_lastItems.length){
        inner.style.height = '0px';
        inner.innerHTML = '';
        emptyMsg.style.display = '';
        return;
      }
      emptyMsg.style.display = 'none';
      inner.style.height = `${_lastItems.length * ROW_H}px`;
    }

    function _renderViewport(){
      const items = Array.isArray(_lastItems) ? _lastItems : [];
      const selSet = (_lastSelectedSet && typeof _lastSelectedSet.has === 'function') ? _lastSelectedSet : new Set();
      if (!items.length){
        inner.innerHTML = '';
        return;
      }

      const scrollTop = Number.isFinite(Number(scroller.scrollTop)) ? Number(scroller.scrollTop) : 0;
      const viewH = scroller.clientHeight || 0;
      const overscan = 6;
      const start = Math.max(0, Math.floor(scrollTop / ROW_H) - overscan);
      const end = Math.min(items.length, Math.ceil((scrollTop + viewH) / ROW_H) + overscan);

      inner.innerHTML = '';
      const frag = document.createDocumentFragment();
      for (let i = start; i < end; i++){
        const v = items[i];
        const rowEl = document.createElement('div');
        rowEl.className = 'md-filter-val-row' + (selSet.has(v) ? ' md-selected' : '');
        rowEl.style.top = `${i * ROW_H}px`;
        rowEl.style.height = `${ROW_H}px`;
        rowEl.textContent = String(v || '');
        rowEl.title = String(v || '');
        rowEl.addEventListener('click', () => {
          const cur = Array.isArray(f.values) ? f.values.slice() : [];
          const idx = cur.indexOf(v);
          if (idx >= 0) cur.splice(idx, 1);
          else cur.unshift(v);
          f.values = cur;
          _markTabDirty(activeTabId);
          _syncCount();
          _refreshItems();
          _renderViewport();
        });
        frag.appendChild(rowEl);
      }
      inner.appendChild(frag);
    }

    searchInp.addEventListener('input', () => {
      try{ scroller.scrollTop = 0; }catch(_){ }
      _refreshItems();
      _renderViewport();
      _markTabDirty(activeTabId);
    });

    searchInp.addEventListener('search', () => {
      try{ scroller.scrollTop = 0; }catch(_){ }
      _refreshItems();
      _renderViewport();
      _markTabDirty(activeTabId);
    });

    scroller.addEventListener('scroll', () => {
      if (_scrollRaf) return;
      try{
        _scrollRaf = requestAnimationFrame(() => {
          _scrollRaf = null;
          _renderViewport();
        });
      }catch(_){
        _scrollRaf = null;
        _renderViewport();
      }
    }, { passive:true });

    btnInv.onclick = () => {
      f.inverted = !f.inverted;
      _syncToggles();
      _markTabDirty(activeTabId);
    };

    btnJoin.onclick = () => {
      const cur = (_trim(f.join).toLowerCase() === 'or') ? 'or' : 'and';
      f.join = (cur === 'or') ? 'and' : 'or';
      _syncToggles();
      _markTabDirty(activeTabId);
    };

    btnOn.onclick = () => {
      f.active = true;
      _syncToggles();
      _markTabDirty(activeTabId);
    };

    btnOff.onclick = () => {
      f.active = false;
      _syncToggles();
      _markTabDirty(activeTabId);
    };

    resizeHandle.addEventListener('pointerdown', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      const startY = ev.clientY;
      const startH = Math.max(minH, Math.floor(frame.getBoundingClientRect().height || h0));
      let minDyn = minH;
      try{
        const hdrH = Math.ceil(hdr.getBoundingClientRect().height || 0);
        if (hdrH) minDyn = Math.max(minH, hdrH + ROW_H * 4);
      }catch(_){ }
      const onMove = (e2) => {
        const dy = (e2 && Number.isFinite(e2.clientY)) ? (e2.clientY - startY) : 0;
        const nextH = Math.max(minDyn, Math.floor(startH + dy));
        frame.style.height = `${nextH}px`;
        f.uiHeightPx = nextH;
        _renderViewport();
      };
      const onUp = () => {
        try{ document.removeEventListener('pointermove', onMove, true); }catch(_){ }
        try{ document.removeEventListener('pointerup', onUp, true); }catch(_){ }
        _markTabDirty(activeTabId);
      };
      try{ document.addEventListener('pointermove', onMove, true); }catch(_){ }
      try{ document.addEventListener('pointerup', onUp, true); }catch(_){ }
    });

    _syncToggles();
    _syncCount();
    _refreshItems();
    _renderViewport();
  }

  function _renderSearchPane(){
    if (!cardsHost) return;
    _normalizeAllSearchFilters();

    cardsHost.innerHTML = '';
    const filters = _getSearchFilters();
    if (!filters.length) return;

    const frag = document.createDocumentFragment();
    const postAttach = [];

    filters.forEach(f => {
      if (!f || !f.key) return;
      const card = document.createElement('div');
      card.className = 'side-pane-card md-filter-card';
      card.dataset.key = String(f.key);

      const legend = document.createElement('div');
      legend.className = 'side-pane-card-legend side-pane-card-legend--deletable';

      const title = document.createElement('div');
      title.className = 'side-pane-card-title';
      title.textContent = `${String(f.name || f.key)} Search Filter`;

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'side-pane-card-title side-pane-card-delete';
      btnDel.textContent = 'Delete';
      btnDel.title = 'Delete this search filter';
      btnDel.onclick = () => {
        _ensureSearchState();
        state.compoundSearchFilters = (state.compoundSearchFilters || []).filter(x => x && _trim(x.key) !== _trim(f.key));
        _markTabDirty(activeTabId);
        _renderSearchPane();
      };

      legend.append(title, btnDel);
      card.appendChild(legend);

      const body = document.createElement('div');
      body.className = 'side-pane-card-body';

      if (f.type === 'structure') _renderStructureCard(card, body, f, postAttach);
      else _renderTextCard(card, body, f);

      frag.appendChild(card);
    });

    cardsHost.appendChild(frag);
    try{
      for (const fn of postAttach){
        try{ if (typeof fn === 'function') fn(); }catch(_){ }
      }
    }catch(_){ }
  }

  function _closeAddMenu(){
    _searchFilterMenuOpen = false;
    try{ addMenu.style.display = 'none'; }catch(_){ }
  }

  function _placeAddMenu(anchorEl){
    if (!addMenu || !anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const pad = 8;
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    try{
      addMenu.style.visibility = 'hidden';
      addMenu.style.display = 'block';
      const W = addMenu.offsetWidth || 320;
      const H = addMenu.offsetHeight || 220;
      let left = rect.left;
      let top = rect.bottom + 6;
      if (left + W + pad > vw) left = Math.max(pad, vw - W - pad);
      if (top + H + pad > vh) top = Math.max(pad, rect.top - H - 6);
      addMenu.style.left = `${Math.round(left)}px`;
      addMenu.style.top = `${Math.round(top)}px`;
      addMenu.style.visibility = 'visible';
    }catch(_){
      try{ addMenu.style.visibility = 'visible'; }catch(__){ }
    }
  }

  function _openAddMenu(){
    _ensureSearchState();

    try{
      while (addMenu.children.length > 1){
        addMenu.removeChild(addMenu.lastChild);
      }
    }catch(_){ }

    const existing = new Set((_getSearchFilters() || []).map(f => _trim(f && f.key)).filter(Boolean));

    SEARCH_FILTER_DEFS.forEach(def => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = def.label;
      btn.dataset.searchFilterKey = def.key;
      if (existing.has(def.key)){
        btn.disabled = true;
        btn.title = 'Already added';
      }

      btn.addEventListener('click', (ev) => {
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
        _closeAddMenu();

        if (existing.has(def.key)) return;

        const filter = {
          id: _nextSearchFilterId(),
          type: def.type,
          key: def.key,
          name: def.cardName,
          active: false,
          inverted: false,
          join: 'and',
        };

        if (def.type === 'structure'){
          filter.items = [];
          filter._itemSeq = 0;
          filter.match = 'substructure';
          filter.uiHeightPx = 130;
          filter.uiScrollTop = 0;
        } else {
          filter.values = [];
          filter.uiQuery = '';
          filter.uiHeightPx = 200;
        }

        state.compoundSearchFilters.push(filter);
        _markTabDirty(activeTabId);
        _renderSearchPane();
      });

      addMenu.appendChild(btn);
    });

    _searchFilterMenuOpen = true;
    _placeAddMenu(btnAdd);
  }

  function _buildSearchPayload(){
    _normalizeAllSearchFilters();
    const filters = [];
    for (const f of _getSearchFilters()){
      if (!f || !f.active) continue;
      if (f.type === 'structure'){
        const items = Array.isArray(f.items) ? f.items : [];
        const pats = [];
        for (const it of items){
          const smi = _trim(it && it.smiles);
          if (!smi) continue;
          pats.push({ smiles: smi, wide: !!(it && it.wide) });
        }
        if (!pats.length) continue;
        filters.push({
          type: 'structure',
          active: true,
          inverted: !!f.inverted,
          join: (_trim(f.join).toLowerCase() === 'or') ? 'or' : 'and',
          mode: (_trim(f.match).toLowerCase() === 'exact') ? 'exact' : 'substructure',
          use_chirality: false,
          patterns: pats,
        });
      } else {
        const vals = _sanitizeTextFilterValues(f.values);
        if (!vals.length) continue;
        filters.push({
          type: 'text',
          key: _trim(f.key),
          active: true,
          inverted: !!f.inverted,
          join: (_trim(f.join).toLowerCase() === 'or') ? 'or' : 'and',
          values: vals,
        });
      }
    }
    return { filters };
  }

  function _normalizeSearchResultsItems(items){
    const out = [];
    const seen = new Set();
    const arr = Array.isArray(items) ? items : [];
    for (const rec of arr){
      if (!rec || typeof rec !== 'object') continue;
      const sid = _trim(rec.structure_id || rec.id);
      if (!_isValidSearchResultStructureId(sid)) continue;
      if (seen.has(sid)) continue;
      seen.add(sid);
      out.push({ structure_id: sid, smiles: _trim(rec.smiles) });
    }
    return out;
  }

  function _tabExistingStructureIdSet(tab){
    const set = new Set();
    const rows = (tab && Array.isArray(tab.rows)) ? tab.rows : [];
    for (const row of rows){
      if (!row) continue;
      const sid = _trim(row.id);
      if (sid) set.add(sid);
      const ids = Array.isArray(row._structureIds) ? row._structureIds : [];
      for (const x of ids){
        for (const tok of _splitIdTokens(x)) set.add(tok);
      }
    }
    return set;
  }

  function _makeSearchResultRow(rec){
    const sid = _trim(rec && rec.structure_id);
    const smi = _trim(rec && rec.smiles);
    const row = { id: sid, smiles: smi, meta: {}, _structHash: null };
    try{ row._structureIds = sid ? [sid] : []; }catch(_){ }
    if (!smi) row._structMissing = true;
    return row;
  }

  function _currentImportLimits(){
    const s = (window.MD_SETTINGS && typeof window.MD_SETTINGS === 'object') ? window.MD_SETTINGS : {};
    function clampInt(v, min, max, fallback){
      const n = Math.floor(Number(v));
      if (!Number.isFinite(n)) return fallback;
      if (Number.isFinite(min) && n < min) return min;
      if (Number.isFinite(max) && n > max) return max;
      return n;
    }
    return {
      maxRowsPerTab: clampInt(s.maxRowsPerTab, 1000, 200000, 20000),
      maxTabs: clampInt(s.maxTabs, 1, 100, 20),
    };
  }

  function _compoundFoundText(n){
    const m = Math.max(0, Math.floor(Number(n) || 0));
    if (m === 1) return '1 compound was found.';
    return `${m} compounds were found.`;
  }

  function _ensureActionModal(){
    let modal = document.getElementById('mdSearchActionModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'mdSearchActionModal';
    modal.className = 'md-search-modal';
    modal.innerHTML = '' +
      '<div class="md-search-modal-card" role="dialog" aria-modal="true" aria-label="Search results actions">' +
      '  <div class="md-search-modal-title">Search Results</div>' +
      '  <div id="mdSearchActionBody" class="md-search-modal-body"></div>' +
      '  <div id="mdSearchActionNote" class="md-search-modal-note"></div>' +
      '  <div class="md-search-modal-actions">' +
      '    <button id="mdSearchActCurrent" type="button" class="md-search-btn-green">Add all to a current tab</button>' +
      '    <button id="mdSearchActSplit" type="button">Split between new tabs</button>' +
      '    <button id="mdSearchActCancel" type="button" class="muted">Cancel</button>' +
      '  </div>' +
      '</div>';

    document.body.appendChild(modal);
    return modal;
  }

  function _showActionModal(info){
    const modal = _ensureActionModal();
    const body = document.getElementById('mdSearchActionBody');
    const note = document.getElementById('mdSearchActionNote');
    const btnCurrent = document.getElementById('mdSearchActCurrent');
    const btnSplit = document.getElementById('mdSearchActSplit');
    const btnCancel = document.getElementById('mdSearchActCancel');

    if (!body || !note || !btnCurrent || !btnSplit || !btnCancel) return Promise.resolve(null);

    const found = Math.max(0, Math.floor(Number(info && info.foundCount) || 0));
    const addable = Math.max(0, Math.floor(Number(info && info.addableCount) || 0));
    const already = Math.max(0, found - addable);

    body.textContent = `${_compoundFoundText(found)} How would you like to proceed?`;

    const noteParts = [];
    if (already > 0){
      noteParts.push(`${already} ${already === 1 ? 'compound is' : 'compounds are'} already present in the current tab and will be skipped.`);
    }
    if (addable > 0){
      noteParts.push(`${addable} ${addable === 1 ? 'compound is' : 'compounds are'} available to add.`);
    }
    note.textContent = noteParts.join(' ');

    btnCurrent.disabled = addable <= 0;
    btnSplit.disabled = addable <= 0;

    return new Promise((resolve) => {
      function close(ans){
        try{ modal.classList.remove('md-open'); }catch(_){ }
        try{ document.body.style.overflow = ''; }catch(_){ }
        cleanup();
        resolve(ans || null);
      }

      function onBackdrop(ev){
        if (ev && ev.target === modal) close(null);
      }

      function onEsc(ev){
        if (ev && ev.key === 'Escape') close(null);
      }

      function cleanup(){
        try{ modal.removeEventListener('mousedown', onBackdrop, true); }catch(_){ }
        try{ document.removeEventListener('keydown', onEsc, true); }catch(_){ }
        try{ btnCurrent.removeEventListener('click', onCurrent, true); }catch(_){ }
        try{ btnSplit.removeEventListener('click', onSplit, true); }catch(_){ }
        try{ btnCancel.removeEventListener('click', onCancel, true); }catch(_){ }
      }

      function onCurrent(ev){
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
        close('current');
      }

      function onSplit(ev){
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
        close('split');
      }

      function onCancel(ev){
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
        close(null);
      }

      modal.addEventListener('mousedown', onBackdrop, true);
      document.addEventListener('keydown', onEsc, true);
      btnCurrent.addEventListener('click', onCurrent, true);
      btnSplit.addEventListener('click', onSplit, true);
      btnCancel.addEventListener('click', onCancel, true);

      try{ modal.classList.add('md-open'); }catch(_){ }
      try{ document.body.style.overflow = 'hidden'; }catch(_){ }
    });
  }

  function _ensureSplitModal(){
    let modal = document.getElementById('mdSearchSplitModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'mdSearchSplitModal';
    modal.className = 'md-search-modal';
    modal.innerHTML = '' +
      '<div class="md-search-modal-card" role="dialog" aria-modal="true" aria-label="Split search results">' +
      '  <div class="md-search-modal-title">Split Between New Tabs</div>' +
      '  <div class="md-search-modal-grid">' +
      '    <div class="md-search-modal-field"><label for="mdSearchSplitTabs">How many tabs to create</label><input id="mdSearchSplitTabs" type="number" min="1" step="1"></div>' +
      '    <div class="md-search-modal-field"><label for="mdSearchSplitPerTab">How many compounds per tab</label><input id="mdSearchSplitPerTab" type="number" min="1" step="1"></div>' +
      '  </div>' +
      '  <div id="mdSearchSplitMeta" class="md-search-modal-note"></div>' +
      '  <div id="mdSearchSplitWarn" class="md-search-modal-warning" style="display:none;"></div>' +
      '  <div class="md-search-modal-actions">' +
      '    <button id="mdSearchSplitProceed" type="button" class="md-search-btn-green">Proceed</button>' +
      '    <button id="mdSearchSplitCancel" type="button" class="muted">Cancel</button>' +
      '  </div>' +
      '</div>';

    document.body.appendChild(modal);
    return modal;
  }

  function _showSplitModal(totalAddable){
    const modal = _ensureSplitModal();
    const inpTabs = document.getElementById('mdSearchSplitTabs');
    const inpPerTab = document.getElementById('mdSearchSplitPerTab');
    const meta = document.getElementById('mdSearchSplitMeta');
    const warn = document.getElementById('mdSearchSplitWarn');
    const btnProceed = document.getElementById('mdSearchSplitProceed');
    const btnCancel = document.getElementById('mdSearchSplitCancel');

    if (!inpTabs || !inpPerTab || !meta || !warn || !btnProceed || !btnCancel){
      return Promise.resolve(null);
    }

    const limits = _currentImportLimits();
    const maxRowsPerTab = limits.maxRowsPerTab;
    const tabsNow = Array.isArray(tabs) ? tabs.length : 0;
    const availableTabs = Math.max(0, limits.maxTabs - tabsNow);

    inpTabs.value = String(Math.max(1, Math.min(availableTabs || 1, Math.ceil(Math.max(1, totalAddable) / Math.min(maxRowsPerTab, 5000)))));
    inpPerTab.value = String(Math.max(1, Math.min(maxRowsPerTab, totalAddable || 1)));

    function intVal(el, fallback){
      const n = Math.floor(Number(el && el.value));
      if (!Number.isFinite(n) || n <= 0) return fallback;
      return n;
    }

    function recompute(){
      const reqTabs = intVal(inpTabs, 1);
      const reqPer = intVal(inpPerTab, 1);
      const effTabs = Math.max(0, Math.min(reqTabs, availableTabs));
      const effPer = Math.max(1, Math.min(reqPer, maxRowsPerTab));
      const capacity = Math.max(0, effTabs * effPer);

      meta.textContent = `Available tab slots: ${availableTabs}. Max rows per tab: ${maxRowsPerTab}. Effective capacity: ${capacity}.`;

      const warns = [];
      if (availableTabs <= 0){
        warns.push(`No new tabs can be created because Settings > Max tabs is ${limits.maxTabs}.`);
      }
      if (effTabs < reqTabs){
        warns.push(`Requested tabs were capped to ${effTabs} due to the max tabs setting.`);
      }
      if (effPer < reqPer){
        warns.push(`Requested compounds per tab were capped to ${effPer} due to max rows per tab.`);
      }
      if (capacity < totalAddable){
        warns.push(`Only ${capacity} of ${totalAddable} compounds will fit. You can proceed with a partial split.`);
      }

      if (warns.length){
        warn.style.display = '';
        warn.textContent = warns.join(' ');
      } else {
        warn.style.display = 'none';
        warn.textContent = '';
      }

      btnProceed.disabled = !(capacity > 0 && effTabs > 0);

      return {
        requestedTabs: reqTabs,
        requestedPerTab: reqPer,
        tabs: effTabs,
        perTab: effPer,
        capacity,
      };
    }

    let lastPlan = recompute();
    inpTabs.addEventListener('input', () => { lastPlan = recompute(); });
    inpPerTab.addEventListener('input', () => { lastPlan = recompute(); });

    return new Promise((resolve) => {
      function close(ans){
        try{ modal.classList.remove('md-open'); }catch(_){ }
        try{ document.body.style.overflow = ''; }catch(_){ }
        cleanup();
        resolve(ans || null);
      }

      function onBackdrop(ev){
        if (ev && ev.target === modal) close(null);
      }

      function onEsc(ev){
        if (ev && ev.key === 'Escape') close(null);
      }

      function cleanup(){
        try{ modal.removeEventListener('mousedown', onBackdrop, true); }catch(_){ }
        try{ document.removeEventListener('keydown', onEsc, true); }catch(_){ }
        try{ btnProceed.removeEventListener('click', onProceed, true); }catch(_){ }
        try{ btnCancel.removeEventListener('click', onCancel, true); }catch(_){ }
      }

      function onProceed(ev){
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
        lastPlan = recompute();
        if (!lastPlan || !(lastPlan.capacity > 0) || !(lastPlan.tabs > 0)) return;
        close(lastPlan);
      }

      function onCancel(ev){
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
        close(null);
      }

      modal.addEventListener('mousedown', onBackdrop, true);
      document.addEventListener('keydown', onEsc, true);
      btnProceed.addEventListener('click', onProceed, true);
      btnCancel.addEventListener('click', onCancel, true);

      try{ modal.classList.add('md-open'); }catch(_){ }
      try{ document.body.style.overflow = 'hidden'; }catch(_){ }
    });
  }

  function _nextSearchTabNumber(){
    let maxN = 0;
    const re = /^Compounds Search Tab\s+(\d+)$/i;
    for (const tab of (Array.isArray(tabs) ? tabs : [])){
      const nm = _trim(tab && tab.name);
      const m = re.exec(nm);
      if (!m) continue;
      const n = Math.floor(Number(m[1]));
      if (!Number.isFinite(n) || n <= 0) continue;
      if (n > maxN) maxN = n;
    }
    return maxN + 1;
  }

  async function _addRowsToCurrentTab(targetTabId, items){
    const tab = (typeof _findTabById === 'function') ? _findTabById(Number(targetTabId)) : null;
    if (!tab || !Array.isArray(tab.rows)){
      _error('Search Compounds', 'Target tab is no longer available.');
      return { inserted: 0, skippedCapacity: 0 };
    }

    const limits = _currentImportLimits();
    const maxRows = limits.maxRowsPerTab;
    const currentRows = tab.rows.length;
    const room = Math.max(0, maxRows - currentRows);
    if (room <= 0){
      _error('Search Compounds', `Current tab is full (${maxRows} rows).`);
      return { inserted: 0, skippedCapacity: items.length };
    }

    let allowed = items.slice();
    if (allowed.length > room){
      const ok = confirm(`The current tab can fit only ${room} compound(s). Proceed by adding the first ${room} compounds?`);
      if (!ok) return { inserted: 0, skippedCapacity: 0 };
      allowed = allowed.slice(0, room);
    }

    const rows = allowed.map(_makeSearchResultRow);
    tab.rows.push(...rows);

    _bumpRowsEpoch(tab.id);
    _markTabDirty(tab.id);

    let activeTouched = false;
    try{ activeTouched = Number(tab.id) === Number(activeTabId); }catch(_){ activeTouched = true; }

    if (activeTouched){
      try{ render({ rowsOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
      try{ renderTabStrip(); }catch(_){ }
    }

    try{
      if (activeTouched && typeof PropCalc !== 'undefined' && PropCalc && typeof PropCalc.activePropKeys === 'function'){
        const keys = PropCalc.activePropKeys();
        if (keys && keys.length) PropCalc.scheduleForRows(rows.slice(), keys);
      }
    }catch(_){ }

    try{
      if (activeTouched && window.WellData && typeof window.WellData.scheduleForRows === 'function'){
        const keys = (window.WellData && typeof window.WellData.activeKeys === 'function') ? window.WellData.activeKeys() : [];
        if (keys && keys.length) window.WellData.scheduleForRows(rows.slice(), keys);
      }
    }catch(_){ }

    try{
      if (activeTouched && window.InventoryData && typeof window.InventoryData.scheduleForRows === 'function'){
        const keys = (window.InventoryData && typeof window.InventoryData.activeKeys === 'function') ? window.InventoryData.activeKeys() : [];
        if (keys && keys.length){
          const invRows = rows.filter(r => _tabExistingStructureIdSet({ rows:[r] }).size > 0);
          if (invRows.length) window.InventoryData.scheduleForRows(invRows, keys);
        }
      }
    }catch(_){ }

    try{
      if (activeTouched && window.AssayData && typeof window.AssayData.scheduleForRows === 'function'){
        const keys = (window.AssayData && typeof window.AssayData.activeKeys === 'function') ? window.AssayData.activeKeys() : [];
        if (keys && keys.length) window.AssayData.scheduleForRows(rows.slice(), keys);
      }
    }catch(_){ }

    try{
      if (activeTouched && window.AvailableAssaysData && typeof window.AvailableAssaysData.scheduleForRows === 'function'){
        const hasAvail = (state.customCols || []).some(c => c && c.key === AVAILABLE_ASSAYS_KEY);
        if (hasAvail) window.AvailableAssaysData.scheduleForRows(rows.slice());
      }
    }catch(_){ }

    return { inserted: rows.length, skippedCapacity: Math.max(0, items.length - rows.length) };
  }

  async function _splitRowsToNewTabs(originTabId, items){
    const limits = _currentImportLimits();
    const plan = await _showSplitModal(items.length);
    if (!plan) return { createdTabs: 0, inserted: 0, skippedCapacity: 0 };

    const capacity = Math.max(0, Number(plan.capacity) || 0);
    const perTab = Math.max(1, Number(plan.perTab) || 1);
    const tabCount = Math.max(0, Number(plan.tabs) || 0);
    if (!(capacity > 0) || !(tabCount > 0)) return { createdTabs: 0, inserted: 0, skippedCapacity: items.length };

    const toInsert = items.slice(0, capacity);
    if (!toInsert.length) return { createdTabs: 0, inserted: 0, skippedCapacity: items.length };

    let current = (typeof getActiveTab === 'function') ? getActiveTab() : null;
    try{ if (current) snapshotActiveTab(current); }catch(_){ }

    let nextNum = _nextSearchTabNumber();
    const created = [];
    for (let i = 0; i < tabCount; i++){
      const start = i * perTab;
      if (start >= toInsert.length) break;
      const chunk = toInsert.slice(start, start + perTab);
      if (!chunk.length) break;

      if ((Array.isArray(tabs) ? tabs.length : 0) >= limits.maxTabs) break;

      const tabName = `Compounds Search Tab ${String(nextNum).padStart(2, '0')}`;
      nextNum += 1;

      let tab = null;
      try{
        if (typeof createNewTabSnapshot === 'function'){
          tab = await createNewTabSnapshot(tabName, { reason:'Compounds search split tab' });
        }
      }catch(_){ tab = null; }
      if (!tab && typeof makeEmptyTabSnapshot === 'function') tab = makeEmptyTabSnapshot(tabName);
      if (!tab) continue;

      tab.rows = chunk.map(_makeSearchResultRow);
      try{ tab._rowsEpoch = Math.max(1, Number(tab._rowsEpoch) || 0); }catch(_){ }

      tabs.push(tab);
      created.push(tab);

      _bumpRowsEpoch(tab.id);
      _markTabDirty(tab.id);
    }

    const origin = (typeof _findTabById === 'function') ? _findTabById(Number(originTabId)) : null;
    if (origin){
      try{ applyTabSnapshot(origin); }catch(_){ }
    } else if (current){
      try{ applyTabSnapshot(current); }catch(_){ }
    }

    try{ render(); }catch(_){ }
    try{ renderTabStrip(); }catch(_){ }

    return {
      createdTabs: created.length,
      inserted: created.reduce((n, t) => n + ((t && Array.isArray(t.rows)) ? t.rows.length : 0), 0),
      skippedCapacity: Math.max(0, items.length - created.reduce((n, t) => n + ((t && Array.isArray(t.rows)) ? t.rows.length : 0), 0)),
    };
  }

  async function _runSearch(){
    if (!_hasDbAccess()){
      _toast('Login required.');
      return;
    }

    const targetTabId = Number(activeTabId);
    const targetTab = (typeof _findTabById === 'function') ? _findTabById(targetTabId) : null;
    if (!targetTab || !Array.isArray(targetTab.rows)){
      _error('Search Compounds', 'No active tab was found.');
      return;
    }

    const payload = _buildSearchPayload();
    const fcount = Array.isArray(payload.filters) ? payload.filters.length : 0;
    if (!fcount){
      _toast('Please add at least one active search filter with selected values.');
      return;
    }

    try{
      if (typeof checkServer === 'function'){
        const okSrv = await checkServer(true);
        if (!okSrv){
          _error('Local API is not running', 'Please start moldes_api_server.py; the status will update automatically.');
          return;
        }
      }
    }catch(_){ }

    const prevText = btnInitiate.textContent;
    btnInitiate.disabled = true;
    btnInitiate.textContent = 'Searching...';

    try{
      const r = await fetch(API + '/search_compounds/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(payload),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j || !j.ok){
        const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
        throw new Error(msg || 'Search failed');
      }

      const foundItems = _normalizeSearchResultsItems(j.items);
      const foundCount = foundItems.length;
      if (!foundCount){
        _toast('0 compounds were found.');
        return;
      }

      const tabNow = (typeof _findTabById === 'function') ? _findTabById(targetTabId) : null;
      if (!tabNow || !Array.isArray(tabNow.rows)){
        _error('Search Compounds', 'Target tab is no longer available.');
        return;
      }

      const existingIds = _tabExistingStructureIdSet(tabNow);
      const addable = [];
      for (const rec of foundItems){
        const sid = _trim(rec && rec.structure_id);
        if (!sid) continue;
        if (existingIds.has(sid)) continue;
        existingIds.add(sid);
        addable.push(rec);
      }

      if (!addable.length){
        _toast(`${_compoundFoundText(foundCount)} All matching compounds are already present in the current tab.`);
        return;
      }

      const action = await _showActionModal({ foundCount, addableCount: addable.length });
      if (!action){
        _toast('Search results were not added.');
        return;
      }

      if (action === 'current'){
        const out = await _addRowsToCurrentTab(targetTabId, addable);
        const inserted = Number(out && out.inserted) || 0;
        const skippedCap = Number(out && out.skippedCapacity) || 0;
        if (inserted > 0){
          let msg = `${inserted} ${inserted === 1 ? 'compound was' : 'compounds were'} added to the current tab.`;
          if (skippedCap > 0) msg += ` ${skippedCap} ${skippedCap === 1 ? 'compound was' : 'compounds were'} skipped due to tab capacity.`;
          _toast(msg);
        }
        return;
      }

      if (action === 'split'){
        const out = await _splitRowsToNewTabs(targetTabId, addable);
        const createdTabs = Number(out && out.createdTabs) || 0;
        const inserted = Number(out && out.inserted) || 0;
        const skippedCap = Number(out && out.skippedCapacity) || 0;
        if (inserted > 0){
          let msg = `${inserted} ${inserted === 1 ? 'compound was' : 'compounds were'} added across ${createdTabs} ${createdTabs === 1 ? 'new tab' : 'new tabs'}.`;
          if (skippedCap > 0) msg += ` ${skippedCap} ${skippedCap === 1 ? 'compound was' : 'compounds were'} skipped due to split capacity.`;
          _toast(msg);
        }
        return;
      }
    }catch(e){
      _error('Search Compounds failed', String(e && e.message ? e.message : e));
    }finally{
      btnInitiate.disabled = false;
      btnInitiate.textContent = prevText;
    }
  }

  function _syncDockVisibility(){
    if (!btnDock) return;
    const on = _hasDbAccess();
    try{ btnDock.style.display = on ? '' : 'none'; }catch(_){ }

    if (!on){
      _closeAddMenu();
      _hideStructMenu();
      try{
        const sidePane = document.getElementById('sidePane');
        const pane = _trim(sidePane && sidePane.getAttribute('data-pane')).toLowerCase();
        if (pane === 'searchcompounds'){
          const compoundsBtn = document.querySelector('#sideDock .dock-btn[data-pane="compounds"]');
          if (compoundsBtn && compoundsBtn.classList && !compoundsBtn.classList.contains('active')){
            compoundsBtn.click();
          }
        }
      }catch(_){ }
    }
  }

  function _fmtDur(ms){
    const s = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    const ss = s % 60;
    const pad2 = (n) => String(n).padStart(2, '0');
    return hh > 0 ? `${hh}:${pad2(mm)}:${pad2(ss)}` : `${mm}:${pad2(ss)}`;
  }

  function _syncRefreshBtnEnabled(){
    if (!btnRefreshCache) return;
    const ok = _hasDbAccess();
    try{
      btnRefreshCache.disabled = !ok;
      btnRefreshCache.title = ok ? '' : 'Login required.';
    }catch(_){ }
  }

  function _showRefreshRunning(st){
    if (!btnRefreshCache || !refreshStatusBox || !refreshStatusMeta || !refreshErrEl) return;
    try{ btnRefreshCache.style.display = 'none'; }catch(_){ }
    try{ refreshStatusBox.style.display = 'flex'; }catch(_){ }
    try{ refreshErrEl.style.display = 'none'; refreshErrEl.textContent = ''; }catch(_){ }

    const now = Date.now();
    const started = Number(st && st.started_ms) || 0;
    const lastUpd = Number(st && st.last_update_ms) || 0;
    const lastMsg = _trim(st && st.last_message);
    const elapsed = started > 0 ? (now - started) : 0;
    const age = lastUpd > 0 ? (now - lastUpd) : 0;

    let meta = `Elapsed ${_fmtDur(elapsed)}`;
    if (lastMsg){
      meta += ` | Last: ${lastMsg}`;
      if (lastUpd > 0) meta += ` (${_fmtDur(age)} ago)`;
    } else if (lastUpd > 0){
      meta += ` | Last update ${_fmtDur(age)} ago`;
    }

    try{ refreshStatusMeta.textContent = meta; }catch(_){ }
    try{ refreshStatusMeta.title = lastMsg || ''; }catch(_){ }
  }

  function _showRefreshIdle(st){
    if (!btnRefreshCache || !refreshStatusBox || !refreshErrEl) return;
    try{ refreshStatusBox.style.display = 'none'; }catch(_){ }
    try{ btnRefreshCache.style.display = ''; }catch(_){ }

    const err = _trim(st && st.error);
    if (err){
      try{ refreshErrEl.textContent = `Refresh failed: ${err}`; }catch(_){ }
      try{ refreshErrEl.style.display = ''; }catch(_){ }
    } else {
      try{ refreshErrEl.textContent = ''; }catch(_){ }
      try{ refreshErrEl.style.display = 'none'; }catch(_){ }
    }
    _syncRefreshBtnEnabled();
  }

  async function _fetchRefreshStatus(){
    const r = await fetch(API + '/search_compounds/filters/refresh/status', {
      method: 'GET',
      cache: 'no-store',
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j || !j.ok){
      const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
      throw new Error(msg || 'Status failed');
    }
    return j.refresh || {};
  }

  async function _pollRefreshOnce(){
    if (!btnRefreshCache || !refreshStatusBox || !refreshStatusMeta || !refreshErrEl) return;
    try{
      const st = await _fetchRefreshStatus();
      const running = !!st.running;
      if (running) _showRefreshRunning(st);
      else _showRefreshIdle(st);

      if (_refreshLastRunning && !running){
        const doneMs = Number(st && st.done_ms) || 0;
        const success = !!(st && st.success);
        if (doneMs && doneMs !== _refreshLastDoneMs){
          _refreshLastDoneMs = doneMs;
          if (success){
            _toast('Compounds database filters were refreshed.');
            try{ await _reloadCatalog(true); }catch(_){ }
            try{ _renderSearchPane(); }catch(_){ }
          } else if (st && st.error){
            _toast('Compounds database filters refresh failed.');
          }
        }
      }
      _refreshLastRunning = running;

      if (running){
        if (!_refreshPollTimer) _refreshPollTimer = setInterval(_pollRefreshOnce, 2000);
      } else {
        if (_refreshPollTimer){
          clearInterval(_refreshPollTimer);
          _refreshPollTimer = null;
        }
      }
    }catch(_){
      if (_refreshPollTimer){
        try{ clearInterval(_refreshPollTimer); }catch(__){ }
        _refreshPollTimer = null;
      }
      _showRefreshIdle({ error: '' });
    }
  }

  function _installRefreshUi(){
    if (!btnRefreshCache || !refreshStatusBox || !refreshStatusMeta || !refreshErrEl) return;

    btnRefreshCache.addEventListener('click', async () => {
      try{ if (btnRefreshCache.disabled) return; }catch(_){ }
      if (!_hasDbAccess()){
        _toast('Login required.');
        return;
      }

      const warn = 'Refreshing compounds database filters can take several minutes. Are you sure you want to proceed? All app functions can be used normally during the update.';
      const ok = confirm(warn);
      if (!ok) return;

      try{
        btnRefreshCache.disabled = true;
        btnRefreshCache.title = 'Starting refresh...';
      }catch(_){ }

      try{
        const r = await fetch(API + '/search_compounds/filters/refresh/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: '{}',
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j || !j.ok){
          try{
            if (j && j.refresh && j.refresh.running){
              _pollRefreshOnce();
              return;
            }
          }catch(_){ }
          const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
          throw new Error(msg || 'Start failed');
        }
        _pollRefreshOnce();
      }catch(e){
        _toast('Failed to start compounds filters refresh: ' + String(e && e.message ? e.message : e));
        _syncRefreshBtnEnabled();
      }
    });

    try{
      window.addEventListener('md-auth-changed', () => {
        _syncRefreshBtnEnabled();
      });
    }catch(_){ }

    _syncRefreshBtnEnabled();
    _pollRefreshOnce();
  }

  btnAdd.addEventListener('click', (ev) => {
    try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
    const on = (addMenu.style.display === 'block');
    if (on){ _closeAddMenu(); return; }
    try{ if (typeof hideAllMenus === 'function') hideAllMenus(); }catch(_){ }
    _openAddMenu();
  });

  btnActivateAll.addEventListener('click', () => {
    _ensureSearchState();
    (_getSearchFilters() || []).forEach(f => { if (f) f.active = true; });
    _markTabDirty(activeTabId);
    _renderSearchPane();
  });

  btnDeactivateAll.addEventListener('click', () => {
    _ensureSearchState();
    (_getSearchFilters() || []).forEach(f => { if (f) f.active = false; });
    _markTabDirty(activeTabId);
    _renderSearchPane();
  });

  btnDeleteAll.addEventListener('click', () => {
    _ensureSearchState();
    if (!(_getSearchFilters() || []).length) return;
    const ok = confirm('Delete all search filters in this tab?');
    if (!ok) return;
    state.compoundSearchFilters = [];
    _markTabDirty(activeTabId);
    _renderSearchPane();
  });

  btnInitiate.addEventListener('click', () => { void _runSearch(); });

  document.addEventListener('mousedown', (ev) => {
    if (!_searchFilterMenuOpen) return;
    const t = ev && ev.target;
    if (!t) return;
    if (btnAdd && (t === btnAdd || (t.closest && t.closest('#btnSearchCompoundsAdd')))) return;
    if (addMenu && (t === addMenu || (t.closest && t.closest('#searchCompoundsFilterSelection')))) return;
    _closeAddMenu();
  }, true);

  document.addEventListener('keydown', (ev) => {
    if (_searchFilterMenuOpen && ev.key === 'Escape') _closeAddMenu();
  }, true);

  try{
    document.addEventListener('md:tab-snapshot-applied', () => {
      _normalizeAllSearchFilters();
      _renderSearchPane();
    });
  }catch(_){ }

  try{
    window.addEventListener('md-auth-changed', () => {
      _syncDockVisibility();
      if (_hasDbAccess()){
        void _reloadCatalog(false).then(() => { try{ _renderSearchPane(); }catch(_){ } }).catch(() => {});
      } else {
        _catalog = null;
      }
    });
  }catch(_){ }

  _normalizeAllSearchFilters();
  _renderSearchPane();
  _syncDockVisibility();
  _installRefreshUi();

  if (_hasDbAccess()){
    void _reloadCatalog(false).then(() => { try{ _renderSearchPane(); }catch(_){ } }).catch(() => {});
  }
})();
