// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== Tabs (multi-worksheet support) =====
// Each tab owns its own grid state snapshot; globals (state, sortSpec, etc.)
// always reflect the active tab.
let tabs = [];
let activeTabId = null;
let nextTabId = 1;
let _tabIdReserveInFlight = null;

function _tabIdAuthReady(){
  try{
    const st = (window.MD_AUTH_STATE && typeof window.MD_AUTH_STATE === 'object') ? window.MD_AUTH_STATE : null;
    const mode = String((st && st.mode) || 'pending').toLowerCase();
    return mode !== 'pending';
  }catch(_){
    return false;
  }
}

function _fallbackTabIdAlloc(){
  const n = Number(nextTabId);
  if (!Number.isFinite(n) || n <= 0){
    nextTabId = 2;
    return 1;
  }
  const out = Math.max(1, Math.floor(n));
  nextTabId = out + 1;
  return out;
}

function _normalizeTabIdSource(raw, fallback){
  const base = String((raw == null) ? '' : raw).trim().toLowerCase();
  if (base === 'reserved' || base === 'fallback' || base === 'preserved') return base;
  const fb = String((fallback == null) ? '' : fallback).trim().toLowerCase();
  if (fb === 'reserved' || fb === 'fallback' || fb === 'preserved') return fb;
  return 'fallback';
}

function _nextTabUid(){
  try{
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function'){
      return `tabuid_${String(crypto.randomUUID()).replace(/[^A-Za-z0-9_-]/g, '')}`;
    }
  }catch(_){ }
  try{
    const a = Math.floor(Date.now()).toString(36);
    const b = Math.floor((Math.random() * 0xFFFFFFFF) >>> 0).toString(36);
    const c = Math.floor((Math.random() * 0xFFFFFFFF) >>> 0).toString(36);
    return `tabuid_${a}_${b}_${c}`;
  }catch(_){
    return `tabuid_${Date.now()}`;
  }
}

function _importLockRemapTabId(oldId, newId){
  try{
    const locks = (window && window.MD_LOCKS && typeof window.MD_LOCKS === 'object') ? window.MD_LOCKS : null;
    const imp = (locks && locks.import && typeof locks.import === 'object') ? locks.import : null;
    if (!imp) return;
    if (Number(imp.tabId) === Number(oldId)) imp.tabId = Number(newId);
  }catch(_){ }
}

function applyTabIdMap(idMap, opts){
  const mapObj = (idMap && typeof idMap === 'object') ? idMap : null;
  if (!mapObj) return { changed:false, pairs:[] };
  const pairs = [];
  try{
    for (const k of Object.keys(mapObj)){
      const oldId = Math.floor(Number(k));
      const newId = Math.floor(Number(mapObj[k]));
      if (!Number.isFinite(oldId) || !Number.isFinite(newId)) continue;
      if (oldId <= 0 || newId <= 0 || oldId === newId) continue;
      pairs.push([oldId, newId]);
    }
  }catch(_){ }
  if (!pairs.length) return { changed:false, pairs:[] };

  let changed = false;
  for (const [oldId, newId] of pairs){
    try{
      const tab = tabs.find(t => t && Number(t.id) === Number(oldId));
      if (tab){
        tab.id = Number(newId);
        try{ tab._tabIdSource = 'reserved'; }catch(_){ }
        changed = true;
      }
    }catch(_){ }
    try{
      if (Number(activeTabId) === Number(oldId)){
        activeTabId = Number(newId);
        changed = true;
      }
    }catch(_){ }
    try{ _importLockRemapTabId(oldId, newId); }catch(_){ }
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.remapTabId === 'function'){
        window.MD_TABS_AUTOSAVE.remapTabId(Number(oldId), Number(newId));
      }
    }catch(_){ }
    try{
      document.dispatchEvent(new CustomEvent('md:tab-id-remapped', { detail: { oldId: Number(oldId), newId: Number(newId) } }));
    }catch(_){ }
  }

  try{
    const maxMapped = Math.max(...pairs.map(p => Number(p[1])));
    if (Number.isFinite(maxMapped)) nextTabId = Math.max(Number(nextTabId) || 1, Math.floor(maxMapped) + 1);
  }catch(_){ }

  const o = (opts && typeof opts === 'object') ? opts : {};
  if (changed && o.render !== false){
    try{ renderTabStrip(); }catch(_){ }
    try{ render(); }catch(_){ }
  }
  return { changed, pairs };
}

