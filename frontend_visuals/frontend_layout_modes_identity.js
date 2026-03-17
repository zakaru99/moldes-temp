// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ---- Settings: residue viewing mode segmented buttons ----
let _resModeButtonsInstalled = false;

function updateResModeButtons(){
  try{
    const select = document.getElementById('resMode');
    const container = document.getElementById('resModeButtons');
    if (!select || !container) return;
    const cur = String(select.value || '');
    const btns = Array.from(container.querySelectorAll('button[data-resmode]')) || [];
    btns.forEach(btn => {
      try{
        const v = String(btn.getAttribute('data-resmode') || '');
        const isOn = (v === cur);
        btn.classList.toggle('active', isOn);
        btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
      }catch(_){ }
    });
  }catch(_){ }
}

function installResModeButtons(){
  if (_resModeButtonsInstalled) return;
  _resModeButtonsInstalled = true;
  try{
    const select = document.getElementById('resMode');
    const container = document.getElementById('resModeButtons');
    if (!select || !container) return;

    container.addEventListener('click', (ev) => {
      try{
        const btn = ev.target && ev.target.closest ? ev.target.closest('button[data-resmode]') : null;
        if (!btn) return;
        const v = String(btn.getAttribute('data-resmode') || '');
        if (!v) return;
        if (String(select.value || '') !== v){
          try{ select.value = v; }catch(_){ }
          try{ select.dispatchEvent(new Event('change', { bubbles:true })); }catch(_){ }
        }
        try{ updateResModeButtons(); }catch(_){ }
      }catch(_){ }
    });

    select.addEventListener('change', () => {
      try{ updateResModeButtons(); }catch(_){ }
    });

    updateResModeButtons();
  }catch(_){ }
}

// ---- Settings: structures renderings (colored/monochrome/smiles) ----
let _structRenderButtonsInstalled = false;
let _appliedStructRenderMode = null; // 'colored' | 'monochrome' | 'smiles'

function _normalizeStructRenderMode(v){
  const s = String(v || '').toLowerCase();
  if (s === 'colored' || s === 'monochrome' || s === 'smiles') return s;
  return 'colored';
}

function _getStructRenderMode(){
  try{
    const sel = document.getElementById('structRenderMode');
    return _normalizeStructRenderMode(sel ? sel.value : '');
  }catch(_){ return 'colored'; }
}

function updateStructRenderButtons(){
  try{
    const select = document.getElementById('structRenderMode');
    const container = document.getElementById('structRenderButtons');
    if (!select || !container) return;
    const cur = _normalizeStructRenderMode(select.value || '');
    const btns = Array.from(container.querySelectorAll('button[data-structrender]')) || [];
    btns.forEach(btn => {
      try{
        const v = _normalizeStructRenderMode(btn.getAttribute('data-structrender') || '');
        const isOn = (v === cur);
        btn.classList.toggle('active', isOn);
        btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
      }catch(_){ }
    });
  }catch(_){ }
}

function syncKetcherIframesMonochrome(isMono){
  const frames = [
    document.getElementById('ketcherSideFrame'),
    document.getElementById('ketcherFrame')
  ].filter(Boolean);

  for (const frame of frames){
    try{
      if (!frame._mdMonoLoadHooked){
        frame._mdMonoLoadHooked = true;
        frame.addEventListener('load', () => {
          try{ syncKetcherIframesMonochrome(!!_appliedStructRenderMode && _appliedStructRenderMode === 'monochrome'); }catch(_){ }
        });
      }
    }catch(_){ }

    try{
      const doc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document);
      const root = doc && doc.documentElement;
      if (!root || !root.classList) continue;
      root.classList.toggle('md-mono', !!isMono);
    }catch(_){
      // ignore (not ready)
    }
  }
}

function applyStructRenderMode(mode){
  const next = _normalizeStructRenderMode(mode != null ? mode : _getStructRenderMode());
  const prev = _normalizeStructRenderMode(_appliedStructRenderMode);
  _appliedStructRenderMode = next;

  const isMono = next === 'monochrome';
  try{ document.documentElement.classList.toggle('md-mono', isMono); }catch(_){ }
  try{
    if (typeof SVG_STYLE === 'object' && SVG_STYLE) SVG_STYLE.monochrome = isMono;
  }catch(_){ }
  try{ syncKetcherIframesMonochrome(isMono); }catch(_){ }

  // Only re-render rows when switching into/out of Structure-column SMILES mode.
  if (prev !== next && (prev === 'smiles' || next === 'smiles')){
    try{ if (typeof render === 'function') render({ rowsOnly:true }); }catch(_){ }
  }

  // Keep the active tab snapshot up-to-date (persisted per-tab via autosave).
  try{
    if (typeof getActiveTab === 'function'){
      const tab = getActiveTab();
      if (tab) tab.structRenderModeValue = next;
      if (tab && prev !== next){
        try{
          if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
            window.MD_TABS_AUTOSAVE.markDirty(tab.id);
          }
        }catch(_){ }
      }
    }
  }catch(_){ }
}

function installStructRenderButtons(){
  if (_structRenderButtonsInstalled) return;
  _structRenderButtonsInstalled = true;
  try{
    const select = document.getElementById('structRenderMode');
    const container = document.getElementById('structRenderButtons');
    if (!select || !container) return;

    container.addEventListener('click', (ev) => {
      try{
        const btn = ev.target && ev.target.closest ? ev.target.closest('button[data-structrender]') : null;
        if (!btn) return;
        const v = _normalizeStructRenderMode(btn.getAttribute('data-structrender') || '');
        if (!v) return;
        if (_normalizeStructRenderMode(select.value || '') !== v){
          try{ select.value = v; }catch(_){ }
        }
        try{ updateStructRenderButtons(); }catch(_){ }
        try{ applyStructRenderMode(v); }catch(_){ }
      }catch(_){ }
    });

    select.addEventListener('change', () => {
      try{ updateStructRenderButtons(); }catch(_){ }
      try{ applyStructRenderMode(select.value); }catch(_){ }
    });

    updateStructRenderButtons();
    applyStructRenderMode(select.value);
  }catch(_){ }
}
  // ---- Structure identity helpers (UI) ----
