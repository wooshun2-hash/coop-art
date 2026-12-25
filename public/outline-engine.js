/**
 * 협동화 테두리선 추출 엔진 (Client-side Canvas 2D)
 * - 컬러링 도안 (DoG: Difference of Gaussians)
 * - 정밀 윤곽선 (Sobel Edge Detection)
 * - 만화·일러스트 선따기 (Adaptive Integral Threshold)
 * - 실루엣·포스터 (High-Contrast Ink)
 * + 선 굵기 조절(Morphological Dilation), 잡티 제거(Despeckle), 샘플 일러스트 생성
 */
(function (global) {
  "use strict";

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function toGrayscale(rgba, w, h, contrastBoost) {
    const len = w * h;
    const gray = new Float32Array(len);
    const factor = contrastBoost !== 0 ? (259 * (contrastBoost + 255)) / (255 * (259 - contrastBoost)) : 1;
    for (let i = 0, p = 0; i < len; i++, p += 4) {
      const a = rgba[p + 3] / 255;
      // Alpha-composite onto pure white background
      const r = rgba[p] * a + 255 * (1 - a);
      const g = rgba[p + 1] * a + 255 * (1 - a);
      const b = rgba[p + 2] * a + 255 * (1 - a);
      let lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (contrastBoost !== 0) {
        lum = clamp(factor * (lum - 128) + 128, 0, 255);
      }
      gray[i] = lum;
    }
    return gray;
  }

  // Fast separable 1D box blur (3 passes approximates Gaussian smoothly in O(N))
  function boxBlurH(src, dst, w, h, radius) {
    const inv = 1 / (radius * 2 + 1);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = src[row] * (radius + 1);
      for (let i = 1; i <= radius; i++) {
        sum += src[row + Math.min(w - 1, i)];
      }
      for (let x = 0; x < w; x++) {
        dst[row + x] = sum * inv;
        const left = x - radius;
        const right = x + radius + 1;
        sum -= src[row + (left < 0 ? 0 : left)];
        sum += src[row + (right >= w ? w - 1 : right)];
      }
    }
  }

  function boxBlurV(src, dst, w, h, radius) {
    const inv = 1 / (radius * 2 + 1);
    for (let x = 0; x < w; x++) {
      let sum = src[x] * (radius + 1);
      for (let i = 1; i <= radius; i++) {
        sum += src[Math.min(h - 1, i) * w + x];
      }
      for (let y = 0; y < h; y++) {
        dst[y * w + x] = sum * inv;
        const top = y - radius;
        const bottom = y + radius + 1;
        sum -= src[(top < 0 ? 0 : top) * w + x];
        sum += src[(bottom >= h ? h - 1 : bottom) * w + x];
      }
    }
  }

  function gaussianApprox(gray, w, h, radius) {
    const r = Math.max(1, Math.round(radius));
    let a = new Float32Array(gray);
    let b = new Float32Array(w * h);
    for (let pass = 0; pass < 2; pass++) {
      boxBlurH(a, b, w, h, r);
      boxBlurV(b, a, w, h, r);
    }
    return a;
  }

  function runDoG(gray, w, h, opts) {
    const smooth = clamp(Number(opts.smooth) || 3, 1, 10);
    const sensitivity = clamp(Number(opts.sensitivity) || 55, 1, 100);

    const r1 = Math.max(1, Math.round(smooth * 0.55));
    const r2 = Math.max(r1 + 1, Math.round(smooth * 1.45 + 1));

    const g1 = gaussianApprox(gray, w, h, r1);
    const g2 = gaussianApprox(gray, w, h, r2);

    // Higher sensitivity => lower threshold => more lines detected
    const thresh = 22 - (sensitivity / 100) * 19.5; // range ~2.5 to 22
    const softBand = 5.5;
    const out = new Uint8Array(w * h);

    for (let i = 0; i < out.length; i++) {
      // Dark strokes appear where g2 (wider blur) is brighter than g1 (tighter blur)
      const diff = g2[i] - g1[i];
      if (diff <= thresh) {
        out[i] = 255;
      } else if (diff >= thresh + softBand) {
        out[i] = 0;
      } else {
        const t = (diff - thresh) / softBand;
        out[i] = Math.round(255 * (1 - t));
      }
    }
    return out;
  }

  function runSobel(gray, w, h, opts) {
    const smooth = clamp(Number(opts.smooth) || 3, 1, 10);
    const sensitivity = clamp(Number(opts.sensitivity) || 55, 1, 100);
    const blurred = smooth >= 2 ? gaussianApprox(gray, w, h, Math.max(1, Math.round(smooth * 0.6))) : gray;

    const out = new Uint8Array(w * h);
    out.fill(255);

    const thresh = 150 - (sensitivity / 100) * 132; // ~18 to 150
    const softBand = 28;

    for (let y = 1; y < h - 1; y++) {
      const ym1 = (y - 1) * w;
      const y0 = y * w;
      const yp1 = (y + 1) * w;
      for (let x = 1; x < w - 1; x++) {
        const tl = blurred[ym1 + x - 1];
        const tc = blurred[ym1 + x];
        const tr = blurred[ym1 + x + 1];
        const ml = blurred[y0 + x - 1];
        const mr = blurred[y0 + x + 1];
        const bl = blurred[yp1 + x - 1];
        const bc = blurred[yp1 + x];
        const br = blurred[yp1 + x + 1];

        const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
        const mag = Math.sqrt(gx * gx + gy * gy) * 0.45;

        if (mag <= thresh) {
          out[y0 + x] = 255;
        } else if (mag >= thresh + softBand) {
          out[y0 + x] = 0;
        } else {
          const t = (mag - thresh) / softBand;
          out[y0 + x] = Math.round(255 * (1 - t));
        }
      }
    }
    return out;
  }

  function runAdaptiveManga(gray, w, h, opts) {
    const smooth = clamp(Number(opts.smooth) || 3, 1, 10);
    const sensitivity = clamp(Number(opts.sensitivity) || 55, 1, 100);
    const src = smooth >= 2 ? gaussianApprox(gray, w, h, Math.max(1, Math.floor(smooth * 0.4))) : gray;

    // Build summed-area table (Integral Image)
    const stride = w + 1;
    const sat = new Float64Array((w + 1) * (h + 1));
    for (let y = 1; y <= h; y++) {
      let rowSum = 0;
      const srcRow = (y - 1) * w;
      const curRow = y * stride;
      const prevRow = (y - 1) * stride;
      for (let x = 1; x <= w; x++) {
        rowSum += src[srcRow + x - 1];
        sat[curRow + x] = sat[prevRow + x] + rowSum;
      }
    }

    const radius = Math.max(4, Math.round(smooth * 2.4 + 4));
    const bias = 24 - (sensitivity / 100) * 20; // 4..24
    const out = new Uint8Array(w * h);

    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(h, y + radius + 1);
      const r1 = y1 * stride;
      const r2 = y2 * stride;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(w, x + radius + 1);
        const area = (x2 - x1) * (y2 - y1);
        const sum = sat[r2 + x2] - sat[r1 + x2] - sat[r2 + x1] + sat[r1 + x1];
        const localMean = sum / area;
        const diff = localMean - src[row + x];
        if (diff <= bias) {
          out[row + x] = 255;
        } else if (diff >= bias + 12) {
          out[row + x] = 0;
        } else {
          out[row + x] = Math.round(255 * (1 - (diff - bias) / 12));
        }
      }
    }
    return out;
  }

  function runPosterInk(gray, w, h, opts) {
    const sobel = runSobel(gray, w, h, opts);
    const smooth = clamp(Number(opts.smooth) || 3, 1, 10);
    const sensitivity = clamp(Number(opts.sensitivity) || 55, 1, 100);
    const blurred = gaussianApprox(gray, w, h, Math.max(1, Math.round(smooth * 0.9)));
    const darkCutoff = 40 + (sensitivity / 100) * 65;

    const out = new Uint8Array(w * h);
    for (let i = 0; i < out.length; i++) {
      const ink = blurred[i] < darkCutoff ? 0 : 255;
      out[i] = Math.min(sobel[i], ink);
    }
    return out;
  }

  // Remove isolated dark speckles (8-neighbor connectivity filter)
  function despeckle(buf, w, h, passes) {
    let cur = buf;
    for (let p = 0; p < passes; p++) {
      const next = new Uint8Array(cur);
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const idx = row + x;
          if (cur[idx] >= 200) continue;
          let darkNeighbors = 0;
          if (cur[idx - w - 1] < 185) darkNeighbors++;
          if (cur[idx - w] < 185) darkNeighbors++;
          if (cur[idx - w + 1] < 185) darkNeighbors++;
          if (cur[idx - 1] < 185) darkNeighbors++;
          if (cur[idx + 1] < 185) darkNeighbors++;
          if (cur[idx + w - 1] < 185) darkNeighbors++;
          if (cur[idx + w] < 185) darkNeighbors++;
          if (cur[idx + w + 1] < 185) darkNeighbors++;
          if (darkNeighbors <= 2) {
            next[idx] = 255;
          }
        }
      }
      cur = next;
    }
    return cur;
  }

  // Thicken black lines using min-filter (morphological dilation of dark ink)
  function thickenLines(buf, w, h, amount) {
    const steps = clamp(Math.round(amount), 0, 4);
    let cur = buf;
    for (let s = 0; s < steps; s++) {
      const next = new Uint8Array(cur);
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const idx = row + x;
          let m = cur[idx];
          if (cur[idx - 1] < m) m = cur[idx - 1];
          if (cur[idx + 1] < m) m = cur[idx + 1];
          if (cur[idx - w] < m) m = cur[idx - w];
          if (cur[idx + w] < m) m = cur[idx + w];
          if (s >= 1) {
            if (cur[idx - w - 1] < m) m = cur[idx - w - 1];
            if (cur[idx - w + 1] < m) m = cur[idx - w + 1];
            if (cur[idx + w - 1] < m) m = cur[idx + w - 1];
            if (cur[idx + w + 1] < m) m = cur[idx + w + 1];
          }
          next[idx] = m;
        }
      }
      cur = next;
    }
    return cur;
  }

  function extractOutline(sourceCanvas, targetCanvas, options) {
    const opts = options || {};
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    targetCanvas.width = w;
    targetCanvas.height = h;

    const sctx = sourceCanvas.getContext("2d", { willReadFrequently: true });
    const tctx = targetCanvas.getContext("2d", { willReadFrequently: true });
    const srcImg = sctx.getImageData(0, 0, w, h);

    const contrast = clamp(Number(opts.contrast) || 0, -60, 80);
    const gray = toGrayscale(srcImg.data, w, h, contrast);

    let lineBuf;
    switch (opts.mode) {
      case "sobel":
        lineBuf = runSobel(gray, w, h, opts);
        break;
      case "manga":
        lineBuf = runAdaptiveManga(gray, w, h, opts);
        break;
      case "poster":
        lineBuf = runPosterInk(gray, w, h, opts);
        break;
      case "coloring":
      default:
        lineBuf = runDoG(gray, w, h, opts);
        break;
    }

    const despecklePasses = clamp(Number(opts.despeckle) || 0, 0, 3);
    if (despecklePasses > 0) {
      lineBuf = despeckle(lineBuf, w, h, despecklePasses);
    }

    const thickness = clamp(Number(opts.thickness) || 0, 0, 4);
    if (thickness > 0) {
      lineBuf = thickenLines(lineBuf, w, h, thickness);
    }

    const darkness = clamp(Number(opts.lineDarkness) || 100, 40, 100) / 100;
    const invert = Boolean(opts.invert);
    const outImg = tctx.createImageData(w, h);
    const dst = outImg.data;

    for (let i = 0, p = 0; i < lineBuf.length; i++, p += 4) {
      let v = lineBuf[i];
      // Adjust ink darkness (keeps white at 255, softens pure black if darkness < 1)
      v = Math.round(255 - (255 - v) * darkness);
      if (invert) v = 255 - v;
      dst[p] = v;
      dst[p + 1] = v;
      dst[p + 2] = v;
      dst[p + 3] = 255;
    }

    tctx.putImageData(outImg, 0, 0);
    return targetCanvas;
  }

  // Transform source image (rotate / flip / cap resolution for crisp speed)
  function prepareSourceCanvas(img, rotationDeg, flipH, maxEdge) {
    const cap = maxEdge || 1400;
    const rot = ((rotationDeg % 360) + 360) % 360;
    const swapped = rot === 90 || rot === 270;
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const scale = Math.min(1, cap / Math.max(iw, ih));
    const sw = Math.max(1, Math.round(iw * scale));
    const sh = Math.max(1, Math.round(ih * scale));

    const canvas = document.createElement("canvas");
    canvas.width = swapped ? sh : sw;
    canvas.height = swapped ? sw : sh;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    if (flipH) ctx.scale(-1, 1);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(img, -sw / 2, -sh / 2, sw, sh);
    ctx.restore();
    return canvas;
  }

  // Rich built-in classroom sample artworks (zero external image links)
  function createSampleCanvas(key, width, height) {
    const w = width || 1120;
    const h = height || 840;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    const sx = w / 1120;
    const sy = h / 840;
    ctx.save();
    ctx.scale(sx, sy);

    if (key === "space") {
      // Sky gradient
      const sky = ctx.createLinearGradient(0, 0, 0, 840);
      sky.addColorStop(0, "#1d2754");
      sky.addColorStop(1, "#3d4f94");
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, 1120, 840);

      // Stars
      ctx.fillStyle = "#ffe58f";
      const stars = [
        [130, 120, 16], [280, 90, 10], [490, 110, 14], [790, 100, 18],
        [980, 160, 12], [170, 390, 12], [930, 440, 16], [620, 720, 14], [250, 710, 12],
      ];
      stars.forEach(([cx, cy, r]) => {
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
          const rad = i % 2 === 0 ? r : r * 0.45;
          const a = (Math.PI / 5) * i - Math.PI / 2;
          const x = cx + Math.cos(a) * rad;
          const y = cy + Math.sin(a) * rad;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "#141a33";
        ctx.lineWidth = 3;
        ctx.stroke();
      });

      // Ringed Planet (Saturn)
      ctx.save();
      ctx.translate(230, 250);
      ctx.fillStyle = "#f2a65a";
      ctx.strokeStyle = "#161b33";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(0, 0, 86, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.rotate(-0.32);
      ctx.strokeStyle = "#ffd97d";
      ctx.lineWidth = 18;
      ctx.beginPath();
      ctx.ellipse(0, 0, 150, 36, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "#161b33";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.ellipse(0, 0, 159, 44, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Earth at bottom left
      ctx.fillStyle = "#4fa3e3";
      ctx.strokeStyle = "#161b33";
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(140, 790, 210, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#6cc474";
      ctx.beginPath();
      ctx.ellipse(120, 720, 78, 48, 0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(240, 800, 62, 42, -0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Moon top right
      ctx.fillStyle = "#f5efd8";
      ctx.beginPath();
      ctx.arc(910, 250, 92, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      [[880, 225, 20], [945, 240, 14], [910, 290, 24]].forEach(([x, y, r]) => {
        ctx.fillStyle = "#ded6ba";
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });

      // Center Rocket
      ctx.save();
      ctx.translate(570, 430);
      ctx.rotate(0.45);
      // Flame
      ctx.fillStyle = "#ff7b47";
      ctx.beginPath();
      ctx.moveTo(-42, 145);
      ctx.quadraticCurveTo(0, 270, 42, 145);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#ffd15c";
      ctx.beginPath();
      ctx.moveTo(-22, 145);
      ctx.quadraticCurveTo(0, 220, 22, 145);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Fins
      ctx.fillStyle = "#e05344";
      ctx.beginPath();
      ctx.moveTo(-78, 50);
      ctx.lineTo(-145, 165);
      ctx.lineTo(-65, 140);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(78, 50);
      ctx.lineTo(145, 165);
      ctx.lineTo(65, 140);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Body
      ctx.fillStyle = "#f7f9fc";
      ctx.beginPath();
      ctx.moveTo(0, -210);
      ctx.bezierCurveTo(105, -90, 100, 65, 72, 145);
      ctx.lineTo(-72, 145);
      ctx.bezierCurveTo(-100, 65, -105, -90, 0, -210);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Nose cap
      ctx.fillStyle = "#e05344";
      ctx.beginPath();
      ctx.moveTo(0, -210);
      ctx.quadraticCurveTo(50, -145, 62, -95);
      ctx.lineTo(-62, -95);
      ctx.quadraticCurveTo(-50, -145, 0, -210);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Window
      ctx.fillStyle = "#79d2f5";
      ctx.beginPath();
      ctx.arc(0, -10, 44, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Cute Astronaut Wave
      ctx.save();
      ctx.translate(840, 600);
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#161b33";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.roundRect(-48, 35, 96, 105, 28);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -18, 56, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#4874b8";
      ctx.beginPath();
      ctx.roundRect(-36, -42, 72, 46, 18);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (key === "forest") {
      // Sky
      ctx.fillStyle = "#dff1ff";
      ctx.fillRect(0, 0, 1120, 840);
      ctx.strokeStyle = "#222938";
      ctx.lineWidth = 6;

      // Sun
      ctx.fillStyle = "#ffd75e";
      ctx.beginPath();
      ctx.arc(170, 150, 68, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Clouds
      const drawCloud = (cx, cy, s) => {
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(cx, cy, 42 * s, 0, Math.PI * 2);
        ctx.arc(cx + 42 * s, cy - 14 * s, 50 * s, 0, Math.PI * 2);
        ctx.arc(cx + 90 * s, cy, 40 * s, 0, Math.PI * 2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      };
      drawCloud(760, 145, 1.15);
      drawCloud(360, 120, 0.85);

      // Rolling Hills
      ctx.fillStyle = "#9ad97d";
      ctx.beginPath();
      ctx.moveTo(0, 600);
      ctx.quadraticCurveTo(320, 500, 620, 600);
      ctx.quadraticCurveTo(880, 680, 1120, 560);
      ctx.lineTo(1120, 840);
      ctx.lineTo(0, 840);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#76c45b";
      ctx.beginPath();
      ctx.moveTo(0, 680);
      ctx.quadraticCurveTo(440, 600, 1120, 695);
      ctx.lineTo(1120, 840);
      ctx.lineTo(0, 840);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Big Tree Trunk
      ctx.fillStyle = "#9c6644";
      ctx.beginPath();
      ctx.moveTo(495, 670);
      ctx.quadraticCurveTo(515, 520, 505, 390);
      ctx.lineTo(615, 390);
      ctx.quadraticCurveTo(605, 520, 635, 670);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Tree Canopy
      const puffs = [
        [560, 275, 130], [420, 325, 112], [700, 325, 112],
        [455, 215, 95], [665, 215, 95], [560, 170, 98],
      ];
      ctx.fillStyle = "#52b788";
      puffs.forEach(([x, y, r]) => {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });

      // Apples on tree
      ctx.fillStyle = "#e6534b";
      [[440, 310], [560, 240], [670, 300], [505, 360], [620, 355]].forEach(([x, y]) => {
        ctx.beginPath();
        ctx.arc(x, y, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });

      // Friendly Bear on left
      ctx.save();
      ctx.translate(250, 620);
      ctx.fillStyle = "#c08552";
      ctx.beginPath();
      ctx.arc(-44, -76, 22, 0, Math.PI * 2);
      ctx.arc(44, -76, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 62, 68, 82, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -32, 60, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#f3d5b5";
      ctx.beginPath();
      ctx.ellipse(0, -14, 28, 20, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Rabbit on right
      ctx.save();
      ctx.translate(870, 635);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.ellipse(-20, -108, 16, 48, -0.15, 0, Math.PI * 2);
      ctx.ellipse(20, -108, 16, 48, 0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 48, 54, 68, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -35, 48, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Flowers
      [[120, 750], [410, 745], [710, 750], [990, 740]].forEach(([x, y]) => {
        ctx.fillStyle = "#ff8fab";
        for (let i = 0; i < 5; i++) {
          const a = (Math.PI * 2 * i) / 5;
          ctx.beginPath();
          ctx.arc(x + Math.cos(a) * 20, y + Math.sin(a) * 20, 14, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.fillStyle = "#ffd166";
        ctx.beginPath();
        ctx.arc(x, y, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
    } else {
      // Default: "village" (행복한 우리 학교 마을)
      ctx.fillStyle = "#e6f4ff";
      ctx.fillRect(0, 0, 1120, 840);
      ctx.strokeStyle = "#1d2433";
      ctx.lineWidth = 6;

      // Rainbow arc
      const rainbowColors = ["#f26b5e", "#f7b267", "#ffe066", "#74c69d", "#6ea8fe"];
      rainbowColors.forEach((col, idx) => {
        ctx.strokeStyle = col;
        ctx.lineWidth = 24;
        ctx.beginPath();
        ctx.arc(560, 560, 420 - idx * 24, Math.PI, 0);
        ctx.stroke();
      });
      ctx.strokeStyle = "#1d2433";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(560, 560, 432, Math.PI, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(560, 560, 312, Math.PI, 0);
      ctx.stroke();

      // Sun
      ctx.fillStyle = "#ffd452";
      ctx.beginPath();
      ctx.arc(950, 140, 62, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Ground
      ctx.fillStyle = "#95d578";
      ctx.beginPath();
      ctx.moveTo(0, 600);
      ctx.quadraticCurveTo(560, 540, 1120, 600);
      ctx.lineTo(1120, 840);
      ctx.lineTo(0, 840);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Path
      ctx.fillStyle = "#f2dfb9";
      ctx.beginPath();
      ctx.moveTo(510, 610);
      ctx.quadraticCurveTo(550, 710, 460, 840);
      ctx.lineTo(660, 840);
      ctx.quadraticCurveTo(610, 710, 610, 610);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Center School Building
      ctx.fillStyle = "#fff5e4";
      ctx.fillRect(360, 390, 400, 230);
      ctx.strokeRect(360, 390, 400, 230);

      // Roof
      ctx.fillStyle = "#e0624b";
      ctx.beginPath();
      ctx.moveTo(330, 390);
      ctx.lineTo(560, 275);
      ctx.lineTo(790, 390);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Clock Tower
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(560, 345, 34, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(560, 345);
      ctx.lineTo(560, 323);
      ctx.moveTo(560, 345);
      ctx.lineTo(577, 345);
      ctx.stroke();

      // School Door & Windows
      ctx.fillStyle = "#b07d56";
      ctx.fillRect(515, 515, 90, 105);
      ctx.strokeRect(515, 515, 90, 105);

      ctx.fillStyle = "#9ad1f5";
      [[395, 425], [475, 425], [595, 425], [675, 425], [395, 520], [675, 520]].forEach(([x, y]) => {
        ctx.fillRect(x, y, 56, 62);
        ctx.strokeRect(x, y, 56, 62);
      });

      // Left & Right Houses
      const drawHouse = (x, y, roofCol, wallCol) => {
        ctx.fillStyle = wallCol;
        ctx.fillRect(x, y, 165, 145);
        ctx.strokeRect(x, y, 165, 145);
        ctx.fillStyle = roofCol;
        ctx.beginPath();
        ctx.moveTo(x - 20, y);
        ctx.lineTo(x + 82, y - 75);
        ctx.lineTo(x + 185, y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#9ad1f5";
        ctx.fillRect(x + 28, y + 36, 44, 44);
        ctx.strokeRect(x + 28, y + 36, 44, 44);
        ctx.fillStyle = "#b07d56";
        ctx.fillRect(x + 98, y + 65, 44, 80);
        ctx.strokeRect(x + 98, y + 65, 44, 80);
      };
      drawHouse(95, 480, "#5c7aea", "#fff0c9");
      drawHouse(860, 480, "#f2994a", "#f9e8ef");

      // Trees
      [[295, 590], [825, 590], [180, 725], [945, 725]].forEach(([x, y]) => {
        ctx.fillStyle = "#8d5b4c";
        ctx.fillRect(x - 14, y - 20, 28, 70);
        ctx.strokeRect(x - 14, y - 20, 28, 70);
        ctx.fillStyle = "#52b788";
        ctx.beginPath();
        ctx.arc(x, y - 48, 46, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
    }

    ctx.restore();
    return canvas;
  }

  global.OutlineEngine = {
    extractOutline,
    prepareSourceCanvas,
    createSampleCanvas,
  };
})(window);
