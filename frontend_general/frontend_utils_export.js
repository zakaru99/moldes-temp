// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ===== Word export: mini picker (reuses sheet picker look) =====
let _miniPickerDismiss = null;
function _ensureMiniPicker(){
  let el = document.getElementById('mdMiniPicker');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'mdMiniPicker';
  el.className = 'md-sheet-picker md-mini-picker';
  el.style.display = 'none';
  el.innerHTML = `
    <div class="md-sheet-picker-title"></div>
    <input class="md-sheet-picker-search" type="text" placeholder="Filter..." aria-label="Filter list" />
    <div class="md-sheet-picker-list"></div>
    <div class="md-sheet-picker-actions">
      <div class="left">
        <button type="button" data-act="all" title="Select all">All</button>
        <button type="button" data-act="none" title="Clear selection">None</button>
      </div>
      <div class="right">
        <button type="button" data-act="cancel">Cancel</button>
        <button type="button" class="primary" data-act="apply">Apply</button>
      </div>
    </div>
  `;
  document.body.appendChild(el);
  return el;
}

function _closeMiniPicker(){
  const el = document.getElementById('mdMiniPicker');
  if (el) el.style.display = 'none';
  if (typeof _miniPickerDismiss === 'function') _miniPickerDismiss();
  _miniPickerDismiss = null;
}

function _openMultiPicker(anchorEl, title, items, selected, onApply){
  const el = _ensureMiniPicker();
  const titleEl = el.querySelector('.md-sheet-picker-title');
  const searchEl = el.querySelector('.md-sheet-picker-search');
  const listEl = el.querySelector('.md-sheet-picker-list');
  const btnAll = el.querySelector('button[data-act="all"]');
  const btnNone = el.querySelector('button[data-act="none"]');
  const btnCancel = el.querySelector('button[data-act="cancel"]');
  const btnApply = el.querySelector('button[data-act="apply"]');
  if (titleEl) titleEl.textContent = String(title || '');
  if (searchEl) searchEl.value = '';

  const draft = new Set(Array.from((selected && typeof selected.forEach === 'function') ? selected : []));
  const allItems = Array.isArray(items) ? items.slice() : [];

  function normQ(){
    try{ return String(searchEl ? searchEl.value : '').trim().toLowerCase(); }catch(_){ return ''; }
  }

  function render(){
    if (!listEl) return;
    const q = normQ();
    listEl.innerHTML = '';
    const filtered = allItems.filter(it => {
      const t = (it && it.title) ? String(it.title) : '';
      return !q || t.toLowerCase().includes(q);
    });
    filtered.forEach(it => {
      const key = it && it.key != null ? String(it.key) : '';
      const t = (it && it.title) ? String(it.title) : key;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'md-sheet-picker-item' + (draft.has(key) ? ' active' : '');
      btn.textContent = t;
      btn.onclick = () => {
        if (draft.has(key)) draft.delete(key); else draft.add(key);
        btn.classList.toggle('active', draft.has(key));
      };
      listEl.appendChild(btn);
    });
  }

  function apply(){
    try{
      if (typeof onApply === 'function') onApply(new Set(Array.from(draft)));
    }finally{
      _closeMiniPicker();
    }
  }

  try{
    if (searchEl){
      searchEl.oninput = render;
      searchEl.onkeydown = (e)=>{ if (e && e.key === 'Enter'){ e.preventDefault(); apply(); } };
    }
    if (btnAll) btnAll.onclick = ()=>{ allItems.forEach(it => draft.add(String(it.key))); render(); };
    if (btnNone) btnNone.onclick = ()=>{ draft.clear(); render(); };
    if (btnCancel) btnCancel.onclick = _closeMiniPicker;
    if (btnApply) btnApply.onclick = apply;
  }catch(_){ }

  el.style.display = 'flex';
  render();

  // Position near the anchor (fixed).
  try{
    const pad = 8;
    const r = anchorEl && anchorEl.getBoundingClientRect ? anchorEl.getBoundingClientRect() : null;
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    const place = () => {
      const w = el.offsetWidth || 280;
      const h = el.offsetHeight || 260;
      const left = r ? Math.min(Math.max(pad, r.left), Math.max(pad, vw - w - pad)) : pad;
      let top = r ? (r.bottom + 8) : pad;
      if (top + h + pad > vh) top = r ? Math.max(pad, r.top - h - 8) : pad;
      el.style.left = `${Math.round(left)}px`;
      el.style.top  = `${Math.round(top)}px`;
    };
    requestAnimationFrame(place);
  }catch(_){ }

  const onDocDown = (ev) => {
    try{
      if (!el.contains(ev.target)) _closeMiniPicker();
    }catch(_){ _closeMiniPicker(); }
  };
  const onKey = (ev) => {
    if (ev && ev.key === 'Escape') _closeMiniPicker();
  };
  document.addEventListener('mousedown', onDocDown, true);
  document.addEventListener('keydown', onKey, true);
  _miniPickerDismiss = () => {
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onKey, true);
  };

  try{ if (searchEl) setTimeout(()=>{ try{ searchEl.focus(); }catch(_){ } }, 0); }catch(_){ }
}

function _setSegActive(container, attr, value){
  const v0 = String(value || '').trim().toLowerCase();
  const btns = Array.from(container ? container.querySelectorAll(`button[${attr}]`) : []) || [];
  btns.forEach(btn => {
    try{
      const v = String(btn.getAttribute(attr) || '').trim().toLowerCase();
      const isOn = (v === v0);
      btn.classList.toggle('active', isOn);
      btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    }catch(_){ }
  });
}

function _wordVisibleColumns(){
  try{
    const ths = (typeof thead !== 'undefined' && thead && thead.children) ? Array.from(thead.children) : [];
    const keyMap = (typeof getColMapByKey === 'function') ? getColMapByKey() : null;
    const out = [];
    for (let i = 1; i < ths.length; i++){ // skip checkbox column
      const th = ths[i];
      const key = (th && th.dataset && th.dataset.key) ? String(th.dataset.key) : '';
      if (!key) continue;
      const title = (th && th.textContent) ? String(th.textContent).trim() : key;
      const spec = (keyMap && key in keyMap) ? keyMap[key] : null;
      out.push({ key, title, spec });
    }
    return out;
  }catch(_){
    return [];
  }
}

function _wordEnsureSelectionDefaults(){
  if (WORD_EXPORT_STATE.colMode !== 'custom') return;
  // Default behavior: in Custom mode, start with NO columns selected.
  // Selections are session-scoped only (in-memory `WORD_EXPORT_STATE`).
  if (WORD_EXPORT_STATE.selectedKeys && typeof WORD_EXPORT_STATE.selectedKeys.has === 'function') return;
  WORD_EXPORT_STATE.selectedKeys = new Set();
}

function _wordUpdateHint(){
  if (!wordColumnsHint) return;
  if (WORD_EXPORT_STATE.colMode !== 'custom'){
    wordColumnsHint.style.display = 'none';
    wordColumnsHint.textContent = '';
    return;
  }
  const cols = _wordVisibleColumns();
  const sel = WORD_EXPORT_STATE.selectedKeys || new Set();
  const nSel = cols.filter(c => sel.has(c.key)).length;
  wordColumnsHint.textContent = `Selected ${nSel}/${cols.length} columns`;
  wordColumnsHint.style.display = 'block';
}

function _wordUpdateUi(){
  try{ _setSegActive(wordColModeButtons, 'data-word-colmode', WORD_EXPORT_STATE.colMode); }catch(_){ }
  try{ _setSegActive(wordOrientationButtons, 'data-word-orient', WORD_EXPORT_STATE.orientation); }catch(_){ }
  try{ _setSegActive(wordStructModeButtons, 'data-word-structmode', WORD_EXPORT_STATE.structureMode); }catch(_){ }
  try{ _wordUpdateHint(); }catch(_){ }
}

