(function () {
  'use strict';

  var MAX_SIDE = 1700;      // working resolution cap (long side)
  var MAX_PIXELS = 2600000;

  var el = function (id) { return document.getElementById(id); };
  var drop = el('drop'), fileInput = el('file'), pickBtn = el('pickBtn');
  var editor = el('editor'), uploadCard = el('uploadCard'), stage = el('stage');
  var baseCv = el('baseCv'), maskCv = el('maskCv');
  var bctx = baseCv.getContext('2d', { willReadFrequently: true });
  var mctx = maskCv.getContext('2d', { willReadFrequently: true });
  var brush = el('brush'), brushVal = el('brushVal');
  var eraseBtn = el('eraseBtn'), undoBtn = el('undoBtn'), clearBtn = el('clearBtn');
  var resetBtn = el('resetBtn'), dlBtn = el('dlBtn'), compareBtn = el('compareBtn');
  var modeFast = el('modeFast'), modeSmart = el('modeSmart'), modeHint = el('modeHint');
  var prog = el('prog'), progBar = el('progBar'), statusEl = el('status'), toastEl = el('toast');

  var state = {
    w: 0, h: 0,
    strokes: [],        // [{r: radius, pts:[[x,y],...]}]
    drawing: null,
    original: null,     // ImageData of the loaded image
    current: null,      // ImageData currently shown (after erases)
    snapshot: null,     // ImageData before the last erase (for undo)
    brushPx: 38,
    scale: 1,           // display px -> canvas px
    busy: false,
    showingOriginal: false,
    fileName: 'clean',
    mime: 'image/png',
    worker: null,
    smartWorker: null,
    mode: 'fast'
  };

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { toastEl.classList.remove('show'); }, 2200);
  }

  function setStatus(msg) { statusEl.textContent = msg; }

  function setBusy(on, pct) {
    state.busy = on;
    eraseBtn.disabled = on;
    undoBtn.disabled = on;
    clearBtn.disabled = on;
    resetBtn.disabled = on;
    dlBtn.disabled = on || !state.current;
    prog.style.display = on ? 'block' : 'none';
    if (typeof pct === 'number') progBar.style.width = Math.round(pct * 100) + '%';
  }

  /* ---------- loading ---------- */
  function loadFile(file) {
    if (!file || !/^image\//.test(file.type)) { toast('اختار صورة من فضلك'); return; }
    state.fileName = (file.name || 'photo').replace(/\.[^.]+$/, '');
    state.mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      var w = img.naturalWidth, h = img.naturalHeight;
      var s = Math.min(1, MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)));
      state.w = Math.max(1, Math.round(w * s));
      state.h = Math.max(1, Math.round(h * s));
      baseCv.width = state.w; baseCv.height = state.h;
      maskCv.width = state.w; maskCv.height = state.h;
      bctx.clearRect(0, 0, state.w, state.h);
      bctx.drawImage(img, 0, 0, state.w, state.h);
      state.original = bctx.getImageData(0, 0, state.w, state.h);
      state.current = state.original;
      state.snapshot = null;
      state.strokes = [];
      mctx.clearRect(0, 0, state.w, state.h);
      URL.revokeObjectURL(url);
      uploadCard.style.display = 'none';
      editor.style.display = 'block';
      dlBtn.disabled = false;
      setStatus('حدد الحاجة اللي عايز تشيلها بإصبعك، وبعدين اضغط «امسح».');
      syncBrush();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    img.onerror = function () { toast('الصورة دي مش مقروءة، جرّب صورة تانية'); URL.revokeObjectURL(url); };
    img.src = url;
  }

  pickBtn.addEventListener('click', function (e) { e.stopPropagation(); fileInput.click(); });
  drop.addEventListener('click', function () { fileInput.click(); });
  fileInput.addEventListener('change', function () { if (fileInput.files[0]) loadFile(fileInput.files[0]); fileInput.value = ''; });
  ['dragenter', 'dragover'].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('hot'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('hot'); });
  });
  drop.addEventListener('drop', function (e) {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]);
  });
  document.addEventListener('paste', function (e) {
    var items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (var i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image') === 0) { loadFile(items[i].getAsFile()); break; }
    }
  });

  /* ---------- brush ---------- */
  function syncBrush() {
    state.brushPx = +brush.value;
    brushVal.textContent = brush.value;
  }
  brush.addEventListener('input', syncBrush);

  function pos(e) {
    var rect = maskCv.getBoundingClientRect();
    return [
      (e.clientX - rect.left) * (maskCv.width / rect.width),
      (e.clientY - rect.top) * (maskCv.height / rect.height)
    ];
  }

  function paintStroke(stroke) {
    mctx.save();
    mctx.strokeStyle = 'rgba(255,64,96,.62)';
    mctx.fillStyle = 'rgba(255,64,96,.62)';
    mctx.lineWidth = stroke.r * 2;
    mctx.lineCap = 'round';
    mctx.lineJoin = 'round';
    var pts = stroke.pts;
    if (pts.length === 1) {
      mctx.beginPath();
      mctx.arc(pts[0][0], pts[0][1], stroke.r, 0, Math.PI * 2);
      mctx.fill();
    } else {
      mctx.beginPath();
      mctx.moveTo(pts[0][0], pts[0][1]);
      for (var i = 1; i < pts.length; i++) mctx.lineTo(pts[i][0], pts[i][1]);
      mctx.stroke();
    }
    mctx.restore();
  }

  function redrawMask() {
    mctx.clearRect(0, 0, maskCv.width, maskCv.height);
    for (var i = 0; i < state.strokes.length; i++) paintStroke(state.strokes[i]);
  }

  maskCv.addEventListener('pointerdown', function (e) {
    if (state.busy || !state.original) return;
    maskCv.setPointerCapture(e.pointerId);
    state.drawing = { r: state.brushPx / 2, pts: [pos(e)] };
    paintStroke(state.drawing);
    e.preventDefault();
  });
  maskCv.addEventListener('pointermove', function (e) {
    if (!state.drawing) return;
    var p = pos(e);
    var pts = state.drawing.pts;
    var last = pts[pts.length - 1];
    if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 1.2) return;
    pts.push(p);
    /* draw only the new segment for speed */
    mctx.save();
    mctx.strokeStyle = 'rgba(255,64,96,.62)';
    mctx.lineWidth = state.drawing.r * 2;
    mctx.lineCap = 'round';
    mctx.lineJoin = 'round';
    mctx.beginPath();
    mctx.moveTo(last[0], last[1]);
    mctx.lineTo(p[0], p[1]);
    mctx.stroke();
    mctx.restore();
    e.preventDefault();
  });
  function endStroke(e) {
    if (!state.drawing) return;
    state.strokes.push(state.drawing);
    state.drawing = null;
    if (e && e.preventDefault) e.preventDefault();
  }
  maskCv.addEventListener('pointerup', endStroke);
  maskCv.addEventListener('pointercancel', endStroke);
  maskCv.addEventListener('pointerleave', endStroke);

  /* ---------- actions ---------- */
  undoBtn.addEventListener('click', function () {
    if (state.busy) return;
    if (state.strokes.length) {
      state.strokes.pop();
      redrawMask();
      setStatus('شلت آخر خط.');
      return;
    }
    if (state.snapshot) {
      state.current = state.snapshot;
      state.snapshot = null;
      bctx.putImageData(state.current, 0, 0);
      setStatus('رجّعت الصورة قبل آخر مسحة.');
      return;
    }
    setStatus('مفيش حاجة أتراجع عنها.');
  });

  clearBtn.addEventListener('click', function () {
    if (state.busy) return;
    state.strokes = [];
    state.drawing = null;
    mctx.clearRect(0, 0, maskCv.width, maskCv.height);
    setStatus('مسحت التحديد.');
  });

  resetBtn.addEventListener('click', function () {
    if (state.busy || !state.original) return;
    state.strokes = [];
    mctx.clearRect(0, 0, maskCv.width, maskCv.height);
    state.current = state.original;
    state.snapshot = null;
    bctx.putImageData(state.original, 0, 0);
    setStatus('رجّعت الصورة الأصلية.');
  });

  compareBtn.addEventListener('pointerdown', function () {
    if (state.busy || !state.original) return;
    state.showingOriginal = true;
    bctx.putImageData(state.original, 0, 0);
    compareBtn.textContent = 'رجّع النتيجة';
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) {
    compareBtn.addEventListener(ev, function () {
      if (!state.showingOriginal) return;
      state.showingOriginal = false;
      if (state.current) bctx.putImageData(state.current, 0, 0);
      compareBtn.textContent = 'شوف الأصل';
    });
  });

  dlBtn.addEventListener('click', function () {
    if (!state.current || state.busy) return;
    var type = state.mime;
    baseCv.toBlob(function (blob) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      var ext = type === 'image/png' ? 'png' : 'jpg';
      a.download = state.fileName + '-clean.' + ext;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
      setStatus('تم التنزيل ✅');
    }, type, 0.93);
  });

  /* ---------- mask building ---------- */
  function buildMask() {
    var md = mctx.getImageData(0, 0, state.w, state.h).data;
    var n = state.w * state.h;
    var mask = new Uint8Array(n);
    var count = 0;
    for (var i = 0; i < n; i++) {
      if (md[i * 4 + 3] > 24) { mask[i] = 1; count++; }
    }
    if (!count) return null;
    /* grow the mask by 4px so no fringe of the object survives */
    var src = mask;
    for (var pass = 0; pass < 4; pass++) {
      var out = new Uint8Array(n);
      for (var y = 0; y < state.h; y++) {
        for (var x = 0; x < state.w; x++) {
          var p = y * state.w + x;
          if (src[p]) { out[p] = 1; continue; }
          if ((x > 0 && src[p - 1]) || (x < state.w - 1 && src[p + 1]) ||
            (y > 0 && src[p - state.w]) || (y < state.h - 1 && src[p + state.w])) out[p] = 1;
        }
      }
      src = out;
    }
    return src;
  }

  /* ---------- the erase itself (in a worker) ---------- */
  function ensureWorker() {
    if (state.worker) return state.worker;
    var w = new Worker('worker.js');
    w.onmessage = function (e) {
      var d = e.data;
      if (d.type === 'progress') {
        setBusy(true, d.value);
        return;
      }
      if (d.type === 'done') {
        var img = new ImageData(new Uint8ClampedArray(d.rgba), state.w, state.h);
        state.current = img;
        bctx.putImageData(img, 0, 0);
        state.strokes = [];
        mctx.clearRect(0, 0, state.w, state.h);
        setBusy(false);
        dlBtn.disabled = false;
        setStatus('خلصت ✅ لو فيه حاجة تانية، حددها وامسح تاني.');
        return;
      }
      if (d.type === 'error') {
        setBusy(false);
        setStatus('حصلت مشكلة: ' + d.message);
        toast('مقدرتش أخلص المسحة');
      }
    };
    w.onerror = function (err) {
      setBusy(false);
      setStatus('المعالجة اتوقفت: ' + (err.message || 'خطأ غير معروف'));
    };
    state.worker = w;
    return w;
  }


  /* ---------- smart mode (LaMa model, on device) ---------- */
  modeFast.addEventListener('click', function () { setMode('fast'); });
  modeSmart.addEventListener('click', function () { setMode('smart'); });
  function setMode(m) {
    state.mode = m;
    modeFast.classList.toggle('active', m === 'fast');
    modeSmart.classList.toggle('active', m === 'smart');
    modeHint.textContent = m === 'smart'
      ? 'المسح الذكي بيستخدم موديل ذكاء اصطناعي جوه المتصفح: أول مرة بيحمّل 35 ميجا مرة واحدة، وبعد كده كل مسحة بتاخد من 10 لـ 40 ثانية حسب سرعة الموبايل.'
      : 'المسح السريع بيخلص في لحظة وبيشتغل على أي موبايل. لو النتيجة مش نضيفة، جرّب المسح الذكي.';
  }

  function ensureSmartWorker() {
    if (state.smartWorker) return state.smartWorker;
    var w = new Worker('smart-worker.js');
    w.onmessage = function (e) {
      var d = e.data;
      if (d.type === 'download') {
        var pct = d.total ? d.got / d.total : 0;
        setBusy(true, 0.02 + pct * 0.55);
        setStatus('بنحمّل موديل المسح الذكي… ' + Math.round(pct * 100) + '%');
        return;
      }
      if (d.type === 'cached') { setStatus('الموديل متسجل عندك، بنبدأ على طول…'); return; }
      if (d.type === 'loading') { setBusy(true, 0.6); setStatus('بنجهّز الموديل…'); return; }
      if (d.type === 'ready') { setBusy(true, 0.68); setStatus('بمسح…'); return; }
      if (d.type === 'done') { applySmart(d); return; }
      if (d.type === 'error') {
        setBusy(false);
        setStatus('المسح الذكي مشتغلش: ' + d.message);
        toast('جرّب المسح السريع');
      }
    };
    w.onerror = function () { setBusy(false); setStatus('المسح الذكي مشتغلش على المتصفح ده، جرّب السريع.'); };
    state.smartWorker = w;
    return w;
  }

  var SMART = { size: 512, box: null, result: null };

  function smartErase(mask) {
    var w = state.w, h = state.h;
    var x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        if (!mask[y * w + x]) continue;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    if (x1 < 0) return;
    var bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    var side = Math.max(bw, bh);
    side = Math.min(Math.max(side * 2, 256), Math.max(w, h));
    var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    var bx = Math.round(cx - side / 2), by = Math.round(cy - side / 2);
    bx = Math.max(0, Math.min(w - Math.min(side, w), bx));
    by = Math.max(0, Math.min(h - Math.min(side, h), by));
    var cw = Math.min(side, w - bx), chh = Math.min(side, h - by);

    var S = SMART.size;
    var crop = document.createElement('canvas'); crop.width = S; crop.height = S;
    var cctx = crop.getContext('2d');
    cctx.drawImage(baseCv, bx, by, cw, chh, 0, 0, S, S);
    var src = cctx.getImageData(0, 0, S, S);

    var mk = document.createElement('canvas'); mk.width = S; mk.height = S;
    var mkctx = mk.getContext('2d');
    mkctx.fillStyle = '#000'; mkctx.fillRect(0, 0, S, S);
    mkctx.imageSmoothingEnabled = false;
    var tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h;
    var tctx = tmp.getContext('2d');
    var mimg = new ImageData(w, h);
    for (var i = 0; i < w * h; i++) {
      var v = mask[i] ? 255 : 0;
      mimg.data[i * 4] = v; mimg.data[i * 4 + 1] = v; mimg.data[i * 4 + 2] = v; mimg.data[i * 4 + 3] = 255;
    }
    tctx.putImageData(mimg, 0, 0);
    mkctx.drawImage(tmp, bx, by, cw, chh, 0, 0, S, S);
    var mdata = mkctx.getImageData(0, 0, S, S).data;
    var small = new Uint8Array(S * S);
    for (var k = 0; k < S * S; k++) small[k] = mdata[k * 4] > 60 ? 1 : 0;

    SMART.box = { x: bx, y: by, w: cw, h: chh };
    state.smartMask = mask;
    var worker = ensureSmartWorker();
    worker.postMessage({ type: 'run', image: src.data, mask: small });
  }

  function applySmart(d) {
    var S = SMART.size, box = SMART.box, mask = state.smartMask;
    if (!box || !mask) { setBusy(false); return; }
    var w = state.w, h = state.h;
    var out = document.createElement('canvas'); out.width = S; out.height = S;
    out.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(d.image), S, S), 0, 0);

    var back = document.createElement('canvas'); back.width = box.w; back.height = box.h;
    var bctx2 = back.getContext('2d');
    bctx2.drawImage(out, 0, 0, S, S, 0, 0, box.w, box.h);
    var res = bctx2.getImageData(0, 0, box.w, box.h);

    var cur = bctx.getImageData(box.x, box.y, box.w, box.h);
    /* soft ramp at the edge of the mask so the fill melts into the photo */
    var bw = box.w, bh = box.h;
    var ramp = new Float32Array(bw * bh);
    for (var y0 = 0; y0 < bh; y0++) {
      for (var x0 = 0; x0 < bw; x0++) {
        if (!mask[(box.y + y0) * w + (box.x + x0)]) continue;
        var dd = 0;
        for (var rr = 1; rr <= 4 && !dd; rr++) {
          for (var dy = -rr; dy <= rr && !dd; dy++) {
            for (var dx = -rr; dx <= rr; dx++) {
              if (Math.abs(dx) !== rr && Math.abs(dy) !== rr) continue;
              var yy = y0 + dy, xx = x0 + dx;
              if (yy < 0 || yy >= bh || xx < 0 || xx >= bw) { dd = rr; break; }
              if (!mask[(box.y + yy) * w + (box.x + xx)]) { dd = rr; break; }
            }
          }
        }
        ramp[y0 * bw + x0] = dd ? Math.min(1, dd / 4) : 1;
      }
    }
    for (var y = 0; y < bh; y++) {
      for (var x = 0; x < bw; x++) {
        var gx = box.x + x, gy = box.y + y;
        if (!mask[gy * w + gx]) continue;
        var p = (y * bw + x) * 4;
        var a = ramp[y * bw + x];
        cur.data[p] = cur.data[p] * (1 - a) + res.data[p] * a;
        cur.data[p + 1] = cur.data[p + 1] * (1 - a) + res.data[p + 1] * a;
        cur.data[p + 2] = cur.data[p + 2] * (1 - a) + res.data[p + 2] * a;
        cur.data[p + 3] = 255;
      }
    }
    bctx.putImageData(cur, box.x, box.y);
    var full = bctx.getImageData(0, 0, w, h);
    state.current = full;
    state.strokes = [];
    mctx.clearRect(0, 0, w, h);
    setBusy(false);
    dlBtn.disabled = false;
    setStatus('خلصت ✅ (' + Math.round(d.ms / 1000) + ' ثانية للمسحة الذكية) لو فيه حاجة تانية، حددها وامسح تاني.');
    toast('المسح الذكي خلص');
  }

  eraseBtn.addEventListener('click', function () {
    if (state.busy || !state.original) return;
    var mask = buildMask();
    if (!mask) { toast('حدد الحاجة الأول بإصبعك'); setStatus('حدد الحاجة الأول.'); return; }
    var img = bctx.getImageData(0, 0, state.w, state.h);
    state.snapshot = state.current ? new ImageData(new Uint8ClampedArray(state.current.data), state.w, state.h) : null;
    var copy = new Uint8ClampedArray(img.data);
    setBusy(true, 0.02);
    setStatus('بشيل الحاجة وبكمّل اللي حواليها…');
    if (state.mode === 'smart') {
      setStatus('بمسح بالموديل الذكي… ممكن ياخد شوية.');
      smartErase(mask);
      return;
    }
    var worker = ensureWorker();
    worker.postMessage({ rgba: copy, w: state.w, h: state.h, mask: mask }, [copy.buffer]);
  });

  window.addEventListener('error', function (e) {
    if (String(e.message || '').indexOf('Worker') >= 0) {
      setBusy(false);
      setStatus('المتصفح مش شغال مع الـ worker، جرّب تحديث الصفحة.');
    }
  });
})();