async function reserveNextTabIds(count, opts){
  let n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n <= 0) n = 1;
  n = Math.max(1, Math.min(2000, n));

  // Before auth is ready we cannot reserve on the server; use local fallback.
  if (!_tabIdAuthReady()){
    const ids = [];
    for (let i = 0; i < n; i++) ids.push(_fallbackTabIdAlloc());
    return ids;
  }

  const o = (opts && typeof opts === 'object') ? opts : {};
  const reason = String(o.reason || '').trim();
  const reqBody = { count: n };
  if (reason) reqBody.reason = reason;

  // Serialize reserve requests to avoid races in local tab creation flows.
  while (_tabIdReserveInFlight){
    try{ await _tabIdReserveInFlight; }catch(_){ }
  }
  let settle;
  _tabIdReserveInFlight = new Promise(resolve => { settle = resolve; });
  try{
    const resp = await fetch('/tabs/reserve_ids', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(reqBody),
      cache: 'no-store',
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data || !data.ok){
      throw new Error((data && data.error) ? String(data.error) : ('HTTP ' + resp.status));
    }
    const idsRaw = Array.isArray(data.ids) ? data.ids : [];
    const ids = [];
    for (const v of idsRaw){
      const id = Math.floor(Number(v));
      if (!Number.isFinite(id) || id <= 0) continue;
      ids.push(id);
      nextTabId = Math.max(Number(nextTabId) || 1, id + 1);
    }
    if (ids.length >= n) return ids.slice(0, n);
    // Partial/malformed payload fallback.
    while (ids.length < n) ids.push(_fallbackTabIdAlloc());
    return ids;
  }catch(_){
    const ids = [];
    for (let i = 0; i < n; i++) ids.push(_fallbackTabIdAlloc());
    return ids;
  }finally{
    try{ settle(); }catch(_){ }
    _tabIdReserveInFlight = null;
  }
}

async function reserveOneTabId(opts){
  const ids = await reserveNextTabIds(1, opts);
  return (Array.isArray(ids) && ids.length) ? Number(ids[0]) : _fallbackTabIdAlloc();
}

async function allocateNewTabId(opts){
  if (_tabIdAuthReady()){
    const id = await reserveOneTabId(opts);
    return { id: Number(id), source: 'reserved' };
  }
  return { id: _fallbackTabIdAlloc(), source: 'fallback' };
}

async function createNewTabSnapshot(name, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  let tabId = Math.floor(Number(o.id));
  let tabIdSource = '';
  if (Number.isFinite(tabId) && tabId > 0){
    tabIdSource = _normalizeTabIdSource(o.idSource, 'preserved');
  } else {
    const alloc = await allocateNewTabId({ reason: String(o.reason || 'Creating new tab') });
    tabId = Math.floor(Number(alloc.id));
    tabIdSource = _normalizeTabIdSource(o.idSource, alloc.source);
  }
  return makeEmptyTabSnapshot(name, { id: tabId, idSource: tabIdSource, tabUid: o.tabUid });
}

async function _reconcileFallbackTabIds(opts){
  if (!_tabIdAuthReady()) return { changed:false, reason:'auth_pending' };
  const pending = [];
  try{
    for (const t of (Array.isArray(tabs) ? tabs : [])){
      if (!t || typeof t !== 'object') continue;
      if (String(t._tabIdSource || '').toLowerCase() !== 'fallback') continue;
      const id = Math.floor(Number(t.id));
      if (!Number.isFinite(id) || id <= 0) continue;
      pending.push(id);
    }
  }catch(_){ }
  if (!pending.length) return { changed:false, reason:'none' };

  const alloc = await reserveNextTabIds(pending.length, { reason: 'Reconcile startup tab IDs after auth' });
  const idMap = {};
  for (let i = 0; i < pending.length; i++){
    const oldId = Math.floor(Number(pending[i]));
    const newId = Math.floor(Number((Array.isArray(alloc) ? alloc[i] : null)));
    if (!Number.isFinite(oldId) || !Number.isFinite(newId)) continue;
    if (oldId <= 0 || newId <= 0 || oldId === newId) continue;
    idMap[String(oldId)] = Number(newId);
  }
  const out = applyTabIdMap(idMap, { render: (opts && opts.render === false) ? false : true });
  if (!out.changed){
    try{
      for (const t of (Array.isArray(tabs) ? tabs : [])){
        if (!t || typeof t !== 'object') continue;
        if (String(t._tabIdSource || '').toLowerCase() !== 'fallback') continue;
        t._tabIdSource = 'reserved';
      }
    }catch(_){ }
  }
  return out;
}

window.addEventListener('md-auth-changed', () => {
  setTimeout(() => {
    try{ void _reconcileFallbackTabIds({ render:true }); }catch(_){ }
  }, 0);
});
setTimeout(() => {
  try{ void _reconcileFallbackTabIds({ render:false }); }catch(_){ }
}, 0);

// Per-tab async operation tracking (Break Down, import re-annotate, full-molecule annotate)
// Each op is bound to the tab it was started from so results never leak into other tabs,
// and can be cancelled when that tab is closed.