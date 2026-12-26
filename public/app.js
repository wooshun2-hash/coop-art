(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const IS_EN = document.documentElement.lang === "en";
  const t = (ko, en) => (IS_EN ? en : ko);

  const DEFAULT_SETTINGS = {
    preset: "auto",     // "auto" | "simple" | "detail"
    sourceType: "auto", // "auto" | "illustration" | "photo"
    thickness: 0,       // 0 (얇게·기본) | 1 (보통) | 2 (굵게)
    fineDetail: 0,      // -35..35 (0 = 자동)
    cleanLevel: 0,      // 0..3 (0 = 자동)
    colorHint: 0,       // 0..25%
    invert: false,
    lineDarkness: 96,
    rotation: 0,
    flipH: false,
    rows: 4,
    cols: 5,
    orientation: "portrait",
    fitMode: "contain",
    imgScale: 100,
    imgOffsetX: 0,
    imgOffsetY: 0,
    labelStyle: "coord",
    marginMm: 10,
    showCutMarks: true,
    showNameField: true,
    includeGuide: true,
    colorGuide: true,
  };

  const state = {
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

    rawImage: null,
    sourceCanvas: null,
    baseOutlineCanvas: null,
    workOutlineCanvas: null,
    lastAnalysis: null,
    hasManualEdits: false,
    undoStack: [],

    viewMode: "grid", // "grid" | "source-grid" | "outline" | "compare"
    exportMode: "outline", // "outline" | "color"
    boardOpen: false,
    boardMode: "color", // "color" | "outline"
    boardShowLabels: true,
    boardZoomTile: null, // { r, c } | null
    toolMode: "select", // "select" | "eraser" | "pen"
    brushSize: 14,
    compareSplit: 50,
    selectedTile: null,
    isDrawing: false,
    isComparingDrag: false,
    panState: null,
    lastPt: null,

    settings: { ...DEFAULT_SETTINGS },
  };

  function isGridView() {
    return state.viewMode === "grid" || state.viewMode === "source-grid";
  }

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
    }, 2400);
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
      const err = new Error(data.error || t(`요청 처리 중 오류가 발생했습니다 (${res.status})`, `Request failed (${res.status})`));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function getAuthUrls() {
    const back = encodeURIComponent(location.origin + location.pathname + location.search);
    const langParam = IS_EN ? "&lang=en" : "";
    let authOrigin = "https://auth.chubbyedu.com";
    try {
      authOrigin = new URL(state.links.login).origin;
    } catch {}
    const baseHub = (state.links.hub || "https://chubbyedu.com/").replace(/\/$/, "");
    return {
      login: `${state.links.login}?return=${back}${langParam}`,
      google: `${state.links.google}?direct=1&return=${back}${langParam}`,
      signup: `${authOrigin}/signup?return=${back}${langParam}`,
      account: state.links.account,
      hub: IS_EN ? `${baseHub}/en/` : `${baseHub}/`,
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
      const initial = (state.user.name || state.user.email || (IS_EN ? "T" : "선")).trim().charAt(0).toUpperCase();
      authArea.innerHTML = `
        <div class="auth-chip">
          <span class="auth-avatar" aria-hidden="true">${esc(initial)}</span>
          <a class="auth-name" href="${esc(urls.account)}" target="_blank" rel="noopener" title="${esc(state.user.email)}">${esc(state.user.name || state.user.email)}</a>
          <button id="btn-logout" class="auth-logout-btn" type="button">${t("로그아웃", "Sign out")}</button>
        </div>`;
      $("btn-logout").onclick = handleLogout;
      $("archive-guest-view").hidden = true;
      $("archive-user-view").hidden = false;
    } else {
      authArea.innerHTML = `<a class="btn" href="${esc(urls.login)}">${t("ChubbyEdu 로그인", "Sign in")}</a>`;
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
      showToast(t("ChubbyEdu 로그아웃되었습니다.", "Signed out of ChubbyEdu."));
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
      badge.textContent = t("이미지 없음", "No image");
      badge.className = "save-badge";
      return;
    }
    if (!state.user) {
      badge.textContent = t("로그인 시 저장", "Sign in to save");
      badge.className = "save-badge";
      return;
    }
    if (state.activeDesignId && !state.dirty) {
      badge.textContent = t("저장됨", "Saved");
      badge.className = "save-badge saved";
    } else if (state.activeDesignId && state.dirty) {
      badge.textContent = t("수정됨", "Modified");
      badge.className = "save-badge";
    } else {
      badge.textContent = t("미저장", "Unsaved");
      badge.className = "save-badge";
    }
  }

  function syncRangeFill(el) {
    if (!el) return;
    const min = Number(el.min) || 0;
    const max = Number(el.max) || 100;
    const val = Number(el.value);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    el.style.setProperty("--pct", `${Math.max(0, Math.min(100, pct))}%`);
  }

  function updateZoomUI() {
    const scale = Math.max(40, Math.min(250, Math.round(Number(state.settings.imgScale) || 100)));
    const moved =
      scale !== 100 ||
      Math.abs(Number(state.settings.imgOffsetX) || 0) > 0.002 ||
      Math.abs(Number(state.settings.imgOffsetY) || 0) > 0.002;
    const slider = $("opt-zoom");
    if (slider) {
      slider.value = String(scale);
      syncRangeFill(slider);
    }
    const btn = $("btn-zoom-reset");
    if (btn) {
      btn.textContent = `${scale}%`;
      btn.classList.toggle("modified", moved);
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
    $("opt-zoom").disabled = !hasImg;
    $("btn-zoom-reset").disabled = !hasImg;
    $("btn-rotate").disabled = !hasImg;
    $("btn-flip").disabled = !hasImg;
    $("btn-board-mode").disabled = !hasImg;
    $("btn-undo").disabled = !hasImg || state.undoStack.length === 0;
    $("btn-clear-edits").hidden = !hasImg || !state.hasManualEdits;
  }

  function updateExportModeUI() {
    const isColor = state.exportMode === "color";
    document.querySelectorAll("#export-mode-group button").forEach((btn) => {
      const active = btn.dataset.exportMode === state.exportMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    const printBtn = $("btn-print-all");
    const zipBtn = $("btn-download-zip");
    const extraBtn = $("btn-download-outline");
    if (isColor) {
      printBtn.textContent = t("원본 컬러 분할 인쇄 / PDF", "Print / Save Color Split PDF");
      printBtn.className = "btn btn-pri btn-lg btn-block";
      zipBtn.textContent = t("컬러 조각 ZIP", "Color Tiles ZIP");
      extraBtn.textContent = t("미니 참고카드 (4장/A4)", "Mini Color Cards (4/A4)");
      extraBtn.title = t(
        "A4 한 장에 4조각씩 잘라 쓰는 미니 컬러 참고카드로 인쇄합니다",
        "Print 4 cuttable numbered color reference cards per A4 page to save ink"
      );
    } else {
      printBtn.textContent = t("전체 도안 인쇄 / PDF 저장", "Print / Save All Outlines PDF");
      printBtn.className = "btn btn-accent btn-lg btn-block";
      zipBtn.textContent = t("도안 조각 ZIP", "Outline Tiles ZIP");
      extraBtn.textContent = t("전체 도안 PNG", "Full Outline PNG");
      extraBtn.title = t(
        "분할되지 않은 전체 테두리선 도안을 PNG로 저장합니다",
        "Download the unsplit full-page outline image as PNG"
      );
    }
  }

  function formatFineDetail(v) {
    if (v === 0) return t("기본", "Default");
    return v > 0 ? t(`+${v} (더 진하게)`, `+${v} (More lines)`) : t(`${v} (더 단순하게)`, `${v} (Simpler)`);
  }

  function formatCleanLevel(v) {
    const arr = IS_EN ? ["Default", "Mild", "Strong", "Max"] : ["기본", "약간 강하게", "강하게", "최대"];
    return arr[v] || arr[0];
  }

  function syncSettingsToInputs() {
    const s = state.settings;
    document.querySelectorAll("#preset-style-grid .style-card").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.preset === s.preset);
    });
    document.querySelectorAll("#source-type-group button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.sourceType === (s.sourceType || "auto"));
    });
    document.querySelectorAll("#thickness-group button").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.thickness) === Number(s.thickness));
    });

    $("opt-fine-detail").value = s.fineDetail;
    $("val-fine-detail").textContent = formatFineDetail(Number(s.fineDetail));
    $("opt-clean-level").value = s.cleanLevel;
    $("val-clean-level").textContent = formatCleanLevel(Number(s.cleanLevel));
    $("opt-darkness").value = s.lineDarkness ?? 96;
    $("val-darkness").textContent = `${s.lineDarkness ?? 96}%`;
    $("opt-color-hint").value = s.colorHint;
    $("val-color-hint").textContent = `${s.colorHint}%`;
    $("opt-invert").checked = Boolean(s.invert);

    $("opt-rows").value = s.rows;
    $("opt-cols").value = s.cols;
    document.querySelectorAll("#orient-group button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.orient === s.orientation);
    });

    $("opt-fit").value = s.fitMode;
    $("opt-label-style").value = s.labelStyle;
    $("opt-margin").value = s.marginMm;
    $("val-margin").textContent = `${s.marginMm}mm`;
    $("opt-cutmarks").checked = s.showCutMarks !== false;
    $("opt-namefield").checked = s.showNameField !== false;
    $("opt-include-guide").checked = s.includeGuide !== false;
    $("opt-color-guide").checked = s.colorGuide !== false;

    document.querySelectorAll("#preset-chips .preset-chip").forEach((chip) => {
      const match = Number(chip.dataset.rows) === s.rows && Number(chip.dataset.cols) === s.cols;
      chip.classList.toggle("active", match);
    });

    document.querySelectorAll(".ui-range").forEach(syncRangeFill);
    updateZoomUI();
    updateMetricsUI();
  }

  function updateMetricsUI() {
    const m = MuralPrinter.computeMuralMetrics(state.settings);
    $("metric-grid").textContent = t(`${m.rows}×${m.cols} (${m.totalPieces}조각)`, `${m.rows}×${m.cols} (${m.totalPieces} pcs)`);
    $("metric-size").textContent = t(`약 ${m.totalWidthCm}cm × ${m.totalHeightCm}cm`, `~${m.totalWidthCm}cm × ${m.totalHeightCm}cm`);
    $("stat-summary").textContent = t(
      `${m.totalPieces}조각 · 약 ${Math.round(Number(m.totalWidthCm))}×${Math.round(Number(m.totalHeightCm))}cm`,
      `${m.totalPieces} pcs · ~${Math.round(Number(m.totalWidthCm))}×${Math.round(Number(m.totalHeightCm))}cm`
    );

    if (state.lastAnalysis) {
      $("metric-detect-wrap").hidden = false;
      $("metric-detect").textContent = state.lastAnalysis.label;
      $("detect-hint").textContent = state.lastAnalysis.label;
    } else {
      $("metric-detect-wrap").hidden = true;
      $("detect-hint").textContent = t("자동 최적화 적용", "Auto optimized");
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
    const isColor = state.viewMode === "source-grid";
    $("selected-tile-label").textContent = isColor
      ? t(`선택 조각: ${lbl} (컬러)`, `Selected: ${lbl} (Color)`)
      : t(`선택 조각: ${lbl}`, `Selected: ${lbl}`);
    $("btn-print-tile").textContent = isColor
      ? t("이 조각 컬러 인쇄", "Print color tile")
      : t("이 조각만 인쇄", "Print tile");
    bar.hidden = false;
  }

  function rebuildSourceAndOutline(keepManualOutline) {
    if (!state.rawImage) return;
    state.sourceCanvas = OutlineEngine.prepareSourceCanvas(
      state.rawImage,
      state.settings.rotation,
      state.settings.flipH,
      1250
    );

    if (!state.baseOutlineCanvas) {
      state.baseOutlineCanvas = document.createElement("canvas");
    }
    const result = OutlineEngine.extractOutline(state.sourceCanvas, state.baseOutlineCanvas, state.settings);
    state.lastAnalysis = result.analysis || null;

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
    }, 30);
  }

  function renderDisplayCanvas() {
    if (!state.workOutlineCanvas || !state.sourceCanvas) return;
    const display = $("display-canvas");
    const shell = $("canvas-shell");
    const stage = $("paper-stage");

    const maxW = Math.max(320, Math.min(960, shell.clientWidth - 44));
    const availH = shell.clientHeight > 220 ? shell.clientHeight - 44 : window.innerHeight - 235;
    const maxH = Math.max(300, Math.min(720, availH));

    if (isGridView()) {
      const isSourceGrid = state.viewMode === "source-grid";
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

      const previewMural = isSourceGrid
        ? MuralPrinter.buildMuralCanvas(
            state.sourceCanvas,
            null,
            { ...state.settings, colorHint: 0 },
            Math.round(Math.max(cssW, cssH) * dpr)
          )
        : MuralPrinter.buildMuralCanvas(
            state.workOutlineCanvas,
            state.sourceCanvas,
            state.settings,
            Math.round(Math.max(cssW, cssH) * dpr)
          );
      ctx.drawImage(previewMural, 0, 0, cssW, cssH);

      const cellW = cssW / m.cols;
      const cellH = cssH / m.rows;

      if (state.selectedTile) {
        ctx.fillStyle = "rgba(216, 87, 56, 0.16)";
        ctx.fillRect(state.selectedTile.c * cellW, state.selectedTile.r * cellH, cellW, cellH);
      }

      // Draw crisp grid lines (with subtle white backing on color originals so lines stay visible)
      if (isSourceGrid) {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.78)";
        ctx.lineWidth = 2.4;
        ctx.setLineDash([]);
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
      }

      ctx.strokeStyle = isSourceGrid ? "rgba(216, 87, 56, 0.92)" : "rgba(216, 87, 56, 0.72)";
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
          const isSel = state.selectedTile && state.selectedTile.r === r && state.selectedTile.c === c;
          ctx.fillStyle = isSel ? "#d85738" : isSourceGrid ? "rgba(255, 255, 255, 0.94)" : "rgba(255, 255, 255, 0.88)";
          ctx.beginPath();
          ctx.roundRect(x, y, tw, th, 4);
          ctx.fill();
          if (isSourceGrid && !isSel) {
            ctx.strokeStyle = "rgba(25, 29, 38, 0.22)";
            ctx.lineWidth = 1;
            ctx.stroke();
          }
          ctx.fillStyle = isSel ? "#ffffff" : "#b53f23";
          ctx.fillText(lbl, x + 4, y + 3);
        }
      }

      ctx.restore();
    } else {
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

        ctx.strokeStyle = "#2f3b8c";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(splitX, 0);
        ctx.lineTo(splitX, cssH);
        ctx.stroke();

        // Crisp draggable center handle with subtle white halo
        ctx.save();
        ctx.shadowColor = "rgba(25, 29, 38, 0.28)";
        ctx.shadowBlur = 8;
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(splitX, cssH / 2, 18, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = "#2f3b8c";
        ctx.beginPath();
        ctx.arc(splitX, cssH / 2, 15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.font = "700 13px sans-serif";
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
    stage.classList.toggle("mode-grid", state.toolMode === "select" && isGridView());
    stage.classList.toggle("mode-compare", state.viewMode === "compare");
    if (state.boardOpen) renderBoardCanvas();
  }

  function updateBoardUI() {
    const titleText = ($("design-title").value || "").trim() || t("협동화 도안", "Class Mural");
    const m = MuralPrinter.computeMuralMetrics(state.settings);
    $("board-title").textContent = `${titleText} (${m.rows}×${m.cols})`;

    document.querySelectorAll("#board-mode-group button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.boardMode === state.boardMode);
    });

    const lblBtn = $("btn-board-labels");
    lblBtn.classList.toggle("active", state.boardShowLabels);
    lblBtn.setAttribute("aria-pressed", String(state.boardShowLabels));

    const backBtn = $("btn-board-back");
    if (state.boardZoomTile) {
      const lbl = MuralPrinter.getPieceLabel(
        state.boardZoomTile.r,
        state.boardZoomTile.c,
        m.cols,
        state.settings.labelStyle === "none" ? "coord" : state.settings.labelStyle
      );
      $("board-hint").textContent = t(
        `확대 중: ${lbl} · 화면을 클릭하거나 방향키로 이동 · ESC로 전체 보기`,
        `Zoomed: ${lbl} · Click or use arrow keys to move · Press ESC for full grid`
      );
      backBtn.hidden = false;
    } else {
      $("board-hint").textContent = t(
        "원하는 조각을 클릭하면 그 조각만 화면 가득 크게 확대됩니다",
        "Click any tile to zoom in full-screen for students"
      );
      backBtn.hidden = true;
    }

    $("btn-board-fs").textContent = document.fullscreenElement ? t("창 크기", "Exit Fullscreen") : t("전체화면", "Fullscreen");
  }

  function renderBoardCanvas() {
    if (!state.boardOpen || !state.sourceCanvas || !state.workOutlineCanvas) return;
    const canvas = $("board-canvas");
    const stage = $("board-stage");
    const m = MuralPrinter.computeMuralMetrics(state.settings);

    const maxW = Math.max(320, (stage.clientWidth || window.innerWidth) - 48);
    const maxH = Math.max(240, (stage.clientHeight || window.innerHeight - 64) - 40);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const muralSrc =
      state.boardMode === "color"
        ? MuralPrinter.buildMuralCanvas(state.sourceCanvas, null, { ...state.settings, colorHint: 0 }, 2400)
        : MuralPrinter.buildMuralCanvas(state.workOutlineCanvas, state.sourceCanvas, state.settings, 2400);

    if (state.boardZoomTile) {
      const tileSrcW = muralSrc.width / m.cols;
      const tileSrcH = muralSrc.height / m.rows;
      const tileAspect = tileSrcW / tileSrcH;
      let dw = maxW;
      let dh = dw / tileAspect;
      if (dh > maxH) {
        dh = maxH;
        dw = dh * tileAspect;
      }
      const cssW = Math.round(dw);
      const cssH = Math.round(dh);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;

      const ctx = canvas.getContext("2d");
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.drawImage(
        muralSrc,
        state.boardZoomTile.c * tileSrcW,
        state.boardZoomTile.r * tileSrcH,
        tileSrcW,
        tileSrcH,
        0,
        0,
        cssW,
        cssH
      );

      if (state.boardShowLabels) {
        const lbl = MuralPrinter.getPieceLabel(
          state.boardZoomTile.r,
          state.boardZoomTile.c,
          m.cols,
          state.settings.labelStyle === "none" ? "coord" : state.settings.labelStyle
        );
        const badgeText = IS_EN ? `${lbl}  ▲ UP` : `${lbl}  ▲ 위`;
        const fs = Math.max(16, Math.min(28, Math.round(Math.min(cssW, cssH) * 0.05)));
        ctx.font = `800 ${fs}px "Pretendard", "Noto Sans KR", sans-serif`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        const tw = ctx.measureText(badgeText).width + 24;
        const th = fs + 16;
        ctx.fillStyle = "rgba(20, 23, 31, 0.84)";
        ctx.beginPath();
        ctx.roundRect(14, 14, tw, th, 10);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillText(badgeText, 26, 14 + th / 2);
      }
      ctx.restore();
      return;
    }

    let dw = maxW;
    let dh = dw / m.aspect;
    if (dh > maxH) {
      dh = maxH;
      dw = dh * m.aspect;
    }
    const cssW = Math.round(dw);
    const cssH = Math.round(dh);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;

    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.drawImage(muralSrc, 0, 0, cssW, cssH);

    const cellW = cssW / m.cols;
    const cellH = cssH / m.rows;

    // High-contrast split grid for classroom TV/smartboard visibility
    ctx.strokeStyle = "rgba(255, 255, 255, 0.84)";
    ctx.lineWidth = 2.8;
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

    ctx.strokeStyle = "rgba(216, 87, 56, 0.94)";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([7, 5]);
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

    if (state.boardShowLabels) {
      const fs = Math.max(12, Math.min(26, Math.round(Math.min(cellW, cellH) * 0.25)));
      ctx.font = `800 ${fs}px "Pretendard", "Noto Sans KR", sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      for (let r = 0; r < m.rows; r++) {
        for (let c = 0; c < m.cols; c++) {
          const lbl = MuralPrinter.getPieceLabel(
            r,
            c,
            m.cols,
            state.settings.labelStyle === "none" ? "coord" : state.settings.labelStyle
          );
          if (!lbl) continue;
          const x = c * cellW + 7;
          const y = r * cellH + 6;
          const tw = ctx.measureText(lbl).width + 12;
          const th = fs + 8;
          ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
          ctx.beginPath();
          ctx.roundRect(x, y, tw, th, 6);
          ctx.fill();
          ctx.strokeStyle = "rgba(25, 29, 38, 0.28)";
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.fillStyle = "#b53f23";
          ctx.fillText(lbl, x + 6, y + 4);
        }
      }
    }

    ctx.restore();
  }

  function openBoardMode() {
    if (!state.sourceCanvas || !state.workOutlineCanvas) return;
    state.boardOpen = true;
    state.boardMode = "color";
    state.boardZoomTile = null;
    $("board-overlay").hidden = false;
    document.body.style.overflow = "hidden";
    updateBoardUI();
    requestAnimationFrame(renderBoardCanvas);
  }

  function closeBoardMode() {
    if (!state.boardOpen) return;
    state.boardOpen = false;
    state.boardZoomTile = null;
    $("board-overlay").hidden = true;
    document.body.style.overflow = "";
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }

  function setViewMode(mode) {
    state.viewMode = mode;
    document.querySelectorAll(".stage-toolbar .segmented button").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === mode);
    });
    if (mode !== "outline" && (state.toolMode === "eraser" || state.toolMode === "pen")) {
      setToolMode("select");
    }
    updateSelectedTileUI();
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
      document.querySelectorAll(".stage-toolbar .segmented button").forEach((b) => {
        b.classList.toggle("active", b.dataset.view === "outline");
      });
    }
    renderDisplayCanvas();
  }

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
    return {
      nx: (ev.clientX - rect.left) / rect.width,
      ny: (ev.clientY - rect.top) / rect.height,
    };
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

  function updateCompareFromPointer(ev) {
    const pt = getCanvasCoords(ev);
    const pct = Math.max(0, Math.min(100, Math.round(pt.nx * 100)));
    state.compareSplit = pct;
    $("compare-split").value = String(pct);
    renderDisplayCanvas();
  }

  function adjustImageZoom(deltaPct) {
    if (!state.workOutlineCanvas) return;
    if (!isGridView()) {
      setViewMode("grid");
    }
    const cur = Number(state.settings.imgScale) || 100;
    const next = Math.max(40, Math.min(250, Math.round(cur + deltaPct)));
    if (next === cur) return;
    state.settings.imgScale = next;
    updateZoomUI();
    renderDisplayCanvas();
    markDirty();
  }

  function resetImageTransform(silent) {
    state.settings.imgScale = 100;
    state.settings.imgOffsetX = 0;
    state.settings.imgOffsetY = 0;
    updateZoomUI();
    if (state.workOutlineCanvas) {
      renderDisplayCanvas();
      markDirty();
      if (!silent) showToast(t("도안 크기와 위치를 원래대로 맞췄습니다.", "Reset image scale and position."));
    }
  }

  function bindCanvasEvents() {
    const display = $("display-canvas");
    const stage = $("paper-stage");

    display.addEventListener("pointerdown", (ev) => {
      if (!state.workOutlineCanvas) return;
      if (state.viewMode === "compare") {
        display.setPointerCapture(ev.pointerId);
        state.isComparingDrag = true;
        updateCompareFromPointer(ev);
        return;
      }
      const pt = getCanvasCoords(ev);
      if (state.toolMode === "eraser" || state.toolMode === "pen") {
        display.setPointerCapture(ev.pointerId);
        pushUndo();
        state.isDrawing = true;
        state.lastPt = pt;
        paintStroke(pt, { nx: pt.nx + 0.0005, ny: pt.ny + 0.0005 });
        markDirty();
        updateControlsEnabled();
      } else if (isGridView()) {
        display.setPointerCapture(ev.pointerId);
        state.panState = {
          startX: ev.clientX,
          startY: ev.clientY,
          startNx: pt.nx,
          startNy: pt.ny,
          origOffX: Number(state.settings.imgOffsetX) || 0,
          origOffY: Number(state.settings.imgOffsetY) || 0,
          dragging: false,
        };
      }
    });

    display.addEventListener("pointermove", (ev) => {
      if (state.isComparingDrag) {
        updateCompareFromPointer(ev);
        return;
      }
      if (state.panState) {
        const dxPx = ev.clientX - state.panState.startX;
        const dyPx = ev.clientY - state.panState.startY;
        if (!state.panState.dragging && Math.hypot(dxPx, dyPx) >= 5) {
          state.panState.dragging = true;
          stage.classList.add("is-panning");
        }
        if (state.panState.dragging) {
          const pt = getCanvasCoords(ev);
          state.settings.imgOffsetX = Math.max(-0.85, Math.min(0.85, state.panState.origOffX + (pt.nx - state.panState.startNx)));
          state.settings.imgOffsetY = Math.max(-0.85, Math.min(0.85, state.panState.origOffY + (pt.ny - state.panState.startNy)));
          updateZoomUI();
          renderDisplayCanvas();
        }
        return;
      }
      if (!state.isDrawing || !state.lastPt) return;
      const pt = getCanvasCoords(ev);
      paintStroke(state.lastPt, pt);
      state.lastPt = pt;
    });

    const endPointer = (ev) => {
      if (state.panState) {
        const ps = state.panState;
        state.panState = null;
        stage.classList.remove("is-panning");
        if (ps.dragging) {
          markDirty();
        } else if (ev && ev.type === "pointerup" && isGridView()) {
          // Short click (< 5px drag) selects/deselects tile for single-piece print
          const pt = getCanvasCoords(ev);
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
      }
      state.isDrawing = false;
      state.isComparingDrag = false;
      state.lastPt = null;
    };
    display.addEventListener("pointerup", endPointer);
    display.addEventListener("pointercancel", endPointer);

    // Smooth mouse-wheel zoom over the mural canvas
    display.addEventListener(
      "wheel",
      (ev) => {
        if (!state.workOutlineCanvas || !isGridView()) return;
        ev.preventDefault();
        const step = ev.deltaY < 0 ? 5 : -5;
        adjustImageZoom(step);
      },
      { passive: false }
    );
  }

  // Pick optimal A4 orientation automatically to best match uploaded image aspect ratio
  function autoPickOrientation(iw, ih) {
    const imgAspect = iw / Math.max(1, ih);
    const pAspect = MuralPrinter.computeMuralMetrics({ ...state.settings, orientation: "portrait" }).aspect;
    const lAspect = MuralPrinter.computeMuralMetrics({ ...state.settings, orientation: "landscape" }).aspect;
    const pDiff = Math.abs(Math.log(imgAspect / pAspect));
    const lDiff = Math.abs(Math.log(imgAspect / lAspect));
    return lDiff < pDiff ? "landscape" : "portrait";
  }

  function loadImageFromElement(imgEl, suggestedTitle) {
    state.rawImage = imgEl;
    state.activeDesignId = null;
    state.settings.rotation = 0;
    state.settings.flipH = false;
    state.settings.preset = "auto";
    state.settings.sourceType = "auto";
    state.settings.fineDetail = 0;
    state.settings.cleanLevel = 0;
    state.settings.imgScale = 100;
    state.settings.imgOffsetX = 0;
    state.settings.imgOffsetY = 0;
    state.selectedTile = null;

    const iw = imgEl.naturalWidth || imgEl.width;
    const ih = imgEl.naturalHeight || imgEl.height;
    state.settings.orientation = autoPickOrientation(iw, ih);

    if (suggestedTitle) {
      $("design-title").value = suggestedTitle.replace(/\.[^.]+$/, "").slice(0, 60);
    }

    syncSettingsToInputs();
    rebuildSourceAndOutline(false);
    markDirty();
    showToast(
      state.lastAnalysis
        ? t(`${state.lastAnalysis.label} · 도안을 깔끔하게 추출했어요.`, `${state.lastAnalysis.label} · Outline extracted cleanly.`)
        : t("테두리선 도안을 추출했습니다.", "Outline extracted."),
      "ok"
    );
  }

  function handleFile(file) {
    if (!file || !file.type.startsWith("image/")) {
      showToast(t("이미지 파일(PNG, JPG, WebP 등)만 불러올 수 있습니다.", "Please choose an image file (PNG, JPG, WebP)."), "err");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => loadImageFromElement(img, file.name);
      img.onerror = () => showToast(t("이미지를 읽지 못했습니다. 다른 파일로 시도해 주세요.", "Could not read this image. Please try another file."), "err");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function loadSample(key, title) {
    const canvas = OutlineEngine.createSampleCanvas(key, 1120, 840);
    loadImageFromElement(canvas, title);
  }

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
    let outlineImage = canvasToFittedDataUrl(state.workOutlineCanvas, 1280, "image/png");
    if (outlineImage.length > 680_000) {
      outlineImage = canvasToFittedDataUrl(state.workOutlineCanvas, 1080, "image/jpeg", 0.9);
    }
    const thumbImage = canvasToFittedDataUrl(state.workOutlineCanvas, 320, "image/jpeg", 0.78);
    return { sourceImage, outlineImage, thumbImage };
  }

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
      list.innerHTML = `<div class="archive-empty">${t(
        "아직 저장된 도안이 없습니다.<br>이미지를 변환한 뒤 상단의 <b>도안 저장</b> 버튼을 눌러 보관해 보세요.",
        "No saved murals yet.<br>Upload an image and click <b>Save Mural</b> at the top to keep it here."
      )}</div>`;
      return;
    }

    list.innerHTML = state.designs
      .map(
        (d) => `
      <article class="design-item ${d.id === state.activeDesignId ? "current" : ""}" data-id="${esc(d.id)}">
        <img class="design-thumb" src="${esc(d.thumbImage)}" alt="${esc(d.title)} ${t("미리보기", "preview")}">
        <div class="design-info">
          <h3 class="design-item-title" title="${esc(d.title)}">${esc(d.title)}</h3>
          <div class="design-item-meta">${d.rows}×${d.cols} (${d.rows * d.cols}${t("조각", " pcs")}) · ${esc(formatDate(d.updatedAt))}</div>
          <div class="design-item-actions">
            <button class="btn btn-sm btn-pri" type="button" data-action="load" data-id="${esc(d.id)}">${t("불러오기", "Open")}</button>
            <button class="btn btn-sm btn-danger" type="button" data-action="delete" data-id="${esc(d.id)}">${t("삭제", "Delete")}</button>
          </div>
        </div>
      </article>`
      )
      .join("");
  }

  async function saveCurrentDesign(forceNew) {
    if (!state.sourceCanvas || !state.workOutlineCanvas) {
      showToast(t("먼저 이미지를 불러와 도안을 만들어 주세요.", "Please upload an image first."), "err");
      return;
    }
    if (!state.user) {
      $("login-modal").hidden = false;
      return;
    }

    const title = ($("design-title").value || "").trim() || t("새 협동화 도안", "New Class Mural");
    $("design-title").value = title;

    const saveBtns = [$("btn-save-top"), $("btn-save-current"), $("btn-save-as-new")];
    saveBtns.forEach((b) => (b.disabled = true));
    $("save-badge").textContent = t("저장 중...", "Saving...");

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
      showToast(
        isUpdate
          ? t("도안 변경 사항을 저장했습니다.", "Saved mural changes.")
          : t("내 도안 보관함에 저장했습니다.", "Saved to your mural library."),
        "ok"
      );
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
      showToast(t("저장된 도안을 불러오는 중...", "Loading saved mural..."));
      const data = await apiFetch(`/api/designs/${id}`);
      const d = data.design;

      const [srcImg, outlineImg] = await Promise.all([
        loadImagePromise(d.sourceImage),
        loadImagePromise(d.outlineImage),
      ]);

      state.rawImage = srcImg;
      state.settings = {
        ...DEFAULT_SETTINGS,
        ...(d.settings || {}),
        rows: d.rows,
        cols: d.cols,
        rotation: 0,
        flipH: false,
      };
      if (!["auto", "simple", "detail"].includes(state.settings.preset)) {
        state.settings.preset = "auto";
      }
      state.activeDesignId = d.id;
      state.dirty = false;
      state.selectedTile = null;
      $("design-title").value = d.title;

      syncSettingsToInputs();
      state.sourceCanvas = OutlineEngine.prepareSourceCanvas(srcImg, 0, false, 1250);
      state.baseOutlineCanvas = document.createElement("canvas");
      const res = OutlineEngine.extractOutline(state.sourceCanvas, state.baseOutlineCanvas, state.settings);
      state.lastAnalysis = res.analysis || null;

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
      switchTab("studio");
      showToast(t(`'${d.title}' 도안을 불러왔습니다.`, `Loaded '${d.title}'.`), "ok");
    } catch (err) {
      showToast(err.message, "err");
    }
  }

  async function deleteSavedDesign(id) {
    const target = state.designs.find((d) => d.id === id);
    const label = target ? target.title : t("이 도안", "this mural");
    if (!confirm(t(`'${label}'을 삭제할까요? 삭제 후에는 되돌릴 수 없습니다.`, `Delete '${label}'? This cannot be undone.`))) {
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
      showToast(t("도안을 삭제했습니다.", "Deleted mural."));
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
    const footer = $("panel-footer");
    if (footer) footer.hidden = tabName !== "studio";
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
    document.querySelectorAll(".panel-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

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

    document.querySelectorAll(".sample-btn").forEach((btn) => {
      btn.addEventListener("click", () => loadSample(btn.dataset.sample, btn.dataset.title));
    });

    document.querySelectorAll(".stage-toolbar .segmented button").forEach((btn) => {
      btn.addEventListener("click", () => setViewMode(btn.dataset.view));
    });

    $("compare-split").addEventListener("input", (e) => {
      state.compareSplit = Number(e.target.value);
      renderDisplayCanvas();
    });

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
      showToast(t("수동 보정을 초기화했습니다.", "Cleared manual touch-up edits."));
    });

    $("opt-zoom").addEventListener("input", (e) => {
      if (!state.workOutlineCanvas) return;
      if (!isGridView()) setViewMode("grid");
      state.settings.imgScale = Math.max(40, Math.min(250, Number(e.target.value) || 100));
      updateZoomUI();
      renderDisplayCanvas();
      markDirty();
    });
    $("btn-zoom-reset").addEventListener("click", () => resetImageTransform(false));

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

    $("btn-board-mode").addEventListener("click", openBoardMode);

    // One-click style presets (auto / simple / detail)
    document.querySelectorAll("#preset-style-grid .style-card").forEach((card) => {
      card.addEventListener("click", () => {
        state.settings.preset = card.dataset.preset;
        state.settings.fineDetail = 0;
        state.settings.cleanLevel = 0;
        syncSettingsToInputs();
        scheduleReextract();
      });
    });

    // Image type override (auto / illustration / photo)
    document.querySelectorAll("#source-type-group button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.sourceType = btn.dataset.sourceType;
        syncSettingsToInputs();
        scheduleReextract();
      });
    });

    // 3-step line thickness buttons
    document.querySelectorAll("#thickness-group button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.thickness = Number(btn.dataset.thickness);
        syncSettingsToInputs();
        scheduleReextract();
      });
    });

    // Collapsed optional advanced sliders
    $("opt-fine-detail").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      state.settings.fineDetail = v;
      $("val-fine-detail").textContent = formatFineDetail(v);
      syncRangeFill(e.target);
      scheduleReextract();
    });

    $("opt-clean-level").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      state.settings.cleanLevel = v;
      $("val-clean-level").textContent = formatCleanLevel(v);
      syncRangeFill(e.target);
      scheduleReextract();
    });

    $("opt-darkness").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      state.settings.lineDarkness = v;
      $("val-darkness").textContent = `${v}%`;
      syncRangeFill(e.target);
      scheduleReextract();
    });

    $("opt-color-hint").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      state.settings.colorHint = v;
      $("val-color-hint").textContent = `${v}%`;
      syncRangeFill(e.target);
      renderDisplayCanvas();
      markDirty();
    });

    $("opt-invert").addEventListener("change", (e) => {
      state.settings.invert = e.target.checked;
      scheduleReextract();
    });

    $("btn-reset-outline").addEventListener("click", () => {
      Object.assign(state.settings, {
        preset: "auto",
        sourceType: "auto",
        thickness: 0,
        fineDetail: 0,
        cleanLevel: 0,
        lineDarkness: 96,
        colorHint: 0,
        invert: false,
      });
      syncSettingsToInputs();
      scheduleReextract();
      showToast(t("자동 기본값으로 되돌렸습니다.", "Reset to auto defaults."));
    });

    // Grid presets & compact row/col inputs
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

    document.querySelectorAll("#orient-group button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.settings.orientation = btn.dataset.orient;
        syncSettingsToInputs();
        renderDisplayCanvas();
        markDirty();
      });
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
      syncRangeFill(e.target);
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
    $("opt-color-guide").addEventListener("change", (e) => {
      state.settings.colorGuide = e.target.checked;
      markDirty();
    });

    $("design-title").addEventListener("input", markDirty);

    // Export mode toggle (도안 출력 vs 원본 컬러 출력)
    document.querySelectorAll("#export-mode-group button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.exportMode = btn.dataset.exportMode === "color" ? "color" : "outline";
        updateExportModeUI();
      });
    });

    // Print & download
    const getPrintOpts = () => ({
      ...state.settings,
      title: ($("design-title").value || "").trim() || t("협동화 도안", "Class Mural"),
    });

    const runPrintAll = async () => {
      if (!state.workOutlineCanvas) return;
      const isColor = state.exportMode === "color";
      showToast(
        isColor
          ? t("원본 컬러 분할 A4 페이지를 준비하고 있습니다...", "Preparing split color A4 pages...")
          : t("인쇄용 A4 페이지를 준비하고 있습니다...", "Preparing printable A4 outline pages...")
      );
      await MuralPrinter.printMural(state.workOutlineCanvas, state.sourceCanvas, getPrintOpts(), null, state.exportMode);
    };
    $("btn-print-top").addEventListener("click", runPrintAll);
    $("btn-print-all").addEventListener("click", runPrintAll);

    $("btn-print-tile").addEventListener("click", async () => {
      if (!state.workOutlineCanvas || !state.selectedTile) return;
      const tileMode = state.viewMode === "source-grid" ? "color" : "outline";
      showToast(
        tileMode === "color"
          ? t("선택한 컬러 조각을 인쇄 준비 중입니다...", "Preparing selected color tile for printing...")
          : t("선택한 조각을 인쇄 준비 중입니다...", "Preparing selected tile for printing...")
      );
      await MuralPrinter.printMural(state.workOutlineCanvas, state.sourceCanvas, getPrintOpts(), state.selectedTile, tileMode);
    });

    $("btn-dl-tile").addEventListener("click", async () => {
      if (!state.workOutlineCanvas || !state.selectedTile) return;
      const tileMode = state.viewMode === "source-grid" ? "color" : "outline";
      await MuralPrinter.downloadSingleTilePng(
        state.workOutlineCanvas,
        state.sourceCanvas,
        getPrintOpts(),
        state.selectedTile.r,
        state.selectedTile.c,
        tileMode
      );
      showToast(
        tileMode === "color"
          ? t("선택 조각 원본 컬러 PNG를 다운로드했습니다.", "Downloaded selected color tile PNG.")
          : t("선택 조각 PNG를 다운로드했습니다.", "Downloaded selected tile PNG."),
        "ok"
      );
    });

    $("btn-clear-tile").addEventListener("click", () => {
      state.selectedTile = null;
      updateSelectedTileUI();
      renderDisplayCanvas();
    });

    $("btn-download-zip").addEventListener("click", async () => {
      if (!state.workOutlineCanvas) return;
      const btn = $("btn-download-zip");
      const isColor = state.exportMode === "color";
      btn.disabled = true;
      showToast(
        isColor
          ? t("원본 컬러 조각 ZIP 파일을 생성하고 있습니다...", "Building color tiles ZIP archive...")
          : t("전체 조각 ZIP 파일을 생성하고 있습니다...", "Building outline tiles ZIP archive...")
      );
      try {
        await MuralPrinter.downloadAllPiecesZip(state.workOutlineCanvas, state.sourceCanvas, getPrintOpts(), state.exportMode);
        showToast(
          isColor
            ? t("원본 컬러 조각 ZIP 다운로드를 시작했습니다.", "Started downloading color tiles ZIP.")
            : t("전체 조각 ZIP 파일 다운로드를 시작했습니다.", "Started downloading outline tiles ZIP."),
          "ok"
        );
      } finally {
        btn.disabled = false;
      }
    });

    $("btn-download-outline").addEventListener("click", async () => {
      if (!state.workOutlineCanvas) return;
      if (state.exportMode === "color") {
        showToast(
          t(
            "A4 1장에 4조각씩 잘라 쓰는 미니 컬러 참고카드를 준비하고 있습니다...",
            "Preparing 4-per-page mini color reference cards..."
          )
        );
        await MuralPrinter.printColorReferenceCards(state.sourceCanvas, getPrintOpts());
      } else {
        await MuralPrinter.downloadFullOutlinePng(state.workOutlineCanvas, getPrintOpts());
        showToast(t("전체 테두리선 PNG를 다운로드했습니다.", "Downloaded full outline PNG."), "ok");
      }
    });

    // Classroom Full-Screen Board Overlay controls
    document.querySelectorAll("#board-mode-group button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.boardMode = btn.dataset.boardMode === "outline" ? "outline" : "color";
        updateBoardUI();
        renderBoardCanvas();
      });
    });

    $("btn-board-labels").addEventListener("click", () => {
      state.boardShowLabels = !state.boardShowLabels;
      updateBoardUI();
      renderBoardCanvas();
    });

    $("btn-board-back").addEventListener("click", () => {
      state.boardZoomTile = null;
      updateBoardUI();
      renderBoardCanvas();
    });

    $("btn-board-fs").addEventListener("click", async () => {
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen();
        } else {
          await $("board-overlay").requestFullscreen();
        }
      } catch {}
      updateBoardUI();
      requestAnimationFrame(renderBoardCanvas);
    });

    document.addEventListener("fullscreenchange", () => {
      if (state.boardOpen) {
        updateBoardUI();
        requestAnimationFrame(renderBoardCanvas);
      }
    });

    $("btn-board-close").addEventListener("click", closeBoardMode);

    $("board-canvas").addEventListener("click", (ev) => {
      if (!state.boardOpen || !state.sourceCanvas) return;
      if (state.boardZoomTile) {
        state.boardZoomTile = null;
      } else {
        const rect = $("board-canvas").getBoundingClientRect();
        const nx = (ev.clientX - rect.left) / Math.max(1, rect.width);
        const ny = (ev.clientY - rect.top) / Math.max(1, rect.height);
        const m = MuralPrinter.computeMuralMetrics(state.settings);
        const c = Math.max(0, Math.min(m.cols - 1, Math.floor(nx * m.cols)));
        const r = Math.max(0, Math.min(m.rows - 1, Math.floor(ny * m.rows)));
        state.boardZoomTile = { r, c };
      }
      updateBoardUI();
      renderBoardCanvas();
    });

    window.addEventListener("keydown", (ev) => {
      if (!state.boardOpen) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        if (state.boardZoomTile) {
          state.boardZoomTile = null;
          updateBoardUI();
          renderBoardCanvas();
        } else {
          closeBoardMode();
        }
      } else if (state.boardZoomTile && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(ev.key)) {
        ev.preventDefault();
        const m = MuralPrinter.computeMuralMetrics(state.settings);
        let { r, c } = state.boardZoomTile;
        if (ev.key === "ArrowLeft") c = Math.max(0, c - 1);
        else if (ev.key === "ArrowRight") c = Math.min(m.cols - 1, c + 1);
        else if (ev.key === "ArrowUp") r = Math.max(0, r - 1);
        else if (ev.key === "ArrowDown") r = Math.min(m.rows - 1, r + 1);
        state.boardZoomTile = { r, c };
        updateBoardUI();
        renderBoardCanvas();
      }
    });

    // Save & Archive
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

    $("login-modal-close").addEventListener("click", () => ($("login-modal").hidden = true));
    $("login-modal").addEventListener("click", (e) => {
      if (e.target === $("login-modal")) $("login-modal").hidden = true;
    });

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        renderDisplayCanvas();
        if (state.boardOpen) renderBoardCanvas();
      }, 120);
    });

    bindCanvasEvents();
  }

  renderSampleThumbnails();
  syncSettingsToInputs();
  updateExportModeUI();
  updateControlsEnabled();
  bindEvents();
  initAuth();
})();
