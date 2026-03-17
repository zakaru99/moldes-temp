// MD_FILE_VERSION: 1.0.006 | CHANGED: 2026-02-24 10-38-46
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


  function installPasteRowsHandler(){
    const btn = document.getElementById('btnPasteRows');
    if (!btn) return;

    btn.onclick = async ()=>{
      const ta = document.getElementById('pasteArea');
      const raw = ta.value;
      const lines = raw.split(/\r?\n/).filter(x => x.trim().length);
      if (!lines.length) return;

      const limits = _getImportLimits();
      const UI_CHUNK_SIZE = 50;      // how many inserted rows per UI update
      const NORM_BATCH_SIZE = 250;   // how many rows per /structure/normalize call
      const HASH_BATCH_SIZE = 500;   // how many rows per /structure/hash call

      const t0 = Date.now();
      const initialActiveTabId = (typeof activeTabId !== 'undefined') ? activeTabId : null;
      const initialTabsLen = (typeof tabs !== 'undefined' && Array.isArray(tabs)) ? tabs.length : null;
      const baseTabName = (function(){
        try{
          const t = (typeof getActiveTab === 'function') ? getActiveTab() : null;
          return (t && t.name) ? String(t.name) : 'New Tab';
        }catch(_){
          return 'New Tab';
        }
      })();

      let lockToken = null;
      try{
        if (window.ImportLock && typeof window.ImportLock.begin === 'function'){
          lockToken = window.ImportLock.begin({ reason: 'Importing pasted data' });
        }
      }catch(_){ lockToken = null; }

      let inserted = 0;
      let dup = 0;
      let invalid = 0;
      let validated = 0;
      let tabsCreated = 0;
      let capacitySkippedValidated = 0;
      let capacitySkippedUnvalidated = 0;

      let colsTabId = null;
      let customColsLenBefore = null;

      const rejected = [];
      const insertedRows = [];
      const acasPendingRows = [];

      function _rowHasDbStructureIdForIdentitySkip(row){
        if (!row || typeof row !== 'object') return false;
        if (_trimCell(row.id)) return true;
        const ids = Array.isArray(row._structureIds) ? row._structureIds : [];
        for (const id of ids){
          if (_trimCell(id)) return true;
        }
        return false;
      }

      function status(stage, extra){
        const parts = [];
        const t = (typeof getActiveTab === 'function') ? getActiveTab() : null;
        const tabName = (t && t.name) ? String(t.name) : '';
        parts.push(`Import: ${stage}`);
        if (tabName) parts.push(`Tab: ${tabName}`);
        if (extra) parts.push(String(extra));
        parts.push(`Inserted: ${inserted}`);
        if (dup) parts.push(`Duplicates: ${dup}`);
        if (invalid) parts.push(`Invalid: ${invalid}`);
        if (capacitySkippedValidated) parts.push(`Skipped(cap): ${capacitySkippedValidated}`);
        if (tabsCreated) parts.push(`New tabs: ${tabsCreated}`);
        _rtumsStatus(parts.join('  •  '));
      }

      function _choosePubChemCandidateLabel(c){
        const cid = (c && c.cid != null) ? String(c.cid).trim() : '';
        const name = _trimCell(c && c.selected_name);
        if (name && cid) return `${name} (CID ${cid})`;
        if (name) return name;
        if (cid) return `CID ${cid}`;
        return 'Candidate';
      }

      function _choosePubChemCandidateSub(c){
        const scoreRaw = Number(c && c.score);
        const score = Number.isFinite(scoreRaw) ? scoreRaw.toFixed(3) : '';
        const smi = _truncateText(_trimCell(c && c.smiles), 110);
        const parts = [];
        if (score) parts.push(`Score ${score}`);
        if (smi) parts.push(smi);
        return parts.join(' • ');
      }

      async function _resolvePubChemQueriesWithChoices(queries){
        const uniq = [];
        const seen = new Set();
        for (const q0 of (queries || [])){
          const q = _trimCell(q0);
          if (!q) continue;
          if (seen.has(q)) continue;
          seen.add(q);
          uniq.push(q);
        }
        if (!uniq.length) return { selectedByQuery: new Map(), unresolved: new Set(), stats: {} };

        let pub = null;
        try{
          pub = await _resolvePubChemQueries(uniq, { maxCandidates: 3 });
        }catch(e){
          throw new Error(`PubChem lookup failed: ${String(e && e.message ? e.message : e)}`);
        }

        const items = (pub && Array.isArray(pub.items)) ? pub.items : [];
        const byQuery = new Map();
        for (const it of items){
          const q = _trimCell(it && it.query);
          if (!q) continue;
          const cands = Array.isArray(it && it.candidates) ? it.candidates : [];
          byQuery.set(q, cands);
        }

        const selectedByQuery = new Map();
        const unresolved = new Set();

        for (const q of uniq){
          const cands = byQuery.get(q) || [];
          if (!cands.length){
            unresolved.add(q);
            continue;
          }
          let chosen = cands[0];
          if (cands.length > 1){
            const modalItems = cands.slice(0, 3).map((c, i) => ({
              col: i,
              label: _choosePubChemCandidateLabel(c),
              sub: _choosePubChemCandidateSub(c),
            }));
            modalItems.push({
              col: '__skip__',
              label: 'Skip This Term',
              sub: 'Do not import this query from PubChem.',
            });

            const picked = await _showSmilesColPickerModal(modalItems, {
              title: 'Select PubChem Match',
              subtitle: `Query: ${_truncateText(q, 96)}`,
              useHeaders: false,
            });
            if (picked == null || picked === '__skip__'){
              unresolved.add(q);
              continue;
            }
            const idx = Number(picked);
            if (Number.isFinite(idx) && idx >= 0 && idx < cands.length){
              chosen = cands[idx];
            } else {
              unresolved.add(q);
              continue;
            }
          }
          const smi = _trimCell(chosen && chosen.smiles);
          if (!smi){
            unresolved.add(q);
            continue;
          }
          selectedByQuery.set(q, chosen);
        }

        return { selectedByQuery, unresolved, stats: (pub && pub.stats) ? pub.stats : {} };
      }

      function canCreateTab(){
        return (typeof tabs !== 'undefined' && Array.isArray(tabs) && tabs.length < limits.maxTabs);
      }

      function cloneResFilters(src){
        const out = {};
        try{
          const keys = Object.keys(src || {});
          for (const k of keys){
            const set = src[k];
            if (set && (set instanceof Set)) out[k] = new Set(set);
          }
        }catch(_){ }
        return out;
      }

      function makeContinuationName(){
        const n = tabsCreated + 2;
        return `${baseTabName} (import ${n})`;
      }

      async function createContinuationTab(){
        if (!canCreateTab()) return false;
        try{
          const current = (typeof getActiveTab === 'function') ? getActiveTab() : null;
          if (current) snapshotActiveTab(current);
        }catch(_){ }
        let tab = null;
        try{
          if (typeof createNewTabSnapshot === 'function'){
            tab = await createNewTabSnapshot(makeContinuationName(), { reason:'Import continuation tab' });
          }
        }catch(_){ tab = null; }
        if (!tab) tab = makeEmptyTabSnapshot(makeContinuationName());
        try{
          // Carry over import-relevant UI settings for continuity
          tab.customCols = Array.isArray(state.customCols)
            ? state.customCols.map(c => ({ key: c.key, name: c.name, kind: c.kind || 'text' }))
            : [];
          tab.colWidths = deepClone(state.colWidths || {});
          tab.rowHeightPx = (Number.isFinite(state.rowHeightPx) && state.rowHeightPx > 0) ? state.rowHeightPx : null;
          tab.frozenCols = new Set(state.frozenCols || new Set(['sel']));
          tab.frozenCols.add('sel');
          tab.resFilters = cloneResFilters(state.resFilters || {});
          tab.masterOn = false;
          tab.sortSpec = { index: null, asc: true, key: null };
          tab.prevCols = { maxPos: 0, maxStaples: 0, customCount: tab.customCols.length };
          try{ if (typeof resMode !== 'undefined' && resMode) tab.resModeValue = resMode.value; }catch(_){ }
        }catch(_){ }

        try{
          tabs.push(tab);
          applyTabSnapshot(tab);
          render();
          renderTabStrip();
          tabsCreated += 1;
          try{
            if (window.RTUMs && typeof window.RTUMs.push === 'function'){
              window.RTUMs.push(`Import: created new tab "${tab.name}".`);
            }
          }catch(_){ }
          return true;
        }catch(_){
          return false;
        }
      }

      async function ensureRoomOrStop(){
        if (!Array.isArray(state.rows)) state.rows = [];
        if (state.rows.length < limits.maxRowsPerTab) return true;
        // Need a new tab
        return await createContinuationTab();
      }

      // We support tabs primarily; also tolerate 2+ spaces like before.
      let table = lines.map(ln => ln.split(/\t| {2,}/));

      try{
        status('checking local API…');

        // Require local API for detection + validation.
        const ok = await checkServer(true);
        if (!ok){
          showErrorModal('Local API is not running', 'Please start moldes_api_server.py; the status will update automatically.');
          return;
        }

        const dbAccess = _mdHasDbAccess();
        const singleRowInput = (lines.length === 1);

        // Special-case: 1-row pastes are treated as a simple list of values
        // (no headers; each value becomes its own row).
        if (singleRowInput){
          status('parsing single-row input…');
          const rawLine = _cellText(lines[0] || '')
            .replace(/[\u2018\u2019]/g, "'")
            .replace(/[\u201C\u201D]/g, '"')
            .trim();

          function stripQuotes(t){
            const s = _trimCell(t);
            if (s.length >= 2 && s[0] === s[s.length - 1] && (s[0] === '"' || s[0] === "'")){
              return s.slice(1, -1).trim();
            }
            return s;
          }

          const looksSmilesy = /[\[\]#@=()\/\\\.]/.test(rawLine);
          const rawTokens = rawLine.split(/[\s,;|]+/).map(stripQuotes).filter(Boolean);

          let hasValidSmiles = false;
          try{
            const sample = [];
            const seen = new Set();
            for (const t of rawTokens){
              const tok = _trimCell(t);
              if (!tok) continue;
              if (seen.has(tok)) continue;
              seen.add(tok);
              sample.push(tok);
              if (sample.length >= 60) break;
            }
            if (sample.length){
              const resList = await _structureNormalize(sample);
              hasValidSmiles = (resList || []).some(r => r && r.ok);
            }
          }catch(_){ hasValidSmiles = false; }

          if (hasValidSmiles || looksSmilesy){
            if (!rawTokens.length){
              showErrorModal('Nothing to import', 'No SMILES were found in the pasted row.');
              return;
            }
            table = rawTokens.map(t => [t]);
          } else {
            const ids = _extractIdentifierTokens(rawLine);
            if (!ids.length){
              showErrorModal('Nothing to import', 'No identifiers or PubChem query terms were found in the pasted row.');
              return;
            }
            table = ids.map(t => [t]);
          }
        }

        // Detect which column contains SMILES (may prompt if multiple candidates).
        status('detecting SMILES column…');
        let det = null;
        try{
          det = await _detectSmilesColumn(table);
        }catch(e){
          showErrorModal('Paste detection failed', String(e));
          return;
        }
        if (!det || det.cancelled) return;

        const maxCols = det.maxCols || 0;
        const smilesCol = (det.smilesCol == null) ? 0 : Number(det.smilesCol);
        if (!Number.isInteger(smilesCol) || smilesCol < 0 || smilesCol >= maxCols){
          showErrorModal('Paste detection failed', 'Could not determine the SMILES column.');
          return;
        }

        const hasAnySmiles = Array.isArray(det.stats) && det.stats.some(st => st && st.valid > 0);

        // Detect identifier columns (DB-backed; disabled in Guest mode).
        let idDet = null;
        let identCols = [];
        if (dbAccess){
          status('detecting identifiers…');
          try{
            idDet = await _detectIdentifierColumns(table);
            identCols = (idDet && Array.isArray(idDet.cols)) ? idDet.cols : [];
          }catch(_){
            idDet = null;
            identCols = [];
          }
        }

        let keyMode = 'smiles'; // 'smiles' | 'identifier'
        let keyCol = smilesCol;

        function _detectPubChemQueryCols(){
          const rows = Array.isArray(table) ? table : [];
          const out = [];
          const rowLimit = Math.min(rows.length, 300);
          for (let c = 0; c < maxCols; c++){
            let nonEmpty = 0;
            const samples = [];
            for (let r = 0; r < rowLimit; r++){
              const v = _trimCell((rows[r] || [])[c]);
              if (!v) continue;
              nonEmpty += 1;
              if (samples.length < 4) samples.push(v);
            }
            if (nonEmpty > 0){
              out.push({ col: c, nonEmpty, samples });
            }
          }
          out.sort((a, b) => (b.nonEmpty - a.nonEmpty) || (a.col - b.col));
          return out;
        }

        async function _decideHeaderModePubChem(tableIn, queryCol){
          const rows = Array.isArray(tableIn) ? tableIn : [];
          if (!rows.length) return { hasHeaders:false, certain:true };
          const row0 = rows[0] || [];
          if (_rowHasHeaderHints(row0)) return { hasHeaders:true, certain:true };

          const c = Math.max(0, Math.floor(Number(queryCol || 0) || 0));
          const first = _trimCell((row0 || [])[c]);
          if (!first) return { hasHeaders:false, certain:false };
          if (/\b(name|query|search|term|compound|identifier|id)\b/i.test(first)) return { hasHeaders:true, certain:false };
          if (rows.length < 2) return { hasHeaders:false, certain:false };
          return { hasHeaders:false, certain:false };
        }

        if (!hasAnySmiles && !identCols.length){
          const pubCols = _detectPubChemQueryCols();
          if (!pubCols.length){
            if (!dbAccess){
              showErrorModal('No valid SMILES found', 'No SMILES were detected and no PubChem query terms were found.');
            } else {
              showErrorModal('Paste detection failed', 'No SMILES, resolvable identifiers, or PubChem query terms were detected.');
            }
            return;
          }
          keyMode = 'pubchem';
          keyCol = pubCols[0].col;
        }

        function _colNameForModal(c){
          const headerRow = (Array.isArray(table) && table.length) ? (table[0] || []) : [];
          const hasHdr = _rowHasHeaderHints(headerRow);
          if (hasHdr){
            const hdr = _trimCell((headerRow || [])[c]);
            if (hdr) return hdr;
          }
          const letter = _colLabel(c);
          return letter ? `Column ${letter}` : `Column ${c + 1}`;
        }

        if (keyMode === 'pubchem'){
          const pubCols = _detectPubChemQueryCols();
          if (pubCols.length >= 2){
            const items = pubCols.map(pc => ({
              col: pc.col,
              label: _colNameForModal(pc.col),
              sub: `${pc.nonEmpty} non-empty sample(s)`,
            }));
            const picked = await _showSmilesColPickerModal(items, {
              title: 'Select PubChem Query Column',
              subtitle: 'No SMILES/DB identifiers were found. Choose a column to search in PubChem.',
              useHeaders: false,
            });
            if (picked == null) return;
            keyCol = picked;
          }
        } else if (!hasAnySmiles && identCols.length){
          keyMode = 'identifier';
          keyCol = identCols[0].col;
          if (identCols.length >= 2){
            const items = identCols.map(ic => {
              const sub = `${ic.resolved}/${ic.total} sample(s) resolved`;
              return { col: ic.col, label: _colNameForModal(ic.col), sub };
            });
            const picked = await _showSmilesColPickerModal(items, {
              title: 'Select Identifier Column',
              subtitle: 'Multiple columns look like identifiers. Choose one.',
              useHeaders: false
            });
            if (picked == null) return;
            keyCol = picked;
          }
        } else if (hasAnySmiles && identCols.length){
          // Offer a choice between SMILES and identifier imports.
          const items = [];
          const st = (Array.isArray(det.stats) ? det.stats[smilesCol] : null) || {};
          const ex = (Array.isArray(st.validSamples) && st.validSamples.length) ? st.validSamples[0]
            : (Array.isArray(st.samples) && st.samples.length) ? st.samples[0] : '';
          items.push({
            col: smilesCol,
            label: `SMILES — ${_colNameForModal(smilesCol)}`,
            sub: ex ? `e.g. ${_truncateText(ex, 60)}` : 'SMILES-like values'
          });
          for (const ic of identCols){
            if (ic.col === smilesCol) continue;
            items.push({
              col: ic.col,
              label: `Identifier — ${_colNameForModal(ic.col)}`,
              sub: `${ic.resolved}/${ic.total} sample(s) resolved`
            });
          }
          const picked = await _showSmilesColPickerModal(items, {
            title: 'Select Import Basis',
            subtitle: 'Detected both SMILES and identifiers. Choose which column to use as the basis for the import.',
            useHeaders: false
          });
          if (picked == null) return;
          if (picked !== smilesCol){
            keyMode = 'identifier';
            keyCol = picked;
          }
        }

        // Decide whether the first row is headers (prompt once only if ambiguous).
        let headerMode = false;
        if (!singleRowInput){
          status('detecting headers…');
          try{
            const dec = (keyMode === 'identifier')
              ? await _decideHeaderModeIdentifiers(table, keyCol)
              : (keyMode === 'pubchem')
                ? await _decideHeaderModePubChem(table, keyCol)
              : await _decideHeaderMode(table, keyCol);
            if (dec && dec.certain){
              headerMode = !!dec.hasHeaders;
            } else {
              const preview = (keyMode === 'identifier' || keyMode === 'pubchem')
                ? _buildHeaderConfirmPreviewIdentifiers(table, keyCol, maxCols)
                : _buildHeaderConfirmPreview(table, keyCol, maxCols);
              const ans = await _showPasteHeaderConfirmModal(preview, null);
              if (ans == null) return; // cancel
              headerMode = !!ans;
            }
          }catch(e){
            showErrorModal('Paste header detection failed', String(e));
            return;
          }
        }

        // Ensure we have a tab with room before we add any columns.
        status('preparing target tab…');
        if (!(await ensureRoomOrStop())){
          showErrorModal('Import capacity reached', `Current tab is full (${limits.maxRowsPerTab} rows) and max tabs (${limits.maxTabs}) is reached.\n\nIncrease the limits in Settings or close some tabs.`);
          return;
        }

        // Always disable sorting for imports (append-only, fast).
        try{
          try{ if (typeof clearRectSelection === 'function') clearRectSelection(); }catch(_){ }
          sortSpec.index = null;
          sortSpec.key = null;
          sortSpec.asc = true;
          sortEpoch = (sortEpoch|0) + 1;
        }catch(_){ }

        // Build imported columns and candidate rows (revert new columns if validation fails).
        if (!Array.isArray(state.customCols)) state.customCols = [];
        customColsLenBefore = state.customCols.length;
        colsTabId = (typeof activeTabId !== 'undefined') ? activeTabId : null;

        const existingLower = new Set(
          (state.customCols || [])
            .map(c => (c && c.name ? String(c.name).trim().toLowerCase() : ''))
            .filter(Boolean)
        );

        const extraIdxs = [];
        for (let c = 0; c < maxCols; c++){
          if (c !== keyCol) extraIdxs.push(c);
        }

        const importedCols = []; // [{ idx, key }]
        const headerRow = headerMode ? (table[0] || []) : null;
        for (let j = 0; j < extraIdxs.length; j++){
          const idx = extraIdxs[j];
          // If we have headers, use the header label for this column; otherwise
          // fall back to a generic Column N label. All imported columns are
          // always suffixed with "(imported)" (and de-duped as needed).
          let base = `Column ${j + 1}`;
          if (headerMode){
            const hdr = _trimCell((headerRow || [])[idx]);
            if (hdr) base = hdr;
          }
          const col = _addImportedColumn(base, existingLower);
          importedCols.push({ idx, key: col.key });
        }

        let candidates = [];
        let hadPlateBarcode = false;
        const notFoundIdents = new Set();
        const missingSmilesSids = new Set();
        let pubchemMetaCols = null;

        function ensurePubChemMetaCols(){
          if (pubchemMetaCols) return pubchemMetaCols;
          const qCol = _addImportedColumn('PubChem Query', existingLower);
          const nCol = _addImportedColumn('PubChem Selected Name', existingLower);
          const cCol = _addImportedColumn('PubChem CID', existingLower);
          const sCol = _addImportedColumn('PubChem Match Score', existingLower);
          pubchemMetaCols = { query: qCol.key, selectedName: nCol.key, cid: cCol.key, score: sCol.key };
          return pubchemMetaCols;
        }

        const startRow = headerMode ? 1 : 0;
        if (keyMode === 'smiles'){
          for (let r = startRow; r < table.length; r++){
            const arr = table[r] || [];
            const smi = _trimCell(arr[keyCol]);

            const meta = {};
            for (let j = 0; j < importedCols.length; j++){
              const map = importedCols[j];
              const val = _trimCell(arr[map.idx]);
              if (val !== '') meta[map.key] = val;
            }

            if (smi || Object.keys(meta).length) {
              candidates.push({ smiles: smi, meta, line: r + 1 });
            }
          }
        } else if (keyMode === 'identifier') {
          if (!dbAccess){
            try{ state.customCols.splice(customColsLenBefore); }catch(_){ }
            showErrorModal('Guest mode', 'Identifier import is unavailable in the guest mode; please log in and try again.');
            return;
          }

          const rawRows = [];
          const tokenRows = new Map(); // token -> [{meta,line}, ...]
          for (let r = startRow; r < table.length; r++){
            const arr = table[r] || [];
            const cell = _trimCell(arr[keyCol]);
            const toks = _extractIdentifierTokens(cell);

            const meta = {};
            for (let j = 0; j < importedCols.length; j++){
              const map = importedCols[j];
              const val = _trimCell(arr[map.idx]);
              if (val !== '') meta[map.key] = val;
            }

            if (toks.length){
              rawRows.push({ toks, meta, line: r + 1 });
              for (const t0 of toks){
                const tok = _trimCell(t0);
                if (!tok) continue;
                if (!tokenRows.has(tok)) tokenRows.set(tok, []);
                tokenRows.get(tok).push({ meta, line: r + 1 });
              }
            }
          }

          const uniq = [];
          const seenTok = new Set();
          for (const rr of rawRows){
            for (const t of (rr.toks || [])){
              const tok = _trimCell(t);
              if (!tok) continue;
              if (seenTok.has(tok)) continue;
              seenTok.add(tok);
              uniq.push(tok);
            }
          }

          if (!uniq.length){
            try{ state.customCols.splice(customColsLenBefore); }catch(_){ }
            showErrorModal('Nothing to import', 'No identifiers were found in the selected column.');
            return;
          }

          status('resolving identifiers…', `${uniq.length} identifier(s)`);
          let resolved = null;
          try{
            resolved = await _resolveWellIdentifiers(uniq);
          }catch(e){
            try{ state.customCols.splice(customColsLenBefore); }catch(_){ }
            const msg = String(e && e.message ? e.message : e);
            showErrorModal('Identifier resolution failed', msg);
            return;
          }

          const items = (resolved && Array.isArray(resolved.items)) ? resolved.items : [];
          const byTok = new Map();
          for (const it of items){
            const tok = _trimCell(it && it.identifier);
            if (!tok) continue;
            byTok.set(tok, it);
          }

          for (const rr of rawRows){
            const line = rr.line || 1;
            const meta = rr.meta || {};
            const toks = Array.isArray(rr.toks) ? rr.toks : [];
            for (const t0 of toks){
              const tok = _trimCell(t0);
              if (!tok) continue;
              const it = byTok.get(tok) || null;
              const typ = _trimCell(it && it.type);
              const results = Array.isArray(it && it.results) ? it.results : [];
              if (typ === 'plate_barcode' && results.length) hadPlateBarcode = true;
              if (!results.length){
                notFoundIdents.add(tok);
                continue;
              }
              let hadSid = false;
              for (const r0 of results){
                const sid = _trimCell(r0 && r0.structure_id);
                if (!sid) continue;
                hadSid = true;
                const smi = _trimCell(r0 && r0.smiles);
                if (!smi) missingSmilesSids.add(sid);
                candidates.push({ smiles: smi, structure_id: sid, meta, line, _source: tok });
              }
              if (!hadSid){
                notFoundIdents.add(tok);
              }
            }
          }
          if (notFoundIdents.size){
            const unresolved = Array.from(notFoundIdents);
            status('pubchem fallback…', `${unresolved.length} unresolved term(s)`);
            let pub = null;
            try{
              pub = await _resolvePubChemQueriesWithChoices(unresolved);
            }catch(e){
              try{ if (window.RTUMs && typeof window.RTUMs.push === 'function') window.RTUMs.push(String(e && e.message ? e.message : e)); }catch(_){ }
              pub = { selectedByQuery: new Map(), unresolved: new Set(unresolved), stats: {} };
            }
            const selectedByQuery = (pub && pub.selectedByQuery instanceof Map) ? pub.selectedByQuery : new Map();
            const stillUnresolved = (pub && pub.unresolved instanceof Set) ? pub.unresolved : new Set(unresolved);

            for (const tok of unresolved){
              const chosen = selectedByQuery.get(tok) || null;
              if (!chosen) continue;
              const refs = tokenRows.get(tok) || [];
              for (const ref of refs){
                const meta = Object.assign({}, ref.meta || {});
                const pc = ensurePubChemMetaCols();
                meta[pc.query] = tok;
                meta[pc.selectedName] = _trimCell(chosen && chosen.selected_name);
                meta[pc.cid] = _trimCell((chosen && chosen.cid != null) ? String(chosen.cid) : '');
                meta[pc.score] = (Number.isFinite(Number(chosen && chosen.score))) ? String(Number(chosen.score).toFixed(3)) : '';
                candidates.push({ smiles: _trimCell(chosen && chosen.smiles), structure_id: '', meta, line: ref.line || 1, _source: tok, _pubchem: true });
              }
              notFoundIdents.delete(tok);
            }
            for (const tok of stillUnresolved){
              notFoundIdents.add(tok);
            }
          }
        } else { // pubchem mode
          const queryRows = [];
          for (let r = startRow; r < table.length; r++){
            const arr = table[r] || [];
            const query = _trimCell(arr[keyCol]);
            const meta = {};
            for (let j = 0; j < importedCols.length; j++){
              const map = importedCols[j];
              const val = _trimCell(arr[map.idx]);
              if (val !== '') meta[map.key] = val;
            }
            if (query){
              queryRows.push({ query, meta, line: r + 1 });
            }
          }

          const uniq = [];
          const seenQ = new Set();
          for (const rr of queryRows){
            const q = _trimCell(rr.query);
            if (!q) continue;
            if (seenQ.has(q)) continue;
            seenQ.add(q);
            uniq.push(q);
          }
          if (!uniq.length){
            try{ state.customCols.splice(customColsLenBefore); }catch(_){ }
            showErrorModal('Nothing to import', 'No PubChem query terms were found in the selected column.');
            return;
          }

          // Even in pubchem mode, try existing identifier resolution first (user mode),
          // then fall back to PubChem only for unresolved terms.
          const dbResolvedByQuery = new Map(); // query -> [{structure_id, smiles}]
          const unresolvedQueries = new Set(uniq);
          if (dbAccess){
            status('resolving identifiers…', `${uniq.length} term(s)`);
            try{
              const resolved = await _resolveWellIdentifiers(uniq);
              const items = (resolved && Array.isArray(resolved.items)) ? resolved.items : [];
              for (const it of items){
                const q = _trimCell(it && it.identifier);
                if (!q) continue;
                const results = Array.isArray(it && it.results) ? it.results : [];
                const rowsForQ = [];
                for (const r0 of results){
                  const sid = _trimCell(r0 && r0.structure_id);
                  if (!sid) continue;
                  rowsForQ.push({ structure_id: sid, smiles: _trimCell(r0 && r0.smiles) });
                }
                if (rowsForQ.length){
                  dbResolvedByQuery.set(q, rowsForQ);
                  unresolvedQueries.delete(q);
                }
              }
            }catch(e){
              try{
                if (window.RTUMs && typeof window.RTUMs.push === 'function'){
                  window.RTUMs.push(`Identifier pre-resolve failed, proceeding with PubChem fallback only: ${String(e && e.message ? e.message : e)}`);
                }
              }catch(_){ }
            }
          }

          // Add rows resolved by existing DB mechanisms first.
          for (const rr of queryRows){
            const q = _trimCell(rr.query);
            if (!q) continue;
            const hits = dbResolvedByQuery.get(q) || [];
            if (!hits.length) continue;
            for (const hit of hits){
              const sid = _trimCell(hit && hit.structure_id);
              if (!sid) continue;
              const smi = _trimCell(hit && hit.smiles);
              if (!smi) missingSmilesSids.add(sid);
              candidates.push({ smiles: smi, structure_id: sid, meta: rr.meta || {}, line: rr.line || 1, _source: q, _dbResolved: true });
            }
          }

          const unresolved = Array.from(unresolvedQueries);
          if (unresolved.length){
            status('pubchem lookup…', `${unresolved.length} query term(s)`);
            let pub = null;
            try{
              pub = await _resolvePubChemQueriesWithChoices(unresolved);
            }catch(e){
              try{ if (window.RTUMs && typeof window.RTUMs.push === 'function') window.RTUMs.push(String(e && e.message ? e.message : e)); }catch(_){ }
              pub = { selectedByQuery: new Map(), unresolved: new Set(unresolved), stats: {} };
            }
            const selectedByQuery = (pub && pub.selectedByQuery instanceof Map) ? pub.selectedByQuery : new Map();
            for (const rr of queryRows){
              const q = _trimCell(rr.query);
              if (!q) continue;
              if (!unresolvedQueries.has(q)) continue;
              const chosen = selectedByQuery.get(q) || null;
              if (!chosen){
                notFoundIdents.add(q);
                continue;
              }
              const meta = Object.assign({}, rr.meta || {});
              const pc = ensurePubChemMetaCols();
              meta[pc.query] = q;
              meta[pc.selectedName] = _trimCell(chosen && chosen.selected_name);
              meta[pc.cid] = _trimCell((chosen && chosen.cid != null) ? String(chosen.cid) : '');
              meta[pc.score] = (Number.isFinite(Number(chosen && chosen.score))) ? String(Number(chosen.score).toFixed(3)) : '';
              candidates.push({ smiles: _trimCell(chosen && chosen.smiles), structure_id: '', meta, line: rr.line || 1, _source: q, _pubchem: true });
            }
          }
        }

        // Nothing to validate/insert; revert columns created above.
        if (!candidates.length){
          try{ state.customCols.splice(customColsLenBefore); }catch(_){ }
          if (keyMode === 'identifier' || keyMode === 'pubchem'){
            try{
              if (notFoundIdents.size && window.RTUMs && typeof window.RTUMs.push === 'function'){
                const ex = Array.from(notFoundIdents).slice(0, 20).join(', ');
                const more = notFoundIdents.size > 20 ? ` … (+${notFoundIdents.size - 20} more)` : '';
                window.RTUMs.push(`Import: ${notFoundIdents.size} term(s) did not resolve to a structure: ${ex}${more}`);
              }
            }catch(_){ }
            showErrorModal('No structures resolved', 'None of the pasted identifiers/query terms resolved to a structure.');
          } else {
            showErrorModal('Nothing to import', 'No data rows were found in the pasted block.');
          }
          return;
        }

        // If a plate barcode was detected, confirm before doing heavy work or inserting.
        if (keyMode === 'identifier' && hadPlateBarcode){
          try{
            const uniq = new Set();
            for (const c of (candidates || [])){
              const sid = _trimCell(c && c.structure_id);
              const smi = _trimCell(c && c.smiles);
              if (!sid) continue;
              uniq.add(sid + '\u0000' + smi);
            }
            const n = uniq.size;
            const preview = [
              'Detected a plate barcode import.',
              '',
              `This will add up to ${n} row(s) (unique Structure ID + SMILES pairs) before de-duplication with the current tab.`,
            ].join('\n');
            const ans = await _showPasteHeaderConfirmModal(preview, {
              title: `Add ${n} row(s)?`,
              text: 'This operation may add many rows. Continue?'
            });
            if (ans !== true){
              // Revert imported columns.
              try{
                if (colsTabId != null && typeof _findTabById === 'function'){
                  const tab = _findTabById(colsTabId);
                  if (tab && Array.isArray(tab.customCols) && Number.isInteger(customColsLenBefore)){
                    tab.customCols.splice(customColsLenBefore);
                  }
                }
                if (Number.isInteger(customColsLenBefore) && Array.isArray(state.customCols)){
                  state.customCols.splice(customColsLenBefore);
                }
              }catch(_){ }

              // Drop any tabs created by this import if they are empty.
              try{
                if (initialTabsLen != null && Array.isArray(tabs) && tabs.length > initialTabsLen){
                  const extra = tabs.slice(initialTabsLen);
                  for (const t of extra){
                    if (t && Array.isArray(t.rows) && t.rows.length === 0){
                      const idx = tabs.indexOf(t);
                      if (idx >= 0) tabs.splice(idx, 1);
                    }
                  }
                  renderTabStrip();
                  if (initialActiveTabId != null && typeof _findTabById === 'function'){
                    const origin = _findTabById(initialActiveTabId);
                    if (origin){
                      applyTabSnapshot(origin);
                      render();
                      renderTabStrip();
                    }
                  }
                }
              }catch(_){ }

              try{ if (typeof window.showInfoToast === 'function') window.showInfoToast('Import cancelled.'); }catch(_){ }
              return;
            }
          }catch(_){ /* best-effort */ }
        }

        // Rebuild header once after adding imported columns.
        try{ render(); }catch(_){ }

        // Build a structure-identity dedupe index from existing rows.
        const structIndex = _siBuildIndex([]);
        try{
          const existing = (state.rows || []).filter(r => (r && (r.smiles || '').trim()));
          const missingExisting = existing.filter(r => {
            try{
              if (!r || !r.smiles) return false;
              if (_rowHasDbStructureIdForIdentitySkip(r)) return false;
              const idn = _siFromAny(r._structureIdentity || {});
              const hasIdentity = !!(r._structureIdentity && typeof r._structureIdentity === 'object');
              const hasKey = !!_trimCell(idn.comparison_key);
              const hasStd = !!_trimCell(idn.standardized_smiles);
              return !(hasIdentity && hasKey && hasStd);
            }catch(_){ return true; }
          });
          if (missingExisting.length){
            status('normalizing existing rows…', `${missingExisting.length} items`);
            for (let i = 0; i < missingExisting.length; i += NORM_BATCH_SIZE){
              const batch = missingExisting.slice(i, i + NORM_BATCH_SIZE);
              const resList = await _structureNormalize(batch.map(r => r.smiles || ''));
              for (let k = 0; k < batch.length; k++){
                const row = batch[k];
                const res = resList[k] || {};
                if (res && res.ok){
                  _siApplyToRow(row, res, _trimCell(row.input_smiles || row.smiles));
                } else {
                  _siApplyToRow(
                    row,
                    { smiles: _trimCell(row.smiles), hash: _trimCell(row._structHash), input_smiles: _trimCell(row.input_smiles || row.smiles) },
                    _trimCell(row.input_smiles || row.smiles)
                  );
                  row._structHashRequested = true;
                }
              }
              await _nextFrame();
            }
          }

          for (const r of (state.rows || [])){
            if (!(r && (r.smiles || '').trim())) continue;
            if (!r._structureIdentity){
              _siApplyToRow(
                r,
                { smiles: _trimCell(r.smiles), hash: _trimCell(r._structHash), input_smiles: _trimCell(r.input_smiles || r.smiles) },
                _trimCell(r.input_smiles || r.smiles)
              );
            }
            structIndex.add(r, r._structureIdentity || r);
          }
        }catch(_){ /* best-effort */ }

        if (keyMode === 'identifier'){
          // Normalize SMILES-bearing candidates first (missing-SMILES candidates are handled separately).
          const smileIdxs = [];
          const smileVals = [];
          for (let i = 0; i < candidates.length; i++){
            const c = candidates[i] || {};
            const smi = _trimCell(c.smiles);
            if (!smi) continue;
            smileIdxs.push(i);
            smileVals.push(smi);
          }

          status('normalizing structures…', `${smileVals.length} SMILES`);
          for (let off = 0; off < smileVals.length; off += NORM_BATCH_SIZE){
            const chunkVals = smileVals.slice(off, off + NORM_BATCH_SIZE);
            const resList = await _structureNormalize(chunkVals);
            for (let j = 0; j < chunkVals.length; j++){
              const idx = smileIdxs[off + j];
              if (idx == null) continue;
              candidates[idx]._normRes = resList[j] || {};
            }
            status('normalizing structures…', `${Math.min(smileVals.length, off + NORM_BATCH_SIZE)}/${smileVals.length} done`);
            await _nextFrame();
          }

          // Track Structure IDs already present in this tab to de-dupe missing-SMILES rows.
          const existingSids = new Set();
          try{
            for (const r of (state.rows || [])){
              const sid = _trimCell(r && r.id);
              if (sid) existingSids.add(sid);
              const ids = Array.isArray(r && r._structureIds) ? r._structureIds : [];
              for (const x of ids){
                const t = _trimCell(x);
                if (t) existingSids.add(t);
              }
            }
          }catch(_){ }

          // Plan inserts (de-dupe by structure identity for SMILES, by structure_id for missing-SMILES).
          const plan = [];
          for (const c0 of (candidates || [])){
            const c = c0 || {};
            const sid = _trimCell(c.structure_id);
            const rawSmiles = _trimCell(c.smiles);
            if (!rawSmiles){
              if (!sid){
                invalid += 1;
                rejected.push({
                  line: c.line || 0,
                  smiles: '',
                  error: 'missing_structure_and_smiles'
                });
                continue;
              }
              if (existingSids.has(sid)){
                dup += 1;
                continue;
              }
              existingSids.add(sid);
              plan.push({ kind: 'nosmiles', structure_id: sid, meta: c.meta || {}, line: c.line || 0 });
              continue;
            }

            const res = c._normRes || {};
            validated += 1;
            if (!(res && res.ok)){
              invalid += 1;
              rejected.push({
                line: c.line || 0,
                smiles: rawSmiles,
                error: (res && res.error) || 'invalid'
              });
              continue;
            }

            const idn = _siFromAny(res);
            const norm = _trimCell(idn.standardized_smiles || res.smiles);
            if (!norm){
              invalid += 1;
              rejected.push({
                line: c.line || 0,
                smiles: rawSmiles,
                error: 'missing_standardized_smiles'
              });
              continue;
            }

            const dupRow = structIndex.findDuplicate(idn);
            if (dupRow){
              dup += 1;
              continue;
            }
            if (sid) existingSids.add(sid); // prevents subsequent missing-SMILES duplicates for this Structure ID
            plan.push({
              kind: 'smiles',
              structure_id: sid,
              smiles: norm,
              input_smiles: rawSmiles,
              identity: idn,
              meta: c.meta || {},
              line: c.line || 0
            });
          }

          status('importing…', `${plan.length} row(s)`);
          let sinceRender = 0;
          for (let i = 0; i < plan.length; i++){
            const p = plan[i] || {};
            if (!(await ensureRoomOrStop())){
              capacitySkippedValidated += 1;
              capacitySkippedUnvalidated = Math.max(0, plan.length - (i + 1));
              break;
            }

            const sid = _trimCell(p.structure_id);
            const kind = String(p.kind || '');
            const smi = (kind === 'smiles') ? _trimCell(p.smiles) : '';
            const row = { id: sid, smiles: smi, meta: p.meta || {}, _structHash: null };
            try{ row._structureIds = sid ? [sid] : []; }catch(_){ }
            if (kind === 'nosmiles'){
              row._structMissing = true;
            } else {
              const idn = _siFromAny(p.identity || { standardized_smiles: smi });
              _siApplyToRow(row, idn, _trimCell(p.input_smiles || smi));
              structIndex.add(row, row._structureIdentity || row);
            }

            state.rows.push(row);
            inserted += 1;
            insertedRows.push(row);
            if (row && (row.smiles||'').trim() && !(row.id||'').trim()){
              row._idPending = true;
              acasPendingRows.push(row);
            }

            sinceRender += 1;
            if (sinceRender >= UI_CHUNK_SIZE){
              bumpRowsEpoch();
              render({ rowsOnly:true });
              status('importing…', `${i + 1}/${plan.length} inserted`);
              sinceRender = 0;
              await _nextFrame();
            }
          }

          if (sinceRender > 0){
            bumpRowsEpoch();
            render({ rowsOnly:true });
            await _nextFrame();
          }
        } else {
          // SMILES-based import: validate + insert in chunks for live UI updates.
          status('validating SMILES…', `${candidates.length} rows`);
          let sinceRender = 0;
          let stopEarly = false;

          for (let off = 0; off < candidates.length; off += NORM_BATCH_SIZE){
            const batch = candidates.slice(off, off + NORM_BATCH_SIZE);
            const resList = await _structureNormalize(batch.map(r => r.smiles));

            for (let j = 0; j < batch.length; j++){
              const res = resList[j] || {};
              validated += 1;
              if (!(res && res.ok)){
                invalid += 1;
                rejected.push({
                  line: batch[j].line || (off + j + 1),
                  smiles: batch[j].smiles || '',
                  error: (res && res.error) || 'invalid'
                });
                continue;
              }

              const idn = _siFromAny(res);
              const norm = _trimCell(idn.standardized_smiles || res.smiles);
              if (!norm){
                invalid += 1;
                rejected.push({
                  line: batch[j].line || (off + j + 1),
                  smiles: batch[j].smiles || '',
                  error: 'missing_standardized_smiles'
                });
                continue;
              }

              const dupRow = structIndex.findDuplicate(idn);
              if (dupRow){
                dup += 1;
                continue;
              }

              if (!(await ensureRoomOrStop())){
                // No more room: stop processing further rows to avoid wasting time.
                capacitySkippedValidated += 1;
                capacitySkippedUnvalidated = Math.max(0, candidates.length - (off + j + 1));
                stopEarly = true;
                break;
              }

              const row = { id: '', smiles: norm, meta: batch[j].meta || {}, _structHash: null };
              _siApplyToRow(row, idn, _trimCell(batch[j].smiles || norm));
              structIndex.add(row, row._structureIdentity || row);
              state.rows.push(row);
              inserted += 1;
              insertedRows.push(row);

              if (row && (row.smiles||'').trim() && !(row.id||'').trim()) {
                row._idPending = true;
                acasPendingRows.push(row);
              }

              sinceRender += 1;
              if (sinceRender >= UI_CHUNK_SIZE){
                bumpRowsEpoch();
                render({ rowsOnly:true });
                status('importing…', `${validated}/${candidates.length} validated`);
                sinceRender = 0;
                await _nextFrame();
              }
            }

            if (stopEarly) break;
            status('importing…', `${validated}/${candidates.length} validated`);
            await _nextFrame();
          }

          if (sinceRender > 0){
            bumpRowsEpoch();
            render({ rowsOnly:true });
            await _nextFrame();
          }
        }

        // If nothing was inserted (e.g., all duplicates/invalid), revert imported columns.
        if (!inserted){
          try{
            if (colsTabId != null && typeof _findTabById === 'function'){
              const tab = _findTabById(colsTabId);
              if (tab && Array.isArray(tab.customCols) && Number.isInteger(customColsLenBefore)){
                tab.customCols.splice(customColsLenBefore);
              }
            }
            if (Number.isInteger(customColsLenBefore) && Array.isArray(state.customCols)){
              state.customCols.splice(customColsLenBefore);
            }
          }catch(_){ }

          // Drop any tabs created by this import if they are empty.
          try{
            if (initialTabsLen != null && Array.isArray(tabs) && tabs.length > initialTabsLen){
              const extra = tabs.slice(initialTabsLen);
              for (const t of extra){
                if (t && Array.isArray(t.rows) && t.rows.length === 0){
                  const idx = tabs.indexOf(t);
                  if (idx >= 0) tabs.splice(idx, 1);
                }
              }
              renderTabStrip();
              // Return to the original tab if available
              if (initialActiveTabId != null && typeof _findTabById === 'function'){
                const origin = _findTabById(initialActiveTabId);
                if (origin){
                  applyTabSnapshot(origin);
                  render();
                  renderTabStrip();
                }
              }
            }
          }catch(_){ }

          if (keyMode === 'identifier' || keyMode === 'pubchem'){
            try{
              if (notFoundIdents.size && window.RTUMs && typeof window.RTUMs.push === 'function'){
                const ex = Array.from(notFoundIdents).slice(0, 40).join(', ');
                const more = notFoundIdents.size > 40 ? ` … (+${notFoundIdents.size - 40} more)` : '';
                window.RTUMs.push(`Import: ${notFoundIdents.size} term(s) did not resolve to a structure and were skipped: ${ex}${more}`);
              }
            }catch(_){ }
          }

          if (invalid){
            showErrorModal('No valid SMILES found', `All pasted rows were rejected. Rejected count: ${invalid}`);
          } else {
            showErrorModal('Nothing inserted', 'No new rows were inserted (all rows were duplicates or empty).');
          }
          return;
        }

        if (inserted) { ta.value = ''; }

        // Final UI update + summary toasts.
        status('complete', `${inserted} inserted`);

        try{
          if (window.RTUMs && typeof window.RTUMs.push === 'function'){
            const ms = Date.now() - t0;
            const capExtra = capacitySkippedUnvalidated ? ` Skipped (capacity, unvalidated): ${capacitySkippedUnvalidated}.` : '';
            window.RTUMs.push(`Import complete: inserted ${inserted}. Duplicates: ${dup}. Invalid: ${invalid}. New tabs: ${tabsCreated}. Time: ${ms} ms.${capExtra}`);
          }
        }catch(_){ }

        if (typeof window.showInfoToast === 'function'){
          try{
            if (dup > 0) window.showInfoToast(dup === 1 ? 'Skipped 1 duplicate structure.' : `Skipped ${dup} duplicate structures.`);
            if (capacitySkippedUnvalidated > 0) window.showInfoToast(`Import stopped early due to capacity. Skipped ${capacitySkippedUnvalidated} remaining rows.`);
          }catch(_){ }
        }

        if (keyMode === 'identifier' || keyMode === 'pubchem'){
          try{
            if (notFoundIdents.size && window.RTUMs && typeof window.RTUMs.push === 'function'){
              const ex = Array.from(notFoundIdents).slice(0, 40).join(', ');
              const more = notFoundIdents.size > 40 ? ` … (+${notFoundIdents.size - 40} more)` : '';
              window.RTUMs.push(`Import: ${notFoundIdents.size} term(s) did not resolve to a structure and were skipped: ${ex}${more}`);
            }
          }catch(_){ }
        }
        if (keyMode === 'identifier'){
          try{
            if (missingSmilesSids.size && window.RTUMs && typeof window.RTUMs.push === 'function'){
              const ex = Array.from(missingSmilesSids).slice(0, 40).join(', ');
              const more = missingSmilesSids.size > 40 ? ` … (+${missingSmilesSids.size - 40} more)` : '';
              window.RTUMs.push(`Import: ${missingSmilesSids.size} Structure ID(s) have no SMILES in the database (row(s) inserted without structures): ${ex}${more}`);
            }
          }catch(_){ }
        }

        if (rejected.length){
          try{
            const lines = rejected.slice(0, 50).map(x => `Line ${x.line}: ${x.error} (${x.smiles})`).join('\n');
            const more = rejected.length > 50 ? `\n... and ${rejected.length - 50} more` : '';
            showErrorModal('Some pasted rows were rejected', `Inserted: ${inserted}\nDuplicates skipped: ${dup}\nRejected: ${rejected.length}\n\n${lines}${more}`);
          }catch(_){ }
        }

        // After import completes: delay heavy background tasks (props/ACAS).
        try{
          if (typeof PropCalc !== 'undefined' && PropCalc && typeof PropCalc.activePropKeys === 'function'){
            const keys = PropCalc.activePropKeys();
            if (keys && keys.length){
              PropCalc.scheduleForRows(insertedRows.slice(), keys);
            }
          }
        }catch(_){ }

        // If Structure IDs are already known (identifier-based import), refresh any DB-backed columns now.
	        if (keyMode === 'identifier'){
	          try{
	            if (window.WellData && typeof window.WellData.scheduleForRows === 'function'){
	              const keys = (window.WellData && typeof window.WellData.activeKeys === 'function') ? window.WellData.activeKeys() : [];
	              if (keys && keys.length) window.WellData.scheduleForRows(insertedRows.slice(), keys);
	            }
	          }catch(_){ }
	          try{
	            // CMG inventory columns (calibr_location.cgi) are separate from WellData; schedule them for newly inserted rows
	            // when the column is currently present in the grid.
	            if (window.InventoryData && typeof window.InventoryData.scheduleForRows === 'function'){
	              const keys = (window.InventoryData && typeof window.InventoryData.activeKeys === 'function') ? window.InventoryData.activeKeys() : [];
	              if (keys && keys.length){
	                const invRows = insertedRows.filter(r => {
	                  try{
	                    if (!r) return false;
	                    const sid = (r.id != null) ? String(r.id).trim() : '';
	                    if (sid) return true;
	                    const ids = Array.isArray(r._structureIds) ? r._structureIds : [];
	                    return ids.some(x => String(x || '').trim());
	                  }catch(_){ return false; }
	                });
	                if (invRows.length) window.InventoryData.scheduleForRows(invRows, keys);
	              }
	            }
	          }catch(_){ }
	          try{
	            if (window.AssayData && typeof window.AssayData.scheduleForRows === 'function'){
	              const keys = (window.AssayData && typeof window.AssayData.activeKeys === 'function') ? window.AssayData.activeKeys() : [];
	              if (keys && keys.length) window.AssayData.scheduleForRows(insertedRows.slice(), keys);
	            }
          }catch(_){ }
          try{
            if (window.AvailableAssaysData && typeof window.AvailableAssaysData.scheduleForRows === 'function'){
              const t = (typeof getActiveTab === 'function') ? getActiveTab() : null;
              const cols = (t && Array.isArray(t.customCols)) ? t.customCols : (state.customCols || []);
              const hasAvail = (cols || []).some(c => c && c.key === 'assay:available');
              if (hasAvail) window.AvailableAssaysData.scheduleForRows(insertedRows.slice());
            }
          }catch(_){ }
        }

        // Structure ID lookup (smiles.cgi via POST /acas/match): schedule only newly inserted rows.
        try{ if (acasPendingRows.length) _acasSchedule(acasPendingRows); }catch(_){ }

      }catch(e){
        showErrorModal('Paste import failed', String(e && e.message ? e.message : e));
      }finally{
        _rtumsClearStatus();
        try{ if (lockToken != null && window.ImportLock && typeof window.ImportLock.end === 'function') window.ImportLock.end(lockToken); }catch(_){ }
      }
    };
  }
