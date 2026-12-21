/* ============================================================
   트레이싱 카메라 — 100% client-side tracing camera
   ============================================================ */
(function () {
  'use strict';

  const $  = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ------------------------------------------------------------
     Elements
  ------------------------------------------------------------ */
  const landing     = $('#landing');
  const stage       = $('#stage');
  const video       = $('#camera');
  const camFallback = $('#cam-fallback');
  const fbTitle     = $('#fallback-title');
  const fbDesc      = $('#fallback-desc');
  const btnRetryCam = $('#btn-retry-cam');
  const gestureLayer = $('#gesture-layer');
  const overlay     = $('#overlay');
  const octx        = overlay.getContext('2d');
  const stageEmpty  = $('#stage-empty');
  const fileInput   = $('#file-input');
  const toastEl     = $('#toast');
  const dropVeil    = $('#drop-veil');
  const sheet       = $('#sheet');
  const sheetBackdrop = $('#sheet-backdrop');
  const recentStrip   = $('#recent-strip');
  const recentEmpty   = $('#recent-empty');
  const recentClear   = $('#recent-clear');
  const sheetRecent   = $('#sheet-recent');
  const sheetRecentLabel = $('#sheet-recent-label');
  const pasteHelper   = $('#paste-helper');
  const pasteZone     = $('#paste-zone');
  const pasteClose    = $('#paste-close');
  const dock          = $('#dock');

  const els = {
    btnStart: $('#btn-start'),
    btnLightbox: $('#btn-lightbox'),
    btnHome: $('#btn-home'),
    stateChip: $('#state-chip'),
    zoomBtns: $$('.zoom-btn'),
    btnTorch: $('#btn-torch'),
    modeOriginal: $('#mode-original'),
    modeLineart: $('#mode-lineart'),
    btnWhiteLess: $('#btn-whiteless'),
    lineartRow: $('#lineart-row'),
    lineThickness: $('#line-thickness'),
    lineStrength: $('#line-strength'),
    opacity: $('#opacity'),
    opacityVal: $('#opacity-val'),
    btnFlip: $('#btn-flip'),
    btnHide: $('#btn-hide'),
    btnLock: $('#btn-lock'),
    btnReset: $('#btn-reset'),
    btnChange: $('#btn-change'),
  };

  /* ------------------------------------------------------------
     State
  ------------------------------------------------------------ */
  const state = {
    screen: 'landing',
    hasTemplate: false,
    mode: 'original',      // 'original' | 'lineart'
    opacity: 0.55,
    whiteLess: true,
    flip: false,
    hidden: false,
    locked: false,
    x: 0, y: 0, scale: 1, rot: 0,
    zoom: 1,
    lightbox: false,
    camStatus: 'idle',
    torch: false,
  };

  let hintShown = false;
  let toastTimer = null;
  let lastLockNudge = 0;

  /* ------------------------------------------------------------
     Toast + range painting helpers
  ------------------------------------------------------------ */
  function showToast(msg, ms = 2300) {
    toastEl.textContent = msg;
    toastEl.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-show'), ms);
  }

  function paintRange(el) {
    const min = Number(el.min) || 0;
    const max = Number(el.max) || 100;
    const v = Number(el.value);
    const p = max === min ? 0 : ((v - min) / (max - min)) * 100;
    el.style.setProperty('--p', p.toFixed(1) + '%');
  }

  /* ------------------------------------------------------------
     Template source + overlay rendering
  ------------------------------------------------------------ */
  const MAX_SIDE = 1280;
  const srcCanvas = document.createElement('canvas');
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  const inkCanvas = document.createElement('canvas');
  const inkCtx = inkCanvas.getContext('2d');

  let srcW = 0, srcH = 0;
  let edgeData = null;        // { w, h, mag: Float32Array, lum: Float32Array, meanLum }
  let lineArtScheduled = false;
  let baseFit = 1;

  const INK = { r: 26, g: 25, b: 23 };

  function fitOverlayBase() {
    if (!srcW || !srcH) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    baseFit = Math.min((vw * 0.76) / srcW, (vh * 0.46) / srcH);
    overlay.style.width = (srcW * baseFit) + 'px';
    overlay.style.height = (srcH * baseFit) + 'px';
  }

  function setTemplateImage(img) {
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) return false;

    const s = Math.min(1, MAX_SIDE / Math.max(natW, natH));
    srcW = Math.max(1, Math.round(natW * s));
    srcH = Math.max(1, Math.round(natH * s));

    srcCanvas.width = srcW;
    srcCanvas.height = srcH;
    srcCtx.clearRect(0, 0, srcW, srcH);
    srcCtx.drawImage(img, 0, 0, srcW, srcH);

    overlay.width = srcW;
    overlay.height = srcH;
    inkCanvas.width = srcW;
    inkCanvas.height = srcH;
    edgeData = null;

    state.hasTemplate = true;
    fitOverlayBase();
    resetTransform();
    renderOverlay();
    return true;
  }

  function resetTransform() {
    state.x = 0;
    state.y = 0;
    state.scale = 1;
    state.rot = 0;
    state.flip = false;
    applyTransform();
    syncUI();
  }

  function applyTransform() {
    if (!state.hasTemplate) {
      overlay.style.display = 'none';
      return;
    }
    overlay.style.display = 'block';
    const sx = state.scale * (state.flip ? -1 : 1);
    overlay.style.transform =
      'translate(-50%, -50%)' +
      ' translate(' + state.x.toFixed(2) + 'px, ' + state.y.toFixed(2) + 'px)' +
      ' rotate(' + state.rot.toFixed(3) + 'deg)' +
      ' scale(' + sx.toFixed(4) + ', ' + state.scale.toFixed(4) + ')';
    overlay.style.opacity = state.hidden ? '0' : state.opacity.toFixed(2);
  }

  function renderOverlay() {
    if (!state.hasTemplate || !srcW) return;
    if (state.mode === 'original') {
      overlay.style.mixBlendMode = state.whiteLess ? 'multiply' : 'normal';
      octx.clearRect(0, 0, srcW, srcH);
      octx.drawImage(srcCanvas, 0, 0);
    } else {
      overlay.style.mixBlendMode = 'normal';
      if (ensureEdges()) drawLineArt();
    }
  }

  function scheduleLineArt() {
    if (lineArtScheduled) return;
    lineArtScheduled = true;
    requestAnimationFrame(() => {
      lineArtScheduled = false;
      if (state.mode !== 'lineart' || !state.hasTemplate) return;
      if (ensureEdges()) drawLineArt();
    });
  }

  /* ---- edge detection (grayscale → blur → Sobel) ---- */
  function ensureEdges() {
    if (edgeData) return true;
    if (!srcW || !srcH) return false;
    const w = srcW, h = srcH, n = w * h;
    const d = srcCtx.getImageData(0, 0, w, h).data;
    let lum = new Float32Array(n);
    let sum = 0;

    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const a = d[j + 3] / 255;
      const c = d[j] * 0.299 + d[j + 1] * 0.587 + d[j + 2] * 0.114;
      const v = c * a + 255 * (1 - a);      // transparent treated as white paper
      lum[i] = v;
      sum += v;
    }
    const meanLum = sum / n;

    lum = blur3(lum, w, h);
    lum = blur3(lum, w, h);

    const mag = new Float32Array(n);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w, up = row - w, dn = row + w;
      for (let x = 1; x < w - 1; x++) {
        const tl = lum[up + x - 1], tc = lum[up + x], tr = lum[up + x + 1];
        const ml = lum[row + x - 1],                     mr = lum[row + x + 1];
        const bl = lum[dn + x - 1], bc = lum[dn + x], br = lum[dn + x + 1];
        const gx = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
        const gy = (bl + 2 * bc + br) - (tl + 2 * tc + tr);
        mag[row + x] = Math.sqrt(gx * gx + gy * gy);
      }
    }

    edgeData = { w, h, mag, lum, meanLum };
    return true;
  }

  function blur3(src, w, h) {
    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const r = y * w;
      for (let x = 0; x < w; x++) {
        const xm = x > 0 ? x - 1 : x;
        const xp = x < w - 1 ? x + 1 : x;
        tmp[r + x] = (src[r + xm] + 2 * src[r + x] + src[r + xp]) * 0.25;
      }
    }
    for (let y = 0; y < h; y++) {
      const ym = (y > 0 ? y - 1 : y) * w;
      const yp = (y < h - 1 ? y + 1 : y) * w;
      const r = y * w;
      for (let x = 0; x < w; x++) {
        out[r + x] = (tmp[ym + x] + 2 * tmp[r + x] + tmp[yp + x]) * 0.25;
      }
    }
    return out;
  }

  /* ---- ink render: alpha from Sobel magnitude (+ dark strokes on light paper) ---- */
  function drawLineArt() {
    if (!edgeData) return;
    const { w, h, mag, lum, meanLum } = edgeData;
    const n = w * h;

    const strength = clamp(Number(els.lineStrength.value) || 0, 0, 100) / 100;
    const thick = Math.round(clamp(Number(els.lineThickness.value) || 1, 1, 4));

    const lo = 150 - 120 * strength;            // 150 → 30
    const hi = lo + (170 - 70 * strength);      // span 170 → 100
    const inv = 1 / Math.max(1, hi - lo);

    const alpha = new Float32Array(n);
    const useDark = meanLum > 150;             // light-background drawings keep their ink strokes solid

    for (let i = 0; i < n; i++) {
      let a = 0;
      let t = (mag[i] - lo) * inv;
      if (t > 0) {
        if (t > 1) t = 1;
        a = t * t * (3 - 2 * t);               // smoothstep
      }
      if (useDark) {
        let d = (110 - lum[i]) / 65;           // lum <= 45 → 1
        if (d > 0) {
          if (d > 1) d = 1;
          d = d * d * (3 - 2 * d);
          if (d > a) a = d;
        }
      }
      alpha[i] = a;
    }

    if (thick > 1) {
      const r = thick - 1;                     // 1..3 px dilation (separable max filter)
      const tmp = new Float32Array(n);
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          let m = 0;
          const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
          for (let k = x0; k <= x1; k++) {
            const v = alpha[row + k];
            if (v > m) m = v;
          }
          tmp[row + x] = m;
        }
      }
      for (let y = 0; y < h; y++) {
        const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
        const row = y * w;
        for (let x = 0; x < w; x++) {
          let m = 0;
          for (let k = y0; k <= y1; k++) {
            const v = tmp[k * w + x];
            if (v > m) m = v;
          }
          alpha[row + x] = m;
        }
      }
    }

    const img = inkCtx.createImageData(w, h);
    const out = img.data;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const a = alpha[i];
      if (a <= 0.004) continue;               // transparent background
      out[j] = INK.r;
      out[j + 1] = INK.g;
      out[j + 2] = INK.b;
      out[j + 3] = Math.round(a * 255);
    }
    inkCtx.putImageData(img, 0, 0);

    overlay.style.mixBlendMode = 'normal';   // transparent ink canvas: no blend needed
    octx.clearRect(0, 0, srcW, srcH);
    octx.drawImage(inkCanvas, 0, 0);
  }

  /* ------------------------------------------------------------
     Image sources: file / clipboard
  ------------------------------------------------------------ */
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image load failed'));
      img.src = src;
    });
  }

  function adoptImage(img) {
    if (!setTemplateImage(img)) {
      showToast('이미지를 열 수 없어요. 다른 사진으로 해보세요');
      return;
    }
    closePasteHelper();
    closeSheet();
    if (state.screen === 'landing') {
      openStage({ lightbox: false });
    } else {
      fitOverlayBase();
      applyTransform();
      syncUI();
      renderOverlay();
    }
  }

  async function useBlob(blob, okMessage) {
    if (!blob || (blob.type && !blob.type.startsWith('image/'))) {
      showToast('이미지 파일이 아니에요');
      return;
    }
    let url = null;
    try {
      url = URL.createObjectURL(blob);
      const img = await loadImage(url);
      adoptImage(img);
      if (okMessage !== false) showToast(okMessage || '도안을 불러왔어요');
      try { await rememberRecentImage(img, blob); } catch (e) {}
    } catch (err) {
      showToast('이미지를 열 수 없어요. 다른 사진으로 해보세요');
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  /* ------------------------------------------------------------
     Recent images — stored only on this device
     (IndexedDB preferred; localStorage / memory fallback)
  ------------------------------------------------------------ */
  const RECENT_MAX = 6;
  const RECENT_MAX_SIDE = 1000;
  const RECENT_DB_NAME = 'trace-sketch-recent';
  const RECENT_STORE = 'images';
  const RECENT_LS_KEY = 'trace-sketch-recent-v1';

  let recent = [];               // newest first
  let recentMode = 'memory';     // 'idb' | 'ls' | 'memory'
  let recentDb = null;
  const recentUrls = new Map();  // id -> object URL for thumbnails

  function isRecentRecord(r) {
    return !!r && typeof r.id === 'string' && typeof r.addedAt === 'number' &&
      ((typeof Blob !== 'undefined' && r.blob instanceof Blob) ||
       (typeof r.dataUrl === 'string' && r.dataUrl.length > 0));
  }

  function openRecentDB() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window) || !window.indexedDB) {
        reject(new Error('indexedDB unavailable'));
        return;
      }
      let req;
      try { req = window.indexedDB.open(RECENT_DB_NAME, 1); }
      catch (err) { reject(err); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(RECENT_STORE)) {
          db.createObjectStore(RECENT_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('indexedDB open failed'));
      req.onblocked = () => reject(new Error('indexedDB blocked'));
    });
  }

  function idbGetAll(db) {
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(RECENT_STORE, 'readonly'); }
      catch (err) { reject(err); return; }
      const req = tx.objectStore(RECENT_STORE).getAll();
      req.onsuccess = () => resolve(Array.from(req.result || []));
      req.onerror = () => reject(req.error || new Error('indexedDB read failed'));
    });
  }

  function idbReplaceAll(db, list) {
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(RECENT_STORE, 'readwrite'); }
      catch (err) { reject(err); return; }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('indexedDB write failed'));
      tx.onabort = () => reject(tx.error || new Error('indexedDB write aborted'));
      try {
        const store = tx.objectStore(RECENT_STORE);
        store.clear();
        for (const r of list) {
          if (!r.blob) continue;
          store.put({
            id: r.id,
            hash: r.hash,
            addedAt: r.addedAt,
            w: r.w,
            h: r.h,
            type: r.type,
            blob: r.blob,
          });
        }
      } catch (err) {
        try { tx.abort(); } catch (e) {}
        reject(err);
      }
    });
  }

  function canUseLocalStorage() {
    try {
      const k = RECENT_LS_KEY + '-probe';
      window.localStorage.setItem(k, '1');
      window.localStorage.removeItem(k);
      return true;
    } catch (err) {
      return false;
    }
  }

  function blobToDataURL(blob) {
    return new Promise((resolve) => {
      try {
        const fr = new FileReader();
        fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : '');
        fr.onerror = () => resolve('');
        fr.readAsDataURL(blob);
      } catch (err) { resolve(''); }
    });
  }

  async function loadRecent() {
    try {
      const db = await openRecentDB();
      try {
        const all = await idbGetAll(db);
        recentDb = db;
        recentMode = 'idb';
        recent = all.filter(isRecentRecord)
          .sort((a, b) => b.addedAt - a.addedAt)
          .slice(0, RECENT_MAX);
        return;
      } catch (err) {
        try { db.close(); } catch (e) {}
      }
    } catch (err) { /* blocked / private mode → fall through */ }

    if (canUseLocalStorage()) {
      try {
        const raw = window.localStorage.getItem(RECENT_LS_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        recent = Array.isArray(arr)
          ? arr.filter(isRecentRecord).sort((a, b) => b.addedAt - a.addedAt).slice(0, RECENT_MAX)
          : [];
        recentMode = 'ls';
        return;
      } catch (err) { /* corrupt entry → start clean */ }
    }
    recent = [];
    recentMode = 'memory';
  }

  async function saveRecent() {
    if (recentMode === 'idb' && recentDb) {
      try {
        await idbReplaceAll(recentDb, recent);
        return;
      } catch (err) {
        try { recentDb.close(); } catch (e) {}
        recentDb = null;
        recentMode = canUseLocalStorage() ? 'ls' : 'memory';
      }
    }
    if (recentMode === 'ls') {
      try {
        const list = [];
        for (const r of recent) {
          const dataUrl = r.dataUrl || (r.blob ? await blobToDataURL(r.blob) : '');
          if (!dataUrl) continue;
          list.push({ id: r.id, hash: r.hash, addedAt: r.addedAt, w: r.w, h: r.h, type: r.type, dataUrl });
        }
        window.localStorage.setItem(RECENT_LS_KEY, JSON.stringify(list));
        recent = list;
        return;
      } catch (err) {
        recentMode = 'memory';
      }
    }
  }

  async function hashBlob(blob) {
    try {
      if (window.crypto && window.crypto.subtle && typeof blob.arrayBuffer === 'function') {
        const buf = await blob.arrayBuffer();
        const digest = await window.crypto.subtle.digest('SHA-256', buf);
        return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
      }
    } catch (err) { /* fall through to byte hash */ }
    try {
      const buf = await blob.arrayBuffer();
      const u8 = new Uint8Array(buf);
      let h1 = 2166136261, h2 = 5381;
      for (let i = 0; i < u8.length; i++) {
        h1 = Math.imul(h1 ^ u8[i], 16777619) >>> 0;
        h2 = (Math.imul(h2, 33) + u8[i]) >>> 0;
      }
      return 'b' + u8.length.toString(16) + '-' + h1.toString(16) + '-' + h2.toString(16);
    } catch (err) {
      return 'r' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    }
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b || null), type, quality);
      } catch (err) { resolve(null); }
    });
  }

  async function compressRecentImage(img) {
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) return null;
    const k = Math.min(1, RECENT_MAX_SIDE / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * k));
    const h = Math.max(1, Math.round(natH * k));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);

    let hasAlpha = false;
    try {
      const data = ctx.getImageData(0, 0, w, h).data;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 250) { hasAlpha = true; break; }
      }
    } catch (err) { hasAlpha = !!(img.src && img.src.startsWith('data:image/png')); }

    let blob = null;
    if (hasAlpha) {
      blob = await canvasToBlob(c, 'image/png');
    } else {
      blob = await canvasToBlob(c, 'image/jpeg', 0.85) || await canvasToBlob(c, 'image/png');
    }
    if (!blob) return null;
    return { blob, w, h };
  }

  async function rememberRecentImage(img, sourceBlob) {
    try {
      const packed = await compressRecentImage(img);
      if (!packed) return;
      const hash = sourceBlob ? await hashBlob(sourceBlob) : 'img-' + Date.now().toString(36);
      const rec = {
        id: hash,
        hash,
        addedAt: Date.now(),
        w: packed.w,
        h: packed.h,
        type: packed.blob.type,
      };
      if (recentMode === 'ls') rec.dataUrl = await blobToDataURL(packed.blob);
      else rec.blob = packed.blob;
      recent = [rec, ...recent.filter((r) => r.id !== hash)].slice(0, RECENT_MAX);
      await saveRecent();
      renderRecent();
    } catch (err) { /* storage is a convenience; never break loading */ }
  }

  async function touchRecent(id) {
    const idx = recent.findIndex((r) => r.id === id);
    if (idx < 0) return;
    if (idx > 0) {
      const [rec] = recent.splice(idx, 1);
      rec.addedAt = Date.now();
      recent.unshift(rec);
    } else {
      recent[0].addedAt = Date.now();
    }
    await saveRecent();
    renderRecent();
  }

  async function removeRecent(id) {
    recent = recent.filter((r) => r.id !== id);
    await saveRecent();
    renderRecent();
  }

  async function clearRecent() {
    recent = [];
    await saveRecent();
    renderRecent();
  }

  function recentSourceUrl(rec) {
    if (rec.dataUrl) return rec.dataUrl;
    if (!rec.blob) return '';
    let u = recentUrls.get(rec.id);
    if (!u) {
      u = URL.createObjectURL(rec.blob);
      recentUrls.set(rec.id, u);
    }
    return u;
  }

  function revokeRecentUrls() {
    recentUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
    recentUrls.clear();
  }

  function makeRemoveButton(id) {
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'recent-remove';
    rm.dataset.recentRemove = id;
    rm.setAttribute('aria-label', '최근 도안에서 지우기');
    rm.innerHTML = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    return rm;
  }

  function renderRecent() {
    revokeRecentUrls();
    const has = recent.length > 0;

    if (recentStrip) {
      recentStrip.innerHTML = '';
      recentStrip.hidden = !has;
      recent.forEach((rec) => {
        const url = recentSourceUrl(rec);
        if (!url) return;
        const item = document.createElement('div');
        item.className = 'recent-item';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'recent-thumb';
        btn.dataset.recentId = rec.id;
        btn.setAttribute('aria-label', '최근 도안 불러오기');
        const img = document.createElement('img');
        img.src = url;
        img.alt = '';
        img.decoding = 'async';
        btn.appendChild(img);
        item.appendChild(btn);
        item.appendChild(makeRemoveButton(rec.id));
        recentStrip.appendChild(item);
      });
    }
    if (recentEmpty) recentEmpty.hidden = has;
    if (recentClear) recentClear.hidden = !has;

    if (sheetRecent) {
      sheetRecent.innerHTML = '';
      sheetRecent.hidden = !has;
      recent.forEach((rec) => {
        const url = recentSourceUrl(rec);
        if (!url) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sheet-recent-item';
        btn.dataset.recentId = rec.id;
        btn.setAttribute('aria-label', '최근 도안 불러오기');
        const img = document.createElement('img');
        img.src = url;
        img.alt = '';
        img.decoding = 'async';
        btn.appendChild(img);
        sheetRecent.appendChild(btn);
      });
    }
    if (sheetRecentLabel) sheetRecentLabel.hidden = !has;
  }

  async function useRecent(id) {
    const rec = recent.find((r) => r.id === id);
    if (!rec) return;
    let url = rec.dataUrl || '';
    let tempUrl = null;
    if (!url && rec.blob) {
      tempUrl = URL.createObjectURL(rec.blob);
      url = tempUrl;
    }
    if (!url) return;
    try {
      const img = await loadImage(url);
      adoptImage(img);
      showToast('최근 도안을 불러왔어요');
      await touchRecent(id);
    } catch (err) {
      showToast('이미지를 열 수 없어요. 다른 사진으로 해보세요');
    } finally {
      if (tempUrl) URL.revokeObjectURL(tempUrl);
    }
  }

  /* ------------------------------------------------------------
     Clipboard paste
  ------------------------------------------------------------ */
  async function pasteFromClipboard() {
    if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const type = item.types.find((t) => t.startsWith('image/'));
          if (type) {
            const blob = await item.getType(type);
            await useBlob(blob, '복사한 이미지를 불러왔어요');
            return;
          }
        }
        showToast('클립보드에 이미지가 없어요');
        return;
      } catch (err) {
        /* NotAllowedError / unsupported → show manual paste helper */
      }
    }
    openPasteFallback();
  }

  function openPasteFallback() {
    pasteHelper.hidden = false;
    pasteZone.innerHTML = '';
    setTimeout(() => {
      try { pasteZone.focus(); } catch (err) {}
    }, 200);
  }

  function closePasteHelper() {
    pasteHelper.hidden = true;
    pasteZone.innerHTML = '';
  }

  document.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd) return;
    const items = cd.items ? Array.from(cd.items) : [];
    let file = null;
    for (const it of items) {
      if (it.kind === 'file' && it.type && it.type.startsWith('image/')) {
        file = it.getAsFile();
        if (file) break;
      }
    }
    if (!file && cd.files && cd.files.length) {
      for (const f of Array.from(cd.files)) {
        if (f.type.startsWith('image/')) { file = f; break; }
      }
    }
    if (file) {
      e.preventDefault();
      closePasteHelper();
      useBlob(file, '붙여넣은 이미지를 불러왔어요');
    }
  });

  pasteClose.addEventListener('click', closePasteHelper);
  pasteHelper.addEventListener('click', (e) => { if (e.target === pasteHelper) closePasteHelper(); });

  /* ------------------------------------------------------------
     Drag & drop
  ------------------------------------------------------------ */
  let dragDepth = 0;
  function hasFiles(e) {
    const dt = e.dataTransfer;
    if (!dt) return false;
    if (dt.types) {
      for (const t of Array.from(dt.types)) {
        if (t === 'Files') return true;
      }
    }
    return false;
  }
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    dropVeil.hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropVeil.hidden = true;
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropVeil.hidden = true;
    const files = e.dataTransfer ? Array.from(e.dataTransfer.files) : [];
    const img = files.find((f) => f.type.startsWith('image/')) || files[0];
    if (img) useBlob(img, '도안을 불러왔어요');
  });

  /* ------------------------------------------------------------
     Camera
  ------------------------------------------------------------ */
  let stream = null;
  let videoTrack = null;
  let camRequestId = 0;
  let torchSupported = false;
  let nativeZoom = null;

  const isIOS = /iP(hone|ad|od)/.test(navigator.platform || '') ||
    (navigator.userAgent.includes('Mac') && 'ontouchend' in document) ||
    /iPhone|iPad|iPod/.test(navigator.userAgent);

  function torchHint() {
    return isIOS ? '아이폰 웹에서는 플래시가 제한돼요' : '이 기기에서는 플래시를 쓸 수 없어요';
  }

  function showFallback(kind) {
    if (state.lightbox) return;
    camFallback.hidden = false;
    btnRetryCam.hidden = false;
    if (kind === 'loading') {
      fbTitle.textContent = '카메라를 켜는 중이에요';
      fbDesc.textContent = '잠시만 기다려 주세요.';
      btnRetryCam.hidden = true;
    } else if (kind === 'denied') {
      fbTitle.textContent = '카메라 권한이 필요해요';
      fbDesc.textContent = '브라우저 주소창 옆의 카메라 권한을 허용한 뒤 다시 시도해 주세요. 도안은 이 화면에서 그대로 조정해 볼 수 있어요.';
    } else if (kind === 'notfound') {
      fbTitle.textContent = '카메라를 찾을 수 없어요';
      fbDesc.textContent = '카메라가 없는 기기예요. 도안 배치와 선화 변환은 그대로 써 볼 수 있어요.';
    } else if (kind === 'busy') {
      fbTitle.textContent = '카메라를 다른 앱이 쓰고 있어요';
      fbDesc.textContent = '다른 앱을 닫고 다시 시도해 주세요.';
    } else {
      fbTitle.textContent = '카메라를 열 수 없어요';
      fbDesc.textContent = '잠시 후 다시 시도해 주세요. 도안 배치와 선화 변환은 그대로 쓸 수 있어요.';
    }
  }

  async function startCamera() {
    if (state.lightbox) return;
    const myId = ++camRequestId;

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      state.camStatus = 'failed';
      showFallback('failed');
      return;
    }

    state.camStatus = 'requesting';
    showFallback('loading');

    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });

      // stale request (left the screen or switched to lightbox while waiting)
      if (myId !== camRequestId || state.screen !== 'stage' || state.lightbox) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }

      stream = s;
      video.srcObject = s;
      try { await video.play(); } catch (e) { /* autoplay handled by muted+playsinline */ }

      videoTrack = s.getVideoTracks()[0] || null;
      state.camStatus = 'live';
      camFallback.hidden = true;
      state.torch = false;
      els.btnTorch.classList.remove('is-on');

      detectCameraCaps();
      applyZoom(state.zoom);
    } catch (err) {
      if (myId !== camRequestId) return;
      state.camStatus = 'failed';
      const name = (err && err.name) || '';
      if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
        showFallback('denied');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
        showFallback('notfound');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        showFallback('busy');
      } else {
        showFallback('failed');
      }
    }
  }

  function stopCamera() {
    camRequestId++;
    if (stream) {
      stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} });
    }
    stream = null;
    videoTrack = null;
    try { video.pause(); } catch (e) {}
    video.srcObject = null;
    video.style.transform = 'none';
    state.camStatus = 'idle';
    state.torch = false;
    torchSupported = false;
    nativeZoom = null;
    els.btnTorch.classList.remove('is-on');
  }

  function detectCameraCaps() {
    let caps = {};
    try { caps = (videoTrack && videoTrack.getCapabilities && videoTrack.getCapabilities()) || {}; } catch (e) {}
    torchSupported = !!caps.torch;
    const z = caps.zoom;
    nativeZoom = (z && typeof z.max === 'number' && typeof z.min === 'number' && z.max > z.min) ? z : null;
    els.btnTorch.classList.toggle('is-unsupported', !torchSupported);
  }

  async function toggleTorch() {
    if (!videoTrack || !torchSupported) {
      showToast(torchHint());
      return;
    }
    const next = !state.torch;
    try {
      await videoTrack.applyConstraints({ advanced: [{ torch: next }] });
      state.torch = next;
      els.btnTorch.classList.toggle('is-on', next);
    } catch (err) {
      torchSupported = false;
      els.btnTorch.classList.add('is-unsupported');
      els.btnTorch.classList.remove('is-on');
      state.torch = false;
      showToast(torchHint());
    }
  }

  function applyCssZoom(z) {
    video.style.transform = z === 1 ? 'none' : 'scale(' + z + ')';
  }

  function applyZoom(z) {
    state.zoom = z;
    els.zoomBtns.forEach((b) => b.classList.toggle('is-active', Number(b.dataset.zoom) === z));
    if (state.lightbox || !videoTrack) return;

    if (nativeZoom && z >= nativeZoom.min && z <= nativeZoom.max) {
      videoTrack.applyConstraints({ advanced: [{ zoom: z }] })
        .then(() => { video.style.transform = 'none'; })
        .catch(() => { nativeZoom = null; applyCssZoom(z); });
    } else {
      applyCssZoom(z);
    }
  }

  /* ------------------------------------------------------------
     Screen navigation
  ------------------------------------------------------------ */
  function openStage(opts) {
    const lightbox = !!(opts && opts.lightbox);
    state.lightbox = lightbox;
    state.screen = 'stage';

    landing.hidden = true;
    stage.hidden = false;
    document.body.classList.add('in-stage');
    window.scrollTo(0, 0);

    if (lightbox) {
      stopCamera();
      camFallback.hidden = true;
    } else {
      camFallback.hidden = true;
      startCamera();
    }

    fitOverlayBase();
    syncUI();
    applyTransform();

    if (state.hasTemplate) {
      if (!hintShown) {
        hintShown = true;
        setTimeout(() => {
          if (state.screen === 'stage' && !state.locked) {
            showToast('한 손가락으로 옮기고, 두 손가락으로 확대·회전해요', 2800);
          }
        }, 700);
      }
    } else {
      showToast(lightbox ? '배경을 하얗게 켰어요. 도안을 불러와 주세요' : '도안을 불러와 주세요');
    }
  }

  function goHome() {
    stopCamera();
    closeSheet();
    state.screen = 'landing';
    state.lightbox = false;
    stage.hidden = true;
    landing.hidden = false;
    document.body.classList.remove('in-stage');
    syncUI();
  }

  /* ------------------------------------------------------------
     UI sync
  ------------------------------------------------------------ */
  function syncUI() {
    stage.classList.toggle('has-template', state.hasTemplate);
    stage.classList.toggle('is-locked', state.locked);
    stage.classList.toggle('is-lightbox', state.lightbox);

    els.modeOriginal.classList.toggle('is-active', state.mode === 'original');
    els.modeLineart.classList.toggle('is-active', state.mode === 'lineart');
    els.modeOriginal.setAttribute('aria-selected', String(state.mode === 'original'));
    els.modeLineart.setAttribute('aria-selected', String(state.mode === 'lineart'));

    els.btnWhiteLess.hidden = state.mode === 'lineart';
    els.btnWhiteLess.classList.toggle('is-on', state.whiteLess);
    els.btnWhiteLess.setAttribute('aria-pressed', String(state.whiteLess));
    els.lineartRow.hidden = state.mode !== 'lineart';

    els.btnFlip.classList.toggle('is-active', state.flip);
    els.btnFlip.setAttribute('aria-pressed', String(state.flip));
    els.btnHide.classList.toggle('is-active', state.hidden);
    els.btnHide.setAttribute('aria-pressed', String(state.hidden));
    els.btnLock.classList.toggle('is-active', state.locked);
    els.btnLock.setAttribute('aria-pressed', String(state.locked));

    overlay.classList.toggle('is-hidden', state.hidden);
    els.opacityVal.textContent = Math.round(state.opacity * 100) + '%';

    stageEmpty.hidden = state.hasTemplate;

    const parts = [];
    if (state.locked) parts.push('잠금됨');
    if (state.hidden) parts.push('도안 숨김');
    if (state.lightbox) parts.push('조명 모드');
    els.stateChip.hidden = parts.length === 0;
    els.stateChip.textContent = parts.join(' · ');
  }

  /* ------------------------------------------------------------
     Gestures: 1-finger move, 2-finger pinch/rotate/move, wheel zoom
  ------------------------------------------------------------ */
  const pointers = new Map();
  let gesture = null;

  function nudgeLocked() {
    const now = Date.now();
    if (now - lastLockNudge < 1800) return;
    lastLockNudge = now;
    showToast('잠겨 있어요. 잠금을 풀면 도안을 움직일 수 있어요');
  }

  function captureBaseline() {
    const pts = Array.from(pointers.values());
    if (pts.length === 1) {
      gesture = { type: 'drag', last: { x: pts[0].x, y: pts[0].y } };
    } else if (pts.length >= 2) {
      const a = pts[0], b = pts[1];
      const dx = b.x - a.x, dy = b.y - a.y;
      gesture = {
        type: 'pinch',
        startDist: Math.hypot(dx, dy) || 1,
        startAngle: Math.atan2(dy, dx),
        mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        start: { x: state.x, y: state.y, scale: state.scale, rot: state.rot },
      };
    } else {
      gesture = null;
    }
  }

  function onPointerDown(e) {
    if (!state.hasTemplate) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    if (state.locked) {
      nudgeLocked();
      return;
    }
    try { gestureLayer.setPointerCapture(e.pointerId); } catch (err) {}
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    stage.classList.add('is-dragging');
    captureBaseline();
  }

  function onPointerMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!gesture || state.locked) return;
    const pts = Array.from(pointers.values());

    if (gesture.type === 'drag' && pts.length === 1) {
      const p = pts[0];
      state.x += p.x - gesture.last.x;
      state.y += p.y - gesture.last.y;
      gesture.last = { x: p.x, y: p.y };
      applyTransform();
    } else if (gesture.type === 'pinch' && pts.length >= 2) {
      const a = pts[0], b = pts[1];
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ang = Math.atan2(dy, dx);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };

      const k = clamp(dist / gesture.startDist, 0.2, 8);
      const dAng = ang - gesture.startAngle;
      const newScale = clamp(gesture.start.scale * k, 0.12, 8);
      const newRot = gesture.start.rot + dAng * 180 / Math.PI;

      // keep content anchored under the moving midpoint
      const vw = window.innerWidth, vh = window.innerHeight;
      const cx = vw / 2 + gesture.start.x;
      const cy = vh / 2 + gesture.start.y;
      const vx = cx - gesture.mid.x;
      const vy = cy - gesture.mid.y;
      const kk = newScale / gesture.start.scale;
      const cos = Math.cos(dAng), sin = Math.sin(dAng);
      const rx = (vx * cos - vy * sin) * kk;
      const ry = (vx * sin + vy * cos) * kk;

      state.scale = newScale;
      state.rot = newRot;
      state.x = (mid.x + rx) - vw / 2;
      state.y = (mid.y + ry) - vh / 2;
      applyTransform();
    }
  }

  function onPointerUp(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    try { gestureLayer.releasePointerCapture(e.pointerId); } catch (err) {}
    if (pointers.size === 0) {
      gesture = null;
      stage.classList.remove('is-dragging');
    } else {
      captureBaseline();
    }
  }

  function zoomAt(px, py, factor) {
    const vw = window.innerWidth, vh = window.innerHeight;
    const newScale = clamp(state.scale * factor, 0.12, 8);
    const k = newScale / state.scale;
    const cx = vw / 2 + state.x, cy = vh / 2 + state.y;
    const vx = cx - px, vy = cy - py;
    state.scale = newScale;
    state.x = (px + vx * k) - vw / 2;
    state.y = (py + vy * k) - vh / 2;
    applyTransform();
  }

  function onWheel(e) {
    if (!state.hasTemplate || state.screen !== 'stage') return;
    if (e.target.closest && e.target.closest('.dock, .sheet, .hud-top')) return;
    e.preventDefault();
    if (state.locked) { nudgeLocked(); return; }
    const k = e.ctrlKey ? 0.01 : 0.0016;
    zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * k));
  }

  gestureLayer.addEventListener('pointerdown', onPointerDown);
  gestureLayer.addEventListener('pointermove', onPointerMove);
  gestureLayer.addEventListener('pointerup', onPointerUp);
  gestureLayer.addEventListener('pointercancel', onPointerUp);
  gestureLayer.addEventListener('lostpointercapture', onPointerUp);
  window.addEventListener('wheel', onWheel, { passive: false });
  gestureLayer.addEventListener('contextmenu', (e) => e.preventDefault());
  ['gesturestart', 'gesturechange', 'gestureend'].forEach((evt) => {
    document.addEventListener(evt, (e) => { if (state.screen === 'stage') e.preventDefault(); }, { passive: false });
  });

  /* ------------------------------------------------------------
     Sheet (도안 바꾸기)
  ------------------------------------------------------------ */
  function openSheet() {
    sheetBackdrop.hidden = false;
    sheet.classList.add('is-open');
  }
  function closeSheet() {
    sheet.classList.remove('is-open');
    sheetBackdrop.hidden = true;
  }

  /* ------------------------------------------------------------
     Event wiring
  ------------------------------------------------------------ */
  els.btnStart.addEventListener('click', () => openStage({ lightbox: false }));
  els.btnLightbox.addEventListener('click', () => openStage({ lightbox: true }));
  els.btnHome.addEventListener('click', goHome);
  btnRetryCam.addEventListener('click', startCamera);
  els.btnTorch.addEventListener('click', toggleTorch);
  els.zoomBtns.forEach((b) => {
    b.addEventListener('click', () => applyZoom(Number(b.dataset.zoom)));
  });

  fileInput.addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) useBlob(f, '도안을 불러왔어요');
  });

  $$('.js-paste').forEach((b) => b.addEventListener('click', pasteFromClipboard));

  // recent images (stored on this device only)
  if (recentStrip) {
    recentStrip.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-recent-remove]');
      if (rm) {
        e.preventDefault();
        e.stopPropagation();
        removeRecent(rm.dataset.recentRemove);
        return;
      }
      const th = e.target.closest('[data-recent-id]');
      if (th) useRecent(th.dataset.recentId);
    });
  }
  if (recentClear) recentClear.addEventListener('click', () => clearRecent());
  if (sheetRecent) {
    sheetRecent.addEventListener('click', (e) => {
      const th = e.target.closest('[data-recent-id]');
      if (th) useRecent(th.dataset.recentId);
    });
  }
  loadRecent().then(renderRecent).catch(() => renderRecent());

  // segmented mode
  els.modeOriginal.addEventListener('click', () => {
    if (state.mode === 'original') return;
    state.mode = 'original';
    syncUI();
    renderOverlay();
  });
  els.modeLineart.addEventListener('click', () => {
    if (state.mode === 'lineart') return;
    state.mode = 'lineart';
    overlay.style.mixBlendMode = 'normal';
    syncUI();
    scheduleLineArt();
  });

  els.btnWhiteLess.addEventListener('click', () => {
    state.whiteLess = !state.whiteLess;
    syncUI();
    if (state.mode === 'original') renderOverlay();
    showToast(state.whiteLess ? '흰 배경을 지우고 도안만 보여요' : '원본 사진 그대로 보여요');
  });

  els.lineThickness.addEventListener('input', () => {
    paintRange(els.lineThickness);
    scheduleLineArt();
  });
  els.lineStrength.addEventListener('input', () => {
    paintRange(els.lineStrength);
    scheduleLineArt();
  });

  els.opacity.addEventListener('input', () => {
    state.opacity = clamp(Number(els.opacity.value), 0, 100) / 100;
    paintRange(els.opacity);
    applyTransform();
    els.opacityVal.textContent = Math.round(state.opacity * 100) + '%';
  });

  els.btnFlip.addEventListener('click', () => {
    state.flip = !state.flip;
    applyTransform();
    syncUI();
  });

  els.btnHide.addEventListener('click', () => {
    state.hidden = !state.hidden;
    applyTransform();
    syncUI();
  });

  els.btnLock.addEventListener('click', () => {
    state.locked = !state.locked;
    syncUI();
    showToast(state.locked ? '도안을 잠갔어요. 터치해도 움직이지 않아요' : '잠금을 풀었어요');
  });

  els.btnReset.addEventListener('click', () => {
    resetTransform();
    showToast('처음 위치로 되돌렸어요');
  });

  els.btnChange.addEventListener('click', openSheet);
  sheetBackdrop.addEventListener('click', closeSheet);

  /* paste-zone: keep it empty after a manual paste */
  pasteZone.addEventListener('input', () => {
    if (pasteZone.textContent.trim() && !pasteZone.querySelector('img')) {
      // pasted as plain text — clear it so the hint stays clean
      pasteZone.textContent = '';
    }
  });

  window.addEventListener('resize', () => {
    if (state.screen !== 'stage') return;
    fitOverlayBase();
  });
  window.addEventListener('orientationchange', () => {
    setTimeout(() => { if (state.screen === 'stage') fitOverlayBase(); }, 250);
  });

  // initial range paints
  [els.opacity, els.lineThickness, els.lineStrength].forEach(paintRange);

  // keep the toast floating just above the dock whatever its height is
  function syncToastOffset() {
    const h = dock.getBoundingClientRect().height || 170;
    toastEl.style.setProperty('--toast-offset', (h + 24) + 'px');
  }
  syncToastOffset();
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(syncToastOffset).observe(dock);
  } else {
    window.addEventListener('resize', syncToastOffset);
  }

  syncUI();
})();
