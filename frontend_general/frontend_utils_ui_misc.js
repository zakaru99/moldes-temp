// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ===== Side pane dashed cards: shared bottom-right vertical resizer =====
// Usage: add a `.md-card-resize-handle` inside a `.side-pane-card` and set:
//   data-md-vresizer-target="<css selector>"
// Optional:
//   data-md-vresizer-min="<px>" (otherwise uses target's computed min-height)
(function(){
  if (typeof window.mdInstallCardVerticalResizers === 'function') return;

  function _numPx(v){
    const n = parseFloat(String(v || '').trim());
    return Number.isFinite(n) ? n : null;
  }

  function _findTarget(handle, selector){
    const card = (handle && handle.closest) ? handle.closest('.side-pane-card') : null;
    let el = null;
    try{
      if (card && selector) el = card.querySelector(selector);
    }catch(_){ el = null; }
    if (!el){
      try{ el = document.querySelector(selector); }catch(_){ el = null; }
    }
    return el;
  }

  function _installOne(handle){
    if (!handle || handle._mdVResizerInstalled) return;
    const selector = String(handle.getAttribute('data-md-vresizer-target') || '').trim();
    if (!selector) return;
    const target = _findTarget(handle, selector);
    if (!target) return;

    const minAttr = _numPx(handle.getAttribute('data-md-vresizer-min'));
    const minCss = _numPx(getComputedStyle(target).minHeight);
    const minH = Math.max(0, Math.floor((minAttr != null) ? minAttr : ((minCss != null) ? minCss : 0)));

    handle._mdVResizerInstalled = true;
    if (!handle.title) handle.title = 'Drag to resize';

    handle.addEventListener('pointerdown', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      const startY = ev.clientY;

      const cs = getComputedStyle(target);
      const hCss = _numPx(cs.height);
      let startH = (hCss != null) ? hCss : (target.getBoundingClientRect().height || 0);
      startH = Math.max(minH, Math.floor(startH));

      try{ document.body.classList.add('md-card-vresizing'); }catch(_){ }

      const onMove = (e2) => {
        const dy = (e2 && Number.isFinite(e2.clientY)) ? (e2.clientY - startY) : 0;
        const nextH = Math.max(minH, Math.floor(startH + dy));
        try{ target.style.height = `${nextH}px`; }catch(_){ }
      };
      const onUp = () => {
        try{ document.removeEventListener('pointermove', onMove, true); }catch(_){ }
        try{ document.removeEventListener('pointerup', onUp, true); }catch(_){ }
        try{ document.removeEventListener('pointercancel', onUp, true); }catch(_){ }
        try{ document.body.classList.remove('md-card-vresizing'); }catch(_){ }
      };

      try{ document.addEventListener('pointermove', onMove, true); }catch(_){ }
      try{ document.addEventListener('pointerup', onUp, true); }catch(_){ }
      try{ document.addEventListener('pointercancel', onUp, true); }catch(_){ }
    });
  }

  function mdInstallCardVerticalResizers(root){
    const scope = (root && typeof root.querySelectorAll === 'function') ? root : document;
    let handles = [];
    try{
      handles = Array.from(scope.querySelectorAll('.md-card-resize-handle[data-md-vresizer-target]'));
    }catch(_){ handles = []; }
    for (const h of handles) _installOne(h);
  }

  window.mdInstallCardVerticalResizers = mdInstallCardVerticalResizers;

  function _onReady(fn){
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once:true });
    else fn();
  }
  _onReady(() => {
    try{ mdInstallCardVerticalResizers(document); }catch(_){ }
  });
})();

// Non-blocking info toast (routes to RTUMs in the top bar when available).
if (typeof window.showInfoToast !== 'function'){
  window.showInfoToast = function(msg, _ms){
    try{
      const t = (msg == null) ? '' : String(msg).trim();
      if (!t) return;
      if (window.RTUMs && typeof window.RTUMs.push === 'function') window.RTUMs.push(t);
      else console.log(t);
    }catch(_){ /* no-op */ }
  };
}

// ===== Persistent settings (Import/Performance) =====
const MD_SETTINGS_KEY = 'moldes.settings.v1';
const MD_SETTINGS_DEFAULTS = Object.freeze({
  maxRowsPerTab: 20000,
  maxTabs: 20,
});

function _clampInt(v, min, max, fallback){
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return fallback;
  if (Number.isFinite(min) && n < min) return min;
  if (Number.isFinite(max) && n > max) return max;
  return n;
}

