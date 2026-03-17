// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// Helper to set clicked row as comparison reference, restoring previous one
function setCompareRef(row){
  if (!row) return;
  const oldRef = state.rows.find(r => r._compareRef);
  if (oldRef){
    if (!oldRef._compareWasFrozen) oldRef._frozen = false;
    delete oldRef._compareRef;
    delete oldRef._compareWasFrozen;
  }
  row._compareWasFrozen = !!row._frozen;
  row._compareRef = true;
  row._frozen = true;
  // Compare is a row action; clear checkbox selection after applying.
  try{ row._sel = false; }catch(_){ }
  state.masterOn = false;
  render();
  try{ if (window.MD_PD_COMPARE && typeof window.MD_PD_COMPARE.sync === 'function') window.MD_PD_COMPARE.sync(); }catch(_){ }
  try{
    if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
      window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
    }
  }catch(_){ }
}

// Peptide Designer: Compare row (moved from the checkbox context menu)
const btnPdCompare = document.getElementById('btnPdCompare');
function _mdSyncPdCompareButton(){
  if (!btnPdCompare) return;
  let hasCompare = false;
  try{ hasCompare = !!(state && Array.isArray(state.rows) && state.rows.some(r => r && r._compareRef)); }catch(_){ hasCompare = false; }
  const label = hasCompare ? 'Clear Comparison' : 'Compare to a Selected Row';
  try{ if (btnPdCompare.textContent !== label) btnPdCompare.textContent = label; }catch(_){ }
}
try{
  window.MD_PD_COMPARE = window.MD_PD_COMPARE || {};
  window.MD_PD_COMPARE.sync = _mdSyncPdCompareButton;
}catch(_){ }
try{ document.addEventListener('md:tab-snapshot-applied', _mdSyncPdCompareButton); }catch(_){ }
try{ _mdSyncPdCompareButton(); }catch(_){ }

if (btnPdCompare) btnPdCompare.onclick = () => {
  try{
    if (window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive()){
      const info = (window.ImportLock && typeof window.ImportLock.info === 'function') ? window.ImportLock.info() : null;
      const reason = info && info.reason ? String(info.reason) : 'Import in progress';
      try{ showInfoToast(`${reason}. Please wait until it finishes.`); }catch(_){ }
      return;
    }
  }catch(_){ }

  try{
    const compRow = (state && Array.isArray(state.rows)) ? (state.rows.find(r => r && r._compareRef) || null) : null;
    if (compRow){
      clearComparisonOnRow(compRow);
      return;
    }

    const selected = (state && Array.isArray(state.rows)) ? state.rows.filter(r => r && r._sel) : [];
    if (selected.length !== 1){
      try{ showInfoToast('Please only select one row for the comparison'); }catch(_){ }
      return;
    }
    setCompareRef(selected[0]);
  }catch(_){ }
};

