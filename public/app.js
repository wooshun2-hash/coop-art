(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const DEFAULT_SETTINGS = {
    mode: "coloring",
    sensitivity: 58,
    smooth: 3,
    thickness: 1,
    despeckle: 1,
    contrast: 10,
    lineDarkness: 90,
    invert: false,
    colorHint: 0,
    rotation: 0,
    flipH: false,
    rows: 4,
    cols: 5,
    orientation: "portrait",
    fitMode: "contain",
    labelStyle: "coord",
    marginMm: 10,
    showCutMarks: true,
    showNameField: true,
    includeGuide: true,
  };

  const state = {
    // Auth
    user: null,
    links: {
      login: "https://auth.chubbyedu.com/login",
      google: "https://auth.chubbyedu.com/login/google",
      account: "https://auth.chubbyedu.com/account",
      logout: "https://auth.chubbyedu.com/logout",
      hub: "https://chubbyedu.com/",
    },
    designs: [],
    designsLimit: 60,
    activeDesignId: null,
    dirty: false,

    // Image & canvases
    rawImage: null, // HTMLImageElement or HTMLCanvasElement
    sourceCanvas: null, // Rotated/flipped normalized source canvas
    baseOutlineCanvas: null, // Freshly extracted outline
    workOutlineCanvas: null, // Outline with manual brush touch-ups applied
    hasManualEdits: false,
    undoStack: [],

    // View & interaction
    viewMode: "grid", // "grid" | "outline" | "compare"
    toolMode: "select", // "select" | "eraser" | "pen"
    brushSize: 14,
    compareSplit: 50,
    selectedTile: null, // { r, c } | null
    isDrawing: false,
    lastPt: null,

    // Settings
    settings: { ...DEFAULT_SETTINGS },
  };

  let extractTimer = null;

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(message, kind) {
    const root = $("toast-root");
    const el = document.createElement("div");
    el.className = "toast" + (kind ? " " + kind : "");
    el.textContent = message;
    root.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.2s ease";
      setTimeout(() => el.remove(), 220);
    }, 2600);
  }

  async function apiFetch(path, options) {
    const opts = options || {};
    const headers = {
      Accept: "application/json",
      ...(opts.headers || {}),
    };
    if (opts.method && opts.method !== "GET" && opts.method !== "HEAD") {
      headers["X-Requested-With"] = "fetch";
      if (opts.body && !headers["Content-Type"]) {
        headers["Content-Type"] = "application/json";
      }
    }
    const res = await fetch(path, { ...opts, headers, credentials: "same-origin" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `요청 처리 중 오류가 발생했습니다 (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function getAuthUrls() {
    const back = encodeURIComponent(location.origin + location.pathname + location.search);
    let authOrigin = "https://auth.chubbyedu.com";
    try {
      authOrigin = new URL(state.links.login).origin;
    } catch {}
    return {
      login: `${state.links.login}?return=${back}`,
      google: `${state.links.google}?direct=1&return=${back}`,
      signup: `${authOrigin}/signup?return=${back}`,
      account: state.links.account,
      hub: state.links.hub || "https://chubbyedu.com/",
    };
  }

  function updateAuthUI() {
    const urls = getAuthUrls();
    $("chubby-hub-link").href = urls.hub;
    $("archive-login-email").href = urls.login;
    $("archive-login-google").href = urls.google;
    $("archive-signup").href = urls.signup;
    $("modal-login-email").href = urls.login;
    $("modal-login-google").href = urls.google;

    const authArea = $("auth-area");
    if (state.user) {
      const initial = (state.user.name || state.user.email || "선").trim().charAt(0).toUpperCase();
      authArea.innerHTML = `
        <div class="auth-chip">
          <span class="auth-avatar" aria-hidden="true">${esc(initial)}</span>
          <a class="auth-name" href="${esc(urls.account)}" target="_blank" rel="noopener" title="${esc(state.user.email)}">${esc(state.user.name || state.user.email)}</a>
          <button id="btn-logout" class="auth-logout-btn" type="button">로그아웃</button>
        </div>`;
      $("btn-logout").onclick = handleLogout;
      $("archive-guest-view").hidden = true;
      $("archive-user-view").hidden = false;
    } else {
      authArea.innerHTML = `<a class="btn" href="${esc(urls.login)}">ChubbyEdu 로그인</a>`;
      $("archive-guest-view").hidden = false;
      $("archive-user-view").hidden = true;
    }
    updateSaveBadge();
  }

  async function initAuth() {
    try {
      const data = await apiFetch("/api/auth/me");
      if (data.links) state.links = { ...state.links, ...data.links };
      state.user = data.user || null;
    } catch (err) {
      console.error("auth check failed", err);
      state.user = null;
    }
    updateAuthUI();
    if (state.user) {
      await loadDesignsList();
    }
  }

  async function handleLogout() {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
      state.user = null;
      state.designs = [];
      state.activeDesignId = null;
      updateAuthUI();
      renderDesignsList();
      showToast("ChubbyEdu 로그아웃되었습니다.");
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  function markDirty() {
    state.dirty = true;
    updateSaveBadge();
  }

  function updateSaveBadge() {
    const badge = $("save-badge");
    if (!state.sourceCanvas) {
      badge.textContent = "이미지 없음";
      badge.className = "save-badge";
      return;
    }
    if (!state.user) {
      badge.textContent = "로그인 시 저장";
      badge.className = "save-badge";
      return;
    }
    if (state.activeDesignId && !state.dirty) {
      badge.textContent = "저장됨";
      badge.className = "save-badge saved";
    } else if (state.activeDesignId && state.dirty) {
      badge.textContent = "수정됨";
      badge.className = "save-badge";
    } else {
      badge.textContent = "미저장";
      badge.className = "save-badge";
    }
  }

  function updateControlsEnabled() {
    const hasImg = Boolean(state.workOutlineCanvas);
    $("btn-save-top").disabled = !hasImg;
    $("btn-print-top").disabled = !hasImg;
    $("btn-print-all").disabled = !hasImg;
    $("btn-download-zip").disabled = !hasImg;
    $("btn-download-outline").disabled = !hasImg;
    $("btn-save-current").disabled = !hasImg;
    $("btn-save-as-new").disabled = !hasImg;
    $("tool-eraser").disabled = !hasImg;
    $("tool-pen").disabled = !hasImg;
    $("btn-rotate").disabled = !hasImg;
    $("btn-flip").disabled = !hasImg;
    $("btn-undo").disabled = !hasImg || state.undoStack.length === 0;
    $("btn-clear-edits").disabled = !hasImg || !state.hasManualEdits;
  }

  function syncSettingsToInputs() {
    const s = state.settings;
    document.querySelectorAll("#mode-grid .mode-card").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === s.mode);
    });
    $("opt-sensitivity").value = s.sensitivity;
    $("val-sensitivity").textContent = s.sensitivity;
    $("opt-smooth").value = s.smooth;
    $("val-smooth").textContent = s.smooth;
    $("opt-thickness").value = s.thickness;
    $("val-thickness").textContent = s.thickness;
    $("opt-despeckle").value = s.despeckle;
    $("val-despeckle").textContent = s.despeckle;
    $("opt-contrast").value = s.contrast;
    $("val-contrast").textContent = s.contrast;
    $("opt-darkness").value = s.lineDarkness;
    $("val-darkness").textContent = `${s.lineDarkness}%`;
    $("opt-invert").checked = Boolean(s.invert);
    $("opt-color-hint").value = s.colorHint;
    $("val-color-hint").textContent = `${s.colorHint}%`;

    $("opt-rows").value = s.rows;
    $("opt-cols").value = s.cols;
    $("opt-orientation").value = s.orientation;
    $("opt-fit").value = s.fitMode;
    $("opt-label-style").value = s.labelStyle;
    $("opt-margin").value = s.marginMm;
    $("val-margin").textContent = `${s.marginMm}mm`;
    $("opt-cutmarks").checked = s.showCutMarks !== false;
    $("opt-namefield").checked = s.showNameField !== false;
    $("opt-include-guide").checked = s.includeGuide !== false;

    document.querySelectorAll("#preset-chips .preset-chip").forEach((chip) => {
      const match = Number(chip.dataset.rows) === s.rows && Number(chip.dataset.cols) === s.cols;
      chip.classList.toggle("active", match);
    });

    updateMetricsUI();
  }

  function updateMetricsUI() {
    const m = MuralPrinter.computeMuralMetrics(state.settings);
    $("metric-grid").textContent = `${m.rows}×${m.cols} (${m.totalPieces}조각)`;
    $("metric-size").textContent = `약 ${m.totalWidthCm}cm × ${m.totalHeightCm}cm`;
    $("stat-pieces").textContent = `${m.totalPieces}조각`;
    $("stat-cm").textContent = `${m.totalWidthCm} × ${m.totalHeightCm} cm`;

    if (state.sourceCanvas) {
      $("metric-res-wrap").hidden = false;
      $("metric-res").textContent = `${state.sourceCanvas.width} × ${state.sourceCanvas.height}px`;
    } else {
      $("metric-res-wrap").hidden = true;
    }

    if (state.selectedTile) {
      if (state.selectedTile.r >= m.rows || state.selectedTile.c >= m.cols) {
        state.selectedTile = null;
      }
    }
    updateSelectedTileUI();
  }

  function updateSelectedTileUI() {
    const bar = $("selected-tile-bar");
    if (!state.selectedTile || !state.workOutlineCanvas) {
      bar.hidden = true;
      return;
    }
    const lbl = MuralPrinter.getPieceLabel(
      state.selectedTile.r,
      state.selectedTile.c,
      state.settings.cols,
      state.settings.labelStyle === "none" ? "coord" : state.settings.labelStyle
    );
    $("selected-tile-label").textContent = `선택 조각: ${lbl}`;
    bar.hidden = false;
  }

  function rebuildSourceAndOutline(keepManualOutline) {
    if (!state.rawImage) return;
    state.sourceCanvas = OutlineEngine.prepareSourceCanvas(
      state.rawImage,
      state.settings.rotation,
      state.settings.flipH,
      1350
    );

    if (!state.baseOutlineCanvas) {
      state.baseOutlineCanvas = document.createElement("canvas");
    }
    OutlineEngine.extractOutline(state.sourceCanvas, state.baseOutlineCanvas, state.settings);

    if (!keepManualOutline) {
      state.workOutlineCanvas = document.createElement("canvas");
      state.workOutlineCanvas.width = state.baseOutlineCanvas.width;
      state.workOutlineCanvas.height = state.baseOutlineCanvas.height;
      state.workOutlineCanvas.getContext("2d").drawImage(state.baseOutlineCanvas, 0, 0);
      state.hasManualEdits = false;
      state.undoStack = [];
    }

    $("empty-state").hidden = true;
    $("paper-stage").hidden = false;
    updateMetricsUI();
    updateControlsEnabled();
    renderDisplayCanvas();
  }

  function scheduleReextract() {
    if (!state.rawImage) return;
    clearTimeout(extractTimer);
    extractTimer = setTimeout(() => {
      rebuildSourceAndOutline(false);
      markDirty();
    }, 35);
  }

  function renderDisplayCanvas() {
    if (!state.workOutlineCanvas || !state.sourceCanvas) return;
    const display = $("display-canvas");
    const shell = $("canvas-shell");
    const stage = $("paper-stage");

    const maxW = Math.max(320, Math.min(960, shell.clientWidth - 44));
    const availH = shell.clientHeight > 220 ? shell.clientHeight - 44 : window.innerHeight - 235;
    const maxH = Math.max(300, Math.min(720, availH));

    if (state.viewMode === "grid") {
      const m = MuralPrinter.computeMuralMetrics(state.settings);
      let dw = maxW;
      let dh = dw / m.aspect;
      if (dh > maxH) {
        dh = maxH;
        dw = dh * m.aspect;
      }
      const cssW = Math.round(dw);
      const cssH = Math.round(dh);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      display.width = Math.round(cssW * dpr);
      display.height = Math.round(cssH * dpr);
      stage.style.width = `${cssW}px`;
      stage.style.height = `${cssH}px`;
      display.style.width = `${cssW}px`;
      display.style.height = `${cssH}px`;

      const ctx = display.getContext("2d");
      ctx.save();
      ctx.scale(dpr, dpr);

      const previewMural = MuralPrinter.buildMuralCanvas(
        state.workOutlineCanvas,
        state.sourceCanvas,
        state.settings,
        Math.round(Math.max(cssW, cssH) * dpr)
      );
      ctx.drawImage(previewMural, 0, 0, cssW, cssH);

      // Grid overlay
      const cellW = cssW / m.cols;
      const cellH = cssH / m.rows;

      if (state.selectedTile) {
        ctx.fillStyle = "rgba(216, 87, 56, 0.14)";
        ctx.fillRect(state.selectedTile.c * cellW, state.selectedTile.r * cellH, cellW, cellH);
      }

      ctx.strokeStyle = "rgba(216, 87, 56, 0.72)";
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      for (let c = 1; c < m.cols; c++) {
        ctx.beginPath();
        ctx.moveTo(c * cellW, 0);
        ctx.lineTo(c * cellW, cssH);
        ctx.stroke();
      }
      for (let r = 1; r < m.rows; r++) {
        ctx.beginPath();
        ctx.moveTo(0, r * cellH);
        ctx.lineTo(cssW, r * cellH);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      if (state.selectedTile) {
        ctx.strokeStyle = "#d85738";
        ctx.lineWidth = 3;
        ctx.strokeRect(
          state.selectedTile.c * cellW + 1.5,
          state.selectedTile.r * cellH + 1.5,
          cellW - 3,
          cellH - 3
        );
      }

      // Piece labels
      const fontSize = Math.max(10, Math.min(16, Math.round(Math.min(cellW, cellH) * 0.24)));
      ctx.font = `800 ${fontSize}px "Pretendard", "Noto Sans KR", sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      for (let r = 0; r < m.rows; r++) {
        for (let c = 0; c < m.cols; c++) {
          const lbl = MuralPrinter.getPieceLabel(r, c, m.cols, state.settings.labelStyle);
          if (!lbl) continue;
          const x = c * cellW + 6;
          const y = r * cellH + 5;
          const tw = ctx.measureText(lbl).width + 8;
          const th = fontSize + 5;
          ctx.fillStyle =
            state.selectedTile && state.selectedTile.r === r && state.selectedTile.c === c
              ? "#d85738"
              : "rgba(255, 255, 255, 0.88)";
          ctx.beginPath();
          ctx.roundRect(x, y, tw, th, 4);
          ctx.fill();
          ctx.fillStyle =
            state.selectedTile && state.selectedTile.r === r && state.selectedTile.c === c
              ? "#ffffff"
              : "#b53f23";
          ctx.fillText(lbl, x + 4, y + 3);
        }
      }

      ctx.restore();
    } else {
      // "outline" or "compare" mode — shows exact workOutlineCanvas aspect
      const iw = state.workOutlineCanvas.width;
      const ih = state.workOutlineCanvas.height;
      const aspect = iw / ih;
      let dw = maxW;
      let dh = dw / aspect;
      if (dh > maxH) {
        dh = maxH;
        dw = dh * aspect;
      }
      const cssW = Math.round(dw);
      const cssH = Math.round(dh);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      display.width = Math.round(cssW * dpr);
      display.height = Math.round(cssH * dpr);
      stage.style.width = `${cssW}px`;
      stage.style.height = `${cssH}px`;
      display.style.width = `${cssW}px`;
      display.style.height = `${cssH}px`;

      const ctx = display.getContext("2d");
      ctx.save();
      ctx.scale(dpr, dpr);

      if (state.viewMode === "compare") {
        const splitX = (state.compareSplit / 100) * cssW;
        ctx.drawImage(state.workOutlineCanvas, 0, 0, cssW, cssH);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitX, cssH);
        ctx.clip();
        ctx.drawImage(state.sourceCanvas, 0, 0, cssW, cssH);
        ctx.restore();

        // Divider bar
        ctx.strokeStyle = "#2f3b8c";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(splitX, 0);
        ctx.lineTo(splitX, cssH);
        ctx.stroke();

        ctx.fillStyle = "#2f3b8c";
        ctx.beginPath();
        ctx.arc(splitX, cssH / 2, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.font = "700 11px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("↔", splitX, cssH / 2);
      } else {
        const hint = (Number(state.settings.colorHint) || 0) / 100;
        if (hint > 0) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, cssW, cssH);
          ctx.save();
          ctx.globalAlpha = hint;
          ctx.drawImage(state.sourceCanvas, 0, 0, cssW, cssH);
          ctx.restore();
          ctx.save();
          ctx.globalCompositeOperation = "multiply";
          ctx.drawImage(state.workOutlineCanvas, 0, 0, cssW, cssH);
          ctx.restore();
        } else {
          ctx.drawImage(state.workOutlineCanvas, 0, 0, cssW, cssH);
        }
      }
      ctx.restore();
    }

    $("compare-slider-bar").hidden = state.viewMode !== "compare" || !state.workOutlineCanvas;
    stage.classList.toggle("mode-brush", state.toolMode === "eraser" || state.toolMode === "pen");
    stage.classList.toggle("mode-grid", state.toolMode === "select" && state.viewMode === "grid");
  }

  function setViewMode(mode) {
    state.viewMode = mode;
    document.querySelectorAll(".segmented button").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === mode);
    });
    if (mode !== "outline" && (state.toolMode === "eraser" || state.toolMode === "pen")) {
      setToolMode("select");
    }
    renderDisplayCanvas();
  }

  function setToolMode(tool) {
    state.toolMode = tool;
    $("tool-select").classList.toggle("active", tool === "select");
    $("tool-eraser").classList.toggle("active", tool === "eraser");
    $("tool-pen").classList.toggle("active", tool === "pen");
    $("brush-size-wrap").hidden = tool === "select";

    if ((tool === "eraser" || tool === "pen") && state.viewMode !== "outline") {
      state.viewMode = "outline";
      document.querySelectorAll(".segmented button").forEach((b) => {
        b.classList.toggle("active", b.dataset.view === "outline");
      });
    }
    renderDisplayCanvas();
  }

  // Brush touch-up on workOutlineCanvas
  function pushUndo() {
    if (!state.workOutlineCanvas) return;
    const snap = document.createElement("canvas");
    snap.width = state.workOutlineCanvas.width;
    snap.height = state.workOutlineCanvas.height;
    snap.getContext("2d").drawImage(state.workOutlineCanvas, 0, 0);
    state.undoStack.push(snap);
    if (state.undoStack.length > 20) state.undoStack.shift();
    updateControlsEnabled();
  }

  function getCanvasCoords(ev) {
    const display = $("display-canvas");
    const rect = display.getBoundingClientRect();
    const nx = (ev.clientX - rect.left) / rect.width;
    const ny = (ev.clientY - rect.top) / rect.height;
    return { nx, ny };
  }

  function paintStroke(ptA, ptB) {
    if (!state.workOutlineCanvas) return;
    const ctx = state.workOutlineCanvas.getContext("2d");
    const w = state.workOutlineCanvas.width;
    const h = state.workOutlineCanvas.height;
    const scaleFactor = Math.max(w, h) / 700;

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = state.brushSize * scaleFactor;
    ctx.strokeStyle = state.toolMode === "eraser" ? "#ffffff" : "#111111";
    ctx.beginPath();
    ctx.moveTo(ptA.nx * w, ptA.ny * h);
    ctx.lineTo(ptB.nx * w, ptB.ny * h);
    ctx.stroke();
    ctx.restore();

    state.hasManualEdits = true;
    renderDisplayCanvas();
  }

  function bindCanvasEvents() {
    const display = $("display-canvas");

    display.addEventListener("pointerdown", (ev) => {
      if (!state.workOutlineCanvas) return;
      const pt = getCanvasCoords(ev);
      if (state.toolMode === "eraser" || state.toolMode === "pen") {
        display.setPointerCapture(ev.pointerId);
        pushUndo();
        state.isDrawing = true;
        state.lastPt = pt;
        paintStroke(pt, { nx: pt.nx + 0.0005, ny: pt.ny + 0.0005 });
        markDirty();
        updateControlsEnabled();
      } else if (state.viewMode === "grid") {
        const m = MuralPrinter.computeMuralMetrics(state.settings);
        const c = Math.max(0, Math.min(m.cols - 1, Math.floor(pt.nx * m.cols)));
        const r = Math.max(0, Math.min(m.rows - 1, Math.floor(pt.ny * m.rows)));
        if (state.selectedTile && state.selectedTile.r === r && state.selectedTile.c === c) {
          state.selectedTile = null;
        } else {
          state.selectedTile = { r, c };
        }
        updateSelectedTileUI();
        renderDisplayCanvas();
      }
    });

    display.addEventListener("pointermove", (ev) => {
      if (!state.isDrawing || !state.lastPt) return;
      const pt = getCanvasCoords(ev);
      paintStroke(state.lastPt, pt);
      state.lastPt = pt;
    });

    const endDraw = () => {
      state.isDrawing = false;
      state.lastPt = null;
    };
    display.addEventListener("pointerup", endDraw);
    display.addEventListener("pointercancel", endDraw);
  }

  // Image loading from file, drop, paste, or sample
  function loadImageFromElement(imgEl, suggestedTitle) {
    state.rawImage = imgEl;
    state.activeDesignId = null;
    state.settings.rotation = 0;
    state.settings.flipH = false;
    state.selectedTile = null;

    // Auto-match A4 orientation to image aspect ratio for first upload
    const iw = imgEl.naturalWidth || imgEl.width;
    const ih = imgEl.naturalHeight || imgEl.height;
    if (iw > ih * 1.15 && state.settings.rows >= state.settings.cols) {
      state.settings.orientation = "landscape";
    }

    if (suggestedTitle) {
      $("design-title").value = suggestedTitle.replace(/\.[^.]+$/, "").slice(0, 60);
    }

    syncSettingsToInputs();
    rebuildSourceAndOutline(false);
    markDirty();
    showToast("테두리선 도안을 추출했습니다.", "ok");
  }

  function handleFile(file) {
    if (!file || !file.type.startsWith("image/")) {
      showToast("이미지 파일(PNG, JPG, WebP 등)만 불러올 수 있습니다.", "err");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => loadImageFromElement(img, file.name);
      img.onerror = () => showToast("이미지를 읽지 못했습니다. 다른 파일로 시도해 주세요.", "err");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function loadSample(key, title) {
    const canvas = OutlineEngine.createSampleCanvas(key, 1120, 840);
    loadImageFromElement(canvas, title);
  }

  // Compress canvases safely to fit D1 limits cleanly
  function canvasToFittedDataUrl(srcCanvas, maxEdge, mime, quality) {
    const scale = Math.min(1, maxEdge / Math.max(srcCanvas.width, srcCanvas.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(srcCanvas.width * scale));
    c.height = Math.max(1, Math.round(srcCanvas.height * scale));
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(srcCanvas, 0, 0, c.width, c.height);
    return c.toDataURL(mime, quality);
  }

  function encodeForSave() {
    let sourceImage = canvasToFittedDataUrl(state.sourceCanvas, 1080, "image/jpeg", 0.8);
    if (sourceImage.length > 680_000) {
      sourceImage = canvasToFittedDataUrl(state.sourceCanvas, 840, "image/jpeg", 0.72);
    }

    // PNG preserves sharp black-and-white outline strokes; fallback to high-q JPEG if very dense
    let outlineImage = canvasToFittedDataUrl(state.workOutlineCanvas, 1280, "image/png");
    if (outlineImage.length > 680_000) {
      outlineImage = canvasToFittedDataUrl(state.workOutlineCanvas, 1080, "image/jpeg", 0.9);
    }

    const thumbImage = canvasToFittedDataUrl(state.workOutlineCanvas, 320, "image/jpeg", 0.78);
    return { sourceImage, outlineImage, thumbImage };
  }

  // Cloud Archive API (ChubbyEdu logged-in users)
  async function loadDesignsList() {
    if (!state.user) return;
    try {
      const data = await apiFetch("/api/designs");
      state.designs = data.designs || [];
      state.designsLimit = data.limit || 60;
      renderDesignsList();
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  function formatDate(iso) {
    try {
      const d = new Date(iso);
      return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    } catch {
      return "";
    }
  }

  function renderDesignsList() {
    $("archive-count").textContent = String(state.designs.length);
    $("archive-quota").textContent = `${state.designs.length} / ${state.designsLimit}`;
    const list = $("designs-list");

    if (!state.designs.length) {
      list.innerHTML = `<div class="archive-empty">아직 저장된 도안이 없습니다.<br>이미지를 변환한 뒤 상단의 <b>도안 저장</b> 버튼을 눌러 보관해 보세요.</div>`;
      return;
    }

    list.innerHTML = state.designs
      .map(
        (d) => `
      <article class="design-item ${d.id === state.activeDesignId ? "current" : ""}" data-id="${esc(d.id)}">
        <img class="design-thumb" src="${esc(d.thumbImage)}" alt="${esc(d.title)} 미리보기">
        <div class="design-info">
          <h3 class="design-item-title" title="${esc(d.title)}">${esc(d.title)}</h3>
          <div class="design-item-meta">${d.rows}×${d.cols} (${d.rows * d.cols}조각) · ${esc(formatDate(d.updatedAt))}</div>
          <div class="design-item-actions">
            <button class="btn btn-sm btn-pri" type="button" data-action="load" data-id="${esc(d.id)}">불러오기</button>
            <button class="btn btn-sm btn-danger" type="button" data-action="delete" data-id="${esc(d.id)}">삭제</button>
          </div>
        </div>
      </article>`
      )
      .join("");
  }

  async function saveCurrentDesign(forceNew) {
    if (!state.sourceCanvas || !state.workOutlineCanvas) {
      showToast("먼저 이미지를 불러와 도안을 만들어 주세요.", "err");
      return;
    }
    if (!state.user) {
      $("login-modal").hidden = false;
      return;
    }

    const title = ($("design-title").value || "").trim() || "새 협동화 도안";
    $("design-title").value = title;

    const saveBtns = [$("btn-save-top"), $("btn-save-current"), $("btn-save-as-new")];
    saveBtns.forEach((b) => (b.disabled = true));
    $("save-badge").textContent = "저장 중...";

    try {
      const { sourceImage, outlineImage, thumbImage } = encodeForSave();
      const payload = {
        title,
        rows: state.settings.rows,
        cols: state.settings.cols,
        settings: { ...state.settings, rotation: 0, flipH: false },
        sourceImage,
        outlineImage,
        thumbImage,
      };

      const isUpdate = Boolean(state.activeDesignId) && !forceNew;
      const endpoint = isUpdate ? `/api/designs/${state.activeDesignId}` : "/api/designs";
      const method = isUpdate ? "PUT" : "POST";

      const res = await apiFetch(endpoint, { method, body: JSON.stringify(payload) });
      state.activeDesignId = res.design.id;
      state.dirty = false;
      await loadDesignsList();
      updateSaveBadge();
      showToast(isUpdate ? "도안 변경 사항을 저장했습니다." : "내 도안 보관함에 저장했습니다.", "ok");
    } catch (err) {
      showToast(err.message, "err");
      updateSaveBadge();
    } finally {
      updateControlsEnabled();
    }
  }

  function loadImagePromise(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  async function loadSavedDesign(id) {
    try {
      showToast("저장된 도안을 불러오는 중...");
      const data = await apiFetch(`/api/designs/${id}`);
      const d = data.design;

      const [srcImg, outlineImg] = await Promise.all([
        loadImagePromise(d.sourceImage),
        loadImagePromise(d.outlineImage),
      ]);

      state.rawImage = srcImg;
      state.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}), rows: d.rows, cols: d.cols, rotation: 0, flipH: false };
      state.activeDesignId = d.id;
      state.dirty = false;
      state.selectedTile = null;
      $("design-title").value = d.title;

      syncSettingsToInputs();
      state.sourceCanvas = OutlineEngine.prepareSourceCanvas(srcImg, 0, false, 1350);
      state.baseOutlineCanvas = document.createElement("canvas");
      OutlineEngine.extractOutline(state.sourceCanvas, state.baseOutlineCanvas, state.settings);

      state.workOutlineCanvas = document.createElement("canvas");
      state.workOutlineCanvas.width = outlineImg.naturalWidth;
      state.workOutlineCanvas.height = outlineImg.naturalHeight;
      state.workOutlineCanvas.getContext("2d").drawImage(outlineImg, 0, 0);
      state.hasManualEdits = true;
      state.undoStack = [];

      $("empty-state").hidden = true;
      $("paper-stage").hidden = false;
      updateMetricsUI();
      updateControlsEnabled();
      updateSaveBadge();
      renderDisplayCanvas();
      renderDesignsList();
      showToast(`'${d.title}' 도안을 불러왔습니다.`, "ok");
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  async function deleteSavedDesign(id) {
    const target = state.designs.find((d) => d.id === id);
    if (!confirm(`'${target ? target.title : "이 도안"}'을 삭제할까요? 삭제 후에는 되돌릴 수 없습니다.`)) {
      return;
    }
    try {
      await apiFetch(`/api/designs/${id}`, { method: "DELETE" });
      if (state.activeDesignId === id) {
        state.activeDesignId = null;
        state.dirty = true;
        updateSaveBadge();
      }
      await loadDesignsList();
      showToast("도안을 삭제했습니다.");
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  function switchTab(tabName) {
    document.querySelectorAll(".panel-tab").forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".tab-pane").forEach((pane) => {
      pane.classList.toggle("active", pane.id === `tab-${tabName}`);
    });
  }

  function renderSampleThumbnails() {
    ["village", "space", "forest"].forEach((key) => {
      const target = $(`sample-thumb-${key}`);
      if (!target) return;
      const sample = OutlineEngine.createSampleCanvas(key, 320, 240);
      target.getContext("2d").drawImage(sample, 0, 0, target.width, target.height);
    });
  }

  function bindEvents() {
    // Tabs
    document.querySelectorAll(".panel-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // File upload triggers
    const openPicker = () => $("file-input").click();
    $("btn-upload-top").addEventListener("click", openPicker);
    $("btn-upload-hero").addEventListener("click", openPicker);
    $("btn-open-archive-hero").addEventListener("click", () => switchTab("archive"));
    $("file-input").addEventListener("change", (ev) => {
      if (ev.target.files && ev.target.files[0]) {
        handleFile(ev.target.files[0]);
        ev.target.value = "";
      }
    });

    // Drag & drop on canvas shell
    const shell = $("canvas-shell");
    ["dragenter", "dragover"].forEach((evt) => {
      shell.addEventListener(evt, (e) => {
        e.preventDefault();
        shell.classList.add("drag-over");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      shell.addEventListener(evt, (e) => {
        e.preventDefault();
        shell.classList.remove("drag-over");
      });
    });
    shell.addEventListener("drop", (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFile(file);
    });

    // Clipboard Ctrl+V image paste
    window.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items || [];
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            handleFile(file);
            break;
          }
        }
      }
    });

    // Sample buttons
    document.querySelectorAll(".sample-btn").forEach((btn) => {
      btn.addEventListener("click", () => loadSample(btn.dataset.sample, btn.dataset.title));
    });

    // View mode segmented
    document.querySelectorAll(".segmented button").forEach((btn) => {
      btn.addEventListener("click", () => setViewMode(btn.dataset.view));
    });

    // Compare slider
    $("compare-split").addEventListener("input", (e) => {
      state.compareSplit = Number(e.target.value);
      renderDisplayCanvas();
    });

    // Tools
    $("tool-select").addEventListener("click", () => setToolMode("select"));
    $("tool-eraser").addEventListener("click", () => setToolMode("eraser"));
    $("tool-pen").addEventListener("click", () => setToolMode("pen"));
    $("brush-size").addEventListener("input", (e) => {
      state.brushSize = Number(e.target.value);
    });

    $("btn-undo").addEventListener("click", () => {
      if (!state.undoStack.length || !state.workOutlineCanvas) return;
      const prev = state.undoStack.pop();
      state.workOutlineCanvas.width = prev.width;
      state.workOutlineCanvas.height = prev.height;
      state.workOutlineCanvas.getContext("2d").drawImage(prev, 0, 0);
      renderDisplayCanvas();
      updateControlsEnabled();
    });

    $("btn-clear-edits").addEventListener("click", () => {
      if (!state.baseOutlineCanvas) return;
      pushUndo();
      state.workOutlineCanvas.width = state.baseOutlineCanvas.width;
      state.workOutlineCanvas.height = state.baseOutlineCanvas.height;
      state.workOutlineCanvas.getContext("2d").drawImage(state.baseOutlineCanvas, 0, 0);
      state.hasManualEdits = false;
      renderDisplayCanvas();
      updateControlsEnabled();
      showToast("수동 보정을 초기화했습니다.");
    });

    $("btn-rotate").addEventListener("click", () => {
      state.settings.rotation = (state.settings.rotation + 90) % 360;
      rebuildSourceAndOutline(false);
      markDirty();
    });

    $("btn-flip").addEventListener("click", () => {
      state.settings.flipH = !state.settings.flipH;
      rebuildSourceAndOutline(false);
      markDirty();
    });

    // Extraction mode cards
    document.querySelectorAll("#mode-grid .mode-card").forEach((card) => {
      card.addEventListener("click", () => {
        state.settings.mode = card.dataset.mode;
        syncSettingsToInputs();
        scheduleReextract();
      });
    });

    // Outline sliders
    const bindSlider = (id, key, valId, suffix, reextract) => {
      $(id).addEventListener("input", (e) => {
        const v = Number(e.target.value);
        state.settings[key] = v;
        $(valId).textContent = suffix ? `${v}${suffix}` : String(v);
        if (reextract) {
          scheduleReextract();
        } else {
          renderDisplayCanvas();
          markDirty();
        }
      });
    };

    bindSlider("opt-sensitivity", "sensitivity", "val-sensitivity", "", true);
    bindSlider("opt-smooth", "smooth", "val-smooth", "", true);
    bindSlider("opt-thickness", "thickness", "val-thickness", "", true);
    bindSlider("opt-despeckle", "despeckle", "val-despeckle", "", true);
    bindSlider("opt-contrast", "contrast", "val-contrast", "", true);
    bindSlider("opt-darkness", "lineDarkness", "val-darkness", "%", true);
    bindSlider("opt-color-hint", "colorHint", "val-color-hint", "%", false);

    $("opt-invert").addEventListener("change", (e) => {
      state.settings.invert = e.target.checked;
      scheduleReextract();
    });

    $("btn-reset-outline").addEventListener("click", () => {
      Object.assign(state.settings, {
        mode: DEFAULT_SETTINGS.mode,
        sensitivity: DEFAULT_SETTINGS.sensitivity,
        smooth: DEFAULT_SETTINGS.smooth,
        thickness: DEFAULT_SETTINGS.thickness,
        despeckle: DEFAULT_SETTINGS.despeckle,
        contrast: DEFAULT_SETTINGS.contrast,
        lineDarkness: DEFAULT_SETTINGS.lineDarkness,
        invert: DEFAULT_SETTINGS.invert,
        colorHint: DEFAULT_SETTINGS.colorHint,
      });
      syncSettingsToInputs();
      scheduleReextract();
    });

    // Grid presets & inputs
    document.querySelectorAll("#preset-chips .preset-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.settings.rows = Number(chip.dataset.rows);
        state.settings.cols = Number(chip.dataset.cols);
        syncSettingsToInputs();
        renderDisplayCanvas();
        markDirty();
      });
    });

    const onGridInput = () => {
      state.settings.rows = Math.max(1, Math.min(12, Number($("opt-rows").value) || 1));
      state.settings.cols = Math.max(1, Math.min(12, Number($("opt-cols").value) || 1));
      syncSettingsToInputs();
      renderDisplayCanvas();
      markDirty();
    };
    $("opt-rows").addEventListener("change", onGridInput);
    $("opt-cols").addEventListener("change", onGridInput);

    $("opt-orientation").addEventListener("change", (e) => {
      state.settings.orientation = e.target.value;
      updateMetricsUI();
      renderDisplayCanvas();
      markDirty();
    });

    $("opt-fit").addEventListener("change", (e) => {
      state.settings.fitMode = e.target.value;
      renderDisplayCanvas();
      markDirty();
    });

    $("opt-label-style").addEventListener("change", (e) => {
      state.settings.labelStyle = e.target.value;
      updateSelectedTileUI();
      renderDisplayCanvas();
      markDirty();
    });

    $("opt-margin").addEventListener("input", (e) => {
      state.settings.marginMm = Number(e.target.value);
      $("val-margin").textContent = `${state.settings.marginMm}mm`;
      updateMetricsUI();
      renderDisplayCanvas();
      markDirty();
    });

    $("opt-cutmarks").addEventListener("change", (e) => {
      state.settings.showCutMarks = e.target.checked;
      markDirty();
    });
    $("opt-namefield").addEventListener("change", (e) => {
      state.settings.showNameField = e.target.checked;
      markDirty();
    });
    $("opt-include-guide").addEventListener("change", (e) => {
      state.settings.includeGuide = e.target.checked;
      markDirty();
    });

    $("design-title").addEventListener("input", markDirty);

    // Print & download actions
    const getPrintOpts = () => ({
      ...state.settings,
      title: ($("design-title").value || "").trim() || "협동화 도안",
    });

    const runPrintAll = async () => {
      if (!state.workOutlineCanvas) return;
      showToast("인쇄용 A4 페이지를 준비하고 있습니다...");
      await MuralPrinter.printMural(state.workOutlineCanvas, state.sourceCanvas, getPrintOpts(), null);
    };
    $("btn-print-top").addEventListener("click", runPrintAll);
    $("btn-print-all").addEventListener("click", runPrintAll);

    $("btn-print-tile").addEventListener("click", async () => {
      if (!state.workOutlineCanvas || !state.selectedTile) return;
      showToast("선택한 조각을 인쇄 준비 중입니다...");
      await MuralPrinter.printMural(state.workOutlineCanvas, state.sourceCanvas, getPrintOpts(), state.selectedTile);
    });

    $("btn-dl-tile").addEventListener("click", async () => {
      if (!state.workOutlineCanvas || !state.selectedTile) return;
      await MuralPrinter.downloadSingleTilePng(
        state.workOutlineCanvas,
        state.sourceCanvas,
        getPrintOpts(),
        state.selectedTile.r,
        state.selectedTile.c
      );
      showToast("선택 조각 PNG를 다운로드했습니다.", "ok");
    });

    $("btn-clear-tile").addEventListener("click", () => {
      state.selectedTile = null;
      updateSelectedTileUI();
      renderDisplayCanvas();
    });

    $("btn-download-zip").addEventListener("click", async () => {
      if (!state.workOutlineCanvas) return;
      const btn = $("btn-download-zip");
      btn.disabled = true;
      showToast("전체 조각 ZIP 파일을 생성하고 있습니다...");
      try {
        await MuralPrinter.downloadAllPiecesZip(state.workOutlineCanvas, state.sourceCanvas, getPrintOpts());
        showToast("전체 조각 ZIP 파일 다운로드를 시작했습니다.", "ok");
      } finally {
        btn.disabled = false;
      }
    });

    $("btn-download-outline").addEventListener("click", async () => {
      if (!state.workOutlineCanvas) return;
      await MuralPrinter.downloadFullOutlinePng(state.workOutlineCanvas, getPrintOpts());
      showToast("전체 테두리선 PNG를 다운로드했습니다.", "ok");
    });

    // Save & Archive actions
    $("btn-save-top").addEventListener("click", () => saveCurrentDesign(false));
    $("btn-save-current").addEventListener("click", () => saveCurrentDesign(false));
    $("btn-save-as-new").addEventListener("click", () => saveCurrentDesign(true));
    $("btn-refresh-archive").addEventListener("click", loadDesignsList);

    $("designs-list").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      const id = btn.dataset.id;
      if (btn.dataset.action === "load") loadSavedDesign(id);
      else if (btn.dataset.action === "delete") deleteSavedDesign(id);
    });

    // Modal
    $("login-modal-close").addEventListener("click", () => ($("login-modal").hidden = true));
    $("login-modal").addEventListener("click", (e) => {
      if (e.target === $("login-modal")) $("login-modal").hidden = true;
    });

    // Responsive re-render on resize
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(renderDisplayCanvas, 120);
    });

    bindCanvasEvents();
  }

  // Boot
  renderSampleThumbnails();
  syncSettingsToInputs();
  updateControlsEnabled();
  bindEvents();
  initAuth();
})();
