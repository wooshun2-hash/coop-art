/**
 * 협동화 분할 · A4 인쇄/PDF · 배치도 · ZIP 일괄 다운로드 엔진
 */
(function (global) {
  "use strict";

  // A4 dimensions in mm
  const A4_SHORT_MM = 210;
  const A4_LONG_MM = 297;

  function rowLetter(r) {
    // 0 -> A, 1 -> B, ... 25 -> Z, 26 -> AA
    let n = r;
    let s = "";
    do {
      s = String.fromCharCode(65 + (n % 26)) + s;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return s;
  }

  function isEn() {
    return typeof document !== "undefined" && document.documentElement?.lang === "en";
  }

  function getPieceLabel(r, c, cols, labelStyle) {
    if (labelStyle === "none") return "";
    if (labelStyle === "number") return isEn() ? `#${r * cols + c + 1}` : `${r * cols + c + 1}번`;
    return `${rowLetter(r)}${c + 1}`;
  }

  function getTilePageMm(orientation) {
    return orientation === "landscape"
      ? { pageW: A4_LONG_MM, pageH: A4_SHORT_MM }
      : { pageW: A4_SHORT_MM, pageH: A4_LONG_MM };
  }

  function computeMuralMetrics(opts) {
    const rows = Math.max(1, Math.min(12, Number(opts.rows) || 4));
    const cols = Math.max(1, Math.min(12, Number(opts.cols) || 5));
    const marginMm = Math.max(4, Math.min(20, Number(opts.marginMm) || 10));
    const { pageW, pageH } = getTilePageMm(opts.orientation || "portrait");
    const artW = pageW - marginMm * 2;
    const artH = pageH - marginMm * 2;
    const totalWidthCm = ((artW * cols) / 10).toFixed(1);
    const totalHeightCm = ((artH * rows) / 10).toFixed(1);
    const aspect = (artW * cols) / (artH * rows);
    return {
      rows,
      cols,
      totalPieces: rows * cols,
      pageW,
      pageH,
      artW,
      artH,
      marginMm,
      totalWidthCm,
      totalHeightCm,
      aspect,
    };
  }

  // Compute normalized target rect on full mural canvas (0..1, 0..1) supporting fitMode, zoom (imgScale), and pan (imgOffsetX/Y)
  function computeImagePlacement(imgW, imgH, muralAspect, opts) {
    const o = typeof opts === "string" ? { fitMode: opts } : opts || {};
    const fitMode = o.fitMode || "contain";
    const imgAspect = imgW / Math.max(1, imgH);
    const scale = Math.max(40, Math.min(250, Number(o.imgScale) || 100)) / 100;
    const offX = Math.max(-0.9, Math.min(0.9, Number(o.imgOffsetX) || 0));
    const offY = Math.max(-0.9, Math.min(0.9, Number(o.imgOffsetY) || 0));

    let baseW, baseH;
    if (fitMode === "cover") {
      if (imgAspect > muralAspect) {
        baseH = 1;
        baseW = imgAspect / muralAspect;
      } else {
        baseW = 1;
        baseH = muralAspect / imgAspect;
      }
    } else {
      // "contain"
      if (imgAspect > muralAspect) {
        baseW = 1;
        baseH = muralAspect / imgAspect;
      } else {
        baseH = 1;
        baseW = imgAspect / muralAspect;
      }
    }

    const dw = baseW * scale;
    const dh = baseH * scale;
    const dx = (1 - dw) / 2 + offX;
    const dy = (1 - dh) / 2 + offY;
    return { sx: 0, sy: 0, sw: imgW, sh: imgH, dx, dy, dw, dh };
  }

  // Build composite full-mural canvas mapped cleanly to grid aspect ratio
  function buildMuralCanvas(outlineCanvas, sourceCanvas, opts, maxDim) {
    const metrics = computeMuralMetrics(opts);
    const cap = maxDim || 2400;
    let w, h;
    if (metrics.aspect >= 1) {
      w = cap;
      h = Math.max(1, Math.round(cap / metrics.aspect));
    } else {
      h = cap;
      w = Math.max(1, Math.round(cap * metrics.aspect));
    }

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);

    const p = computeImagePlacement(outlineCanvas.width, outlineCanvas.height, metrics.aspect, opts);
    const colorHint = Math.max(0, Math.min(35, Number(opts.colorHint) || 0)) / 100;

    if (colorHint > 0 && sourceCanvas) {
      ctx.save();
      ctx.globalAlpha = colorHint;
      ctx.drawImage(sourceCanvas, p.sx, p.sy, p.sw, p.sh, p.dx * w, p.dy * h, p.dw * w, p.dh * h);
      ctx.restore();

      ctx.save();
      ctx.globalCompositeOperation = "multiply";
      ctx.drawImage(outlineCanvas, p.sx, p.sy, p.sw, p.sh, p.dx * w, p.dy * h, p.dw * w, p.dh * h);
      ctx.restore();
    } else {
      ctx.drawImage(outlineCanvas, p.sx, p.sy, p.sw, p.sh, p.dx * w, p.dy * h, p.dw * w, p.dh * h);
    }

    return canvas;
  }

  // Render a single high-resolution A4 printable sheet for piece (r, c)
  function renderTileCanvas(muralCanvas, opts, r, c, dpiScale) {
    const en = isEn();
    const metrics = computeMuralMetrics(opts);
    // ~150 DPI for crisp fast print & ZIP (A4 portrait: 1240 x 1754)
    const pxPerMm = dpiScale || 5.9;
    const pageW = Math.round(metrics.pageW * pxPerMm);
    const pageH = Math.round(metrics.pageH * pxPerMm);
    const marginPx = Math.round(metrics.marginMm * pxPerMm);
    const artW = pageW - marginPx * 2;
    const artH = pageH - marginPx * 2;

    const canvas = document.createElement("canvas");
    canvas.width = pageW;
    canvas.height = pageH;
    const ctx = canvas.getContext("2d");

    // White A4 background
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pageW, pageH);

    // Slice exact region from composite muralCanvas
    const tileSrcW = muralCanvas.width / metrics.cols;
    const tileSrcH = muralCanvas.height / metrics.rows;
    const sx = c * tileSrcW;
    const sy = r * tileSrcH;

    ctx.drawImage(muralCanvas, sx, sy, tileSrcW, tileSrcH, marginPx, marginPx, artW, artH);

    // Cut / alignment border
    if (opts.showCutMarks !== false) {
      ctx.save();
      ctx.strokeStyle = "#8a909e";
      ctx.lineWidth = Math.max(1.2, pxPerMm * 0.22);
      ctx.setLineDash([pxPerMm * 2.2, pxPerMm * 1.8]);
      ctx.strokeRect(marginPx, marginPx, artW, artH);
      ctx.restore();

      // Corner registration ticks
      const tick = Math.min(marginPx * 0.55, pxPerMm * 4.5);
      ctx.save();
      ctx.strokeStyle = "#525866";
      ctx.lineWidth = Math.max(1.2, pxPerMm * 0.25);
      const corners = [
        [marginPx, marginPx, -1, -1],
        [marginPx + artW, marginPx, 1, -1],
        [marginPx, marginPx + artH, -1, 1],
        [marginPx + artW, marginPx + artH, 1, 1],
      ];
      corners.forEach(([x, y, dx, dy]) => {
        ctx.beginPath();
        ctx.moveTo(x + dx * 2, y);
        ctx.lineTo(x + dx * tick, y);
        ctx.moveTo(x, y + dy * 2);
        ctx.lineTo(x, y + dy * tick);
        ctx.stroke();
      });
      ctx.restore();

      // Subtle interior glue-edge hint on right and bottom edges where tiles connect
      ctx.save();
      ctx.fillStyle = "#8a909e";
      ctx.font = `600 ${Math.round(pxPerMm * 2.2)}px "Pretendard", "Noto Sans KR", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if (c < metrics.cols - 1) {
        ctx.save();
        ctx.translate(marginPx + artW + marginPx * 0.48, marginPx + artH / 2);
        ctx.rotate(Math.PI / 2);
        ctx.fillText(en ? "◀ Tape to right piece" : "◀ 오른쪽 조각과 이어 붙이기", 0, 0);
        ctx.restore();
      }
      if (r < metrics.rows - 1) {
        ctx.fillText(en ? "▲ Tape to piece below" : "▲ 아래 조각과 이어 붙이기", marginPx + artW / 2, marginPx + artH + marginPx * 0.52);
      }
      ctx.restore();
    }

    // Header margin info: piece label, ▲ UP direction, student name line
    const label = getPieceLabel(r, c, metrics.cols, opts.labelStyle || "coord");
    const fontSize = Math.max(12, Math.round(pxPerMm * 3.1));
    const smallSize = Math.max(10, Math.round(pxPerMm * 2.4));

    ctx.save();
    ctx.fillStyle = "#222733";
    ctx.textBaseline = "middle";
    const headerY = marginPx * 0.5;

    if (label) {
      ctx.font = `800 ${fontSize}px "Pretendard", "Noto Sans KR", sans-serif`;
      ctx.textAlign = "left";
      ctx.fillText(en ? `[${label}]  ▲ UP` : `[${label}]  ▲ 위`, marginPx, headerY);
    } else {
      ctx.font = `700 ${smallSize}px "Pretendard", "Noto Sans KR", sans-serif`;
      ctx.textAlign = "left";
      ctx.fillText(en ? "▲ UP" : "▲ 위", marginPx, headerY);
    }

    // Center title
    const titleText = (opts.title || "").trim();
    if (titleText) {
      ctx.font = `600 ${smallSize}px "Pretendard", "Noto Sans KR", sans-serif`;
      ctx.fillStyle = "#5d6475";
      ctx.textAlign = "center";
      ctx.fillText(titleText.slice(0, 26), pageW / 2, headerY);
    }

    // Right: student name line
    if (opts.showNameField !== false) {
      ctx.font = `600 ${smallSize}px "Pretendard", "Noto Sans KR", sans-serif`;
      ctx.fillStyle = "#363c4a";
      ctx.textAlign = "right";
      ctx.fillText(en ? "Name: ________________" : "이름: ________________", marginPx + artW, headerY);
    }
    ctx.restore();

    // Subtle corner watermark number inside tile (optional, ultra-faint so coloring covers it)
    if (label && opts.showCornerLabel !== false) {
      ctx.save();
      ctx.font = `700 ${Math.round(pxPerMm * 2.8)}px "Pretendard", "Noto Sans KR", sans-serif`;
      ctx.fillStyle = "rgba(110, 118, 134, 0.55)";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(label, marginPx + pxPerMm * 2, marginPx + pxPerMm * 1.8);
      ctx.restore();
    }

    return canvas;
  }

  // Render Page 1: Teacher Assembly Guide Map (전체 배치도)
  function renderAssemblyMapCanvas(muralCanvas, opts, dpiScale, colorMuralCanvas) {
    const en = isEn();
    const metrics = computeMuralMetrics(opts);
    const pxPerMm = dpiScale || 5.9;
    const pageW = Math.round(metrics.pageW * pxPerMm);
    const pageH = Math.round(metrics.pageH * pxPerMm);
    const pad = Math.round(14 * pxPerMm);

    const canvas = document.createElement("canvas");
    canvas.width = pageW;
    canvas.height = pageH;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pageW, pageH);

    // Header
    ctx.fillStyle = "#191d26";
    ctx.font = `800 ${Math.round(pxPerMm * 5.6)}px "Pretendard", "Noto Sans KR", sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const title = (opts.title || (en ? "Class Mural" : "협동화 전체 배치도")).trim();
    ctx.fillText(en ? `${title} — Assembly Map` : `${title} — 전체 배치도`, pad, pad);

    ctx.fillStyle = "#525866";
    ctx.font = `600 ${Math.round(pxPerMm * 3.0)}px "Pretendard", "Noto Sans KR", sans-serif`;
    const orientLabel =
      (opts.orientation || "portrait") === "landscape"
        ? en
          ? "A4 Landscape"
          : "A4 가로"
        : en
        ? "A4 Portrait"
        : "A4 세로";
    ctx.fillText(
      en
        ? `Grid: ${metrics.rows}×${metrics.cols} (${metrics.totalPieces} pcs)  ·  Paper: ${orientLabel}  ·  Finished: ~${metrics.totalWidthCm}cm × ${metrics.totalHeightCm}cm`
        : `분할: ${metrics.rows}행 × ${metrics.cols}열 (총 ${metrics.totalPieces}조각)  ·  용지: ${orientLabel}  ·  완성 크기: 약 ${metrics.totalWidthCm}cm × ${metrics.totalHeightCm}cm`,
      pad,
      pad + Math.round(pxPerMm * 8.2)
    );

    const topOffset = pad + Math.round(pxPerMm * 16);
    const footerSpace = Math.round(pxPerMm * 12);
    const availW = pageW - pad * 2;
    const availH = pageH - topOffset - footerSpace;

    let drawW = availW;
    let drawH = drawW / metrics.aspect;
    if (drawH > availH) {
      drawH = availH;
      drawW = drawH * metrics.aspect;
    }
    const drawX = Math.round((pageW - drawW) / 2);
    const drawY = Math.round(topOffset + (availH - drawH) / 2);

    const guideSource = opts.colorGuide !== false && colorMuralCanvas ? colorMuralCanvas : muralCanvas;
    ctx.drawImage(guideSource, drawX, drawY, drawW, drawH);

    // Draw grid + piece labels
    const cellW = drawW / metrics.cols;
    const cellH = drawH / metrics.rows;

    ctx.strokeStyle = "#d85738";
    ctx.lineWidth = Math.max(1.5, pxPerMm * 0.35);
    ctx.strokeRect(drawX, drawY, drawW, drawH);

    for (let c = 1; c < metrics.cols; c++) {
      const x = drawX + c * cellW;
      ctx.beginPath();
      ctx.moveTo(x, drawY);
      ctx.lineTo(x, drawY + drawH);
      ctx.stroke();
    }
    for (let r = 1; r < metrics.rows; r++) {
      const y = drawY + r * cellH;
      ctx.beginPath();
      ctx.moveTo(drawX, y);
      ctx.lineTo(drawX + drawW, y);
      ctx.stroke();
    }

    const labelFont = Math.max(12, Math.min(Math.round(Math.min(cellW, cellH) * 0.28), Math.round(pxPerMm * 6.5)));
    ctx.font = `800 ${labelFont}px "Pretendard", "Noto Sans KR", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let r = 0; r < metrics.rows; r++) {
      for (let c = 0; c < metrics.cols; c++) {
        const lbl = getPieceLabel(r, c, metrics.cols, opts.labelStyle === "none" ? "coord" : opts.labelStyle);
        const cx = drawX + c * cellW + cellW / 2;
        const cy = drawY + r * cellH + cellH / 2;
        const tw = ctx.measureText(lbl).width + labelFont * 0.7;
        const th = labelFont * 1.45;
        ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
        ctx.beginPath();
        ctx.roundRect(cx - tw / 2, cy - th / 2, tw, th, labelFont * 0.35);
        ctx.fill();
        ctx.strokeStyle = "rgba(216, 87, 56, 0.6)";
        ctx.lineWidth = Math.max(1, pxPerMm * 0.2);
        ctx.stroke();
        ctx.fillStyle = "#b53f23";
        ctx.fillText(lbl, cx, cy);
      }
    }

    // Footer tip
    ctx.fillStyle = "#7c8291";
    ctx.font = `500 ${Math.round(pxPerMm * 2.5)}px "Pretendard", "Noto Sans KR", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(
      en
        ? "ChubbyEdu Class Mural Maker (coop.chubbyedu.com/en/) · Cut along dashed lines and tape tiles in order."
        : "ChubbyEdu 협동화 도안 제작기 (coop.chubbyedu.com) · 점선을 따라 자른 뒤 번호 순서대로 붙여 완성하세요.",
      pageW / 2,
      pageH - pad * 0.5
    );

    return canvas;
  }

  // Render 4-up compact color reference cards (4 cuttable numbered mini color pieces per A4 page — saves color ink!)
  function renderReferenceCardSheet(colorMuralCanvas, opts, tileList, dpiScale) {
    const en = isEn();
    const metrics = computeMuralMetrics(opts);
    const pxPerMm = dpiScale || 5.6;
    // Match orientation so each card's aspect ratio matches its A4 tile cleanly
    const pageW = Math.round(metrics.pageW * pxPerMm);
    const pageH = Math.round(metrics.pageH * pxPerMm);
    const pad = Math.round(10 * pxPerMm);
    const gap = Math.round(8 * pxPerMm);

    const canvas = document.createElement("canvas");
    canvas.width = pageW;
    canvas.height = pageH;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pageW, pageH);

    const cellW = Math.floor((pageW - pad * 2 - gap) / 2);
    const cellH = Math.floor((pageH - pad * 2 - gap) / 2);
    const headerH = Math.round(9 * pxPerMm);
    const innerPad = Math.round(4 * pxPerMm);

    const tileSrcW = colorMuralCanvas.width / metrics.cols;
    const tileSrcH = colorMuralCanvas.height / metrics.rows;

    tileList.forEach((tile, idx) => {
      const gx = idx % 2;
      const gy = Math.floor(idx / 2);
      const x = pad + gx * (cellW + gap);
      const y = pad + gy * (cellH + gap);

      // Dashed cut box
      ctx.save();
      ctx.strokeStyle = "#8a909e";
      ctx.lineWidth = Math.max(1.2, pxPerMm * 0.22);
      ctx.setLineDash([pxPerMm * 2, pxPerMm * 1.6]);
      ctx.strokeRect(x, y, cellW, cellH);
      ctx.restore();

      const lbl = getPieceLabel(tile.r, tile.c, metrics.cols, opts.labelStyle === "none" ? "coord" : opts.labelStyle);
      ctx.save();
      ctx.fillStyle = "#191d26";
      ctx.font = `800 ${Math.round(pxPerMm * 3.4)}px "Pretendard", "Noto Sans KR", sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(en ? `[${lbl}] Color Ref  ▲ UP` : `[${lbl}] 컬러 참고  ▲ 위`, x + innerPad, y + headerH * 0.55);

      ctx.fillStyle = "#6c7384";
      ctx.font = `600 ${Math.round(pxPerMm * 2.3)}px "Pretendard", "Noto Sans KR", sans-serif`;
      ctx.textAlign = "right";
      ctx.fillText((opts.title || "").slice(0, 16), x + cellW - innerPad, y + headerH * 0.55);
      ctx.restore();

      const artX = x + innerPad;
      const artY = y + headerH;
      const artW = cellW - innerPad * 2;
      const artH = cellH - headerH - innerPad;

      // Preserve exact tile aspect ratio inside card
      const tileAspect = tileSrcW / tileSrcH;
      let drawW = artW;
      let drawH = drawW / tileAspect;
      if (drawH > artH) {
        drawH = artH;
        drawW = drawH * tileAspect;
      }
      const dx = Math.round(artX + (artW - drawW) / 2);
      const dy = Math.round(artY + (artH - drawH) / 2);

      ctx.drawImage(
        colorMuralCanvas,
        tile.c * tileSrcW,
        tile.r * tileSrcH,
        tileSrcW,
        tileSrcH,
        dx,
        dy,
        drawW,
        drawH
      );

      ctx.strokeStyle = "#d5d0c5";
      ctx.lineWidth = Math.max(1, pxPerMm * 0.18);
      ctx.strokeRect(dx, dy, drawW, drawH);
    });

    return canvas;
  }

  async function mountAndPrintPages(pages, orientation) {
    const printRoot = document.getElementById("print-root");
    if (!printRoot) return;

    let pageStyle = document.getElementById("dynamic-page-style");
    if (!pageStyle) {
      pageStyle = document.createElement("style");
      pageStyle.id = "dynamic-page-style";
      document.head.appendChild(pageStyle);
    }
    const orient = orientation === "landscape" ? "landscape" : "portrait";
    pageStyle.textContent = `@page { size: A4 ${orient}; margin: 0; }`;

    printRoot.innerHTML = "";
    const imgPromises = pages.map((canvas) => {
      return new Promise((resolve) => {
        const sheet = document.createElement("div");
        sheet.className = "print-sheet";
        const img = document.createElement("img");
        img.onload = () => resolve();
        img.onerror = () => resolve();
        img.src = canvas.toDataURL("image/png");
        sheet.appendChild(img);
        printRoot.appendChild(sheet);
      });
    });

    await Promise.all(imgPromises);
    await new Promise((r) => setTimeout(r, 120));
    window.print();
  }

  // Trigger clean A4 print / Save as PDF (mode: "outline" | "color")
  async function printMural(outlineCanvas, sourceCanvas, opts, onlyTile, mode) {
    const isColor = mode === "color" && sourceCanvas;
    const metrics = computeMuralMetrics(opts);
    const targetMural = isColor
      ? buildMuralCanvas(sourceCanvas, null, { ...opts, colorHint: 0 }, 2400)
      : buildMuralCanvas(outlineCanvas, sourceCanvas, opts, 2400);
    const colorGuideMural =
      opts.colorGuide !== false && sourceCanvas
        ? isColor
          ? targetMural
          : buildMuralCanvas(sourceCanvas, null, { ...opts, colorHint: 0 }, 1800)
        : null;

    const pages = [];
    if (onlyTile) {
      pages.push(renderTileCanvas(targetMural, opts, onlyTile.r, onlyTile.c, 6.2));
    } else {
      if (opts.includeGuide !== false) {
        pages.push(renderAssemblyMapCanvas(targetMural, opts, 5.6, colorGuideMural));
      }
      for (let r = 0; r < metrics.rows; r++) {
        for (let c = 0; c < metrics.cols; c++) {
          pages.push(renderTileCanvas(targetMural, opts, r, c, 5.6));
        }
      }
    }

    await mountAndPrintPages(pages, opts.orientation);
  }

  // Print compact 4-up color reference cards (4 tiles per A4 page)
  async function printColorReferenceCards(sourceCanvas, opts) {
    if (!sourceCanvas) return;
    const metrics = computeMuralMetrics(opts);
    const colorMural = buildMuralCanvas(sourceCanvas, null, { ...opts, colorHint: 0 }, 2200);
    const allTiles = [];
    for (let r = 0; r < metrics.rows; r++) {
      for (let c = 0; c < metrics.cols; c++) {
        allTiles.push({ r, c });
      }
    }
    const pages = [];
    for (let i = 0; i < allTiles.length; i += 4) {
      pages.push(renderReferenceCardSheet(colorMural, opts, allTiles.slice(i, i + 4), 5.6));
    }
    await mountAndPrintPages(pages, opts.orientation);
  }

  // Lightweight zero-dependency ZIP Store packager (standard PKZIP format)
  const crcTable = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function createZipBlob(files) {
    const enc = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const file of files) {
      const nameBytes = enc.encode(file.name);
      const data = file.data;
      const crc = crc32(data);

      const local = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      const central = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      central.set(nameBytes, 46);

      localParts.push(local, data);
      centralParts.push(central);
      offset += local.length + data.length;
    }

    let centralSize = 0;
    centralParts.forEach((p) => (centralSize += p.length));

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, eocd], { type: "application/zip" });
  }

  function canvasToUint8Array(canvas) {
    return new Promise((resolve) => {
      canvas.toBlob(async (blob) => {
        const buf = await blob.arrayBuffer();
        resolve(new Uint8Array(buf));
      }, "image/png");
    });
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function downloadAllPiecesZip(outlineCanvas, sourceCanvas, opts, mode) {
    const en = isEn();
    const isColor = mode === "color" && sourceCanvas;
    const metrics = computeMuralMetrics(opts);
    const targetMural = isColor
      ? buildMuralCanvas(sourceCanvas, null, { ...opts, colorHint: 0 }, 2400)
      : buildMuralCanvas(outlineCanvas, sourceCanvas, opts, 2400);
    const colorGuideMural =
      opts.colorGuide !== false && sourceCanvas
        ? isColor
          ? targetMural
          : buildMuralCanvas(sourceCanvas, null, { ...opts, colorHint: 0 }, 1800)
        : null;
    const files = [];

    const guideCanvas = renderAssemblyMapCanvas(targetMural, opts, 5.6, colorGuideMural);
    files.push({
      name: en ? "00_assembly_map.png" : "00_전체배치도.png",
      data: await canvasToUint8Array(guideCanvas),
    });

    const prefix = isColor ? (en ? "color" : "원본컬러") : en ? "outline" : "도안";
    let seq = 1;
    for (let r = 0; r < metrics.rows; r++) {
      for (let c = 0; c < metrics.cols; c++) {
        const tileCanvas = renderTileCanvas(targetMural, opts, r, c, 5.6);
        const label = getPieceLabel(r, c, metrics.cols, opts.labelStyle === "none" ? "coord" : opts.labelStyle);
        const num = String(seq++).padStart(2, "0");
        files.push({
          name: `${num}_${prefix}_${label}.png`,
          data: await canvasToUint8Array(tileCanvas),
        });
      }
    }

    const safeTitle = (opts.title || (en ? "class_mural" : "협동화도안")).replace(/[\\/:*?"<>|]/g, "_").slice(0, 40);
    const zipBlob = createZipBlob(files);
    const suffix = isColor ? (en ? "color_tiles" : "원본컬러분할") : en ? "mural_tiles" : "협동화도안";
    triggerDownload(zipBlob, `${safeTitle}_${metrics.rows}x${metrics.cols}_${suffix}.zip`);
  }

  async function downloadSingleTilePng(outlineCanvas, sourceCanvas, opts, r, c, mode) {
    const en = isEn();
    const isColor = mode === "color" && sourceCanvas;
    const metrics = computeMuralMetrics(opts);
    const targetMural = isColor
      ? buildMuralCanvas(sourceCanvas, null, { ...opts, colorHint: 0 }, 2400)
      : buildMuralCanvas(outlineCanvas, sourceCanvas, opts, 2400);
    const tileCanvas = renderTileCanvas(targetMural, opts, r, c, 6.2);
    const label = getPieceLabel(r, c, metrics.cols, opts.labelStyle === "none" ? "coord" : opts.labelStyle);
    const safeTitle = (opts.title || (en ? "class_mural" : "협동화도안")).replace(/[\\/:*?"<>|]/g, "_").slice(0, 32);
    const tag = isColor ? (en ? "color" : "원본컬러") : en ? "tile" : "조각";
    tileCanvas.toBlob((blob) => {
      if (blob) triggerDownload(blob, `${safeTitle}_${tag}_${label}.png`);
    }, "image/png");
  }

  async function downloadFullOutlinePng(outlineCanvas, opts) {
    const en = isEn();
    const safeTitle = (opts.title || (en ? "class_mural" : "협동화도안")).replace(/[\\/:*?"<>|]/g, "_").slice(0, 32);
    outlineCanvas.toBlob((blob) => {
      if (blob) triggerDownload(blob, `${safeTitle}_${en ? "full_outline" : "전체테두리선"}.png`);
    }, "image/png");
  }

  global.MuralPrinter = {
    getPieceLabel,
    computeMuralMetrics,
    buildMuralCanvas,
    renderTileCanvas,
    renderAssemblyMapCanvas,
    printMural,
    printColorReferenceCards,
    downloadAllPiecesZip,
    downloadSingleTilePng,
    downloadFullOutlinePng,
  };
})(window);