const MD_STRUCTURE_IDENTITY_PRIORITY = [
  'structure_identity_sha256_hash_strict',
  'structure_identity_sha256_hash_HetAtomTautomerv2',
  'structure_identity_sha256_hash_HetAtomProtomerv2',
  'structure_identity_standard_InChIKey',
  'standardized_smiles'
];

function _mdStructText(v){
  return (v == null) ? '' : String(v).trim();
}

function _mdStructIdentityFromAny(src){
  const s = (src && typeof src === 'object') ? src : {};
  const out = {
    input_smiles: _mdStructText(s.input_smiles || s.inputSmiles),
    normalized_input_smiles: _mdStructText(s.normalized_input_smiles || s.normalizedInputSmiles),
    standardized_smiles: _mdStructText(s.standardized_smiles || s.standardizedSmiles || s.smiles),
    structure_identity_sha256_hash_strict: _mdStructText(
      s.structure_identity_sha256_hash_strict || s.sha256_hash_strict || s.strict_hash
    ),
    structure_identity_sha256_hash_HetAtomTautomerv2: _mdStructText(
      s.structure_identity_sha256_hash_HetAtomTautomerv2 || s.sha256_hash_HetAtomTautomerv2 || s.het_atom_tautomer_hash
    ),
    structure_identity_sha256_hash_HetAtomProtomerv2: _mdStructText(
      s.structure_identity_sha256_hash_HetAtomProtomerv2 || s.sha256_hash_HetAtomProtomerv2 || s.het_atom_protomer_hash
    ),
    structure_identity_standard_InChIKey: _mdStructText(
      s.structure_identity_standard_InChIKey || s.standard_inchikey || s.inchi_key
    ),
    structure_hash_tautomer_status: _mdStructText(s.structure_hash_tautomer_status),
    comparison_key_level: _mdStructText(s.comparison_key_level),
    comparison_key: _mdStructText(s.comparison_key || s.hash || s._structHash),
    hash: _mdStructText(s.hash || s._structHash),
    smiles: _mdStructText(s.smiles || s.standardized_smiles || s.standardizedSmiles)
  };

  if (!out.standardized_smiles && out.smiles) out.standardized_smiles = out.smiles;
  if (!out.smiles && out.standardized_smiles) out.smiles = out.standardized_smiles;

  if (!out.comparison_key_level || !out.comparison_key){
    for (const k of MD_STRUCTURE_IDENTITY_PRIORITY){
      const v = _mdStructText(out[k]);
      if (!v) continue;
      out.comparison_key_level = k;
      out.comparison_key = v;
      out.hash = v;
      break;
    }
  }
  if (!out.hash) out.hash = out.comparison_key;
  return out;
}

function _mdStructIdentityEqual(a, b){
  const ia = _mdStructIdentityFromAny(a);
  const ib = _mdStructIdentityFromAny(b);

  const aStrict = _mdStructText(ia.structure_identity_sha256_hash_strict);
  const bStrict = _mdStructText(ib.structure_identity_sha256_hash_strict);
  if (aStrict && bStrict){
    return aStrict === bStrict;
  }

  for (let i = 1; i < MD_STRUCTURE_IDENTITY_PRIORITY.length; i++){
    const key = MD_STRUCTURE_IDENTITY_PRIORITY[i];
    const av = _mdStructText(ia[key]);
    const bv = _mdStructText(ib[key]);
    if (av && bv){
      return av === bv;
    }
  }
  return false;
}

function _mdStructIdentityTokens(identityLike){
  const i = _mdStructIdentityFromAny(identityLike);
  const tokens = [];
  for (const key of MD_STRUCTURE_IDENTITY_PRIORITY){
    const v = _mdStructText(i[key]);
    if (v) tokens.push(key + '::' + v);
  }
  return tokens;
}

function _mdStructIdentityApplyToRow(row, identityLike, fallbackInputSmiles){
  const idn = _mdStructIdentityFromAny(identityLike);
  const raw = _mdStructText(fallbackInputSmiles);
  if (!idn.input_smiles && raw) idn.input_smiles = raw;
  if (!idn.comparison_key || !idn.comparison_key_level){
    const fixed = _mdStructIdentityFromAny(idn);
    idn.comparison_key = fixed.comparison_key;
    idn.comparison_key_level = fixed.comparison_key_level;
    idn.hash = fixed.hash;
  }

  if (row && typeof row === 'object'){
    row._structureIdentity = idn;
    row._structHash = idn.comparison_key || null; // legacy compatibility
    row._structHashRequested = true;
    if (idn.standardized_smiles) row.smiles = idn.standardized_smiles;
    if (raw) row.input_smiles = raw;
  }
  return idn;
}

try{
  window.MD_STRUCTURE_IDENTITY = {
    PRIORITY: MD_STRUCTURE_IDENTITY_PRIORITY.slice(),
    fromAny: _mdStructIdentityFromAny,
    equals: _mdStructIdentityEqual,
    tokens: _mdStructIdentityTokens,
    applyToRow: _mdStructIdentityApplyToRow
  };
}catch(_){ }

// Legacy lightweight normalizer retained for residue-only UI filters.
function normalizeSmiles(s){
  if (s == null) return '';
  try{ return String(s).trim().replace(/\s+/g, ''); }catch(_){ return ''; }
}