// ---- Export pane controller (segmented UI) ----
const ExportPane = (function(){
  const _state = { format: 'json', scope: 'current' };

  function _normFormat(v){
    const s = String(v || '').trim().toLowerCase();
    return (s === 'json' || s === 'txt' || s === 'csv' || s === 'xlsx' || s === 'docx' || s === 'sdf') ? s : 'json';
  }
  function _normScope(v){
    const s = String(v || '').trim().toLowerCase();
    return (s === 'all') ? 'all' : 'current';
  }

  function _isImportLocked(){
    try{
      return !!(window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive());
    }catch(_){
      return false;
    }
  }

  function updateLockUi(){
    const locked = _isImportLocked();
    try{ if (btnExportDo) btnExportDo.disabled = locked; }catch(_){ }
    try{ if (btnWordExportDo) btnWordExportDo.disabled = locked; }catch(_){ }
    try{ if (exportLockNotice) exportLockNotice.style.display = locked ? 'block' : 'none'; }catch(_){ }
  }

  function _setButtonsActive(container, attr, activeValue){
    const btns = Array.from(container ? container.querySelectorAll(`button[${attr}]`) : []) || [];
    btns.forEach(btn => {
      try{
        const v = String(btn.getAttribute(attr) || '').trim().toLowerCase();
        const isOn = (v === activeValue);
        btn.classList.toggle('active', isOn);
        btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
        // DOCX/SDF export are current-tab only; disable "All Tabs" to avoid confusion.
        if (attr === 'data-export-scope'){
          const shouldDisable = (((_state.format === 'docx') || (_state.format === 'sdf')) && v === 'all');
          btn.disabled = shouldDisable;
          if (shouldDisable && isOn) btn.classList.remove('active');
        }
      }catch(_){ }
    });
  }

  function _updateHelp(){
    if (!exportHelp) return;
    try{
      const parts = [];
      if (_state.format === 'xlsx') parts.push('XLSX export uses the local API server.');
      if (_state.format === 'docx') parts.push('DOCX export uses the local API server.');
      if (_state.format === 'sdf') parts.push('SDF export uses the local API server.');
      if (_state.format === 'json') parts.push('JSON export downloads per-tab JSON files. (All Tabs: a single .zip containing per-tab JSONs.)');
      exportHelp.textContent = parts.join(' ');
      exportHelp.style.display = parts.length ? 'block' : 'none';
    }catch(_){ }
  }

  function _updateWordVisibility(){
    const on = (_state.format === 'docx');
    try{ if (wordExportOptions) wordExportOptions.style.display = on ? 'flex' : 'none'; }catch(_){ }
    try{ if (exportActionsRow) exportActionsRow.style.display = on ? 'none' : 'flex'; }catch(_){ }
    if (on){
      try{ _wordEnsureSelectionDefaults(); }catch(_){ }
      try{ _wordUpdateUi(); }catch(_){ }
    }
  }

  function _updateUi(){
    _setButtonsActive(exportFormatButtons, 'data-export-format', _state.format);
    _setButtonsActive(exportScopeButtons,  'data-export-scope',  _state.scope);
    _updateHelp();
    updateLockUi();
    _updateWordVisibility();
  }

  function setFormat(fmt){
    _state.format = _normFormat(fmt);
    if (_state.format === 'docx' || _state.format === 'sdf') _state.scope = 'current';
    _updateUi();
  }

  function setScope(scope){
    const next = _normScope(scope);
    _state.scope = (_state.format === 'docx' || _state.format === 'sdf') ? 'current' : next;
    _updateUi();
  }

  function get(){
    return { format: _state.format, scope: _state.scope };
  }

  async function _doExport(){
    if (_isImportLocked()){
      try{ window.showInfoToast('Import in progress. Export is disabled until it finishes.'); }catch(_){ }
      updateLockUi();
      return;
    }

    const cfg = get();
    try{
      await _performExport(cfg);
    }finally{
      try{
        if (window.RTUMs && typeof window.RTUMs.status === 'function'){
          window.RTUMs.status('', { sticky:false, log:false });
        }
      }catch(_){ }
    }
  }

  function install(){
    // Defaults: current tab + JSON (already set in _state, but keep DOM in sync).
    _state.format = 'json';
    _state.scope = 'current';

    try{
      if (exportFormatButtons){
        exportFormatButtons.addEventListener('click', (ev) => {
          const btn = ev && ev.target && ev.target.closest ? ev.target.closest('button[data-export-format]') : null;
          if (!btn) return;
          setFormat(btn.getAttribute('data-export-format'));
        });
      }
      if (exportScopeButtons){
        exportScopeButtons.addEventListener('click', (ev) => {
          const btn = ev && ev.target && ev.target.closest ? ev.target.closest('button[data-export-scope]') : null;
          if (!btn) return;
          if (btn.disabled) return;
          setScope(btn.getAttribute('data-export-scope'));
        });
      }
      if (btnExportDo){
        btnExportDo.addEventListener('click', _doExport);
      }
      if (btnWordExportDo){
        btnWordExportDo.addEventListener('click', _doExport);
      }

      // Word export options UI
      if (wordColModeButtons){
        wordColModeButtons.addEventListener('click', (ev) => {
          const btn = ev && ev.target && ev.target.closest ? ev.target.closest('button[data-word-colmode]') : null;
          if (!btn) return;
          const v = String(btn.getAttribute('data-word-colmode') || '').trim().toLowerCase();
          WORD_EXPORT_STATE.colMode = (v === 'custom') ? 'custom' : 'all';
          _wordEnsureSelectionDefaults();
          _wordUpdateUi();

          // UX: in Custom mode, open the picker immediately (anchored to the button).
          if (WORD_EXPORT_STATE.colMode === 'custom'){
            try{
              const cols = _wordVisibleColumns().map(c => ({ key: c.key, title: c.title }));
              _openMultiPicker(btn, 'Select columns', cols, WORD_EXPORT_STATE.selectedKeys, (nextSet) => {
                WORD_EXPORT_STATE.selectedKeys = nextSet || new Set();
                _wordUpdateUi();
              });
            }catch(_){ }
          }
        });
      }
      if (wordOrientationButtons){
        wordOrientationButtons.addEventListener('click', (ev) => {
          const btn = ev && ev.target && ev.target.closest ? ev.target.closest('button[data-word-orient]') : null;
          if (!btn) return;
          const v = String(btn.getAttribute('data-word-orient') || '').trim().toLowerCase();
          WORD_EXPORT_STATE.orientation = (v === 'landscape') ? 'landscape' : 'portrait';
          _wordUpdateUi();
        });
      }
      if (wordStructModeButtons){
        wordStructModeButtons.addEventListener('click', (ev) => {
          const btn = ev && ev.target && ev.target.closest ? ev.target.closest('button[data-word-structmode]') : null;
          if (!btn) return;
          const v = String(btn.getAttribute('data-word-structmode') || '').trim().toLowerCase();
          WORD_EXPORT_STATE.structureMode = (v === 'smiles') ? 'smiles' : 'pictures';
          _wordUpdateUi();
        });
      }
    }catch(_){ }

    _updateUi();
  }

  return { install, setFormat, setScope, get, updateLockUi };
})();
window.ExportPane = ExportPane;
try{ ExportPane.install(); }catch(_){ }

