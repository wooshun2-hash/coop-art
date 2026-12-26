/**
 * 협동화 자동 최적화 테두리선 추출 엔진 (v6 — Multi-Scale Soft Anti-Aliased Dual-Track Engine)
 *
 * 10종 실제 공개 이미지(봄동산 협동화 · 복주머니 클립아트 · 오픈클립아트 · 카툰 동물 ·
 * 호쿠사이 판화 · 피터래빗 동화 · 고흐 별이빛나는밤 · 모네 수련 · 고양이 벚꽃 실사) 기반 튜닝:
 *
 * 1. 정밀 자동 판별(선화·일러스트 vs 사진·명화):
 *    - 선(경계)을 제외한 '배경 면 내부'의 미세 노이즈와 얇은 어두운 골짜기(선화) 비율로 정확 판별
 *    - 수동 강제 선택(sourceType: "auto" | "illustration" | "photo")도 지원
 * 2. 선화·일러스트 트랙 (Multi-Scale Gaussian Color-Dodge + Smoothstep Anti-Aliasing):
 *    - r=2(초미세 눈·입·글자·꽃잎) + r=5(굵은 외곽선·리본·테두리) 멀티스케일 융합
 *    - 딱딱한 이진화 대신 부드러운 S-커브 안티앨리어싱으로 2×2px 눈·한글 글자까지 원화처럼 선명하게 보존
 *    - 어두운 머리카락·칠판·밤하늘 내부는 자동으로 하얗게 비워 인쇄 토너 절약
 *    - 선이 없는 색상 경계(무지개·구름 등)만 기존 선 주변을 피해 1px 단일선으로 자동 보완
 * 3. 사진·명화 트랙 (Edge-Preserving Bilateral + 다채널 4방향 1px NMS + 연결 영역 잡티 제거):
 *    - 피부·풀잎·유화 붓터치 노이즈는 정리하고 주요 사물 윤곽선만 인쇄하기 좋게 추출
 */
