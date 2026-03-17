// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// ===== Error modal helpers =====
const errModal = document.getElementById('errorModal');
const errTitle = document.getElementById('errTitle');
const errText  = document.getElementById('errText');
const btnCopyErr  = document.getElementById('btnCopyErr');
const btnCloseErr = document.getElementById('btnCloseErr');

function showErrorModal(title, text) {
  errTitle.textContent = title || 'Error';
  errText.value = (typeof text === 'string') ? text : JSON.stringify(text, null, 2);
  errModal.style.display = 'flex';
  lockScroll(true);
  // auto-select start
  errText.focus();
  errText.selectionStart = 0; errText.selectionEnd = 0;
}
function hideErrorModal() {
  errModal.style.display = 'none';
  lockScroll(false);
}
btnCloseErr.onclick = hideErrorModal;
btnCopyErr.onclick = async () => {
  try { await navigator.clipboard.writeText(errText.value); }
  catch (_) {
    // fallback selection for manual copy
    errText.focus(); errText.select();
  }
};

// ===== Molecular zoom modal helpers =====
const molZoomModal = document.getElementById('molZoomModal');
const molZoomBody  = document.getElementById('molZoomBody');
const btnClosePepZoom = document.getElementById('btnClosePepZoom');
const btnEditFullFromZoom = document.getElementById('btnEditFullFromZoom');
const btnPepZoomFit = document.getElementById('btnPepZoomFit');
const btnPepZoomIn  = document.getElementById('btnPepZoomIn');
const btnPepZoomOut = document.getElementById('btnPepZoomOut');
const molZoomTitle = document.getElementById('molZoomTitle');
let molZoomRow = null;
let molZoomState = null; // { baseW, baseH, scale, manual }
  let molZoomCanvas = null; // outer content div we size
  let molZoomInner = null;  // inner svg wrapper we keep at 100%
  let _pepWheelHandler = null;
  let _pepDownHandler = null;
  let _pepMoveHandler = null;
  let _pepUpHandler = null;
  let _pepDragActive = false;
let molZoomMode = 'molecule'; // 'molecule' | 'staple'

function openMolecularZoom(row){
  try{
    molZoomMode = 'molecule';
    molZoomRow = row || null;
    molZoomBody.innerHTML = '';
    try{ if (molZoomTitle) molZoomTitle.textContent = 'Molecular Structure'; }catch(_){ }
    try{ if (btnEditFullFromZoom) btnEditFullFromZoom.textContent = 'Edit Molecule'; }catch(_){ }
    // Resolve desired zoom dimensions from CSS variables (numbers)
    let zw = 960, zh = 720;
    try{
      const cs = getComputedStyle(document.documentElement);
      const vw = parseInt(cs.getPropertyValue('--molecule-zoom-w'));
      const vh = parseInt(cs.getPropertyValue('--molecule-zoom-h'));
      if (Number.isFinite(vw) && vw > 0) zw = vw;
      if (Number.isFinite(vh) && vh > 0) zh = vh;
    }catch(_){ }

    // Cache by SMILES so the modal is a true magnifier of the same SVG.
    const key = 'base';
    row._moleculeSvgLarge = row._moleculeSvgLarge || {};
    try{
      let thumb = '';
      try{ if (typeof window.peekMoleculeSvg === 'function') thumb = window.peekMoleculeSvg(row.smiles || '') || ''; }catch(_){ }
      if (!thumb && row._structThumbSvg) thumb = row._structThumbSvg;
      if (!row._moleculeSvgLarge[key] && thumb) row._moleculeSvgLarge[key] = thumb;
    }catch(_){ }

    const renderInto = (svgStr) => {
      // Sized canvas to hold the large SVG
      const canvas = document.createElement('div');
      canvas.style.display = 'flex';
      canvas.style.alignItems = 'center';
      canvas.style.justifyContent = 'center';
      // Fill the zoom viewport; actual zoom happens via SVG viewBox
      canvas.style.width = '100%';
      canvas.style.height = '100%';

      // Use global SVG style (bonds scale with size/zoom by default).
      const inner = svgBox(svgStr);
      inner.style.width = '100%';
      inner.style.height = '100%';

      canvas.appendChild(inner);
      molZoomBody.appendChild(canvas);

      // Initialize zoom model from SVG viewBox or fallback to requested size
      molZoomCanvas = canvas; molZoomInner = inner;
      const svgEl = inner.querySelector('svg');
      let baseW = zw, baseH = zh, baseVX = 0, baseVY = 0;
      try{
        if (svgEl){
          const vb = svgEl.getAttribute('viewBox');
          if (vb){
            const parts = vb.trim().split(/\s+/);
            if (parts.length === 4){
              baseVX = parseFloat(parts[0]);
              baseVY = parseFloat(parts[1]);
              const vw = parseFloat(parts[2]);
              const vh = parseFloat(parts[3]);
              if (Number.isFinite(vw) && vw > 0) baseW = vw;
              if (Number.isFinite(vh) && vh > 0) baseH = vh;
            }
          }
          // Only honor explicit pixel dimensions if not percentage-based
          const wRaw = svgEl.getAttribute('width') || '';
          const hRaw = svgEl.getAttribute('height') || '';
          const isPct = (/%/.test(wRaw) || /%/.test(hRaw));
          if (!isPct){
            const wAttr = parseFloat(String(wRaw).replace(/[^0-9.]/g,''));
            const hAttr = parseFloat(String(hRaw).replace(/[^0-9.]/g,''));
            if (Number.isFinite(wAttr) && Number.isFinite(hAttr) && wAttr>0 && hAttr>0){ baseW = wAttr; baseH = hAttr; }
          }
        }
      }catch(_){ }
      // Initialize true-zoom state using SVG viewBox (scale 1 = full view)
      try {
        const cx = baseVX + (baseW/2);
        const cy = baseVY + (baseH/2);
        molZoomState = { baseW, baseH, baseVX, baseVY, centerX: cx, centerY: cy, scale: 1, manual: true };
      } catch(_) {
        molZoomState = { baseW, baseH, baseVX:0, baseVY:0, centerX: baseW/2, centerY: baseH/2, scale: 1, manual: true };
      }
      // Apply initial viewBox
      try{ setPepZoomScale(1); }catch(_){ }

      // Attach wheel handler for zoom
      try{
        if (_pepWheelHandler) molZoomBody.removeEventListener('wheel', _pepWheelHandler, { passive:false });
      }catch(_){ }
      _pepWheelHandler = (ev)=>{
        try{
          ev.preventDefault();
          const step = 0.2; const dir = (ev.deltaY > 0) ? -1 : 1;
          const rect = molZoomBody.getBoundingClientRect();
          // normalized pointer within canvas (0..1)
          let hx = (ev.clientX - rect.left) / Math.max(1, rect.width);
          let hy = (ev.clientY - rect.top)  / Math.max(1, rect.height);
          hx = Math.max(0, Math.min(1, hx)); hy = Math.max(0, Math.min(1, hy));
          const oldScale = molZoomState.scale || 1;
          const viewW = molZoomState.baseW / oldScale;
          const viewH = molZoomState.baseH / oldScale;
          const minX  = (molZoomState.centerX || 0) - viewW/2;
          const minY  = (molZoomState.centerY || 0) - viewH/2;
          const focusX = minX + hx * viewW;
          const focusY = minY + hy * viewH;
          const newScale = clampZoom(oldScale + dir*step);
          const newVW = molZoomState.baseW / newScale;
          const newVH = molZoomState.baseH / newScale;
          let newMinX = focusX - hx * newVW;
          let newMinY = focusY - hy * newVH;
          // Clamp within base view
          const minCenterX = molZoomState.baseVX + newVW/2;
          const maxCenterX = molZoomState.baseVX + molZoomState.baseW - newVW/2;
          const minCenterY = molZoomState.baseVY + newVH/2;
          const maxCenterY = molZoomState.baseVY + molZoomState.baseH - newVH/2;
          let newCX = newMinX + newVW/2; let newCY = newMinY + newVH/2;
          newCX = Math.max(minCenterX, Math.min(maxCenterX, newCX));
          newCY = Math.max(minCenterY, Math.min(maxCenterY, newCY));
          molZoomState.centerX = newCX; molZoomState.centerY = newCY; molZoomState.manual = true;
          setPepZoomScale(newScale);
        }catch(_){ }
      };
      try{ molZoomBody.addEventListener('wheel', _pepWheelHandler, { passive:false }); }catch(_){ molZoomBody.addEventListener('wheel', _pepWheelHandler); }
      // Drag-to-pan: mousedown starts panning, mousemove pans, mouseup ends
      try{ molZoomBody.style.cursor = 'grab'; }catch(_){ }
      try{ if (_pepDownHandler) molZoomBody.removeEventListener('mousedown', _pepDownHandler); }catch(_){ }
      _pepDownHandler = (ev)=>{
        try{
          if (ev.button !== 0) return; if (!molZoomState) return; ev.preventDefault(); _pepDragActive = true; try{ molZoomBody.style.cursor = 'grabbing'; }catch(_){ }
          const rect = molZoomBody.getBoundingClientRect();
          const start = { x: ev.clientX, y: ev.clientY, rectW: Math.max(1, rect.width), rectH: Math.max(1, rect.height), viewW: (molZoomState.baseW||1)/(molZoomState.scale||1), viewH: (molZoomState.baseH||1)/(molZoomState.scale||1), cx: molZoomState.centerX || ((molZoomState.baseVX||0)+(molZoomState.baseW||1)/2), cy: molZoomState.centerY || ((molZoomState.baseVY||0)+(molZoomState.baseH||1)/2) };
          try{ if (_pepMoveHandler) window.removeEventListener('mousemove', _pepMoveHandler); }catch(_){ }
          _pepMoveHandler = (mv)=>{ try{ if (!_pepDragActive || !molZoomState) return; mv.preventDefault(); const dx_px = mv.clientX - start.x; const dy_px = mv.clientY - start.y; const dx_svg = -(dx_px/start.rectW)*start.viewW; const dy_svg = -(dy_px/start.rectH)*start.viewH; let newCX = start.cx + dx_svg; let newCY = start.cy + dy_svg; const vw=(molZoomState.baseW||1)/(molZoomState.scale||1); const vh=(molZoomState.baseH||1)/(molZoomState.scale||1); const minCX=(molZoomState.baseVX||0)+vw/2; const maxCX=(molZoomState.baseVX||0)+(molZoomState.baseW||1)-vw/2; const minCY=(molZoomState.baseVY||0)+vh/2; const maxCY=(molZoomState.baseVY||0)+(molZoomState.baseH||1)-vh/2; newCX=Math.max(minCX, Math.min(maxCX, newCX)); newCY=Math.max(minCY, Math.min(maxCY, newCY)); molZoomState.centerX=newCX; molZoomState.centerY=newCY; setPepZoomScale(molZoomState.scale||1); }catch(_){ } };
          window.addEventListener('mousemove', _pepMoveHandler, { passive:false });
          try{ if (_pepUpHandler) window.removeEventListener('mouseup', _pepUpHandler); }catch(_){ }
          _pepUpHandler = ()=>{ _pepDragActive=false; try{ window.removeEventListener('mousemove', _pepMoveHandler); }catch(_){ } try{ window.removeEventListener('mouseup', _pepUpHandler); }catch(_){ } try{ molZoomBody.style.cursor='grab'; }catch(_){ } };
          window.addEventListener('mouseup', _pepUpHandler, { passive:true });
        }catch(_){ }
      };
      try{ molZoomBody.addEventListener('mousedown', _pepDownHandler); }catch(_){ }
    };

    // Show modal before rendering so measurements are correct
    molZoomModal.style.display = 'flex';
    lockScroll(true);

    const cached = row._moleculeSvgLarge[key];
    if (cached){
      renderInto(cached);
    } else {
      // show lightweight placeholder while fetching
      try{ molZoomBody.classList.add('loading'); }catch(_){ }
      const ph = document.createElement('span');
      ph.className = 'ellipsis';
      ph.title = 'Rendering structure...';
      molZoomBody.appendChild(ph);
      (async () => {
        try{
          const ok = await checkServer(true);
          if (!ok) return;
          const resp = await fetch(API + '/render/molecule_svg', {
            method:'POST', headers:{'Content-Type':'application/json'},
            body: JSON.stringify({ smiles: row.smiles, width: zw, height: zh, ..._svgLabelPayload() })
          });
          if (resp.ok){
            const svg = await resp.text();
            if (svg && svg.trim().startsWith('<')){ row._moleculeSvgLarge[key] = svg; }
          }
        }catch(_){ }
        try{ molZoomBody.classList.remove('loading'); }catch(_){ }
        try{ molZoomBody.innerHTML = ''; const sv = row._moleculeSvgLarge[key]; if (sv) renderInto(sv); }catch(_){ }
      })();
    }
    // modal already shown above
  }catch(_){ }
}
function closeMolecularZoom(){
  molZoomModal.style.display = 'none';
  lockScroll(false);
  try{ if (_pepWheelHandler) molZoomBody.removeEventListener('wheel', _pepWheelHandler); }catch(_){ }
  try{ if (_pepDownHandler) molZoomBody.removeEventListener('mousedown', _pepDownHandler); }catch(_){ }
  try{ if (_pepMoveHandler) window.removeEventListener('mousemove', _pepMoveHandler); }catch(_){ }
  try{ if (_pepUpHandler) window.removeEventListener('mouseup', _pepUpHandler); }catch(_){ }
  molZoomState = null; molZoomCanvas = null; molZoomInner = null; _pepWheelHandler = null;
  _pepDownHandler = null; _pepMoveHandler = null; _pepUpHandler = null; _pepDragActive = false;
  molZoomRow = null;
}
if (btnClosePepZoom) btnClosePepZoom.onclick = closeMolecularZoom;
if (molZoomModal){ molZoomModal.addEventListener('click', (e)=>{ try{ if (e.target === molZoomModal) closeMolecularZoom(); }catch(_){ } }); }