document.getElementById('btnBreak').onclick = async ()=>{
  try{
    if (window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive()){
      const info = (window.ImportLock && typeof window.ImportLock.info === 'function') ? window.ImportLock.info() : null;
      const reason = info && info.reason ? String(info.reason) : 'Import in progress';
      try{ showInfoToast(`${reason}. Please wait until it finishes.`); }catch(_){ }
      return;
    }
  }catch(_){ }

  const originTabId = activeTabId;
  const originTab = _findTabById(originTabId);
  if (!originTab) return;

  if(!(await checkServer(true))){
    showErrorModal('Local API is not running', 'Please start moldes_api_server.py; the status will update automatically.');
    return;
  }

  // Pause ACAS immediately and abort any in-flight calls (will be rescheduled later)
  _acasHold++;
  try { if (typeof _acasAbortAll === 'function') _acasAbortAll(); } catch(_){ }

  const { opId, controller } = _registerTabOp(originTabId);

  // --- your existing Break Down body below ---
  const reqRows = [];
  const rowsPayload = [];
  const rowsSrc = Array.isArray(originTab.rows) ? originTab.rows : [];
  for (let i = 0; i < rowsSrc.length; i++){
    const r = rowsSrc[i];
    const s = (r.smiles || '').trim();
    if (!s) continue;
    reqRows.push(r);
    rowsPayload.push({ id: r.id || '', smiles: s });
  }
  if(rowsPayload.length===0){
    try{ showInfoToast("No rows to process."); }catch(_){ }
    _acasHold = Math.max(0, _acasHold - 1);
    _finalizeTabOp(opId);
    try{ _acasPump(); }catch(_){ }
    try{ if (typeof _acasScheduleRender === 'function') _acasScheduleRender(); }catch(_){ }
    return;
  }
  try { if (typeof _acasAbortAll === 'function') _acasAbortAll(); } catch(_){ }
  try{
    const wantStructs = (rowsSrc.length <= (window.ANNOTATE_STRUCTURES_THRESHOLD || 200));
    const resp = await fetch(API + "/annotate", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({rows: rowsPayload, structures: wantStructs, ..._svgLabelPayload()}),
      signal: (controller && controller.signal) ? controller.signal : undefined
    });
    if(!resp.ok){ throw new Error("Server: " + resp.status); }

    // If tab was closed while request was in-flight, drop results.
    const tabNow = _findTabById(originTabId);
    if (!tabNow){
      return;
    }

    const data = await resp.json();
    const items = Array.isArray(data.items) ? data.items : [];
	// Debug: peek at the first item structure once
	if (items.length) {
	  // removed debug log
	}

	// Attach results to rows. Skip non-peptides without surfacing as errors.
	const hadErrors = [];
	let okCount = 0;
	let skippedNonPeptides = 0;
	const total = Math.min(items.length, reqRows.length);
	for (let k = 0; k < total; k++) {
	  const it = items[k] || {};
	  const rowRef = reqRows[k];

	  const err = (it && it.error) ? String(it.error) : '';
	  const isNonPeptide = !!(err && /no peptide-like.*backbone found/i.test(err));

	  if (err) {
	    if (isNonPeptide) {
	      skippedNonPeptides++;
	      // Clear stale peptide annotation if the row is not a peptide.
	      if (rowRef) {
	        try { delete rowRef.ann; } catch(_){ rowRef.ann = null; }
	      }
	      continue;
	    }
	    const sid = (it && (it.structure_id || it.id)) ? String(it.structure_id || it.id)
	      : (rowRef && (rowRef.id || rowRef.virtualId)) ? String(rowRef.id || rowRef.virtualId)
	      : '(no ID)';
	    hadErrors.push(`${sid}: ${err}`);
	  } else {
	    okCount++;
	  }

	  if (rowRef) rowRef.ann = it;
	}

	if (hadErrors.length) {
	  showErrorModal('Some rows failed', hadErrors.join("\n"));
	}
	// RTUM summary (avoid modal spam when the tab is small-molecule-only).
	try{
	  const parts = [`Break Down: processed ${okCount}/${total}`];
	  if (skippedNonPeptides) parts.push(`skipped ${skippedNonPeptides} non-peptides`);
	  if (hadErrors.length) parts.push(`errors ${hadErrors.length}`);
	  const msg = parts.join('. ') + '.';
	  if (typeof showInfoToast === 'function') showInfoToast(msg);
	  else if (window.RTUMs && typeof window.RTUMs.push === 'function') window.RTUMs.push(msg);
	}catch(_){ }

    if (activeTabId === originTabId){
      render();
    }
    // After annotate, schedule properties update for affected rows only
    try{
      if (typeof PropCalc !== 'undefined' && PropCalc) {
        const changed = [];
		for (let k = 0; k < items.length && k < reqRows.length; k++){
		  const r = reqRows[k];
		  if (r) changed.push(r);
		}
        if (changed.length) PropCalc.scheduleForRows(changed);
      }
    }catch(_){}
  }catch(err){
    const isAbort = err && typeof err === 'object' && (
      String(err.name || '').toLowerCase().includes('abort') ||
      String(err.message || '').toLowerCase().includes('abort')
    );
    if (!isAbort){
      console.error(err);
      showErrorModal('Annotate failed', String(err));
    }
  } finally {
    _finalizeTabOp(opId);
    _acasHold = Math.max(0, _acasHold - 1);
    try{ _acasPump(); }catch(_){ }
    try{ if (typeof _acasScheduleRender === 'function') _acasScheduleRender(); }catch(_){ }
  }
};

resMode.onchange = () => {
  try{
    const next = (resMode && resMode.value != null) ? String(resMode.value) : '';
    const tab = (typeof getActiveTab === 'function') ? getActiveTab() : null;
    const prev = (tab && tab.resModeValue != null) ? String(tab.resModeValue) : '';
    if (tab) tab.resModeValue = next;
    if (tab && prev !== next){
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
        window.MD_TABS_AUTOSAVE.markDirty(tab.id);
      }
    }
  }catch(_){ }
  try{ render(); }catch(_){ }
};
// no stpMode; staples rendering is tied to resMode