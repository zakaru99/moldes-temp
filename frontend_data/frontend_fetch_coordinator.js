// MD_FILE_VERSION: 1.0.002 | CHANGED: 2026-02-22 21-33-31
/* Copyright Information
 * =====================
 * Copyright (c) 2026, The Scripps Research Institute
 * Developed by Dr. Gennadii Grabovyi
 */


// ===== Shared batched fetch coordinator =====
// Purpose:
// - Deduplicate in-flight structure-id requests across modules.
// - Provide adaptive batching/concurrency (safe-by-default).
// - Expose lightweight telemetry for diagnostics.
window.MDFetchCoordinator = (function(){
  const STATUS_MAX = Math.max(1000, Number(window.MD_FETCH_COORD_STATUS_MAX || 50000) || 50000);
  const sources = new Map(); // sourceKey -> sourceState

  const telemetry = {
    startedAt: Date.now(),
    totals: _newCounters(),
    bySource: new Map() // sourceKey -> counters
  };

  function _newCounters(){
    return {
      calls: 0,
      requestedIds: 0,
      enqueuedIds: 0,
      dedupedIds: 0,
      batches: 0,
      batchOk: 0,
      batchError: 0,
      splits: 0,
      durationMs: 0
    };
  }

  function _toInt(v, fallback, minimum, maximum){
    let n = Math.floor(Number(v));
    if (!Number.isFinite(n)) n = Math.floor(Number(fallback));
    if (!Number.isFinite(n)) n = 0;
    if (Number.isFinite(minimum) && n < minimum) n = minimum;
    if (Number.isFinite(maximum) && n > maximum) n = maximum;
    return n;
  }

  function _toBool(v, fallback){
    if (v == null) return !!fallback;
    if (typeof v === 'boolean') return v;
    const t = String(v).trim().toLowerCase();
    if (!t) return !!fallback;
    if (t === '1' || t === 'true' || t === 'yes' || t === 'on') return true;
    if (t === '0' || t === 'false' || t === 'no' || t === 'off') return false;
    return !!fallback;
  }

  function _normSourceKey(v){
    const k = String(v == null ? '' : v).trim();
    return k || 'default';
  }

  function _normalizeIds(ids){
    const out = [];
    const seen = new Set();
    const arr = Array.isArray(ids) ? ids : [];
    for (let i = 0; i < arr.length; i++){
      const sid = String(arr[i] == null ? '' : arr[i]).trim();
      if (!sid) continue;
      if (seen.has(sid)) continue;
      seen.add(sid);
      out.push(sid);
    }
    return out;
  }

  function _isTimeoutLike(error){
    try{
      const msg = String((error && error.message) ? error.message : (error || '')).toLowerCase();
      return msg.includes('timeout')
        || msg.includes('querycanceled')
        || msg.includes('canceling statement')
        || msg.includes('statement timeout')
        || msg.includes('deadline');
    }catch(_){
      return false;
    }
  }

  function _countersForSource(sourceKey){
    if (telemetry.bySource.has(sourceKey)) return telemetry.bySource.get(sourceKey);
    const c = _newCounters();
    telemetry.bySource.set(sourceKey, c);
    return c;
  }

  function _recordCall(sourceKey, requested, enqueued, deduped){
    telemetry.totals.calls++;
    telemetry.totals.requestedIds += requested;
    telemetry.totals.enqueuedIds += enqueued;
    telemetry.totals.dedupedIds += deduped;
    const c = _countersForSource(sourceKey);
    c.calls++;
    c.requestedIds += requested;
    c.enqueuedIds += enqueued;
    c.dedupedIds += deduped;
  }

  function _recordBatch(sourceKey, ok, durationMs){
    const dur = Math.max(0, Number(durationMs) || 0);
    telemetry.totals.batches++;
    telemetry.totals.durationMs += dur;
    const c = _countersForSource(sourceKey);
    c.batches++;
    c.durationMs += dur;
    if (ok){
      telemetry.totals.batchOk++;
      c.batchOk++;
    } else {
      telemetry.totals.batchError++;
      c.batchError++;
    }
  }

  function _recordSplit(sourceKey){
    telemetry.totals.splits++;
    _countersForSource(sourceKey).splits++;
  }

  function _defaultConfig(options){
    const baseBatch = _toInt(options && options.batchSize, 100, 1, 5000);
    const minBatch = _toInt(options && options.minBatchSize, 1, 1, 5000);
    const maxBatch = _toInt(options && options.maxBatchSize, baseBatch, minBatch, 100000);
    const maxConc = _toInt(options && options.maxConcurrency, 1, 1, 64);
    return {
      fetchBatch: (options && typeof options.fetchBatch === 'function') ? options.fetchBatch : null,
      parseError: (options && typeof options.parseError === 'function') ? options.parseError : null,
      batchSize: Math.max(minBatch, Math.min(maxBatch, baseBatch)),
      minBatchSize: minBatch,
      maxBatchSize: maxBatch,
      maxConcurrency: maxConc,
      delayMs: _toInt(options && options.delayMs, 0, 0, 10000),
      adaptive: _toBool(options && options.adaptive, true)
    };
  }

  function _ensureSourceState(sourceKey, options){
    const key = _normSourceKey(sourceKey);
    if (sources.has(key)){
      const state0 = sources.get(key);
      _applyConfig(state0, options);
      return state0;
    }
    const cfg = _defaultConfig(options || {});
    const state = {
      key,
      config: cfg,
      runtime: {
        batchSize: cfg.batchSize,
        conc: cfg.maxConcurrency,
        errorStreak: 0,
        successStreak: 0
      },
      pending: new Set(),
      inFlight: new Set(),
      statusById: new Map(), // id -> { ok:boolean, error:string, ts:number }
      waiters: [], // { requested:Set<string>, resolve:Function }
      running: false
    };
    sources.set(key, state);
    return state;
  }

  function _applyConfig(state, options){
    if (!state || !options) return;
    const cfg = state.config || _defaultConfig(options);
    if (typeof options.fetchBatch === 'function') cfg.fetchBatch = options.fetchBatch;
    if (typeof options.parseError === 'function') cfg.parseError = options.parseError;
    cfg.batchSize = _toInt(options.batchSize, cfg.batchSize, 1, 5000);
    cfg.minBatchSize = _toInt(options.minBatchSize, cfg.minBatchSize, 1, 5000);
    cfg.maxBatchSize = _toInt(options.maxBatchSize, cfg.maxBatchSize, cfg.minBatchSize, 100000);
    if (cfg.batchSize < cfg.minBatchSize) cfg.batchSize = cfg.minBatchSize;
    if (cfg.batchSize > cfg.maxBatchSize) cfg.batchSize = cfg.maxBatchSize;
    cfg.maxConcurrency = _toInt(options.maxConcurrency, cfg.maxConcurrency, 1, 64);
    cfg.delayMs = _toInt(options.delayMs, cfg.delayMs, 0, 10000);
    cfg.adaptive = _toBool(options.adaptive, cfg.adaptive);
    state.config = cfg;
    if (!Number.isFinite(state.runtime.batchSize) || state.runtime.batchSize <= 0){
      state.runtime.batchSize = cfg.batchSize;
    }
    state.runtime.batchSize = Math.max(cfg.minBatchSize, Math.min(cfg.maxBatchSize, state.runtime.batchSize));
    if (!Number.isFinite(state.runtime.conc) || state.runtime.conc <= 0){
      state.runtime.conc = cfg.maxConcurrency;
    }
    state.runtime.conc = Math.max(1, Math.min(cfg.maxConcurrency, state.runtime.conc));
  }

  function _setIdStatus(state, id, ok, error){
    if (!state || !id) return;
    try{
      if (state.statusById.has(id)) state.statusById.delete(id);
      state.statusById.set(id, {
        ok: !!ok,
        error: ok ? '' : String(error || 'Request failed'),
        ts: Date.now()
      });
      while (state.statusById.size > STATUS_MAX){
        const k0 = state.statusById.keys().next().value;
        if (!k0) break;
        state.statusById.delete(k0);
      }
    }catch(_){ }
  }

  function _enqueueIds(state, ids){
    let enqueued = 0;
    let deduped = 0;
    for (let i = 0; i < ids.length; i++){
      const sid = ids[i];
      if (!sid) continue;
      if (state.pending.has(sid) || state.inFlight.has(sid)){
        deduped++;
        continue;
      }
      state.pending.add(sid);
      try{ state.statusById.delete(sid); }catch(_){ }
      enqueued++;
    }
    return { enqueued, deduped };
  }

  function _allDoneForRequested(state, requested){
    for (const id of requested){
      if (state.pending.has(id) || state.inFlight.has(id)) return false;
    }
    return true;
  }

  function _resultForRequested(state, requested){
    const failedIds = [];
    const errs = new Map(); // msg -> count
    for (const id of requested){
      const rec = state.statusById.get(id);
      if (rec && rec.ok === false){
        failedIds.push(id);
        const msg = String(rec.error || 'Request failed');
        errs.set(msg, Number(errs.get(msg) || 0) + 1);
      }
    }
    const errors = [];
    errs.forEach((count, message) => errors.push({ message, count }));
    return {
      ok: failedIds.length === 0,
      failedIds,
      errors
    };
  }

  function _resolveReadyWaiters(state){
    if (!state || !Array.isArray(state.waiters) || !state.waiters.length) return;
    const keep = [];
    for (let i = 0; i < state.waiters.length; i++){
      const w = state.waiters[i];
      if (!w || !w.requested || typeof w.resolve !== 'function') continue;
      if (!_allDoneForRequested(state, w.requested)){
        keep.push(w);
        continue;
      }
      try{
        const res = _resultForRequested(state, w.requested);
        w.resolve({
          ok: !!res.ok,
          failedIds: Array.isArray(res.failedIds) ? res.failedIds : [],
          errors: Array.isArray(res.errors) ? res.errors : []
        });
      }catch(_){ }
    }
    state.waiters = keep;
  }

  function _takeBatch(state, size){
    const batch = [];
    const step = Math.max(1, _toInt(size, 1, 1, 100000));
    const it = state.pending.values();
    while (batch.length < step){
      const next = it.next();
      if (next.done) break;
      const sid = String(next.value || '').trim();
      if (!sid) continue;
      if (!state.pending.has(sid)) continue;
      state.pending.delete(sid);
      state.inFlight.add(sid);
      batch.push(sid);
    }
    return batch;
  }

  function _chooseBatchSize(state){
    const cfg = state.config;
    const rt = state.runtime;
    let out = _toInt(rt.batchSize, cfg.batchSize, cfg.minBatchSize, cfg.maxBatchSize);
    out = Math.max(cfg.minBatchSize, Math.min(cfg.maxBatchSize, out));
    return out;
  }

  function _chooseConcurrency(state){
    const cfg = state.config;
    const rt = state.runtime;
    let out = _toInt(rt.conc, cfg.maxConcurrency, 1, cfg.maxConcurrency);
    out = Math.max(1, Math.min(cfg.maxConcurrency, out));
    return out;
  }

  function _adaptOnSuccess(state, durationMs, batchLen){
    if (!state || !state.config || !state.config.adaptive) return;
    const cfg = state.config;
    const rt = state.runtime;
    const dur = Math.max(0, Number(durationMs) || 0);
    const n = Math.max(1, _toInt(batchLen, 1, 1, 100000));
    rt.successStreak = Math.min(1000, (rt.successStreak || 0) + 1);
    rt.errorStreak = 0;
    if (dur <= 600 && n >= rt.batchSize && rt.batchSize < cfg.maxBatchSize){
      rt.batchSize = Math.min(cfg.maxBatchSize, Math.max(rt.batchSize + 1, Math.floor(rt.batchSize * 1.25)));
    } else if (dur >= 3000 && rt.batchSize > cfg.minBatchSize){
      rt.batchSize = Math.max(cfg.minBatchSize, Math.floor(rt.batchSize * 0.8));
    }
    if (dur <= 500 && rt.successStreak >= 4 && rt.conc < cfg.maxConcurrency){
      rt.conc = Math.min(cfg.maxConcurrency, rt.conc + 1);
      rt.successStreak = 0;
    } else if (dur >= 4000 && rt.conc > 1){
      rt.conc = Math.max(1, rt.conc - 1);
      rt.successStreak = 0;
    }
  }

  function _adaptOnError(state, error, batchLen){
    if (!state || !state.config || !state.config.adaptive) return;
    const cfg = state.config;
    const rt = state.runtime;
    rt.errorStreak = Math.min(1000, (rt.errorStreak || 0) + 1);
    rt.successStreak = 0;
    if (_isTimeoutLike(error)){
      rt.batchSize = Math.max(cfg.minBatchSize, Math.floor(Math.max(1, batchLen) / 2));
      if (rt.conc > 1) rt.conc = Math.max(1, rt.conc - 1);
      return;
    }
    if (rt.errorStreak >= 2 && rt.batchSize > cfg.minBatchSize){
      rt.batchSize = Math.max(cfg.minBatchSize, Math.floor(rt.batchSize * 0.75));
    }
    if (rt.errorStreak >= 3 && rt.conc > 1){
      rt.conc = Math.max(1, rt.conc - 1);
    }
  }

  function _splitBatch(batch, maxChunk){
    const out = [];
    const ids = Array.isArray(batch) ? batch : [];
    const n = Math.max(1, _toInt(maxChunk, 1, 1, 100000));
    for (let i = 0; i < ids.length; i += n){
      out.push(ids.slice(i, i + n));
    }
    return out;
  }

  function _requeueBatches(state, batches){
    if (!state || !Array.isArray(batches) || !batches.length) return;
    for (let i = 0; i < batches.length; i++){
      const ids = batches[i];
      for (let j = 0; j < ids.length; j++){
        const sid = String(ids[j] || '').trim();
        if (!sid) continue;
        state.pending.add(sid);
      }
    }
  }

  function _parseErrorDirective(state, error, batch){
    const cfg = state && state.config ? state.config : {};
    if (!cfg || typeof cfg.parseError !== 'function'){
      return null;
    }
    try{
      const d = cfg.parseError(error, Array.isArray(batch) ? batch.slice() : []);
      if (!d || typeof d !== 'object') return null;
      return d;
    }catch(_){
      return null;
    }
  }

  async function _runSource(state){
    if (!state || state.running) return;
    state.running = true;
    try{
      while (state.pending.size){
        const workerCount = _chooseConcurrency(state);
        let abortRun = false;

        async function worker(){
          while (!abortRun){
            const batchSize = _chooseBatchSize(state);
            const batch = _takeBatch(state, batchSize);
            if (!batch.length) return;
            const t0 = Date.now();
            let shouldMarkFailure = false;
            let failMessage = '';
            try{
              const fetchBatch = state.config && state.config.fetchBatch;
              if (typeof fetchBatch !== 'function'){
                throw new Error('Fetch coordinator source is missing fetchBatch handler.');
              }
              await fetchBatch(batch);
              const dt = Date.now() - t0;
              _recordBatch(state.key, true, dt);
              _adaptOnSuccess(state, dt, batch.length);
              for (let i = 0; i < batch.length; i++){
                _setIdStatus(state, batch[i], true, '');
              }
            }catch(error){
              const dt = Date.now() - t0;
              _recordBatch(state.key, false, dt);
              _adaptOnError(state, error, batch.length);
              const directive = _parseErrorDirective(state, error, batch) || null;
              const cap = _toInt(directive && directive.maxIds, 0, 0, 100000);
              if (cap > 0 && batch.length > cap){
                const split = _splitBatch(batch, cap);
                _recordSplit(state.key);
                _requeueBatches(state, split);
                state.runtime.batchSize = Math.max(state.config.minBatchSize, Math.min(state.config.maxBatchSize, cap));
              } else if (directive && directive.retrySplit === true && batch.length > 1){
                const half = Math.max(1, Math.floor(batch.length / 2));
                const split = _splitBatch(batch, half);
                _recordSplit(state.key);
                _requeueBatches(state, split);
                state.runtime.batchSize = Math.max(state.config.minBatchSize, Math.min(state.config.maxBatchSize, half));
              } else {
                shouldMarkFailure = true;
                failMessage = String((directive && directive.error) || (error && error.message) || error || 'Request failed');
              }
            } finally {
              for (let i = 0; i < batch.length; i++){
                try{ state.inFlight.delete(batch[i]); }catch(_){ }
              }
              if (shouldMarkFailure){
                for (let i = 0; i < batch.length; i++){
                  _setIdStatus(state, batch[i], false, failMessage);
                }
              }
              _resolveReadyWaiters(state);
              if (state.config.delayMs > 0){
                try{ await new Promise(resolve => setTimeout(resolve, state.config.delayMs)); }catch(_){ }
              }
            }
          }
        }

        const workers = [];
        for (let i = 0; i < workerCount; i++) workers.push(worker());
        await Promise.all(workers);
        _resolveReadyWaiters(state);
      }
    }finally{
      state.running = false;
      _resolveReadyWaiters(state);
      if (state.pending.size){
        try{ _runSource(state); }catch(_){ }
      }
    }
  }

  function _enqueueAndWait(state, ids, sourceKey){
    const requested = new Set(ids);
    const queued = _enqueueIds(state, ids);
    _recordCall(sourceKey, ids.length, queued.enqueued, queued.deduped);
    return new Promise(resolve => {
      state.waiters.push({ requested, resolve });
      _resolveReadyWaiters(state);
      if (!state.running){
        try{ _runSource(state); }catch(_){ }
      }
    });
  }

  async function fetchIds(options){
    const src = _normSourceKey(options && options.source);
    const ids = _normalizeIds((options && options.ids) || []);
    const state = _ensureSourceState(src, options || {});
    if (!ids.length){
      return { ok: true, failedIds: [], errors: [] };
    }
    const res = await _enqueueAndWait(state, ids, src);
    return {
      ok: !!(res && res.ok),
      failedIds: Array.isArray(res && res.failedIds) ? res.failedIds : [],
      errors: Array.isArray(res && res.errors) ? res.errors : []
    };
  }

  function getTelemetrySnapshot(){
    const bySource = {};
    const names = Array.from(telemetry.bySource.keys()).sort((a, b) => String(a).localeCompare(String(b)));
    names.forEach(k => {
      const c = telemetry.bySource.get(k) || _newCounters();
      bySource[k] = {
        calls: Number(c.calls || 0),
        requestedIds: Number(c.requestedIds || 0),
        enqueuedIds: Number(c.enqueuedIds || 0),
        dedupedIds: Number(c.dedupedIds || 0),
        batches: Number(c.batches || 0),
        batchOk: Number(c.batchOk || 0),
        batchError: Number(c.batchError || 0),
        splits: Number(c.splits || 0),
        durationMs: Number(c.durationMs || 0)
      };
    });
    return {
      startedAt: Number(telemetry.startedAt || 0),
      totals: {
        calls: Number(telemetry.totals.calls || 0),
        requestedIds: Number(telemetry.totals.requestedIds || 0),
        enqueuedIds: Number(telemetry.totals.enqueuedIds || 0),
        dedupedIds: Number(telemetry.totals.dedupedIds || 0),
        batches: Number(telemetry.totals.batches || 0),
        batchOk: Number(telemetry.totals.batchOk || 0),
        batchError: Number(telemetry.totals.batchError || 0),
        splits: Number(telemetry.totals.splits || 0),
        durationMs: Number(telemetry.totals.durationMs || 0)
      },
      bySource
    };
  }

  function resetTelemetry(){
    telemetry.startedAt = Date.now();
    telemetry.totals = _newCounters();
    telemetry.bySource = new Map();
  }

  return { fetchIds, getTelemetrySnapshot, resetTelemetry };
})();

// Short alias for diagnostics in DevTools.
window.MD_FETCH_COORD = window.MDFetchCoordinator;