if (btnEditFullFromZoom) btnEditFullFromZoom.onclick = async ()=>{
  try{
    const row = molZoomRow;
    closeMolecularZoom();
    if (row) { await openMoleculeEditor(row); }
  }catch(_){ }
};

// Open zoom modal for a single staple (residue/staple SMILES)
function openStapleZoom(row, smiles){
  try{
    molZoomMode = 'staple';
    molZoomRow = row || null;
    molZoomBody.innerHTML = '';
    try{ if (molZoomTitle) molZoomTitle.textContent = 'Staple Structure'; }catch(_){ }
    try{ if (btnEditFullFromZoom) btnEditFullFromZoom.textContent = 'Edit Staple'; }catch(_){ }

    // Target viewing dims
    let zw = 960, zh = 720;
    try{
      const cs = getComputedStyle(document.documentElement);
      const vw = parseInt(cs.getPropertyValue('--molecule-zoom-w'));
      const vh = parseInt(cs.getPropertyValue('--molecule-zoom-h'));
      if (Number.isFinite(vw) && vw > 0) zw = vw;
      if (Number.isFinite(vh) && vh > 0) zh = vh;
    }catch(_){ }

    const key = String(smiles || '').trim();
    row._stapleSvgLarge = row._stapleSvgLarge || {};

    const renderInto = (svgStr) => {
      const canvas = document.createElement('div');
      canvas.style.display = 'flex';
      canvas.style.alignItems = 'center';
      canvas.style.justifyContent = 'center';
      canvas.style.width = '100%';
      canvas.style.height = '100%';

      // Use global SVG style (bonds scale with size/zoom by default).
      const inner = svgBox(svgStr);
      inner.style.width = '100%';
      inner.style.height = '100%';

      canvas.appendChild(inner);
      molZoomBody.appendChild(canvas);

      molZoomCanvas = canvas; molZoomInner = inner;
      const svgEl = inner.querySelector('svg');
      let baseW = zw, baseH = zh, baseVX = 0, baseVY = 0;
      try{
        if (svgEl){
          const vb = svgEl.getAttribute('viewBox');
          if (vb){ const parts = vb.trim().split(/\s+/); if (parts.length === 4){ baseVX = parseFloat(parts[0]); baseVY = parseFloat(parts[1]); const vw = parseFloat(parts[2]); const vh = parseFloat(parts[3]); if (Number.isFinite(vw) && vw>0) baseW = vw; if (Number.isFinite(vh) && vh>0) baseH = vh; } }
          const wRaw = svgEl.getAttribute('width') || '';
          const hRaw = svgEl.getAttribute('height') || '';
          const isPct = (/%/.test(wRaw) || /%/.test(hRaw));
          if (!isPct){
            const wAttr = parseFloat(String(wRaw).replace(/[^0-9.]/g,''));
            const hAttr = parseFloat(String(hRaw).replace(/[^0-9.]/g,''));
            if (Number.isFinite(wAttr) && Number.isFinite(hAttr) && wAttr>0 && hAttr>0){ baseW = wAttr; baseH = hAttr; }
          }
        }
      }catch(_){ }
      try{ const cx = baseVX + (baseW/2); const cy = baseVY + (baseH/2); molZoomState = { baseW, baseH, baseVX, baseVY, centerX: cx, centerY: cy, scale: 1, manual: true }; }catch(_){ molZoomState = { baseW, baseH, baseVX:0, baseVY:0, centerX: baseW/2, centerY: baseH/2, scale: 1, manual: true }; }
      try{ setPepZoomScale(1); }catch(_){ }

      // bind wheel
      try{ if (_pepWheelHandler) molZoomBody.removeEventListener('wheel', _pepWheelHandler, { passive:false }); }catch(_){ }
      _pepWheelHandler = (ev)=>{
        try{
          if (!ev.ctrlKey) return; ev.preventDefault();
          const step = 0.2; const dir = (ev.deltaY > 0) ? -1 : 1;
          const rect = molZoomBody.getBoundingClientRect();
          let hx = (ev.clientX - rect.left) / Math.max(1, rect.width);
          let hy = (ev.clientY - rect.top)  / Math.max(1, rect.height);
          hx = Math.max(0, Math.min(1, hx)); hy = Math.max(0, Math.min(1, hy));
          const oldScale = molZoomState.scale || 1;
          const viewW = molZoomState.baseW / oldScale; const viewH = molZoomState.baseH / oldScale;
          const minX = (molZoomState.centerX||0) - viewW/2; const minY = (molZoomState.centerY||0) - viewH/2;
          const fx = minX + hx*viewW; const fy = minY + hy*viewH;
          const newScale = clampZoom(oldScale + dir*step);
          const newVW = molZoomState.baseW / newScale; const newVH = molZoomState.baseH / newScale;
          let newMinX = fx - hx*newVW; let newMinY = fy - hy*newVH;
          const minCX = molZoomState.baseVX + newVW/2; const maxCX = molZoomState.baseVX + molZoomState.baseW - newVW/2;
          const minCY = molZoomState.baseVY + newVH/2; const maxCY = molZoomState.baseVY + molZoomState.baseH - newVH/2;
          let newCX = newMinX + newVW/2; let newCY = newMinY + newVH/2;
          newCX = Math.max(minCX, Math.min(maxCX, newCX)); newCY = Math.max(minCY, Math.min(maxCY, newCY));
          molZoomState.centerX = newCX; molZoomState.centerY = newCY; molZoomState.manual = true;
          setPepZoomScale(newScale);
        }catch(_){ }
      };
      try{ molZoomBody.addEventListener('wheel', _pepWheelHandler, { passive:false }); }catch(_){ molZoomBody.addEventListener('wheel', _pepWheelHandler); }
      // Drag-to-pan for staples
      try{ molZoomBody.style.cursor = 'grab'; }catch(_){ }
      try{ if (_pepDownHandler) molZoomBody.removeEventListener('mousedown', _pepDownHandler); }catch(_){ }
      _pepDownHandler = (ev)=>{
        try{
          if (ev.button !== 0) return; if (!molZoomState) return; ev.preventDefault(); _pepDragActive = true; try{ molZoomBody.style.cursor = 'grabbing'; }catch(_){ }
          const rect = molZoomBody.getBoundingClientRect();
          const start = { x: ev.clientX, y: ev.clientY, rectW: Math.max(1, rect.width), rectH: Math.max(1, rect.height), viewW: (molZoomState.baseW||1)/(molZoomState.scale||1), viewH: (molZoomState.baseH||1)/(molZoomState.scale||1), cx: molZoomState.centerX || ((molZoomState.baseVX||0)+(molZoomState.baseW||1)/2), cy: molZoomState.centerY || ((molZoomState.baseVY||0)+(molZoomState.baseH||1)/2) };
          try{ if (_pepMoveHandler) window.removeEventListener('mousemove', _pepMoveHandler); }catch(_){ }
          _pepMoveHandler = (mv)=>{ try{ if (!_pepDragActive || !molZoomState) return; mv.preventDefault(); const dx_px = mv.clientX - start.x; const dy_px = mv.clientY - start.y; const dx_svg = -(dx_px/start.rectW)*start.viewW; const dy_svg = -(dy_px/start.rectH)*start.viewH; let newCX = start.cx + dx_svg; let newCY = start.cy + dy_svg; const vw=(molZoomState.baseW||1)/(molZoomState.scale||1); const vh=(molZoomState.baseH||1)/(molZoomState.scale||1); const minCX=(molZoomState.baseVX||0)+vw/2; const maxCX=(molZoomState.baseVX||0)+(molZoomState.baseW||1)-vw/2; const minCY=(molZoomState.baseVY||0)+vh/2; const maxCY=(molZoomState.baseVY||0)+(molZoomState.baseH||1)-vh/2; newCX=Math.max(minCX, Math.min(maxCX, newCX)); newCY=Math.max(minCY, Math.min(maxCY, newCY)); molZoomState.centerX=newCX; molZoomState.centerY=newCY; setPepZoomScale(molZoomState.scale||1); }catch(_){ } };
          window.addEventListener('mousemove', _pepMoveHandler, { passive:false });
          try{ if (_pepUpHandler) window.removeEventListener('mouseup', _pepUpHandler); }catch(_){ }
          _pepUpHandler = ()=>{ _pepDragActive=false; try{ window.removeEventListener('mousemove', _pepMoveHandler); }catch(_){ } try{ window.removeEventListener('mouseup', _pepUpHandler); }catch(_){ } try{ molZoomBody.style.cursor='grab'; }catch(_){ } };
          window.addEventListener('mouseup', _pepUpHandler, { passive:true });
        }catch(_){ }
      };
      try{ molZoomBody.addEventListener('mousedown', _pepDownHandler); }catch(_){ }
    };

    molZoomModal.style.display = 'flex';
    lockScroll(true);

    const cached = row._stapleSvgLarge[key];
    if (cached){
      renderInto(cached);
    } else {
      try{ molZoomBody.classList.add('loading'); }catch(_){ }
      const ph = document.createElement('span');
      ph.className = 'ellipsis';
      ph.title = 'Rendering structure...';
      molZoomBody.appendChild(ph);
      (async()=>{
        try{
          const ok = await checkServer(true); if (!ok) return;
          const resp = await fetch(API + '/render/residue_svg', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ smiles, ..._svgLabelPayload() }) });
          if (resp.ok){
            const svg = await resp.text();
            if (svg && svg.trim().startsWith('<')){ row._stapleSvgLarge[key] = svg; }
          }
        }catch(_){ }
        try{ molZoomBody.classList.remove('loading'); }catch(_){ }
        try{ molZoomBody.innerHTML=''; const sv=row._stapleSvgLarge[key]; if (sv) renderInto(sv); }catch(_){ }
      })();
    }
  }catch(_){ }
}

