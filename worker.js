/* Runs the content-aware fill off the main thread so the page keeps responding. */
importScripts('inpaint.js');

self.onmessage = function (e) {
  var d = e.data;
  if (!d || d.type === 'noop') return;
  try {
    var rgba = new Uint8ClampedArray(d.rgba);
    var mask = new Uint8Array(d.mask.length);
    for (var i = 0; i < d.mask.length; i++) mask[i] = d.mask[i] ? 1 : 0;
    var last = 0;
    Inpaint.inpaint(rgba, d.w, d.h, mask, {
      mode: 'auto',
      onProgress: function (p) {
        if (p - last > 0.05) {
          last = p;
          self.postMessage({ type: 'progress', value: p });
        }
      }
    });
    self.postMessage({ type: 'done', rgba: rgba.buffer }, [rgba.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message ? err.message : err) });
  }
};
