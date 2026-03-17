// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ===== About pane (left side panel) =====
// - Loads `about.html` as a fragment into the About pane (easy future updates).
// - Sticky search: highlights matches and scrolls to them (does NOT hide content).
// - Navigation: Prev/Next buttons, counter, Enter / Shift+Enter shortcuts.
// - Section controls: Expand all / Collapse all (details elements).

(function initAboutPane(){
  if (window.MD_ABOUT && window.MD_ABOUT._installed) return;

  const sidePaneEl = document.getElementById('sidePane');
  const contentEl = document.getElementById('aboutContent');
  const searchEl = document.getElementById('aboutSearch');
  const btnPrev = document.getElementById('btnAboutPrev');
  const btnNext = document.getElementById('btnAboutNext');
  const counterEl = document.getElementById('aboutMatchCounter');
  const btnExpandAll = document.getElementById('btnAboutExpandAll');
  const btnCollapseAll = document.getElementById('btnAboutCollapseAll');

  let _loaded = false;
  let _loading = null;

  let _marks = [];
  let _activeIdx = -1;
  let _lastQuery = '';
  let _debounce = null;

  function _isAboutActive(){
    try{ return !!(sidePaneEl && sidePaneEl.getAttribute('data-pane') === 'about'); }catch(_){ return false; }
  }

  async function _ensureLoaded(){
    if (_loaded) return true;
    if (_loading) return _loading;
    _loading = (async () => {
      if (!contentEl) return false;
      try{
        const resp = await fetch('/about.html', { method:'GET', cache:'no-store' });
        const html = await resp.text();
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const t = String(html || '').trim();
        if (!t) throw new Error('Empty about.html');
        contentEl.innerHTML = html;
        _loaded = true;
        return true;
      }catch(e){
        try{
          contentEl.innerHTML = '<div class="muted">Failed to load About content.</div>';
        }catch(_){ }
        return false;
      }finally{
        _loading = null;
      }
    })();
    return _loading;
  }

  function _unwrapMarks(root){
    try{
      const marks = Array.from(root.querySelectorAll('mark.md-about-mark')) || [];
      for (const m of marks){
        const p = m && m.parentNode;
        if (!p) continue;
        p.replaceChild(document.createTextNode(m.textContent || ''), m);
        try{ p.normalize(); }catch(_){ }
      }
    }catch(_){ }
  }

  function _textNodeFilter(node){
    try{
      if (!node || node.nodeType !== 3) return NodeFilter.FILTER_REJECT;
      const text = node.nodeValue || '';
      if (!String(text).trim()) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p) return NodeFilter.FILTER_REJECT;
      if (p.closest('script, style, noscript')) return NodeFilter.FILTER_REJECT;
      if (p.closest('mark.md-about-mark')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }catch(_){
      return NodeFilter.FILTER_REJECT;
    }
  }

  function _highlight(root, query){
    const q = String(query || '').trim();
    if (!q) return [];
    const qLower = q.toLowerCase();
    const out = [];

    let walker = null;
    try{
      walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: _textNodeFilter });
    }catch(_){
      walker = null;
    }
    if (!walker) return [];

    const nodes = [];
    try{
      while (walker.nextNode()){
        nodes.push(walker.currentNode);
      }
    }catch(_){ }

    for (const node0 of nodes){
      let node = node0;
      try{
        let text = node && node.nodeValue ? String(node.nodeValue) : '';
        if (!text) continue;
        let idx = text.toLowerCase().indexOf(qLower);
        while (idx !== -1){
          // Split: [before][match][after]
          const matchNode = node.splitText(idx);
          const afterNode = matchNode.splitText(q.length);
          const mark = document.createElement('mark');
          mark.className = 'md-about-mark';
          mark.textContent = matchNode.nodeValue || '';
          const parent = matchNode.parentNode;
          if (parent){
            parent.replaceChild(mark, matchNode);
            out.push(mark);
          }
          node = afterNode;
          text = node && node.nodeValue ? String(node.nodeValue) : '';
          idx = text.toLowerCase().indexOf(qLower);
        }
      }catch(_){ /* keep going */ }
    }
    return out;
  }

  function _setCounter(){
    const total = _marks.length;
    const cur = (total && _activeIdx >= 0) ? (_activeIdx + 1) : 0;
    try{ if (counterEl) counterEl.textContent = `${cur} / ${total}`; }catch(_){ }
    try{ if (btnPrev) btnPrev.disabled = !total; }catch(_){ }
    try{ if (btnNext) btnNext.disabled = !total; }catch(_){ }
  }

  function _expandAncestors(el){
    let cur = el && el.parentElement ? el.parentElement : null;
    while (cur){
      try{
        if (cur.tagName && String(cur.tagName).toLowerCase() === 'details'){
          cur.open = true;
        }
      }catch(_){ }
      cur = cur.parentElement;
    }
  }

  function _goTo(idx){
    const total = _marks.length;
    if (!total){
      _activeIdx = -1;
      _setCounter();
      return;
    }
    let next = Number(idx);
    if (!Number.isFinite(next)) next = 0;
    if (next < 0) next = total - 1;
    if (next >= total) next = 0;

    try{
      if (_activeIdx >= 0 && _activeIdx < total){
        const prev = _marks[_activeIdx];
        if (prev) prev.classList.remove('md-about-mark--active');
      }
    }catch(_){ }

    _activeIdx = next;
    const mark = _marks[_activeIdx];
    if (mark){
      try{ mark.classList.add('md-about-mark--active'); }catch(_){ }
      try{ _expandAncestors(mark); }catch(_){ }
      try{
        mark.scrollIntoView({ behavior:'smooth', block:'center', inline:'nearest' });
      }catch(_){
        try{ mark.scrollIntoView(); }catch(__){ }
      }
    }
    _setCounter();
  }

  function _applySearch(query){
    const root = contentEl;
    if (!root) return;

    const q = String(query || '').trim();
    _lastQuery = q;

    try{ _unwrapMarks(root); }catch(_){ }
    _marks = [];
    _activeIdx = -1;

    if (!q){
      _setCounter();
      return;
    }

    _marks = _highlight(root, q);
    if (_marks.length){
      _goTo(0);
    } else {
      _setCounter();
    }
  }

  function _scheduleSearch(){
    if (!searchEl) return;
    const q = String(searchEl.value || '');
    if (_debounce) clearTimeout(_debounce);
    _debounce = setTimeout(() => {
      _debounce = null;
      _applySearch(q);
    }, 40);
  }

  function _setAllSectionsOpen(open){
    if (!contentEl) return;
    const ds = Array.from(contentEl.querySelectorAll('details.md-about-section')) || [];
    ds.forEach(d => { try{ d.open = !!open; }catch(_){ } });
  }

  function _focusSearch(){
    try{
      if (!searchEl) return;
      searchEl.focus({ preventScroll:true });
    }catch(_){
      try{ if (searchEl) searchEl.focus(); }catch(__){ }
    }
  }

  function _onAboutActivated(){
    if (!_isAboutActive()) return;
    void _ensureLoaded().then(() => {
      try{
        _focusSearch();
        _setCounter();
        if (searchEl && String(searchEl.value || '').trim()){
          _applySearch(searchEl.value);
        }
      }catch(_){ }
    });
  }

  // Wire search UI.
  try{
    if (searchEl){
      searchEl.addEventListener('input', _scheduleSearch);
      searchEl.addEventListener('search', _scheduleSearch); // built-in clear button
      searchEl.addEventListener('keydown', (e) => {
        if (!e) return;
        if (e.key === 'Enter'){
          e.preventDefault();
          if (e.shiftKey) _goTo(_activeIdx - 1);
          else _goTo(_activeIdx + 1);
          return;
        }
        if (e.key === 'Escape'){
          e.preventDefault();
          searchEl.value = '';
          _applySearch('');
          return;
        }
      });
    }
  }catch(_){ }

  try{ if (btnPrev) btnPrev.addEventListener('click', () => _goTo(_activeIdx - 1)); }catch(_){ }
  try{ if (btnNext) btnNext.addEventListener('click', () => _goTo(_activeIdx + 1)); }catch(_){ }
  try{ if (btnExpandAll) btnExpandAll.addEventListener('click', () => _setAllSectionsOpen(true)); }catch(_){ }
  try{ if (btnCollapseAll) btnCollapseAll.addEventListener('click', () => _setAllSectionsOpen(false)); }catch(_){ }

  // Detect switching to About pane.
  try{
    if (sidePaneEl && typeof MutationObserver === 'function'){
      const mo = new MutationObserver(() => { try{ _onAboutActivated(); }catch(_){ } });
      mo.observe(sidePaneEl, { attributes:true, attributeFilter:['data-pane'] });
    }
  }catch(_){ }

  // Also try once after load.
  try{
    if (document.readyState !== 'loading') _onAboutActivated();
    else document.addEventListener('DOMContentLoaded', _onAboutActivated, { once:true });
  }catch(_){ }

  window.MD_ABOUT = { _installed:true, ensureLoaded: _ensureLoaded };
})();