function clampZoom(s){
  const MIN = 0.2, MAX = 8.0;
  if (!Number.isFinite(s)) s = 1;
  return Math.min(MAX, Math.max(MIN, s));
}

function setPepZoomScale(s){
  if (!molZoomState || !molZoomInner) return;
  molZoomState.scale = clampZoom(s);
  molZoomState.manual = true;
  const svg = molZoomInner.querySelector('svg');
  if (!svg) return;
  const baseW = molZoomState.baseW || 1, baseH = molZoomState.baseH || 1;
  const baseVX = molZoomState.baseVX || 0, baseVY = molZoomState.baseVY || 0;
  const vw = baseW / molZoomState.scale;
  const vh = baseH / molZoomState.scale;
  // Clamp center within base bounds
  let cx = (molZoomState.centerX != null) ? molZoomState.centerX : (baseVX + baseW/2);
  let cy = (molZoomState.centerY != null) ? molZoomState.centerY : (baseVY + baseH/2);
  const minCX = baseVX + vw/2, maxCX = baseVX + baseW - vw/2;
  const minCY = baseVY + vh/2, maxCY = baseVY + baseH - vh/2;
  cx = Math.max(minCX, Math.min(maxCX, cx));
  cy = Math.max(minCY, Math.min(maxCY, cy));
  molZoomState.centerX = cx; molZoomState.centerY = cy;
  const minX = cx - vw/2, minY = cy - vh/2;
  try{ svg.setAttribute('viewBox', `${minX} ${minY} ${vw} ${vh}`); }catch(_){ }
}

function applyPepZoomFit(){
  if (!molZoomState) return;
  molZoomState.manual = false;
  // Reset to full view centered
  const baseVX = molZoomState.baseVX || 0, baseVY = molZoomState.baseVY || 0;
  const baseW = molZoomState.baseW || 1, baseH = molZoomState.baseH || 1;
  molZoomState.centerX = baseVX + baseW/2;
  molZoomState.centerY = baseVY + baseH/2;
  setPepZoomScale(1);
}

function molZoomIn(){ setPepZoomScale((molZoomState?.scale || 1) + 0.2); }
function molZoomOut(){ setPepZoomScale((molZoomState?.scale || 1) - 0.2); }

if (btnPepZoomFit) btnPepZoomFit.onclick = ()=>{ try{ applyPepZoomFit(); }catch(_){ } };
if (btnPepZoomIn)  btnPepZoomIn.onclick  = ()=>{ try{ molZoomIn(); }catch(_){ } };
if (btnPepZoomOut) btnPepZoomOut.onclick = ()=>{ try{ molZoomOut(); }catch(_){ } };

// Refit or preserve zoom on window resize
try{
  window.addEventListener('resize', ()=>{
    try{
      if (!molZoomState) return;
      if (molZoomState.manual) {
        // preserve scale but re-apply size to match possibly new base rect
        setPepZoomScale(molZoomState.scale);
      } else {
        applyPepZoomFit();
      }
    }catch(_){ }
  }, { passive:true });
}catch(_){ }

// ----- Context menu (right-click) -----
const ctxMenu = document.getElementById('ctxMenu');
const ctxEdit = document.getElementById('ctxEdit');
let ctxTarget = null; // { row, pos, smiles }

function mdSyncMenuLastVisible(menuEl){
  if (!menuEl) return;
  try{
    const items = Array.from(menuEl.children || []).filter(el => el && el.matches && el.matches('button, .md-menu-row'));
    for (const el of items) {
      try{ el.classList.remove('md-menu-item-last'); }catch(_){ }
    }
    let last = null;
    for (const el of items) {
      try{
        if (el.hidden) continue;
        const disp = (el.style && typeof el.style.display === 'string') ? el.style.display.trim().toLowerCase() : '';
        const vis = (el.style && typeof el.style.visibility === 'string') ? el.style.visibility.trim().toLowerCase() : '';
        if (disp === 'none') continue;
        if (vis === 'hidden') continue;
        last = el;
      }catch(_){ }
    }
    if (last) last.classList.add('md-menu-item-last');
  }catch(_){ }
}

function showCtxMenu(x, y, payload){
  // Hide any other open menus/popovers first
  try{ hideAllMenus && hideAllMenus(); }catch(_){ }
  ctxTarget = payload || {};
  // Toggle entries depending on payload kind
  try{
    const btnRes = document.getElementById('ctxEdit');
    const btnPep = document.getElementById('ctxEditFull');
    const btnStaple = document.getElementById('ctxEditStaple');
    const btnAnalogs = document.getElementById('ctxFindAnalogs');
    const isResidue = (typeof ctxTarget.pos !== 'undefined');
    const isStaple = (typeof ctxTarget.stapleIdx !== 'undefined');
    const isPeptide = (!isResidue && !isStaple);
    // stapled residue? (starred)
    let starred = false;
    if (isResidue){
      try{
        const ann = ctxTarget.row && ctxTarget.row.ann; const res = ann ? getResAt(ann, ctxTarget.pos) : null;
        starred = !!(res && isStarred(res));
      }catch(_){ starred = false; }
    }
    if (btnRes) btnRes.style.display = isResidue ? 'block' : 'none';
    if (btnPep) btnPep.style.display = isPeptide ? 'block' : 'none';
    if (btnAnalogs) btnAnalogs.style.display = (isResidue && !starred) ? 'block' : 'none';
    if (btnStaple) btnStaple.style.display = isStaple ? 'block' : 'none';
  }catch(_){ }

  try{ mdSyncMenuLastVisible(ctxMenu); }catch(_){ }

  // Show hidden to measure sizes, then keep menu on-screen
  const pad = 6;
  const vw = window.innerWidth, vh = window.innerHeight;
  // Prepare for measurement
  ctxMenu.style.visibility = 'hidden';
  ctxMenu.style.display = 'block';
  // Measure after toggles are applied
  let W = ctxMenu.offsetWidth || 0;
  let H = ctxMenu.offsetHeight || 0;
  if (W < 120) W = 120;   // sensible minimums
  if (H < 40)  H = 40;
  const left = Math.min(x, vw - W - pad);
  const top  = Math.min(y, vh - H - pad);
  ctxMenu.style.left = left + 'px';
  ctxMenu.style.top  = top  + 'px';
  ctxMenu.style.visibility = 'visible';
}
function hideCtxMenu(){
  ctxMenu.style.display = 'none';
  ctxTarget = null;
}
ctxEdit.onclick = ()=>{
  if (ctxTarget){
    try{
      const ann = ctxTarget.row && ctxTarget.row.ann;
      const pos = ctxTarget.pos;
      const res = ann ? getResAt(ann, pos) : null;
      const starred = !!(res && isStarred(res));
      if (starred) {
        if (ctxTarget.row) openMoleculeEditor(ctxTarget.row);
      } else {
        openResidueEditor(ctxTarget.row, ctxTarget.pos, ctxTarget.smiles || "");
      }
    }catch(_){ openResidueEditor(ctxTarget.row, ctxTarget.pos, ctxTarget.smiles || ""); }
  }
  hideCtxMenu();
};
const ctxEditFull = document.getElementById('ctxEditFull');
if (ctxEditFull) ctxEditFull.onclick = async ()=>{
  try{
    if (ctxTarget && ctxTarget.row){ await openMoleculeEditor(ctxTarget.row); }
  }catch(_){ }
  hideCtxMenu();
};
const ctxEditStaple = document.getElementById('ctxEditStaple');
if (ctxEditStaple) ctxEditStaple.onclick = async ()=>{
  try{
    if (ctxTarget && ctxTarget.row){ await openMoleculeEditor(ctxTarget.row); }
  }catch(_){ }
  hideCtxMenu();
};
document.addEventListener('click', (e)=>{
  if (ctxMenu.style.display === 'block' && !ctxMenu.contains(e.target)) hideCtxMenu();
});
document.addEventListener('keydown', (e)=>{
  if(e.key==='Escape') hideCtxMenu();
});

