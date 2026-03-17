// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

  // ===== SVG rendering knobs (GLOBAL) =====
  // All SVG boxes (main grid, residues, caps, analogs modal, zoom) use this.
  // NOTE: use `var` so early render paths don't hit TDZ before initialization.
  var SVG_STYLE = {
    monochrome: false, // if true, render all atom labels monochrome (CSS-driven)
    atomLabelScale: 2.0,
    otherLabelScale: 2.0
  };

  function _svgLabelKnobs(){
    try{
      const s = (typeof SVG_STYLE === 'object' && SVG_STYLE) ? SVG_STYLE : {};
      const atom = Math.max(0.05, Number(s.atomLabelScale || 1.0) || 1.0);
      const other = Math.max(0.05, Number(s.otherLabelScale || 1.0) || 1.0);
      return { atom, other };
    }catch(_){
      return { atom: 1.0, other: 1.0 };
    }
  }

  function _svgLabelPayload(){
    const L = _svgLabelKnobs();
    return { atom_label_scale: L.atom, other_label_scale: L.other };
  }

// Minimal SVG sanitizer: strips scripts, event handlers, and external URLs
const _svgSanCache = new Map();
/**
 * Sanitize raw SVG markup: strip scripts/handlers/external urls; cache by input string.
 */
function sanitizeSvgMarkup(markup){
  try{
    const key = String(markup || '');
    const cached = _svgSanCache.get(key);
    if (cached) return cached;

    // Fast path: backend-generated SVG is trusted; avoid DOMParser cost unless needed.
    const low = key.toLowerCase();
    if (!low.includes('<script') && !low.includes('foreignobject') && !low.includes('<iframe') && !/\son[a-z]+\s*=/i.test(key)) {
      return key;
    }
    const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
    if (doc.querySelector('parsererror')){
      // Fallback: quick strip of <script> blocks if parser complains
      const stripped = String(markup || '').replace(/<script[\s\S]*?<\/script>/ig, '');
      _svgSanCache.set(key, stripped);
      return stripped;
    }
    const removeAll = sel => doc.querySelectorAll(sel).forEach(el => el.remove());
    // Remove active/embedded content
    removeAll('script, foreignObject, iframe');
    // Clean attributes that can execute or pull external content
    doc.querySelectorAll('*').forEach(el => {
      Array.from(el.attributes || []).forEach(attr => {
        const n = String(attr.name || '').toLowerCase();
        const v = String(attr.value || '');
        // Remove inline event handlers
        if (n.startsWith('on')){ el.removeAttribute(attr.name); return; }
        // Disallow external URLs in common referencing attributes
        if ((n === 'href' || n === 'xlink:href' || n === 'filter' || n === 'clip-path' || n === 'mask') && /url\(\s*(?:https?:|data:|\/)/i.test(v)){
          el.removeAttribute(attr.name); return;
        }
        // Strip url() in style unless it is a local id reference url(#...)
        if (n === 'style' && /url\(/i.test(v)){
          const cleaned = v.replace(/url\(\s*(?!#)[^)]*\)/ig, '');
          el.setAttribute('style', cleaned);
        }
      });
    });
    const out = new XMLSerializer().serializeToString(doc.documentElement);
    _svgSanCache.set(key, out);
    return out;
  }catch(_){ return String(markup || ''); }
}

/** Return SVG markup string if input is markup or a data:image/svg+xml URI; else '' */


function dataUriToSvgText(src){
  if (!src || typeof src !== 'string') return null;
  const s = src.trim();
  if (s.startsWith('<')) return s; // already markup
  if (!/^data:image\/svg\+xml/i.test(s)) return null;

  const comma = s.indexOf(',');
  if (comma < 0) return null;
  const meta = s.slice(0, comma).toLowerCase();
  const payload = s.slice(comma + 1);

  try {
    if (meta.includes(';base64')) {
      // base64  utf-8 string
      const bin = atob(payload);
      // convert binary string to utf-8
      const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
      return new TextDecoder('utf-8').decode(bytes);
    } else {
      // percent-encoded utf-8
      return decodeURIComponent(payload);
    }
  } catch {
    return null;
  }
}

function _makeSvgBox(svgInput, className, strokeMode){
  const d = document.createElement('div');
  d.className = className || 'svgbox';

  // Optional monochrome labels (bonds are always monochrome via CSS)
  try{
    const s = (typeof SVG_STYLE === 'object' && SVG_STYLE) ? SVG_STYLE : {};
    if (s && s.monochrome) d.classList.add('md-mono');
  }catch(_){ }

  const raw = (typeof svgInput === 'string') ? svgInput : String(svgInput || '');
  let markup = dataUriToSvgText(raw) || (raw.trim().startsWith('<') ? raw : '');

  if (markup){
    // Strip XML header if present (HTML parser dislikes it in innerHTML)
    markup = String(markup || '').replace(/^\s*<\?xml[\s\S]*?\?>\s*/i, '');
    const safe = sanitizeSvgMarkup(markup);
    d.innerHTML = safe;
    const svg = d.querySelector('svg');
    if (svg){ svg.setAttribute('width','100%'); svg.setAttribute('height','100%'); }
    return d;
  }

  // fallback to <img> if not SVG
  const img = document.createElement('img');
  img.loading='lazy'; img.decoding='async'; img.draggable=false;
  img.src = String(raw || '');
  img.alt = 'structure';
  img.style.maxWidth='100%'; img.style.maxHeight='100%';
  d.append(img);
  return d;
}

function svgBox(svgInput, strokeMode){
  return _makeSvgBox(svgInput, 'svgbox', strokeMode);
}