function _escapeCsvCell(v){
  const s = (v == null) ? '' : String(v);
  if (/[",\r\n]/.test(s)){
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function _toCsv(headers, rows){
  const out = [];
  out.push((headers || []).map(_escapeCsvCell).join(','));
  (rows || []).forEach(r => {
    out.push((r || []).map(_escapeCsvCell).join(','));
  });
  return out.join('\n');
}

function _toTsv(headers, rows){
  function clean(v){
    return (v == null) ? '' : String(v).replace(/\t/g, ' ').replace(/\r?\n/g, ' ');
  }
  const out = [];
  out.push((headers || []).map(clean).join('\t'));
  (rows || []).forEach(r => {
    out.push((r || []).map(clean).join('\t'));
  });
  return out.join('\n');
}

function _splitStructureIdTokens(v){
  const s = (v == null) ? '' : String(v).trim();
  if (!s) return [];
  return s.split(/[,\s;]+/).map(t => t.trim()).filter(Boolean);
}

function _structureIdsForRow(r){
  const out = [];
  const seen = new Set();
  const ids = (r && Array.isArray(r._structureIds)) ? r._structureIds : [];
  for (const raw of ids){
    for (const t of _splitStructureIdTokens(raw)){
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(t);
    }
  }
  const fallback = (r && r.id != null) ? String(r.id).trim() : '';
  for (const t of _splitStructureIdTokens(fallback)){
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function _structureIdLotViewTextForRow(r, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const multiline = (o.multiline !== false);
  try{
    const wd = (typeof window !== 'undefined') ? window.WellData : null;
    const idx = (wd && typeof wd.ensureRowIndex === 'function') ? wd.ensureRowIndex(r) : (r && r._wellIndex) ? r._wellIndex : null;
    const lines = (idx && Array.isArray(idx.lines)) ? idx.lines : [];
    if (!lines.length) return '';
    const text = lines
      .map(line => (line && line.kind === 'sep') ? '' : String((line && line.structure_id) || '').trim())
      .join('\n');
    if (multiline) return text;
    return text.replace(/\n+/g, '; ').replace(/\s+/g, ' ').trim();
  }catch(_){
    return '';
  }
}

function _structureIdDisplayForRow(r, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const multiline = !!o.multiline;
  const includeMessage = (o.includeMessage !== false);
  const lotView = (o.lotView != null) ? !!o.lotView : !!(o.tab && o.tab.structIdLotView);
  if (!r) return '';
  const msg = includeMessage ? String(r._sidComment || r._acasComment || '').trim() : '';
  if (msg) return msg;
  const ids = _structureIdsForRow(r);
  if (lotView){
    const lotText = _structureIdLotViewTextForRow(r, { multiline });
    if (lotText) return lotText;
  }
  if (ids.length) return multiline ? ids.join('\n') : ids.join('; ');
  return '';
}

function _tabShapeForRows(rows){
  let maxPos = 0;
  let maxStaples = 0;
  for (const r of (rows || [])){
    const ann = (r && r.ann) ? r.ann : {};

    let posMax = 0;
    if (Array.isArray(ann.residues) && ann.residues.length){
      for (let i = 0; i < ann.residues.length; i++){
        const res = ann.residues[i];
        const n = Number(res && (res.pos ?? res.position ?? (i + 1)));
        if (Number.isFinite(n)) posMax = Math.max(posMax, n);
      }
      posMax = Math.max(posMax, ann.residues.length);
    }
    const posHint = Number(ann.maxPos || 0);
    maxPos = Math.max(maxPos, posMax, posHint);

    const stCount = Array.isArray(ann.staples) ? ann.staples.length : 0;
    const stHint  = Number(ann.stapleCount || 0);
    maxStaples = Math.max(maxStaples, stCount, stHint);
  }
  return { maxPos, maxStaples };
}

function _tabFrozenKeySet(tab){
  let s = new Set();
  try{
    const raw = tab && tab.frozenCols;
    if (raw instanceof Set) s = new Set(Array.from(raw));
    else if (Array.isArray(raw)) s = new Set(raw);
  }catch(_){ s = new Set(); }
  try{ s.add('sel'); }catch(_){ }
  return s;
}

function _tabVisualColumnDescriptors(tab, shape){
  const t = tab || {};
  const cols = [];
  const maxPos = Math.max(0, Number(shape && shape.maxPos || 0) || 0);
  const maxStaples = Math.max(0, Number(shape && shape.maxStaples || 0) || 0);

  cols.push({ key:'sel',        kind:'sel' });
  cols.push({ key:'structure',  kind:'structure' });

  const customCols = Array.isArray(t.customCols) ? t.customCols : [];
  customCols.forEach((c, j) => {
    const key = (c && c.key) ? c.key : ('meta:' + String(j + 1));
    cols.push({ key, kind:'meta', j });
  });

  if (maxPos > 0){
    cols.push({ key:'ncap', kind:'ncap' });
    for (let i = 1; i <= maxPos; i++){
      cols.push({ key:'res:' + String(i), kind:'res', pos:i });
    }
    cols.push({ key:'ccap', kind:'ccap' });
  }

  for (let s = 1; s <= maxStaples; s++){
    cols.push({ key:'staple:' + String(s), kind:'staple', idx:s });
  }

  const frozenKeys = _tabFrozenKeySet(t);
  const frozenList = [];
  const normalList = [];
  for (const c of cols){
    if (frozenKeys.has(c.key)) frozenList.push(c);
    else normalList.push(c);
  }
  return frozenList.concat(normalList);
}

function _exportHeaderForColDesc(desc, tab){
  if (!desc) return '';
  switch (desc.kind){
    case 'structure':  return 'Structure';
    case 'id:virtual': return 'Virtual ID';
    case 'meta': {
      const cols = Array.isArray(tab && tab.customCols) ? tab.customCols : [];
      const c = cols[desc.j] || null;
      const name = (c && c.name != null) ? String(c.name) : '';
      const key  = (c && c.key != null) ? String(c.key) : String(desc.key || '');
      if (key === 'id:structure_id') return (tab && tab.structIdLotView) ? 'Structure ID (lot view)' : 'Structure ID';
      return (name && name.trim()) ? name : key;
    }
    case 'ncap':       return 'N-Term Cap';
    case 'ccap':       return 'C-Term Cap';
    case 'res':        return String(desc.pos);
    case 'staple':     return 'Staple-' + String(desc.idx);
    default:           return '';
  }
}

function _exportResModeValue(tab, opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  if (o.resMode != null) return String(o.resMode || '');
  try{
    if (typeof resMode !== 'undefined' && resMode && resMode.value){
      return String(resMode.value || '');
    }
  }catch(_){ }
  try{
    if (tab && tab.resModeValue) return String(tab.resModeValue || '');
  }catch(_){ }
  return 'struct';
}

function _exportResidueValue(row, pos, mode){
  try{
    const staged = (typeof getStagedResidue === 'function') ? getStagedResidue(row, pos) : null;
    let res = staged || null;
    if (!res){
      try{
        if (typeof getResAt === 'function') res = (row && row.ann) ? getResAt(row.ann, pos) : null;
      }catch(_){ res = null; }
    }
    if (!res){
      const arr = (row && row.ann && Array.isArray(row.ann.residues)) ? row.ann.residues : [];
      for (const r of arr){
        const p = (r && (r.pos != null ? r.pos : r.position));
        if (p != null && Number(p) === Number(pos)) { res = r; break; }
      }
      if (!res){
        const idx = Number(pos) - 1;
        if (Number.isInteger(idx) && idx >= 0 && idx < arr.length) res = arr[idx];
      }
    }
    if (!res) return '';

    const m = String(mode || '').toLowerCase();
    if (m === 'one') return res.one || '';
    if (m === 'three') return res.three || '';

    if (m === 'mixed'){
      try{
        const lbl = (typeof labelForMode === 'function') ? labelForMode(res, 'mixed') : '';
        if (lbl && lbl.length) return lbl;
      }catch(_){ }
    }

    if (m === 'struct' || m === 'mixed' || m === 'smiles'){
      const base = res.smiles || '';
      let starred = false;
      try{ starred = (typeof isStarred === 'function') ? !!isStarred(res) : false; }catch(_){ starred = false; }
      return base + (starred ? '*' : '');
    }

    return '';
  }catch(_){
    return '';
  }
}

function _exportStapleValue(row, idx){
  try{
    const st = (row && row.ann && Array.isArray(row.ann.staples)) ? row.ann.staples[idx - 1] : null;
    return (st && st.smiles) ? String(st.smiles) : '';
  }catch(_){
    return '';
  }
}

function _exportValueForColDesc(row, desc, tab, opts){
  const r = row || {};
  if (!desc) return '';
  switch (desc.kind){
    case 'structure':
      return r.smiles || '';
    case 'id:virtual':
      return r.virtualId || '';
    case 'meta': {
      const cols = Array.isArray(tab && tab.customCols) ? tab.customCols : [];
      const c = cols[desc.j] || null;
      const key = (c && c.key) ? c.key : desc.key;
      if (!key) return '';
      if (key === 'id:smiles') return (r && r.smiles) ? r.smiles : '';
      if (key === 'id:structure_id') return _structureIdDisplayForRow(r, { multiline: true, lotView: !!(tab && tab.structIdLotView) });
      const v = (r && r.meta) ? r.meta[key] : '';
      return (v == null) ? '' : String(v);
    }
    case 'ncap':
      return (r.ann && r.ann.ncap && r.ann.ncap.label) ? r.ann.ncap.label : '';
    case 'ccap':
      return (r.ann && r.ann.ccap && r.ann.ccap.label) ? r.ann.ccap.label : '';
    case 'res': {
      const mode = _exportResModeValue(tab, opts);
      return _exportResidueValue(r, desc.pos, mode);
    }
    case 'staple':
      return _exportStapleValue(r, desc.idx);
    default:
      return '';
  }
}

function _tabularForTab(tab, rowsOrdered, opts){
  const t = tab || {};
  const o = (opts && typeof opts === 'object') ? opts : {};
  const includeTabName = !!o.includeTabName;

  const rowsAll = Array.isArray(t.rows) ? t.rows : [];
  const ordered = Array.isArray(rowsOrdered) ? rowsOrdered : rowsAll;
  const shape = _tabShapeForRows(rowsAll);
  const colDescs = _tabVisualColumnDescriptors(t, shape).filter(c => c.kind !== 'sel');

  const headers = [];
  if (includeTabName) headers.push('Tab');
  colDescs.forEach(d => headers.push(_exportHeaderForColDesc(d, t)));

  const rows = (ordered || []).map(r => {
    const arr = [];
    if (includeTabName) arr.push((t && t.name) ? String(t.name) : '');
    colDescs.forEach(d => arr.push(_exportValueForColDesc(r, d, t, o)));
    return arr;
  });

  return { headers, rows };
}

function _collectUnionCustomNames(tabsArr){
  const seen = new Set();
  const names = [];
  (tabsArr || []).forEach(t => {
    const cols = Array.isArray(t && t.customCols) ? t.customCols : [];
    cols.forEach(c => {
      const name = (c && c.name) ? String(c.name) : String((c && c.key) || '');
      const key = name.trim().toLowerCase();
      if (!key) return;
      if (seen.has(key)) return;
      seen.add(key);
      names.push(name);
    });
  });
  return names;
}

function _tabularForAllTabsCombined(){
  const tabsArr = Array.isArray(tabs) ? tabs.slice() : [];
  const unionNames = _collectUnionCustomNames(tabsArr);
  const unionLower = unionNames.map(n => String(n || '').trim().toLowerCase());

  let maxPos = 0;
  let maxStaples = 0;
  tabsArr.forEach(t => {
    const rowsSrc = Array.isArray(t && t.rows) ? t.rows : [];
    const shape = _tabShapeForRows(rowsSrc);
    maxPos = Math.max(maxPos, shape.maxPos || 0);
    maxStaples = Math.max(maxStaples, shape.maxStaples || 0);
  });

  const headers = ['Tab', 'Structure'].concat(unionNames);
  if (maxPos > 0){
    headers.push('N-Term Cap');
    for (let i = 1; i <= maxPos; i++) headers.push(String(i));
    headers.push('C-Term Cap');
  }
  for (let s = 1; s <= maxStaples; s++) headers.push('Staple-' + String(s));
  const rows = [];

  tabsArr.forEach(t => {
    const cols = Array.isArray(t && t.customCols) ? t.customCols : [];
    const nameToKey = new Map();
    cols.forEach(c => {
      const nm = (c && c.name) ? String(c.name) : String((c && c.key) || '');
      const k = (c && c.key) ? String(c.key) : '';
      const kk = String(nm || '').trim().toLowerCase();
      if (!kk || !k) return;
      if (!nameToKey.has(kk)) nameToKey.set(kk, k);
    });

	    const rowsSrc = Array.isArray(t && t.rows) ? t.rows : [];
	    rowsSrc.forEach(r => {
	      const arr = [];
	      arr.push(t && t.name ? String(t.name) : '');
		      const smi = (r && r.smiles) ? r.smiles : '';
		      arr.push(smi); // Structure (canonical; always present)
		      unionLower.forEach(kl => {
		        const k = nameToKey.get(kl) || null;
		        const v = (k === 'id:smiles')
		          ? ((r && r.smiles) ? r.smiles : '')
	          : (k === 'id:structure_id')
	            ? _structureIdDisplayForRow(r, { multiline: true, lotView: !!(t && t.structIdLotView) })
	            : ((k && r && r.meta) ? r.meta[k] : '');
	        arr.push(v == null ? '' : v);
	      });

      if (maxPos > 0){
        arr.push((r && r.ann && r.ann.ncap && r.ann.ncap.label) ? r.ann.ncap.label : '');
        const mode = (t && t.resModeValue) ? t.resModeValue : 'struct';
        for (let i = 1; i <= maxPos; i++){
          arr.push(_exportResidueValue(r, i, mode));
        }
        arr.push((r && r.ann && r.ann.ccap && r.ann.ccap.label) ? r.ann.ccap.label : '');
      }
      for (let s = 1; s <= maxStaples; s++){
        arr.push(_exportStapleValue(r, s));
      }
      rows.push(arr);
    });
  });

  return { headers, rows };
}

async function _exportXlsx(scope){
  const ok = await checkServer(true);
  if (!ok){
    showErrorModal('Local API is not running', 'Please start moldes_api_server.py; the status will update automatically.');
    return;
  }

  const tabsPayload = [];
  if (scope === 'all'){
    const tabsArr = Array.isArray(tabs) ? tabs : [];
    tabsArr.forEach(t => {
      const rowsSrc = Array.isArray(t && t.rows) ? t.rows : [];
      const mode = (t && t.resModeValue) ? t.resModeValue : 'struct';
      const tabular = _tabularForTab(t || {}, rowsSrc, { resMode: mode });
      tabsPayload.push({
        name: (t && t.name) ? String(t.name) : 'Tab',
        columns: tabular.headers,
        rows: tabular.rows
      });
    });
  } else {
    const ordered = computeDisplayOrderRows();
    const active = (typeof getActiveTab === 'function') ? getActiveTab() : null;
	    const tab = {
	      name: (active && active.name) ? String(active.name) : 'Tab',
	      rows: Array.isArray(state && state.rows) ? state.rows : [],
	      customCols: Array.isArray(state && state.customCols) ? state.customCols : [],
	      frozenCols: (state && state.frozenCols) ? state.frozenCols : new Set(['sel']),
	      resModeValue: (active && active.resModeValue) ? active.resModeValue : null,
	      structIdLotView: !!(state && state.structIdLotView),
	    };
    const tabular = _tabularForTab(tab, ordered || [], {});
    tabsPayload.push({ name: tab.name, columns: tabular.headers, rows: tabular.rows });
  }

  const filename = defaultFilename('xlsx');
  try{
    if (window.RTUMs && typeof window.RTUMs.status === 'function'){
      window.RTUMs.status('Export: preparing XLSX...', { sticky:true, log:false });
    }
  }catch(_){ }

  const resp = await fetch(API + '/export/tabular', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'xlsx', filename, tabs: tabsPayload })
  });

  if (!resp.ok){
    const obj = await resp.json().catch(() => ({}));
    const msg = (obj && obj.error) ? String(obj.error) : ('HTTP ' + resp.status);
    showErrorModal('Export failed', msg);
    return;
  }

  const blob = await resp.blob();
  downloadBlob(filename, blob);
}

function _wordFindResAt(ann, pos){
  if (!ann) return null;
  try{
    if (typeof getResAt === 'function') return getResAt(ann, pos);
  }catch(_){ }
  const arr = (ann && Array.isArray(ann.residues)) ? ann.residues : [];
  for (const r of arr){
    const p = (r && (r.pos != null ? r.pos : r.position));
    if (p != null && Number(p) === Number(pos)) return r;
  }
  const idx = Number(pos) - 1;
  if (Number.isInteger(idx) && idx >= 0 && idx < arr.length) return arr[idx];
  return null;
}

function _wordCellText(row, col){
  const r = row || {};
  const key = (col && col.key != null) ? String(col.key) : '';
  const spec = (col && col.spec) ? col.spec : null;
  const type = (spec && spec.type) ? String(spec.type) : '';
  if (type === 'structure') return (r.smiles || '');
  if (type === 'id:virtual') return (r.virtualId || '');
  if (type === 'smiles') return (r.smiles || '');
  if (type === 'meta'){
    if (key === 'id:smiles') return (r.smiles || '');
    if (key === 'id:structure_id') return _structureIdDisplayForRow(r, { multiline: true, lotView: !!(state && state.structIdLotView) });
    const v = (r.meta && key) ? r.meta[key] : '';
    return (v == null) ? '' : String(v);
  }
  if (type === 'ncap'){
    const nc = (r.ann && r.ann.ncap) ? r.ann.ncap : null;
    if (!nc) return '';
    return (nc.smiles || nc.smiles_raw || nc.label || '');
  }
  if (type === 'ccap'){
    const cc = (r.ann && r.ann.ccap) ? r.ann.ccap : null;
    if (!cc) return '';
    return (cc.smiles || cc.smiles_raw || cc.label || '');
  }
  if (type === 'res'){
    const pos = spec && spec.pos;
    let res = null;
    try{ if (typeof getStagedResidue === 'function') res = getStagedResidue(r, pos); }catch(_){ res = null; }
    if (!res) res = _wordFindResAt(r.ann, pos);
    if (!res) return '';
    const base = res.smiles || '';
    let star = false;
    try{ if (typeof isStarred === 'function') star = !!isStarred(res); }catch(_){ star = false; }
    if (!star) star = !!(res && res.star);
    return base ? (base + (star ? '*' : '')) : '';
  }
  if (type === 'staple'){
    const idx = spec && spec.idx;
    const st = (r.ann && Array.isArray(r.ann.staples)) ? (r.ann.staples[(Number(idx) || 1) - 1] || null) : null;
    if (!st) return '';
    return st.smiles || '';
  }
  return '';
}

async function _performExport(opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const fmt = String(o.format || 'json').trim().toLowerCase();
  const scope = (String(o.scope || 'current').trim().toLowerCase() === 'all') ? 'all' : 'current';

  // Ensure the active tab snapshot stays up-to-date for per-tab view flags (session only).
  try{
    if (typeof getActiveTab === 'function' && typeof snapshotActiveTab === 'function'){
      const current = getActiveTab();
      if (current) snapshotActiveTab(current);
    }
  }catch(_){ }

  if (fmt === 'xlsx'){
    await _exportXlsx(scope);
    return;
  }

  if (fmt === 'docx'){
    if (scope === 'all'){
      try{ window.showInfoToast('DOCX export supports current tab only; exporting current tab.'); }catch(_){ }
    }

    const ordered = computeDisplayOrderRows();
    const rows = ordered.slice();
    if (!rows.length){ try{ showInfoToast('Nothing to export.'); }catch(_){ } return; }

    let cols = _wordVisibleColumns();
    if (WORD_EXPORT_STATE.colMode === 'custom'){
      _wordEnsureSelectionDefaults();
      const sel = WORD_EXPORT_STATE.selectedKeys || new Set();
      cols = cols.filter(c => sel.has(c.key));
    }
    if (!cols.length){ try{ showInfoToast('No columns selected.'); }catch(_){ } return; }

    // Reuse the same SVG label scale knobs as the main grid renderer (if available)
    // so the exported structures match the UI styling more closely.
    let labelPayload = {};
    try{
      if (typeof _svgLabelPayload === 'function'){
        const p = _svgLabelPayload();
        if (p && typeof p === 'object') labelPayload = p;
      }
    }catch(_){ labelPayload = {}; }

    const columns = cols.map(c => ({
      key: c.key,
      title: c.title,
      kind: (c.spec && String(c.spec.type || '') === 'structure') ? 'structure' : 'text'
    }));
    const rowsPayload = rows.map(r => cols.map(c => _wordCellText(r, c)));
    const filename = defaultFilename('docx');

    try{
      if (window.RTUMs && typeof window.RTUMs.status === 'function'){
        window.RTUMs.status('Export: preparing DOCX...', { sticky:true, log:false });
      }
    }catch(_){ }

    let resp = null;
    try{
      resp = await fetch(API + '/export/docx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format: 'docx',
          filename,
          orientation: WORD_EXPORT_STATE.orientation,
          structure_mode: WORD_EXPORT_STATE.structureMode,
          ...labelPayload,
          columns,
          rows: rowsPayload
        })
      });
    }catch(e){
      showErrorModal('Export failed', String(e));
      return;
    }

    if (!resp.ok){
      const obj = await resp.json().catch(() => ({}));
      const msg = (obj && obj.error) ? String(obj.error) : ('HTTP ' + resp.status);
      showErrorModal('Export failed', msg);
      return;
    }

    // Optional warnings: server may skip rows that can't be converted to molblocks.
    let skippedCount = 0;
    let skippedIdxs = '';
    let skippedFirst = '';
    try{
      skippedCount = parseInt(String(resp.headers.get('X-MD-SDF-Skipped-Count') || '0'), 10) || 0;
      skippedIdxs = String(resp.headers.get('X-MD-SDF-Skipped-Indices') || '');
      skippedFirst = String(resp.headers.get('X-MD-SDF-Skipped-First') || '');
    }catch(_){ skippedCount = 0; skippedIdxs = ''; skippedFirst = ''; }

    const blob = await resp.blob();
    downloadBlob(filename, blob);
    if (skippedCount > 0){
      try{
        const hint = skippedIdxs ? ` (first: ${skippedIdxs})` : '';
        showInfoToast(`SDF export completed with warnings: skipped ${skippedCount} row(s)${hint}.`);
      }catch(_){ }
      try{
        console.warn('SDF export skipped rows', { skippedCount, skippedIdxs, skippedFirst });
      }catch(_){ }
    }
    return;
  }

  if (fmt === 'sdf'){
    if (scope === 'all'){
      try{ window.showInfoToast('SDF export supports current tab only; exporting current tab.'); }catch(_){ }
    }

    const ok = await checkServer(true);
    if (!ok){
      showErrorModal('Local API is not running', 'Please start moldes_api_server.py; the status will update automatically.');
      return;
    }

    // Export must ignore active filters, but preserve the current sort order.
    const ordered = computeDisplayOrderRows({ ignoreFilters: true });
    const rows = (ordered || []).filter(r => {
      try{ return !!String((r && r.smiles) ? r.smiles : '').trim(); }catch(_){ return false; }
    });
    if (!rows.length){ try{ showInfoToast('Nothing to export.'); }catch(_){ } return; }

    const active = (typeof getActiveTab === 'function') ? getActiveTab() : null;
    const tab = {
      name: (active && active.name) ? String(active.name) : 'Tab',
      rows: Array.isArray(state && state.rows) ? state.rows : [],
      customCols: Array.isArray(state && state.customCols) ? state.customCols : [],
      frozenCols: (state && state.frozenCols) ? state.frozenCols : new Set(['sel']),
      resModeValue: (active && active.resModeValue) ? active.resModeValue : null,
      structIdLotView: !!(state && state.structIdLotView),
    };
    const shape = _tabShapeForRows(tab.rows);
    const colDescs = _tabVisualColumnDescriptors(tab, shape).filter(c => c && c.kind !== 'sel');

    const filename = defaultFilename('sdf');
    const records = rows.map((r, i) => ({
      title: `row_${i + 1}`,
      smiles: String((r && r.smiles) ? r.smiles : '').trim(),
      props: colDescs.map(d => ({
        name: _exportHeaderForColDesc(d, tab),
        value: _exportValueForColDesc(r, d, tab, {})
      }))
    }));

    try{
      if (window.RTUMs && typeof window.RTUMs.status === 'function'){
        window.RTUMs.status('Export: preparing SDF...', { sticky:true, log:false });
      }
    }catch(_){ }

    let resp = null;
    try{
      resp = await fetch(API + '/export/sdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename, v3000: true, coordgen: true, records })
      });
    }catch(e){
      showErrorModal('Export failed', String(e));
      return;
    }

    if (!resp.ok){
      const obj = await resp.json().catch(() => ({}));
      const msg = (obj && obj.error) ? String(obj.error) : ('HTTP ' + resp.status);
      showErrorModal('Export failed', msg);
      return;
    }

    const blob = await resp.blob();
    downloadBlob(filename, blob);
    return;
  }

  if (fmt === 'json'){
    // Snapshot the active tab so `tabs[]` contains the latest in-memory state.
    try{
      const cur = (typeof getActiveTab === 'function') ? getActiveTab() : null;
      if (cur) snapshotActiveTab(cur);
    }catch(_){ }

    const tabsToExport = (function(){
      if (scope === 'all'){
        return Array.isArray(tabs) ? tabs.slice() : [];
      }
      const cur = (typeof getActiveTab === 'function') ? getActiveTab() : null;
      return cur ? [cur] : [];
    })();

    const anyRows = tabsToExport.some(t => t && Array.isArray(t.rows) && t.rows.length);
    if (!anyRows){ try{ showInfoToast('Nothing to export.'); }catch(_){ } return; }

    // Block export until we can embed Average-mode assay values (abort on error as requested).
    try{
      await _mdEnsureAssayAveragesForJsonExport(tabsToExport);
    }catch(e){
      showErrorModal('Export failed', `Unable to fetch assay averages for JSON export.\n\n${String(e)}`);
      return;
    }

    function _ownerForTabId(tabId){
      const id = Number(tabId);
      if (!Number.isFinite(id) || id <= 0) return '';
      try{
        if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.getOwner === 'function'){
          return String(window.MD_TABS_AUTOSAVE.getOwner(id) || '').trim();
        }
      }catch(_){ }
      try{
        const st = (window.MD_AUTH_STATE && typeof window.MD_AUTH_STATE === 'object') ? window.MD_AUTH_STATE : {};
        const mode = String(st.mode || '').trim().toLowerCase();
        if (mode === 'guest') return 'guest';
        if (mode === 'user') return sanitizeUserName(String(st.user || ''));
      }catch(_){ }
      return '';
    }

    function _tabFilenameNow(tabId, owner){
      const d = new Date();
      const ts = [d.getFullYear(), pad2(d.getMonth()+1), pad2(d.getDate()), pad2(d.getHours()), pad2(d.getMinutes()), pad2(d.getSeconds())].join('_');
      const tid = String(Math.max(0, Math.floor(Number(tabId) || 0))).padStart(8,'0');
      const own = sanitizeUserName(String(owner || '')) || 'user';
      return `tab_${tid}_${own}_${ts}.json`;
    }

    function _perTabWrapperFromSnapshot(tab){
      const t = (tab && typeof tab === 'object') ? tab : null;
      const id = (t && t.id != null) ? Math.floor(Number(t.id)) : 0;
      const owner = _ownerForTabId(id) || 'user';
      const now = new Date();
      const nowUi = `${now.getFullYear()}-${pad2(now.getMonth()+1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
      const exportTab = (function(){
        try{
          const text = buildJsonSnapshot([t]);
          const obj = JSON.parse(String(text || ''));
          const arr = (obj && Array.isArray(obj.tabs)) ? obj.tabs : [];
          return arr.length ? arr[0] : null;
        }catch(_){ return null; }
      })();
      if (!exportTab || typeof exportTab !== 'object') return null;
      const nm = String(exportTab.name || (t && t.name) || 'New Tab').trim() || 'New Tab';
      return {
        filename: _tabFilenameNow(id, owner),
        obj: {
          __type: 'moldes_tab',
          version: 1,
          tab_id: id,
          tab_name: nm,
          visibility: 'Open',
          created_by: owner,
          created_on: nowUi,
          modified_by: owner,
          modified_on: nowUi,
          tab: exportTab,
        }
      };
    }

    // For ZIP/single-file downloads we rely on the local API server.
    const apiOk = await (typeof checkServer === 'function' ? checkServer(true) : true);
    if (!apiOk){
      if (scope === 'all'){
        showErrorModal('Local API is not running', 'Please start moldes_api_server.py; JSON All Tabs export requires the local API server.');
        return;
      }
      // For "Current Tab", fall back to direct download even without the API server.
    }

    // Best effort: flush per-tab autosaves so exported JSONs match current in-memory state.
    const ownersById = {};
    const tabIds = [];
    for (const t of tabsToExport){
      const id = (t && t.id != null) ? Math.floor(Number(t.id)) : 0;
      if (!Number.isFinite(id) || id <= 0) continue;
      tabIds.push(id);
      const own = _ownerForTabId(id);
      if (own) ownersById[String(id)] = own;
    }

    const okFlush = (async () => {
      try{
        if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.flush === 'function'){
          for (const id of tabIds){
            const r = await window.MD_TABS_AUTOSAVE.flush(id);
            if (!r || !r.ok) return { ok:false, error: (r && r.error) ? String(r.error) : 'flush_failed' };
          }
        }
        return { ok:true };
      }catch(e){
        return { ok:false, error:String(e && e.message ? e.message : e) };
      }
    })();

    try{
      if (window.RTUMs && typeof window.RTUMs.status === 'function'){
        window.RTUMs.status(scope === 'all' ? 'Export: saving tabs...' : 'Export: saving tab...', { sticky:true, log:false });
      }
    }catch(_){ }

    const flushed = await okFlush;
    if (!flushed.ok){
      if (scope === 'all' || apiOk){
        showErrorModal('Export failed', `Unable to save tab(s) before export.\n\n${String(flushed.error || '')}`);
        return;
      }
      // Current-tab, no API server: still allow direct export.
    }

    if (scope === 'all'){
      // All tabs: download a single ZIP containing the latest per-tab JSONs.
      try{
        if (window.RTUMs && typeof window.RTUMs.status === 'function'){
          window.RTUMs.status('Export: building ZIP...', { sticky:true, log:false });
        }
      }catch(_){ }

      const d = new Date();
      const ts = [d.getFullYear(), pad2(d.getMonth()+1), pad2(d.getDate()), pad2(d.getHours()), pad2(d.getMinutes()), pad2(d.getSeconds())].join('_');
      const user = (function(){
        try{ return sanitizeUserName((IDENTITY && IDENTITY.get && IDENTITY.get()) || ''); }catch(_){ return ''; }
      })();
      const zipName = user ? `tabs_${ts}_${user}.zip` : `tabs_${ts}.zip`;

      let resp = null;
      try{
        resp = await fetch(API + '/tabs/export_zip', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ tab_ids: tabIds, owners: ownersById, filename: zipName }),
        });
      }catch(e){
        showErrorModal('Export failed', String(e));
        return;
      }
      if (!resp.ok){
        const obj = await resp.json().catch(() => ({}));
        const msg = (obj && obj.error) ? String(obj.error) : ('HTTP ' + resp.status);
        showErrorModal('Export failed', msg);
        return;
      }
      const blob = await resp.blob();
      const disp = String(resp.headers.get('Content-Disposition') || '');
      const fname = filenameFromContentDisposition(disp) || zipName;
      downloadBlob(fname, blob);
      try{
        const skipped = parseInt(String(resp.headers.get('X-MD-TABS-Export-Skipped-Count') || '0'), 10) || 0;
        if (skipped > 0){
          const ids = String(resp.headers.get('X-MD-TABS-Export-Skipped-Ids') || '');
          const hint = ids ? ` (ids: ${ids})` : '';
          showInfoToast(`ZIP export skipped ${skipped} tab(s) with no stored JSON${hint}.`);
        }
      }catch(_){ }
      return;
    }

    // Current tab: download a single per-tab JSON file (or fall back to a direct build).
    const active = (typeof getActiveTab === 'function') ? getActiveTab() : null;
    const tabId = (active && active.id != null) ? Math.floor(Number(active.id)) : 0;
    const owner = _ownerForTabId(tabId);
    const fallback = _perTabWrapperFromSnapshot(active);

    // If autosave skipped creating a file (brand-new empty tab), do a direct download.
    try{
      if (!window.MD_TABS_AUTOSAVE || typeof window.MD_TABS_AUTOSAVE.flush !== 'function'){
        throw new Error('autosave_unavailable');
      }
      const r = await window.MD_TABS_AUTOSAVE.flush(tabId);
      if (!r || !r.ok || r.skipped){
        if (fallback){
          downloadFile(fallback.filename, 'application/json;charset=utf-8', JSON.stringify(fallback.obj, null, 2));
        } else {
          showInfoToast('Nothing to export.');
        }
        return;
      }
    }catch(_){
      if (!apiOk && fallback){
        downloadFile(fallback.filename, 'application/json;charset=utf-8', JSON.stringify(fallback.obj, null, 2));
        return;
      }
    }

    if (!apiOk){
      showErrorModal('Local API is not running', 'Please start moldes_api_server.py; JSON export requires the local API server.');
      return;
    }

    let resp = null;
    try{
      resp = await fetch(API + '/tabs/export_json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ tab_id: tabId, owner }),
      });
    }catch(e){
      showErrorModal('Export failed', String(e));
      return;
    }
    if (!resp.ok){
      const obj = await resp.json().catch(() => ({}));
      const msg = (obj && obj.error) ? String(obj.error) : ('HTTP ' + resp.status);
      if (resp.status === 404 && fallback){
        downloadFile(fallback.filename, 'application/json;charset=utf-8', JSON.stringify(fallback.obj, null, 2));
        return;
      }
      showErrorModal('Export failed', msg);
      return;
    }
    const blob = await resp.blob();
    const disp = String(resp.headers.get('Content-Disposition') || '');
    const fname = filenameFromContentDisposition(disp) || (fallback ? fallback.filename : defaultFilename('json'));
    downloadBlob(fname, blob);
    return;
  }

  if (fmt === 'csv' || fmt === 'txt'){
    const ext = (fmt === 'csv') ? 'csv' : 'txt';
    const mime = (fmt === 'csv') ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';

    let headers = [];
    let rows = [];
    if (scope === 'all'){
      const all = _tabularForAllTabsCombined();
      headers = all.headers;
      rows = all.rows;
    } else {
      const ordered = computeDisplayOrderRows();
      const active = (typeof getActiveTab === 'function') ? getActiveTab() : null;
	      const tab = {
	        name: (active && active.name) ? String(active.name) : 'Tab',
	        rows: Array.isArray(state && state.rows) ? state.rows : [],
	        customCols: Array.isArray(state && state.customCols) ? state.customCols : [],
	        frozenCols: (state && state.frozenCols) ? state.frozenCols : new Set(['sel']),
	        resModeValue: (active && active.resModeValue) ? active.resModeValue : null,
	        structIdLotView: !!(state && state.structIdLotView),
	      };
      const one = _tabularForTab(tab, ordered || [], {});
      headers = one.headers;
      rows = one.rows;
    }

    if (!rows.length){ try{ showInfoToast('Nothing to export.'); }catch(_){ } return; }

    const content = (fmt === 'csv') ? _toCsv(headers, rows) : _toTsv(headers, rows);
    const base = defaultFilename(ext);
    downloadFile(base, mime, content);
    return;
  }

  try{ showInfoToast('Unknown export format.'); }catch(_){ }
}

// ===== Helpers =====
function pad2(n){ return String(n).padStart(2,'0'); }
  function defaultFilename(ext){
    const d = new Date();
    const stamp = [
      d.getFullYear(),
      pad2(d.getMonth()+1),
      pad2(d.getDate()),
      pad2(d.getHours()),
      pad2(d.getMinutes()),
      pad2(d.getSeconds())
    ].join('-');
    // Include the current session user in the filename if available
    let user = '';
    try{
      user = (typeof IDENTITY !== 'undefined' && IDENTITY && typeof IDENTITY.get === 'function') ? (IDENTITY.get() || '') : '';
      user = sanitizeUserName(user || '');
    }catch(_){ user = ''; }
    const core = user ? `${stamp}_${user}` : stamp;
    return `${core}.${ext}`;
  }
function downloadFile(filename, mime, content){
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 0);
}

function _mdExtractCalibrIdsFromText(raw){
  const s = (raw == null) ? '' : String(raw);
  if (!s) return [];
  const re = /[A-Z]{2,6}-\d{3}-\d{3}-\d{3}-\d+(?:-\d+)?/g;
  const out = [];
  let m;
  while ((m = re.exec(s))){
    out.push(m[0]);
  }
  return out;
}

function _mdExtractCalibrIdsFromHtmlAnchors(raw){
  const out = [];
  const seen = new Set();
  const s = (raw == null) ? '' : String(raw);
  if (!s || !/<a\b/i.test(s)) return out;

  function add(v){
    const t = (v == null) ? '' : String(v).trim();
    if (!t) return;
    if (seen.has(t)) return;
    seen.add(t);
    out.push(t);
  }

  function safeDecodeURIComponent(v){
    try{ return decodeURIComponent(String(v || '').replace(/\+/g, ' ')); }catch(_){ return String(v || ''); }
  }

  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(s))){
    const attrs = m[1] || '';
    const body = m[2] || '';

    let href = '';
    try{
      const hm = attrs.match(/\bhref\s*=\s*(?:\"([^\"]*)\"|'([^']*)'|([^\s>]+))/i);
      href = hm ? (hm[1] || hm[2] || hm[3] || '') : '';
    }catch(_){ href = ''; }
    href = String(href || '').trim();

    let text = '';
    try{
      text = String(body || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    }catch(_){ text = ''; }

    const textIds = _mdExtractCalibrIdsFromText(text);
    if (textIds.length){
      textIds.forEach(add);
      continue;
    }

    // Prefer IDs found in href query params, then anywhere in the href.
    const hrefIds = [];
    try{
      const mView = href.match(/[?&]view2=([^&]+)/i);
      if (mView && mView[1]) hrefIds.push(..._mdExtractCalibrIdsFromText(safeDecodeURIComponent(mView[1])));
      const mSearch = href.match(/[?&]search=([^&]+)/i);
      if (mSearch && mSearch[1]) hrefIds.push(..._mdExtractCalibrIdsFromText(safeDecodeURIComponent(mSearch[1])));
      hrefIds.push(..._mdExtractCalibrIdsFromText(safeDecodeURIComponent(href)));
    }catch(_){ }
    if (hrefIds.length){
      hrefIds.forEach(add);
      continue;
    }

    if (text) { add(text); continue; }
    if (href) { add(href); continue; }
  }
  return out;
}

function _mdNormalizeAssayAnchorText(raw){
  try{
    const ids = _mdExtractCalibrIdsFromHtmlAnchors(raw);
    if (ids && ids.length) return ids.join('\n');
  }catch(_){ }
  return raw;
}

// Build current on-screen order (same logic as render)
/**
 * Compute the current display order of rows respecting selection filters,
 * frozen/compare rows, and the active sort specification.
 * Returns an array of row references in render order.
 */
function computeDisplayOrderRows(opts){
  const o = (opts && typeof opts === 'object') ? opts : {};
  const ignoreFilters = !!o.ignoreFilters;

  const compRowRaw    = state.rows.find(r => r._compareRef) || null;
  let frozenRows = state.rows.filter(r => r._frozen && !r._compareRef);
  let normalRows = state.rows.filter(r => !r._frozen);

  const _ASSAY_ANCHOR_KEYS = (function(){
    const out = new Set();
    try{
      const cols = (state && Array.isArray(state.customCols)) ? state.customCols : [];
      for (const col of cols){
        const key = (col && col.key != null) ? String(col.key).trim() : '';
        if (!key || !key.startsWith('assay:') || key === 'assay:available') continue;
        const a = (col && col.assay && typeof col.assay === 'object') ? col.assay : null;
        const p = a && a.protocol != null ? String(a.protocol).trim() : '';
        const s = a && a.assay != null ? String(a.assay).trim() : '';
        const name = (col && col.name != null) ? String(col.name).trim() : '';
        const isPk = (p || s) ? (p === 'PK report' && s === 'Study Exists') : (name === 'PK report (Study Exists)');
        const isQc = (p || s) ? (p === 'QC Results' && s === 'QC Data') : (name === 'QC Results (QC Data)');
        if (isPk || isQc) out.add(key);
      }
    }catch(_){ }
    return out;
  })();

  // Apply residue filters if any
  function hasResFilters(){
    return Object.keys(state.resFilters || {}).some(k => {
      const set = state.resFilters[k];
      return set && typeof set.size === 'number' && set.size > 0;
    });
  }
	function rowPassesResFilters(row){
    if (!row) return false;
    const keys = Object.keys(state.resFilters || {});
    for (const k of keys){
      const set = state.resFilters[k];
      if (!set || !(set instanceof Set) || set.size === 0) continue;
      const m = k.match(/^res:(\d+)$/);
      if (!m) continue;
      const pos = parseInt(m[1], 10);
      const smi = residueSmilesForFilter(row, pos);
      if (!smi || !set.has(smi)) return false;
    }
    return true;
  }

  // Apply row filters if any (Filter pane; per-tab; applied state only)
  function _rowFilterType(f){
    const t = (f && f.type != null) ? String(f.type).toLowerCase() : '';
    if (t === 'text' || t === 'values' || t === 'enum') return 'text';
    if (t === 'structure' || t === 'struct') return 'structure';
    return 'range'; // legacy default
  }
  function _parseFiniteNumberStrict(v){
    if (v == null) return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const s = String(v).trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  function _rowValueForColKey(row, colKey){
    const r = row || {};
    const key = String(colKey || '');
    if (!key) return null;
    // Match the grid's meta-cell mapping semantics.
    if (key === 'id:smiles') return r.smiles ?? null;
    if (key === 'id:structure_id') return r.id ?? null;
    if (key === 'id:virtual') return r.virtualId ?? null;
    if (key === 'structure') return r.smiles ?? null;
    if (key === 'reg:cmg_inventory_solid' || key === 'reg:cmg_inventory_liquid'){
      try{
        if (window.InventoryData && typeof window.InventoryData.getFilterNumberForRow === 'function'){
          const v = window.InventoryData.getFilterNumberForRow(r, key);
          if (v != null) return v;
        }
      }catch(_){ }
    }
    if (key.startsWith('assay:') && key !== 'assay:available'){
      try{
        if (window.AssayData && typeof window.AssayData.getFilterNumberForRow === 'function'){
          const v = window.AssayData.getFilterNumberForRow(r, key);
          if (v != null) return v;
        }
      }catch(_){ }
    }
    const raw = (r && r.meta) ? r.meta[key] : null;
    // Some assay columns store HTML anchors; normalize to plain Calibr IDs for filtering.
    try{
      if (_ASSAY_ANCHOR_KEYS.has(key)) return _mdNormalizeAssayAnchorText(raw);
    }catch(_){ }
    return raw;
  }
  function _normTextCell(v){
    try{ return String(v == null ? '' : v).trim(); }catch(_){ return ''; }
  }
  function _splitTextCell(v){
    try{
      const s0 = String(v == null ? '' : v);
      const s = s0.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const parts = s
        .split('\n')
        .map(x => (x == null) ? '' : String(x).trim())
        .filter(x => x !== '');
      return parts.length ? parts : [''];
    }catch(_){
      return [''];
    }
  }

  // Precompile applied filters once (for performance).
  const _compiledRowFilters = ignoreFilters ? [] : (function(){
    const arr = (state && Array.isArray(state.rowFilters)) ? state.rowFilters : [];
    const compiled = [];
    for (const f of arr){
      try{
        if (!f || !f.appliedActive) continue;
        const key = String(f.key || '');
        if (!key) continue;

	        const type = _rowFilterType(f);
	        if (type === 'structure'){
	          const items = Array.isArray(f.appliedItems) ? f.appliedItems : [];
	          const hasAny = items.some(it => {
	            const s = (it && it.smiles != null) ? String(it.smiles).trim() : '';
	            return !!s;
	          });
	          if (!hasAny) continue; // active but empty patterns => no effect
	          compiled.push({
	            type: 'structure',
	            key,
	            inverted: !!f.appliedInverted,
	            // Populated asynchronously by the Filter pane via backend RDKit.
	            matchBySmiles: (f._matchBySmiles instanceof Map) ? f._matchBySmiles : null,
	          });
	          continue;
	        }
	        if (type === 'text'){
	          const vals = Array.isArray(f.appliedValues) ? f.appliedValues.map(_normTextCell) : [];
	          if (!vals.length) continue; // active but empty selection => no effect
	          const joinRaw = String(f.appliedJoin || '').toLowerCase();
	          const join = (joinRaw === 'or') ? 'or' : 'and';
	          compiled.push({
	            type: 'text',
	            key,
	            inverted: !!f.appliedInverted,
	            join,
	            set: new Set(vals),
	          });
	          continue;
	        }

        // range
        let lo = Math.min(Number(f.appliedMin), Number(f.appliedMax));
        let hi = Math.max(Number(f.appliedMin), Number(f.appliedMax));
        const dMin = Number(f.dataMin);
        const dMax = Number(f.dataMax);
        if (Number.isFinite(dMin)) lo = Math.max(dMin, lo);
        if (Number.isFinite(dMax)) hi = Math.min(dMax, hi);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) continue;
        if (lo > hi) continue;
        compiled.push({ type: 'range', key, inverted: !!f.appliedInverted, lo, hi });
      }catch(_){ }
    }
    return compiled;
  })();

  function hasRowFilters(){
    return _compiledRowFilters.length > 0;
  }

  function rowPassesRowFilters(row){
    if (!row) return false;
    for (const f of _compiledRowFilters){
      if (!f) continue;
      const raw = _rowValueForColKey(row, f.key);

	      if (f.type === 'structure'){
	        const smi = _normTextCell(raw);
	        // Empty Structure cell fails (unless inverted).
	        if (!smi){
	          // Deterministic non-match for blank cells.
	          const match = f.inverted ? true : false;
	          if (!match) return false;
	          continue;
	        }

	        // If match map isn't ready for this SMILES yet, do NOT hide the row.
	        // This avoids transient "everything disappears" while async RDKit matching runs,
	        // including for inverted filters.
	        if (!(f.matchBySmiles instanceof Map)) continue;
	        if (!f.matchBySmiles.has(smi)) continue;

	        let match = !!f.matchBySmiles.get(smi);
	        if (f.inverted) match = !match;
	        if (!match) return false;
	        continue;
	      }

	      if (f.type === 'text'){
	        const parts = _splitTextCell(raw);
	        let match = false;
	        if (f.join === 'and'){
	          // Cell must contain ALL selected values (newline-separated for stacked cells).
	          // Build a set once so lookups are O(1) per selected value.
	          const cellSet = new Set(parts);
	          match = true;
	          for (const v of f.set){
	            if (!cellSet.has(v)){ match = false; break; }
	          }
	        } else {
	          // OR: any selected value matches.
	          match = parts.some(x => f.set.has(x));
	        }
	        // Inverted is a logical NOT of the chosen match rule.
	        if (f.inverted) match = !match;
	        if (!match) return false;
	        continue;
	      }

      // range
      const n = _parseFiniteNumberStrict(raw);
      if (n == null) return false; // blank / non-numeric fails the filter
      if (f.inverted){
        if (n >= f.lo && n <= f.hi) return false;
      } else {
        if (n < f.lo || n > f.hi) return false;
      }
    }
    return true;
  }

  const hasRes = ignoreFilters ? false : hasResFilters();
  const hasRow = ignoreFilters ? false : hasRowFilters();
  const hasFilters = hasRes || hasRow;

  const rowPassesAllFilters = (row) => {
    if (!row) return false;
    if (hasRes && !rowPassesResFilters(row)) return false;
    if (hasRow && !rowPassesRowFilters(row)) return false;
    return true;
  };

  const compRow = hasFilters ? (compRowRaw && rowPassesAllFilters(compRowRaw) ? compRowRaw : null) : compRowRaw;
  if (hasFilters){
    frozenRows = frozenRows.filter(rowPassesAllFilters);
    normalRows = normalRows.filter(rowPassesAllFilters);
  }

  const colMapByKey = getColMapByKey();
  // No default sorting: preserve insertion order until user explicitly sorts.
  const sortActive = !!(
    sortSpec &&
    Number.isInteger(sortSpec.index) &&
    sortSpec.key &&
    colMapByKey &&
    colMapByKey[sortSpec.key]
  );
  if (!sortActive){
    // Preserve insertion order of normal rows, with compare/frozen rows pinned on top.
    return (compRow ? [compRow] : []).concat(frozenRows, normalRows.slice());
  }

  // Resolve the active sort column spec by key.
  let map = colMapByKey[sortSpec.key] || null;
  if (!map || map.type === 'sel'){
    return (compRow ? [compRow] : []).concat(frozenRows, normalRows.slice());
  }

  // Assay columns in "reporting format" (and other formatted views) often store text like:
  //   "4.7 ×/÷ 2.8 uM (4)"
  // which is not parseable by Number(). Preserve correct numeric sorting by using a
  // numeric sort key when sorting by an assay:* column.
  const sortKey = (sortSpec && sortSpec.key != null) ? String(sortSpec.key) : '';
  const _sortIsAssay = !!(sortKey && sortKey.startsWith('assay:') && sortKey !== 'assay:available');
  let _assaySortNumByRow = null; // WeakMap<rowRef, number>
  if (_sortIsAssay){
    try{
      _assaySortNumByRow = new WeakMap();
      const rs0 = Array.isArray(normalRows) ? normalRows : [];
      for (let i = 0; i < rs0.length; i++){
        const r = rs0[i];
        if (!r) continue;
        let n = null;
        // Prefer the numeric value used by range filters (uses embedded _assayAvg when present).
        try{
          if (window.AssayData && typeof window.AssayData.getFilterNumberForRow === 'function'){
            const v = window.AssayData.getFilterNumberForRow(r, sortKey);
            if (v != null && Number.isFinite(v)) n = v;
          }
        }catch(_){ n = null; }
        // Fallback: parse the first numeric token from the displayed text.
        if (n == null){
          try{
            const raw = (r && r.meta) ? r.meta[sortKey] : null;
            const s = (raw == null) ? '' : String(raw);
            const m = s.match(/[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/);
            if (m && m[0]){
              const nn = Number(m[0]);
              if (Number.isFinite(nn)) n = nn;
            }
          }catch(_){ n = null; }
        }
        if (n != null && Number.isFinite(n)){
          try{ _assaySortNumByRow.set(r, n); }catch(_){ }
        }
      }
    }catch(_){
      _assaySortNumByRow = null;
    }
  }

		  const cmp = (a,b)=>{
		    let ka = "", kb = "";
		    switch (map.type) {
		      case 'structure': ka = (a.smiles||"");         kb = (b.smiles||"");         break;
		      case 'id:virtual': ka = (a.virtualId||"");      kb = (b.virtualId||"");      break;
		      case 'smiles': ka = (a.smiles||"");          kb = (b.smiles||"");          break;
		      case 'meta': {
		        const col = state.customCols[map.j];
		        const key = col?.key;
	        if (key === 'id:smiles') { ka = (a.smiles||""); kb = (b.smiles||""); break; }
	        if (key === 'id:structure_id') { ka = (a.id||""); kb = (b.id||""); break; }
	        // Numeric sort for assay:* columns (matches "Average" ordering even when the cell is formatted).
	        if (_sortIsAssay && _assaySortNumByRow && key === sortKey){
	          const na0 = _assaySortNumByRow.get(a);
	          const nb0 = _assaySortNumByRow.get(b);
	          if (Number.isFinite(na0) && Number.isFinite(nb0)) {
	            return (na0<nb0?-1:na0>nb0?1:0) * (sortSpec.asc?1:-1);
	          }
	        }
	        ka = (key && a.meta) ? a.meta[key] : "";
	        kb = (key && b.meta) ? b.meta[key] : "";
	        break;
	      }
	      case 'res':    ka = residueKey(a, map.pos);  kb = residueKey(b, map.pos);  break;
      case 'staple': ka = stapleKey(a, map.idx);   kb = stapleKey(b, map.idx);   break;
      case 'ncap':   ka = ((a.ann && a.ann.ncap && a.ann.ncap.label) || ""); kb = ((b.ann && b.ann.ncap && b.ann.ncap.label) || ""); break;
      case 'ccap':   ka = ((a.ann && a.ann.ccap && a.ann.ccap.label) || ""); kb = ((b.ann && b.ann.ccap && b.ann.ccap.label) || ""); break;
      default: return 0;
    }
    const na = Number(ka), nb = Number(kb);
    if (Number.isFinite(na) && Number.isFinite(nb)) {
      return (na<nb?-1:na>nb?1:0) * (sortSpec.asc?1:-1);
    }
    ka = (ka??"").toString().toLowerCase();
    kb = (kb??"").toString().toLowerCase();
    if (ka<kb) return -1*(sortSpec.asc?1:-1);
    if (ka>kb) return  1*(sortSpec.asc?1:-1);
    return 0;
  };

  const sortedNormal = suppressSortOnce ? normalRows.slice() : normalRows.slice().sort(cmp);
  return (compRow ? [compRow] : []).concat(frozenRows, sortedNormal);
}

// Compute max residue/staple counts for a set of rows
// 

// Residue text for export (with star inline); for SMILES returns SMILES
// (removed delimited export helpers; JSON export only)

// JSON snapshot (max info)
// Remove large SVG data-URIs from any nested object before export
function stripSvgDeep(x){
  if (Array.isArray(x)) { x.forEach(stripSvgDeep); return x; }
  if (x && typeof x === 'object'){
    try { if (Object.prototype.hasOwnProperty.call(x, 'svg')) delete x.svg; } catch(_){ }
    for (const k in x){
      if (!Object.prototype.hasOwnProperty.call(x, k)) continue;
      stripSvgDeep(x[k]);
    }
  }
  return x;
}

function _mdAssayColsForCustomCols(customCols){
  const cols0 = Array.isArray(customCols) ? customCols : [];
  const out = [];
  const seen = new Set();
  for (const c of cols0){
    const key = (c && c.key != null) ? String(c.key).trim() : '';
    if (!key || !key.startsWith('assay:') || key === 'assay:available') continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

function _mdRowsMissingEmbeddedAssayAvg(rows, assayKeys){
  const rs = Array.isArray(rows) ? rows : [];
  const keys = Array.isArray(assayKeys) ? assayKeys : [];
  if (!rs.length || !keys.length) return false;
  for (let i = 0; i < rs.length; i++){
    const r = rs[i];
    const m = (r && r.meta && r.meta._assayAvg && typeof r.meta._assayAvg === 'object') ? r.meta._assayAvg : null;
    if (!m) return true;
    for (let j = 0; j < keys.length; j++){
      const k = keys[j];
      if (!Object.prototype.hasOwnProperty.call(m, k)) return true;
    }
  }
  return false;
}

async function _mdEnsureAssayAveragesForJsonExport(tabsToExport){
  const tabsArr = Array.isArray(tabsToExport) ? tabsToExport : [];
  const toFetch = [];

  for (const t of tabsArr){
    const cols0 = (t && Array.isArray(t.customCols)) ? t.customCols : [];
    const assayCols = _mdAssayColsForCustomCols(cols0);
    if (!assayCols.length) continue;
    const assayKeys = assayCols.map(c => String(c && c.key || '').trim()).filter(Boolean);
    const rows = (t && Array.isArray(t.rows)) ? t.rows : [];
    if (!rows.length) continue;
    if (_mdRowsMissingEmbeddedAssayAvg(rows, assayKeys)){
      toFetch.push({ rows, assayKeys, customCols: cols0 });
    }
  }

  if (!toFetch.length) return;
  if (!window.AssayData || typeof window.AssayData.prefetchForExport !== 'function'){
    throw new Error('Assay export support is not available');
  }

  try{
    if (window.RTUMs && typeof window.RTUMs.status === 'function'){
      window.RTUMs.status('Export: fetching assay averages...', { sticky:true, log:false });
    }
  }catch(_){ }

  for (const task of toFetch){
    await window.AssayData.prefetchForExport(task.rows, task.assayKeys, task.customCols);
  }
}

function _mdExportCustomCols(customCols){
  const cols0 = Array.isArray(customCols) ? customCols : [];
  const out = [];
  for (const c of cols0){
    if (!c || c.key == null) continue;
    const col = { key: c.key, name: c.name, kind: c.kind || 'num' };
    try{
      const k = String((c && c.key) || '');
      if (k.startsWith('assay:')){
        const a = c && c.assay ? c.assay : null;
        if (a && typeof a === 'object'){
          col.assay = { protocol: String(a.protocol || ''), assay: String(a.assay || '') };
        }
            col.lotView = !!(c && c.lotView);
            if (c && c.autoLotView === false) col.autoLotView = false;
            // Data view mode settings (persisted per assay column instance).
            try{
              const av = (c && c.assayView && typeof c.assayView === 'object') ? c.assayView : null;
              if (av){
                col.assayView = {
                  mode: (av.mode != null) ? String(av.mode) : (col.lotView ? 'lot' : 'unagg'),
                  mode_user: (av.mode_user === true),
                  avg_dp: (av.avg_dp != null) ? Number(av.avg_dp) : 3,
                  sd_dp: (av.sd_dp != null) ? Number(av.sd_dp) : 3,
                  avg_kind: (av.avg_kind != null) ? String(av.avg_kind) : 'arith',
                  sd_kind: (av.sd_kind != null) ? String(av.sd_kind) : 'arith',
                  ext_mode: (av.ext_mode != null) ? String(av.ext_mode) : 'default',
                  ext_custom: (av.ext_custom != null) ? String(av.ext_custom) : ''
                };
              }
            }catch(_){ }
      }
    }catch(_){ }
    out.push(col);
  }
  return out;
}

function _mdExportResFilters(resFilters){
  const src = (resFilters && typeof resFilters === 'object') ? resFilters : {};
  const out = {};
  try{
    for (const k of Object.keys(src)){
      const key = String(k || '');
      if (!key) continue;
      const set = src[key];
      if (set instanceof Set){
        out[key] = Array.from(set).map(x => String(x || '')).filter(Boolean);
      } else if (Array.isArray(set)){
        out[key] = set.map(x => String(x || '')).filter(Boolean);
      }
    }
  }catch(_){ }
  return out;
}

function _mdNormRowFilterType(raw){
  const t = String(raw || '').toLowerCase();
  if (t === 'text' || t === 'values' || t === 'enum') return 'text';
  if (t === 'structure' || t === 'struct') return 'structure';
  return 'range';
}

function _mdExportRowFilters(rowFilters){
  const src = Array.isArray(rowFilters) ? rowFilters : [];
  const out = [];
  for (const f of src){
    if (!f || f.key == null) continue;
    const key = String(f.key || '').trim();
    if (!key) continue;
    const type = _mdNormRowFilterType(f.type);

    if (type === 'structure'){
      const cleanItems = (items) => {
        const arr = Array.isArray(items) ? items : [];
        return arr.map(it => ({
          id: Number(it && it.id) || 0,
          smiles: (it && it.smiles != null) ? String(it.smiles) : '',
          wide: !!(it && it.wide),
        })).filter(it => (it.smiles || '').trim());
      };
      out.push({
        id: Number(f.id) || 0,
        type: 'structure',
        key,
        name: (f.name != null) ? String(f.name) : 'Structure',
        draftItems: cleanItems(f.draftItems),
        appliedItems: cleanItems(f.appliedItems),
        draftInverted: !!f.draftInverted,
        appliedInverted: !!f.appliedInverted,
        draftJoin: (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and',
        appliedJoin: (String(f.appliedJoin || '').toLowerCase() === 'or') ? 'or' : 'and',
        draftMatch: (String(f.draftMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure',
        appliedMatch: (String(f.appliedMatch || '').toLowerCase() === 'exact') ? 'exact' : 'substructure',
        draftActive: !!f.draftActive,
        appliedActive: !!f.appliedActive,
        uiHeightPx: (Number.isFinite(Number(f.uiHeightPx)) && Number(f.uiHeightPx) > 0) ? Math.floor(Number(f.uiHeightPx)) : null,
        uiScrollTop: (Number.isFinite(Number(f.uiScrollTop)) && Number(f.uiScrollTop) >= 0) ? Math.floor(Number(f.uiScrollTop)) : 0,
        itemSeq: Number.isInteger(f._itemSeq) ? (f._itemSeq|0) : (Number(f.itemSeq)|0),
      });
      continue;
    }

    if (type === 'text'){
      out.push({
        id: Number(f.id) || 0,
        type: 'text',
        key,
        name: (f.name != null) ? String(f.name) : key,
        draftValues: Array.isArray(f.draftValues) ? f.draftValues.map(v => (v == null) ? '' : String(v)) : [],
        appliedValues: Array.isArray(f.appliedValues) ? f.appliedValues.map(v => (v == null) ? '' : String(v)) : [],
        draftInverted: !!f.draftInverted,
        appliedInverted: !!f.appliedInverted,
        draftJoin: (String(f.draftJoin || '').toLowerCase() === 'or') ? 'or' : 'and',
        appliedJoin: (String(f.appliedJoin || '').toLowerCase() === 'or') ? 'or' : 'and',
        draftActive: !!f.draftActive,
        appliedActive: !!f.appliedActive,
        uiHeightPx: (Number.isFinite(Number(f.uiHeightPx)) && Number(f.uiHeightPx) > 0) ? Math.floor(Number(f.uiHeightPx)) : null,
        uiQuery: (f.uiQuery != null) ? String(f.uiQuery) : '',
      });
      continue;
    }

    // range
    out.push({
      id: Number(f.id) || 0,
      type: 'range',
      key,
      name: (f.name != null) ? String(f.name) : key,
      dataMin: (Number.isFinite(Number(f.dataMin)) ? Number(f.dataMin) : null),
      dataMax: (Number.isFinite(Number(f.dataMax)) ? Number(f.dataMax) : null),
      step: (Number.isFinite(Number(f.step)) ? Number(f.step) : null),
      decimals: (Number.isFinite(Number(f.decimals)) ? Number(f.decimals) : null),
      draftMin: (Number.isFinite(Number(f.draftMin)) ? Number(f.draftMin) : null),
      draftMax: (Number.isFinite(Number(f.draftMax)) ? Number(f.draftMax) : null),
      draftInverted: !!f.draftInverted,
      draftActive: !!f.draftActive,
      appliedMin: (Number.isFinite(Number(f.appliedMin)) ? Number(f.appliedMin) : null),
      appliedMax: (Number.isFinite(Number(f.appliedMax)) ? Number(f.appliedMax) : null),
      appliedInverted: !!f.appliedInverted,
      appliedActive: !!f.appliedActive,
    });
  }
  return out;
}

function _mdEmbedAssayAvgIntoRowClone(rowOrig, rowClone, customCols){
  try{
    const cols0 = Array.isArray(customCols) ? customCols : [];
    const assayCols = _mdAssayColsForCustomCols(cols0);
    if (!assayCols.length) return;

    // Prefer embedded values already present on the original row. Only compute missing.
    const embedded = (rowOrig && rowOrig.meta && rowOrig.meta._assayAvg && typeof rowOrig.meta._assayAvg === 'object')
      ? rowOrig.meta._assayAvg
      : null;

    if (!rowClone.meta || typeof rowClone.meta !== 'object') rowClone.meta = {};
    if (!rowClone.meta._assayAvg || typeof rowClone.meta._assayAvg !== 'object') rowClone.meta._assayAvg = {};

    for (const c of assayCols){
      const k = String(c && c.key || '').trim();
      if (!k) continue;
      if (embedded && Object.prototype.hasOwnProperty.call(embedded, k)){
        const v = embedded[k];
        const n = (v == null) ? null : Number(v);
        rowClone.meta._assayAvg[k] = (n != null && Number.isFinite(n)) ? n : null;
        continue;
      }
      let n = null;
      try{
        if (window.AssayData && typeof window.AssayData.getFilterNumberForRowWithCols === 'function'){
          n = window.AssayData.getFilterNumberForRowWithCols(rowOrig, k, cols0);
        }
      }catch(_){ n = null; }
      rowClone.meta._assayAvg[k] = (n != null && Number.isFinite(Number(n))) ? Number(n) : null;
    }
  }catch(_){ }
}

function _mdExportRowForJson(row, tabCustomCols){
  const r = row || {};
  const c = deepClone(r);
  try{ _mdEmbedAssayAvgIntoRowClone(r, c, tabCustomCols); }catch(_){ }

  // Virtual ID is on hold; never export it (kept internal for future DB integration).
  try{
    if (Object.prototype.hasOwnProperty.call(c, 'virtualId')) delete c.virtualId;
  }catch(_){ }

  // Always export a canonical "Structure" field (SMILES string).
  try{ c.Structure = (c && c.smiles != null) ? String(c.smiles) : ''; }catch(_){ c.Structure = ''; }

  // Hygiene: `id:structure_id` is mirrored from smiles.cgi and should not be exported as stacked meta.
  try{
    if (c && c.meta && typeof c.meta === 'object'){
      if (Object.prototype.hasOwnProperty.call(c.meta, 'id:structure_id')) delete c.meta['id:structure_id'];
      try{ if (Object.keys(c.meta).length === 0) delete c.meta; }catch(_){ }
    }
  }catch(_){ }

  // Always drop cached structure thumbnails from exports (they are depiction-version dependent).
  try{
    if (Object.prototype.hasOwnProperty.call(c, '_structThumbSvg')){
      try{ delete c._structThumbSvg; }catch(_){ c._structThumbSvg = null; }
    }
  }catch(_){ }

  return stripSvgDeep(c);
}

  function buildJsonSnapshot(tabsToExport){
  const tabsArr = Array.isArray(tabsToExport) ? tabsToExport : [];

  // Include current session user for provenance
  const user = (function(){
    try{ return sanitizeUserName((IDENTITY && IDENTITY.get && IDENTITY.get()) || ''); }catch(_){ return ''; }
  })();

  const snapshot = {
    __type: 'moldes_export',
    version: 3,
    timestamp: new Date().toISOString(),
    user,
    globals: {
      analogsFilters: analogsFilters || {},
    },
    tabs: tabsArr.map(t => {
      const tab = (t && typeof t === 'object') ? t : {};
      const cols0 = Array.isArray(tab.customCols) ? tab.customCols : [];
      const rows0 = Array.isArray(tab.rows) ? tab.rows : [];
      const frozen = (tab.frozenCols && typeof tab.frozenCols.forEach === 'function') ? Array.from(tab.frozenCols) : ['sel'];
      const colWidthsUser = (tab.colWidthsUser && typeof tab.colWidthsUser.forEach === 'function') ? Array.from(tab.colWidthsUser) : [];
      const tabUid = (function(){
        try{
          const cur = (tab && tab.tab_uid != null) ? String(tab.tab_uid).trim() : '';
          if (cur) return cur;
          if (typeof _nextTabUid === 'function'){
            const nu = String(_nextTabUid() || '').trim();
            if (nu){
              try{ tab.tab_uid = nu; }catch(_){ }
              return nu;
            }
          }
        }catch(_){ }
        return '';
      })();
      return {
        id: (tab.id != null && Number.isFinite(Number(tab.id))) ? Math.floor(Number(tab.id)) : null,
        name: (tab.name != null) ? String(tab.name) : 'New Tab',
        tab_uid: tabUid || null,
        resMode: (tab.resModeValue != null) ? String(tab.resModeValue) : null,
        structRenderMode: (tab.structRenderModeValue != null) ? String(tab.structRenderModeValue) : null,
        sortSpec: (tab.sortSpec && typeof tab.sortSpec === 'object') ? {
          index: Number.isInteger(tab.sortSpec.index) ? tab.sortSpec.index : null,
          asc: !!tab.sortSpec.asc,
          key: (tab.sortSpec.key != null) ? String(tab.sortSpec.key) : null,
        } : { index: null, asc: true, key: null },
        frozenCols: frozen,
        colOrderFrozen: Array.isArray(tab.colOrderFrozen) ? tab.colOrderFrozen.slice() : [],
        colOrderNormal: Array.isArray(tab.colOrderNormal) ? tab.colOrderNormal.slice() : [],
        colWidths: deepClone(tab.colWidths || {}),
        colWidthsUser,
        rowHeightPx: (Number.isFinite(Number(tab.rowHeightPx)) && Number(tab.rowHeightPx) > 0) ? Math.floor(Number(tab.rowHeightPx)) : null,
        structIdLotView: !!tab.structIdLotView,
        masterOn: !!tab.masterOn,
        customCols: _mdExportCustomCols(cols0),
        resFilters: _mdExportResFilters(tab.resFilters || {}),
        rowFilters: _mdExportRowFilters(tab.rowFilters || []),
        rowFilterSeq: Number.isInteger(tab._rowFilterSeq) ? (tab._rowFilterSeq|0) : 0,
        rows: rows0.map(r => _mdExportRowForJson(r, cols0)),
      };
    })
  };

  return JSON.stringify(snapshot, null, 2);
}

// (removed old modal-driven export handler)