const ctxFindAnalogs = document.getElementById('ctxFindAnalogs');

// Keep track of which residue was right-clicked (row, pos, smiles)
let analogsCtx = null;
let analogsMode = 'analogs'; // 'analogs' | 'library'
// Cache the last full-library result to avoid refetching on toggle
let analogsLibraryCache = null;           // { total:number, pageData:[rows...] }
let analogsLibraryCacheKey = '';          // key = analogsCtx.smiles
let analogsHideOriginal = false;          // whether to hide the pinned original row
// Render epoch to coalesce chunked builds and prevent interleaving
let _analogsRenderToken = 0;

ctxFindAnalogs.onclick = async () => {
  if (!ctxTarget) return;
  analogsCtx = { row: ctxTarget.row, pos: ctxTarget.pos, smiles: (ctxTarget.smiles || '').trim() };
  hideCtxMenu();
  openAnalogsModal(analogsCtx);
};

// ===== Row context menu (leftmost checkbox column) =====
const rowMenuEl = document.getElementById('rowMenu');
const rowMenuBtnFreeze = document.getElementById('rowFreeze');
const rowMenuBtnUnfreeze = document.getElementById('rowUnfreeze');
const rowMenuBtnDelete = document.getElementById('rowDelete');
let rowMenuCtx = null; // clicked row

function setBtnDisabled(btn, disabled, title){
  if (!btn) return;
  btn.disabled = !!disabled;
  if (disabled) btn.title = title || 'Requires this row to be checked';
  else btn.removeAttribute('title');
}

function openRowMenu(x, y, row){
  try{
    if (window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive()){
      try{ window.showInfoToast('Import in progress. Please wait until it finishes.'); }catch(_){ }
      return;
    }
  }catch(_){ }
  try{ hideAllMenus && hideAllMenus(); }catch(_){ }
  rowMenuCtx = row || null;

  // Default visibility
  rowMenuBtnFreeze.style.display = 'block';
  rowMenuBtnUnfreeze.style.display = 'none';
  rowMenuBtnDelete.style.display = 'block';

  const clickedIsChecked = !!(row && row._sel);
  const isFrozen = !!(row && row._frozen);

  // Freeze / Unfreeze toggle according to clicked row state
  if (isFrozen){
    rowMenuBtnFreeze.style.display = 'none';
    rowMenuBtnUnfreeze.style.display = 'block';
  } else {
    rowMenuBtnFreeze.style.display = 'block';
    rowMenuBtnUnfreeze.style.display = 'none';
  }

  // Enablement rules
  setBtnDisabled(rowMenuBtnFreeze, !clickedIsChecked, 'Requires this row to be checked');
  setBtnDisabled(rowMenuBtnUnfreeze, !clickedIsChecked, 'Requires this row to be checked');
  setBtnDisabled(rowMenuBtnDelete, !clickedIsChecked, 'Requires this row to be checked');

  try{ mdSyncMenuLastVisible(rowMenuEl); }catch(_){ }

  // Keep menu on-screen using measured size
  const pad = 6, vw = window.innerWidth, vh = window.innerHeight;
  rowMenuEl.style.visibility = 'hidden';
  rowMenuEl.style.display = 'block';
  let W = rowMenuEl.offsetWidth || 0;
  let H = rowMenuEl.offsetHeight || 0;
  if (W < 140) W = 140; if (H < 44) H = 44;
  rowMenuEl.style.left = Math.min(x, vw - W - pad) + 'px';
  rowMenuEl.style.top  = Math.min(y, vh - H - pad) + 'px';
  rowMenuEl.style.visibility = 'visible';
  try{ rowMenuBtnAddRows && rowMenuBtnAddRows.focus(); }catch(_){ }
}
function closeRowMenu(){ rowMenuEl.style.display = 'none'; rowMenuCtx = null; }
document.addEventListener('click', (e)=>{
  if (rowMenuEl.style.display==='block' && !rowMenuEl.contains(e.target)) closeRowMenu();
});

rowMenuBtnFreeze.onclick = () => { closeRowMenu(); freezeChecked(); };
rowMenuBtnUnfreeze.onclick = () => { closeRowMenu(); unfreezeChecked(); };
rowMenuBtnDelete.onclick = () => {
  const count = state.rows.filter(r => r._sel).length;
  if (!count){ try{ showInfoToast('Select one or more rows first.'); }catch(_){ } return; }
  const ok = confirm(`Delete ${count} selected rows?`);
  if (!ok) { closeRowMenu(); return; }
  const kept = [];
  for (let i = 0; i < state.rows.length; i++){
    const r = state.rows[i];
    if (!r || !r._sel) kept.push(r);
  }
  state.rows.length = 0;
  for (let i = 0; i < kept.length; i++){
    state.rows.push(kept[i]);
  }
  bumpRowsEpoch();
  closeRowMenu();
  render();
  try{ if (window.MD_PD_COMPARE && typeof window.MD_PD_COMPARE.sync === 'function') window.MD_PD_COMPARE.sync(); }catch(_){ }
};

function freezeChecked(){
  const selected = (Array.isArray(state.rows) ? state.rows : []).filter(r => r && r._sel);
  if (!selected.length){ try{ showInfoToast('Select one or more rows first.'); }catch(_){ } return; }
  selected.forEach(r => { r._frozen = true; r._sel = false; });
  state.masterOn = false;
  render();
  _mdMarkDirtyActiveTab();
}
function unfreezeChecked(){
  const selected = (Array.isArray(state.rows) ? state.rows : []).filter(r => r && r._sel);
  if (!selected.length){ try{ showInfoToast('Select one or more rows first.'); }catch(_){ } return; }
  selected.forEach(r => {
    if (r._compareRef) r._frozen = true; else r._frozen = false;
    r._sel = false;
  });
  state.masterOn = false;
  render();
  _mdMarkDirtyActiveTab();
}

function clearComparisonOnRow(row){
  if (row && row._compareRef){
    const wasFrozen = !!row._compareWasFrozen;
    if (!wasFrozen) row._frozen = false;
    delete row._compareRef;
    delete row._compareWasFrozen;
    try{ row._sel = false; }catch(_){ }
    state.masterOn = false;
    render();
    try{ if (window.MD_PD_COMPARE && typeof window.MD_PD_COMPARE.sync === 'function') window.MD_PD_COMPARE.sync(); }catch(_){ }
    _mdMarkDirtyActiveTab();
  }
}


// Filters UI elements
const analogsFiltersBar = document.getElementById('analogsFiltersBar');
const btnClearAllFilters = document.getElementById('btnClearAllFilters');

// Header context menu + slider popover
const hdrMenuEl = document.getElementById('analogsHdrMenu');
const hdrMenuRangeBtn = document.getElementById('hdrMenuRange');
const hdrMenuSubBtn = document.getElementById('hdrMenuSubstructure');

const rgEl     = document.getElementById('rangePopover');
const rgTitle  = document.getElementById('rgTitle');
const rgMin    = document.getElementById('rgMin');
const rgMax    = document.getElementById('rgMax');
const rgMinBox = document.getElementById('rgMinBox');
const rgMaxBox = document.getElementById('rgMaxBox');
const rgClear  = document.getElementById('rgClear');
const rgApply  = document.getElementById('rgApply');

const rgReset  = document.getElementById('rgReset');
const rgModeRegular  = document.getElementById('rgModeRegular');
const rgModeInverted = document.getElementById('rgModeInverted');
const rgStateActive  = document.getElementById('rgStateActive');
const rgStateInactive = document.getElementById('rgStateInactive');

function loadAnalogsFilters(){
  // No persistence: start with empty filters each session/modal open
  analogsFilters = {};
}
function saveAnalogsFilters(){
  // No-op: persistence removed by request
}

function fmtVal(key, v){
  if (v == null || v === '') return '';
  const d = (FILTER_CFG[key]?.decimals ?? 2);
  return Number(v).toFixed(d);
}

function formatApiErrorPayload(prefix, j, fallbackText) {
  // Prefer rich JSON from server
  if (j && (j.error || j.trace || j.context || j.stage)) {
    return [
      (prefix || 'API error'),
      j.error ? `\nError: ${j.error}` : '',
      j.stage ? `\nStage: ${j.stage}` : '',
      j.context ? `\nContext: ${JSON.stringify(j.context, null, 2)}` : '',
      j.trace ? `\nTrace:\n${Array.isArray(j.trace) ? j.trace.join('\n') : j.trace}` : '',
    ].join('');
  }
  // Otherwise show raw text (if any)
  if (fallbackText) return `${prefix || 'API error'}\n${fallbackText}`;
  return prefix || 'API error';
}

