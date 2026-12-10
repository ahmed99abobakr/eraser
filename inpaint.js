/* Magic Eraser - content-aware fill (multi-scale PatchMatch inpainting)
   Pure JS, no dependencies. Works in browsers and node.
   Usage: Inpaint.inpaint(rgbaUint8ClampedArray, width, height, maskUint8Array, opts)
   mask: 1 (or 255) = pixel to remove. */
(function (root) {
  'use strict';

  function bboxOfMask(mask, w, h) {
    var x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (var y = 0; y < h; y++) {
      var row = y * w;
      for (var x = 0; x < w; x++) {
        if (mask[row + x]) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return null;
    return { x0: x0, y0: y0, x1: x1, y1: y1 };
  }

  function makeLevel(rgba, w, h, mask) {
    var n = w * h;
    var rgb = new Float32Array(n * 3);
    var m = new Uint8Array(n);
    for (var i = 0, p = 0; i < n; i++, p += 4) {
      rgb[i * 3] = rgba[p];
      rgb[i * 3 + 1] = rgba[p + 1];
      rgb[i * 3 + 2] = rgba[p + 2];
      m[i] = mask[i] ? 1 : 0;
    }
    return { w: w, h: h, rgb: rgb, mask: m };
  }

  function downsample(level) {
    var w = Math.max(1, level.w >> 1), h = Math.max(1, level.h >> 1);
    var sw = level.w, sh = level.h;
    var rgb = new Float32Array(w * h * 3);
    var mask = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var r = 0, g = 0, b = 0, cnt = 0, masked = 0;
        for (var dy = 0; dy < 2; dy++) {
          var sy = y * 2 + dy;
          if (sy >= sh) continue;
          for (var dx = 0; dx < 2; dx++) {
            var sx = x * 2 + dx;
            if (sx >= sw) continue;
            var si = sy * sw + sx;
            r += level.rgb[si * 3];
            g += level.rgb[si * 3 + 1];
            b += level.rgb[si * 3 + 2];
            if (level.mask[si]) masked++;
            cnt++;
          }
        }
        var di = y * w + x;
        rgb[di * 3] = r / cnt;
        rgb[di * 3 + 1] = g / cnt;
        rgb[di * 3 + 2] = b / cnt;
        mask[di] = (masked * 2 > cnt) ? 1 : 0;
      }
    }
    return { w: w, h: h, rgb: rgb, mask: mask };
  }

  /* Smooth inside-out fill: gives PatchMatch a sane starting point. */
  function diffuseInit(level) {
    var w = level.w, h = level.h, rgb = level.rgb, mask = level.mask;
    var have = new Uint8Array(w * h);
    var remaining = 0, i;
    for (i = 0; i < w * h; i++) {
      if (mask[i]) remaining++;
      else have[i] = 1;
    }
    var guard = 0;
    while (remaining > 0 && guard++ < 4000) {
      var idx = [], rr = [], gg = [], bb = [];
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var p = y * w + x;
          if (have[p]) continue;
          var sr = 0, sg = 0, sb = 0, n = 0;
          for (var dy = -1; dy <= 1; dy++) {
            var yy = y + dy;
            if (yy < 0 || yy >= h) continue;
            for (var dx = -1; dx <= 1; dx++) {
              var xx = x + dx;
              if (xx < 0 || xx >= w) continue;
              var q = yy * w + xx;
              if (!have[q]) continue;
              sr += rgb[q * 3]; sg += rgb[q * 3 + 1]; sb += rgb[q * 3 + 2]; n++;
            }
          }
          if (n > 0) { idx.push(p); rr.push(sr / n); gg.push(sg / n); bb.push(sb / n); }
        }
      }
      if (!idx.length) break;
      for (var k = 0; k < idx.length; k++) {
        var t = idx[k];
        rgb[t * 3] = rr[k]; rgb[t * 3 + 1] = gg[k]; rgb[t * 3 + 2] = bb[k];
        have[t] = 1; remaining--;
      }
    }
  }

  /* One PatchMatch + vote pass over a single pyramid level. */
  function inpaintLevel(level, opts) {
    var w = level.w, h = level.h, rgb = level.rgb, mask = level.mask;
    var R = opts.patch || 7;
    var r = (R - 1) >> 1;
    var iters = opts.iters || 4;
    var gate = opts.gate || 60;
    var bb = bboxOfMask(mask, w, h);
    if (!bb) return;

    var spanX = bb.x1 - bb.x0 + 1, spanY = bb.y1 - bb.y0 + 1;
    var margin = Math.max(10, Math.round(Math.max(spanX, spanY) * 0.9));
    var sx0 = Math.max(r, bb.x0 - margin), sx1 = Math.min(w - 1 - r, bb.x1 + margin);
    var sy0 = Math.max(r, bb.y0 - margin), sy1 = Math.min(h - 1 - r, bb.y1 + margin);
    if (sx1 < sx0 || sy1 < sy0) return;

    /* integral image of masked pixels for O(1) patch tests */
    var W1 = w + 1;
    var integral = new Int32Array(W1 * (h + 1));
    for (var y = 0; y < h; y++) {
      var rowsum = 0;
      for (var x = 0; x < w; x++) {
        rowsum += mask[y * w + x] ? 1 : 0;
        integral[(y + 1) * W1 + (x + 1)] = integral[y * W1 + (x + 1)] + rowsum;
      }
    }
    function maskedCount(x0, y0, x1, y1) {
      if (x0 < 0 || y0 < 0 || x1 >= w || y1 >= h) return 1e9;
      return integral[(y1 + 1) * W1 + (x1 + 1)] - integral[y0 * W1 + (x1 + 1)]
        - integral[(y1 + 1) * W1 + x0] + integral[y0 * W1 + x0];
    }
    function patchKnown(cx, cy) {
      if (cx - r < 0 || cy - r < 0 || cx + r >= w || cy + r >= h) return false;
      return maskedCount(cx - r, cy - r, cx + r, cy + r) === 0;
    }

    /* target patch centres: patches that touch the mask */
    var tx = [], ty = [], map = new Int32Array(w * h).fill(-1);
    var ex0 = Math.max(r, bb.x0 - r), ex1 = Math.min(w - 1 - r, bb.x1 + r);
    var ey0 = Math.max(r, bb.y0 - r), ey1 = Math.min(h - 1 - r, bb.y1 + r);
    for (var yy = ey0; yy <= ey1; yy++) {
      for (var xx = ex0; xx <= ex1; xx++) {
        if (maskedCount(xx - r, yy - r, xx + r, yy + r) > 0) {
          map[yy * w + xx] = tx.length;
          tx.push(xx); ty.push(yy);
        }
      }
    }
    var n = tx.length;
    if (!n) return;

    /* mean colour of the known part of each target patch (drives the colour gate) */
    var tMean = new Float32Array(n * 3), tGate = new Float32Array(n);
    var KK = R * R;
    for (i = 0; i < n; i++) {
      var sr0 = 0, sg0 = 0, sb0 = 0, kn0 = 0;
      for (var dy0 = -r; dy0 <= r; dy0++) {
        var row0 = ty[i] + dy0;
        for (var dx0 = -r; dx0 <= r; dx0++) {
          var p0 = row0 * w + tx[i] + dx0;
          if (mask[p0]) continue;
          sr0 += rgb[p0 * 3]; sg0 += rgb[p0 * 3 + 1]; sb0 += rgb[p0 * 3 + 2]; kn0++;
        }
      }
      if (kn0 > 0) {
        tMean[i * 3] = sr0 / kn0; tMean[i * 3 + 1] = sg0 / kn0; tMean[i * 3 + 2] = sb0 / kn0;
      } else {
        for (var dy1 = -r; dy1 <= r; dy1++) {
          var row1 = ty[i] + dy1;
          for (var dx1 = -r; dx1 <= r; dx1++) {
            var p1 = row1 * w + tx[i] + dx1;
            sr0 += rgb[p1 * 3]; sg0 += rgb[p1 * 3 + 1]; sb0 += rgb[p1 * 3 + 2]; kn0++;
          }
        }
        tMean[i * 3] = sr0 / kn0; tMean[i * 3 + 1] = sg0 / kn0; tMean[i * 3 + 2] = sb0 / kn0;
      }
      /* tight gate where the patch is mostly known, loose where it is mostly guesswork */
      tGate[i] = kn0 >= 9 ? (gate) : (kn0 === 0 ? 1e9 : gate * 2.5);
    }

    function dist(cx1, cy1, cx2, cy2) {
      var s = 0;
      for (var dy = -r; dy <= r; dy++) {
        var a = ((cy1 + dy) * w + (cx1 - r)) * 3;
        var b = ((cy2 + dy) * w + (cx2 - r)) * 3;
        for (var dx = 0; dx < R; dx++, a += 3, b += 3) {
          var dr = rgb[a] - rgb[b];
          var dg = rgb[a + 1] - rgb[b + 1];
          var db = rgb[a + 2] - rgb[b + 2];
          s += dr * dr + dg * dg + db * db;
        }
      }
      return s;
    }

    /* distance + colour gate for target i against source centre (cx, cy) */
    function evalMatch(i, cx, cy) {
      if (!patchKnown(cx, cy)) return Infinity;
      var g = tGate[i];
      if (g < 1e8) {
        var sr = 0, sg = 0, sb = 0;
        for (var dy = -r; dy <= r; dy++) {
          var b2 = ((cy + dy) * w + (cx - r)) * 3;
          for (var dx = 0; dx < R; dx++, b2 += 3) {
            sr += rgb[b2]; sg += rgb[b2 + 1]; sb += rgb[b2 + 2];
          }
        }
        sr /= KK; sg /= KK; sb /= KK;
        if (Math.abs(sr - tMean[i * 3]) > g || Math.abs(sg - tMean[i * 3 + 1]) > g ||
          Math.abs(sb - tMean[i * 3 + 2]) > g) return Infinity;
      }
      return dist(tx[i], ty[i], cx, cy);
    }

    var ox = new Int32Array(n), oy = new Int32Array(n);
    var best = new Float32Array(n);
    var i, k;
    for (i = 0; i < n; i++) {
      best[i] = Infinity;
      for (k = 0; k < 40; k++) {
        var cx = sx0 + ((Math.random() * (sx1 - sx0 + 1)) | 0);
        var cy = sy0 + ((Math.random() * (sy1 - sy0 + 1)) | 0);
        var d = evalMatch(i, cx, cy);
        if (d === Infinity) continue;
        if (d < best[i]) { best[i] = d; ox[i] = cx; oy[i] = cy; }
        break;
      }
      if (best[i] === Infinity) { ox[i] = tx[i]; oy[i] = ty[i]; }
    }

    var radius0 = Math.max(sx1 - sx0, sy1 - sy0);
    var rounds = opts.rounds || 1;
    for (var round = 0; round < rounds; round++) {
    if (round > 0) { for (i = 0; i < n; i++) { var rr0 = evalMatch(i, ox[i], oy[i]); best[i] = rr0; } }
    for (var it = 0; it < iters; it++) {
      var fwd = (it % 2) === 0;
      for (k = 0; k < n; k++) {
        i = fwd ? k : n - 1 - k;
        var px = tx[i], py = ty[i];
        /* propagate from already-visited neighbours */
        var nb = fwd ? [[px - 1, py], [px, py - 1]] : [[px + 1, py], [px, py + 1]];
        for (var q = 0; q < 2; q++) {
          var nx = nb[q][0], ny = nb[q][1];
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          var j = map[ny * w + nx];
          if (j < 0) continue;
          var candx = ox[j] + (px - nx), candy = oy[j] + (py - ny);
          var dc = evalMatch(i, candx, candy);
          if (dc < best[i]) { best[i] = dc; ox[i] = candx; oy[i] = candy; }
        }
        /* random search around the current match */
        var rad = radius0;
        while (rad >= 1) {
          var rx = ox[i] + ((Math.random() * (2 * rad + 1)) | 0) - rad;
          var ry = oy[i] + ((Math.random() * (2 * rad + 1)) | 0) - rad;
          if (patchKnown(rx, ry)) {
            var dr2 = evalMatch(i, rx, ry);
            if (dr2 < best[i]) { best[i] = dr2; ox[i] = rx; oy[i] = ry; }
          }
          rad = (rad * 0.5) | 0;
        }
      }
    }

    /* vote: weighted average of every overlapping source patch (better matches count more) */
    var meanB = 0;
    for (i = 0; i < n; i++) meanB += best[i];
    meanB = meanB / n;
    var eps = meanB * 0.08 + 1e-3;
    var ax0 = Math.max(0, bb.x0 - r), ax1 = Math.min(w - 1, bb.x1 + r);
    var ay0 = Math.max(0, bb.y0 - r), ay1 = Math.min(h - 1, bb.y1 + r);
    var aw = ax1 - ax0 + 1, ah = ay1 - ay0 + 1;
    var accR = new Float32Array(aw * ah), accG = new Float32Array(aw * ah),
      accB = new Float32Array(aw * ah), accW = new Float32Array(aw * ah);
    var minD = new Float32Array(aw * ah).fill(Infinity),
      pkR = new Float32Array(aw * ah), pkG = new Float32Array(aw * ah), pkB = new Float32Array(aw * ah);
    for (i = 0; i < n; i++) {
      var dxs = ox[i] - tx[i], dys = oy[i] - ty[i];
      for (var ddy = -r; ddy <= r; ddy++) {
        var pyy = ty[i] + ddy;
        if (pyy < ay0 || pyy > ay1) continue;
        for (var ddx = -r; ddx <= r; ddx++) {
          var pxx = tx[i] + ddx;
          if (pxx < ax0 || pxx > ax1) continue;
          var pi = pyy * w + pxx;
          if (!mask[pi]) continue;
          var si = (pyy + dys) * w + (pxx + dxs);
          var ai = (pyy - ay0) * aw + (pxx - ax0);
          var wt = 1 / (best[i] + eps);
          accR[ai] += rgb[si * 3] * wt;
          accG[ai] += rgb[si * 3 + 1] * wt;
          accB[ai] += rgb[si * 3 + 2] * wt;
          accW[ai] += wt;
          if (best[i] < minD[ai]) {
            minD[ai] = best[i];
            pkR[ai] = rgb[si * 3]; pkG[ai] = rgb[si * 3 + 1]; pkB[ai] = rgb[si * 3 + 2];
          }
        }
      }
    }
    for (var ry2 = ay0; ry2 <= ay1; ry2++) {
      for (var rx2 = ax0; rx2 <= ax1; rx2++) {
        var p2 = ry2 * w + rx2;
        if (!mask[p2]) continue;
        var a2 = (ry2 - ay0) * aw + (rx2 - ax0);
        if (opts.sharp && minD[a2] < Infinity) {
          rgb[p2 * 3] = pkR[a2]; rgb[p2 * 3 + 1] = pkG[a2]; rgb[p2 * 3 + 2] = pkB[a2];
        } else if (accW[a2] > 0) {
          rgb[p2 * 3] = accR[a2] / accW[a2];
          rgb[p2 * 3 + 1] = accG[a2] / accW[a2];
          rgb[p2 * 3 + 2] = accB[a2] / accW[a2];
        }
      }
    }
    }
  }


  /* Sequential patch fill: pixels are filled from the boundary inward, each one copied
     from the best-matching known patch nearby (coherence propagation + random search). */
  function onionFill(level, opts) {
    var w = level.w, h = level.h, rgb = level.rgb, mask = level.mask;
    var R = opts.patch || 9;
    var r = (R - 1) >> 1;
    var onProgress = opts.onProgress || function () {};
    var bb = bboxOfMask(mask, w, h);
    if (!bb) return;

    var spanX = bb.x1 - bb.x0 + 1, spanY = bb.y1 - bb.y0 + 1;
    var margin = Math.max(14, Math.round(Math.max(spanX, spanY) * 1.1));
    var sx0 = Math.max(r, bb.x0 - margin), sx1 = Math.min(w - 1 - r, bb.x1 + margin);
    var sy0 = Math.max(r, bb.y0 - margin), sy1 = Math.min(h - 1 - r, bb.y1 + margin);

    var W1 = w + 1;
    var integral = new Int32Array(W1 * (h + 1));
    for (var y = 0; y < h; y++) {
      var rowsum = 0;
      for (var x = 0; x < w; x++) {
        rowsum += mask[y * w + x] ? 1 : 0;
        integral[(y + 1) * W1 + (x + 1)] = integral[y * W1 + (x + 1)] + rowsum;
      }
    }
    function srcOkBase(cx, cy) {
      if (cx - r < 0 || cy - r < 0 || cx + r >= w || cy + r >= h) return false;
      if (cx < sx0 || cx > sx1 || cy < sy0 || cy > sy1) return false;
      return integral[(cy + r + 1) * W1 + (cx + r + 1)] - integral[(cy - r) * W1 + (cx + r + 1)]
        - integral[(cy + r + 1) * W1 + (cx - r)] + integral[(cy - r) * W1 + (cx - r)] === 0;
    }
    var near = null;
    function srcOk(cx, cy) {
      if (!srcOkBase(cx, cy)) return false;
      /* prefer material that sits right next to the hole: same height, same light */
      return !near || near[cy * w + cx] === 1;
    }

    /* distance of every masked pixel from the known area (BFS over the mask) */
    var distArr = new Int32Array(w * h).fill(-1);
    var queue = new Int32Array(w * h);
    var qh = 0, qt = 0;
    for (var p = 0; p < w * h; p++) {
      if (!mask[p]) continue;
      var px0 = p % w, py0 = (p / w) | 0;
      if ((px0 > 0 && !mask[p - 1]) || (px0 < w - 1 && !mask[p + 1]) ||
        (py0 > 0 && !mask[p - w]) || (py0 < h - 1 && !mask[p + w])) {
        distArr[p] = 1; queue[qt++] = p;
      }
    }
    var maxD = 1;
    while (qh < qt) {
      var cur = queue[qh++];
      var dcur = distArr[cur];
      if (dcur > maxD) maxD = dcur;
      var cx0 = cur % w, cy0 = (cur / w) | 0;
      var nb = [cx0 > 0 ? cur - 1 : -1, cx0 < w - 1 ? cur + 1 : -1,
        cy0 > 0 ? cur - w : -1, cy0 < h - 1 ? cur + w : -1];
      for (var k = 0; k < 4; k++) {
        var q = nb[k];
        if (q < 0 || !mask[q] || distArr[q] !== -1) continue;
        distArr[q] = dcur + 1; queue[qt++] = q;
      }
    }
    /* any masked pixel not reachable (island) gets the deepest order */
    for (var p2 = 0; p2 < w * h; p2++) if (mask[p2] && distArr[p2] === -1) { distArr[p2] = maxD + 1; }

    var buckets = [];
    for (var i2 = 0; i2 <= maxD + 1; i2++) buckets.push([]);
    for (var p3 = 0; p3 < w * h; p3++) if (mask[p3]) buckets[distArr[p3]].push(p3);

    var filled = new Uint8Array(w * h);
    if (opts.preFilled) filled.set(opts.preFilled);
    var sox = new Int32Array(w * h).fill(-1), soy = new Int32Array(w * h).fill(-1);
    /* band of known pixels hugging the hole */
    near = new Uint8Array(w * h);
    (function () {
      var band = 14;
      var dist2 = new Int32Array(w * h).fill(-1);
      var q2 = new Int32Array(w * h), h2 = 0, t2 = 0;
      for (var p = 0; p < w * h; p++) if (mask[p]) { dist2[p] = 0; q2[t2++] = p; }
      while (h2 < t2) {
        var cur = q2[h2++];
        var dcur = dist2[cur];
        if (dcur >= band) continue;
        var cx0 = cur % w, cy0 = (cur / w) | 0;
        for (var dy = -1; dy <= 1; dy++) {
          var yy = cy0 + dy; if (yy < 0 || yy >= h) continue;
          for (var dx = -1; dx <= 1; dx++) {
            var xx = cx0 + dx; if (xx < 0 || xx >= w) continue;
            var q = yy * w + xx;
            if (dist2[q] !== -1) continue;
            dist2[q] = dcur + 1;
            q2[t2++] = q;
          }
        }
      }
      for (var p2 = 0; p2 < w * h; p2++) {
        if (!mask[p2] && dist2[p2] > 0 && dist2[p2] <= band) near[p2] = 1;
      }
    })();
    var known = function (idx) { return !mask[idx] || filled[idx]; };
    var rand = Math.random;
    var cands = 40;
    var gate = opts.gate || 18;

    /* mean colour of the trusted part of a patch, and the same over a whole source patch */
    function patchMean(px, py, onlyKnown) {
      var sr = 0, sg = 0, sb = 0, n = 0;
      for (var dy = -r; dy <= r; dy++) {
        var yy = py + dy; if (yy < 0 || yy >= h) continue;
        for (var dx = -r; dx <= r; dx++) {
          var xx = px + dx; if (xx < 0 || xx >= w) continue;
          var p = yy * w + xx;
          if (onlyKnown && !known(p)) continue;
          sr += rgb[p * 3]; sg += rgb[p * 3 + 1]; sb += rgb[p * 3 + 2]; n++;
        }
      }
      if (!n) return null;
      return [sr / n, sg / n, sb / n];
    }

    var done = 0, total = 0;
    for (var bi = 0; bi < buckets.length; bi++) total += buckets[bi].length;

    for (var b = 1; b < buckets.length; b++) {
      var list = buckets[b];
      for (var li = 0; li < list.length; li++) {
        var idx = list[li];
        if (filled[idx]) continue;
        var ix = idx % w, iy = (idx / w) | 0;
        var bestD = Infinity, bxc = -1, byc = -1;
        var tm = patchMean(ix, iy, true);
        /* 1. candidates proposed by neighbours that already know a good source */
        for (var dy = -1; dy <= 1; dy++) {
          var yy = iy + dy; if (yy < 0 || yy >= h) continue;
          for (var dx = -1; dx <= 1; dx++) {
            var xx = ix + dx; if (xx < 0 || xx >= w) continue;
            if (!dx && !dy) continue;
            var qi = yy * w + xx;
            if (sox[qi] < 0) continue;
            var ccx = sox[qi] + (ix - xx), ccy = soy[qi] + (iy - yy);
            if (!srcOk(ccx, ccy)) continue;
            var dd = score(ix, iy, ccx, ccy, tm, gate);
            if (dd < bestD) { bestD = dd; bxc = ccx; byc = ccy; }
          }
        }
        /* 2. straight-across and straight-up/down copies: keeps waves and lines continuous */
        var holeW = bb.x1 - bb.x0 + 3, holeH = bb.y1 - bb.y0 + 3;
        var shifts = [[holeW, 0], [-holeW, 0], [0, holeH], [0, -holeH],
          [holeW, holeH], [-holeW, -holeH], [holeW, -holeH], [-holeW, holeH]];
        for (var s2 = 0; s2 < shifts.length; s2++) {
          var gx = ix + shifts[s2][0], gy = iy + shifts[s2][1];
          if (!srcOk(gx, gy)) continue;
          var dg = score(ix, iy, gx, gy, tm, gate);
          if (dg < bestD) { bestD = dg; bxc = gx; byc = gy; }
        }
        /* 3. random proposals */
        for (var c = 0; c < cands; c++) {
          var rx = sx0 + ((rand() * (sx1 - sx0 + 1)) | 0);
          var ry = sy0 + ((rand() * (sy1 - sy0 + 1)) | 0);
          if (!srcOk(rx, ry)) continue;
          var d2 = score(ix, iy, rx, ry, tm, gate);
          if (d2 < bestD) { bestD = d2; bxc = rx; byc = ry; }
        }
        /* 3. if the colour gate rejected everything, allow a wider tone range */
        if (bxc < 0 && tm) {
          for (var c2 = 0; c2 < cands; c2++) {
            var qx = sx0 + ((rand() * (sx1 - sx0 + 1)) | 0);
            var qy = sy0 + ((rand() * (sy1 - sy0 + 1)) | 0);
            if (!srcOkBase(qx, qy)) continue;
            var d3 = score(ix, iy, qx, qy, tm, gate * 2.5);
            if (d3 < bestD) { bestD = d3; bxc = qx; byc = qy; }
          }
        }
        if (bxc < 0) {
          /* nothing matched: fall back to the average of the neighbours we trust */
          var ar = 0, ag = 0, ab = 0, an = 0;
          for (var fy = -2; fy <= 2; fy++) {
            var fyy = iy + fy; if (fyy < 0 || fyy >= h) continue;
            for (var fx = -2; fx <= 2; fx++) {
              var fxx = ix + fx; if (fxx < 0 || fxx >= w) continue;
              var fi = fyy * w + fxx;
              if (!known(fi)) continue;
              ar += rgb[fi * 3]; ag += rgb[fi * 3 + 1]; ab += rgb[fi * 3 + 2]; an++;
            }
          }
          if (an > 0) {
            rgb[idx * 3] = ar / an; rgb[idx * 3 + 1] = ag / an; rgb[idx * 3 + 2] = ab / an;
            filled[idx] = 1; done++;
          }
          continue;
        }
        var sp = (byc * w + bxc) * 3;
        /* copy the source pixel, corrected to the local brightness so the fill keeps the
           surrounding tone instead of drifting to a brighter or darker patch */
        var offR = 0, offG = 0, offB = 0;
        if (tm) {
          var sm2 = patchMean(bxc, byc, false);
          if (sm2) {
            offR = Math.max(-60, Math.min(60, tm[0] - sm2[0]));
            offG = Math.max(-60, Math.min(60, tm[1] - sm2[1]));
            offB = Math.max(-60, Math.min(60, tm[2] - sm2[2]));
          }
        }
        rgb[idx * 3] = Math.max(0, Math.min(255, rgb[sp] + offR));
        rgb[idx * 3 + 1] = Math.max(0, Math.min(255, rgb[sp + 1] + offG));
        rgb[idx * 3 + 2] = Math.max(0, Math.min(255, rgb[sp + 2] + offB));
        filled[idx] = 1;
        sox[idx] = bxc; soy[idx] = byc;
        done++;
      }
      onProgress(0.05 + 0.9 * done / total);
    }

    /* SSD over the part of the patch we already trust, gated on colour similarity */
    function score(ix, iy, cx, cy, tm, gateLimit) {
      if (tm) {
        var sm = patchMean(cx, cy, false);
        if (sm) {
          if (Math.abs(sm[0] - tm[0]) > gateLimit || Math.abs(sm[1] - tm[1]) > gateLimit ||
            Math.abs(sm[2] - tm[2]) > gateLimit) return Infinity;
        }
      }
      var s = 0, n = 0;
      for (var dy = -r; dy <= r; dy++) {
        var ty2 = iy + dy, sy2 = cy + dy;
        if (ty2 < 0 || ty2 >= h) continue;
        for (var dx = -r; dx <= r; dx++) {
          var tx2 = ix + dx, sx2 = cx + dx;
          if (tx2 < 0 || tx2 >= w || sx2 < 0 || sx2 >= w) continue;
          var tp = ty2 * w + tx2;
          if (!known(tp)) continue;
          var a = tp * 3, bb2 = (sy2 * w + sx2) * 3;
          var dr = rgb[a] - rgb[bb2], dg = rgb[a + 1] - rgb[bb2 + 1], db = rgb[a + 2] - rgb[bb2 + 2];
          s += dr * dr + dg * dg + db * db; n++;
        }
      }
      if (n === 0) return Infinity;
      return s / n + (R * R - n) * 6;
    }
  }

  function upsampleInto(coarse, fine) {
    var cw = coarse.w, ch = coarse.h, fw = fine.w, fh = fine.h;
    var sx = cw / fw, sy = ch / fh;
    for (var y = 0; y < fh; y++) {
      for (var x = 0; x < fw; x++) {
        var p = y * fw + x;
        if (!fine.mask[p]) continue;
        var fx = Math.min(cw - 1, Math.max(0, (x + 0.5) * sx - 0.5));
        var fy = Math.min(ch - 1, Math.max(0, (y + 0.5) * sy - 0.5));
        var x0 = Math.floor(fx), y0 = Math.floor(fy);
        var x1 = Math.min(cw - 1, x0 + 1), y1 = Math.min(ch - 1, y0 + 1);
        var ax = fx - x0, ay = fy - y0;
        var w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay;
        var i00 = (y0 * cw + x0) * 3, i10 = (y0 * cw + x1) * 3,
          i01 = (y1 * cw + x0) * 3, i11 = (y1 * cw + x1) * 3;
        for (var c = 0; c < 3; c++) {
          fine.rgb[p * 3 + c] = coarse.rgb[i00 + c] * w00 + coarse.rgb[i10 + c] * w10 +
            coarse.rgb[i01 + c] * w01 + coarse.rgb[i11 + c] * w11;
        }
      }
    }
  }

  function pyramidFill(level, opts, onProgress) {
    var levels = [level];
    while (levels.length < 6 && Math.min(levels[levels.length - 1].w, levels[levels.length - 1].h) > 72) {
      levels.push(downsample(levels[levels.length - 1]));
    }
    var last = levels.length - 1;
    var baseIters = opts.iters || 4;
    var patch = opts.patch || 7;
    diffuseInit(levels[last]);
    inpaintLevel(levels[last], { patch: Math.max(5, patch - 2), iters: baseIters + 4, gate: 95 });
    onProgress(0.25);
    for (var li = last - 1; li >= 0; li--) {
      upsampleInto(levels[li + 1], levels[li]);
      inpaintLevel(levels[li], {
        patch: patch,
        iters: li === 0 ? baseIters + 1 : baseIters,
        rounds: li === 0 ? 2 : 1,
        gate: li === 0 ? 55 : 80,
        sharp: li === 0
      });
      onProgress(0.25 + 0.7 * (last - li) / levels.length);
    }
  }

  /* Best-matching straight copy: shift the picture by the size of the hole in the direction
     that continues the surroundings best, then soften the seam. Fast and tone-true. */
  function shiftFill(level) {
    var w = level.w, h = level.h, rgb = level.rgb, mask = level.mask;
    var bb = bboxOfMask(mask, w, h);
    var filled = new Uint8Array(w * h);
    if (!bb) return filled;
    var bw = bb.x1 - bb.x0 + 1, bh = bb.y1 - bb.y0 + 1;
    var pad = 3;
    var shifts = [
      [bw + pad, 0], [-(bw + pad), 0], [0, bh + pad], [0, -(bh + pad)],
      [Math.round(bw * 1.4), 0], [-Math.round(bw * 1.4), 0],
      [0, Math.round(bh * 1.4)], [0, -Math.round(bh * 1.4)],
      [bw + pad, bh + pad], [-(bw + pad), -(bh + pad)],
      [bw + pad, -(bh + pad)], [-(bw + pad), bh + pad]
    ];

    /* ring of known pixels hugging the hole: the seam we want to blend into */
    var ring = [];
    for (var y = Math.max(0, bb.y0 - 3); y <= Math.min(h - 1, bb.y1 + 3); y++) {
      for (var x = Math.max(0, bb.x0 - 3); x <= Math.min(w - 1, bb.x1 + 3); x++) {
        var p = y * w + x;
        if (mask[p]) continue;
        var edge = false;
        for (var dy = -1; dy <= 1 && !edge; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            var yy = y + dy, xx = x + dx;
            if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
            if (mask[yy * w + xx]) { edge = true; break; }
          }
        }
        if (edge) ring.push(p);
      }
    }

    var bestScore = Infinity, bestShift = null;
    for (var s = 0; s < shifts.length; s++) {
      var ddx = shifts[s][0], ddy = shifts[s][1];
      var sum = 0, n = 0;
      for (var k = 0; k < ring.length; k += 2) {
        var q = ring[k];
        var qx = (q % w) + ddx, qy = ((q / w) | 0) + ddy;
        if (qx < 0 || qx >= w || qy < 0 || qy >= h) continue;
        var q2 = qy * w + qx;
        if (mask[q2]) continue;
        var dr = rgb[q * 3] - rgb[q2 * 3];
        var dg = rgb[q * 3 + 1] - rgb[q2 * 3 + 1];
        var db = rgb[q * 3 + 2] - rgb[q2 * 3 + 2];
        sum += dr * dr + dg * dg + db * db; n++;
      }
      if (n < ring.length * 0.15) continue;
      var score = sum / n;
      if (score < bestScore) { bestScore = score; bestShift = shifts[s]; }
    }
    if (!bestShift) return filled;

    var sx = bestShift[0], sy = bestShift[1];
    for (var y2 = bb.y0; y2 <= bb.y1; y2++) {
      for (var x2 = bb.x0; x2 <= bb.x1; x2++) {
        var p2 = y2 * w + x2;
        if (!mask[p2]) continue;
        var tx = x2 + sx, ty = y2 + sy;
        if (tx < 0 || tx >= w || ty < 0 || ty >= h) continue;
        var t2 = ty * w + tx;
        if (mask[t2]) continue;
        rgb[p2 * 3] = rgb[t2 * 3];
        rgb[p2 * 3 + 1] = rgb[t2 * 3 + 1];
        rgb[p2 * 3 + 2] = rgb[t2 * 3 + 2];
        filled[p2] = 1;
      }
    }

    /* soften the seam: one pass of blending the outermost filled pixels with their surroundings */
    for (var pass = 0; pass < 2; pass++) {
      var upd = [];
      for (var y3 = bb.y0; y3 <= bb.y1; y3++) {
        for (var x3 = bb.x0; x3 <= bb.x1; x3++) {
          var p3 = y3 * w + x3;
          if (!filled[p3]) continue;
          var ar = 0, ag = 0, ab = 0, an = 0;
          for (var dy3 = -1; dy3 <= 1; dy3++) {
            for (var dx3 = -1; dx3 <= 1; dx3++) {
              var yy3 = y3 + dy3, xx3 = x3 + dx3;
              if (yy3 < 0 || yy3 >= h || xx3 < 0 || xx3 >= w) continue;
              var q3 = yy3 * w + xx3;
              if (!mask[q3] || (filled[q3] && !(dx3 === 0 && dy3 === 0))) {
                ar += rgb[q3 * 3]; ag += rgb[q3 * 3 + 1]; ab += rgb[q3 * 3 + 2]; an++;
              }
            }
          }
          if (an > 0) upd.push([p3, ar / an, ag / an, ab / an]);
        }
      }
      for (var u = 0; u < upd.length; u++) {
        var uu = upd[u];
        rgb[uu[0] * 3] = rgb[uu[0] * 3] * 0.55 + uu[1] * 0.45;
        rgb[uu[0] * 3 + 1] = rgb[uu[0] * 3 + 1] * 0.55 + uu[2] * 0.45;
        rgb[uu[0] * 3 + 2] = rgb[uu[0] * 3 + 2] * 0.55 + uu[3] * 0.45;
      }
    }
    return filled;
  }

  function inpaint(rgba, w, h, mask, opts) {
    opts = opts || {};
    var onProgress = opts.onProgress || function () {};
    var level = makeLevel(rgba, w, h, mask);
    if (opts.mode === "em") {
      pyramidFill(level, opts, onProgress);
    } else if (opts.mode === "patch") {
      onionFill(level, {
        patch: opts.patch || 9,
        onProgress: function (p) { onProgress(p * 0.95); }
      });
    } else {
      var pre = shiftFill(level);
      onProgress(0.3);
      onionFill(level, {
        patch: opts.patch || 9,
        preFilled: pre,
        onProgress: function (p) { onProgress(0.3 + p * 0.65); }
      });
    }
    for (var i = 0; i < w * h; i++) {
      if (!mask[i]) continue;
      rgba[i * 4] = Math.max(0, Math.min(255, level.rgb[i * 3]));
      rgba[i * 4 + 1] = Math.max(0, Math.min(255, level.rgb[i * 3 + 1]));
      rgba[i * 4 + 2] = Math.max(0, Math.min(255, level.rgb[i * 3 + 2]));
      rgba[i * 4 + 3] = 255;
    }
    onProgress(1);
    return rgba;
  }

  var api = { inpaint: inpaint };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Inpaint = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
