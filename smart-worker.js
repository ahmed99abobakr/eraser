/* LaMa inpainting worker: on-device, no uploads. */
importScripts('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.webgpu.min.js');

ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/';

var MODEL_SOURCES = [
  'https://huggingface.co/othytenk/lama-int4-int8/resolve/main/lama_int4_int8_r4.onnx',
  'models/lama_r4.onnx'
];

var session = null;
var loading = null;

async function loadModel(post) {
  if (session) return session;
  if (loading) return loading;
  loading = (async function () {
    var MODEL_URL = MODEL_SOURCES[0];
    var buf = null;
    try {
      if (typeof caches !== 'undefined') {
        var c = await caches.open('lama-model-v1');
        var hit = await c.match(MODEL_URL);
        if (hit) { post({ type: 'cached' }); buf = new Uint8Array(await hit.arrayBuffer()); }
      }
    } catch (e) {}
    if (!buf) {
      var total = 0, got = 0, chunks = [], attempts = 0, ok = false;
      while (attempts < 6 && !ok) {
        attempts++;
        try {
          var headers = {};
          if (got > 0) headers['Range'] = 'bytes=' + got + '-';
          var resp = await fetch(MODEL_URL, { headers: headers });
          if (!resp.ok && resp.status !== 206) throw new Error('model fetch ' + resp.status);
          if (resp.status === 200 && got > 0) { chunks = []; got = 0; }
          if (!total) {
            var cr = resp.headers.get('content-range');
            total = cr ? parseInt(cr.split('/')[1], 10) : +(resp.headers.get('content-length') || 0);
          }
          var reader = resp.body.getReader();
          while (true) {
            var r = await reader.read();
            if (r.done) break;
            chunks.push(r.value); got += r.value.length;
            post({ type: 'download', got: got, total: total });
          }
          ok = total ? got >= total : chunks.length > 0;
        } catch (eNet) {
          if (attempts >= 6) throw eNet;
        }
      }
      if (!ok) throw new Error('model download incomplete');
      buf = new Uint8Array(got);
      var off = 0;
      for (var i2 = 0; i2 < chunks.length; i2++) { buf.set(chunks[i2], off); off += chunks[i2].length; }
      try {
        if (typeof caches !== 'undefined') {
          var c2 = await caches.open('lama-model-v1');
          await c2.put(MODEL_URL, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } }));
        }
      } catch (e2) {}
    }
    post({ type: 'loading' });
    /* WASM only on purpose: on some GPUs the WebGPU path for LaMa's Fourier units
       either fails to compile or stalls for minutes, while WASM finishes in seconds.
       Single thread because GitHub Pages and surge.sh cannot send COOP/COEP headers. */
    var eps = ['wasm'];
    var opts = {
      executionProviders: eps,
      graphOptimizationLevel: 'all',
      extra: { session: { disable_quant_qdq: '1' } }
    };
    try {
      session = await ort.InferenceSession.create(buf.buffer, opts);
    } catch (e) {
      opts.executionProviders = ['wasm'];
      session = await ort.InferenceSession.create(buf.buffer, opts);
    }
    post({ type: 'ready' });
    return session;
  })();
  return loading;
}

self.onmessage = async function (ev) {
  var d = ev.data;
  var post = function (m) { self.postMessage(m); };
  try {
    if (d.type === 'warmup') { await loadModel(post); post({ type: 'warm' }); return; }
    var t0 = Date.now();
    var s = await loadModel(post);
    var tLoad = Date.now();
    var W = 512, H = 512;
    var img = new Float32Array(3 * W * H);
    var px = d.image;      /* Uint8ClampedArray RGBA 512x512 */
    for (var i = 0, p = 0; i < W * H; i++, p += 4) {
      img[i] = px[p] / 255; img[W * H + i] = px[p + 1] / 255; img[2 * W * H + i] = px[p + 2] / 255;
    }
    var msk = new Float32Array(W * H);
    for (var k = 0; k < W * H; k++) msk[k] = d.mask[k] ? 1 : 0;
    var feeds = {};
    feeds[s.inputNames[0]] = new ort.Tensor('float32', img, [1, 3, H, W]);
    feeds[s.inputNames[1]] = new ort.Tensor('float32', msk, [1, 1, H, W]);
    var out = await s.run(feeds);
    var t1 = Date.now();
    var o = out[s.outputNames[0]].data;
    var res = new Uint8ClampedArray(W * H * 4);
    for (var j = 0; j < W * H; j++) {
      res[j * 4] = o[j]; res[j * 4 + 1] = o[W * H + j]; res[j * 4 + 2] = o[2 * W * H + j];
      res[j * 4 + 3] = 255;
    }
    post({ type: 'done', image: res, ms: t1 - t0, msRun: t1 - tLoad, ep: session.executionProviders ? session.executionProviders() : '?' });
  } catch (e) {
    post({ type: 'error', message: String(e && e.message || e) });
  }
};