function updateFilterChips(){
  function isActiveFilter(f){
    if (!f || f.min == null || f.max == null) return false;
    if (Object.prototype.hasOwnProperty.call(f, 'active')) return !!f.active;
    return true; // legacy filters default to active
  }

  const activeKeys = Object.keys(analogsFilters || {}).filter(k => isActiveFilter(analogsFilters[k]));
  analogsFiltersBar.style.display = activeKeys.length ? 'flex' : 'none';
  // remove old chips
  Array.from(analogsFiltersBar.querySelectorAll('.filter-chip')).forEach(el => el.remove());
  // add chips
  activeKeys.forEach(k => {
    const chip = document.createElement('span');
    chip.className = 'filter-chip';
    chip.dataset.key = k; // NEW
    const cfg = FILTER_CFG[k] || {};
    const f0 = analogsFilters[k] || {};
    const lo = Math.min(Number(f0.min), Number(f0.max));
    const hi = Math.max(Number(f0.min), Number(f0.max));
    const dash = '\u2013';
    const base = (cfg.title || k);
    const inverted = !!f0.inverted;
    const label = inverted
      ? `${base} outside ${fmtVal(k, lo)}${dash}${fmtVal(k, hi)}`
      : `${base} ${fmtVal(k, lo)}${dash}${fmtVal(k, hi)}`;
    chip.append(document.createTextNode(label));
    const x = document.createElement('button');
    x.textContent = 'x';
    x.title = 'Clear ' + (cfg.title || k);
    x.onclick = (ev) => {
      ev.stopPropagation(); // NEW: don't trigger chip click
      delete analogsFilters[k];
      saveAnalogsFilters();
      updateFilterChips();
      renderAnalogsBody();
    };
    chip.append(x);

    // NEW: click chip (not the X) to edit range in-place
    chip.addEventListener('click', () => {
      const rect = chip.getBoundingClientRect();
      openRangePopover(k, rect.left + rect.width/2, rect.bottom + 6);
    });

    analogsFiltersBar.insertBefore(chip, btnClearAllFilters);

  });

  // Substructure chip (ephemeral; no SMILES shown)
  if (analogsSubstructureActive) {
    analogsFiltersBar.style.display = 'flex';
    const chip = document.createElement('span');
    chip.className = 'filter-chip';
    chip.dataset.key = 'substructure';
    chip.append(document.createTextNode('Substructure filter'));
    const x = document.createElement('button');
    x.textContent = 'x';
    x.title = 'Clear substructure filter';
    x.onclick = (ev) => { ev.stopPropagation(); clearSubstructureFilter(); };
    chip.append(x);
    analogsFiltersBar.insertBefore(chip, btnClearAllFilters);
  }
}
btnClearAllFilters.onclick = () => {
  const hadSub = analogsSubstructureActive;
  analogsFilters = {};
  analogsSubstructureActive = false;
  analogsSubstructureSmiles = '';
  saveAnalogsFilters();
  updateFilterChips();
  renderAnalogsBody(); // filtering comes in Chunk 3
  try{ const btn = document.getElementById('btnAnalogsToggle'); if (btn){ btn.disabled = false; btn.removeAttribute('title'); } }catch(_){ }
  if (hadSub) { try{ fetchAnalogsPage(1); }catch(_){ } }
};

// ===== Column header: Data view mode submenus (numeric assay columns) =====
const btnColDataView = document.getElementById('btnColDataView');
const colHdrDataViewMenu = document.getElementById('colHdrDataViewMenu');
const colHdrDataViewExtMenu = document.getElementById('colHdrDataViewExtMenu');
const dvAvgDpInp = document.getElementById('dvAvgDp');
const dvSdDpInp = document.getElementById('dvSdDp');
const dvAvgKindBtn = document.getElementById('dvAvgKindBtn');
const dvSdKindBtn = document.getElementById('dvSdKindBtn');
const dvReportLabel = document.getElementById('dvReportLabel');
const dvExtBadge = document.getElementById('dvExtBadge');
const dvExtDefaultBtn = document.getElementById('dvExtDefaultBtn');
const dvExtCustomInp = document.getElementById('dvExtCustom');

function _hideColHdrSubmenus(){
  try{ if (colHdrDataViewMenu) colHdrDataViewMenu.style.display = 'none'; }catch(_){ }
  try{ if (colHdrDataViewExtMenu) colHdrDataViewExtMenu.style.display = 'none'; }catch(_){ }
}

function _inHdrMenus(target){
  try{
    if (colHdrMenu && colHdrMenu.contains(target)) return true;
    if (colHdrDataViewMenu && colHdrDataViewMenu.contains(target)) return true;
    if (colHdrDataViewExtMenu && colHdrDataViewExtMenu.contains(target)) return true;
  }catch(_){ }
  return false;
}

function _placeSubmenu(menuEl, anchorRect){
  if (!menuEl || !anchorRect) return;
  const pad = 6;
  const vw = window.innerWidth || 0;
  const vh = window.innerHeight || 0;
  try{
    menuEl.style.visibility = 'hidden';
    menuEl.style.display = 'block';
    const W = menuEl.offsetWidth || 220;
    const H = menuEl.offsetHeight || 120;

    let left = (anchorRect.right || 0) + 6;
    if (left + W + pad > vw){
      left = Math.max(pad, (anchorRect.left || 0) - W - 6);
    }

    let top = (anchorRect.top || 0);
    if (top + H + pad > vh){
      top = Math.max(pad, vh - H - pad);
    }

    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top  = `${Math.round(top)}px`;
    menuEl.style.visibility = 'visible';
  }catch(_){
    try{ menuEl.style.visibility = 'visible'; }catch(__){ }
  }
}

function _assayColSummary(colKey){
  try{
    if (window.AssayData && typeof window.AssayData.getColumnSummary === 'function'){
      return window.AssayData.getColumnSummary(colKey);
    }
  }catch(_){ }
  return { hasNumeric:false, unitsHint:'', specKey:'' };
}

function _assayColView(colKey){
  try{
    if (window.AssayData && typeof window.AssayData.getColumnView === 'function'){
      return window.AssayData.getColumnView(colKey);
    }
  }catch(_){ }
  return null;
}

function _refreshDataViewMenus(){
  const st = _assayColView(hdrCtxKey) || { mode:'unagg', avgDp:3, sdDp:3, avgKind:'arith', sdKind:'arith', extMode:'default', extCustom:'' };
  const avgKind = (st && st.avgKind != null) ? String(st.avgKind) : 'arith';
  const sdKind = (st && st.sdKind != null) ? String(st.sdKind) : 'arith';
  const kindMatch = (avgKind === sdKind);
  try{
    const a = Math.max(0, Math.min(9, Math.floor(Number(st.avgDp ?? 3))));
    const s = Math.max(0, Math.min(9, Math.floor(Number(st.sdDp ?? 3))));
    const setDp = (inp, n) => {
      if (!inp) return;
      try{ if (document.activeElement === inp) return; }catch(_){ }
      inp.value = String(n);
      try{ inp.dataset.prev = String(n); }catch(_){ }
    };
    setDp(dvAvgDpInp, a);
    setDp(dvSdDpInp, s);
    if (dvExtCustomInp){
      try{
        if (document.activeElement !== dvExtCustomInp) dvExtCustomInp.value = String(st.extCustom ?? '');
      }catch(_){
        try{ dvExtCustomInp.value = String(st.extCustom ?? ''); }catch(__){ }
      }
    }
  }catch(_){ }

  // Avg/SD kind toggle badges
  try{
    const fmt = (k) => (String(k || '').toLowerCase() === 'geo') ? 'Geometric' : 'Arithmetic';
    if (dvAvgKindBtn){
      const main = dvAvgKindBtn.querySelector ? dvAvgKindBtn.querySelector('.md-dv-kind-main') : null;
      if (main) main.textContent = fmt(avgKind);
      else dvAvgKindBtn.textContent = fmt(avgKind);
    }
    if (dvSdKindBtn){
      const main = dvSdKindBtn.querySelector ? dvSdKindBtn.querySelector('.md-dv-kind-main') : null;
      if (main) main.textContent = fmt(sdKind);
      else dvSdKindBtn.textContent = fmt(sdKind);
    }
  }catch(_){ }

  // Report row label + enabled state (report requires Avg/SD kinds to match).
  try{
    const reportRow = (colHdrDataViewMenu && colHdrDataViewMenu.querySelector)
      ? colHdrDataViewMenu.querySelector('[data-dv-mode="report"]')
      : null;
	    if (reportRow){
	      reportRow.classList.toggle('md-dv-disabled', !kindMatch);
	      try{ reportRow.setAttribute('aria-disabled', kindMatch ? 'false' : 'true'); }catch(_){ }
	    }
	    if (dvReportLabel){
	      const isGeo = (String(avgKind || '').toLowerCase() === 'geo') && kindMatch;
	      dvReportLabel.textContent = isGeo ? 'reporting format | GM ×/÷ GSD ' : 'reporting format | average ± sd ';
	    }
  }catch(_){ }

  try{
    if (colHdrDataViewMenu){
      colHdrDataViewMenu.querySelectorAll('[data-dv-mode]').forEach(el => {
        try{
          const m = String(el.getAttribute('data-dv-mode') || '');
          el.classList.toggle('active', m === String(st.mode || 'unagg'));
        }catch(_){ }
      });
    }
  }catch(_){ }

  try{
    if (colHdrDataViewExtMenu){
      colHdrDataViewExtMenu.querySelectorAll('[data-ext-mode]').forEach(el => {
        try{
          const m = String(el.getAttribute('data-ext-mode') || '');
          el.classList.toggle('active', m === String(st.extMode || 'default'));
        }catch(_){ }
      });
    }
  }catch(_){ }

  // Update default-units label hint (best-effort).
  try{
    const sum = _assayColSummary(hdrCtxKey) || {};
    const u = (sum && sum.unitsHint != null) ? String(sum.unitsHint).trim() : '';
    if (dvExtDefaultBtn){
      dvExtDefaultBtn.textContent = u ? `default (${u})` : 'default (uM, min, %, etc.)';
    }
  }catch(_){ }
}

function _setAssayViewPatch(patch){
  try{
    if (!hdrCtxKey) return;
    if (window.AssayData && typeof window.AssayData.setColumnView === 'function'){
      window.AssayData.setColumnView(hdrCtxKey, patch || {});
    }
  }catch(_){ }
  try{ _refreshDataViewMenus(); }catch(_){ }
}

function _openDataViewMenu(){
  if (!btnColDataView || !colHdrDataViewMenu) return;
  try{
    const rect = btnColDataView.getBoundingClientRect();
    _refreshDataViewMenus();
    _placeSubmenu(colHdrDataViewMenu, rect);
    try{ if (colHdrDataViewExtMenu) colHdrDataViewExtMenu.style.display = 'none'; }catch(_){ }
  }catch(_){ }
}

function _openExtMenu(anchorEl){
  if (!anchorEl || !colHdrDataViewExtMenu) return;
  try{
    // Anchor to the full "reporting format" row to keep submenu rows aligned.
    const anchor = (anchorEl.closest && anchorEl.closest('[data-dv-mode="report"]')) ? anchorEl.closest('[data-dv-mode="report"]') : anchorEl;
    const rect = anchor.getBoundingClientRect();
    _refreshDataViewMenus();
    _placeSubmenu(colHdrDataViewExtMenu, rect);
  }catch(_){ }
}

