// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

/** Ensure the Ketcher iframe is loaded and responsive */

function ensureKetcherLoaded() {
  const frame = document.getElementById('ketcherFrame');
  // Only set src once. Using frame.src (absolute) vs relative KETCHER_URL caused unwanted reloads.
  const curAttr = frame.getAttribute('src') || '';
  if (!curAttr) {
    frame.setAttribute('src', KETCHER_URL);
    ketcherLoaded = false;
    ketcherReady  = false;
  }
  return new Promise((resolve) => {
    if (ketcherLoaded && ketcherReady) return resolve();
    const onLoad = () => { ketcherLoaded = true; maybe(); };
    const onMsg  = (ev) => {
      try {
        if (ev.origin && ev.origin !== KETCHER_ORIGIN) return;
        if (ev.source === frame.contentWindow) { ketcherReady = true; maybe(); }
      } catch (_) {}
    };
    function maybe(){ if (ketcherLoaded && ketcherReady){ cleanup(); resolve(); } }
    function cleanup(){ frame.removeEventListener('load', onLoad); window.removeEventListener('message', onMsg); }
    frame.addEventListener('load', onLoad, { once:true });
    window.addEventListener('message', onMsg);
    setTimeout(() => {
      try {
        frame.contentWindow.postMessage({ action:'ping' }, KETCHER_ORIGIN);
        frame.contentWindow.postMessage({ type:'ket:ping' }, KETCHER_ORIGIN);
      } catch (_) {}
    }, 50);
  });
}

async function ketcherSetSmiles(smiles) {
  const s = (smiles || '').trim();
  const frame = document.getElementById('ketcherFrame');

  // 1) Try direct in-frame APIs (same-origin)
  const ed = await waitForKetcherEditor();
  if (ed) {
    const tries = [
      async () => ed.setMolecule && ed.setMolecule({ struct: s, format: 'smiles' }),
      async () => ed.setMolecule && ed.setMolecule(s, { format: 'smiles' }),
      async () => ed.setMolecule && ed.setMolecule(s),               // some builds auto-detect
      async () => ed.setStruct   && ed.setStruct({ struct: s, format: 'smiles' }),
      async () => ed.setStruct   && ed.setStruct(s, 'smiles'),
      async () => ed.setStruct   && ed.setStruct(s)
    ];

    for (const fn of tries) {
      try {
        const r = await fn();
        // verify via getSmiles if present
        if (typeof ed.getSmiles === 'function') {
          const got = await ed.getSmiles();
          if (!s || (got && got.trim() === s)) return; // success
        } else {
          // If we cant verify, assume success on first non-throw
          return;
        }
      } catch (_) { /* try the next signature */ }
    }
    console.warn('Direct Ketcher API did not accept SMILES; trying postMessage (SMILES).');
  }

  // 2) PostMessage SMILES (no MOL)
  await ensureKetcherLoaded();
  const sendSmiles = () => {
    try {
      frame.contentWindow.postMessage({ type:'ket:load',        payload:{ format:'smiles', struct:s } }, KETCHER_ORIGIN);
      frame.contentWindow.postMessage({ type:'ket:load-smiles', payload:{ smiles:s } }, KETCHER_ORIGIN);
      frame.contentWindow.postMessage({ action:'set-smiles',    smiles:s }, KETCHER_ORIGIN);
    } catch (e) { /* ignore */ }
  };
  const reqSmiles = () => {
    try {
      frame.contentWindow.postMessage({ type:'ket:request-smiles' }, KETCHER_ORIGIN);
      frame.contentWindow.postMessage({ action:'get-smiles' }, KETCHER_ORIGIN);
    } catch (_) {}
  };

  const ok = await new Promise((resolve) => {
    let attempts = 0, timer = null;
    const onMsg = (ev) => {
      if (ev.origin && ev.origin !== KETCHER_ORIGIN) return;
      if (ev.source !== frame.contentWindow) return;
      const d = ev.data || {};
      const got = (d && d.type === 'ket:smiles' && d.payload && typeof d.payload.smiles === 'string')
        ? d.payload.smiles
        : (d && d.action === 'get-smiles-response' ? d.smiles : null);
      if (typeof got === 'string') {
        if (!s || got.trim() === s) cleanup(true);
        else if (++attempts <= 2) { sendSmiles(); setTimeout(reqSmiles, 150); }
        else cleanup(false);
      }
    };
    function cleanup(success){ window.removeEventListener('message', onMsg); if (timer) clearInterval(timer); resolve(success); }
    window.addEventListener('message', onMsg);
    sendSmiles(); reqSmiles();
    timer = setInterval(reqSmiles, 200);
    setTimeout(() => cleanup(false), 2000);
  });

  if (!ok) {
    console.warn('Ketcher did not confirm SMILES load; leaving fallback field populated.');
  }
}

  async function waitForKetcherEditor(maxMs = 6000) {
  const frame = document.getElementById('ketcherFrame');
  await ensureKetcherLoaded();
  const t0 = performance.now();
  return new Promise((resolve) => {
    (function tick(){
      try {
        const w = frame.contentWindow;
        // Try a few common attachment points
        const candidates = [
          w && w.ketcher,
          w && w.editor,
          w && w.Ketcher,
          w && w.KetcherEditor
        ].filter(Boolean);
        const ed = candidates.find(x =>
          x && (typeof x.getSmiles === 'function' || typeof x.setMolecule === 'function' || typeof x.setStruct === 'function')
        );
        if (ed) return resolve(ed);
      } catch(_) {}
      if (performance.now() - t0 > maxMs) return resolve(null);
      setTimeout(tick, 50);
    })();
  });
}

