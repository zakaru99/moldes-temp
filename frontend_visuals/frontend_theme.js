// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// === Theme handling ===
const themeDockToggle = document.getElementById('btnThemeToggle');

function syncKetcherIframesTheme(theme){
  const isDark = theme === 'dark';
  const frames = [
    document.getElementById('ketcherSideFrame'),
    document.getElementById('ketcherFrame')
  ].filter(Boolean);

  for (const frame of frames){
    try{
      const doc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document);
      const root = doc && doc.documentElement;
      if (!root || !root.classList) continue;
      root.classList.toggle('dark-mode', isDark);
    }catch(_){
      // ignore (cross-origin or not ready)
    }
  }
}

function applyTheme(theme){
  document.documentElement.setAttribute('data-theme', theme);
  syncKetcherIframesTheme(theme);
}

function toggleTheme(){
  const cur = String(document.documentElement.getAttribute('data-theme') || 'light');
  applyTheme(cur === 'dark' ? 'light' : 'dark');
}

// Initialize: always start in light mode on fresh load,
// but still allow manual toggling during the session.
(function initTheme(){
  applyTheme('light');
  if (themeDockToggle){
    themeDockToggle.addEventListener('click', toggleTheme);
  }
})();