// Menu event wiring (delegated)
try{
  if (btnColDataView){
    btnColDataView.addEventListener('click', (ev) => {
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(_){ }
      if (!colHdrDataViewMenu) return;
      const on = (colHdrDataViewMenu.style.display === 'block');
      if (on) { _hideColHdrSubmenus(); return; }
      _openDataViewMenu();
    });
  }
}catch(_){ }

	try{
	  if (colHdrDataViewMenu){
	    colHdrDataViewMenu.addEventListener('mousedown', (ev) => { try{ ev.stopPropagation(); }catch(_){ } });
	    colHdrDataViewMenu.addEventListener('click', (ev) => {
	      try{ ev.stopPropagation(); }catch(_){ }
	      const t = ev && ev.target;
	      if (!t) return;
	      // Avg/SD kind toggles (do NOT change the view mode row).
	      try{
	        if (dvAvgKindBtn && (t === dvAvgKindBtn || (t.closest && t.closest('#dvAvgKindBtn')))){
	          const st = _assayColView(hdrCtxKey) || {};
	          const cur = String(st.avgKind || 'arith').toLowerCase();
	          const next = (cur === 'geo') ? 'arith' : 'geo';
	          _setAssayViewPatch({ avg_kind: next });
	          return;
	        }
	        if (dvSdKindBtn && (t === dvSdKindBtn || (t.closest && t.closest('#dvSdKindBtn')))){
	          const st = _assayColView(hdrCtxKey) || {};
	          const cur = String(st.sdKind || 'arith').toLowerCase();
	          const next = (cur === 'geo') ? 'arith' : 'geo';
	          _setAssayViewPatch({ sd_kind: next });
	          return;
	        }
	      }catch(_){ }
	      // EXT badge opens the 3rd submenu.
	      if (dvExtBadge && (t === dvExtBadge || (t.closest && t.closest('#dvExtBadge')))){
	        try{ ev.preventDefault(); }catch(_){ }
	        _openExtMenu(dvExtBadge);
	        return;
	      }
	      const el = (t.closest && t.closest('[data-dv-mode]')) ? t.closest('[data-dv-mode]') : null;
	      if (!el) return;
	      const mode = String(el.getAttribute('data-dv-mode') || '').trim();
	      if (!mode) return;
	      // Disallow report until Avg/SD kinds match.
	      if (mode === 'report'){
	        try{
	          const st = _assayColView(hdrCtxKey) || {};
	          const avgKind = String(st.avgKind || 'arith');
	          const sdKind = String(st.sdKind || 'arith');
	          if (String(avgKind).toLowerCase() !== String(sdKind).toLowerCase()){
	            return;
	          }
	        }catch(_){ }
	      }
	      _setAssayViewPatch({ mode });
      // Lot view needs lot layout; prefetch when selected.
      if (mode === 'lot'){
        try{
          if (window.WellData && typeof window.WellData.ensureLotLayoutForRows === 'function'){
            window.WellData.ensureLotLayoutForRows((state.rows || []).slice());
          }
        }catch(_){ }
      }
    });
  }
}catch(_){ }

		// Decimal places: type 0–9 and apply on Enter or blur; invalid reverts.
		function _clampDpInt(n){
		  const i = Number.parseInt(String(n), 10);
		  if (!Number.isFinite(i)) return null;
		  return Math.max(0, Math.min(9, i));
		}
		function _dpField(which){
		  const inp = (which === 'sd') ? dvSdDpInp : dvAvgDpInp;
		  const viewKey = (which === 'sd') ? 'sdDp' : 'avgDp';
		  const patchKey = (which === 'sd') ? 'sd_dp' : 'avg_dp';
		  return { inp, viewKey, patchKey };
		}
		function _primeDpField(which){
		  try{
		    if (!hdrCtxKey) return;
		    const f = _dpField(which);
		    if (!f.inp) return;
		    const st = _assayColView(hdrCtxKey) || { avgDp:3, sdDp:3 };
		    const cur = Math.max(0, Math.min(9, Math.floor(Number(st[f.viewKey] ?? 3))));
		    f.inp.value = String(cur);
		    try{ f.inp.dataset.prev = String(cur); }catch(_){ }
		    try{ setTimeout(() => { try{ f.inp && f.inp.select && f.inp.select(); }catch(_){ } }, 0); }catch(_){ }
		  }catch(_){ }
		}
		function _applyDpField(which){
		  try{
		    if (!hdrCtxKey) return;
		    const f = _dpField(which);
		    if (!f.inp) return;
		    const raw = String(f.inp.value ?? '').trim();
		    const prev = _clampDpInt((f.inp.dataset && f.inp.dataset.prev != null) ? f.inp.dataset.prev : '');
		    const st = _assayColView(hdrCtxKey) || { avgDp:3, sdDp:3 };
		    const cur = Math.max(0, Math.min(9, Math.floor(Number(st[f.viewKey] ?? 3))));
		    const prevEff = (prev != null) ? prev : cur;
		    let next = null;
		    if (raw !== ''){
		      const parsed = Number.parseInt(raw, 10);
		      if (Number.isFinite(parsed)) next = Math.max(0, Math.min(9, parsed));
		    }
		    if (next == null){
		      f.inp.value = String(prevEff);
		      try{ f.inp.dataset.prev = String(prevEff); }catch(_){ }
		      if (prevEff !== cur){
		        const p = {}; p[f.patchKey] = prevEff;
		        _setAssayViewPatch(p);
		      }
		      return;
		    }
		    f.inp.value = String(next);
		    try{ f.inp.dataset.prev = String(next); }catch(_){ }
		    if (next !== cur){
		      const p = {}; p[f.patchKey] = next;
		      _setAssayViewPatch(p);
		    } else {
		      try{ _refreshDataViewMenus(); }catch(_){ }
		    }
		  }catch(_){ }
		}
		function _bindDpField(which){
		  const f = _dpField(which);
		  if (!f.inp) return;
		  // Prevent clicks inside the input from toggling the row's view mode.
		  f.inp.addEventListener('mousedown', (ev)=>{ try{ ev.stopPropagation(); }catch(_){ } });
		  f.inp.addEventListener('click', (ev)=>{ try{ ev.stopPropagation(); }catch(_){ } });
		  f.inp.addEventListener('focus', ()=>{ _primeDpField(which); });
		  f.inp.addEventListener('blur',  ()=>{ _applyDpField(which); });
		  f.inp.addEventListener('keydown', (e)=>{
		    if (!e || e.key !== 'Enter') return;
		    try{ e.preventDefault(); e.stopPropagation(); }catch(_){ }
		    _applyDpField(which);
		  });
		}
		try{
		  _bindDpField('avg');
		  _bindDpField('sd');
		}catch(_){ }

	try{
	  if (colHdrDataViewExtMenu){
	    colHdrDataViewExtMenu.addEventListener('mousedown', (ev) => { try{ ev.stopPropagation(); }catch(_){ } });
    colHdrDataViewExtMenu.addEventListener('click', (ev) => {
      try{ ev.stopPropagation(); }catch(_){ }
      const t = ev && ev.target;
      if (!t) return;
      const el = (t.closest && t.closest('[data-ext-mode]')) ? t.closest('[data-ext-mode]') : null;
      if (!el) return;
      const mode = String(el.getAttribute('data-ext-mode') || '').trim();
      if (!mode) return;
      if (mode === 'custom'){
        _setAssayViewPatch({ ext_mode:'custom', ext_custom: dvExtCustomInp ? dvExtCustomInp.value : '' });
        try{ if (dvExtCustomInp) dvExtCustomInp.focus(); }catch(_){ }
        return;
      }
      _setAssayViewPatch({ ext_mode: mode });
    });
  }
}catch(_){ }

let _dvExtTimer = null;
function _scheduleExtUpdate(){
  try{
    if (_dvExtTimer) clearTimeout(_dvExtTimer);
    _dvExtTimer = setTimeout(() => {
      _dvExtTimer = null;
      _setAssayViewPatch({ ext_custom: dvExtCustomInp ? dvExtCustomInp.value : '' });
    }, 140);
  }catch(_){ }
}
try{
  if (dvExtCustomInp){
    dvExtCustomInp.addEventListener('mousedown', (ev)=>{ try{ ev.stopPropagation(); }catch(_){ } });
    dvExtCustomInp.addEventListener('input', _scheduleExtUpdate);
    dvExtCustomInp.addEventListener('change', _scheduleExtUpdate);
  }
}catch(_){ }

