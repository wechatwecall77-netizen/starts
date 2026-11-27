(() => {
  const RING_CIRCUMFERENCE = 2 * Math.PI * 64; // 402.12

  const state = {
    mode: "video", // "video" | "audio"
    videoInfo: null,
    duration: 0,
    trimEnabled: false,
    trimStart: 0,
    trimEnd: 0,
    tempTrimStart: 0,
    tempTrimEnd: 0,
    activeJobId: null,
    pollTimer: null,
  };

  // DOM Elements
  const urlInput = document.getElementById("urlInput");
  const clearUrlBtn = document.getElementById("clearUrlBtn");
  const pasteBtn = document.getElementById("pasteBtn");
  const fetchBtn = document.getElementById("fetchBtn");
  const openOutputFolderBtn = document.getElementById("openOutputFolderBtn");

  const videoStatusBadge = document.getElementById("videoStatusBadge");
  const videoThumb = document.getElementById("videoThumb");
  const thumbPlaceholder = document.getElementById("thumbPlaceholder");
  const durationBadge = document.getElementById("durationBadge");
  const videoTitle = document.getElementById("videoTitle");
  const videoChannel = document.getElementById("videoChannel");
  const metaPills = document.getElementById("metaPills");
  const trimSummaryText = document.getElementById("trimSummaryText");
  const openTrimModalBtn = document.getElementById("openTrimModalBtn");

  const modeVideoBtn = document.getElementById("modeVideoBtn");
  const modeAudioBtn = document.getElementById("modeAudioBtn");
  const videoOptionsGroup = document.getElementById("videoOptionsGroup");
  const audioOptionsGroup = document.getElementById("audioOptionsGroup");
  const videoFormatSelect = document.getElementById("videoFormatSelect");
  const resolutionSelect = document.getElementById("resolutionSelect");
  const mp3QualitySelect = document.getElementById("mp3QualitySelect");
  const outputDirInput = document.getElementById("outputDirInput");
  const browseOpenBtn = document.getElementById("browseOpenBtn");
  const downloadBtn = document.getElementById("downloadBtn");

  const progressRingCircle = document.getElementById("progressRingCircle");
  const progressPercent = document.getElementById("progressPercent");
  const progressSpeed = document.getElementById("progressSpeed");
  const progressEta = document.getElementById("progressEta");
  const progressStage = document.getElementById("progressStage");

  const vaultList = document.getElementById("vaultList");
  const refreshVaultBtn = document.getElementById("refreshVaultBtn");

  // Trim Modal Elements
  const trimModalBackdrop = document.getElementById("trimModalBackdrop");
  const closeTrimModalBtn = document.getElementById("closeTrimModalBtn");
  const trimThumb = document.getElementById("trimThumb");
  const trimVideoTitle = document.getElementById("trimVideoTitle");
  const trimTotalDuration = document.getElementById("trimTotalDuration");
  const trimClipDuration = document.getElementById("trimClipDuration");
  const trimPercentRange = document.getElementById("trimPercentRange");
  const rangeSlider = document.getElementById("rangeSlider");
  const rangeTrackActive = document.getElementById("rangeTrackActive");
  const handleStart = document.getElementById("handleStart");
  const handleEnd = document.getElementById("handleEnd");
  const tooltipStart = document.getElementById("tooltipStart");
  const tooltipEnd = document.getElementById("tooltipEnd");
  const tickEnd = document.getElementById("tickEnd");
  const startTimeInput = document.getElementById("startTimeInput");
  const endTimeInput = document.getElementById("endTimeInput");
  const resetTrimBtn = document.getElementById("resetTrimBtn");
  const enableTrimCheckbox = document.getElementById("enableTrimCheckbox");
  const applyTrimBtn = document.getElementById("applyTrimBtn");
  const toastContainer = document.getElementById("toastContainer");

  // Helpers
  function showToast(message, isError = false) {
    const el = document.createElement("div");
    el.className = `toast ${isError ? "error" : ""}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    setTimeout(() => el.remove(), isError ? 7500 : 3800);
  }

  function formatTime(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function parseTime(str) {
    const parts = str.trim().split(":").map(Number);
    if (parts.some((n) => Number.isNaN(n) || n < 0)) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 1) return parts[0];
    return null;
  }

  function setProgress(pct, stage, speed = "", eta = "") {
    const clamped = Math.max(0, Math.min(100, pct));
    const offset = RING_CIRCUMFERENCE * (1 - clamped / 100);
    progressRingCircle.style.strokeDashoffset = offset.toFixed(2);
    progressPercent.textContent = `${Math.round(clamped)}%`;
    progressStage.textContent = stage;
    progressSpeed.textContent = speed || (clamped === 100 ? "Done" : "Working");
    progressEta.textContent = eta ? `ETA ${eta}` : "--:--";
  }

  // URL Input & Paste
  urlInput.addEventListener("input", () => {
    clearUrlBtn.classList.toggle("hidden", !urlInput.value.trim());
  });

  clearUrlBtn.addEventListener("click", () => {
    urlInput.value = "";
    clearUrlBtn.classList.add("hidden");
    urlInput.focus();
  });

  urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      fetchVideoInfo();
    }
  });

  urlInput.addEventListener("paste", () => {
    setTimeout(() => {
      if (urlInput.value.trim()) fetchVideoInfo();
    }, 60);
  });

  pasteBtn.addEventListener("click", async () => {
    let text = "";
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        text = await navigator.clipboard.readText();
      }
    } catch (_) {
      // Fallback to Python pyperclip
    }

    if (!text) {
      try {
        const res = await fetch("/api/clipboard");
        const data = await res.json();
        if (data.ok) text = data.text;
      } catch (_) {}
    }

    if (text && text.trim()) {
      urlInput.value = text.trim();
      clearUrlBtn.classList.remove("hidden");
      fetchVideoInfo();
    } else {
      showToast("Clipboard is empty or inaccessible.", true);
    }
  });

  fetchBtn.addEventListener("click", fetchVideoInfo);

  async function fetchVideoInfo() {
    const url = urlInput.value.trim();
    if (!url) {
      showToast("Paste a YouTube link first.", true);
      return;
    }

    videoStatusBadge.className = "status-chip status-loading";
    videoStatusBadge.textContent = "Inspecting...";
    downloadBtn.disabled = true;
    openTrimModalBtn.disabled = true;

    try {
      const res = await fetch("/api/info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (!data.ok) {
        throw new Error(data.error || "Failed to fetch video info");
      }

      state.videoInfo = data;
      state.duration = Math.max(1, Math.round(data.duration || 0));
      state.trimEnabled = false;
      state.trimStart = 0;
      state.trimEnd = state.duration;

      // Update Hero Card
      if (data.thumbnail) {
        videoThumb.src = data.thumbnail;
        videoThumb.classList.remove("hidden");
        thumbPlaceholder.classList.add("hidden");
      }
      durationBadge.textContent = data.duration_str;
      durationBadge.classList.remove("hidden");

      videoTitle.textContent = data.title;
      const views = data.view_count ? ` · ${Number(data.view_count).toLocaleString()} views` : "";
      videoChannel.textContent = `${data.uploader}${views}`;

      // Mark available native resolutions
      const avail = new Set(data.available_heights || []);
      Array.from(resolutionSelect.options).forEach((opt) => {
        const base = opt.textContent.replace(" ✓", "");
        if (opt.value !== "best" && avail.has(Number(opt.value))) {
          opt.textContent = `${base} ✓`;
        } else {
          opt.textContent = base;
        }
      });

      metaPills.innerHTML = "";
      const topHeights = (data.available_heights || []).slice(0, 4);
      if (topHeights.length) {
        topHeights.forEach((h) => {
          const span = document.createElement("span");
          span.className = "meta-pill";
          span.textContent = h >= 2160 ? "4K 2160p" : `${h}p`;
          metaPills.appendChild(span);
        });
      }

      updateTrimSummaryUI();
      videoStatusBadge.className = "status-chip status-ready";
      videoStatusBadge.textContent = "Ready";
      downloadBtn.disabled = false;
      openTrimModalBtn.disabled = state.duration <= 1;
      showToast("Video loaded! Ready to download or trim.");
    } catch (err) {
      videoStatusBadge.className = "status-chip status-idle";
      videoStatusBadge.textContent = "Error";
      showToast(err.message, true);
    }
  }

  function updateTrimSummaryUI() {
    if (!state.videoInfo) {
      trimSummaryText.textContent = "Full Video";
      return;
    }
    if (state.trimEnabled && (state.trimStart > 0 || state.trimEnd < state.duration)) {
      const clipLen = Math.max(1, state.trimEnd - state.trimStart);
      trimSummaryText.textContent = `${formatTime(state.trimStart)} → ${formatTime(state.trimEnd)} (${formatTime(clipLen)})`;
      trimSummaryText.classList.add("accent-text");
    } else {
      trimSummaryText.textContent = `Full Video (${formatTime(state.duration)})`;
      trimSummaryText.classList.remove("accent-text");
    }
  }

  // Mode Switch (Video vs MP3)
  modeVideoBtn.addEventListener("click", () => setMode("video"));
  modeAudioBtn.addEventListener("click", () => setMode("audio"));

  function setMode(mode) {
    state.mode = mode;
    modeVideoBtn.classList.toggle("active", mode === "video");
    modeAudioBtn.classList.toggle("active", mode === "audio");
    videoOptionsGroup.classList.toggle("hidden", mode !== "video");
    audioOptionsGroup.classList.toggle("hidden", mode !== "audio");
  }

  // EXTRA TRIM WINDOW LOGIC
  openTrimModalBtn.addEventListener("click", openTrimModal);
  closeTrimModalBtn.addEventListener("click", closeTrimModal);
  trimModalBackdrop.addEventListener("click", (e) => {
    if (e.target === trimModalBackdrop) closeTrimModal();
  });

  function openTrimModal() {
    if (!state.videoInfo) return;
    state.tempTrimStart = state.trimStart;
    state.tempTrimEnd = state.trimEnd || state.duration;
    enableTrimCheckbox.checked = state.trimEnabled || true;

    trimThumb.src = state.videoInfo.thumbnail || "";
    trimVideoTitle.textContent = state.videoInfo.title;
    trimTotalDuration.textContent = formatTime(state.duration);
    tickEnd.textContent = formatTime(state.duration);

    renderSlider();
    trimModalBackdrop.classList.remove("hidden");
    trimModalBackdrop.setAttribute("aria-hidden", "false");
  }

  function closeTrimModal() {
    trimModalBackdrop.classList.add("hidden");
    trimModalBackdrop.setAttribute("aria-hidden", "true");
  }

  function renderSlider() {
    const total = Math.max(1, state.duration);
    const startPct = (state.tempTrimStart / total) * 100;
    const endPct = (state.tempTrimEnd / total) * 100;

    handleStart.style.left = `${startPct}%`;
    handleEnd.style.left = `${endPct}%`;
    rangeTrackActive.style.left = `${startPct}%`;
    rangeTrackActive.style.width = `${Math.max(0, endPct - startPct)}%`;

    tooltipStart.textContent = formatTime(state.tempTrimStart);
    tooltipEnd.textContent = formatTime(state.tempTrimEnd);
    startTimeInput.value = formatTime(state.tempTrimStart);
    endTimeInput.value = formatTime(state.tempTrimEnd);

    const clip = Math.max(0, state.tempTrimEnd - state.tempTrimStart);
    trimClipDuration.textContent = formatTime(clip);
    trimPercentRange.textContent = `${Math.round(startPct)}% – ${Math.round(endPct)}%`;
  }

  // Smooth pointer dragging for Start, End, and Middle Track
  let dragMode = null; // "start" | "end" | "range"
  let dragOriginX = 0;
  let dragOriginStart = 0;
  let dragOriginEnd = 0;

  function beginDrag(mode, e) {
    e.preventDefault();
    dragMode = mode;
    dragOriginX = e.clientX;
    dragOriginStart = state.tempTrimStart;
    dragOriginEnd = state.tempTrimEnd;
    if (mode === "start") handleStart.classList.add("dragging");
    if (mode === "end") handleEnd.classList.add("dragging");
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endDrag);
  }

  function onPointerMove(e) {
    if (!dragMode) return;
    const rect = rangeSlider.getBoundingClientRect();
    const total = Math.max(1, state.duration);

    if (dragMode === "range") {
      const dx = e.clientX - dragOriginX;
      const deltaSec = Math.round((dx / rect.width) * total);
      const span = dragOriginEnd - dragOriginStart;
      let newStart = Math.max(0, Math.min(total - span, dragOriginStart + deltaSec));
      state.tempTrimStart = newStart;
      state.tempTrimEnd = newStart + span;
    } else {
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const sec = Math.round(ratio * total);
      if (dragMode === "start") {
        state.tempTrimStart = Math.min(sec, state.tempTrimEnd - 1);
      } else {
        state.tempTrimEnd = Math.max(sec, state.tempTrimStart + 1);
      }
    }
    renderSlider();
  }

  function endDrag() {
    dragMode = null;
    handleStart.classList.remove("dragging");
    handleEnd.classList.remove("dragging");
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", endDrag);
  }

  handleStart.addEventListener("pointerdown", (e) => beginDrag("start", e));
  handleEnd.addEventListener("pointerdown", (e) => beginDrag("end", e));
  rangeTrackActive.addEventListener("pointerdown", (e) => beginDrag("range", e));

  // Direct time input edits
  startTimeInput.addEventListener("change", () => {
    const val = parseTime(startTimeInput.value);
    if (val !== null) {
      state.tempTrimStart = Math.max(0, Math.min(val, state.tempTrimEnd - 1));
    }
    renderSlider();
  });

  endTimeInput.addEventListener("change", () => {
    const val = parseTime(endTimeInput.value);
    if (val !== null) {
      state.tempTrimEnd = Math.min(state.duration, Math.max(val, state.tempTrimStart + 1));
    }
    renderSlider();
  });

  // Nudge buttons (-5s, -1s, +1s, +5s)
  document.querySelectorAll(".nudge-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.target;
      const delta = Number(btn.dataset.delta);
      if (target === "start") {
        state.tempTrimStart = Math.max(0, Math.min(state.tempTrimStart + delta, state.tempTrimEnd - 1));
      } else {
        state.tempTrimEnd = Math.min(state.duration, Math.max(state.tempTrimEnd + delta, state.tempTrimStart + 1));
      }
      renderSlider();
    });
  });

  resetTrimBtn.addEventListener("click", () => {
    state.tempTrimStart = 0;
    state.tempTrimEnd = state.duration;
    enableTrimCheckbox.checked = false;
    renderSlider();
  });

  applyTrimBtn.addEventListener("click", () => {
    state.trimStart = state.tempTrimStart;
    state.trimEnd = state.tempTrimEnd;
    state.trimEnabled = enableTrimCheckbox.checked && (state.trimStart > 0 || state.trimEnd < state.duration);
    updateTrimSummaryUI();
    closeTrimModal();
    showToast(
      state.trimEnabled
        ? `Trim applied: ${formatTime(state.trimStart)} → ${formatTime(state.trimEnd)}`
        : "Full video selected."
    );
  });

  // Download Trigger & Polling
  downloadBtn.addEventListener("click", startDownload);

  async function startDownload() {
    const url = (state.videoInfo?.webpage_url || urlInput.value).trim();
    if (!url) {
      showToast("Paste a YouTube link first.", true);
      return;
    }

    downloadBtn.disabled = true;
    setProgress(2, "Starting download...", "Connecting");

    const payload = {
      url,
      mode: state.mode,
      video_format: videoFormatSelect.value,
      resolution: resolutionSelect.value,
      mp3_quality: mp3QualitySelect.value,
      trim_enabled: state.trimEnabled,
      trim_start: state.trimStart,
      trim_end: state.trimEnd,
      output_dir: outputDirInput.value.trim(),
    };

    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Failed to queue download");

      state.activeJobId = data.job_id;
      if (state.pollTimer) clearInterval(state.pollTimer);
      state.pollTimer = setInterval(() => pollJob(data.job_id), 350);
    } catch (err) {
      downloadBtn.disabled = false;
      setProgress(0, "Ready to download", "Idle");
      showToast(err.message, true);
    }
  }

  async function pollJob(jobId) {
    try {
      const res = await fetch(`/api/status/${jobId}`);
      if (res.status === 404) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        downloadBtn.disabled = false;
        setProgress(0, "Server restarted (try Fast Remux MP4 or 720p)", "Stopped");
        showToast("Server restarted — try MP4 Fast Remux or lower resolution on free tier.", true);
        return;
      }
      const data = await res.json();
      if (!data.ok) return;

      const job = data.job;
      setProgress(job.progress || 0, job.stage || "Working...", job.speed || "", job.eta || "");

      if (job.status === "completed") {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        downloadBtn.disabled = false;
        showToast(`Saved: ${job.file_name || "Download complete!"}`);
        if (job.file_name) {
          const folder = encodeURIComponent(outputDirInput.value.trim());
          const a = document.createElement("a");
          a.href = `/api/download-file/${encodeURIComponent(job.file_name)}?folder=${folder}`;
          a.download = job.file_name;
          document.body.appendChild(a);
          a.click();
          a.remove();
        }
        loadVaultFiles();
      } else if (job.status === "error") {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        downloadBtn.disabled = false;
        setProgress(0, job.error || "Download failed.", "Error");
        showToast(job.error || "Download failed.", true);
      }
    } catch (_) {}
  }

  // Vault / Recent Files
  async function loadVaultFiles() {
    const folder = encodeURIComponent(outputDirInput.value.trim());
    try {
      const res = await fetch(`/api/files?folder=${folder}`);
      const data = await res.json();
      if (!data.ok) return;

      const files = data.files || [];
      if (!files.length) {
        vaultList.innerHTML = `<div class="vault-empty">No downloaded files yet in this folder.</div>`;
        return;
      }

      vaultList.innerHTML = "";
      files.forEach((f) => {
        const row = document.createElement("div");
        row.className = "vault-item";
        const dlHref = `/api/download-file/${encodeURIComponent(f.name)}?folder=${folder}`;
        row.innerHTML = `
          <div class="vault-item-left">
            <span class="ext-badge">${f.ext}</span>
            <div style="min-width:0">
              <div class="vault-name" title="${f.name}">${f.name}</div>
              <div class="vault-size">${f.size_mb} MB</div>
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <a class="btn-ghost-sm" style="text-decoration:none" href="${dlHref}" download="${f.name}">Save</a>
            <button class="btn-ghost-sm reveal-btn">Reveal</button>
          </div>
        `;
        row.querySelector(".reveal-btn").addEventListener("click", () => revealInExplorer(f.path));
        vaultList.appendChild(row);
      });
    } catch (_) {}
  }

  async function revealInExplorer(filePath = null) {
    await fetch("/api/open-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: filePath,
        folder: outputDirInput.value.trim(),
      }),
    });
  }

  refreshVaultBtn.addEventListener("click", loadVaultFiles);
  browseOpenBtn.addEventListener("click", () => revealInExplorer(null));
  openOutputFolderBtn.addEventListener("click", () => revealInExplorer(null));

  // Initial load
  loadVaultFiles();
})();
