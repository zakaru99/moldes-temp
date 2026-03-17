// MD_FILE_VERSION: 1.0.015 | CHANGED: 2026-02-25 10-43-13
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== Import Tabs pane (Chunk 2: list + search + selection + actions) =====
(function initImportTabsPane(){
  const API_INIT = '/tabs/init';
  const API_LIST = '/tabs/list';
  const API_LOAD = '/tabs/load';
  const API_COPY = '/tabs/copy';
  const API_VIS = '/tabs/visibility';
  const API_DELETE = '/tabs/delete';

  function _onReady(fn){
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once:true });
    else fn();
  }

  function _toast(msg){
    try{
      if (typeof window.showInfoToast === 'function') window.showInfoToast(String(msg || '').trim());
      else console.log(String(msg || '').trim());
    }catch(_){ }
  }

  async function _postJson(path, payload){
    const resp = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
      credentials: 'same-origin',
    });
    let data = null;
    try{ data = await resp.json(); }catch(_){ data = null; }
    if (!resp.ok || !data || !data.ok){
      const err = (data && data.error) ? String(data.error) : `HTTP ${resp.status}`;
      throw new Error(err);
    }
    return data;
  }

  function _pad8(n){
    const x = Number(n);
    if (!Number.isFinite(x)) return null;
    const i = Math.max(0, Math.floor(x));
    return String(i).padStart(8, '0');
  }

  function _fmtOrNA(v){
    const s = (v == null) ? '' : String(v);
    return s.trim() ? s : 'not available';
  }

  function _visibilityLabel(v){
    const s = (v == null) ? '' : String(v).trim();
    const k = s.toLowerCase();
    if (k === 'open') return 'Visible';
    if (k === 'hidden') return 'Hidden';
    return s;
  }

  function _rowKey(r){
    return (r && r.key != null) ? String(r.key) : '';
  }

  function _cmpSort(a, b){
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b), undefined, { numeric:true, sensitivity:'base' });
  }

  function _rowSortValue(r, colIdx, activeSet, orderMap){
    const rr = (r && typeof r === 'object') ? r : {};
    const k = _rowKey(rr);
    switch (colIdx){
      case 0: // #
        return (orderMap && orderMap.has(k)) ? orderMap.get(k) : Number.POSITIVE_INFINITY;
      case 1: // Tab Name
        return String(rr.tab_name || '').trim();
      case 2: // UI Status
        return _uiStatusForTabId(rr.tab_id, activeSet).active ? 0 : 1; // Active first (A..Z)
      case 3: // Visibility (Visible / Hidden)
        return _visibilityLabel(rr.visibility) || null;
      case 4: // Created By
        return String(rr.created_by || '').trim() || null;
      case 5: // Created On
        return String(rr.created_on || '').trim() || null;
      case 6: // Modified By
        return String(rr.modified_by || '').trim() || null;
      case 7: // Modified On
        return String(rr.modified_on || '').trim() || null;
      case 8: // Tab Number
        return (rr.tab_id != null && Number.isFinite(Number(rr.tab_id))) ? Number(rr.tab_id) : null;
      default:
        return null;
    }
  }

  function _sortedCopy(rowsIn, activeSet){
    const idx = (state && state.sort) ? state.sort.idx : null;
    if (!Number.isInteger(idx)) return rowsIn;

    const src = Array.isArray(state.rows) ? state.rows : [];
    const orderMap = new Map();
    try{
      for (let i = 0; i < src.length; i++){
        const k = _rowKey(src[i]);
        if (!k) continue;
        orderMap.set(k, i);
      }
    }catch(_){ }

    const out = Array.isArray(rowsIn) ? rowsIn.slice() : [];
    const asc = !!(state && state.sort && state.sort.asc);
    const dir = asc ? 1 : -1;
    out.sort((a, b) => {
      const va = _rowSortValue(a, idx, activeSet, orderMap);
      const vb = _rowSortValue(b, idx, activeSet, orderMap);
      const c = _cmpSort(va, vb);
      if (c) return c * dir;
      const ka = _rowKey(a);
      const kb = _rowKey(b);
      const oa = orderMap.has(ka) ? orderMap.get(ka) : 0;
      const ob = orderMap.has(kb) ? orderMap.get(kb) : 0;
      return oa - ob;
    });
    return out;
  }

  function _getUiOpenTabIdSet(){
    const out = new Set();
    try{
      const strip = document.getElementById('tabStrip');
      if (!strip) return out;
      const wrappers = strip.querySelectorAll('.tab-wrapper[data-tab-id]');
      for (const el of wrappers){
        const raw = (el && el.getAttribute) ? (el.getAttribute('data-tab-id') || '') : '';
        const id = Number(raw || (el && el.dataset ? el.dataset.tabId : '') || '');
        if (Number.isFinite(id) && id > 0) out.add(id);
      }
    }catch(_){ }
    return out;
  }

  function _uiStatusForTabId(tabId, activeSet){
    const id = Number(tabId);
    const ok = Number.isFinite(id) && id > 0 && activeSet && activeSet.has(id);
    return { text: ok ? 'Active' : 'Not Active', active: !!ok };
  }

  function _syncUiStatusCells(els){
    const tbody = els && els.tbody;
    if (!tbody) return;
    const activeSet = _getUiOpenTabIdSet();
    try{
      const rows = tbody.querySelectorAll('tr[data-tab-id]');
      for (const tr of rows){
        const tabId = tr.getAttribute('data-tab-id') || '';
        const st = _uiStatusForTabId(tabId, activeSet);
        const td = tr.querySelector('td.md-importtabs-ui-status');
        if (!td) continue;
        if (td.textContent !== st.text) td.textContent = st.text;
        td.classList.toggle('md-importtabs-ui-active', st.active);
        td.classList.toggle('md-importtabs-ui-inactive', !st.active);
      }
    }catch(_){ }
  }

  function _rowSearchBlob(r){
    try{
      const parts = [
        r && r.tab_name,
        r && r.owner,
        _visibilityLabel(r && r.visibility),
        r && r.created_by,
        r && r.created_on,
        r && r.modified_by,
        r && r.modified_on,
        (r && (r.tab_id != null) ? String(r.tab_id) : ''),
        r && r.source_file,
      ];
      return parts.map(x => (x == null) ? '' : String(x)).join(' ').toLowerCase();
    }catch(_){
      return '';
    }
  }

  const state = {
    scope: 'this', // 'this' | 'all'
    rows: [],
    selected: new Set(),
    meta: { mode:'pending', current_user:'', can_all_users:false },
    lastQuery: '',
    sort: { idx: null, asc: true },
    busy: false,
  };

  function _bumpNextTabId(maxTabId){
    try{
      const n = Number(maxTabId);
      if (!Number.isFinite(n) || n < 0) return;
      if (typeof nextTabId === 'undefined') return;
      const next = Math.max(1, Math.floor(n) + 1);
      if (Number.isFinite(Number(nextTabId))) nextTabId = Math.max(Number(nextTabId), next);
      else nextTabId = next;
    }catch(_){ }
  }

  function _isPaneActive(){
    try{
      const sidePane = document.getElementById('sidePane');
      const k = String(sidePane ? sidePane.getAttribute('data-pane') : '').toLowerCase();
      return k === 'importtabs';
    }catch(_){ return false; }
  }

  function _setBtnPressed(btn, pressed){
    if (!btn) return;
    try{ btn.setAttribute('aria-pressed', pressed ? 'true' : 'false'); }catch(_){ }
  }

  function _syncHeaderButtons(els){
    const canAll = !!(state.meta && state.meta.can_all_users);
    try{
      if (els.btnAllUsers){
        els.btnAllUsers.disabled = !canAll;
        els.btnAllUsers.title = (!canAll) ? 'Guest cannot view other users' : '';
      }
    }catch(_){ }
    _setBtnPressed(els.btnThisUser, state.scope === 'this');
    _setBtnPressed(els.btnAllUsers, state.scope === 'all');
    _setBtnPressed(els.btnThirdParty, false);
  }

  function _syncTitle(els){
    if (!els.cardTitle) return;
    if (state.scope === 'all'){
      els.cardTitle.textContent = 'Import tabs (all users)';
      return;
    }
    const u = (state.meta && state.meta.current_user) ? String(state.meta.current_user) : '';
    els.cardTitle.textContent = `Import tabs (${u || 'user'})`;
  }

  function _syncSelectedCount(els){
    if (!els.selectedCount) return;
    const n = state.selected.size;
    els.selectedCount.textContent = `${n} tab${n === 1 ? '' : 's'} selected`;
  }

  function _clearSelectionUi(els){
    state.selected.clear();
    try{
      if (els && els.tbody){
        const trs = els.tbody.querySelectorAll('tr.md-selected');
        for (const tr of trs) tr.classList.remove('md-selected');
      }
    }catch(_){ }
    _syncSelectedCount(els);
    _syncActionButtons(els);
  }

  function _selectedRows(){
    const sel = state.selected;
    const out = [];
    try{
      for (const r of (Array.isArray(state.rows) ? state.rows : [])){
        const key = (r && r.key != null) ? String(r.key) : '';
        if (!key) continue;
        if (!sel.has(key)) continue;
        out.push(r);
      }
    }catch(_){ }
    return out;
  }

  function _allSelectedOwnedByCurrentUser(){
    const cur = (state.meta && state.meta.current_user) ? String(state.meta.current_user) : '';
    const rows = _selectedRows();
    if (!rows.length) return false;
    return rows.every(r => String(r && r.owner || '') === cur);
  }

  function _syncActionButtons(els){
    const rows = _selectedRows();
    const n = rows.length;
    const busy = !!state.busy;
    const owned = _allSelectedOwnedByCurrentUser();
    const anyHidden = rows.some(r => String(r && r.visibility || '').toLowerCase() === 'hidden');
    const anyOpen = rows.some(r => String(r && r.visibility || '').toLowerCase() !== 'hidden');

    const set = (btn, on, disabledTitle) => {
      if (!btn) return;
      btn.disabled = !on;
      // Best-effort tooltip: many browsers don't show `title` on disabled buttons,
      // but it's still helpful in environments where it works.
      try{
        btn.title = (!on && disabledTitle) ? String(disabledTitle) : '';
      }catch(_){ }
    };

    const whyBusy = 'Please wait until the current action finishes.';
    const whySelect = 'Select one or more tabs.';
    const whyOwned = 'Only your own tabs can be modified (hide/unhide/delete).';

    const whyNoOpen = 'Select at least one Visible tab to Hide.';
    const whyNoHidden = 'Select at least one Hidden tab to Unhide.';

    set(els.btnDisplay, !busy && n > 0, busy ? whyBusy : (!n ? whySelect : ''));
    set(els.btnCopy, !busy && n > 0, busy ? whyBusy : (!n ? whySelect : ''));
    set(els.btnDelete, !busy && n > 0 && owned, busy ? whyBusy : (!n ? whySelect : (!owned ? whyOwned : '')));
    set(els.btnHide, !busy && n > 0 && owned && anyOpen, busy ? whyBusy : (!n ? whySelect : (!owned ? whyOwned : (!anyOpen ? whyNoOpen : ''))));
    set(els.btnUnhide, !busy && n > 0 && owned && anyHidden, busy ? whyBusy : (!n ? whySelect : (!owned ? whyOwned : (!anyHidden ? whyNoHidden : ''))));
  }

	  function _buildDisplayRows(query, activeSet){
	    const q0 = String(query || '').trim().toLowerCase();
	    const q = q0.replace(/\s+/g, ' ');
	    const src = Array.isArray(state.rows) ? state.rows : [];
	    if (!src.length) return [];

	    const set = (activeSet instanceof Set) ? activeSet : _getUiOpenTabIdSet();
	    let rows = src;
	    if (q){
	      // Special-case to avoid substring collisions ("Active" is inside "Not Active").
	      if (q === 'active'){
	        rows = src.filter(r => _uiStatusForTabId(r && r.tab_id, set).active);
	      } else if (q === 'not active' || q === 'notactive' || q === 'not-active' || q === 'inactive'){
	        rows = src.filter(r => !_uiStatusForTabId(r && r.tab_id, set).active);
	      } else {
	        rows = src.filter(r => {
	          if (_rowSearchBlob(r).includes(q)) return true;
	          try{
	            return _uiStatusForTabId(r && r.tab_id, set).text.toLowerCase().includes(q);
	          }catch(_){
	            return false;
	          }
	        });
	      }
	    }
	    return _sortedCopy(rows, set);
	  }

  function _syncSortIndicators(els){
    const row = els && els.theadRow;
    if (!row) return;
    const ths = Array.from(row.children || []);
    const idx = (state && state.sort && Number.isInteger(state.sort.idx)) ? state.sort.idx : null;
    const asc = !!(state && state.sort && state.sort.asc);
    for (let i = 0; i < ths.length; i++){
      const th = ths[i];
      if (!th) continue;
      th.classList.remove('sort-asc', 'sort-desc');
      try{ th.setAttribute('aria-sort', (idx === i) ? (asc ? 'ascending' : 'descending') : 'none'); }catch(_){ }
    }
    if (idx != null && ths[idx]){
      ths[idx].classList.add(asc ? 'sort-asc' : 'sort-desc');
    }
  }

  function _renderTablePreserveScroll(els){
    const sc = els && els.scroller;
    const top = sc ? sc.scrollTop : null;
    const left = sc ? sc.scrollLeft : null;
    _renderTable(els);
    try{
      if (sc && top != null) sc.scrollTop = top;
      if (sc && left != null) sc.scrollLeft = left;
    }catch(_){ }
  }

  function _renderTable(els){
    const tbody = els.tbody;
    if (!tbody) return;

	    const q = els.searchInp ? String(els.searchInp.value || '') : '';
	    state.lastQuery = q;
	    const activeSet = _getUiOpenTabIdSet();
	    const rows = _buildDisplayRows(q, activeSet);

	    _syncSortIndicators(els);

	    tbody.innerHTML = '';
    if (els.emptyEl){
      els.emptyEl.style.display = rows.length ? 'none' : '';
    }
    if (!rows.length) return;

    const frag = document.createDocumentFragment();
    let idx = 1;
    for (const r0 of rows){
      const r = (r0 && typeof r0 === 'object') ? r0 : {};
      const key = (r.key != null) ? String(r.key) : '';
      const tr = document.createElement('tr');
      tr.dataset.key = key;
      if (key && state.selected.has(key)) tr.classList.add('md-selected');

      const tabIdNum = (r.tab_id != null) ? Number(r.tab_id) : null;
      const tabIdPad = (tabIdNum != null && Number.isFinite(tabIdNum)) ? _pad8(tabIdNum) : null;
      if (tabIdNum != null && Number.isFinite(tabIdNum) && tabIdNum > 0){
        tr.dataset.tabId = String(Math.floor(tabIdNum));
      }
      const uiStatus = _uiStatusForTabId(tabIdNum, activeSet);

	      const cells = [
	        String(idx),
	        _fmtOrNA(r.tab_name),
	        uiStatus.text,
	        _fmtOrNA(_visibilityLabel(r.visibility)),
	        _fmtOrNA(r.created_by),
	        _fmtOrNA(r.created_on),
	        _fmtOrNA(r.modified_by),
	        _fmtOrNA(r.modified_on),
	        tabIdPad ? tabIdPad : 'not available',
      ];
      for (let i = 0; i < cells.length; i++){
        const txt = cells[i];
        const td = document.createElement('td');
        td.textContent = txt;
        if (i === 2){
          td.classList.add('md-importtabs-ui-status');
          td.classList.toggle('md-importtabs-ui-active', uiStatus.active);
          td.classList.toggle('md-importtabs-ui-inactive', !uiStatus.active);
        }
        tr.appendChild(td);
      }
      frag.appendChild(tr);
      idx++;
    }
    tbody.appendChild(frag);
    _syncActionButtons(els);
  }

  async function _refreshList(els, opts){
    let data = null;
    try{
      data = await _postJson(API_LIST, { scope: state.scope });
    }catch(e){
      _toast(`Import tabs listing failed: ${String(e && e.message ? e.message : e)}`);
      return;
    }

    try{
      state.meta = {
        mode: String(data.mode || 'pending'),
        current_user: (data.current_user == null) ? '' : String(data.current_user),
        can_all_users: !!data.can_all_users,
      };
    }catch(_){
      state.meta = { mode:'pending', current_user:'', can_all_users:false };
    }

    // Enforce guest restrictions.
    if (String(state.meta.mode || '').toLowerCase() === 'guest'){
      state.scope = 'this';
    }

    state.rows = Array.isArray(data.rows) ? data.rows : [];
    const selKeys = (opts && Array.isArray(opts.selectedKeys)) ? opts.selectedKeys : null;
    state.selected.clear();
    if (selKeys){
      try{
        for (const k of selKeys){
          const s = (k == null) ? '' : String(k).trim();
          if (!s) continue;
          state.selected.add(s);
        }
      }catch(_){ }
    }
    _syncHeaderButtons(els);
    _syncTitle(els);
    _syncSelectedCount(els);
    _renderTable(els);
  }

  async function _ensureFolder(){
    try{
      const data = await _postJson(API_INIT, {});
      try{
        _bumpNextTabId(data.max_tab_id);
      }catch(_){ }
      return data;
    }catch(_){
      return null;
    }
  }

  _onReady(() => {
    const els = {
      btnThisUser: document.getElementById('btnImportTabsThisUser'),
      btnAllUsers: document.getElementById('btnImportTabsAllUsers'),
      btnThirdParty: document.getElementById('btnImportTabsThirdParty'),
      cardTitle: document.getElementById('importTabsCardTitle'),
      searchInp: document.getElementById('importTabsSearch'),
      selectedCount: document.getElementById('importTabsSelectedCount'),
      tbody: document.getElementById('importTabsTbody'),
      emptyEl: document.getElementById('importTabsEmpty'),
      scroller: document.querySelector('.md-importtabs-card .md-importtabs-scroller'),
      theadRow: document.querySelector('.md-importtabs-card .md-importtabs-table thead tr'),
      btnDelete: document.getElementById('btnImportTabsDelete'),
      btnCopy: document.getElementById('btnImportTabsCopy'),
      btnHide: document.getElementById('btnImportTabsHide'),
      btnUnhide: document.getElementById('btnImportTabsUnhide'),
      btnDisplay: document.getElementById('btnImportTabsDisplay'),
    };

    _syncActionButtons(els);

    if (els.searchInp){
      els.searchInp.addEventListener('input', () => {
        _syncSelectedCount(els);
        _renderTable(els);
      });
    }

    if (els.theadRow){
      els.theadRow.addEventListener('dblclick', (ev) => {
        try{ if (ev && ev.button !== 0) return; }catch(_){ }
        const th = ev && ev.target && ev.target.closest ? ev.target.closest('th') : null;
        if (!th || !els.theadRow || th.parentElement !== els.theadRow) return;
        const ths = Array.from(els.theadRow.children || []);
        const idx = ths.indexOf(th);
        if (idx < 0) return;

        if (state.sort.idx === idx) state.sort.asc = !state.sort.asc;
        else { state.sort.idx = idx; state.sort.asc = true; }

        try{ ev.preventDefault(); }catch(_){ }
        _renderTablePreserveScroll(els);
      });
    }

    if (els.tbody){
      els.tbody.addEventListener('click', (ev) => {
        const tr = ev && ev.target && ev.target.closest ? ev.target.closest('tr[data-key]') : null;
        if (!tr) return;
        const key = String(tr.dataset.key || '');
        if (!key) return;
        if (state.selected.has(key)) state.selected.delete(key);
        else state.selected.add(key);
        _syncSelectedCount(els);
        _renderTable(els);
      });
    }

    async function _doDisplay(){
      const keys = Array.from(state.selected);
      if (!keys.length) return;
      state.busy = true;
      _syncActionButtons(els);
      try{
        // Preserve list order (stable).
        const ordered = [];
        for (const r of (Array.isArray(state.rows) ? state.rows : [])){
          const k = (r && r.key != null) ? String(r.key) : '';
          if (k && state.selected.has(k)) ordered.push(k);
        }
        const orderedKeys = ordered.length ? ordered : keys;

        const keysToLoad = orderedKeys.slice();

        const payload = await _postJson(API_LOAD, { keys: keysToLoad });
        _bumpNextTabId(payload.max_tab_id);

        const tabsArr = Array.isArray(payload.tabs) ? payload.tabs : [];
        const keyMap = (payload.key_map && typeof payload.key_map === 'object') ? payload.key_map : {};

        // Bind displayed tab IDs to their storage owner so autosave can write back
        // into the correct `moldes_tabs_<owner>/` folder (including foreign tabs).
        try{
          if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.setOwner === 'function'){
            const orderKeys = keysToLoad;
            for (let i = 0; i < tabsArr.length && i < orderKeys.length; i++){
              const t = tabsArr[i];
              const tabId = (t && t.id != null) ? Number(t.id) : null;
              if (!Number.isFinite(Number(tabId)) || Number(tabId) <= 0) continue;

              const k0 = String(orderKeys[i] || '');
              const mapped = (k0 && Object.prototype.hasOwnProperty.call(keyMap, k0)) ? String(keyMap[k0] || '') : '';
              const rk = mapped || k0;
              const owner = String(rk.split('|')[0] || '').trim();
              if (!owner) continue;
              window.MD_TABS_AUTOSAVE.setOwner(Number(tabId), owner, { saved:true });
            }
          }
        }catch(_){ }

        const nextSel = [];
        for (const k of keysToLoad){
          const mapped = (k && Object.prototype.hasOwnProperty.call(keyMap, k)) ? String(keyMap[k] || '') : '';
          nextSel.push(mapped || k);
        }

        if (!tabsArr.length){
          _toast('Nothing to display.');
          return;
        }
        const obj = { __type:'moldes_export', version: 999, timestamp: new Date().toISOString(), user:'', tabs: tabsArr };
        let didDisplay = false;
        try{
          if (typeof window.mdImportTabsFromObject === 'function'){
            await window.mdImportTabsFromObject(obj, { preserveTabIds:true, source:'import_tabs_display' });
            didDisplay = true;
          } else {
            _toast('Import helper not available. (mdImportTabsFromObject)');
          }
        }catch(e){
          _toast(`Display failed: ${String(e && e.message ? e.message : e)}`);
        }

        // Refresh list (migration may have created new files); keep selection mapped unless the display succeeded.
        if (didDisplay){
          _clearSelectionUi(els);
          await _refreshList(els, { selectedKeys: [] });
        } else {
          await _refreshList(els, { selectedKeys: nextSel });
        }
      }catch(e){
        _toast(`Display failed: ${String(e && e.message ? e.message : e)}`);
      }finally{
        state.busy = false;
        _syncActionButtons(els);
      }
    }

    async function _doCopy(){
      const keys = Array.from(state.selected);
      if (!keys.length) return;
      state.busy = true;
      _syncActionButtons(els);
      try{
        const payload = await _postJson(API_COPY, { keys });
        _bumpNextTabId(payload.max_tab_id);
        const created = Array.isArray(payload.created) ? payload.created : [];
        const newKeys = created.map(x => (x && x.new_key != null) ? String(x.new_key) : '').filter(Boolean);
        try{ _toast(`Copied ${newKeys.length} tab(s).`); }catch(_){ }
        await _refreshList(els, { selectedKeys: newKeys });
      }catch(e){
        _toast(`Copy failed: ${String(e && e.message ? e.message : e)}`);
      }finally{
        state.busy = false;
        _syncActionButtons(els);
      }
    }

    async function _doVisibility(hidden){
      const keys = Array.from(state.selected);
      if (!keys.length) return;
      state.busy = true;
      _syncActionButtons(els);
      try{
        const payload = await _postJson(API_VIS, { keys, hidden: !!hidden });
        const keyMap = (payload.key_map && typeof payload.key_map === 'object') ? payload.key_map : {};
        const nextSel = [];
        for (const k of keys){
          const mapped = (k && Object.prototype.hasOwnProperty.call(keyMap, k)) ? String(keyMap[k] || '') : '';
          nextSel.push(mapped || k);
        }
        await _refreshList(els, { selectedKeys: nextSel });
      }catch(e){
        _toast(`${hidden ? 'Hide' : 'Unhide'} failed: ${String(e && e.message ? e.message : e)}`);
      }finally{
        state.busy = false;
        _syncActionButtons(els);
      }
    }

    async function _doDelete(){
      const keys = Array.from(state.selected);
      if (!keys.length) return;
      try{
        const ok = confirm(`Delete ${keys.length} tab(s)?\n\nThis will move their JSON file(s) into: moldes_tabs_deleted/${state.meta.current_user}/`);
        if (!ok) return;
      }catch(_){ }
      state.busy = true;
      _syncActionButtons(els);
      try{
        await _postJson(API_DELETE, { keys });
        state.selected.clear();
        await _refreshList(els, { selectedKeys: [] });
      }catch(e){
        _toast(`Delete failed: ${String(e && e.message ? e.message : e)}`);
      }finally{
        state.busy = false;
        _syncActionButtons(els);
      }
    }

    if (els.btnThisUser){
      els.btnThisUser.addEventListener('click', () => {
        state.scope = 'this';
        _syncHeaderButtons(els);
        _syncTitle(els);
        void _refreshList(els);
      });
    }

    if (els.btnAllUsers){
      els.btnAllUsers.addEventListener('click', () => {
        if (els.btnAllUsers.disabled){
          _toast('Guest cannot view other users.');
          return;
        }
        state.scope = 'all';
        _syncHeaderButtons(els);
        _syncTitle(els);
        void _refreshList(els);
      });
    }

	    if (els.btnThirdParty){
	      els.btnThirdParty.addEventListener('click', () => {
	        try{
	          if (typeof window.mdOpenThirdPartyImportPicker === 'function'){
	            window.mdOpenThirdPartyImportPicker();
	            return;
	          }
	        }catch(_){ }
	        try{
	          if (typeof window.mdOpenJsonImportPicker === 'function'){
	            window.mdOpenJsonImportPicker();
	            return;
	          }
        }catch(_){ }
        try{
          const inp = document.getElementById('importFile');
          if (inp){
            inp.value = '';
            inp.click();
          }
        }catch(_){ }
      });
    }

    if (els.btnDisplay) els.btnDisplay.addEventListener('click', () => { void _doDisplay(); });
    if (els.btnCopy) els.btnCopy.addEventListener('click', () => { void _doCopy(); });
    if (els.btnHide) els.btnHide.addEventListener('click', () => { void _doVisibility(true); });
    if (els.btnUnhide) els.btnUnhide.addEventListener('click', () => { void _doVisibility(false); });
    if (els.btnDelete) els.btnDelete.addEventListener('click', () => { void _doDelete(); });

    // Ensure folder exists shortly after auth becomes non-pending.
    window.addEventListener('md-auth-changed', () => {
      try{
        const st = (window.MD_AUTH_STATE && typeof window.MD_AUTH_STATE === 'object') ? window.MD_AUTH_STATE : {};
        const mode = String(st.mode || 'pending').toLowerCase();
        if (mode === 'pending') return;
      }catch(_){ return; }
      void _ensureFolder();
      if (_isPaneActive()) void _refreshList(els);
    });

    // Refresh list whenever the side pane switches to Import Tabs.
    try{
      const sidePane = document.getElementById('sidePane');
      if (sidePane && typeof MutationObserver !== 'undefined'){
        const obs = new MutationObserver(() => {
          if (!_isPaneActive()) return;
          void _refreshList(els);
        });
        obs.observe(sidePane, { attributes:true, attributeFilter:['data-pane'] });
      }
    }catch(_){ }

    // Refresh when third-party imports save new owned tabs to disk.
    try{
      document.addEventListener('md:tabs-storage-updated', () => {
        if (!_isPaneActive()) return;
        void _refreshList(els, { selectedKeys: Array.from(state.selected) });
      });
    }catch(_){ }

    // Keep UI Status in sync with the tab strip (open tabs).
    try{
      let pending = false;
      const schedule = () => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
          pending = false;
          if (!_isPaneActive()) return;
          if (state && state.sort && state.sort.idx === 2){
            _renderTablePreserveScroll(els);
          } else {
            _syncUiStatusCells(els);
          }
        });
      };

      const strip = document.getElementById('tabStrip');
      if (strip && typeof MutationObserver !== 'undefined'){
        const obs = new MutationObserver(() => schedule());
        obs.observe(strip, { childList:true, subtree:true, attributes:true, attributeFilter:['class','data-tab-id'] });
      }
      document.addEventListener('md:tab-snapshot-applied', () => schedule());
    }catch(_){ }

    // If already authenticated (autologin) and pane is visible, hydrate.
    try{
      const st = (window.MD_AUTH_STATE && typeof window.MD_AUTH_STATE === 'object') ? window.MD_AUTH_STATE : {};
      const mode = String(st.mode || 'pending').toLowerCase();
      if (mode !== 'pending'){
        void _ensureFolder();
        if (_isPaneActive()) void _refreshList(els);
      }
    }catch(_){ }
  });
})();