function openColHdrMenu(x, y, key){
  try{
    if (window.ImportLock && typeof window.ImportLock.isActive === 'function' && window.ImportLock.isActive()){
      try{ window.showInfoToast('Import in progress. Please wait until it finishes.'); }catch(_){ }
      return;
    }
  }catch(_){ }
  try{ hideAllMenus && hideAllMenus(); }catch(_){ }
  if (key === 'sel') return; // selection column is always frozen; no menu
  hdrCtxKey = key;
  hdrCtxXY = {x, y};

  const isFrozen = state.frozenCols.has(key);
  btnColToggle.textContent = isFrozen ? 'Unfreeze Column' : 'Freeze Column';

	  const isStructId = (key === 'id:structure_id');
	  const isAvailableAssays = (key === 'assay:available');
	  const isAssayCol = (/^assay:/.test(key || '')) && !isAvailableAssays;
	  const isWellDataCol = (/^(id:|reg:)/.test(key || '')) && key !== 'id:smiles' && key !== 'id:structure_id';
	  let isAssayNumeric = false;
	  try{
	    if (isAssayCol){
	      const sum = _assayColSummary(key) || {};
	      isAssayNumeric = !!(sum && sum.hasNumeric);
	    }
	  }catch(_){ isAssayNumeric = false; }
	  let assayLotView = false;
	  let wellDataLotView = false;
	  try{
	    if (isAssayCol){
      const col = (state.customCols || []).find(c => c && c.key === key) || null;
      assayLotView = !!(col && col.lotView);
    }
  }catch(_){ assayLotView = false; }
  try{
    if (isWellDataCol){
      const col = (state.customCols || []).find(c => c && c.key === key) || null;
      wellDataLotView = !!(col && col.lotView);
    }
  }catch(_){ wellDataLotView = false; }
  try{
    if (btnColLotView){
      const show = isStructId || isWellDataCol || (isAssayCol && !isAssayNumeric);
      btnColLotView.style.display = show ? 'block' : 'none';
      if (isStructId){
        btnColLotView.textContent = state.structIdLotView ? 'Hide lot view' : 'Show lot view';
      } else if (isAssayCol && !isAssayNumeric){
        btnColLotView.textContent = assayLotView ? 'Hide lot view' : 'Show lot view';
      } else if (isWellDataCol){
        btnColLotView.textContent = wellDataLotView ? 'Hide lot view' : 'Show lot view';
      } else {
        btnColLotView.textContent = 'Show lot view';
      }
    }
  }catch(_){ }
  try{
    if (btnColDataView){
      const show = isAssayCol && isAssayNumeric;
      btnColDataView.style.display = show ? 'block' : 'none';
      if (show){
        btnColDataView.textContent = 'Data view mode ▸';
      }
    }
  }catch(_){ }

  // Custom numeric columns have keys like meta:1, meta:2, 
  const isCustom = /^meta:\d+$/.test(key);
  const isAddData = /^(prop:|id:|reg:|assay:)/.test(key || '');
  const isResidue = /^res:\d+$/.test(key || '');
  btnColRename.style.display = isCustom ? 'block' : 'none';
  btnColAddRight.style.display = 'block';
	  try{
	    if (btnColDuplicate){
	      // Duplicate is meaningful for editable meta:* and assay:* columns.
	      btnColDuplicate.style.display = (isCustom || isAssayCol) ? 'block' : 'none';
	    }
	  }catch(_){ }
  btnColDelete.style.display = (isCustom || isAddData) ? 'block' : 'none';
  btnColResFilter.style.display = isResidue ? 'block' : 'none';

  try{ mdSyncMenuLastVisible(colHdrMenu); }catch(_){ }

  // keep menu on-screen (measure actual size after visibility toggles)
  const pad = 6, vw = window.innerWidth, vh = window.innerHeight;
  let itemCount = 0;
  // Freeze toggle
  itemCount += 1;
	  // Lot view toggle (Structure ID / assay / well-data)
	  if (isStructId || isAssayCol || isWellDataCol) itemCount += 1;
  // Rename (custom only)
  if (isCustom) itemCount += 1;
  // Add new column
  itemCount += 1;
	  // Duplicate column (meta:* and assay:*)
	  if (isCustom || isAssayCol) itemCount += 1;
  // Residue filter (residue columns only)
  if (isResidue) itemCount += 1;
  // Delete (custom or Add Data)
  if (isCustom || isAddData) itemCount += 1;
  // Show hidden to measure, then position
  colHdrMenu.style.visibility = 'hidden';
  colHdrMenu.style.display = 'block';
  let Wm = colHdrMenu.offsetWidth || 0;
  let Hm = colHdrMenu.offsetHeight || (44 * itemCount) || 0;
  if (Wm < 160) Wm = 160; if (Hm < 44) Hm = 44;
  colHdrMenu.style.left = Math.min(x, vw - Wm - pad) + 'px';
  colHdrMenu.style.top  = Math.min(y, vh - Hm - pad) + 'px';
  colHdrMenu.style.visibility = 'visible';
  try{ btnColToggle && btnColToggle.focus(); }catch(_){ }
}

btnColRename.onclick = () => {
  if (!hdrCtxKey) return;
  const col = state.customCols.find(c => c.key === hdrCtxKey);
  if (!col) return;
  const nm = prompt('Column name:', col.name || '');
  if (nm && nm.trim()) {
    col.name = nm.trim();
    closeColHdrMenu();
    render(); // rebuild header + keep freeze/sort state
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
        window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
      }
    }catch(_){ }
  } else {
    closeColHdrMenu();
  }
};

btnColAddRight.onclick = () => {
  if (!hdrCtxKey) return;
  addColumnRightOf(hdrCtxKey);
  closeColHdrMenu();
};

if (typeof btnColDuplicate !== 'undefined' && btnColDuplicate){
  btnColDuplicate.onclick = () => {
    if (!hdrCtxKey) return;
    const srcKey = hdrCtxKey;
    const src = (state.customCols || []).find(c => c && c.key === srcKey) || null;
    if (!src) { closeColHdrMenu(); return; }

	    const isMeta = /^meta:\d+$/.test(srcKey || '');
	    const isAssay = /^assay:/.test(srcKey || '') && srcKey !== 'assay:available';
	    if (!isMeta && !isAssay) { closeColHdrMenu(); return; }

    function genAssayDupKey(){
      let n = 1;
      const have = new Set((state.customCols || []).map(c => c && c.key).filter(Boolean));
      while (have.has('assay:' + String(n))) n++;
      return 'assay:' + String(n);
    }

    const newKey = isMeta ? (typeof genUniqueMetaKey === 'function' ? genUniqueMetaKey() : ('meta:' + String(Date.now()))) : genAssayDupKey();
    const newCol = {
      key: newKey,
      name: (src && src.name != null) ? String(src.name) : String(newKey),
      kind: (src && src.kind) ? src.kind : 'text'
    };
    if (isAssay){
      try{
        const a = src && src.assay ? src.assay : null;
        if (a && typeof a === 'object'){
          newCol.assay = { protocol: String(a.protocol || ''), assay: String(a.assay || '') };
        }
      }catch(_){ }
      try{
        const av = (src && src.assayView && typeof src.assayView === 'object') ? src.assayView : null;
        if (av){
          try{ newCol.assayView = (typeof deepClone === 'function') ? deepClone(av) : JSON.parse(JSON.stringify(av)); }catch(_){ newCol.assayView = av; }
        }
      }catch(_){ }
      try{
        const mode = (newCol.assayView && newCol.assayView.mode != null) ? String(newCol.assayView.mode).trim() : '';
        if (mode){
          newCol.lotView = (mode === 'lot');
        } else {
          newCol.lotView = !!(src && src.lotView);
        }
      }catch(_){ newCol.lotView = false; }
      // Duplicates must remain independent; never auto-toggle lot view.
      try{ newCol.autoLotView = false; }catch(_){ }
    }

    let inserted = false;
    try{
      if (typeof _mdInsertCustomColumnRightOf === 'function'){
        inserted = !!_mdInsertCustomColumnRightOf(srcKey, newCol);
      }
    }catch(_){ inserted = false; }
    if (!inserted){
      try{
        const j = (state.customCols || []).findIndex(c => c && c.key === srcKey);
        const insertAt = (j >= 0) ? (j + 1) : (state.customCols || []).length;
        state.customCols.splice(insertAt, 0, newCol);
      }catch(_){
        state.customCols.push(newCol);
      }
    }

    // Copy column width if present (widen-only logic still applies elsewhere).
    try{
      if (state.colWidths && Object.prototype.hasOwnProperty.call(state.colWidths, srcKey) && !Object.prototype.hasOwnProperty.call(state.colWidths, newKey)){
        state.colWidths[newKey] = state.colWidths[srcKey];
      }
      if (state.colWidthsUser && state.colWidthsUser instanceof Set && state.colWidthsUser.has(srcKey)){
        state.colWidthsUser.add(newKey);
      }
    }catch(_){ }

    // Copy values into the duplicate immediately.
    try{
      (state.rows || []).forEach(r => {
        if (!r || !r.meta || !(srcKey in r.meta)) return;
        r.meta = r.meta || {};
        r.meta[newKey] = r.meta[srcKey];
      });
    }catch(_){ }

    closeColHdrMenu();
    render();
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
        window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
      }
    }catch(_){ }
    // Keep duplicate assay columns up to date for future row additions/Structure ID resolution.
    try{
      if (isAssay && window.AssayData && typeof window.AssayData.scheduleForAll === 'function'){
        window.AssayData.scheduleForAll([newKey]);
      }
    }catch(_){ }
  };
}

btnColResFilter.onclick = () => {
  if (!hdrCtxKey) return;
  const m = hdrCtxKey.match(/^res:(\d+)$/);
  if (!m) { closeColHdrMenu(); return; }
  const pos = parseInt(m[1], 10);
  closeColHdrMenu();
  // Anchor to header cell center/bottom
  const th = Array.from(thead.children).find(el => el.dataset.key === hdrCtxKey);
  let ax = hdrCtxXY.x, ay = hdrCtxXY.y;
  if (th) {
    const r = th.getBoundingClientRect();
    ax = r.left + r.width / 2;
    ay = r.bottom + 6;
  }
  openResFilterPopover(pos, ax, ay);
};

btnColDelete.onclick = () => {
  if (!hdrCtxKey) return;
  if (!/^meta:\d+$/.test(hdrCtxKey) && !/^(prop:|id:|reg:|assay:)/.test(hdrCtxKey)) { closeColHdrMenu(); return; }

  const key = hdrCtxKey;

  // Which visible column index is this right now?
  const delIdx = Array.from(thead.children).findIndex(th => th.dataset.key === key);

  // Confirm
  const ok = confirm('Delete this column? All values in this column will be removed.');
  if (!ok) { closeColHdrMenu(); return; }

  // Remove from the custom columns list
  const j = state.customCols.findIndex(c => c.key === key);
  if (j >= 0) state.customCols.splice(j, 1);

  // Remove all values from rows.meta
  state.rows.forEach(r => { if (r && r.meta && key in r.meta) { delete r.meta[key]; if (Object.keys(r.meta).length === 0) delete r.meta; } if (r && r._propCache && key in r._propCache) delete r._propCache[key]; if (r && r._propPending && key in r._propPending) delete r._propPending[key]; if (r && r._assayPending && key in r._assayPending) delete r._assayPending[key]; if (r && r._wellPending && key in r._wellPending) delete r._wellPending[key]; });

  // Deleting Structure ID resets lot view for this tab.
  if (key === 'id:structure_id'){
    try{ state.structIdLotView = false; }catch(_){ state.structIdLotView = false; }
  }

  // Unfreeze if it was frozen
  if (state.frozenCols.has(key)) state.frozenCols.delete(key);

  // If the table was sorted by this column, clear sorting (no default sort).
  try{
    const sortedByDeleted = !!(
      sortSpec &&
      ((sortSpec.key && sortSpec.key === key) ||
       (delIdx >= 0 && Number.isInteger(sortSpec.index) && sortSpec.index === delIdx))
    );
    if (sortedByDeleted){
      try{ clearRectSelection(); }catch(_){ }
      sortSpec.index = null;
      sortSpec.asc = true;
      sortSpec.key = null;
      try{ sortEpoch += 1; }catch(_){ }
      try{ suppressSortOnce = false; }catch(_){ }
    }
  }catch(_){ }

  closeColHdrMenu();
  render(); // header will rebuild because customCols length changed
  try{
    if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
      window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
    }
  }catch(_){ }
};

function closeColHdrMenu(){
  try{ colHdrMenu.style.display = 'none'; }catch(_){ }
  try{ _hideColHdrSubmenus(); }catch(_){ }
  hdrCtxKey = null;
}