function loadMdSettings(){
  let raw = null;
  try{ raw = localStorage.getItem(MD_SETTINGS_KEY); }catch(_){ raw = null; }
  let obj = {};
  try{
    obj = raw ? (JSON.parse(raw) || {}) : {};
  }catch(_){
    obj = {};
  }
  const merged = {
    maxRowsPerTab: _clampInt(obj.maxRowsPerTab, 1000, 200000, MD_SETTINGS_DEFAULTS.maxRowsPerTab),
    maxTabs: _clampInt(obj.maxTabs, 1, 100, MD_SETTINGS_DEFAULTS.maxTabs),
  };
  return merged;
}

function saveMdSettings(next){
  try{ localStorage.setItem(MD_SETTINGS_KEY, JSON.stringify(next || {})); }catch(_){ }
}

const MD_SETTINGS = loadMdSettings();
window.MD_SETTINGS = MD_SETTINGS;

// Bind settings UI controls (if present)
(function initSettingsUi(){
  const inpRows = document.getElementById('settingMaxRowsPerTab');
  const inpTabs = document.getElementById('settingMaxTabs');
  try{ if (inpRows) inpRows.value = String(MD_SETTINGS.maxRowsPerTab); }catch(_){ }
  try{ if (inpTabs) inpTabs.value = String(MD_SETTINGS.maxTabs); }catch(_){ }

  function commit(){
    const next = {
      maxRowsPerTab: _clampInt(inpRows ? inpRows.value : MD_SETTINGS.maxRowsPerTab, 1000, 200000, MD_SETTINGS_DEFAULTS.maxRowsPerTab),
      maxTabs: _clampInt(inpTabs ? inpTabs.value : MD_SETTINGS.maxTabs, 1, 100, MD_SETTINGS_DEFAULTS.maxTabs),
    };
    MD_SETTINGS.maxRowsPerTab = next.maxRowsPerTab;
    MD_SETTINGS.maxTabs = next.maxTabs;
    saveMdSettings(MD_SETTINGS);
    try{ if (inpRows) inpRows.value = String(next.maxRowsPerTab); }catch(_){ }
    try{ if (inpTabs) inpTabs.value = String(next.maxTabs); }catch(_){ }
  }

  try{ if (inpRows) inpRows.addEventListener('change', commit); }catch(_){ }
  try{ if (inpTabs) inpTabs.addEventListener('change', commit); }catch(_){ }
  try{ if (inpRows) inpRows.addEventListener('blur', commit); }catch(_){ }
  try{ if (inpTabs) inpTabs.addEventListener('blur', commit); }catch(_){ }
})();

