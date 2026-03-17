// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ------- Layout stability helpers for analogs modal -------
let _analogsColWidths = { analogs: null, library: null };

function currentModeKey(){ return (analogsMode === 'library') ? 'library' : 'analogs'; }

function updateAnalogsStickyOffset(){
  try{
    const h = analogsThead ? analogsThead.getBoundingClientRect().height : 36;
    const px = Math.max(24, Math.round(h));
    document.documentElement.style.setProperty('--analogs-header-h', px + 'px');
  }catch(_){ }
}

function ensureAnalogsColgroup(measureIfMissing){
  try{
    const key = currentModeKey();
    let widths = _analogsColWidths[key];
    if (!widths && !measureIfMissing) return;
    const table = document.getElementById('analogsTbl');
    if (!table) return;

    if (!widths){
      // Measure current header cell widths with auto layout
      const ths = analogsThead ? analogsThead.querySelectorAll('th') : null;
      if (!ths || ths.length === 0) return;
      widths = Array.from(ths).map((th, idx) => {
        let w = Math.ceil(th.getBoundingClientRect().width);
        const cfg = ANALOG_COLS[idx];
        if (cfg && cfg.width) {
          const maxW = parseInt(String(cfg.width).replace(/[^0-9]/g,''), 10);
          if (Number.isFinite(maxW) && maxW > 0) {
            // Do not let measured width exceed the configured design width
            w = Math.min(w, maxW);
          }
        }
        return w;
      });
      // Enforce a minimum for structure column to fit the thumbnail
      const idxStruct = ANALOG_COLS.findIndex(c => c.key === 'struct');
      if (idxStruct >= 0){ widths[idxStruct] = Math.max(widths[idxStruct] || 0, 140); }
      _analogsColWidths[key] = widths;
    }

    // Apply via <colgroup>
    let cg = table.querySelector('colgroup#analogsColGroup');
    if (!cg){
      cg = document.createElement('colgroup');
      cg.id = 'analogsColGroup';
      table.insertBefore(cg, table.firstChild);
    }
    cg.innerHTML = '';
    for (let w of widths){
      const col = document.createElement('col');
      if (Number.isFinite(w) && w > 0){ col.style.width = Math.round(w) + 'px'; }
      cg.appendChild(col);
    }
    // Prefer fixed layout after widths applied to prevent jitter
    table.style.tableLayout = 'fixed';
  }catch(_){ }
}