btnColToggle.onclick = () => {
  if (!hdrCtxKey) return;
  const wasFrozen = state.frozenCols.has(hdrCtxKey);
  if (wasFrozen) state.frozenCols.delete(hdrCtxKey);
  else state.frozenCols.add(hdrCtxKey);
  // selection column must remain frozen
  state.frozenCols.add('sel');

  closeColHdrMenu();
  // Re-render so header/body column order reflects new frozen set
  render();
  try{
    if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
      window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
    }
  }catch(_){ }
};

if (btnColLotView) btnColLotView.onclick = () => {
  if (!hdrCtxKey) { closeColHdrMenu(); return; }
  const key = hdrCtxKey;
  if (key === 'id:structure_id'){
    try{ state.structIdLotView = !state.structIdLotView; }catch(_){ state.structIdLotView = false; }
    const on = !!state.structIdLotView;
    closeColHdrMenu();
    render(); // header and cells depend on view mode
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
        window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
      }
    }catch(_){ }
    if (on){
      try{
        if (window.WellData && typeof window.WellData.ensureLotLayoutForRows === 'function'){
          window.WellData.ensureLotLayoutForRows((state.rows || []).slice());
        }
      }catch(_){ }
    }
    return;
  }

  if ((/^(id:|reg:)/.test(key || '')) && key !== 'id:smiles' && key !== 'id:structure_id'){
    try{
      const col = (state.customCols || []).find(c => c && c.key === key) || null;
      if (col){
        col.lotView = !col.lotView;
      }
    }catch(_){ }
    closeColHdrMenu();
    render(); // header depends on view mode
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
        window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
      }
    }catch(_){ }
	    try{
	      // CMG inventory is fetched from calibr_location.cgi via InventoryData.
	      if (key === 'reg:cmg_inventory_solid' || key === 'reg:cmg_inventory_liquid'){
	        if (window.InventoryData && typeof window.InventoryData.scheduleForAll === 'function'){
	          window.InventoryData.scheduleForAll([key]);
	        }
	      } else if (key === 'reg:cas_scifinder_info'){
	        // CAS SciFinder Info is per-row on-demand; no lot-layout refresh needed here.
	      } else if (window.WellData && typeof window.WellData.scheduleForAll === 'function'){
	        window.WellData.scheduleForAll([key]);
	      }
	    }catch(_){ }
	    return;
	  }

  if (/^assay:/.test(key || '') && key !== 'assay:available'){
    let on = false;
    let didSet = false;
    try{
      const col = (state.customCols || []).find(c => c && c.key === key) || null;
      if (col){
        let curMode = '';
        try{ curMode = (col.assayView && col.assayView.mode != null) ? String(col.assayView.mode).trim() : ''; }catch(_){ curMode = ''; }
        const nextMode = (curMode === 'lot' || !!col.lotView) ? 'unagg' : 'lot';
        on = (nextMode === 'lot');
        // Prefer the central setter (keeps formatting + persistence consistent).
        if (window.AssayData && typeof window.AssayData.setColumnView === 'function'){
          window.AssayData.setColumnView(key, { mode: nextMode });
          didSet = true;
        } else {
          col.lotView = on;
          col.autoLotView = false;
          col.assayView = col.assayView || {};
          col.assayView.mode = nextMode;
        }
      }
    }catch(_){ }
    closeColHdrMenu();
    render(); // header depends on view mode
    try{
      if (window.MD_TABS_AUTOSAVE && typeof window.MD_TABS_AUTOSAVE.markDirty === 'function'){
        window.MD_TABS_AUTOSAVE.markDirty(activeTabId);
      }
    }catch(_){ }
    if (on){
      try{
        if (window.WellData && typeof window.WellData.ensureLotLayoutForRows === 'function'){
          window.WellData.ensureLotLayoutForRows((state.rows || []).slice());
        }
      }catch(_){ }
    }
    if (!didSet){
      try{
        if (window.AssayData && typeof window.AssayData.rebuildColumn === 'function'){
          window.AssayData.rebuildColumn(key);
        }
      }catch(_){ }
    }
    return;
  }

  closeColHdrMenu();
};

document.addEventListener('click', (e)=>{
  try{
    const anyOpen =
      (colHdrMenu && colHdrMenu.style.display === 'block') ||
      (colHdrDataViewMenu && colHdrDataViewMenu.style.display === 'block') ||
      (colHdrDataViewExtMenu && colHdrDataViewExtMenu.style.display === 'block');
    if (!anyOpen) return;
    if (!_inHdrMenus(e && e.target)) closeColHdrMenu();
  }catch(_){
    try{ closeColHdrMenu(); }catch(__){ }
  }
});
document.addEventListener('keydown', (e)=>{ if (e.key==='Escape') closeColHdrMenu(); });

// ===== Residue filter popover state/handlers =====
const rfEl    = document.getElementById('resFilterPopover');
const rfTitle = document.getElementById('rfTitle');
const rfList  = document.getElementById('rfList');
const rfApply = document.getElementById('rfApply');
const rfClear = document.getElementById('rfClear');
const rfClose = document.getElementById('rfClose');
let rfCtx = null; // { pos, key }

function residueSmilesForFilter(row, pos){
  const st = getStagedResidue(row, pos);
  if (st && typeof st.smiles === 'string') return normalizeSmiles(st.smiles);
  const ann = row && row.ann;
  if (!ann) return '';
  const res = getResAt(ann, pos);
  return (res && typeof res.smiles === 'string') ? normalizeSmiles(res.smiles) : '';
}

function collectUniqueResiduesForPos(pos){
  const cache = state._resUniqueCache;
  const key = Number(pos)||0;
  const hit = cache.get(key);
  if (hit && hit.epoch === state._rowsEpoch) return hit.items;

  const seen = new Set();
  const list = [];
  for (const r of (state.rows || [])){
    const ann = r.ann || {};
    const res = getResAt(ann, key);
    const st = getStagedResidue(r, key);
    const smilesRaw = (st && st.smiles) ? st.smiles : (res && res.smiles ? String(res.smiles) : '');
    const smiles = normalizeSmiles(smilesRaw);
    if (!smiles || seen.has(smiles)) continue;
    seen.add(smiles);
    const svg = (st && st.svg) ? st.svg : (res ? (res.svg || '') : '');
    // Prefer 3-letter, then 1-letter, else SMILES
    const label = (res && (res.three || res.one)) ? (res.three || res.one) : smiles;
    list.push({ smiles, label, svg });
  }
  cache.set(key, { epoch: state._rowsEpoch, items: list });
  return list;
}

function positionResPopover(x, y){
  if (!rfEl) return;
  const pad = 8, vw = window.innerWidth, vh = window.innerHeight;
  const rect = rfEl.getBoundingClientRect();
  const W = rect.width || 320, H = rect.height || 220;
  rfEl.style.left = Math.min(x, vw - W - pad) + 'px';
  rfEl.style.top  = Math.min(y, vh - H - pad) + 'px';
}

function openResFilterPopover(pos, x, y){
  if (!rfEl) return;
  rfCtx = { pos: Number(pos)||0, key: 'res:' + String(pos) };
  rfTitle.textContent = 'Residue filter - Position ' + rfCtx.pos;
  rfList.innerHTML = '';
  const items = collectUniqueResiduesForPos(rfCtx.pos);
  const selected = new Set(Array.from(state.resFilters[rfCtx.key] || []));

  const frag = document.createDocumentFragment();
  items.forEach(it => {
    const row = document.createElement('div');
    row.style.display = 'grid';
    row.style.gridTemplateColumns = '24px 96px 1fr';
    row.style.alignItems = 'center';
    row.style.columnGap = '8px';

    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.value = it.smiles; cb.checked = selected.has(it.smiles);
    row.appendChild(cb);

    // Larger thumbnail 96x72
    const thumb = svgBoxSm(it.svg || '');
    thumb.style.width = '96px'; thumb.style.height = '72px';
    row.appendChild(thumb);

    const lbl = document.createElement('span');
    // 3-letter preference already provided by collectUniqueResiduesForPos
    lbl.textContent = it.label || it.smiles;
    lbl.style.whiteSpace = 'nowrap';
    lbl.style.overflow = 'hidden';
    lbl.style.textOverflow = 'ellipsis';
    row.appendChild(lbl);

    frag.appendChild(row);
  });
  rfList.appendChild(frag);

  rfEl.style.display = 'block';
  positionResPopover(x, y);

  rfApply.onclick = () => {
    const boxes = Array.from(rfList.querySelectorAll('input[type="checkbox"]'));
    const vals = boxes.filter(b => b.checked).map(b => normalizeSmiles(b.value));
    if (!vals.length) delete state.resFilters[rfCtx.key];
    else state.resFilters[rfCtx.key] = new Set(vals);
    _mdMarkDirtyActiveTab();
    closeResFilterPopover();
    try{ clearRectSelection(); }catch(_){ }
    render();
  };
  rfClear.onclick = () => {
    if (rfCtx) delete state.resFilters[rfCtx.key];
    _mdMarkDirtyActiveTab();
    closeResFilterPopover();
    try{ clearRectSelection(); }catch(_){ }
    render();
  };
  rfClose.onclick = () => { closeResFilterPopover(); };
  document.addEventListener('keydown', onRfKeydown);
}

function onRfKeydown(e){ if (e.key === 'Escape') closeResFilterPopover(); }

function closeResFilterPopover(){
  if (!rfEl) return;
  rfEl.style.display = 'none';
  rfList.innerHTML = '';
  rfApply.onclick = null;
  rfClear.onclick = null;
  rfClose.onclick = null;
  document.removeEventListener('keydown', onRfKeydown);
  rfCtx = null;
}

function renderResFilterChips(){
  // Remove old chips
  Array.from(document.querySelectorAll('th .res-filter-chip')).forEach(el => el.remove());
  const ths = Array.from(thead.children);
  Object.keys(state.resFilters || {}).forEach(k => {
    const set = state.resFilters[k];
    if (!set || !(set instanceof Set) || set.size === 0) return;
    const th = ths.find(h => h.dataset.key === k);
    if (!th) return;
    const chip = document.createElement('span');
    chip.className = 'res-filter-chip';
    chip.textContent = 'Filter: ' + set.size;
    const btn = document.createElement('button');
    btn.textContent = 'x';
    btn.title = 'Clear residue filter';
    btn.onclick = (ev) => {
      ev.stopPropagation();
      delete state.resFilters[k];
      _mdMarkDirtyActiveTab();
      try{ clearRectSelection(); }catch(_){ }
      render();
    };
    chip.appendChild(btn);
    th.appendChild(chip);
  });
}