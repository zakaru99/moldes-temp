// MD_FILE_VERSION: 1.0.003 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


const _tabOps = new Map(); // opId -> { tabId, controller }
let _tabOpSeq = 0;
const _TAB_IDENTITY_BACKFILL_BATCH_SIZE = 120;
const _tabIdentityBackfillRuns = new Map(); // tabId -> Promise
const _tabIdentityBackfillRowFailures = new WeakMap(); // row -> raw smiles that failed normalization this session

function _registerTabOp(tabId){
  const id = (++_tabOpSeq) >>> 0;
  let ctl = null;
  try{
    if (typeof AbortController !== 'undefined'){
      ctl = new AbortController();
    }
  }catch(_){ ctl = null; }
  _tabOps.set(id, { tabId, controller: ctl });
  return { opId:id, controller:ctl };
}

function _finalizeTabOp(opId){
  try{ _tabOps.delete(opId); }catch(_){ }
}

function _cancelOpsForTab(tabId){
  try{
    for (const [id, info] of _tabOps.entries()){
      if (!info || info.tabId !== tabId) continue;
      try{
        if (info.controller && typeof info.controller.abort === 'function'){
          info.controller.abort();
        }
      }catch(_){ }
      _tabOps.delete(id);
    }
  }catch(_){ }
}

function _identityTrim(v){
  return (v == null) ? '' : String(v).trim();
}

function _identityApi(){
  try{
    return (window && window.MD_STRUCTURE_IDENTITY) ? window.MD_STRUCTURE_IDENTITY : null;
  }catch(_){
    return null;
  }
}

function _identityFromAny(v){
  const api = _identityApi();
  if (api && typeof api.fromAny === 'function'){
    try{ return api.fromAny(v || {}); }catch(_){ }
  }
  const s = (v && typeof v === 'object') ? v : {};
  const std = _identityTrim(s.standardized_smiles || s.standardizedSmiles || s.smiles);
  return {
    input_smiles: _identityTrim(s.input_smiles || s.inputSmiles),
    standardized_smiles: std,
    comparison_key: _identityTrim(s.comparison_key || s.hash || s._structHash),
    structure_identity_sha256_hash_strict: _identityTrim(s.structure_identity_sha256_hash_strict || s.sha256_hash_strict)
  };
}

function _identityApplyToRow(row, identityLike, fallbackInputSmiles){
  const api = _identityApi();
  const raw = _identityTrim(fallbackInputSmiles);
  if (api && typeof api.applyToRow === 'function'){
    try{ return api.applyToRow(row, identityLike || {}, raw); }catch(_){ }
  }
  const idn = _identityFromAny(identityLike);
  if (row && typeof row === 'object'){
    row._structureIdentity = idn;
    row._structHash = _identityTrim(idn.comparison_key) || null;
    row._structHashRequested = true;
    const std = _identityTrim(idn.standardized_smiles || idn.smiles);
    if (std) row.smiles = std;
    if (raw) row.input_smiles = raw;
  }
  return idn;
}

function _rowIdentityRawSmiles(row){
  if (!row || typeof row !== 'object') return '';
  const raw = _identityTrim(row.input_smiles || row.smiles);
  return raw;
}

function _rowHasDbStructureId(row){
  if (!row || typeof row !== 'object') return false;
  if (_identityTrim(row.id)) return true;
  const ids = Array.isArray(row._structureIds) ? row._structureIds : [];
  for (const id of ids){
    if (_identityTrim(id)) return true;
  }
  return false;
}

function _identityHasStrongFields(idn){
  const x = (idn && typeof idn === 'object') ? idn : {};
  return !!(
    _identityTrim(x.structure_identity_sha256_hash_strict) ||
    _identityTrim(x.structure_identity_sha256_hash_HetAtomTautomerv2) ||
    _identityTrim(x.structure_identity_sha256_hash_HetAtomProtomerv2) ||
    _identityTrim(x.structure_identity_standard_InChIKey)
  );
}

function _collectIdentityBackfillWork(tab){
  const out = { candidates: [], changed: 0 };
  if (!tab || !Array.isArray(tab.rows) || !tab.rows.length) return out;
  for (const row of tab.rows){
    if (!row || typeof row !== 'object') continue;
    const raw = _rowIdentityRawSmiles(row);
    if (!raw) continue;
    if (_rowHasDbStructureId(row)){
      try{ _tabIdentityBackfillRowFailures.delete(row); }catch(_){ }
      continue;
    }

    const idn = _identityFromAny(row._structureIdentity || row);
    const std = _identityTrim(idn.standardized_smiles);
    const key = _identityTrim(idn.comparison_key);
    const hasStrong = _identityHasStrongFields(idn);
    const hasIdentityObj = !!(row._structureIdentity && typeof row._structureIdentity === 'object');
    if (std && key && (hasStrong || (hasIdentityObj && row._structHashRequested === true))){
      const needRepair =
        !hasIdentityObj ||
        _identityTrim(row._structHash) !== key ||
        _identityTrim(row.input_smiles) !== raw ||
        _identityTrim(row.smiles) !== std ||
        row._structHashRequested !== true;
      if (needRepair){
        try{
          _identityApplyToRow(row, idn, raw);
          out.changed += 1;
        }catch(_){ }
      }
      try{ _tabIdentityBackfillRowFailures.delete(row); }catch(_){ }
      continue;
    }

    const failedRaw = _identityTrim(_tabIdentityBackfillRowFailures.get(row));
    if (failedRaw && failedRaw === raw) continue;
    out.candidates.push(row);
  }
  return out;
}

