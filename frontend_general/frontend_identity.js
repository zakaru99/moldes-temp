// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

  // ===== Auth + identity wiring =====
  // Molecular Designer uses server-side sessions (HttpOnly cookie). A browser
  // session is either:
  // - user:  full access (login.cgi verified)
  // - guest: UI enabled but DB-backed fields disabled
  // - pending: user hasn't chosen Login/Guest yet (Welcome modal)
  //
  // Credentials are never stored in the browser; only the last *username* may be
  // remembered to reduce re-typing.

  const SESSION_KEY_USER = 'moldes:lastUser';
  const btnUserBadge = document.getElementById('btnUserBadge');
  const userMenu = document.getElementById('userMenu');
  const btnUserMenuSwitch = document.getElementById('btnUserMenuSwitch');
  const btnUserMenuLogout = document.getElementById('btnUserMenuLogout');

  // File-safe username helper (used by exports). Do not use for authentication.
  function sanitizeUserName(raw){
    if (!raw) return '';
    return String(raw).replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
  }

  function updateUserBadge(name, mode){
    if (!btnUserBadge) return;
    const n = name ? String(name) : '';
    const m = mode ? String(mode) : '';
    const label = (m === 'guest') ? 'Guest' : (n ? n : '(none)');
    btnUserBadge.textContent = `User: ${label}`;
  }

  let _AUTH_STATE = { mode:'pending', db_access:false, user:'', has_session:false };

  function _setAuthState(st){
    const s = (st && typeof st === 'object') ? st : {};
    const mode = String(s.mode || 'pending');
    const hasSession = (Object.prototype.hasOwnProperty.call(s, 'has_session'))
      ? !!s.has_session
      : (mode !== 'pending');
    _AUTH_STATE = {
      mode,
      db_access: !!s.db_access,
      user: (s.user == null) ? '' : String(s.user),
      has_session: hasSession
    };
    try{ window.MD_AUTH_STATE = Object.assign({}, _AUTH_STATE); }catch(_){ }
    try{ window.dispatchEvent(new CustomEvent('md-auth-changed', { detail: Object.assign({}, _AUTH_STATE) })); }catch(_){ }
    try{ updateUserBadge(IDENTITY.get(), _AUTH_STATE.mode); }catch(_){ }
  }

  function _getAuthState(){
    return Object.assign({}, _AUTH_STATE);
  }

  function _hasDbAccess(){
    return !!_AUTH_STATE.db_access;
  }

  // UI identity (display + export filenames). Auth is enforced server-side.
  const IDENTITY = (() => {
    let current = '';
    function get(){ return current; }
    function set(name, _source='server'){
      const v = (name == null) ? '' : String(name);
      current = v;
      updateUserBadge(v, _AUTH_STATE.mode);
      return !!v;
    }
    return { get, set };
  })();

  window.MoleculeDesignerIdentity = {
    set: (name) => IDENTITY.set(name, 'external'),
    get: () => IDENTITY.get()
  };

  // Minimal scroll lock for modal (works even before app helpers are defined)
  function _tryLockScroll(lock){ try{ document.body.style.overflow = lock ? 'hidden' : ''; }catch(_){}}

  const modal = document.getElementById('userModal');
  const userInput = document.getElementById('userNameInput');
  const passInput = document.getElementById('userPassInput');
  const errEl = document.getElementById('userAuthErr');
  const okBtn = document.getElementById('btnUserApply');
  const guestBtn = document.getElementById('btnUserGuest');

  function _setErr(msg){
    try{ if (errEl) errEl.textContent = msg ? String(msg) : ''; }catch(_){ }
  }

  function _openAuthModal(message){
    if (!modal) return;
    _setErr(message || '');
    modal.style.display = 'flex';
    _tryLockScroll(true);
    try{
      if (userInput && !String(userInput.value || '').trim()){
        try{ userInput.focus(); }catch(_){}
      } else if (passInput){
        try{ passInput.focus(); }catch(_){}
      }
    }catch(_){ }
  }

  function _closeAuthModal(){
    if (!modal) return;
    modal.style.display = 'none';
    _tryLockScroll(false);
    _setErr('');
  }

  async function _authStatus(){
    const r = await fetch(API + '/auth/status', { method:'GET', cache:'no-store' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j && j.error) ? String(j.error) : ('HTTP ' + r.status));
    return (j && typeof j === 'object') ? j : {};
  }

  async function _authLogin(username, password){
    const r = await fetch(API + '/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ username, password })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j || !j.ok){
      const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
      throw new Error(msg || 'Login failed');
    }
    return j;
  }

  async function _authGuest(){
    const r = await fetch(API + '/auth/guest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({})
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j || !j.ok){
      const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
      throw new Error(msg || 'Guest mode failed');
    }
    return j;
  }

  async function _authLogout(){
    const r = await fetch(API + '/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({})
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j || !j.ok){
      const msg = (j && j.error) ? String(j.error) : ('HTTP ' + r.status);
      throw new Error(msg || 'Logout failed');
    }
    return j;
  }

  let _authInFlight = null;
  async function ensureAuthenticated(opts){
    const o = (opts && typeof opts === 'object') ? opts : {};
    if (_authInFlight) return _authInFlight;
    _authInFlight = (async () => {
      let st = null;
      try{ st = await _authStatus(); }catch(_){ st = null; }
      if (st && typeof st === 'object') _setAuthState(st);
      const mode = (st && st.mode) ? String(st.mode) : 'pending';
      const db = !!(st && st.db_access);
      if (mode === 'user' && db){
        IDENTITY.set(st.user || '', 'server');
        _closeAuthModal();
        return true;
      }
      if (mode === 'guest'){
        IDENTITY.set('Guest', 'server');
        _closeAuthModal();
        return true;
      }
      if (o.showModal !== false) _openAuthModal(o.message || '');
      return false;
    })().finally(() => { _authInFlight = null; });
    return _authInFlight;
  }

  // Expose a small hook for other modules (optional).
  window.MD_AUTH = {
    ensure: ensureAuthenticated,
    lock: (msg) => _openAuthModal(msg || ''),
    unlock: () => _closeAuthModal(),
    user: () => IDENTITY.get(),
    state: () => _getAuthState(),
    hasDbAccess: () => _hasDbAccess(),
    logout: async () => {
      const res = await _authLogout();
      _setAuthState(res);
      IDENTITY.set('Guest', 'server');
      try{ _closeAuthModal(); }catch(_){ }
      return res;
    }
  };

  // Modal wiring (username + password)
  (function initAuthModal(){
    if (!modal || !userInput || !passInput || !okBtn) return;

    // Prefill the last username (never the password).
    try{
      const last = sessionStorage.getItem(SESSION_KEY_USER) || '';
      if (last && !String(userInput.value || '').trim()) userInput.value = String(last);
    }catch(_){ }

    async function submit(){
      _setErr('');
      const u = String(userInput.value || '').trim();
      const p = String(passInput.value || '');
      if (!u || !p){
        _setErr('Please enter username and password.');
        return;
      }
      const prevTxt = okBtn.textContent;
      okBtn.disabled = true;
      try{
        okBtn.textContent = 'Signing in…';
      }catch(_){ }
      try{
        const res = await _authLogin(u, p);
        try{ _setAuthState(res); }catch(_){ }
        try{ sessionStorage.setItem(SESSION_KEY_USER, u); }catch(_){ }
        // Clear password field after successful login.
        try{ passInput.value = ''; }catch(_){ }
        IDENTITY.set(res.user || u, 'server');
        try{
          if (window.WellData && typeof window.WellData.scheduleForAll === 'function'){
            const keys = (window.WellData && typeof window.WellData.activeKeys === 'function') ? window.WellData.activeKeys() : [];
            if (keys && keys.length) window.WellData.scheduleForAll(keys);
          }
        }catch(_){ }
        try{
          if (window.InventoryData && typeof window.InventoryData.scheduleForAll === 'function'){
            const keys = (window.InventoryData && typeof window.InventoryData.activeKeys === 'function') ? window.InventoryData.activeKeys() : [];
            if (keys && keys.length) window.InventoryData.scheduleForAll(keys);
          }
        }catch(_){ }
        // After upgrading from Guest -> User, start Structure ID resolution for any rows
        // that have SMILES but no resolved Structure ID yet.
        try{
          const allRows = [];
          try{
            if (typeof tabs !== 'undefined' && Array.isArray(tabs)){
              tabs.forEach(t => { (t && Array.isArray(t.rows)) ? t.rows.forEach(r => { if (r) allRows.push(r); }) : null; });
            } else if (typeof state !== 'undefined' && Array.isArray(state.rows)){
              state.rows.forEach(r => { if (r) allRows.push(r); });
            }
          }catch(_){ }
          const need = allRows.filter(r => {
            const smi = (r && r.smiles) ? String(r.smiles).trim() : '';
            if (!smi) return false;
            const ids = (r && Array.isArray(r._structureIds)) ? r._structureIds : [];
            const haveIds = ids.some(x => (x == null) ? false : String(x).trim().length > 0);
            if (haveIds) return false;
            const sid = (r && r.id != null) ? String(r.id).trim() : '';
            return !sid;
          });
          if (need.length){
            if (typeof _acasSchedule === 'function') _acasSchedule(need);
            else if (typeof updateAcasForRows === 'function') setTimeout(() => { try{ updateAcasForRows(need); }catch(_){ } }, 30);
          }
        }catch(_){ }
        _closeAuthModal();
      }catch(e){
        _setErr(String(e && e.message ? e.message : e));
        try{ passInput.focus(); }catch(_){ }
      }finally{
        okBtn.disabled = false;
        try{ okBtn.textContent = prevTxt; }catch(_){ }
      }
    }

    async function submitGuest(){
      if (!guestBtn) return;
      _setErr('');
      const prevTxt = guestBtn.textContent;
      guestBtn.disabled = true;
      try{
        guestBtn.textContent = 'Entering Guest…';
      }catch(_){ }
      try{
        const res = await _authGuest();
        try{ _setAuthState(res); }catch(_){ }
        try{ passInput.value = ''; }catch(_){ }
        IDENTITY.set('Guest', 'server');
        _closeAuthModal();
      }catch(e){
        _setErr(String(e && e.message ? e.message : e));
      }finally{
        guestBtn.disabled = false;
        try{ guestBtn.textContent = prevTxt; }catch(_){ }
      }
    }

    userInput.addEventListener('keydown', (e)=>{ if (e.key === 'Enter'){ e.preventDefault(); submit(); } });
    passInput.addEventListener('keydown', (e)=>{ if (e.key === 'Enter'){ e.preventDefault(); submit(); } });
    okBtn.addEventListener('click', submit);
    if (guestBtn) guestBtn.addEventListener('click', submitGuest);
  })();

  // Initial auth check: show the Welcome modal only when the session is pending.
  (async function initAuth(){
    await ensureAuthenticated({ showModal:true });
  })();

  function _hideUserMenu(){
    if (!userMenu) return;
    try{ userMenu.style.display = 'none'; }catch(_){ }
  }

  function _showUserMenu(){
    if (!userMenu || !btnUserBadge) return;
    try{
      const rect = btnUserBadge.getBoundingClientRect();
      const w = Math.max(200, userMenu.offsetWidth || 200);
      const left = Math.max(8, Math.min((window.innerWidth || 0) - w - 8, rect.right - w));
      const top = Math.max(8, rect.bottom + 6);
      userMenu.style.left = String(left) + 'px';
      userMenu.style.top = String(top) + 'px';
      userMenu.style.display = 'block';
    }catch(_){ }
  }

  function _toggleUserMenu(){
    if (!userMenu) return;
    const vis = (userMenu.style.display || '') !== 'none' && !!userMenu.offsetParent;
    if (vis) _hideUserMenu();
    else _showUserMenu();
  }

  (function initUserMenu(){
    if (!btnUserBadge) return;

    function openLoginModal(){
      _hideUserMenu();
      _openAuthModal('');
    }

    function onBadgeActivate(){
      const st = _getAuthState();
      if ((st && st.mode) === 'user'){
        _toggleUserMenu();
      } else {
        openLoginModal();
      }
    }

    btnUserBadge.addEventListener('click', (e) => { try{ e.preventDefault(); }catch(_){ } onBadgeActivate(); });
    btnUserBadge.addEventListener('keydown', (e) => {
      if (!e) return;
      if (e.key === 'Enter' || e.key === ' '){
        try{ e.preventDefault(); }catch(_){ }
        onBadgeActivate();
      }
    });

    if (btnUserMenuSwitch){
      btnUserMenuSwitch.addEventListener('click', () => openLoginModal());
    }
    if (btnUserMenuLogout){
      btnUserMenuLogout.addEventListener('click', async () => {
        _hideUserMenu();
        try{
          const res = await _authLogout();
          _setAuthState(res);
          IDENTITY.set('Guest', 'server');
        }catch(e){
          try{ _openAuthModal(String(e && e.message ? e.message : e)); }catch(_){ }
        }
      });
    }

    // Click-away close for the menu
    document.addEventListener('click', (e) => {
      try{
        if (!userMenu || userMenu.style.display === 'none') return;
        const t = e && e.target;
        if (t === btnUserBadge) return;
        if (userMenu.contains && userMenu.contains(t)) return;
        _hideUserMenu();
      }catch(_){ }
    });

    window.addEventListener('blur', _hideUserMenu);
    window.addEventListener('resize', _hideUserMenu);
    window.addEventListener('md-auth-changed', _hideUserMenu);
  })();

  // Fetch wrapper: if an API call returns 401, lock UI until re-auth.
  (function wrapFetchForAuth(){
    const __origFetch = window.fetch.bind(window);
    window.fetch = async function(input, init){
      const resp = await __origFetch(input, init);
      try{
        const url = (typeof input === 'string') ? input : (input && input.url) || '';
        const isApi = (typeof url === 'string') && url.startsWith(API);
        if (isApi){
          const rel = url.slice(API.length) || '';
          const isAuth = rel.startsWith('/auth/');
          if (!isAuth && resp && resp.status === 401){
            try{ _setAuthState({ mode:'pending', db_access:false, user:'', has_session:false }); }catch(_){ }
            _openAuthModal('Session expired. Please sign in again.');
          }
        }
      }catch(_){ }
      return resp;
    };
  })();