// ===== Settings: assays list refresh =====
(function initAssaysListRefreshUi(){
  const btn = document.getElementById('btnRefreshAssaysList');
  const statusBox = document.getElementById('assaysRefreshStatus');
  const statusMeta = document.getElementById('assaysRefreshStatusMeta');
  const errEl = document.getElementById('assaysRefreshError');
  if (!btn || !statusBox || !statusMeta || !errEl) return;

  let pollTimer = null;
  let lastRunning = false;
  let lastDoneMs = 0;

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

  function _fmtDur(ms){
    const s = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    const ss = s % 60;
    const pad2 = (n) => String(n).padStart(2, '0');
    return hh > 0 ? `${hh}:${pad2(mm)}:${pad2(ss)}` : `${mm}:${pad2(ss)}`;
  }

  function _truncate(s, n){
    const t = (s == null) ? '' : String(s).trim();
    const lim = Math.max(0, Math.floor(Number(n) || 0));
    if (!lim || t.length <= lim) return t;
    return t.slice(0, Math.max(0, lim - 1)) + '…';
  }

  function _syncBtnEnabled(){
    const ok = _hasDbAccess();
    try{
      btn.disabled = !ok;
      btn.title = ok ? '' : 'Login required.';
    }catch(_){ }
  }

  function _showRunning(st){
    try{ btn.style.display = 'none'; }catch(_){ }
    try{ statusBox.style.display = 'flex'; }catch(_){ }
    try{ errEl.style.display = 'none'; errEl.textContent = ''; }catch(_){ }

    const now = Date.now();
    const started = Number(st && st.started_ms) || 0;
    const lastUpd = Number(st && st.last_update_ms) || 0;
    const lastMsg = (st && st.last_message != null) ? String(st.last_message) : '';
    const elapsed = started > 0 ? (now - started) : 0;
    const age = lastUpd > 0 ? (now - lastUpd) : 0;

    const msgShort = _truncate(lastMsg, 72);
    let meta = `Elapsed ${_fmtDur(elapsed)}`;
    if (msgShort){
      meta += ` | Last: ${msgShort}`;
      if (lastUpd > 0) meta += ` (${_fmtDur(age)} ago)`;
    } else if (lastUpd > 0){
      meta += ` | Last update ${_fmtDur(age)} ago`;
    }
    try{ statusMeta.textContent = meta; }catch(_){ }
    try{ statusMeta.title = lastMsg ? lastMsg : ''; }catch(_){ }
  }

  function _showIdle(st){
    try{ statusBox.style.display = 'none'; }catch(_){ }
    try{ btn.style.display = ''; }catch(_){ }

    const err = (st && st.error != null) ? String(st.error).trim() : '';
    if (err){
      try{ errEl.textContent = `Refresh failed: ${err}`; }catch(_){ }
      try{ errEl.style.display = ''; }catch(_){ }
    } else {
      try{ errEl.textContent = ''; }catch(_){ }
      try{ errEl.style.display = 'none'; }catch(_){ }
    }
    _syncBtnEnabled();
  }

  async function _fetchStatus(){
    const r = await fetch(API + '/assays/refresh/status', { method:'GET', cache:'no-store' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j || !j.ok){
      const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
      throw new Error(msg || 'Status failed');
    }
    return j.refresh || {};
  }

  async function _pollOnce(){
    try{
      const st = await _fetchStatus();
      const running = !!st.running;
      if (running) _showRunning(st);
      else _showIdle(st);

      // Transition: running -> finished
      if (lastRunning && !running){
        const doneMs = Number(st && st.done_ms) || 0;
        const success = !!(st && st.success);
        if (doneMs && doneMs !== lastDoneMs){
          lastDoneMs = doneMs;
          if (success){
            try{ showInfoToast('Assays list refreshed.'); }catch(_){ }
            try{
              if (window.MD_ASSAYS_CATALOG && typeof window.MD_ASSAYS_CATALOG.reload === 'function'){
                window.MD_ASSAYS_CATALOG.reload();
              }
            }catch(_){ }
          } else if (st && st.error){
            try{ showInfoToast('Assays list refresh failed.'); }catch(_){ }
          }
        }
      }
      lastRunning = running;

      if (running){
        if (!pollTimer){
          pollTimer = setInterval(_pollOnce, 2000);
        }
      } else {
        if (pollTimer){
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }
    }catch(_){
      // If the server is down, stop polling and keep the UI usable.
      if (pollTimer){
        try{ clearInterval(pollTimer); }catch(__){ }
        pollTimer = null;
      }
      _showIdle({ error: '' });
    }
  }

  btn.addEventListener('click', async () => {
    try{ if (btn.disabled) return; }catch(_){ }
    if (!_hasDbAccess()){
      try{ showInfoToast('Login required.'); }catch(_){ }
      return;
    }
    const warn = 'Refreshing the assays list will take around 10-20 minutes, are you sure you want to proceed? All app functions can be used normally during the update';
    const ok = confirm(warn);
    if (!ok) return;

    try{
      btn.disabled = true;
      btn.title = 'Starting refresh...';
    }catch(_){ }

    try{
      const r = await fetch(API + '/assays/refresh/start', {
        method:'POST',
        headers:{ 'Content-Type':'application/json' },
        cache:'no-store',
        body:'{}'
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j || !j.ok){
        // If another refresh is already running, switch to the ongoing UI.
        try{
          if (j && j.refresh && j.refresh.running){
            _pollOnce();
            return;
          }
        }catch(_){ }
        const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
        throw new Error(msg || 'Start failed');
      }
      _pollOnce();
    }catch(e){
      try{ showInfoToast('Failed to start assays refresh: ' + String(e)); }catch(_){ }
      _syncBtnEnabled();
    }
  });

  try{
    window.addEventListener('md-auth-changed', () => {
      _syncBtnEnabled();
    });
  }catch(_){ }

  _syncBtnEnabled();
  _pollOnce();
})();

function downloadBlob(filename, blob){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try{ URL.revokeObjectURL(a.href); }catch(_){ }
    try{ a.remove(); }catch(_){ }
  }, 0);
}

function filenameFromContentDisposition(v){
  const s = String(v || '');
  if (!s) return '';
  // RFC 5987 (best-effort)
  try{
    const m = s.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    if (m && m[1]){
      return decodeURIComponent(String(m[1]).trim()).replace(/^\"|\"$/g,'');
    }
  }catch(_){ }
  // Basic `filename="..."`
  try{
    const m = s.match(/filename\s*=\s*\"([^\"]+)\"/i) || s.match(/filename\s*=\s*([^;]+)/i);
    if (m && m[1]){
      return String(m[1]).trim().replace(/^\"|\"$/g,'');
    }
  }catch(_){ }
  return '';
}