async function _structureNormalizeRows(rows){
  const src = Array.isArray(rows) ? rows : [];
  if (!src.length) return [];
  const payloadRows = src.map((row, i) => ({
    id: String(i + 1),
    smiles: _rowIdentityRawSmiles(row)
  }));

  const resp = await fetch(API + '/structure/normalize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ rows: payloadRows })
  });
  const data = await resp.json().catch(() => null);
  if (!resp.ok){
    const msg = (data && data.error) ? String(data.error) : ('HTTP ' + String(resp.status || ''));
    throw new Error(msg || 'structure_normalize_failed');
  }
  const list = (data && Array.isArray(data.items))
    ? data.items
    : ((data && Array.isArray(data.results)) ? data.results : []);
  const out = [];
  for (let i = 0; i < payloadRows.length; i++){
    out.push((list[i] && typeof list[i] === 'object') ? list[i] : { ok: false, error: 'missing_result' });
  }
  return out;
}

async function _runIdentityBackfillForTab(tabId){
  const id = Number(tabId);
  if (!Number.isFinite(id) || id <= 0) return { ok: false, error: 'bad_tab_id' };
  if (_tabIdentityBackfillRuns.has(id)){
    try{ return await _tabIdentityBackfillRuns.get(id); }catch(_){ return { ok: false, error: 'in_flight' }; }
  }

  const task = (async () => {
    const tab = _findTabById(id);
    if (!tab) return { ok: false, error: 'tab_not_found' };

    const doneEpoch = Number(tab._identityBackfillEpoch);
    const rowsEpoch = Number(tab._rowsEpoch || 0);
    if (Number.isFinite(doneEpoch) && doneEpoch === rowsEpoch){
      return { ok: true, skipped: true, reason: 'already_backfilled_for_epoch' };
    }

    let anyChanged = false;
    let work = _collectIdentityBackfillWork(tab);
    if (work.changed > 0) anyChanged = true;
    let candidates = work.candidates || [];

    if (candidates.length){
      const online = await checkServer(true);
      if (!online) return { ok: false, error: 'server_offline' };

      for (let off = 0; off < candidates.length; off += _TAB_IDENTITY_BACKFILL_BATCH_SIZE){
        const batch = candidates.slice(off, off + _TAB_IDENTITY_BACKFILL_BATCH_SIZE);
        if (!batch.length) continue;
        const resList = await _structureNormalizeRows(batch);
        for (let i = 0; i < batch.length; i++){
          const row = batch[i];
          const raw = _rowIdentityRawSmiles(row);
          const res = resList[i] || {};
          if (res && res.ok){
            try{
              _identityApplyToRow(row, res, raw);
              anyChanged = true;
              _tabIdentityBackfillRowFailures.delete(row);
            }catch(_){ }
          } else {
            try{
              _tabIdentityBackfillRowFailures.set(row, raw);
            }catch(_){ }
          }
        }
        await new Promise(resolve => setTimeout(resolve, 0));
      }

      const tabNow = _findTabById(id);
      if (!tabNow) return { ok: false, error: 'tab_not_found_post' };
      work = _collectIdentityBackfillWork(tabNow);
      if (work.changed > 0) anyChanged = true;
      candidates = work.candidates || [];
    }

    const tabDone = _findTabById(id);
    if (!tabDone) return { ok: false, error: 'tab_not_found_done' };

    if (anyChanged){
      const nextEpoch = bumpRowsEpochForTabId(id);
      if (id === activeTabId){
        try{ render({ rowsOnly:true }); }catch(_){ try{ render(); }catch(__){ } }
      }
      if (!candidates.length){
        tabDone._identityBackfillEpoch = Number.isFinite(Number(nextEpoch)) ? Number(nextEpoch) : Number(tabDone._rowsEpoch || 0);
      } else {
        try{ delete tabDone._identityBackfillEpoch; }catch(_){ tabDone._identityBackfillEpoch = null; }
      }
      return { ok: true, changed: true, unresolved: candidates.length };
    }

    if (!candidates.length){
      tabDone._identityBackfillEpoch = Number(tabDone._rowsEpoch || 0);
    } else {
      try{ delete tabDone._identityBackfillEpoch; }catch(_){ tabDone._identityBackfillEpoch = null; }
    }
    return { ok: true, changed: false, unresolved: candidates.length };
  })().finally(() => { _tabIdentityBackfillRuns.delete(id); });

  _tabIdentityBackfillRuns.set(id, task);
  return task;
}

function scheduleIdentityBackfillForTab(tabId){
  const id = Number(tabId);
  if (!Number.isFinite(id) || id <= 0) return;
  const tab = _findTabById(id);
  if (!tab || !Array.isArray(tab.rows) || !tab.rows.length) return;
  if (_tabIdentityBackfillRuns.has(id)) return;
  const doneEpoch = Number(tab._identityBackfillEpoch);
  const rowsEpoch = Number(tab._rowsEpoch || 0);
  if (Number.isFinite(doneEpoch) && doneEpoch === rowsEpoch) return;
  setTimeout(() => {
    try{ void _runIdentityBackfillForTab(id); }catch(_){ }
  }, 0);
}

function _findTabById(id){
  return tabs.find(t => t.id === id) || null;
}

function _findTabAndIndexForRow(row){
  if (!row) return null;
  try{
    for (const tab of tabs){
      if (!tab || !Array.isArray(tab.rows)) continue;
      const idx = tab.rows.indexOf(row);
      if (idx >= 0) return { tab, idx };
    }
  }catch(_){ }
  return null;
}