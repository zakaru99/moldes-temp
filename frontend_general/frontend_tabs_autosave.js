// MD_FILE_VERSION: 1.0.006 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== Autosave per-tab JSONs (debounced) =====
(function initTabsAutosave(){
  const API_SAVE = '/tabs/save';
  const SAVE_DEBOUNCE_MS = 1000;

  const _ownersByTabId = new Map();   // tabId -> ownerSuffix (folder suffix; also filename owner segment)
  const _savedOnce = new Set();       // tabId that already exists on disk (or has been saved at least once)
  const _timers = new Map();          // tabId -> timeoutId
  const _inFlight = new Map();        // tabId -> Promise

  function _normSuffix(v){
    const s = (v == null) ? '' : String(v).trim();
    return s.replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
  }

  function _currentUserSuffix(){
    try{
      const st = (window.MD_AUTH_STATE && typeof window.MD_AUTH_STATE === 'object') ? window.MD_AUTH_STATE : {};
      const mode = String(st.mode || 'pending').trim().toLowerCase();
      if (mode === 'guest') return 'guest';
      if (mode === 'user') return _normSuffix(st.user || '');
    }catch(_){ }
    return '';
  }

  function _isAuthReady(){
    try{
      const st = (window.MD_AUTH_STATE && typeof window.MD_AUTH_STATE === 'object') ? window.MD_AUTH_STATE : {};
      const mode = String(st.mode || 'pending').trim().toLowerCase();
      return mode !== 'pending';
    }catch(_){
      return false;
    }
  }

  function _isImportLocked(){
    try{
      return !!(window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive());
    }catch(_){
      return false;
    }
  }

  function _getTabById(tabId){
    try{
      if (typeof tabs !== 'undefined' && Array.isArray(tabs)){
        return tabs.find(t => t && t.id === tabId) || null;
      }
    }catch(_){ }
    return null;
  }

  function _tabStorageRevision(tab){
    try{
      const n = Math.floor(Number(tab && tab._storageRevision));
      if (Number.isFinite(n) && n >= 0) return n;
    }catch(_){ }
    return 0;
  }

  function _setTabStorageRevision(tabId, revision){
    const id = Number(tabId);
    const rev = Math.floor(Number(revision));
    if (!Number.isFinite(id) || id <= 0) return;
    if (!Number.isFinite(rev) || rev < 0) return;
    const tab = _getTabById(id);
    if (!tab) return;
    try{ tab._storageRevision = rev; }catch(_){ }
  }

  function _applyRevisionMap(mapObj){
    if (!mapObj || typeof mapObj !== 'object') return;
    try{
      for (const k of Object.keys(mapObj)){
        const id = Math.floor(Number(k));
        const rev = Math.floor(Number(mapObj[k]));
        if (!Number.isFinite(id) || id <= 0) continue;
        if (!Number.isFinite(rev) || rev < 0) continue;
        _setTabStorageRevision(id, rev);
        _savedOnce.add(id);
      }
    }catch(_){ }
  }

  function _applyOwnerMap(mapObj){
    if (!mapObj || typeof mapObj !== 'object') return;
    if (!window.MD_TABS_AUTOSAVE || typeof window.MD_TABS_AUTOSAVE.setOwner !== 'function') return;
    try{
      for (const k of Object.keys(mapObj)){
        const id = Math.floor(Number(k));
        if (!Number.isFinite(id) || id <= 0) continue;
        const owner = _normSuffix(mapObj[k]);
        if (!owner) continue;
        window.MD_TABS_AUTOSAVE.setOwner(id, owner, { saved:true });
      }
    }catch(_){ }
  }

  function _notifyConflicts(conflicts){
    const rows = Array.isArray(conflicts) ? conflicts : [];
    if (!rows.length) return;
    const c = rows.length;
    const msg = (c === 1)
      ? 'A concurrent edit was detected. Your changes were saved as a conflict copy.'
      : `${c} concurrent edits were detected. Your changes were saved as conflict copies.`;
    try{
      if (typeof showInfoToast === 'function') showInfoToast(msg);
      else console.warn(msg);
    }catch(_){ }
  }

  function _hasCompounds(tab){
    try{
      const rows = (tab && Array.isArray(tab.rows)) ? tab.rows : [];
      for (const r of rows){
        const smi = (r && r.smiles != null) ? String(r.smiles).trim() : '';
        if (smi) return true;
      }
    }catch(_){ }
    return false;
  }

  async function _saveTabNow(tabId){
    const id = Number(tabId);
    if (!Number.isFinite(id) || id <= 0) return { ok:false, error:'bad_tab_id' };

    if (_inFlight.has(id)){
      try{ return await _inFlight.get(id); }catch(_){ return { ok:false, error:'save_in_flight' }; }
    }

    const task = (async () => {
      const tab = _getTabById(id);
      if (!tab) return { ok:false, error:'tab_not_found' };

      // Ensure the active tab's in-memory state is snapped into `tabs[]` before exporting.
      try{
        if (typeof getActiveTab === 'function'){
          const cur = getActiveTab();
          if (cur && cur.id === id && typeof snapshotActiveTab === 'function'){
            snapshotActiveTab(cur);
          }
        }
      }catch(_){ }

      if (!_isAuthReady()) return { ok:false, error:'not_ready' };
      if (_isImportLocked()) return { ok:false, error:'import_locked' };

      const owner = _ownersByTabId.get(id) || _currentUserSuffix();
      if (!owner) return { ok:false, error:'no_owner' };

      // Skip creating new on-disk tabs that are still empty (unless already saved once).
      if (!_savedOnce.has(id) && !_hasCompounds(tab)){
        return { ok:true, skipped:true, reason:'empty_new_tab' };
      }

      let exportTab = null;
      try{
        if (typeof buildJsonSnapshot === 'function'){
          const text = buildJsonSnapshot([tab]);
          const obj = JSON.parse(String(text || ''));
          const arr = (obj && Array.isArray(obj.tabs)) ? obj.tabs : [];
          exportTab = arr.length ? arr[0] : null;
        }
      }catch(_){ exportTab = null; }

      if (!exportTab || typeof exportTab !== 'object') return { ok:false, error:'export_failed' };
      const baseRevision = _tabStorageRevision(tab);
      try{ exportTab.base_revision = baseRevision; }catch(_){ }

      try{
        try{
          if (typeof checkServer === 'function'){
            const ok = await checkServer(true);
            if (!ok) return { ok:false, error:'server_offline' };
          }
        }catch(_){ }

        const resp = await fetch(API_SAVE, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ tabs: [exportTab], owners: { [String(id)]: String(owner) } }),
        });
        const data = await resp.json().catch(() => null);
        if (!resp.ok || !data || !data.ok){
          const err = (data && data.error) ? String(data.error) : ('HTTP ' + resp.status);
          throw new Error(err);
        }
        const conflicts = Array.isArray(data.conflicts) ? data.conflicts : [];
        const ownerMap = (data && data.owner_map && typeof data.owner_map === 'object') ? data.owner_map : null;
        const revisionMap = (data && data.revision_map && typeof data.revision_map === 'object') ? data.revision_map : null;
        let effectiveId = id;
        try{
          const idMap = (data && data.id_map && typeof data.id_map === 'object') ? data.id_map : null;
          if (idMap){
            const mapped = Math.floor(Number(idMap[String(id)]));
            if (Number.isFinite(mapped) && mapped > 0) effectiveId = mapped;
            if (typeof applyTabIdMap === 'function'){
              applyTabIdMap(idMap);
            }
          }
        }catch(_){ }
        try{ _applyOwnerMap(ownerMap); }catch(_){ }
        try{ _applyRevisionMap(revisionMap); }catch(_){ }
        if (!revisionMap){
          try{
            const fallbackNext = Math.max(0, baseRevision + 1);
            _setTabStorageRevision(effectiveId, fallbackNext);
          }catch(_){ }
        }
        try{ _notifyConflicts(conflicts); }catch(_){ }
        _savedOnce.add(effectiveId);
        try{
          if (Number.isFinite(Number(data.max_tab_id)) && typeof nextTabId !== 'undefined'){
            const mx = Math.max(0, Math.floor(Number(data.max_tab_id)));
            nextTabId = Math.max(Number(nextTabId) || 1, mx + 1);
          }
        }catch(_){ }
        try{
          document.dispatchEvent(new CustomEvent('md:tabs-storage-updated', { detail: { saved: Array.isArray(data.saved) ? data.saved.length : 0, autosave:true } }));
        }catch(_){ }
        return { ok:true, saved: Array.isArray(data.saved) ? data.saved.length : 0 };
      }catch(e){
        return { ok:false, error:String(e && e.message ? e.message : e) };
      }
    })().finally(() => { _inFlight.delete(id); });

    _inFlight.set(id, task);
    return task;
  }

  function markSaved(tabId){
    const id = Number(tabId);
    if (!Number.isFinite(id) || id <= 0) return;
    _savedOnce.add(id);
  }

  function setOwner(tabId, ownerSuffix, opts){
    const id = Number(tabId);
    if (!Number.isFinite(id) || id <= 0) return;
    const owner = _normSuffix(ownerSuffix);
    if (!owner) return;
    _ownersByTabId.set(id, owner);
    const o = (opts && typeof opts === 'object') ? opts : {};
    if (o.saved === true) _savedOnce.add(id);
  }

  function remapTabId(oldId, newId){
    const a = Math.floor(Number(oldId));
    const b = Math.floor(Number(newId));
    if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0 || a === b) return false;

    try{
      if (_ownersByTabId.has(a)){
        const owner = _ownersByTabId.get(a);
        _ownersByTabId.delete(a);
        if (owner != null) _ownersByTabId.set(b, owner);
      }
    }catch(_){ }

    try{
      if (_savedOnce.has(a)){
        _savedOnce.delete(a);
        _savedOnce.add(b);
      }
    }catch(_){ }

    try{
      const t = _timers.get(a);
      if (t != null){
        clearTimeout(t);
        _timers.delete(a);
        markDirty(b);
      }
    }catch(_){ }

    return true;
  }

  function getOwner(tabId){
    const id = Number(tabId);
    if (!Number.isFinite(id) || id <= 0) return '';
    return _ownersByTabId.get(id) || _currentUserSuffix();
  }

  function markDirty(tabId){
    const id = Number(tabId);
    if (!Number.isFinite(id) || id <= 0) return;
    // Reset timer (debounce)
    try{
      const t = _timers.get(id);
      if (t != null) clearTimeout(t);
    }catch(_){ }

    const to = setTimeout(async () => {
      _timers.delete(id);
      await _saveTabNow(id);
    }, SAVE_DEBOUNCE_MS);
    _timers.set(id, to);
  }

  async function flush(tabId){
    const id = Number(tabId);
    if (!Number.isFinite(id) || id <= 0) return { ok:false, error:'bad_tab_id' };
    try{
      const t = _timers.get(id);
      if (t != null) clearTimeout(t);
    }catch(_){ }
    _timers.delete(id);
    return await _saveTabNow(id);
  }

  async function flushAll(){
    const ids = Array.from(_timers.keys());
    for (const id of ids){
      try{ await flush(id); }catch(_){ }
    }
  }

  // Main signal: row epoch bumps after most mutations (row edits, imports, etc.)
  document.addEventListener('md:rows-epoch-bumped', (ev) => {
    try{
      const tabId = ev && ev.detail && (ev.detail.tabId != null) ? Number(ev.detail.tabId) : null;
      if (tabId != null) markDirty(tabId);
    }catch(_){ }
  });

  // Best-effort save on page close (no prompts).
  window.addEventListener('beforeunload', () => {
    try{
      // Cannot reliably await async here; this just triggers immediate saves.
      void flushAll();
    }catch(_){ }
  });

  window.MD_TABS_AUTOSAVE = { markDirty, flush, flushAll, setOwner, getOwner, markSaved, remapTabId };
})();