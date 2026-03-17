// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */

// Point this to your local Ketcher
  const KETCHER_URL = "/ketcher/index.html";
    const KETCHER_ORIGIN = window.location.origin;
    let ketcherLoaded = false;
    let ketcherReady = false;

  // Editor session guard: increments on every open, so late async work is ignored
  let EDITOR_SESSION_COUNTER = 0;
  function newEditorSession(){ EDITOR_SESSION_COUNTER = (EDITOR_SESSION_COUNTER + 1) >>> 0; return EDITOR_SESSION_COUNTER; }
  const API = window.location.origin;