(function (global) {
  "use strict";

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function extractChannels(rgba, w, h) {
    const len = w * h;
    const Y = new Float32Array(len);  // Rec.601 luminance (for classification & photo NMS)
    const V = new Float32Array(len);  // Vivid-color-safe brightness (keeps bright red/blue/green fills hollow white!)
    const C1 = new Float32Array(len); // R - G
    const C2 = new Float32Array(len); // 0.5*(R+G) - B

    const hist = new Uint32Array(256);
    for (let i = 0, p = 0; i < len; i++, p += 4) {
      const a = rgba[p + 3] / 255;
      const r = rgba[p] * a + 255 * (1 - a);
      const g = rgba[p + 1] * a + 255 * (1 - a);
      const b = rgba[p + 2] * a + 255 * (1 - a);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const chroma = mx - mn;

      Y[i] = lum;
      // Vivid colors (red, blue, green) have high max(R,G,B) & high chroma -> treat as bright fill, NOT black ink!
      // Dark outlines (black, charcoal, dark sepia) have low max(R,G,B) & low chroma -> stay genuinely dark!
      const satBoost = chroma > 28 ? Math.min(48, (chroma - 28) * 0.42) : 0;
      V[i] = clamp(0.82 * mx + 0.18 * lum + satBoost, 0, 255);

      C1[i] = r - g;
      C2[i] = 0.5 * (r + g) - b;
      hist[clamp(Math.round(lum), 0, 255)]++;
    }

    // Gentle auto-levels only for noticeably low-contrast images
    const lowTarget = len * 0.015;
    const highTarget = len * 0.985;
    let acc = 0, pLow = 0, pHigh = 255;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= lowTarget) { pLow = i; break; }
    }
    acc = 0;
    for (let i = 255; i >= 0; i--) {
      acc += hist[i];
      if (acc >= len - highTarget) { pHigh = i; break; }
    }

    const span = pHigh - pLow;
    if (span > 30 && span < 195) {
      const lo = pLow * 0.5;
      const hi = 255 - (255 - pHigh) * 0.5;
      const invSpan = 255 / Math.max(20, hi - lo);
      for (let i = 0; i < len; i++) {
        Y[i] = clamp((Y[i] - lo) * invSpan, 0, 255);
      }
    }

    return { Y, V, C1, C2 };
  }

  function boxBlurPass(src, dst, w, h, radius) {
    const r = Math.max(1, Math.round(radius));
    const tmp = new Float32Array(w * h);
    const inv = 1 / (r * 2 + 1);

    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = src[row] * (r + 1);
      for (let i = 1; i <= r; i++) sum += src[row + Math.min(w - 1, i)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum * inv;
        const l = x - r;
        const ri = x + r + 1;
        sum -= src[row + (l < 0 ? 0 : l)];
        sum += src[row + (ri >= w ? w - 1 : ri)];
      }
    }

    for (let x = 0; x < w; x++) {
      let sum = tmp[x] * (r + 1);
      for (let i = 1; i <= r; i++) sum += tmp[Math.min(h - 1, i) * w + x];
      for (let y = 0; y < h; y++) {
        dst[y * w + x] = sum * inv;
        const t = y - r;
        const b = y + r + 1;
        sum -= tmp[(t < 0 ? 0 : t) * w + x];
        sum += tmp[(b >= h ? h - 1 : b) * w + x];
      }
    }
  }

  function gaussianBlur(src, w, h, radius) {
    const a = new Float32Array(w * h);
    const b = new Float32Array(w * h);
    boxBlurPass(src, a, w, h, radius);
    boxBlurPass(a, b, w, h, radius);
    return b;
  }

  function dilateBinaryMask(mask, w, h, radius) {
    const r = Math.max(1, Math.round(radius));
    const len = w * h;
    const tmp = new Uint8Array(len);
    const dst = new Uint8Array(len);

    for (let y = 0; y < h; y++) {
      const row = y * w;
      let count = 0;
      for (let x = 0; x <= Math.min(w - 1, r); x++) if (mask[row + x]) count++;
      for (let x = 0; x < w; x++) {
        tmp[row + x] = count > 0 ? 1 : 0;
        const outL = x - r;
        const inR = x + r + 1;
        if (outL >= 0 && mask[row + outL]) count--;
        if (inR < w && mask[row + inR]) count++;
      }
    }

    for (let x = 0; x < w; x++) {
      let count = 0;
      for (let y = 0; y <= Math.min(h - 1, r); y++) if (tmp[y * w + x]) count++;
      for (let y = 0; y < h; y++) {
        dst[y * w + x] = count > 0 ? 1 : 0;
        const outT = y - r;
        const inB = y + r + 1;
        if (outT >= 0 && tmp[outT * w + x]) count--;
        if (inB < h && tmp[inB * w + x]) count++;
      }
    }
    return dst;
  }

  function bilateral1D(src, w, h, radius, sigmaR) {
    const r = Math.max(1, Math.round(radius));
    const len = w * h;
    const tmp = new Float32Array(len);
    const dst = new Float32Array(len);
    const invTwoSigR2 = 1 / (2 * sigmaR * sigmaR);
    const invTwoSigS2 = 1 / (2 * Math.max(1, r * 0.75) * Math.max(1, r * 0.75));

    const sWeights = new Float32Array(r + 1);
    for (let k = 0; k <= r; k++) sWeights[k] = Math.exp(-(k * k) * invTwoSigS2);

    const rLut = new Float32Array(512);
    for (let d = 0; d < 512; d++) rLut[d] = Math.exp(-(d * d) * invTwoSigR2);

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const center = src[row + x];
        let wSum = 1, vSum = center;
        for (let k = 1; k <= r; k++) {
          const sw = sWeights[k];
          const vl = src[row + (x - k >= 0 ? x - k : 0)];
          const vr = src[row + (x + k < w ? x + k : w - 1)];
          const wl = sw * rLut[Math.min(511, Math.abs(vl - center) | 0)];
          const wr = sw * rLut[Math.min(511, Math.abs(vr - center) | 0)];
          vSum += vl * wl + vr * wr;
          wSum += wl + wr;
        }
        tmp[row + x] = vSum / wSum;
      }
    }

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const center = tmp[row + x];
        let wSum = 1, vSum = center;
        for (let k = 1; k <= r; k++) {
          const sw = sWeights[k];
          const vt = tmp[(y - k >= 0 ? y - k : 0) * w + x];
          const vb = tmp[(y + k < h ? y + k : h - 1) * w + x];
          const wt = sw * rLut[Math.min(511, Math.abs(vt - center) | 0)];
          const wb = sw * rLut[Math.min(511, Math.abs(vb - center) | 0)];
          vSum += vt * wt + vb * wb;
          wSum += wt + wb;
        }
        dst[row + x] = vSum / wSum;
      }
    }

    return dst;
  }

  // Multi-scale Gaussian Color-Dodge valley response (preserves 2x2 eyes AND thick frames while keeping dark fills white!)
  function computeMultiScaleValley(Y, w, h, rFine, rMed) {
    const bgFine = gaussianBlur(Y, w, h, rFine);
    const bgMed = gaussianBlur(Y, w, h, rMed);
    const len = w * h;
    const score = new Float32Array(len);

    for (let i = 0; i < len; i++) {
      const y = Y[i];
      let s1 = 0;
      const bf = bgFine[i];
      if (bf > 24 && y < bf) {
        const drop = bf - y;
        if (drop > 6) {
          s1 = (drop / Math.max(38, bf)) * Math.min(1, (drop - 5) / 22) * 285;
        }
      }

      let s2 = 0;
      const bm = bgMed[i];
      if (bm > 24 && y < bm) {
        const drop = bm - y;
        if (drop > 8) {
          s2 = (drop / Math.max(38, bm)) * Math.min(1, (drop - 6) / 26) * 255;
        }
      }

      score[i] = s1 > s2 ? s1 : s2;
    }
    return { score, bgFine, bgMed };
  }

  /**
   * Accurate Illustration vs Photo/Painting Classifier
   * Key insight: Measure interior smoothness ONLY on non-edge pixels (grad < 18),
   * so dense detailed illustrations (like spring_mural with 20 kids & flowers!) are NEVER
   * misclassified as noisy photos!
   */
  function classifyImage(Y, C1, C2, valleyScore, w, h) {
    let interiorCount = 0;
    let interiorNoiseSum = 0;
    let veryFlatCount = 0;
    let brightCount = 0;
    let crispInkOnBright = 0;
    let total = 0;
    const step = Math.max(1, Math.floor(Math.min(w, h) / 240));

    for (let y = 2; y < h - 2; y += step) {
      const row = y * w;
      for (let x = 2; x < w - 2; x += step) {
        const idx = row + x;
        const v = Y[idx];
        const gY = Math.abs(Y[idx + 1] - Y[idx - 1]) + Math.abs(Y[idx + w] - Y[idx - w]);
        const gC = Math.abs(C1[idx + 1] - C1[idx - 1]) + Math.abs(C2[idx + 1] - C2[idx - 1]);

        if (gY < 6 && gC < 10) veryFlatCount++;
        if (v > 165) brightCount++;

        // Only measure micro-texture inside smooth surfaces (ignoring intentional drawn outlines!)
        if (gY < 20) {
          const avg4 = 0.25 * (Y[idx - 1] + Y[idx + 1] + Y[idx - w] + Y[idx + w]);
          interiorNoiseSum += Math.abs(v - avg4);
          interiorCount++;
        }

        // Sharp dark line pixel next to bright/pastel fill
        if (valleyScore[idx] > 48 && v < 145) {
          crispInkOnBright++;
        }
        total++;
      }
    }

    const interiorNoise = interiorCount > 30 ? interiorNoiseSum / interiorCount : 9;
    const veryFlatRatio = veryFlatCount / Math.max(1, total);
    const brightRatio = brightCount / Math.max(1, total);
    const inkRatioEst = crispInkOnBright / Math.max(1, total);

    // Illustrations/clipart/woodblocks have clean low-noise flat interiors OR bright pastel fills with crisp dark lines
    const isIllustration =
      (veryFlatRatio > 0.28 && interiorNoise < 2.25) ||
      (brightRatio > 0.42 && inkRatioEst > 0.035 && interiorNoise < 2.6) ||
      (veryFlatRatio > 0.45 && interiorNoise < 3.0);

    const isLowResUpscaled = interiorNoise < 0.75 && veryFlatRatio > 0.45;

    const isEn = typeof document !== "undefined" && document.documentElement?.lang === "en";
    return {
      kind: isIllustration ? "illustration" : "photo",
      label: isIllustration
        ? isEn
          ? "Illustration detected"
          : "일러스트·선화 자동 감지"
        : isEn
        ? "Photo / painting detected"
        : "사진·명화 자동 감지",
      isLowResUpscaled,
      interiorNoise,
      veryFlatRatio,
      brightRatio,
      inkRatioEst,
    };
  }

  function multiChannelNMS(Y, C1, C2, w, h) {
    const len = w * h;
    const mag = new Float32Array(len);
    const dir = new Uint8Array(len);

    for (let y = 1; y < h - 1; y++) {
      const ym = (y - 1) * w;
      const y0 = y * w;
      const yp = (y + 1) * w;
      for (let x = 1; x < w - 1; x++) {
        const gYx = (-Y[ym + x - 1] + Y[ym + x + 1] - 2 * Y[y0 + x - 1] + 2 * Y[y0 + x + 1] - Y[yp + x - 1] + Y[yp + x + 1]) * 0.25;
        const gYy = (-Y[ym + x - 1] - 2 * Y[ym + x] - Y[ym + x + 1] + Y[yp + x - 1] + 2 * Y[yp + x] + Y[yp + x + 1]) * 0.25;
        const mY = Math.hypot(gYx, gYy);

        const g1x = (-C1[ym + x - 1] + C1[ym + x + 1] - 2 * C1[y0 + x - 1] + 2 * C1[y0 + x + 1] - C1[yp + x - 1] + C1[yp + x + 1]) * 0.16;
        const g1y = (-C1[ym + x - 1] - 2 * C1[ym + x] - C1[ym + x + 1] + C1[yp + x - 1] + 2 * C1[yp + x] + C1[yp + x + 1]) * 0.16;
        const m1 = Math.hypot(g1x, g1y);

        const g2x = (-C2[ym + x - 1] + C2[ym + x + 1] - 2 * C2[y0 + x - 1] + 2 * C2[y0 + x + 1] - C2[yp + x - 1] + C2[yp + x + 1]) * 0.16;
        const g2y = (-C2[ym + x - 1] - 2 * C2[ym + x] - C2[ym + x + 1] + C2[yp + x - 1] + 2 * C2[yp + x] + C2[yp + x + 1]) * 0.16;
        const m2 = Math.hypot(g2x, g2y);

        let m = mY, gx = gYx, gy = gYy;
        if (m1 > m) { m = m1; gx = g1x; gy = g1y; }
        if (m2 > m) { m = m2; gx = g2x; gy = g2y; }

        mag[y0 + x] = m;
        if (m > 3) {
          let angle = Math.atan2(gy, gx) * (180 / Math.PI);
          if (angle < 0) angle += 180;
          if (angle < 22.5 || angle >= 157.5) dir[y0 + x] = 0;
          else if (angle < 67.5) dir[y0 + x] = 1;
          else if (angle < 112.5) dir[y0 + x] = 2;
          else dir[y0 + x] = 3;
        }
      }
    }

    const nms = new Float32Array(len);
    for (let y = 1; y < h - 1; y++) {
      const y0 = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = y0 + x;
        const m = mag[idx];
        if (m <= 3) continue;
        let n1, n2;
        switch (dir[idx]) {
          case 0: n1 = mag[idx - 1]; n2 = mag[idx + 1]; break;
          case 1: n1 = mag[idx - w - 1]; n2 = mag[idx + w + 1]; break;
          case 2: n1 = mag[idx - w]; n2 = mag[idx + w]; break;
          default: n1 = mag[idx - w + 1]; n2 = mag[idx + w - 1]; break;
        }
        if (m >= n1 && m >= n2) nms[idx] = m;
      }
    }
    return nms;
  }

  function hysteresisThreshold(response, w, h, highThresh, lowThresh) {
    const len = w * h;
    const state = new Uint8Array(len);
    const queue = new Int32Array(len);
    let head = 0, tail = 0;

    for (let i = 0; i < len; i++) {
      const v = response[i];
      if (v >= highThresh) {
        state[i] = 2;
        queue[tail++] = i;
      } else if (v >= lowThresh) {
        state[i] = 1;
      }
    }

    const offsets = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
    while (head < tail) {
      const idx = queue[head++];
      const x = idx % w;
      const y = (idx - x) / w;
      if (x === 0 || x === w - 1 || y === 0 || y === h - 1) continue;
      for (let k = 0; k < 8; k++) {
        const n = idx + offsets[k];
        if (state[n] === 1) {
          state[n] = 2;
          queue[tail++] = n;
        }
      }
    }

    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = state[i] === 2 ? 0 : 255;
    return out;
  }

  // Prune isolated tiny blobs on grayscale line buffer (preserves anti-aliasing on kept strokes!)
  function pruneSmallComponentsGray(gray, w, h, minArea, inkCutoff) {
    if (minArea <= 1) return gray;
    const cutoff = inkCutoff || 210;
    const len = w * h;
    const visited = new Uint8Array(len);
    const queue = new Int32Array(len);
    const comp = new Int32Array(minArea + 2);
    const offsets = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];

    for (let i = 0; i < len; i++) {
      if (gray[i] >= cutoff || visited[i]) continue;
      let head = 0, tail = 0, count = 0;
      visited[i] = 1;
      queue[tail++] = i;
      let keep = false;

      while (head < tail) {
        const cur = queue[head++];
        if (count < minArea) comp[count] = cur;
        count++;
        if (count >= minArea) keep = true;

        const x = cur % w;
        const y = (cur - x) / w;
        if (x === 0 || x === w - 1 || y === 0 || y === h - 1) continue;
        for (let k = 0; k < 8; k++) {
          const n = cur + offsets[k];
          if (!visited[n] && gray[n] < cutoff) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      if (!keep) {
        for (let k = 0; k < count; k++) gray[comp[k]] = 255;
      }
    }
    return gray;
  }

  function thickenLinesGray(buf, w, h, steps) {
    const n = clamp(Math.round(steps), 0, 3);
    let cur = buf;
    for (let s = 0; s < n; s++) {
      const next = new Uint8Array(cur);
      const useDiag = s >= 1;
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const idx = row + x;
          let m = cur[idx];
          if (cur[idx - 1] < m) m = cur[idx - 1];
          if (cur[idx + 1] < m) m = cur[idx + 1];
          if (cur[idx - w] < m) m = cur[idx - w];
          if (cur[idx + w] < m) m = cur[idx + w];
          if (useDiag) {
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

  // Smooth ~1.7px pen reinforcement for 1px Canny NMS lines on real photos
  function crossReinforce(bin, w, h) {
    const out = new Uint8Array(bin);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        if (bin[idx] === 0) continue;
        if (bin[idx - 1] === 0 || bin[idx - w] === 0) out[idx] = 0;
      }
    }
    return out;
  }

  function crispAntiAlias(bin, w, h) {
    const out = new Uint8Array(bin);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        if (bin[idx] === 0) {
          out[idx] = 12;
        } else {
          let n4 = 0;
          if (bin[idx - 1] === 0) n4++;
          if (bin[idx + 1] === 0) n4++;
          if (bin[idx - w] === 0) n4++;
          if (bin[idx + w] === 0) n4++;
          out[idx] = n4 >= 3 ? 125 : n4 === 2 ? 205 : 255;
        }
      }
    }
    return out;
  }

  function computeAdaptiveThreshold(response, targetFraction, floorThresh, ceilThresh) {
    const bins = new Uint32Array(256);
    const total = response.length;
    for (let i = 0; i < total; i++) {
      const v = response[i];
      if (v > 1) bins[Math.min(255, v | 0)]++;
    }
    const targetCount = Math.max(80, Math.round(total * targetFraction));
    let acc = 0;
    for (let b = 255; b >= 1; b--) {
      acc += bins[b];
      if (acc >= targetCount) return clamp(b, floorThresh, ceilThresh || 255);
    }
    return floorThresh;
  }

  function extractFromRgba(rgba, w, h, options) {
    const opts = options || {};
    const len = w * h;
    const preset = opts.preset || "auto";         // "auto" | "simple" | "detail"
    const sourceType = opts.sourceType || "auto"; // "auto" | "illustration" | "photo"
    const fineShift = clamp(Number(opts.fineDetail) || 0, -35, 35);
    const extraClean = clamp(Number(opts.cleanLevel) || 0, 0, 3);
    const resScale = Math.max(w, h) / 1000;

    const { Y, V, C1, C2 } = extractChannels(rgba, w, h);

    // Multi-scale valley response on vivid-color-safe V channel:
    // keeps bright red/blue/green fills (e.g. red letters, Santa hats, ribbons) hollow white while catching every dark outline!
    const rFine = Math.max(2, Math.round(2.2 * resScale));
    const rMed = Math.max(4, Math.round(5.4 * resScale));
    const { score: valleyScore } = computeMultiScaleValley(V, w, h, rFine, rMed);
    const detected = classifyImage(Y, C1, C2, valleyScore, w, h);

    const isEn = typeof document !== "undefined" && document.documentElement?.lang === "en";
    const effectiveKind = sourceType === "auto" ? detected.kind : sourceType;
    const effectiveLabel =
      sourceType === "illustration"
        ? isEn
          ? "Illustration mode"
          : "선화·일러스트 모드"
        : sourceType === "photo"
        ? isEn
          ? "Photo / painting mode"
          : "사진·명화 모드"
        : detected.label;

    let lines;

    if (effectiveKind === "illustration") {
      // === ILLUSTRATION / LINE-ART / CLIPART / WOODBLOCK MODE ===
      // Smooth low-res upscaled screenshots by 1px to remove staircase beading
      const useLowResSmooth = detected.isLowResUpscaled;
      const Vwork = useLowResSmooth ? gaussianBlur(V, w, h, 1) : V;
      const Ywork = useLowResSmooth ? gaussianBlur(Y, w, h, 1) : Y;
      const vScore = useLowResSmooth
        ? computeMultiScaleValley(Vwork, w, h, Math.max(2, Math.round(2.5 * resScale)), Math.max(5, Math.round(6.2 * resScale))).score
        : valleyScore;

      const shiftFactor = 1 - fineShift / 85;
      // Soft smoothstep anti-aliased ramp -> preserves EVERY 2x2 eye, tiny smile, Korean text, and petal!
      const loRamp = clamp((preset === "simple" ? 30 : preset === "detail" ? 13 : 19) * shiftFactor, 8, 65);
      const hiRamp = clamp((preset === "simple" ? 64 : preset === "detail" ? 36 : 46) * shiftFactor, loRamp + 12, 130);

      lines = new Uint8Array(len);
      const drawnMaskRaw = new Uint8Array(len);

      for (let i = 0; i < len; i++) {
        const s = vScore[i];
        if (s <= loRamp) {
          lines[i] = 255;
        } else if (s >= hiRamp) {
          lines[i] = 0;
          drawnMaskRaw[i] = 1;
        } else {
          const t = smoothstep(loRamp, hiRamp, s);
          const grayVal = Math.round(255 * (1 - t));
          lines[i] = grayVal;
          if (grayVal < 170) drawnMaskRaw[i] = 1;
        }
      }

      // Track 2: 1px Color+Luminance NMS ONLY for pure lineless features (rainbow stripes, pastel clouds, white shapes)
      const sY = bilateral1D(Ywork, w, h, 2, 18);
      const sC1 = bilateral1D(C1, w, h, 2, 24);
      const sC2 = bilateral1D(C2, w, h, 2, 24);
      const nms = multiChannelNMS(sY, sC1, sC2, w, h);

      // Suppress Track 2 near any Track 1 drawn stroke -> ZERO double-edges!
      const suppressR = Math.max(3, Math.round(3.6 * resScale));
      const drawnMask = dilateBinaryMask(drawnMaskRaw, w, h, suppressR);
      const cleanNms = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        if (!drawnMask[i]) cleanNms[i] = nms[i];
      }

      const edgeHi = clamp((preset === "simple" ? 32 : preset === "detail" ? 15 : 22) * shiftFactor, 10, 58);
      const track2 = hysteresisThreshold(cleanNms, w, h, edgeHi, edgeHi * 0.52);

      // Clean isolated tiny fragments ONLY on track2 (so we NEVER delete 2x2 eyes from track1!)
      const t2MinArea = Math.round((preset === "simple" ? 18 : preset === "detail" ? 6 : 10) * (resScale * resScale));
      pruneSmallComponentsGray(track2, w, h, t2MinArea, 180);

      for (let i = 0; i < len; i++) {
        if (track2[i] === 0 && lines[i] > 28) {
          lines[i] = 28;
        }
      }

      // On Track 1+2 combined, only prune tiny dust specks when requested (or single-pixel dust in simple mode)
      // NEVER drop 2x2px eyes (area 4) in auto or detail mode!
      const baseDust = preset === "simple" ? 6 : preset === "detail" ? 1 : 2;
      const dustArea = baseDust + extraClean * 5;
      if (dustArea > 1) {
        pruneSmallComponentsGray(lines, w, h, dustArea, 195);
      }

    } else {
      // === PHOTOGRAPH / OIL PAINTING MODE ===
      const bR = preset === "simple" ? 4 : preset === "detail" ? 2 : 3;
      const bSig = preset === "simple" ? 38 : preset === "detail" ? 22 : 29;

      let sY = bilateral1D(Y, w, h, bR, bSig);
      sY = bilateral1D(sY, w, h, Math.max(2, bR), bSig * 0.85);
      const sC1 = bilateral1D(C1, w, h, Math.max(2, bR - 1), bSig * 1.2);
      const sC2 = bilateral1D(C2, w, h, Math.max(2, bR - 1), bSig * 1.2);

      const nms = multiChannelNMS(sY, sC1, sC2, w, h);

      let targetFrac = preset === "simple" ? 0.025 : preset === "detail" ? 0.062 : 0.044;
      targetFrac = clamp(targetFrac + (fineShift / 100) * 0.045, 0.012, 0.12);
      const hi = computeAdaptiveThreshold(nms, targetFrac, 12, 50);
      const lo = Math.max(6, hi * 0.42);

      let bin = hysteresisThreshold(nms, w, h, hi, lo);

      const baseMinArea = preset === "simple" ? 38 : preset === "detail" ? 10 : 22;
      const minArea = Math.round(baseMinArea * (resScale * resScale) * (1 + extraClean * 0.65));
      pruneSmallComponentsGray(bin, w, h, minArea, 180);

      bin = crossReinforce(bin, w, h);
      lines = crispAntiAlias(bin, w, h);
    }

    // Default thickness = 0 (최저: 가장 얇고 또렷한 선!)
    const thickness = clamp(opts.thickness != null ? Number(opts.thickness) : 0, 0, 3);
    if (thickness > 0) {
      lines = thickenLinesGray(lines, w, h, thickness);
    }

    const darkness = clamp(Number(opts.lineDarkness) || 96, 40, 100) / 100;
    const invert = Boolean(opts.invert);
    const outRgba = new Uint8ClampedArray(len * 4);
    let inkPixels = 0;

    for (let i = 0, p = 0; i < len; i++, p += 4) {
      let v = Math.round(255 - (255 - lines[i]) * darkness);
      if (v < 160) inkPixels++;
      if (invert) v = 255 - v;
      outRgba[p] = v;
      outRgba[p + 1] = v;
      outRgba[p + 2] = v;
      outRgba[p + 3] = 255;
    }

    return {
      rgba: outRgba,
      analysis: {
        ...detected,
        kind: effectiveKind,
        label: effectiveLabel,
        inkRatio: inkPixels / len,
      },
    };
  }

  function extractOutline(sourceCanvas, targetCanvas, options) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    targetCanvas.width = w;
    targetCanvas.height = h;

    const sctx = sourceCanvas.getContext("2d", { willReadFrequently: true });
    const tctx = targetCanvas.getContext("2d", { willReadFrequently: true });
    const srcImg = sctx.getImageData(0, 0, w, h);

    const { rgba, analysis } = extractFromRgba(srcImg.data, w, h, options);
    const outImg = new ImageData(rgba, w, h);
    tctx.putImageData(outImg, 0, 0);
    return { canvas: targetCanvas, analysis };
  }

  function prepareSourceCanvas(img, rotationDeg, flipH, maxEdge) {
    const cap = maxEdge || 1350;
    const minTarget = 960;
    const rot = ((rotationDeg % 360) + 360) % 360;
    const swapped = rot === 90 || rot === 270;
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const longest = Math.max(iw, ih);

    let scale = 1;
    if (longest > cap) scale = cap / longest;
    else if (longest < minTarget) scale = Math.min(2.4, minTarget / longest);

    const sw = Math.max(1, Math.round(iw * scale));
    const sh = Math.max(1, Math.round(ih * scale));

    const canvas = document.createElement("canvas");
    canvas.width = swapped ? sh : sw;
    canvas.height = swapped ? sw : sh;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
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

  // Built-in classroom sample artworks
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
      const sky = ctx.createLinearGradient(0, 0, 0, 840);
      sky.addColorStop(0, "#1d2754");
      sky.addColorStop(1, "#3d4f94");
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, 1120, 840);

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

      ctx.save();
      ctx.translate(570, 430);
      ctx.rotate(0.45);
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
      ctx.fillStyle = "#f7f9fc";
      ctx.beginPath();
      ctx.moveTo(0, -210);
      ctx.bezierCurveTo(105, -90, 100, 65, 72, 145);
      ctx.lineTo(-72, 145);
      ctx.bezierCurveTo(-100, 65, -105, -90, 0, -210);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e05344";
      ctx.beginPath();
      ctx.moveTo(0, -210);
      ctx.quadraticCurveTo(50, -145, 62, -95);
      ctx.lineTo(-62, -95);
      ctx.quadraticCurveTo(-50, -145, 0, -210);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#79d2f5";
      ctx.beginPath();
      ctx.arc(0, -10, 44, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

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
      ctx.fillStyle = "#dff1ff";
      ctx.fillRect(0, 0, 1120, 840);
      ctx.strokeStyle = "#222938";
      ctx.lineWidth = 6;

      ctx.fillStyle = "#ffd75e";
      ctx.beginPath();
      ctx.arc(170, 150, 68, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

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

      ctx.fillStyle = "#9c6644";
      ctx.beginPath();
      ctx.moveTo(495, 670);
      ctx.quadraticCurveTo(515, 520, 505, 390);
      ctx.lineTo(615, 390);
      ctx.quadraticCurveTo(605, 520, 635, 670);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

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

      ctx.fillStyle = "#e6534b";
      [[440, 310], [560, 240], [670, 300], [505, 360], [620, 355]].forEach(([x, y]) => {
        ctx.beginPath();
        ctx.arc(x, y, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });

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
      ctx.fillStyle = "#e6f4ff";
      ctx.fillRect(0, 0, 1120, 840);
      ctx.strokeStyle = "#1d2433";
      ctx.lineWidth = 6;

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

      ctx.fillStyle = "#ffd452";
      ctx.beginPath();
      ctx.arc(950, 140, 62, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#95d578";
      ctx.beginPath();
      ctx.moveTo(0, 600);
      ctx.quadraticCurveTo(560, 540, 1120, 600);
      ctx.lineTo(1120, 840);
      ctx.lineTo(0, 840);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f2dfb9";
      ctx.beginPath();
      ctx.moveTo(510, 610);
      ctx.quadraticCurveTo(550, 710, 460, 840);
      ctx.lineTo(660, 840);
      ctx.quadraticCurveTo(610, 710, 610, 610);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#fff5e4";
      ctx.fillRect(360, 390, 400, 230);
      ctx.strokeRect(360, 390, 400, 230);

      ctx.fillStyle = "#e0624b";
      ctx.beginPath();
      ctx.moveTo(330, 390);
      ctx.lineTo(560, 275);
      ctx.lineTo(790, 390);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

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

      ctx.fillStyle = "#b07d56";
      ctx.fillRect(515, 515, 90, 105);
      ctx.strokeRect(515, 515, 90, 105);

      ctx.fillStyle = "#9ad1f5";
      [[395, 425], [475, 425], [595, 425], [675, 425], [395, 520], [675, 520]].forEach(([x, y]) => {
        ctx.fillRect(x, y, 56, 62);
        ctx.strokeRect(x, y, 56, 62);
      });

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
    extractFromRgba,
    extractOutline,
    prepareSourceCanvas,
    createSampleCanvas,
  };
})(typeof window !== "undefined" ? window : globalThis);
