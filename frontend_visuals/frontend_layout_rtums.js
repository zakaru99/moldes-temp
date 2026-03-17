// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== Real-Time Update Messages (RTUMs) =====
// RTUMs = transient top-bar messages (auto-fade) + a right-clickable log modal.
(function initRTUMs(){
  const area = document.getElementById('rtumsArea');
  const textEl = document.getElementById('rtumsText');
  const menu = document.getElementById('rtumsMenu');
  const btnViewLog = document.getElementById('rtumsViewLog');
  const modal = document.getElementById('rtumsLogModal');
  const btnClose = document.getElementById('btnRtumsClose');
  const tbody = document.getElementById('rtumsLogTbody');
  const tbl = document.getElementById('rtumsLogTbl');

  if (!area || !textEl) return;

  const LOG_CAP = 2000;
  let log = [];
  let sort = { key: 'ts', asc: false }; // default: newest-first
  let hideTimer = null;
  let clearTimer = null;
  let stickyMode = false;

  function pad2(n){ return String(n).padStart(2,'0'); }
  function stampLocal(){
    const d = new Date();
    return [
      d.getFullYear(),
      pad2(d.getMonth()+1),
      pad2(d.getDate()),
      pad2(d.getHours()),
      pad2(d.getMinutes()),
      pad2(d.getSeconds())
    ].join('_');
  }

  function _cancelTimers(){
    try{ if (hideTimer) clearTimeout(hideTimer); }catch(_){ }
    try{ if (clearTimer) clearTimeout(clearTimer); }catch(_){ }
    hideTimer = null;
    clearTimer = null;
  }

  function clear(){
    stickyMode = false;
    _cancelTimers();
    try{ textEl.textContent = ''; }catch(_){ }
    try{ textEl.classList.remove('show','fade'); }catch(_){ }
  }

  function _showText(msg){
    const t = (msg == null) ? '' : String(msg).trim();
    if (!t) return;
    stickyMode = false;
    _cancelTimers();
    try{
      textEl.classList.remove('fade');
      textEl.classList.add('show');
      textEl.textContent = t;
    }catch(_){ }

    hideTimer = setTimeout(() => {
      try{
        textEl.classList.add('fade');
        textEl.classList.remove('show');
      }catch(_){ }
      clearTimer = setTimeout(() => {
        // Only clear if still faded (i.e., not replaced)
        try{
          if (textEl.classList.contains('fade')) clear();
        }catch(_){ }
      }, 420);
    }, 2500);
  }

  function _showStickyText(msg){
    const t = (msg == null) ? '' : String(msg).trim();
    if (!t) return;
    stickyMode = true;
    _cancelTimers();
    try{
      textEl.classList.remove('fade');
      textEl.classList.add('show');
      textEl.textContent = t;
    }catch(_){ }
  }

  function _isModalOpen(){
    try{ return !!(modal && modal.style.display === 'flex'); }catch(_){ return false; }
  }

  function renderLog(){
    if (!tbody) return;
    const key = sort.key;
    const dir = sort.asc ? 1 : -1;
    const items = log.slice().sort((a,b) => {
      const ka = (key === 'msg') ? String(a.msg || '').toLowerCase() : String(a.ts || '');
      const kb = (key === 'msg') ? String(b.msg || '').toLowerCase() : String(b.ts || '');
      if (ka < kb) return -1 * dir;
      if (ka > kb) return  1 * dir;
      // tie-breaker: newest-first timestamp
      const ta = String(a.ts || ''), tb = String(b.ts || '');
      if (ta < tb) return 1;
      if (ta > tb) return -1;
      return 0;
    });

    tbody.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const it of items){
      const tr = document.createElement('tr');
      const tdTs = document.createElement('td');
      tdTs.className = 'ts';
      tdTs.textContent = it.ts || '';
      const tdMsg = document.createElement('td');
      tdMsg.className = 'msg';
      tdMsg.textContent = it.msg || '';
      tr.appendChild(tdTs);
      tr.appendChild(tdMsg);
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  }

  function _setModal(open){
    if (!modal) return;
    if (open){
      modal.style.display = 'flex';
      lockScroll(true);
      renderLog();
    } else {
      modal.style.display = 'none';
      lockScroll(false);
    }
  }

  function openLog(){
    hideMenu();
    _setModal(true);
  }

  function closeLog(){
    _setModal(false);
  }

  function push(msg){
    const t = (msg == null) ? '' : String(msg).trim();
    if (!t) return false;
    log.unshift({ ts: stampLocal(), msg: t });
    if (log.length > LOG_CAP) log.length = LOG_CAP;
    _showText(t);
    if (_isModalOpen()) renderLog();
    return true;
  }

  /**
   * Update the top-bar RTUMs text in-place (optionally without logging).
   * Intended for progress indicators (imports, long computations) to avoid log spam.
   *
   * Usage:
   *   RTUMs.status('Importing... 120/1000', { sticky:true, log:false })
   *   RTUMs.status('', { })  // clears
   */
  function status(msg, opts){
    const t = (msg == null) ? '' : String(msg).trim();
    const o = (opts && typeof opts === 'object') ? opts : {};
    const sticky = (o.sticky !== undefined) ? !!o.sticky : true;
    const logIt = !!o.log;

    if (!t){
      clear();
      return false;
    }

    if (logIt){
      log.unshift({ ts: stampLocal(), msg: t });
      if (log.length > LOG_CAP) log.length = LOG_CAP;
      if (_isModalOpen()) renderLog();
    }

    if (sticky) _showStickyText(t);
    else _showText(t);
    return true;
  }

  function getLog(){ return log.slice(); }

  function hideMenu(){
    try{ if (menu) menu.style.display = 'none'; }catch(_){ }
  }

  function openMenu(x, y){
    if (!menu) return;
    try{
      menu.style.display = 'block';
      // Compute after showing so size is known
      const r = menu.getBoundingClientRect();
      const pad = 6;
      let left = x;
      let top = y;
      if (left + r.width + pad > window.innerWidth) left = Math.max(pad, window.innerWidth - r.width - pad);
      if (top + r.height + pad > window.innerHeight) top = Math.max(pad, window.innerHeight - r.height - pad);
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    }catch(_){ }
  }

  // Sort header wiring
  try{
    if (tbl){
      const ths = Array.from(tbl.querySelectorAll('thead th[data-key]'));
      ths.forEach(th => {
        th.addEventListener('click', () => {
          const key = String(th.getAttribute('data-key') || '');
          if (!key) return;
          if (sort.key === key) sort.asc = !sort.asc;
          else {
            sort.key = key;
            sort.asc = (key === 'msg'); // msg: A-Z default; ts: newest-first default
          }
          ths.forEach(h => h.classList.remove('sort-asc','sort-desc'));
          th.classList.add(sort.asc ? 'sort-asc' : 'sort-desc');
          renderLog();
        });
      });
    }
  }catch(_){ }

  // Context menu wiring (works even when empty/invisible)
  area.addEventListener('contextmenu', (ev) => {
    try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
    openMenu(ev.clientX, ev.clientY);
  });

  // Menu actions
  try{ if (btnViewLog) btnViewLog.addEventListener('click', () => openLog()); }catch(_){ }

  // Close modal interactions
  try{ if (btnClose) btnClose.addEventListener('click', () => closeLog()); }catch(_){ }
  try{
    if (modal){
      modal.addEventListener('mousedown', (ev) => {
        try{
          const dlg = modal.querySelector('.rtums-dlg');
          if (dlg && ev.target && !dlg.contains(ev.target)) closeLog();
        }catch(_){ }
      });
    }
  }catch(_){ }

  // Global dismiss handlers
  try{
    window.addEventListener('mousedown', (ev) => {
      try{
        if (!menu || menu.style.display !== 'block') return;
        if (ev.target && menu.contains(ev.target)) return;
        hideMenu();
      }catch(_){ }
    });
    window.addEventListener('scroll', () => hideMenu(), { passive:true });
    window.addEventListener('resize', () => hideMenu());
    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape'){
        try{ hideMenu(); }catch(_){ }
        try{ closeLog(); }catch(_){ }
      }
    });
  }catch(_){ }

  // Expose global API (used by other modules)
  window.RTUMs = { push, status, clear, openLog, closeLog, getLog };
})();