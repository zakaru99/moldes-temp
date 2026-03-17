// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


  // ---- Side pane width (session) + resizing ----
  const SIDEPANE_WIDTH_SESSION_KEY = 'moldes.sidepane.width_px';

  // Prevent background scrolling while a modal is open
  function lockScroll(lock){
    try{ document.body.style.overflow = lock ? 'hidden' : ''; }catch(_){ }
  }

  function _sidePaneMinWidthPx(){
    try{
      const sidePane = document.getElementById('sidePane');
      if (!sidePane) return null;
      const v = (getComputedStyle(sidePane).minWidth || '').trim();
      const n = Math.floor(parseFloat(v));
      if (Number.isFinite(n) && n > 0) return n;
    }catch(_){ }
    return null;
  }

  function _clampSidePaneWidthPx(px){
    const n = Math.floor(Number(px));
    if (!Number.isFinite(n) || n <= 0) return null;
    const minW = _sidePaneMinWidthPx();
    return Math.max((minW != null ? minW : 60), n);
  }

  function _applySidePaneWidthPx(px){
    const n = _clampSidePaneWidthPx(px);
    if (n == null) return null;
    try{ document.documentElement.style.setProperty('--sidepane-width', `${n}px`); }catch(_){ }
    return n;
  }

  function _loadSidePaneWidthPx(){
    try{
      return _clampSidePaneWidthPx(sessionStorage.getItem(SIDEPANE_WIDTH_SESSION_KEY));
    }catch(_){ return null; }
  }

  function _saveSidePaneWidthPx(px){
    const n = _clampSidePaneWidthPx(px);
    if (n == null) return;
    try{ sessionStorage.setItem(SIDEPANE_WIDTH_SESSION_KEY, String(n)); }catch(_){ }
  }

  function _restoreSidePaneWidthFromSession(){
    const n = _loadSidePaneWidthPx();
    if (n == null) return null;
    return _applySidePaneWidthPx(n);
  }

  // ---- Side pane default width auto-fit (Ketcher) ----
  // Goal: when there is no user-resized session width, pick a default side pane width
  // that keeps the embedded Ketcher instance from showing a horizontal scrollbar.
  //
  // IMPORTANT: If the user starts resizing the pane, we permanently disable auto-fit for
  // this session (to avoid fighting user intent). User widths are always respected.
  var _sidePaneAutoFitDisabled = false;
  var _sidePaneAutoFitTimer = null;
  var _sidePaneAutoFitInFlight = false;

  function _measureSideKetcherHorizontalOverflowPx(){
    try{
      const frame = document.getElementById('ketcherSideFrame');
      if (!frame) return null;
      const doc = frame.contentDocument;
      if (!doc) return null;

      const root = doc.getElementById('root');
      // Avoid measuring "about:blank" or the pre-mount DOM (can report 0 overflow incorrectly).
      if (!root || !root.firstElementChild) return null;
      const candidates = [doc.scrollingElement, doc.documentElement, doc.body, root].filter(Boolean);
      let maxOverflow = 0;
      for (const el of candidates){
        const cw = el.clientWidth;
        const sw = el.scrollWidth;
        if (!cw || !sw) continue;
        const ov = Math.ceil(sw - cw);
        if (ov > maxOverflow) maxOverflow = ov;
      }
      return maxOverflow;
    }catch(_){ return null; }
  }

  function _computeSidePaneAutoFitMaxWidthPx(){
    try{
      const minW = _sidePaneMinWidthPx() || 300;
      const dockW = (function(){
        try{
          const v = getComputedStyle(document.documentElement).getPropertyValue('--sidedock-width');
          const n = parseFloat(v);
          return Number.isFinite(n) ? n : 0;
        }catch(_){ return 0; }
      })();
      const MIN_MAIN_W = 420; // keep some room for the main grid
      const maxW = Math.floor(window.innerWidth - dockW - MIN_MAIN_W);
      return Math.max(minW, maxW);
    }catch(_){ return null; }
  }

  var _sidePaneKetcherLoadHandlerInstalled = false;
  function installSidePaneKetcherLoadHandler(){
    try{
      if (_sidePaneKetcherLoadHandlerInstalled) return;
      const frame = document.getElementById('ketcherSideFrame');
      if (!frame) return;
      _sidePaneKetcherLoadHandlerInstalled = true;
      frame.addEventListener('load', () => {
        // If the user opens the pane before Ketcher finishes loading, this ensures the
        // auto-fit adjustments can self-correct.
        try{ scheduleSidePaneDefaultWidthAutofit(); }catch(_){ }
        // Also keep the overlay "Add to Table" button clear of any internal Ketcher scrollbars.
        try{ scheduleSideKetcherOverlayScrollbarAvoidance(); }catch(_){ }
      });
    }catch(_){ }
  }

  function preloadSidePaneKetcher(){
    try{
      installSidePaneKetcherLoadHandler();
      const frame = document.getElementById('ketcherSideFrame');
      if (!frame) return;
      const cur = (frame.getAttribute('src') || '').trim();
      if (cur) return;
      if (!(typeof KETCHER_URL === 'string' && KETCHER_URL)) return;
      frame.setAttribute('src', KETCHER_URL);
    }catch(_){ }
  }

  function scheduleSidePaneDefaultWidthAutofit(){
    try{
      if (_sidePaneAutoFitDisabled) return;
      if (document.body && document.body.classList.contains('sidepane-resizing')) return;
      if (_loadSidePaneWidthPx() != null) return; // respect user session width

      if (_sidePaneAutoFitTimer) clearTimeout(_sidePaneAutoFitTimer);
      _sidePaneAutoFitTimer = setTimeout(() => {
        _sidePaneAutoFitTimer = null;
        try{ autoFitSidePaneDefaultWidthForKetcher(); }catch(_){ }
      }, 150);
    }catch(_){ }
  }

  function autoFitSidePaneDefaultWidthForKetcher(){
    try{
      if (_sidePaneAutoFitDisabled) return;
      if (document.body && document.body.classList.contains('sidepane-resizing')) return;
      if (_loadSidePaneWidthPx() != null) return; // respect user session width

      const sidePane = document.getElementById('sidePane');
      const frame = document.getElementById('ketcherSideFrame');
      if (!sidePane || !frame) return;

      // Only auto-fit when the Ketcher iframe has a measurable size.
      try{
        const r = frame.getBoundingClientRect();
        if (!r.width || !r.height) return;
      }catch(_){ return; }

      // Ensure iframe is pointed at KETCHER_URL so we can measure.
      try{
        const cur = (frame.getAttribute('src') || '').trim();
        if (!cur && typeof KETCHER_URL === 'string' && KETCHER_URL) frame.setAttribute('src', KETCHER_URL);
      }catch(_){ }

      if (_sidePaneAutoFitInFlight) return;
      _sidePaneAutoFitInFlight = true;

      const start = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      const MAX_MS = 12000;
      const MAX_TRIES = 45;
      let tries = 0;

      (function tick(){
        tries++;
        try{
          if (_sidePaneAutoFitDisabled) { _sidePaneAutoFitInFlight = false; return; }
          if (document.body && document.body.classList.contains('sidepane-resizing')) { _sidePaneAutoFitInFlight = false; return; }
          if (_loadSidePaneWidthPx() != null) { _sidePaneAutoFitInFlight = false; return; }

          const overflow = _measureSideKetcherHorizontalOverflowPx();
          const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
          const elapsed = now - start;

          // Not ready yet: keep waiting briefly.
          if (overflow == null){
            if (tries < MAX_TRIES && elapsed < MAX_MS){
              setTimeout(tick, 220);
              return;
            }
            _sidePaneAutoFitInFlight = false;
            return;
          }

          // Good enough (no horizontal scrollbar)
          if (overflow <= 2){
            _sidePaneAutoFitInFlight = false;
            return;
          }

          const curW = Math.round(sidePane.getBoundingClientRect().width);
          const maxW = _computeSidePaneAutoFitMaxWidthPx();
          const target = Math.round(curW + overflow + 24);
          const next = (maxW != null) ? Math.min(target, maxW) : target;

          if (next <= curW + 1){
            _sidePaneAutoFitInFlight = false;
            return;
          }

          _applySidePaneWidthPx(next);
          try{ requestShellRelayout(); }catch(_){ }
          try{ scheduleSideKetcherOverlayScrollbarAvoidance(); }catch(_){ }

          if (tries < MAX_TRIES && elapsed < MAX_MS){
            setTimeout(tick, 240);
            return;
          }
          _sidePaneAutoFitInFlight = false;
        }catch(_){
          _sidePaneAutoFitInFlight = false;
        }
      })();
    }catch(_){
      _sidePaneAutoFitInFlight = false;
    }
  }

  // ---- Side-pane Ketcher overlay button (avoid internal scrollbars) ----
  var _sideKetcherOverlayRaf = 0;
  function scheduleSideKetcherOverlayScrollbarAvoidance(){
    try{
      if (_sideKetcherOverlayRaf) return;
      _sideKetcherOverlayRaf = requestAnimationFrame(() => {
        _sideKetcherOverlayRaf = 0;
        try{ applySideKetcherOverlayScrollbarAvoidance(); }catch(_){ }
      });
    }catch(_){ }
  }

  function _measureSystemScrollbarSizePx(){
    try{
      const cached = _measureSystemScrollbarSizePx._cache;
      if (typeof cached === 'number' && cached >= 0) return cached;
    }catch(_){ }
    try{
      if (!document || !document.body) return 16;
      const outer = document.createElement('div');
      outer.style.position = 'absolute';
      outer.style.left = '-100000px';
      outer.style.top = '-100000px';
      outer.style.width = '100px';
      outer.style.height = '100px';
      outer.style.overflow = 'scroll';
      outer.style.visibility = 'hidden';
      outer.style.pointerEvents = 'none';
      outer.style.boxSizing = 'border-box';
      const inner = document.createElement('div');
      inner.style.width = '200px';
      inner.style.height = '200px';
      outer.appendChild(inner);
      document.body.appendChild(outer);
      const sbW = Math.round((outer.offsetWidth - outer.clientWidth) || 0);
      const sbH = Math.round((outer.offsetHeight - outer.clientHeight) || 0);
      try{ outer.remove(); }catch(_){ try{ document.body.removeChild(outer); }catch(__){ } }
      // Use the max of W/H; in most UAs they are equal. Overlay scrollbars may report 0.
      const out = Math.max(0, sbW, sbH);
      _measureSystemScrollbarSizePx._cache = out;
      return out;
    }catch(_){
      try{ _measureSystemScrollbarSizePx._cache = 16; }catch(__){ }
      return 16;
    }
  }

  function _measureSideKetcherVerticalOverflowPx(){
    try{
      const frame = document.getElementById('ketcherSideFrame');
      if (!frame) return null;
      const doc = frame.contentDocument;
      if (!doc) return null;

      const root = doc.getElementById('root');
      // Avoid measuring "about:blank" or the pre-mount DOM (can report 0 overflow incorrectly).
      if (!root || !root.firstElementChild) return null;
      const candidates = [doc.scrollingElement, doc.documentElement, doc.body, root].filter(Boolean);
      let maxOverflow = 0;
      for (const el of candidates){
        const ch = el.clientHeight;
        const sh = el.scrollHeight;
        if (!ch || !sh) continue;
        const ov = Math.ceil(sh - ch);
        if (ov > maxOverflow) maxOverflow = ov;
      }
      return maxOverflow;
    }catch(_){ return null; }
  }

  function applySideKetcherOverlayScrollbarAvoidance(){
    try{
      const btn = document.getElementById('btnDrawAddRow');
      const zone = btn && btn.closest ? btn.closest('.side-ketcher-add-zone') : null;
      if (!zone) return;

      const hOv = _measureSideKetcherHorizontalOverflowPx();
      const vOv = _measureSideKetcherVerticalOverflowPx();
      if (hOv == null || vOv == null) return;

      const hasH = hOv > 2;
      const hasV = vOv > 2;

      // Use a UA-measured scrollbar thickness when available; fall back to a safe default.
      const sb = Math.max(0, _measureSystemScrollbarSizePx() || 0) || 16;

      const base = 8;
      // Horizontal overflow -> horizontal scrollbar at the bottom (move up).
      const bottom = base + (hasH ? sb : 0);
      // Vertical overflow -> vertical scrollbar at the right edge (move left).
      const right  = base + (hasV ? sb : 0);

      zone.style.bottom = `${bottom}px`;
      zone.style.right = `${right}px`;
    }catch(_){ }
  }

  // Kick auto-fit once the app is ready (defer scripts execute before DOMContentLoaded).
  try{ document.addEventListener('DOMContentLoaded', scheduleSidePaneDefaultWidthAutofit, { once:true }); }catch(_){ }
  try{ document.addEventListener('DOMContentLoaded', preloadSidePaneKetcher, { once:true }); }catch(_){ }
  try{ document.addEventListener('DOMContentLoaded', scheduleSideKetcherOverlayScrollbarAvoidance, { once:true }); }catch(_){ }

  function installSidePaneResizer(){
    const sidePane = document.getElementById('sidePane');
    const handle = document.getElementById('sidePaneResizer');
    if (!sidePane || !handle) return;

    try{ _restoreSidePaneWidthFromSession(); }catch(_){ }

    let dragging = false;
    let startX = 0;
    let startW = 0;
    let lastApplied = null;

    let _raf = 0;
    let _pendingW = null;

    function scheduleApply(px){
      _pendingW = px;
      if (_raf) return;
      _raf = requestAnimationFrame(() => {
        _raf = 0;
        const v = _pendingW;
        _pendingW = null;
        if (v == null) return;
        lastApplied = _applySidePaneWidthPx(v);
        try{ onResize(); }catch(_){ }
      });
    }

    function stopDrag(){
      if (!dragging) return;
      dragging = false;
      try{ document.body.classList.remove('sidepane-resizing'); }catch(_){ }
      try{ window.removeEventListener('pointermove', onMove); }catch(_){ }
      try{ window.removeEventListener('pointerup', onUp); }catch(_){ }
      try{ window.removeEventListener('pointercancel', onUp); }catch(_){ }
      try{
        const w = (lastApplied != null) ? lastApplied : Math.round(sidePane.getBoundingClientRect().width);
        _saveSidePaneWidthPx(w);
      }catch(_){ }
    }

    function onMove(e){
      if (!dragging) return;
      try{
        const dx = e.clientX - startX;
        scheduleApply(startW + dx);
        e.preventDefault();
      }catch(_){ }
    }

    function onUp(e){
      try{ if (e && typeof e.preventDefault === 'function') e.preventDefault(); }catch(_){ }
      stopDrag();
    }

    function onDown(e){
      try{
        const isOpen = !!(document.body && document.body.classList.contains('sidepane-open'));
        if (!isOpen) return;

        // mouse: only left button
        if (e.pointerType === 'mouse' && e.button !== 0) return;

        dragging = true;
        _sidePaneAutoFitDisabled = true;
        startX = e.clientX;
        startW = Math.round(sidePane.getBoundingClientRect().width);
        lastApplied = null;

        try{ document.body.classList.add('sidepane-resizing'); }catch(_){ }
        try{ handle.setPointerCapture && handle.setPointerCapture(e.pointerId); }catch(_){ }

        try{ window.addEventListener('pointermove', onMove); }catch(_){ }
        try{ window.addEventListener('pointerup', onUp); }catch(_){ }
        try{ window.addEventListener('pointercancel', onUp); }catch(_){ }

        e.preventDefault();
      }catch(_){ }
    }

    if (typeof window.PointerEvent !== 'undefined'){
      handle.addEventListener('pointerdown', onDown);
    } else {
      // Best-effort mouse fallback (older browsers)
      handle.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const isOpen = !!(document.body && document.body.classList.contains('sidepane-open'));
        if (!isOpen) return;

        dragging = true;
        _sidePaneAutoFitDisabled = true;
        startX = e.clientX;
        startW = Math.round(sidePane.getBoundingClientRect().width);
        lastApplied = null;
        try{ document.body.classList.add('sidepane-resizing'); }catch(_){ }
        e.preventDefault();

        const mm = (ev) => onMove(ev);
        const mu = (ev) => { window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); onUp(ev); };
        window.addEventListener('mousemove', mm);
        window.addEventListener('mouseup', mu);
      });
    }
  }

  function toggleSidePane(open){
    try{
      const body = document.body;
      if (!body) return;
      const want = (typeof open === 'boolean') ? open : !body.classList.contains('sidepane-open');
      if (want) {
        try{ _restoreSidePaneWidthFromSession(); }catch(_){ }
        body.classList.add('sidepane-open');
        // Ketcher-only work (load, autofit) should happen only when the Compounds pane is active.
        const isCompoundsActive = (function(){
          try{
            const sec = document.querySelector('.side-pane-section[data-pane="compounds"]');
            if (!sec) return false;
            const disp = (sec.style && sec.style.display) ? String(sec.style.display).toLowerCase() : '';
            if (disp === 'none') return false;
            return true;
          }catch(_){ return false; }
        })();
        if (isCompoundsActive){
          // Ensure side-pane Ketcher iframe is pointed at KETCHER_URL so the canvas is visible
          try{
            const frame = document.getElementById('ketcherSideFrame');
            if (frame){
              const cur = frame.getAttribute('src') || '';
              if (!cur) frame.setAttribute('src', KETCHER_URL);
            }
          }catch(_){}
          // Ensure default width (when no user width exists) fits Ketcher without a horizontal scrollbar.
          try{ scheduleSidePaneDefaultWidthAutofit(); }catch(_){ }
          try{ scheduleSideKetcherOverlayScrollbarAvoidance(); }catch(_){ }
        }
      } else {
        body.classList.remove('sidepane-open');
      }

      // Sidepane open can cause the shell to reflow (height changes) without firing window.resize,
      // which can clip the bottom edge of #mainGrid (hiding the horizontal scrollbar). Recompute once
      // immediately; subsequent tab changes are handled by ResizeObserver.
      try{ requestShellRelayout(); }catch(_){}
    }catch(_){ }
  }

// rAF-coalesced reflow for layout changes that aren't a real window resize
let _relayoutRaf = null;
function requestShellRelayout(){
  if (_relayoutRaf) return;
  _relayoutRaf = requestAnimationFrame(() => {
    _relayoutRaf = null;
    try{ sizeMainGrid(); }catch(_){ }
    try{ updateGridScrollbarGutter(); }catch(_){ }
  });
}