/**
 * Fetch current SMILES from Ketcher using postMessage with a timeout.
 */
function ketcherGetSmiles(timeoutMs = 1200) {
  return new Promise((resolve) => {
    let done = false;
    let to; // declare before cleanup to avoid TDZ
    const frame = document.getElementById('ketcherFrame');

    const finish = (s) => {
      if (!done) {
        done = true;
        cleanup();
        resolve((s || '').trim());
      }
    };

    const onMsg = (ev) => {
      if (ev.origin && ev.origin !== KETCHER_ORIGIN) return;
      if (ev.source !== frame.contentWindow) return;
      const d = ev.data || {};
      if (d && d.action === 'get-smiles-response') return finish(d.smiles || '');
      if (d && d.type === 'ket:smiles' && d.payload) return finish(d.payload.smiles || '');
    };

    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      clearTimeout(to);
    };

    window.addEventListener('message', onMsg);
    try {
      frame.contentWindow.postMessage({ action: 'get-smiles' }, KETCHER_ORIGIN);
      frame.contentWindow.postMessage({ type: 'ket:request-smiles' }, KETCHER_ORIGIN);
    } catch (e) {
      console.warn('Ketcher get-smiles postMessage failed:', e);
    }
    to = setTimeout(() => finish(''), timeoutMs);
  });
}

// Robust accessor: handle either 'pos' or 'position', number or string
function getResAt(ann, pos) {
  const arr = (ann && ann.residues) ? ann.residues : [];
  for (const r of arr) {
    const p = (typeof r.pos === 'number' || typeof r.pos === 'string') ? r.pos
            : (typeof r.position === 'number' || typeof r.position === 'string') ? r.position
            : null;
    if (p == null) continue;
    if (Number(p) === Number(pos)) return r;
  }
  // Fallback to array index when explicit position is missing
  const idx = Number(pos) - 1;
  if (idx >= 0 && idx < arr.length) return arr[idx];
  return null;
}

function labelForMode(res, mode){
  if (!res) return '';
  if (mode === 'one')   return res.one   || '';
  if (mode === 'three') return res.three || '';
  if (mode === 'mixed'){
    const one = (res.one || '');
    const hasStar  = one.endsWith('*');
    const baseOne  = hasStar ? one.slice(0, -1) : one;
    // Spec: use 1-letter unless it's exactly "X" (star ignored); then use 3-letter
    return (baseOne === 'X') ? (res.three || '') : one;
  }
  return '';
}