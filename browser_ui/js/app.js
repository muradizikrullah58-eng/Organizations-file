/* Smart Media Archive Manager — Frontend SPA connected directly to live FastAPI backend */

const STATE = {
  view: "dashboard",
  lang: localStorage.getItem("smam_lang") || "fa",
  drives: [],
  mediaTypes: [],
  scanTimer: null,
  lastOrganizerPreview: null,
  logTab: "activity",
  toolTab: "autopilot",
  tgChannels: [],
  folders: [],
  selectedFolders: [],
  folderRules: {},
  nativePickerAvailable: false,
  platform: "linux",
  pendingThisPcTarget: null,
};

function t(key) {
  return window.SMAM_I18N ? window.SMAM_I18N.t(STATE.lang, key) : key;
}

function getScanStatusBadge(status) {
  const map = {
    never_scanned: [t("status_never_scanned"), "badge"],
    scanning: [t("status_scanning"), "badge badge-info"],
    paused: [t("status_paused"), "badge badge-warn"],
    completed: [t("status_completed"), "badge badge-ok"],
    failed: [t("status_failed"), "badge badge-danger"],
    cancelled: [t("status_cancelled"), "badge badge-warn"],
  };
  return map[status] || [status, "badge"];
}

function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i >= 3 ? 2 : 1)} ${units[i]}`;
}

function fmtDate(iso) {
  if (!iso) return "—";
  try {
    const loc = window.SMAM_I18N ? window.SMAM_I18N.getLangMeta(STATE.lang).locale : "fa-IR";
    return new Date(iso).toLocaleString(loc);
  } catch {
    return iso;
  }
}

function mediaTypeLabel(key) {
  const found = STATE.mediaTypes.find((m) => m.key === key);
  return found ? found.label : key || "Other";
}

function toast(msg, kind = "ok") {
  const box = document.getElementById("toastContainer");
  while (box.children.length >= 3) box.firstElementChild.remove();
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

async function api(url, opts = {}) {
  const headers = opts.body instanceof FormData ? {} : { "Content-Type": "application/json" };
  const res = await fetch(url, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    throw new Error(data.detail || data.error || data.message || `خطای ارتباط (${res.status})`);
  }
  return data;
}

async function copyText(text, label = "متن") {
  const value = String(text ?? "").trim();
  if (!value) {
    toast("متنی برای کپی کردن وجود ندارد.", "warn");
    return false;
  }
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      toast(`${label} کپی شد.`);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (ok) {
      toast(`${label} کپی شد.`);
      return true;
    }
  } catch {}
  toast("کپی خودکار در این مرورگر در دسترس نبود.", "warn");
  return false;
}

async function pasteInto(el) {
  if (!el) return;
  try {
    if (navigator.clipboard && navigator.clipboard.readText) {
      const text = await navigator.clipboard.readText();
      if (text) {
        el.value = text.trim();
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.focus();
        toast("متن با موفقیت پیست شد.");
        return;
      }
      toast("کلیپ‌بورد خالی است.", "warn");
      return;
    }
  } catch {}
  el.focus();
  toast("دسترسی خودکار کلیپ‌بورد محدود است؛ با Ctrl+V پیست کنید.", "warn");
}

function populateLangSelectors() {
  if (!window.SMAM_I18N) return;
  const opts = window.SMAM_I18N.LANGUAGES.map(
    (l) => `<option value="${l.code}" ${l.code === STATE.lang ? "selected" : ""}>${esc(l.name)} (${l.code.toUpperCase()})</option>`
  ).join("");
  const topSel = document.getElementById("langSelect");
  const setSel = document.getElementById("set-language");
  if (topSel) topSel.innerHTML = opts;
  if (setSel) setSel.innerHTML = opts;
}

function applyLanguage(lang, syncBackend = false) {
  if (!window.SMAM_I18N) return;
  const meta = window.SMAM_I18N.getLangMeta(lang);
  STATE.lang = meta.code;
  localStorage.setItem("smam_lang", meta.code);
  document.documentElement.setAttribute("lang", meta.code);
  document.documentElement.setAttribute("dir", meta.dir);
  document.title = `${t("app_title")} | Smart Media Archive Manager`;

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    if (key) el.textContent = t(key);
  });
  document.querySelectorAll("[data-i18n-ph]").forEach((el) => {
    const key = el.getAttribute("data-i18n-ph");
    if (key) el.setAttribute("placeholder", t(key));
  });

  const topSel = document.getElementById("langSelect");
  const setSel = document.getElementById("set-language");
  if (topSel) topSel.value = meta.code;
  if (setSel) setSel.value = meta.code;

  applyTheme(localStorage.getItem("smam_theme") || "dark");
  const pageTitle = document.getElementById("pageTitle");
  if (pageTitle) pageTitle.textContent = t(`nav_${STATE.view}`);

  if (syncBackend) {
    api("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ values: { language: meta.code } }),
    }).catch(() => {});
  }

  if (STATE.view === "dashboard") loadDashboard();
  else if (STATE.view === "drives") loadDrives();
  else if (STATE.view === "folders") loadFoldersView();
  else if (STATE.view === "releases") loadReleasesView();
}

function applyTheme(theme) {
  const th = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", th);
  localStorage.setItem("smam_theme", th);
  const label = th === "dark" ? t("theme_day") : t("theme_night");
  const sideBtn = document.getElementById("themeToggleBtn");
  const topBtn = document.getElementById("topbarThemeBtn");
  if (sideBtn) sideBtn.textContent = label;
  if (topBtn) topBtn.textContent = label;
}

function applyPalette(palette) {
  const valid = ["amber", "blue", "emerald", "violet", "rose"];
  const p = valid.includes(palette) ? palette : "amber";
  document.documentElement.setAttribute("data-palette", p);
  localStorage.setItem("smam_palette", p);
  document.querySelectorAll(".palette-swatch").forEach((sw) => {
    sw.classList.toggle("active", sw.dataset.palette === p);
  });
}

function openModal(title, html) {
  document.getElementById("modalTitle").textContent = title;
  document.getElementById("modalBody").innerHTML = html;
  document.getElementById("modalBackdrop").classList.add("open");
}

function openConfirmModal(title, message, onConfirm, confirmLabel = null) {
  openModal(
    title,
    `<p style="margin:0;font-size:13.5px;line-height:1.7;">${esc(message)}</p>
     <div class="confirm-modal-actions">
       <button type="button" class="btn" id="confirmModalCancel">${esc(t("cancel"))}</button>
       <button type="button" class="btn btn-primary" id="confirmModalOk">${esc(confirmLabel || t("confirm_continue"))}</button>
     </div>`
  );
  document.getElementById("confirmModalCancel").addEventListener("click", closeModal);
  document.getElementById("confirmModalOk").addEventListener("click", async () => {
    closeModal();
    await onConfirm();
  });
}

function closeModal() {
  document.getElementById("modalBackdrop").classList.remove("open");
}

function switchView(view, toolTabOverride = null) {
  STATE.view = view;
  document.querySelectorAll(".view").forEach((s) => s.classList.remove("active"));
  document.getElementById(`view-${view}`)?.classList.add("active");
  document.querySelectorAll(".nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === view);
  });
  document.getElementById("pageTitle").textContent = t(`nav_${view}`) || view;
  document.getElementById("sidebar").classList.remove("open");

  if (view === "dashboard") loadDashboard();
  if (view === "drives") loadDrives();
  if (view === "folders") loadFoldersView();
  if (view === "search") populateSearchFilters();
  if (view === "media") loadMediaLibrary();
  if (view === "scanner") loadScannerView();
  if (view === "organizer") loadOrganizerHistory();
  if (view === "tools") loadToolsTab(toolTabOverride || STATE.toolTab);
  if (view === "aliases") loadAliases();
  if (view === "posters") loadPostersView();
  if (view === "episodes") loadEpisodesOverview();
  if (view === "logs") loadLogsView();
  if (view === "settings") loadSettingsView();
  if (view === "releases") loadReleasesView();
}

async function openInExplorer(path) {
  try {
    const res = await api("/api/open-explorer", {
      method: "POST",
      body: JSON.stringify({ path }),
    });
    if (res.status === "unsupported_headless") {
      toast(`مسیر واقعی روی دیسک: ${res.path}`, "warn");
    } else {
      toast("پوشه در مرورگر فایل باز شد.");
    }
  } catch (e) {
    toast(e.message, "err");
  }
}

/* --- Dashboard --- */
async function loadDashboard() {
  try {
    const data = await api("/api/dashboard");
    STATE.drives = data.drives || [];
    STATE.mediaTypes = data.media_types || [];
    const s = data.stats;

    const badge = document.getElementById("safetyBadge");
    if (data.read_only_mode) {
      badge.textContent = t("safety_ro");
      badge.className = "safety-indicator";
    } else {
      badge.textContent = t("safety_rw");
      badge.className = "safety-indicator rw";
    }

    document.getElementById("dashboardKpis").innerHTML = `
      <div class="kpi-card"><div class="kpi-label">${t("kpi_media_items")}</div><div class="kpi-value">${s.media_items}</div><div class="kpi-sub">${t("kpi_indexed_size")}: ${fmtBytes(s.total_size_bytes)}</div></div>
      <div class="kpi-card"><div class="kpi-label">${t("kpi_files_count")}</div><div class="kpi-value">${s.total_files}</div><div class="kpi-sub">${s.total_folders} ${t("kpi_folders")}</div></div>
      <div class="kpi-card"><div class="kpi-label">${t("kpi_scanned_drives")}</div><div class="kpi-value">${s.scanned_drives} ${t("kpi_of")} ${s.total_drives}</div><div class="kpi-sub">${s.selected_drives} ${t("kpi_selected")} · ${s.unscanned_drives} ${t("kpi_unscanned")}</div></div>
      <div class="kpi-card"><div class="kpi-label">${t("kpi_last_scan")}</div><div class="kpi-value" style="font-size:15px;padding-top:6px;">${s.last_scan_at ? fmtDate(s.last_scan_at) : t("kpi_never_scanned")}</div><div class="kpi-sub">${t("kpi_new_files")}: ${s.new_files_last_scan} · ${t("kpi_errors")}: ${s.error_count}</div></div>
      <div class="kpi-card"><div class="kpi-label">${t("kpi_duplicates")}</div><div class="kpi-value">${s.duplicate_files}</div><div class="kpi-sub">${t("kpi_needs_review")}</div></div>
      <div class="kpi-card"><div class="kpi-label">${t("kpi_missing_items")}</div><div class="kpi-value">${s.missing_episodes_items}</div><div class="kpi-sub">${t("kpi_missing_sub")}</div></div>
      <div class="kpi-card"><div class="kpi-label">${t("kpi_aliases")}</div><div class="kpi-value">${s.alias_count}</div><div class="kpi-sub">${t("kpi_aliases_sub")}</div></div>
      <div class="kpi-card"><div class="kpi-label">${t("kpi_op_status")}</div><div class="kpi-value" style="font-size:17px;padding-top:4px;">${data.scan.is_running ? t("kpi_scanning") : data.scan.status === "paused" ? t("kpi_paused") : t("kpi_ready")}</div><div class="kpi-sub">${esc(data.scan.drive_label || "—")}</div></div>
    `;

    renderDashboardAnalytics(data.analytics);
    updateScanBanner(data.scan);

    renderAutoScanChips();

    if (!STATE.drives.length) {
      document.getElementById("dashboardDrivesTable").innerHTML = `<div class="empty-state">${t("drives_add_desc")}</div>`;
    } else {
      document.getElementById("dashboardDrivesTable").innerHTML = `
        <table>
          <thead><tr><th>${t("th_drive")}</th><th>${t("th_select")}</th><th>${t("th_status")}</th><th>${t("th_files")}</th><th>${t("th_delete")}</th></tr></thead>
          <tbody>
            ${STATE.drives.map((d) => {
              const [lbl, cls] = getScanStatusBadge(d.scan_status);
              return `<tr>
                <td><strong class="bidi-ltr">${esc(d.label)}</strong><div class="path-cell">${esc(d.path)}</div></td>
                <td>${d.is_selected ? `<span class="badge badge-warn">${t("badge_selected")}</span>` : `<span class="badge">${t("badge_excluded")}</span>`}</td>
                <td><span class="${cls}">${lbl}</span></td>
                <td>${d.total_files}</td>
                <td><button type="button" class="btn btn-sm btn-danger dash-drive-del-btn" data-id="${d.id}">${t("delete")}</button></td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      `;
      document.querySelectorAll(".dash-drive-del-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const drv = STATE.drives.find((x) => x.id === Number(btn.dataset.id));
          if (drv) confirmDeleteDrive(drv);
        });
      });
    }

    const logs = data.recent_logs || [];
    document.getElementById("dashboardRecentLogs").innerHTML = logs.length
      ? logs.slice(0, 6).map((l) => `
          <div style="display:flex;justify-content:space-between;gap:10px;padding:7px 0;border-bottom:1px solid var(--border);font-size:12.5px;">
            <span><span class="badge ${l.level === "error" ? "badge-danger" : l.level === "action" ? "badge-ok" : ""}" style="margin-left:6px;">${esc(l.category)}</span>${esc(l.message)}</span>
            <span style="color:var(--text-faint);white-space:nowrap;">${fmtDate(l.created_at)}</span>
          </div>`).join("")
      : `<div class="empty-state">هنوز فعالیتی ثبت نشده است.</div>`;
  } catch (e) {
    toast(e.message, "err");
  }
}

function updateScanBanner(scan) {
  const banner = document.getElementById("dashboardScanBanner");
  if (scan && scan.is_running) {
    banner.style.display = "block";
    document.getElementById("liveScanText").textContent =
      `درایو ${scan.drive_label} — ${scan.processed_dirs} پوشه و ${scan.processed_files} فایل بررسی شده | مسیر: ${scan.current_dir || "..."}`;
    if (!STATE.scanTimer) {
      STATE.scanTimer = setInterval(pollScanStatus, 1800);
    }
  } else {
    banner.style.display = "none";
    if (STATE.scanTimer) {
      clearInterval(STATE.scanTimer);
      STATE.scanTimer = null;
    }
  }
}

async function pollScanStatus() {
  try {
    const s = await api("/api/scan/status");
    updateScanBanner(s);
    if (STATE.view === "scanner") renderScannerState(s);
    if (!s.is_running && STATE.view === "dashboard") loadDashboard();
    if (!s.is_running && STATE.view === "drives") loadDrives();
  } catch {}
}

function renderAutoScanChips() {
  const row = document.getElementById("autoScanChipsRow");
  if (!row) return;
  if (!STATE.drives.length) {
    row.innerHTML = `<span style="font-size:12px;color:var(--text-muted);">ابتدا یک درایو یا پوشه واقعی را از دکمه «+ افزودن درایو» اضافه کنید.</span>`;
    return;
  }
  const driveChips = STATE.drives.map(
    (d) => `<button type="button" class="chip autoscan-chip" data-q="${esc(d.label)}">درایو <bdi dir="ltr">${esc(d.label)}</bdi></button>`
  );
  row.innerHTML = driveChips.join("");
  row.querySelectorAll(".autoscan-chip").forEach((c) => {
    c.addEventListener("click", () => runOneClickAutoScan(c.dataset.q));
  });
}

function confirmDeleteDrive(drv) {
  openConfirmModal(
    "حذف درایو از فهرست",
    `آیا مطمئن هستید که درایو «${drv.display_name || drv.label}» (${drv.path}) از فهرست حذف شود؟ هیچ فایلی روی هارد واقعی شما پاک نمی‌شود؛ فقط از لیست و ایندکس برنامه برداشته می‌شود.`,
    async () => {
      try {
        await api(`/api/drives/${drv.id}`, { method: "DELETE" });
        toast(`درایو ${drv.label} حذف شد.`);
        if (STATE.view === "drives") loadDrives();
        else loadDashboard();
      } catch (e) {
        toast(e.message, "err");
      }
    },
    "بله، حذف شود"
  );
}

function openAddDriveModal() {
  pickFromThisPc("drive");
}

function normalizeBrowserPathForMode(baseDrive, folderName, manualVal) {
  const manual = String(manualVal || "").trim();
  if (manual) return manual;
  if (!folderName) return `${baseDrive}\\`;
  return `${baseDrive}\\${folderName}`;
}

async function applyPickedSelection({ mode, targetInputId, folder_path, folder_name, drive_label, files, media_hint, total_gb, display_name, title_en, title_fa }) {
  const cleanPath = String(folder_path || "").trim();
  if (!cleanPath) {
    toast("لطفاً یک درایو یا پوشه را انتخاب یا وارد کنید.", "warn");
    return false;
  }

  if (mode === "input" && targetInputId) {
    const inp = document.getElementById(targetInputId);
    if (inp) {
      inp.value = cleanPath;
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      inp.focus();
    }
    toast(`مسیر انتخاب شد: ${cleanPath}`);
    return true;
  }

  if (mode === "drive") {
    const res = await api("/api/drives/import-picked", {
      method: "POST",
      body: JSON.stringify({
        folder_path: cleanPath,
        display_name: display_name || undefined,
        media_hint: media_hint || undefined,
        total_gb: total_gb || undefined,
        files: Array.isArray(files) ? files : [],
      }),
    });
    toast(
      res.files_added
        ? `درایو ${res.drive.label} (${res.files_added} فایل) اضافه و انتخاب شد.`
        : `درایو ${res.drive.label} (${res.drive.path}) اضافه و انتخاب شد.`
    );
    if (STATE.view === "drives") await loadDrives();
    else await loadDashboard();
    return true;
  }

  // mode === 'folder' or 'link_folder'
  const attachVal = STATE.view === "folders" ? document.getElementById("folderAddAttachMedia")?.value : "";
  const mediaTypeSelect = STATE.view === "folders" ? document.getElementById("folderAddType")?.value : "";
  const res = await api("/api/folders/import-picked", {
    method: "POST",
    body: JSON.stringify({
      folder_path: cleanPath,
      drive_label: drive_label || undefined,
      folder_name: folder_name || undefined,
      attach_media_id: mode === "folder" && attachVal ? Number(attachVal) : null,
      title_en: title_en || undefined,
      title_fa: title_fa || undefined,
      media_type: mediaTypeSelect || undefined,
      files: Array.isArray(files) ? files : [],
    }),
  });

  const addedPath = res.folder?.folder_path || cleanPath;
  if (mode === "link_folder") {
    if (!STATE.selectedFolders.includes(addedPath)) {
      STATE.selectedFolders.push(addedPath);
    }
    toast(
      res.files_added
        ? `پوشه «${res.media_item?.title_en || addedPath}» (${res.files_added} فایل) اضافه و برای وصل کردن انتخاب شد.`
        : `پوشه «${addedPath}» به فهرست وصل کردن اضافه شد.`
    );
    if (STATE.view !== "folders") {
      switchView("folders");
    } else {
      await loadFoldersView();
    }
    if (STATE.selectedFolders.length >= 2) {
      await runFolderLinkPreview();
    }
  } else {
    toast(
      res.files_added
        ? `پوشه «${res.media_item?.title_en || addedPath}» با ${res.files_added} فایل اضافه شد.`
        : `پوشه «${addedPath}» به آرشیو اضافه شد.`
    );
    if (STATE.view === "folders") await loadFoldersView();
    await loadDashboard();
  }
  return true;
}

async function readDirectoryHandleFiles(dirHandle, maxFiles = 1500) {
  const collected = [];
  async function walk(handle, prefix, depth) {
    if (collected.length >= maxFiles || depth > 2) return;
    for await (const [name, entry] of handle.entries()) {
      if (collected.length >= maxFiles) break;
      const rel = prefix ? `${prefix}/${name}` : name;
      if (entry.kind === "file") {
        try {
          const f = await entry.getFile();
          collected.push({ name: f.name, size_bytes: f.size, relative_path: rel });
        } catch {
          collected.push({ name, size_bytes: 0, relative_path: rel });
        }
      } else if (entry.kind === "directory" && depth < 2) {
        if (name.startsWith(".") || name === "$RECYCLE.BIN") continue;
        await walk(entry, rel, depth + 1);
      }
    }
  }
  await walk(dirHandle, "", 0);
  return collected;
}

async function pickFromThisPc(mode = "folder", opts = {}) {
  const titles = {
    drive: "انتخاب درایو یا پوشه از This PC",
    folder: "انتخاب پوشه رسانه از This PC",
    link_folder: "انتخاب پوشه از This PC برای وصل کردن قسمت‌ها",
    input: "انتخاب مسیر پوشه از This PC",
  };
  if (STATE.nativePickerAvailable) {
    try {
      const res = await api("/api/system/pick-folder", {
        method: "POST",
        body: JSON.stringify({ title: titles[mode] || titles.folder }),
      });
      if (res.status === "cancelled") return;
      if (res.status === "picked" && res.path) {
        await applyPickedSelection({
          mode,
          targetInputId: opts.targetInputId || null,
          folder_path: res.path,
          folder_name: res.info?.folder_name,
          drive_label: res.info?.drive_label,
          display_name: res.info?.is_drive_root ? undefined : res.info?.folder_name,
          media_hint: res.info?.media_type_hint,
          title_en: res.info?.inferred_title_en,
          title_fa: res.info?.inferred_title_fa,
          files: res.info?.files || [],
        });
        return;
      }
    } catch (e) {
      toast(e.message, "err");
      return;
    }
  }
  openThisPcBrowserModal(mode, opts);
}

function openThisPcBrowserModal(mode = "folder", opts = {}) {
  const driveLetters = ["C:", "D:", "E:", "F:", "G:", "H:", "I:", "J:", "K:", "L:", "M:"];
  const existingLabels = new Set((STATE.drives || []).map((d) => String(d.label || "").toUpperCase()));
  const modeTitleMap = {
    drive: "افزودن درایو یا پوشه از This PC",
    folder: "افزودن پوشه از This PC",
    link_folder: "افزودن و وصل کردن پوشه از This PC",
    input: "انتخاب مسیر پوشه از This PC",
  };
  const modalState = {
    selectedDrive: "G:",
    pickedFolderName: "",
    pickedFiles: [],
  };
  if (mode !== "drive") modalState.selectedDrive = "D:";

  STATE.pendingThisPcTarget = { mode, opts, modalState };

  openModal(
    modeTitleMap[mode] || "انتخاب از This PC",
    `<div class="alert alert-ok" style="margin-bottom:12px;">
       روی <strong>«باز کردن This PC کامپیوتر»</strong> بزنید تا فایل‌منیجر ویندوز/مرورگر باز شود و هر درایو یا پوشه‌ای را که می‌خواهید با تمام فایل‌ها و قسمت‌هایش انتخاب کنید، یا مستقیماً از فهرست درایوها انتخاب نمایید.
     </div>
     <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
       <button type="button" class="btn btn-primary" id="thisPcSysBrowseBtn" style="flex:1;min-width:220px;">
         📂 باز کردن پنجره This PC کامپیوتر (انتخاب پوشه)
       </button>
     </div>
     <div id="thisPcPickedPreview" style="display:none;margin-bottom:14px;" class="alert alert-ok"></div>
     <div style="margin-bottom:12px;">
       <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">
         ${mode === "drive" ? "درایوهای This PC (برای افزودن سریع روی هر درایو بزنید):" : "درایو مقصد / پیش‌فرض در This PC:"}
       </div>
       <div class="chip-row" style="margin-top:0;" id="thisPcDriveChips">
         ${driveLetters.map((l) => {
           const active = l === modalState.selectedDrive;
           const registered = existingLabels.has(l);
           return `<button type="button" class="chip thispc-drv-chip ${active ? "active" : ""}" data-letter="${l}" style="${active ? "border-color:var(--accent);color:var(--accent);font-weight:700;" : ""}">
             <bdi dir="ltr">${l}\\</bdi> ${registered ? "✓" : ""}
           </button>`;
         }).join("")}
       </div>
     </div>
     <div style="display:grid;gap:10px;">
       <div class="field">
         <label>مسیر کامل درایو یا پوشه در This PC</label>
         <div class="input-tool-group">
           <input type="text" id="thisPcManualPath" class="ltr" value="${mode === "drive" ? `${modalState.selectedDrive}\\` : ""}" placeholder="${mode === "drive" ? "G:\\ یا H:\\Anime" : "D:\\Anime\\Solo Leveling S2"}">
           <div class="input-tools-end">
             <button type="button" class="tool-icon-btn" data-paste-target="thisPcManualPath">${esc(t("paste"))}</button>
           </div>
         </div>
       </div>
       ${mode === "drive" ? `
         <div class="form-row">
           <div class="field">
             <label>نام نمایشی (اختیاری)</label>
             <input type="text" id="thisPcDriveName" placeholder="مثلاً هارد اکسترنال انیمه">
           </div>
           <div class="field" style="max-width:150px;">
             <label>ظرفیت (GB، اختیاری)</label>
             <input type="number" id="thisPcDriveGb" min="1" placeholder="2000">
           </div>
         </div>
         <div class="field">
           <label>نوع محتوا</label>
           <select id="thisPcDriveHint">
             <option value="">همه انواع</option>
             <option value="anime">انیمه</option>
             <option value="donghua">دونگهوا</option>
             <option value="manhwa">مانهوا</option>
             <option value="movie">فیلم</option>
             <option value="tv_series">سریال</option>
           </select>
         </div>
       ` : mode !== "input" ? `
         <div class="form-row">
           <div class="field">
             <label>نام انگلیسی اثر (اختیاری - تشخیص خودکار)</label>
             <input type="text" id="thisPcTitleEn" class="ltr" placeholder="تشخیص خودکار از نام پوشه">
           </div>
           <div class="field">
             <label>نام فارسی (اختیاری)</label>
             <input type="text" id="thisPcTitleFa" placeholder="اختیاری">
           </div>
         </div>
       ` : ""}
     </div>
     <div class="confirm-modal-actions">
       <button type="button" class="btn" id="thisPcCancelBtn">${esc(t("cancel"))}</button>
       <button type="button" class="btn btn-primary" id="thisPcConfirmAddBtn">
         ${mode === "link_folder" ? "افزودن و وصل کردن پوشه" : mode === "drive" ? "+ افزودن درایو / مسیر" : mode === "input" ? "انتخاب مسیر" : "+ افزودن پوشه به آرشیو"}
       </button>
     </div>`
  );

  const updatePreviewBanner = () => {
    const prev = document.getElementById("thisPcPickedPreview");
    if (!prev) return;
    if (!modalState.pickedFolderName) {
      prev.style.display = "none";
      return;
    }
    prev.style.display = "block";
    prev.innerHTML = `
      <strong>پوشه انتخاب‌شده از کامپیوتر:</strong> <bdi dir="ltr">${esc(modalState.pickedFolderName)}</bdi>
      — <strong>${modalState.pickedFiles.length}</strong> فایل شناسایی شد.
      ${modalState.pickedFiles.length ? `<div style="font-size:11.5px;margin-top:4px;opacity:0.9;">نمونه: <bdi dir="ltr">${esc(modalState.pickedFiles.slice(0, 3).map((x) => x.name).join(" ، "))}</bdi></div>` : ""}
    `;
  };

  document.querySelectorAll(".thispc-drv-chip").forEach((chip) => {
    chip.addEventListener("click", async () => {
      const letter = chip.dataset.letter;
      modalState.selectedDrive = letter;
      document.querySelectorAll(".thispc-drv-chip").forEach((c) => {
        const isOn = c === chip;
        c.style.borderColor = isOn ? "var(--accent)" : "";
        c.style.color = isOn ? "var(--accent)" : "";
        c.style.fontWeight = isOn ? "700" : "";
      });
      const pathInp = document.getElementById("thisPcManualPath");
      if (pathInp) {
        pathInp.value = modalState.pickedFolderName
          ? `${letter}\\${modalState.pickedFolderName}`
          : `${letter}\\`;
      }
      if (mode === "drive") {
        const nameInp = document.getElementById("thisPcDriveName");
        if (nameInp && !nameInp.value.trim()) nameInp.value = `درایو ${letter}`;
      }
    });
  });

  document.getElementById("thisPcSysBrowseBtn")?.addEventListener("click", async () => {
    const canShowDirPicker = typeof window.showDirectoryPicker === "function" && window.self === window.top;
    if (canShowDirPicker) {
      try {
        const dirHandle = await window.showDirectoryPicker({ mode: "read" });
        const files = await readDirectoryHandleFiles(dirHandle);
        modalState.pickedFolderName = dirHandle.name || "SelectedFolder";
        modalState.pickedFiles = files;
        const pathInp = document.getElementById("thisPcManualPath");
        if (pathInp) {
          pathInp.value = normalizeBrowserPathForMode(modalState.selectedDrive, modalState.pickedFolderName, "");
        }
        updatePreviewBanner();
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    const hiddenInp = document.getElementById("hiddenDirPickerInput");
    if (hiddenInp) {
      hiddenInp.value = "";
      hiddenInp.click();
    }
  });

  STATE.pendingThisPcTarget.onBrowserFilesPicked = (folderName, files) => {
    modalState.pickedFolderName = folderName;
    modalState.pickedFiles = files;
    const pathInp = document.getElementById("thisPcManualPath");
    if (pathInp) {
      pathInp.value = normalizeBrowserPathForMode(modalState.selectedDrive, folderName, "");
    }
    updatePreviewBanner();
  };

  document.getElementById("thisPcCancelBtn")?.addEventListener("click", closeModal);
  document.getElementById("thisPcConfirmAddBtn")?.addEventListener("click", async () => {
    try {
      const manualPath = document.getElementById("thisPcManualPath")?.value.trim() || "";
      const finalPath = manualPath || (modalState.pickedFolderName ? `${modalState.selectedDrive}\\${modalState.pickedFolderName}` : "");
      if (!finalPath) {
        toast("لطفاً یک پوشه از This PC انتخاب یا مسیر آن را وارد کنید.", "warn");
        return;
      }
      const ok = await applyPickedSelection({
        mode,
        targetInputId: opts.targetInputId || null,
        folder_path: finalPath,
        folder_name: modalState.pickedFolderName || undefined,
        drive_label: modalState.selectedDrive,
        display_name: document.getElementById("thisPcDriveName")?.value.trim() || undefined,
        total_gb: Number(document.getElementById("thisPcDriveGb")?.value) || undefined,
        media_hint: document.getElementById("thisPcDriveHint")?.value || undefined,
        title_en: document.getElementById("thisPcTitleEn")?.value.trim() || undefined,
        title_fa: document.getElementById("thisPcTitleFa")?.value.trim() || undefined,
        files: modalState.pickedFiles,
      });
      if (ok) closeModal();
    } catch (e) {
      toast(e.message, "err");
    }
  });
}

/* --- Drives --- */
async function loadDrives() {
  try {
    const data = await api("/api/drives");
    STATE.drives = data.drives || [];
    renderAutoScanChips();
    const wrap = document.getElementById("drivesTableWrap");
    if (!STATE.drives.length) {
      wrap.innerHTML = `<div class="empty-state">هنوز هیچ درایو یا پوشه واقعی اضافه نشده است. روی «باز کردن This PC» بزنید یا مسیر را از فرم پایین اضافه کنید.</div>`;
      return;
    }
    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>${t("th_select")}</th>
            <th>${t("th_drive_path")}</th>
            <th>${t("th_space")}</th>
            <th>${t("th_scan_status")}</th>
            <th>${t("th_index_stats")}</th>
            <th>${t("th_actions")}</th>
          </tr>
        </thead>
        <tbody>
          ${STATE.drives.map((d) => {
            const [lbl, cls] = getScanStatusBadge(d.scan_status);
            return `<tr>
              <td>
                <input type="checkbox" class="drive-sel-cb" data-id="${d.id}" ${d.is_selected ? "checked" : ""} style="width:17px;height:17px;cursor:pointer;">
              </td>
              <td>
                <strong>${esc(d.display_name || d.label)}</strong>
                ${d.is_custom ? `<span class="badge badge-info" style="margin-inline-start:6px;">${t("badge_custom")}</span>` : `<span class="badge" style="margin-inline-start:6px;">${t("badge_default")}</span>`}
                <div style="display:flex;align-items:center;gap:6px;margin-top:2px;">
                  <span class="path-cell">${esc(d.path)}</span>
                  <button type="button" class="copy-mini-btn" data-copy-text="${esc(d.path)}">${t("copy")}</button>
                </div>
              </td>
              <td>${d.total_bytes ? `${fmtBytes(d.total_bytes)} <div style="font-size:11px;color:var(--text-faint);">${fmtBytes(d.free_bytes)} free</div>` : "—"}</td>
              <td>
                <span class="${cls}">${lbl}</span>
                <div style="font-size:11px;color:var(--text-faint);margin-top:3px;">${d.last_scan_at ? fmtDate(d.last_scan_at) : t("kpi_never_scanned")}</div>
              </td>
              <td>${d.total_files} files<div style="font-size:11px;color:var(--text-faint);">${d.total_folders} ${t("kpi_folders")} · ${d.total_media_items} items</div></td>
              <td>
                <div class="btn-row">
                  <button class="btn btn-sm btn-primary drive-scan-one" data-id="${d.id}" ${!d.is_selected ? "disabled" : ""}>${t("scan")}</button>
                  <button class="btn btn-sm drive-report-btn" data-id="${d.id}">${t("report")}</button>
                  <button type="button" class="btn btn-sm btn-danger drive-del-btn" data-id="${d.id}">${t("delete")}</button>
                </div>
              </td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll(".drive-sel-cb").forEach((cb) => {
      cb.addEventListener("change", async () => {
        try {
          await api(`/api/drives/${cb.dataset.id}/select`, {
            method: "PATCH",
            body: JSON.stringify({ selected: cb.checked }),
          });
          toast(cb.checked ? "درایو انتخاب شد." : "درایو از فهرست انتخاب خارج شد.");
          loadDrives();
        } catch (e) {
          toast(e.message, "err");
        }
      });
    });

    wrap.querySelectorAll(".drive-scan-one").forEach((btn) => {
      btn.addEventListener("click", () => startScan([Number(btn.dataset.id)]));
    });

    wrap.querySelectorAll(".drive-report-btn").forEach((btn) => {
      btn.addEventListener("click", () => showDriveReport(Number(btn.dataset.id)));
    });

    wrap.querySelectorAll(".drive-del-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const drv = STATE.drives.find((x) => x.id === Number(btn.dataset.id));
        if (drv) confirmDeleteDrive(drv);
      });
    });
  } catch (e) {
    toast(e.message, "err");
  }
}

async function startScan(driveIds = [], scanType = "incremental") {
  try {
    await api("/api/scan/start", {
      method: "POST",
      body: JSON.stringify({ drive_ids: driveIds, scan_type: scanType }),
    });
    toast("اسکن درایوهای انتخاب‌شده آغاز شد.");
    pollScanStatus();
    if (STATE.view === "drives") loadDrives();
    if (STATE.view === "scanner") loadScannerView();
  } catch (e) {
    toast(e.message, "err");
  }
}

async function showDriveReport(driveId) {
  try {
    const r = await api(`/api/drives/${driveId}/report`);
    const d = r.drive;
    openModal(
      `گزارش درایو ${d.display_name || d.label}`,
      `
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px;">
        <div class="kpi-card"><div class="kpi-label">فایل‌ها</div><div class="kpi-value">${d.total_files}</div></div>
        <div class="kpi-card"><div class="kpi-label">حجم ایندکس‌شده</div><div class="kpi-value" style="font-size:17px;">${fmtBytes(r.total_indexed_bytes)}</div></div>
        <div class="kpi-card"><div class="kpi-label">تکراری‌ها</div><div class="kpi-value">${r.duplicate_files}</div></div>
      </div>
      <div class="path-cell" style="max-width:none;margin-bottom:12px;">مسیر: ${esc(d.path)}</div>
      <h4>پرتکرارترین پسوندها</h4>
      <table><thead><tr><th>پسوند</th><th>تعداد</th><th>حجم</th></tr></thead><tbody>
      ${(r.extensions || []).map((e) => `<tr><td class="ltr">${esc(e.extension || "(بدون پسوند)")}</td><td>${e.count}</td><td>${fmtBytes(e.total_bytes)}</td></tr>`).join("") || '<tr><td colspan="3">هنوز اسکن نشده است.</td></tr>'}
      </tbody></table>
      <h4 style="margin-top:14px;">خطاهای اخیر (${(r.recent_errors || []).length})</h4>
      ${(r.recent_errors || []).slice(0, 8).map((er) => `<div class="alert alert-danger" style="margin-bottom:6px;">${esc(er.path)}: ${esc(er.message)}</div>`).join("") || '<p style="color:var(--text-muted);font-size:12.5px;">خطایی ثبت نشده است.</p>'}
      `
    );
  } catch (e) {
    toast(e.message, "err");
  }
}

/* --- Smart Search --- */
async function populateSearchFilters() {
  try {
    const [dash, drv] = await Promise.all([api("/api/dashboard"), api("/api/drives")]);
    STATE.mediaTypes = dash.media_types || [];
    STATE.drives = drv.drives || [];
    const typeSel = document.getElementById("searchMediaType");
    const mediaFilterSel = document.getElementById("mediaFilterType");
    const typeOpts = '<option value="">همه</option>' + STATE.mediaTypes.map((m) => `<option value="${m.key}">${esc(m.label)}</option>`).join("");
    typeSel.innerHTML = typeOpts;
    if (mediaFilterSel) mediaFilterSel.innerHTML = typeOpts;

    const drvSel = document.getElementById("searchDriveFilter");
    drvSel.innerHTML = '<option value="">همه درایوهای اسکن‌شده</option>' + STATE.drives.map((d) => `<option value="${d.id}">${esc(d.label)} (${esc(d.path)})</option>`).join("");
  } catch {}
}

async function runSearch(queryOverride = null) {
  const input = document.getElementById("searchQueryInput");
  if (queryOverride !== null) input.value = queryOverride;
  const q = input.value.trim();
  const mediaType = document.getElementById("searchMediaType").value;
  const driveId = document.getElementById("searchDriveFilter").value;
  const statusEl = document.getElementById("searchStatusBanner");
  const termsEl = document.getElementById("searchExpandedTerms");
  const resEl = document.getElementById("searchResultsContainer");

  try {
    const params = new URLSearchParams({ q });
    if (mediaType) params.set("media_type", mediaType);
    if (driveId) params.set("drive_id", driveId);
    const data = await api(`/api/search?${params.toString()}`);

    const alertCls = data.total_results > 0 ? "alert-ok" : data.unscanned_drives?.length ? "alert-warn" : "alert-danger";
    statusEl.innerHTML = `<div class="alert ${alertCls}">${esc(data.message)}</div>`;

    if (data.expanded_terms?.length > 1) {
      termsEl.innerHTML = `<div class="chip-row" style="margin-bottom:14px;">
        <span style="font-size:12px;color:var(--text-muted);align-self:center;">نام‌های بررسی‌شده:</span>
        ${data.expanded_terms.map((t) => `<span class="badge badge-info">${esc(t)}</span>`).join("")}
      </div>`;
    } else {
      termsEl.innerHTML = "";
    }

    if (!data.results?.length) {
      resEl.innerHTML = "";
      return;
    }

    resEl.innerHTML = data.results.map((r) => `
      <div class="search-result">
        <div class="sr-poster">
          ${r.poster_path ? `<img src="/api/media/${r.id}/poster-image" alt="${esc(r.title_en || r.title_fa)}" onerror="this.remove();">` : "بدون پوستر"}
        </div>
        <div class="sr-body">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
            <div>
              <strong style="font-size:15px;">${esc(r.title_en || r.title_fa)}</strong>
              ${r.title_fa && r.title_en ? `<span style="color:var(--text-muted);margin-right:8px;">— ${esc(r.title_fa)}</span>` : ""}
              ${r.year ? `<span class="badge" style="margin-right:6px;">${r.year}</span>` : ""}
            </div>
            <div class="btn-row">
              <span class="badge badge-warn">امتیاز تطابق: ${r.score}</span>
              <span class="badge">${esc(mediaTypeLabel(r.media_type))}</span>
              <button class="btn btn-sm sr-detail-btn" data-id="${r.id}">جزئیات و قسمت‌ها</button>
            </div>
          </div>
          <div class="chip-row" style="margin-top:7px;">
            <span class="badge">${r.file_count} فایل</span>
            <span class="badge">${r.episode_count} قسمت/چپتر</span>
            ${r.seasons?.length ? `<span class="badge">فصل‌ها: ${r.seasons.join("، ")}</span>` : ""}
            ${r.qualities?.length ? `<span class="badge badge-info">${r.qualities.join(" / ")}</span>` : ""}
            ${r.completeness_status === "incomplete" ? `<span class="badge badge-danger">احتمال افتادگی</span>` : ""}
            ${r.has_duplicates ? `<span class="badge badge-warn">دارای تکراری</span>` : ""}
          </div>
          <div style="font-size:11.5px;color:var(--text-faint);margin-top:6px;">
            پیدا‌شده از طریق: <code>${esc(r.matched_via)}</code> (کلید: ${esc(r.matched_term)})
          </div>
          ${r.locations.map((loc) => `
            <div class="sr-location">
              <div style="min-width:0;flex:1;">
                <span class="badge badge-ok" style="margin-left:6px;">درایو <bdi dir="ltr">${esc(loc.drive_label)}</bdi></span>
                <span style="font-size:12px;color:var(--text-muted);">${loc.file_count} فایل</span>
                <div class="path-cell" style="max-width:none;margin-top:3px;">${esc(loc.folder_path)}</div>
              </div>
              <div class="btn-row">
                <button type="button" class="btn btn-sm" data-copy-text="${esc(loc.folder_path)}">کپی مسیر</button>
                <button class="btn btn-sm btn-primary open-exp-btn" data-path="${esc(loc.folder_path)}">بازکردن محل فایل</button>
              </div>
            </div>
          `).join("")}
        </div>
      </div>
    `).join("");

    resEl.querySelectorAll(".open-exp-btn").forEach((b) => b.addEventListener("click", () => openInExplorer(b.dataset.path)));
    resEl.querySelectorAll(".sr-detail-btn").forEach((b) => b.addEventListener("click", () => showMediaDetailModal(Number(b.dataset.id))));
  } catch (e) {
    toast(e.message, "err");
  }
}

/* --- Media Library & Detail Modal --- */
async function loadMediaLibrary() {
  await populateSearchFilters();
  const type = document.getElementById("mediaFilterType").value;
  const comp = document.getElementById("mediaFilterCompleteness").value;
  const params = new URLSearchParams();
  if (type) params.set("media_type", type);
  if (comp) params.set("completeness", comp);

  try {
    const data = await api(`/api/media?${params.toString()}`);
    const grid = document.getElementById("mediaGrid");
    if (!data.items?.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">هنوز اثری یافت نشد. از بخش مدیریت درایوها یک درایو را اسکن کنید.</div>`;
      return;
    }
    grid.innerHTML = data.items.map((m) => `
      <div class="media-card">
        <div class="poster-box">
          ${m.poster_path ? `<img src="/api/media/${m.id}/poster-image" alt="${esc(m.title_en || m.title_fa)}" onerror="this.remove();">` : `<div>${esc(m.title_en || m.title_fa)}<br><span style="font-size:10.5px;">بدون پوستر</span></div>`}
        </div>
        <div class="media-body">
          <div class="media-title">${esc(m.title_en || m.title_fa)}</div>
          <div class="media-sub">${esc(m.title_fa && m.title_en ? m.title_fa : mediaTypeLabel(m.media_type))}</div>
          <div class="media-meta">
            ${m.year ? `<span class="badge">${m.year}</span>` : ""}
            <span class="badge">${m.file_count} فایل</span>
            ${m.drive_label ? `<span class="badge badge-ok">${esc(m.drive_label)}</span>` : ""}
            ${m.completeness_status === "incomplete" ? `<span class="badge badge-danger">ناقص</span>` : ""}
            ${m.has_duplicates ? `<span class="badge badge-warn">تکراری</span>` : ""}
          </div>
          <button class="btn btn-sm" style="margin-top:8px;" data-open-media="${m.id}">جزئیات، ویرایش و قسمت‌ها</button>
        </div>
      </div>
    `).join("");
    grid.querySelectorAll("[data-open-media]").forEach((b) => {
      b.addEventListener("click", () => showMediaDetailModal(Number(b.dataset.openMedia)));
    });
  } catch (e) {
    toast(e.message, "err");
  }
}

async function showMediaDetailModal(mediaId) {
  try {
    const [detail, ep] = await Promise.all([
      api(`/api/media/${mediaId}`),
      api(`/api/media/${mediaId}/episodes`),
    ]);
    const item = detail.item;
    const html = `
      <div class="form-row" style="margin-bottom:14px;">
        <div class="field"><label>نام انگلیسی</label><input type="text" id="editEn" value="${esc(item.title_en)}"></div>
        <div class="field"><label>نام فارسی</label><input type="text" id="editFa" value="${esc(item.title_fa)}"></div>
        <div class="field" style="max-width:110px;"><label>سال</label><input type="number" id="editYear" value="${item.year || ""}"></div>
        <button class="btn btn-primary" id="saveMediaEditBtn">ذخیره و یادگیری نام</button>
      </div>
      <div class="chip-row" style="margin-bottom:12px;">
        <span class="badge">${esc(mediaTypeLabel(item.media_type))}</span>
        <span class="badge">${ep.total_files} فایل</span>
        ${ep.qualities.length ? `<span class="badge badge-info">${ep.qualities.join(" / ")}</span>` : ""}
        ${item.primary_folder_path ? `<button class="btn btn-sm" id="modalOpenExpBtn">بازکردن پوشه در ویندوز</button>` : ""}
      </div>
      ${ep.seasons.map((s) => `
        <div class="alert ${s.is_complete_so_far ? "alert-ok" : "alert-warn"}" style="margin-bottom:8px;">
          <strong>فصل ${s.season}:</strong> موجود: ${s.present_ranges.join("، ") || "—"} (${s.present_count} قسمت)
          ${s.missing_ranges.length ? `<br>احتمالاً گم‌شده: <strong>${s.missing_ranges.join("، ")}</strong>` : ""}
          ${s.duplicate_episodes.length ? `<br>تکراری: ${s.duplicate_episodes.map((d) => `E${d.episode} (${d.qualities.join("/")})`).join("، ")}` : ""}
        </div>
      `).join("")}
      ${ep.chapters ? `
        <div class="alert ${ep.chapters.missing_chapters.length ? "alert-warn" : "alert-ok"}">
          <strong>چپترهای مانهوا/مانگا:</strong> موجود: ${ep.chapters.present_ranges.join("، ")} (بالاترین: ${ep.chapters.highest_chapter})
          ${ep.chapters.missing_ranges.length ? `<br>چپترهای ناقص: <strong>${ep.chapters.missing_ranges.join("، ")}</strong>` : ""}
        </div>
      ` : ""}
      <h4>فایل‌های ثبت‌شده</h4>
      <div class="table-wrap" style="max-height:240px;overflow-y:auto;">
        <table>
          <thead><tr><th>نام فایل</th><th>فصل/قسمت</th><th>کیفیت</th><th>حجم</th></tr></thead>
          <tbody>
            ${detail.files.map((f) => `
              <tr>
                <td class="ltr" style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(f.path)}">${esc(f.filename)}</td>
                <td>${f.parsed_chapter ? `Ch ${f.parsed_chapter}` : f.parsed_episode ? `S${f.parsed_season || 1}E${f.parsed_episode}` : "—"}</td>
                <td>${esc(f.parsed_quality || "—")}</td>
                <td>${fmtBytes(f.size_bytes)}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;
    openModal(item.title_en || item.title_fa || "جزئیات اثر", html);

    document.getElementById("saveMediaEditBtn").addEventListener("click", async () => {
      try {
        await api(`/api/media/${mediaId}`, {
          method: "PATCH",
          body: JSON.stringify({
            title_en: document.getElementById("editEn").value.trim(),
            title_fa: document.getElementById("editFa").value.trim(),
            year: Number(document.getElementById("editYear").value) || null,
            learn_aliases: true,
          }),
        });
        toast("اطلاعات اثر ذخیره و نام جدید در سیستم آلیاس یاد گرفته شد.");
        closeModal();
        if (STATE.view === "media") loadMediaLibrary();
      } catch (e) {
        toast(e.message, "err");
      }
    });
    document.getElementById("modalOpenExpBtn")?.addEventListener("click", () => openInExplorer(item.primary_folder_path));
  } catch (e) {
    toast(e.message, "err");
  }
}

/* --- Scanner View --- */
async function loadScannerView() {
  try {
    const s = await api("/api/scan/status");
    renderScannerState(s);
    if (s.is_running && !STATE.scanTimer) {
      STATE.scanTimer = setInterval(pollScanStatus, 1800);
    }
  } catch (e) {
    toast(e.message, "err");
  }
}

function renderScannerState(s) {
  const box = document.getElementById("scannerLiveBox");
  box.innerHTML = s.is_running
    ? `<div class="alert alert-ok">در حال اسکن درایو <strong>${esc(s.drive_label)}</strong> — ${s.processed_dirs} پوشه | ${s.processed_files} فایل | جدید: ${s.new_files} | خطا: ${s.error_count}<div class="path-cell" style="max-width:none;margin-top:4px;">${esc(s.current_dir)}</div></div><div class="progress-track"><div class="progress-fill indeterminate"></div></div>`
    : `<div class="alert">وضعیت فعلی: <strong>${s.status === "paused" ? "متوقف موقت (قابل ادامه)" : s.status === "cancelled" ? "لغو‌شده" : "آماده شروع"}</strong></div>`;

  const rows = s.recent_sessions || [];
  document.getElementById("scanSessionsTable").innerHTML = rows.length
    ? `<table>
        <thead><tr><th>درایو</th><th>نوع</th><th>وضعیت</th><th>بررسی / جدید / تغییر / حذف / تغییرنام</th><th>خطا</th><th>عملیات</th></tr></thead>
        <tbody>
          ${rows.map((r) => `
            <tr>
              <td><strong>${esc(r.drive_label)}</strong></td>
              <td>${r.scan_type === "full" ? "کامل" : "افزایشی"}</td>
              <td><span class="badge ${r.status === "completed" ? "badge-ok" : r.status === "paused" ? "badge-warn" : r.status === "failed" ? "badge-danger" : "badge-info"}">${esc(r.status)}</span></td>
              <td>${r.processed_files} / ${r.new_files} / ${r.updated_files} / ${r.deleted_files} / ${r.renamed_files}</td>
              <td>${r.error_count}</td>
              <td>${r.status === "paused" ? `<button class="btn btn-sm btn-primary resume-sess-btn" data-id="${r.id}">ادامه اسکن</button>` : "—"}</td>
            </tr>`).join("")}
        </tbody>
      </table>`
    : `<div class="empty-state">هنوز هیچ اسکن ثبت نشده است.</div>`;

  document.querySelectorAll(".resume-sess-btn").forEach((b) => {
    b.addEventListener("click", async () => {
      try {
        await api(`/api/scan/resume/${b.dataset.id}`, { method: "POST" });
        toast("ادامه اسکن از وضعیت ذخیره‌شده آغاز شد.");
        loadScannerView();
      } catch (e) {
        toast(e.message, "err");
      }
    });
  });
}

/* --- Incoming & Organizer --- */
async function runIncomingPreview() {
  const inc = document.getElementById("incomingFolderInput").value.trim();
  const root = document.getElementById("incomingTargetRoot").value.trim();
  if (!inc) {
    toast("لطفاً مسیر پوشه فایل‌های جدید (Downloads) را وارد کنید.", "warn");
    return;
  }
  try {
    const data = await api("/api/organizer/preview", {
      method: "POST",
      body: JSON.stringify({ incoming_folder: inc, target_root_folder: root }),
    });
    STATE.lastOrganizerPreview = data;
    const sum = data.summary;
    document.getElementById("incomingSummary").innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">کل فایل‌های جدید</div><div class="kpi-value">${sum.total}</div></div>
        <div class="kpi-card"><div class="kpi-label">انتقال به پوشه موجود</div><div class="kpi-value" style="color:var(--success);">${sum.move_to_existing}</div></div>
        <div class="kpi-card"><div class="kpi-label">ساخت پوشه جدید</div><div class="kpi-value" style="color:var(--info);">${sum.create_new_folder}</div></div>
        <div class="kpi-card"><div class="kpi-label">تکراری / نیازمند بررسی</div><div class="kpi-value" style="color:var(--accent);">${sum.skip_duplicate + sum.needs_review}</div></div>
      </div>
    `;
    document.getElementById("incomingPreviewPanel").style.display = "block";
    document.getElementById("incomingTable").innerHTML = renderOrganizerRows(data.items, false);
    document.getElementById("organizerTableWrap").innerHTML = renderOrganizerRows(data.items, true);
    document.getElementById("orgApplyBtn").disabled = !data.items.some((x) => x.action === "move_to_existing" || x.action === "create_new_folder");
    await loadOrganizerHistory();
    toast("پیش‌نمایش فایل‌های واقعی آماده شد (هیچ فایلی جابه‌جا نشد).");
  } catch (e) {
    toast(e.message, "err");
  }
}

async function loadOrganizerHistory() {
  const wrap = document.getElementById("organizerHistoryWrap");
  const undoBtn = document.getElementById("orgUndoBtn");
  if (!wrap) return;
  try {
    const data = await api("/api/organizer/history");
    const batches = data.batches || [];
    const latestActive = batches.find((b) => !b.undone_at);
    if (undoBtn) undoBtn.disabled = !latestActive;
    if (!batches.length) {
      wrap.innerHTML = `<div class="empty-state">هنوز هیچ انتقالی انجام نشده است.</div>`;
      return;
    }
    wrap.innerHTML = `
      <div class="table-wrap"><table>
        <thead><tr><th>زمان</th><th>تعداد فایل</th><th>مقصد</th><th>وضعیت</th><th>عملیات</th></tr></thead>
        <tbody>
          ${batches.map((b) => `
            <tr>
              <td style="white-space:nowrap;">${fmtDate(b.created_at)}</td>
              <td>${(b.moves || []).length} فایل</td>
              <td class="path-cell">${esc(b.target_root_folder)}</td>
              <td><span class="badge ${b.undone_at ? "badge-warn" : "badge-ok"}">${b.undone_at ? "برگردانده‌شده" : "قابل برگرداندن"}</span></td>
              <td>${b.undone_at ? "—" : `<button type="button" class="btn btn-sm org-undo-batch-btn" data-batch="${esc(b.batch_id)}">Undo</button>`}</td>
            </tr>`).join("")}
        </tbody>
      </table></div>`;
    wrap.querySelectorAll(".org-undo-batch-btn").forEach((btn) => {
      btn.addEventListener("click", () => confirmUndoBatch(btn.dataset.batch));
    });
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`;
  }
}

function confirmUndoBatch(batchId) {
  openConfirmModal(
    "برگرداندن انتقال فایل‌ها (Undo)",
    "آیا فایل‌های منتقل‌شده این عملیات به مسیر قبلی‌شان برگردانده شوند؟ (هیچ فایلی حذف یا بازنویسی نمی‌شود)",
    async () => {
      try {
        const res = await api("/api/organizer/undo", {
          method: "POST",
          body: JSON.stringify({ batch_id: batchId || undefined }),
        });
        toast(`${res.restored_count} فایل به مسیر اصلی برگردانده شد (${res.skipped_count} رد شد، ${res.error_count} خطا).`);
        await loadOrganizerHistory();
        loadDashboard();
      } catch (e) {
        toast(e.message, "err");
      }
    },
    "بله، برگردان"
  );
}

function renderOrganizerRows(items, selectable) {
  if (!items.length) return `<div class="empty-state">فایل رسانه‌ای جدیدی در این پوشه پیدا نشد.</div>`;
  const actionMap = {
    move_to_existing: ["پوشه موجود", "badge badge-ok"],
    create_new_folder: ["پوشه جدید", "badge badge-info"],
    skip_duplicate: ["تکراری (رد شود)", "badge badge-warn"],
    needs_review: ["نیاز به بررسی دستی", "badge badge-danger"],
  };
  return `
    <table>
      <thead>
        <tr>
          ${selectable ? "<th>تأیید</th>" : ""}
          <th>فایل فعلی</th>
          <th>اقدام پیشنهادی</th>
          <th>مقصد پیشنهادی</th>
          <th>دلیل انتخاب</th>
        </tr>
      </thead>
      <tbody>
        ${items.map((it, idx) => {
          const [al, ac] = actionMap[it.action] || [it.action, "badge"];
          const allowed = it.action === "move_to_existing" || it.action === "create_new_folder";
          return `<tr>
            ${selectable ? `<td><input type="checkbox" class="org-item-cb" data-idx="${idx}" ${allowed ? "checked" : "disabled"} style="width:17px;height:17px;"></td>` : ""}
            <td><strong>${esc(it.filename)}</strong><div class="path-cell">${esc(it.source_path)}</div></td>
            <td><span class="${ac}">${al}</span></td>
            <td><div class="path-cell" style="max-width:340px;">${esc(it.proposed_dest)}</div></td>
            <td style="font-size:12px;color:var(--text-muted);">${esc(it.reason)}</td>
          </tr>`;
        }).join("")}
      </tbody>
    </table>
  `;
}

/* --- Aliases --- */
async function loadAliases() {
  const q = document.getElementById("aliasSearchInput").value.trim();
  try {
    const data = await api(`/api/aliases?q=${encodeURIComponent(q)}`);
    const groups = data.groups || [];
    document.getElementById("aliasesListWrap").innerHTML = groups.length
      ? groups.map((g) => `
          <div style="padding:12px 0;border-bottom:1px solid var(--border);">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:7px;">
              <strong>${esc(g.media_title_en || g.group_key)} ${g.media_title_fa ? `— ${esc(g.media_title_fa)}` : ""}</strong>
              <span class="badge">${g.aliases.length} نام</span>
            </div>
            <div class="chip-row" style="margin-top:0;">
              ${g.aliases.map((a) => `
                <span class="badge ${a.source === "builtin" ? "badge-info" : a.source === "user" ? "badge-ok" : ""}" style="gap:6px;">
                  ${esc(a.text)}
                  <button data-del-alias="${a.id}" style="border:0;background:transparent;color:inherit;cursor:pointer;padding:0;font-weight:800;" title="حذف">×</button>
                </span>
              `).join("")}
            </div>
          </div>
        `).join("")
      : `<div class="empty-state">گروهی پیدا نشد.</div>`;

    document.querySelectorAll("[data-del-alias]").forEach((b) => {
      b.addEventListener("click", async () => {
        try {
          await api(`/api/aliases/${b.dataset.delAlias}`, { method: "DELETE" });
          toast("نام جایگزین حذف شد.");
          loadAliases();
        } catch (e) {
          toast(e.message, "err");
        }
      });
    });
  } catch (e) {
    toast(e.message, "err");
  }
}

/* --- Posters --- */
async function loadPostersView() {
  const missingOnly = document.getElementById("posterMissingOnly").checked;
  try {
    const data = await api(`/api/media?missing_poster=${missingOnly}`);
    const grid = document.getElementById("postersMediaGrid");
    if (!data.items?.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">موردی برای مدیریت پوستر در این فیلتر نیست.</div>`;
      return;
    }
    grid.innerHTML = data.items.map((m) => `
      <div class="media-card">
        <div class="poster-box">
          ${m.poster_path ? `<img src="/api/media/${m.id}/poster-image" alt="${esc(m.title_en || m.title_fa)}">` : "بدون پوستر"}
        </div>
        <div class="media-body">
          <div class="media-title">${esc(m.title_en || m.title_fa)}</div>
          <div class="media-sub">${esc(m.title_fa || "")}</div>
          <div class="btn-row" style="margin-top:auto;padding-top:8px;">
            <button class="btn btn-sm btn-primary poster-find-btn" data-id="${m.id}" data-en="${esc(m.title_en)}" data-fa="${esc(m.title_fa)}" data-type="${esc(m.media_type)}" data-year="${m.year || ""}">جست‌وجوی آنلاین</button>
            <label class="btn btn-sm" style="cursor:pointer;">آپلود دستی<input type="file" accept="image/*" class="poster-upload-input" data-id="${m.id}" hidden></label>
          </div>
        </div>
      </div>
    `).join("");

    grid.querySelectorAll(".poster-find-btn").forEach((b) => {
      b.addEventListener("click", () => searchOnlinePosterModal(Number(b.dataset.id), b.dataset.en, b.dataset.fa, b.dataset.type, b.dataset.year ? Number(b.dataset.year) : null));
    });
    grid.querySelectorAll(".poster-upload-input").forEach((inp) => {
      inp.addEventListener("change", async () => {
        if (!inp.files?.length) return;
        const fd = new FormData();
        fd.append("file", inp.files[0]);
        try {
          await api(`/api/posters/upload/${inp.dataset.id}`, { method: "POST", body: fd });
          toast("پوستر دستی ذخیره شد.");
          loadPostersView();
        } catch (e) {
          toast(e.message, "err");
        }
      });
    });
  } catch (e) {
    toast(e.message, "err");
  }
}

async function searchOnlinePosterModal(mediaId, en, fa, type, year) {
  openModal("جست‌وجوی آنلاین پوستر", `<div class="empty-state">در حال جست‌وجو در AniList / Kitsu / Open Library / TMDB...</div>`);
  try {
    const res = await api("/api/posters/search", {
      method: "POST",
      body: JSON.stringify({ title_en: en, title_fa: fa, media_type: type, year }),
    });
    const html = `
      <div class="alert">${esc(res.message)}</div>
      <div class="poster-candidates">
        ${(res.candidates || []).map((c, i) => `
          <div class="poster-cand">
            <img src="${esc(c.poster_url)}" alt="${esc(c.title)}">
            <div class="poster-cand-body">
              <strong>${esc(c.title)}</strong>
              <span style="color:var(--text-muted);">${esc(c.provider)} · ${c.year || "—"}</span>
              <span class="badge badge-warn">تطابق ${c.confidence}</span>
              <button class="btn btn-sm btn-primary pick-poster-btn" data-idx="${i}" style="margin-top:auto;">تأیید و ذخیره پوستر</button>
            </div>
          </div>
        `).join("")}
      </div>
    `;
    document.getElementById("modalBody").innerHTML = html;
    document.querySelectorAll(".pick-poster-btn").forEach((b) => {
      b.addEventListener("click", async () => {
        const c = res.candidates[Number(b.dataset.idx)];
        try {
          await api("/api/posters/attach", {
            method: "POST",
            body: JSON.stringify({
              media_item_id: mediaId,
              poster_url: c.poster_url,
              provider: c.provider,
              external_id: c.external_id,
              overview: c.overview || "",
            }),
          });
          toast("پوستر تأییدشده ذخیره شد.");
          closeModal();
          loadPostersView();
        } catch (e) {
          toast(e.message, "err");
        }
      });
    });
  } catch (e) {
    document.getElementById("modalBody").innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`;
  }
}

/* --- Episodes Report --- */
async function loadEpisodesOverview() {
  const onlyIssues = document.getElementById("episodesIssuesOnly").checked;
  try {
    const data = await api(`/api/episodes/overview?only_issues=${onlyIssues}`);
    const reports = data.reports || [];
    const wrap = document.getElementById("episodesReportWrap");
    if (!reports.length) {
      wrap.innerHTML = `<div class="empty-state">موردی یافت نشد.</div>`;
      return;
    }
    wrap.innerHTML = reports.map((r) => `
      <div class="alert ${r.total_missing_episodes || (r.chapters && r.chapters.missing_chapters.length) ? "alert-warn" : ""}" style="margin-bottom:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <strong>${esc(r.media_item.title_en || r.media_item.title_fa)} ${r.media_item.title_fa && r.media_item.title_en ? `— ${esc(r.media_item.title_fa)}` : ""}</strong>
          <div class="btn-row">
            <span class="badge">${r.total_files} فایل</span>
            ${r.is_split_across_folders ? '<span class="badge badge-info">پخش‌شده در چند پوشه</span>' : ""}
            ${r.total_duplicate_episodes ? `<span class="badge badge-warn">${r.total_duplicate_episodes} قسمت تکراری</span>` : ""}
            ${r.total_missing_episodes ? `<span class="badge badge-danger">${r.total_missing_episodes} قسمت گم‌شده</span>` : ""}
          </div>
        </div>
        ${r.seasons.map((s) => `
          <div style="font-size:12px;margin-top:6px;">
            فصل ${s.season}: موجود <code>${s.present_ranges.join(", ")}</code>
            ${s.missing_ranges.length ? ` | ناقص: <strong style="color:var(--danger);">${s.missing_ranges.join(", ")}</strong>` : " | کامل تا آخرین قسمت"}
          </div>`).join("")}
        ${r.chapters ? `
          <div style="font-size:12px;margin-top:6px;">
            چپترهای مانهوا/مانگا (${r.chapters.archive_files_count} فایل آرشیو): موجود <code>${r.chapters.present_ranges.join(", ")}</code>
            ${r.chapters.missing_ranges.length ? ` | ناقص: <strong style="color:var(--danger);">${r.chapters.missing_ranges.join(", ")}</strong>` : ""}
          </div>` : ""}
      </div>
    `).join("");
  } catch (e) {
    toast(e.message, "err");
  }
}

/* --- Logs & Errors --- */
async function loadLogsView() {
  const wrap = document.getElementById("logsTabContent");
  try {
    if (STATE.logTab === "activity") {
      const data = await api("/api/logs?limit=120");
      wrap.innerHTML = data.logs.length
        ? `<table><thead><tr><th>زمان</th><th>دسته</th><th>پیام</th></tr></thead><tbody>
          ${data.logs.map((l) => `<tr><td style="white-space:nowrap;">${fmtDate(l.created_at)}</td><td><span class="badge ${l.level === "error" ? "badge-danger" : l.level === "action" ? "badge-ok" : ""}">${esc(l.category)}</span></td><td>${esc(l.message)}</td></tr>`).join("")}
          </tbody></table>`
        : `<div class="empty-state">فعالیتی ثبت نشده است.</div>`;
    } else {
      const data = await api("/api/errors?limit=120");
      wrap.innerHTML = data.errors.length
        ? `<table><thead><tr><th>زمان</th><th>درایو</th><th>مسیر</th><th>خطا</th></tr></thead><tbody>
          ${data.errors.map((er) => `<tr><td style="white-space:nowrap;">${fmtDate(er.created_at)}</td><td>${esc(er.drive_label || "—")}</td><td class="path-cell">${esc(er.path)}</td><td style="color:var(--danger);">${esc(er.message)}</td></tr>`).join("")}
          </tbody></table>`
        : `<div class="empty-state">هیچ خطای اسکنی ثبت نشده است.</div>`;
    }
  } catch (e) {
    toast(e.message, "err");
  }
}

/* --- One-Click Auto-Scan --- */
async function runOneClickAutoScan(queryOverride = null) {
  const input = document.getElementById("autoScanInput");
  if (queryOverride !== null) input.value = queryOverride;
  const q = input.value.trim();
  const box = document.getElementById("autoScanResultBox");
  if (!q) {
    toast("لطفاً نام درایو (مثل D:) یا نام اثر را وارد کنید.", "warn");
    return;
  }
  box.style.display = "block";
  box.innerHTML = `<div class="alert">در حال اسکن و بررسی خودکار «${esc(q)}»...</div>`;
  try {
    const res = await api("/api/auto-scan", {
      method: "POST",
      body: JSON.stringify({ query: q }),
    });
    const drv = res.matched_drive;
    const s = res.search || {};
    const eps = res.episode_summaries || [];
    const results = s.results || [];
    const scanAlertClass = res.scan_error
      ? "alert-danger"
      : res.scan_started
        ? "alert-ok"
        : results.length
          ? "alert-ok"
          : "alert-warn";
    const drvNote = drv
      ? res.scan_error
        ? `<strong>درایو <bdi dir="ltr">${esc(drv.label)}</bdi> (<bdi dir="ltr">${esc(drv.path)}</bdi>) اسکن نشد:</strong> ${esc(res.scan_error)} — `
        : res.scan_started
          ? `<strong>اسکن واقعی درایو <bdi dir="ltr">${esc(drv.label)}</bdi> (<bdi dir="ltr">${esc(drv.path)}</bdi>) آغاز شد.</strong> — `
          : `<strong>نتایج ایندکس‌شدهٔ درایو <bdi dir="ltr">${esc(drv.label)}</bdi> (<bdi dir="ltr">${esc(drv.path)}</bdi>):</strong> — `
      : "";
    box.innerHTML = `
      <div class="alert ${scanAlertClass}" style="margin-bottom:10px;">
        ${drvNote}${esc(s.message || "بررسی انجام شد.")}
      </div>
      ${results.length ? `
        <div class="step-timeline">
          ${results.slice(0, 6).map((r) => {
            const ep = eps.find((e) => e.id === r.id);
            const path = r.locations?.[0]?.folder_path || "";
            return `
              <div class="step-card">
                <div style="min-width:0;flex:1;">
                  <div class="step-card-title">${esc(r.title_en || r.title_fa)} ${r.title_fa && r.title_en ? `— ${esc(r.title_fa)}` : ""}</div>
                  <div class="step-card-detail">
                    <span class="path-cell" style="max-width:none;display:inline;">${esc(path)}</span>
                  </div>
                </div>
                <div class="btn-row">
                  <span class="badge">${r.file_count} فایل</span>
                  ${ep?.missing_episodes ? `<span class="badge badge-danger">${ep.missing_episodes} قسمت ناقص</span>` : ""}
                  ${ep?.missing_chapters ? `<span class="badge badge-danger">${ep.missing_chapters} چپتر ناقص</span>` : ""}
                  ${ep?.duplicate_episodes ? `<span class="badge badge-warn">${ep.duplicate_episodes} تکراری</span>` : ""}
                  ${path ? `<button type="button" class="copy-mini-btn" data-copy-text="${esc(path)}">کپی مسیر</button>` : ""}
                  <button type="button" class="btn btn-sm autoscan-detail-btn" data-id="${r.id}">جزئیات</button>
                </div>
              </div>`;
          }).join("")}
        </div>
      ` : ""}
    `;
    box.querySelectorAll(".autoscan-detail-btn").forEach((b) => {
      b.addEventListener("click", () => showMediaDetailModal(Number(b.dataset.id)));
    });
    loadDashboard();
    toast(res.scan_error ? res.scan_error : res.scan_started ? "اسکن واقعی آغاز شد." : "بررسی انجام شد.", res.scan_error ? "err" : "ok");
  } catch (e) {
    box.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`;
    toast(e.message, "err");
  }
}

/* --- All-in-One Automated Tools View --- */
async function loadToolsTab(tabName) {
  STATE.toolTab = tabName || "autopilot";
  document.querySelectorAll("#toolsTabBar .tool-tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tooltab === STATE.toolTab);
  });
  const wrap = document.getElementById("toolsTabContent");
  wrap.innerHTML = `<div class="empty-state">در حال بارگذاری...</div>`;

  try {
    if (STATE.toolTab === "autopilot") {
      const data = await api("/api/tools/autopilot");
      const cfg = data.config || {};
      wrap.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-label">آماده مرتب‌سازی سال</div><div class="kpi-value">${data.sort}</div></div>
          <div class="kpi-card"><div class="kpi-label">نام‌های نیازمند اصلاح</div><div class="kpi-value">${data.fixnames?.count ?? 0}</div></div>
          <div class="kpi-card"><div class="kpi-label">گروه‌های تکراری</div><div class="kpi-value">${data.dupes?.total_groups ?? 0}</div></div>
          <div class="kpi-card"><div class="kpi-label">وضعیت تلگرام</div><div class="kpi-value" style="font-size:15px;padding-top:6px;">${data.telegram_ready ? "آماده" : "نیاز به API"}</div><div class="kpi-sub">${data.channels_count} کانال</div></div>
        </div>
        <div class="panel" style="background:var(--bg-elevated);margin-bottom:14px;">
          <div class="form-row">
            <div class="field">
              <label>مقصد فایل‌های جدید (new_in)</label>
              <input type="text" id="apNewIn" value="${esc(cfg.new_in || "در حال پخش")}">
            </div>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;padding-bottom:8px;">
              <input type="checkbox" id="apDupes" ${cfg.dupes ? "checked" : ""}> بررسی پوشه‌های تکراری
            </label>
            <label style="display:flex;align-items:center;gap:6px;padding-bottom:8px;opacity:0.65;" title="${esc(data.telegram_reason || "ماژول MTProto در این نسخه فعال نیست")}">
              <input type="checkbox" id="apFetch" disabled> دانلود تلگرام (غیرفعال — MTProto نصب نیست)
            </label>
            <button type="button" class="btn" id="apSaveBtn">ذخیره تنظیمات</button>
            <button type="button" class="btn btn-primary" id="apPreviewBtn">پیش‌نمایش بررسی</button>
            <button type="button" class="btn btn-success" id="apRunBtn">اجرای بررسی ایمن</button>
          </div>
        </div>
        <div id="apStepsOut"></div>
      `;
      document.getElementById("apSaveBtn").addEventListener("click", async () => {
        await api("/api/tools/autopilot", {
          method: "PATCH",
          body: JSON.stringify({
            new_in: document.getElementById("apNewIn").value.trim(),
            dupes: document.getElementById("apDupes").checked,
            fetch: false,
          }),
        });
        toast("تنظیمات اتوپایلوت ذخیره شد.");
      });
      const runAp = async (preview) => {
        const res = await api("/api/tools/autopilot/run", {
          method: "POST",
          body: JSON.stringify({ preview }),
        });
        document.getElementById("apStepsOut").innerHTML = `
          <div class="step-timeline">
            ${(res.steps || []).map((st) => `
              <div class="step-card">
                <div>
                  <div class="step-card-title">${esc(st.name)}</div>
                  <div class="step-card-detail">${esc(st.detail)}</div>
                </div>
                <span class="badge ${st.status.includes("نیاز") || st.status.includes("غیرفعال") || st.status.includes("پیش‌نمایش") ? "badge-warn" : "badge-ok"}">${esc(st.status)}</span>
              </div>`).join("")}
          </div>`;
        toast(preview ? "پیش‌نمایش بررسی اتوپایلوت آماده شد." : "گزارش بررسی ایمن اتوپایلوت ثبت شد.");
      };
      document.getElementById("apPreviewBtn").addEventListener("click", () => runAp(true));
      document.getElementById("apRunBtn").addEventListener("click", () => runAp(false));
      return;
    }

    if (STATE.toolTab === "sort") {
      const data = await api("/api/tools/sort-preview");
      const items = data.items || [];
      wrap.innerHTML = items.length ? `
        <div class="table-wrap"><table>
          <thead><tr><th>عنوان اثر</th><th>سال</th><th>دسته پیشنهادی</th><th>مسیر فعلی</th><th>کپی</th></tr></thead>
          <tbody>${items.map((it) => `
            <tr>
              <td><strong>${esc(it.title)}</strong></td>
              <td>${it.year || "—"}</td>
              <td><span class="badge ${it.can_sort ? "badge-ok" : "badge-warn"}">${esc(it.suggested_bucket)}</span></td>
              <td class="path-cell">${esc(it.current_folder)}</td>
              <td><button type="button" class="copy-mini-btn" data-copy-text="${esc(it.current_folder)}">کپی</button></td>
            </tr>`).join("")}
          </tbody>
        </table></div>` : `<div class="empty-state">موردی برای مرتب‌سازی یافت نشد.</div>`;
      return;
    }

    if (STATE.toolTab === "clean") {
      const data = await api("/api/tools/clean-preview");
      const s = data.summary || {};
      const stMap = { good: ["سالم", "badge-ok"], broken: ["خراب / ناتمام", "badge-danger"], duplicate: ["تکراری", "badge-warn"] };
      wrap.innerHTML = `
        ${!data.available ? `<div class="alert alert-warn" style="margin-bottom:12px;">${esc(data.message || "پوشه دانلودها تنظیم نشده است.")}</div>` : data.folder ? `<div class="alert alert-info" style="margin-bottom:12px;">پوشه بررسی‌شده: <bdi dir="ltr">${esc(data.folder)}</bdi> (فقط‌خواندنی — هیچ فایلی حذف نمی‌شود)</div>` : ""}
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-label">کل فایل‌های بررسی‌شده</div><div class="kpi-value">${s.total ?? 0}</div></div>
          <div class="kpi-card"><div class="kpi-label">سالم</div><div class="kpi-value" style="color:var(--success);">${s.good ?? 0}</div></div>
          <div class="kpi-card"><div class="kpi-label">خراب / ناتمام</div><div class="kpi-value" style="color:var(--danger);">${s.broken ?? 0}</div></div>
          <div class="kpi-card"><div class="kpi-label">تکراری</div><div class="kpi-value" style="color:var(--accent);">${s.duplicate ?? 0}</div></div>
        </div>
        ${(data.files || []).length ? `<div class="table-wrap"><table>
          <thead><tr><th>نام فایل</th><th>حجم</th><th>وضعیت</th><th>توضیح</th></tr></thead>
          <tbody>${(data.files || []).map((f) => {
            const [lbl, cls] = stMap[f.status] || [f.status, ""];
            return `<tr><td class="ltr">${esc(f.name)}</td><td>${fmtBytes(f.size_bytes)}</td><td><span class="badge ${cls}">${lbl}</span></td><td>${esc(f.reason)}</td></tr>`;
          }).join("")}</tbody>
        </table></div>` : `<div class="empty-state">${esc(data.message || "فایلی در پوشه دانلودها یافت نشد.")}</div>`}`;
      return;
    }

    if (STATE.toolTab === "fixnames") {
      const data = await api("/api/tools/fixnames-preview");
      const items = data.items || [];
      wrap.innerHTML = items.length ? `
        <div class="alert alert-ok">${data.count} نام پوشه نیازمند اصلاح و تمیزسازی شناسایی شد (پیش‌نمایش ایمن).</div>
        <div class="table-wrap"><table>
          <thead><tr><th>نام فعلی</th><th>نام پیشنهادی تمیز</th><th>کپی</th></tr></thead>
          <tbody>${items.map((it) => `
            <tr>
              <td class="ltr">${esc(it.old_name)}</td>
              <td><strong class="bidi-ltr" style="color:var(--success);">${esc(it.new_name)}</strong></td>
              <td><button type="button" class="copy-mini-btn" data-copy-text="${esc(it.new_name)}">کپی نام جدید</button></td>
            </tr>`).join("")}
          </tbody>
        </table></div>` : `<div class="empty-state">همه نام‌های پوشه‌ها تمیز هستند.</div>`;
      return;
    }

    if (STATE.toolTab === "dupes") {
      const data = await api("/api/tools/dupes-preview");
      const groups = data.groups || [];
      wrap.innerHTML = groups.length ? groups.map((g) => `
        <div class="alert alert-warn" style="margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
            <strong>${esc(g.keep.title)}</strong>
            <span class="badge badge-warn">پخش‌شده در ${1 + g.merge_from.length} پوشه</span>
          </div>
          <div style="font-size:12px;">نگه‌داشتن اصلی: <bdi dir="ltr">${esc(g.keep.folder)}</bdi> (${g.keep.file_count} فایل)</div>
          ${g.merge_from.map((mf) => `<div style="font-size:12px;color:var(--text-muted);margin-top:3px;">پیشنهاد ادغام از: <bdi dir="ltr">${esc(mf.folder)}</bdi> (${mf.file_count} فایل)</div>`).join("")}
        </div>`).join("") : `<div class="empty-state">هیچ پوشه تکراری یا پخش‌شده‌ای یافت نشد.</div>`;
      return;
    }

    if (STATE.toolTab === "missing") {
      wrap.innerHTML = `
        <div class="form-row" style="margin-bottom:14px;">
          <div class="field" style="max-width:200px;">
            <label>سال یا بازه سال (مثل 2026 یا 2023-2026)</label>
            <input type="text" id="missYearInput" class="ltr" value="2026">
          </div>
          <div class="field" style="max-width:180px;">
            <label>حداقل محبوبیت</label>
            <input type="number" id="missPopInput" value="3000" min="0">
          </div>
          <button type="button" class="btn btn-primary" id="missCheckBtn">بررسی از AniList</button>
        </div>
        <div id="missResultsBox"><div class="empty-state">روی دکمه «بررسی از AniList» کلیک کنید.</div></div>`;
      document.getElementById("missCheckBtn").addEventListener("click", async () => {
        const out = document.getElementById("missResultsBox");
        out.innerHTML = `<div class="empty-state">در حال دریافت اطلاعات زنده از AniList...</div>`;
        try {
          const y = document.getElementById("missYearInput").value.trim() || "2026";
          const p = document.getElementById("missPopInput").value || "3000";
          const res = await api(`/api/tools/missing?year=${encodeURIComponent(y)}&min_pop=${encodeURIComponent(p)}`);
          if (res.message) {
            out.innerHTML = `<div class="alert alert-warn">${esc(res.message)}</div>`;
            return;
          }
          out.innerHTML = `
            <div class="alert alert-ok">منبع: ${esc(res.source)} — از ${res.total_checked} عنوان، <strong>${res.missing_count}</strong> انیمه در آرشیو شما نیست.</div>
            <div class="table-wrap"><table>
              <thead><tr><th>عنوان</th><th>فرمت</th><th>قسمت</th><th>امتیاز</th><th>وضعیت</th><th>کپی</th></tr></thead>
              <tbody>${(res.missing || []).map((it) => `
                <tr>
                  <td><strong>${esc(it.title_english || it.title_romaji)}</strong>${it.title_english && it.title_romaji ? `<div style="font-size:11px;color:var(--text-muted);">${esc(it.title_romaji)}</div>` : ""}</td>
                  <td>${esc(it.format)}</td>
                  <td>${it.episodes ?? "—"}</td>
                  <td>${it.score ?? "—"}</td>
                  <td><span class="badge">${esc(it.status)}</span></td>
                  <td><button type="button" class="copy-mini-btn" data-copy-text="${esc(it.title_english || it.title_romaji)}">کپی</button></td>
                </tr>`).join("")}
              </tbody>
            </table></div>`;
        } catch (e) {
          out.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`;
        }
      });
      return;
    }

    if (STATE.toolTab === "marveldc") {
      wrap.innerHTML = `
        <div class="form-row" style="margin-bottom:14px;">
          <div class="field" style="max-width:170px;">
            <label>شرکت</label>
            <select id="mdcCompany">
              <option value="">همه (Marvel و DC)</option>
              <option value="DC">DC</option>
              <option value="Marvel">Marvel</option>
            </select>
          </div>
          <div class="field" style="max-width:170px;">
            <label>نوع</label>
            <select id="mdcType">
              <option value="">سریال و فیلم</option>
              <option value="series">فقط سریال</option>
              <option value="movie">فقط فیلم</option>
            </select>
          </div>
          <button type="button" class="btn btn-primary" id="mdcLoadBtn">بررسی لیست</button>
        </div>
        <div id="mdcOut"></div>`;
      const loadMdc = async () => {
        const c = document.getElementById("mdcCompany").value;
        const t = document.getElementById("mdcType").value;
        const res = await api(`/api/tools/marveldc?only=${encodeURIComponent(c)}&type=${encodeURIComponent(t)}`);
        document.getElementById("mdcOut").innerHTML = `
          <div class="alert alert-info">از مجموع ${res.total} عنوان، <strong>${res.missing_count}</strong> عنوان در آرشیو شما پیدا نشد (${res.owned_count} عنوان موجود است).</div>
          <div class="table-wrap"><table>
            <thead><tr><th>شرکت</th><th>نوع</th><th>سال</th><th>عنوان</th><th>کپی</th></tr></thead>
            <tbody>${(res.missing || []).map((m) => `
              <tr>
                <td><span class="badge ${m.company === "DC" ? "badge-info" : "badge-danger"}">${esc(m.company)}</span></td>
                <td>${m.kind === "S" ? "سریال" : "فیلم"}</td>
                <td>${m.year}</td>
                <td><strong class="bidi-ltr">${esc(m.title)}</strong></td>
                <td><button type="button" class="copy-mini-btn" data-copy-text="${esc(m.title)}">کپی</button></td>
              </tr>`).join("")}
            </tbody>
          </table></div>`;
      };
      document.getElementById("mdcLoadBtn").addEventListener("click", loadMdc);
      await loadMdc();
      return;
    }

    if (STATE.toolTab === "airing") {
      wrap.innerHTML = `<div class="empty-state">در حال دریافت وضعیت پخش هفتگی از AniList...</div>`;
      const res = await api("/api/tools/airing");
      const rows = res.results || [];
      wrap.innerHTML = rows.length ? `
        <div class="table-wrap"><table>
          <thead><tr><th>عنوان</th><th>وضعیت پخش</th><th>فایل موجود</th><th>قسمت کل</th><th>قسمت بعدی</th></tr></thead>
          <tbody>${rows.map((r) => `
            <tr>
              <td><strong>${esc(r.title)}</strong>${r.title_fa ? `<div style="font-size:11px;color:var(--text-muted);">${esc(r.title_fa)}</div>` : ""}</td>
              <td><span class="badge ${r.status === "در حال پخش" ? "badge-ok" : "badge-info"}">${esc(r.status)}</span></td>
              <td>${r.have_files}</td>
              <td>${r.episodes ?? "—"}</td>
              <td>${esc(r.next_episode)}</td>
            </tr>`).join("")}
          </tbody>
        </table></div>` : `<div class="empty-state">انیمه‌ای برای بررسی وضعیت پخش یافت نشد.</div>`;
    }
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`;
  }
}

/* --- Settings & Telegram --- */
function renderTelegramPanel(tData) {
  STATE.tgChannels = tData.channels || [];
  document.getElementById("telegramModuleBadge").textContent = "غیرفعال (MTProto نصب نیست)";
  document.getElementById("telegramModuleBadge").className = "badge badge-warn";

  const idBadge = document.getElementById("tgApiIdBadge");
  const hashBadge = document.getElementById("tgApiHashBadge");
  if (idBadge) {
    idBadge.textContent = tData.api_id_configured ? `ثبت‌شده (${tData.api_id_value})` : "ثبت‌نشده";
    idBadge.className = tData.api_id_configured ? "badge badge-ok" : "badge";
  }
  if (hashBadge) {
    hashBadge.textContent = tData.api_hash_configured ? `ثبت‌شده (${tData.api_hash_masked})` : "ثبت‌نشده";
    hashBadge.className = tData.api_hash_configured ? "badge badge-ok" : "badge";
  }
  const proxyEl = document.getElementById("tgProxyInput");
  if (proxyEl && !proxyEl.value && tData.proxy) proxyEl.value = tData.proxy;

  const cntEl = document.getElementById("tgChannelsCount");
  if (cntEl) cntEl.textContent = String(STATE.tgChannels.length);

  const grid = document.getElementById("tgChannelsGrid");
  if (grid) {
    grid.innerHTML = STATE.tgChannels.map((ch) => `
      <span class="channel-chip">
        <code>@${esc(ch)}</code>
        <button type="button" class="channel-chip-btn" data-copy-text="@${esc(ch)}" title="کپی">⧉</button>
        <button type="button" class="channel-chip-btn del" data-del-channel="${esc(ch)}" title="حذف">×</button>
      </span>
    `).join("");
    grid.querySelectorAll("[data-del-channel]").forEach((b) => {
      b.addEventListener("click", async () => {
        try {
          await api(`/api/telegram/channels/${encodeURIComponent(b.dataset.delChannel)}`, { method: "DELETE" });
          loadSettingsView();
          toast("کانال از فهرست حذف شد.");
        } catch (e) {
          toast(e.message, "err");
        }
      });
    });
  }

  const srcWrap = document.getElementById("telegramSourcesWrap");
  if (srcWrap) {
    srcWrap.innerHTML = (tData.sources || []).length
      ? `<table><thead><tr><th>عنوان</th><th>نوع</th><th>آیدی / آدرس</th><th>حالت</th><th>حذف</th></tr></thead><tbody>
        ${tData.sources.map((x) => `<tr><td>${esc(x.title)}</td><td>${esc(x.source_type)}</td><td class="ltr">${esc(x.identifier)}</td><td><span class="badge badge-ok">فقط‌خواندنی</span></td><td><button class="btn btn-sm btn-danger tg-del-btn" data-id="${x.id}">حذف</button></td></tr>`).join("")}
        </tbody></table>`
      : `<div style="font-size:12.5px;color:var(--text-muted);">هنوز منبع دلخواهی ثبت نشده است.</div>`;
    srcWrap.querySelectorAll(".tg-del-btn").forEach((b) => {
      b.addEventListener("click", async () => {
        await api(`/api/telegram/sources/${b.dataset.id}`, { method: "DELETE" });
        loadSettingsView();
      });
    });
  }
}

async function loadSettingsView() {
  try {
    const [sData, tData] = await Promise.all([api("/api/settings"), api("/api/telegram/status")]);
    const st = sData.settings || {};
    ["folder_template", "poster_filename", "incoming_folder", "tmdb_api_key", "fuzzy_threshold", "preferred_quality"].forEach((k) => {
      const el = document.getElementById(`set-${k}`);
      if (el) el.value = st[k] ?? "";
    });
    ["read_only_mode", "online_lookup_enabled", "save_secondary_poster"].forEach((k) => {
      const el = document.getElementById(`set-${k}`);
      if (el) el.checked = (st[k] || "").toLowerCase() === "true";
    });
    renderTelegramPanel(tData);
  } catch (e) {
    toast(e.message, "err");
  }
}

/* --- Event Bindings --- */
function init() {
  // Navigation
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  document.addEventListener("click", (e) => {
    const gotoBtn = e.target.closest("[data-goto]");
    if (gotoBtn) {
      switchView(gotoBtn.dataset.goto, gotoBtn.dataset.tooltab || null);
      return;
    }
    const copySrc = e.target.closest("[data-copy-source]");
    if (copySrc) {
      const el = document.getElementById(copySrc.dataset.copySource);
      copyText(el ? el.value : "");
      return;
    }
    const copyTxt = e.target.closest("[data-copy-text]");
    if (copyTxt) {
      copyText(copyTxt.dataset.copyText);
      return;
    }
    const pasteTgt = e.target.closest("[data-paste-target]");
    if (pasteTgt) {
      pasteInto(document.getElementById(pasteTgt.dataset.pasteTarget));
      return;
    }
    const clearTgt = e.target.closest("[data-clear-target]");
    if (clearTgt) {
      const el = document.getElementById(clearTgt.dataset.clearTarget);
      if (el) {
        el.value = "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.focus();
      }
      return;
    }
    const togglePass = e.target.closest("[data-toggle-pass]");
    if (togglePass) {
      const el = document.getElementById(togglePass.dataset.togglePass);
      if (el) {
        const show = el.type === "password";
        el.type = show ? "text" : "password";
        togglePass.textContent = show ? "مخفی" : "نمایش";
      }
    }
  });
  document.getElementById("mobileMenuBtn").addEventListener("click", () => {
    document.getElementById("sidebar").classList.toggle("open");
  });

  // Language (9 languages, RTL & LTR)
  populateLangSelectors();
  applyLanguage(STATE.lang, false);
  const onLangChange = (val) => {
    applyLanguage(val, true);
    toast(t("toast_lang_changed"));
  };
  document.getElementById("langSelect")?.addEventListener("change", (e) => onLangChange(e.target.value));
  document.getElementById("set-language")?.addEventListener("change", (e) => onLangChange(e.target.value));

  // Theme (Day / Night) & Color Palettes
  applyTheme(localStorage.getItem("smam_theme") || "dark");
  applyPalette(localStorage.getItem("smam_palette") || "amber");
  const toggleTheme = () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
    toast(next === "light" ? t("toast_theme_light") : t("toast_theme_dark"));
  };
  document.getElementById("themeToggleBtn").addEventListener("click", toggleTheme);
  document.getElementById("topbarThemeBtn")?.addEventListener("click", toggleTheme);
  document.querySelectorAll(".palette-swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      applyPalette(sw.dataset.palette);
      toast(t("toast_palette_changed"));
    });
  });

  // Keyboard shortcuts & Export helpers
  document.getElementById("shortcutsHelpBtn")?.addEventListener("click", openShortcutsModal);
  document.getElementById("dashExportJsonBtn")?.addEventListener("click", exportArchiveJson);
  document.getElementById("dashExportMissingCsvBtn")?.addEventListener("click", exportMissingEpisodesCsv);
  document.getElementById("settingsExportJsonBtn")?.addEventListener("click", exportArchiveJson);
  document.getElementById("settingsExportCsvBtn")?.addEventListener("click", exportMissingEpisodesCsv);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
    const tag = document.activeElement?.tagName;
    if ((e.key === "/" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) && tag !== "INPUT" && tag !== "TEXTAREA") {
      e.preventDefault();
      const target = STATE.view === "search" ? document.getElementById("searchQueryInput") : document.getElementById("autoScanInput");
      target?.focus();
    }
  });

  // One-Click Auto-Scan
  document.getElementById("autoScanSubmitBtn")?.addEventListener("click", () => runOneClickAutoScan());
  document.getElementById("autoScanInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") runOneClickAutoScan();
  });
  document.querySelectorAll(".autoscan-chip").forEach((c) => {
    c.addEventListener("click", () => runOneClickAutoScan(c.dataset.q));
  });

  // All-in-One Tools tabs
  document.querySelectorAll("#toolsTabBar .tool-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => loadToolsTab(btn.dataset.tooltab));
  });

  // Modal close
  document.getElementById("modalCloseBtn").addEventListener("click", closeModal);
  document.getElementById("modalBackdrop").addEventListener("click", (e) => {
    if (e.target.id === "modalBackdrop") closeModal();
  });

  // Quick topbar scan
  document.getElementById("quickScanSelectedBtn").addEventListener("click", () => startScan([]));
  document.getElementById("bannerPauseBtn").addEventListener("click", async () => { await api("/api/scan/pause", { method: "POST" }); toast("درخواست توقف موقت ثبت شد."); });
  document.getElementById("bannerCancelBtn").addEventListener("click", async () => { await api("/api/scan/cancel", { method: "POST" }); toast("درخواست لغو ثبت شد."); });

  // Parse tester
  async function runParseTest() {
    const name = document.getElementById("parseTestInput").value.trim();
    if (!name) return;
    const out = document.getElementById("parseTestOutput");
    try {
      const p = await api("/api/parse-test", { method: "POST", body: JSON.stringify({ name, is_file: true }) });
      out.innerHTML = `
        <div class="chip-row">
          <span class="badge badge-info">نام انگلیسی: ${esc(p.title_en || "—")}</span>
          <span class="badge badge-ok">نام فارسی: ${esc(p.title_fa || "—")}</span>
          <span class="badge">سال: ${p.year || "—"}</span>
          <span class="badge">فصل: ${p.season ?? "—"}</span>
          <span class="badge">قسمت: ${p.episode ?? "—"}</span>
          <span class="badge">قسمت اصلی: ${p.abs_episode ?? "—"}</span>
          <span class="badge">بخش: ${p.part ?? "—"}</span>
          <span class="badge badge-warn">کیفیت: ${esc(p.quality || "—")}</span>
        </div>`;
    } catch (err) {
      out.innerHTML = `<div class="alert alert-danger">${esc(err?.message || "خطا در تحلیل نام فایل")}</div>`;
    }
  }
  document.getElementById("parseTestBtn").addEventListener("click", runParseTest);
  document.querySelectorAll(".parse-sample").forEach((c) => {
    c.addEventListener("click", () => {
      document.getElementById("parseTestInput").value = c.dataset.sample;
      runParseTest();
    });
  });

  // This PC Capabilities & Hidden Directory Input
  api("/api/system/capabilities")
    .then((c) => {
      STATE.nativePickerAvailable = Boolean(c.native_picker_available);
      STATE.platform = c.platform || "linux";
    })
    .catch(() => {});

  document.getElementById("hiddenDirPickerInput")?.addEventListener("change", (e) => {
    const fileList = Array.from(e.target?.files || []);
    if (!fileList.length) return;
    const firstRel = String(fileList[0].webkitRelativePath || fileList[0].name || "");
    const folderName = firstRel.includes("/") ? firstRel.split("/")[0] : "PickedFolder";
    const files = fileList.map((f) => ({
      name: f.name,
      size_bytes: f.size,
      relative_path: f.webkitRelativePath || f.name,
    }));
    if (STATE.pendingThisPcTarget?.onBrowserFilesPicked) {
      STATE.pendingThisPcTarget.onBrowserFilesPicked(folderName, files);
    }
  });

  // Drives actions
  document.getElementById("dashAddDriveBtn")?.addEventListener("click", () => pickFromThisPc("drive"));
  document.getElementById("dashAddFolderBtn")?.addEventListener("click", () => pickFromThisPc("folder"));
  document.getElementById("drivesPickThisPcBtn")?.addEventListener("click", () => pickFromThisPc("drive"));
  document.getElementById("drivesFormPickBtn")?.addEventListener("click", () => pickFromThisPc("drive"));
  document.getElementById("refreshDrivesBtn").addEventListener("click", async () => { await api("/api/drives/refresh", { method: "POST" }); loadDrives(); toast("فهرست درایوها به‌روزرسانی شد."); });
  document.getElementById("selectAllDrivesBtn").addEventListener("click", async () => { await api("/api/drives/select-all", { method: "POST", body: JSON.stringify({ selected: true }) }); loadDrives(); });
  document.getElementById("deselectAllDrivesBtn").addEventListener("click", async () => { await api("/api/drives/select-all", { method: "POST", body: JSON.stringify({ selected: false }) }); loadDrives(); });
  document.getElementById("scanSelectedDrivesBtn").addEventListener("click", () => startScan([]));
  document.querySelectorAll(".drive-letter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const letter = chip.dataset.letter;
      document.getElementById("customDrivePath").value = `${letter}\\`;
      const lblEl = document.getElementById("customDriveLabel");
      if (lblEl) lblEl.value = letter;
      const nameEl = document.getElementById("customDriveName");
      if (nameEl && !nameEl.value.trim()) nameEl.value = `درایو ${letter}`;
    });
  });
  document.getElementById("addCustomDriveBtn").addEventListener("click", async () => {
    const rawPath = document.getElementById("customDrivePath").value.trim();
    if (!rawPath) {
      pickFromThisPc("drive");
      return;
    }
    try {
      const res = await api("/api/drives/custom", {
        method: "POST",
        body: JSON.stringify({
          path: rawPath,
          label: document.getElementById("customDriveLabel")?.value.trim() || "",
          display_name: document.getElementById("customDriveName").value.trim(),
          total_gb: Number(document.getElementById("customDriveTotalGb")?.value) || undefined,
          media_hint: document.getElementById("customDriveHint").value,
          select: true,
        }),
      });
      document.getElementById("customDrivePath").value = "";
      if (document.getElementById("customDriveLabel")) document.getElementById("customDriveLabel").value = "";
      document.getElementById("customDriveName").value = "";
      if (document.getElementById("customDriveTotalGb")) document.getElementById("customDriveTotalGb").value = "";
      toast(`درایو ${res.drive.label} اضافه و انتخاب شد.`);
      loadDrives();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  // Folders & Multi-Folder Episode Linker (with This PC Picker)
  document.getElementById("folderAddPickThisPcBtn")?.addEventListener("click", () => pickFromThisPc("folder"));
  document.getElementById("folderPathPickBtn")?.addEventListener("click", () => pickFromThisPc("input", { targetInputId: "folderAddPath" }));
  document.getElementById("folderLinkPickThisPcBtn")?.addEventListener("click", () => pickFromThisPc("link_folder"));
  document.getElementById("incomingPickBtn")?.addEventListener("click", () => pickFromThisPc("input", { targetInputId: "incomingFolderInput" }));
  document.getElementById("incomingTargetPickBtn")?.addEventListener("click", () => pickFromThisPc("input", { targetInputId: "incomingTargetRoot" }));
  document.getElementById("settingsIncomingPickBtn")?.addEventListener("click", () => pickFromThisPc("input", { targetInputId: "set-incoming_folder" }));
  document.getElementById("addFolderSubmitBtn")?.addEventListener("click", handleAddFolder);
  document.getElementById("foldersRefreshBtn")?.addEventListener("click", loadFoldersView);
  document.getElementById("foldersClearSelBtn")?.addEventListener("click", () => {
    STATE.selectedFolders = [];
    document.getElementById("folderLinkPreviewOut").innerHTML = "";
    renderFoldersTable();
    renderFolderLinkRulesBox();
  });
  document.getElementById("folderLinkMode")?.addEventListener("change", renderFolderLinkRulesBox);
  document.getElementById("folderLinkPreviewBtn")?.addEventListener("click", runFolderLinkPreview);
  document.getElementById("folderLinkApplyBtn")?.addEventListener("click", runFolderLinkApply);

  // Search
  document.getElementById("searchSubmitBtn").addEventListener("click", () => runSearch());
  document.getElementById("searchQueryInput").addEventListener("keydown", (e) => { if (e.key === "Enter") runSearch(); });
  document.querySelectorAll(".search-chip").forEach((c) => c.addEventListener("click", () => runSearch(c.dataset.q)));

  // Media filters
  document.getElementById("mediaFilterType").addEventListener("change", loadMediaLibrary);
  document.getElementById("mediaFilterCompleteness").addEventListener("change", loadMediaLibrary);
  document.getElementById("mediaRefreshBtn").addEventListener("click", loadMediaLibrary);

  // Scanner controls
  document.getElementById("scannerStartBtn").addEventListener("click", () => startScan([], document.getElementById("scanTypeSelect").value));
  document.getElementById("scannerPauseBtn").addEventListener("click", async () => { await api("/api/scan/pause", { method: "POST" }); toast("درخواست توقف موقت ثبت شد."); });
  document.getElementById("scannerCancelBtn").addEventListener("click", async () => { await api("/api/scan/cancel", { method: "POST" }); toast("درخواست لغو ثبت شد."); });
  document.getElementById("scannerRefreshHistoryBtn").addEventListener("click", loadScannerView);

  // Incoming & Organizer
  document.getElementById("analyzeIncomingBtn").addEventListener("click", runIncomingPreview);
  document.getElementById("orgRunPreviewBtn").addEventListener("click", () => {
    if (!document.getElementById("incomingFolderInput").value.trim()) switchView("incoming");
    else runIncomingPreview();
  });
  document.getElementById("orgUndoBtn")?.addEventListener("click", () => confirmUndoBatch(null));
  document.getElementById("orgRefreshHistoryBtn")?.addEventListener("click", loadOrganizerHistory);
  document.getElementById("orgApplyBtn").addEventListener("click", async () => {
    if (!STATE.lastOrganizerPreview) return;
    const chosen = [];
    document.querySelectorAll(".org-item-cb:checked").forEach((cb) => {
      chosen.push(STATE.lastOrganizerPreview.items[Number(cb.dataset.idx)]);
    });
    if (!chosen.length) {
      toast("موردی برای انتقال انتخاب نشده است.", "warn");
      return;
    }
    openConfirmModal(
      "تأیید انتقال فایل‌ها",
      `آیا مطمئن هستید که ${chosen.length} فایل انتخاب‌شده به مسیرهای پیشنهادی منتقل شوند؟ (هیچ فایلی حذف یا بازنویسی نمی‌شود و امکان Undo وجود دارد)`,
      async () => {
        try {
          const res = await api("/api/organizer/apply", {
            method: "POST",
            body: JSON.stringify({
              items: chosen,
              user_confirmed: true,
              preview_id: STATE.lastOrganizerPreview.preview_id,
            }),
          });
          toast(`${res.moved_count} فایل با موفقیت منتقل شد (${res.skipped_count} رد شد، ${res.error_count} خطا).`);
          await loadOrganizerHistory();
          runIncomingPreview();
        } catch (e) {
          toast(e.message, "err");
        }
      },
      "بله، منتقل کن"
    );
  });

  // Aliases
  document.getElementById("aliasAddBtn").addEventListener("click", async () => {
    try {
      await api("/api/aliases", {
        method: "POST",
        body: JSON.stringify({
          primary_name: document.getElementById("aliasPrimaryInput").value.trim(),
          alias_name: document.getElementById("aliasSecondaryInput").value.trim(),
        }),
      });
      document.getElementById("aliasPrimaryInput").value = "";
      document.getElementById("aliasSecondaryInput").value = "";
      toast("نام جایگزین ذخیره شد.");
      loadAliases();
    } catch (e) {
      toast(e.message, "err");
    }
  });
  document.getElementById("aliasBulkImportBtn")?.addEventListener("click", async () => {
    const raw = document.getElementById("aliasBulkInput")?.value.trim() || "";
    if (!raw) return;
    try {
      const res = await api("/api/aliases/import", {
        method: "POST",
        body: JSON.stringify({ text: raw }),
      });
      document.getElementById("aliasBulkInput").value = "";
      toast(`${res.added} aliases imported.`);
      loadAliases();
    } catch (e) {
      toast(e.message, "err");
    }
  });
  document.getElementById("aliasSearchInput").addEventListener("input", loadAliases);

  // Posters & Episodes
  document.getElementById("posterMissingOnly").addEventListener("change", loadPostersView);
  document.getElementById("postersRefreshBtn").addEventListener("click", loadPostersView);
  document.getElementById("episodesIssuesOnly").addEventListener("change", loadEpisodesOverview);
  document.getElementById("episodesRefreshBtn").addEventListener("click", loadEpisodesOverview);

  // Logs tabs
  document.querySelectorAll("[data-logtab]").forEach((t) => {
    t.addEventListener("click", () => {
      STATE.logTab = t.dataset.logtab;
      document.querySelectorAll("[data-logtab]").forEach((x) => x.classList.toggle("active", x === t));
      loadLogsView();
    });
  });

  // Settings & Telegram
  document.getElementById("saveSettingsBtn").addEventListener("click", async () => {
    const values = {};
    ["folder_template", "poster_filename", "incoming_folder", "tmdb_api_key", "fuzzy_threshold", "preferred_quality"].forEach((k) => {
      values[k] = document.getElementById(`set-${k}`).value;
    });
    ["read_only_mode", "online_lookup_enabled", "save_secondary_poster"].forEach((k) => {
      values[k] = document.getElementById(`set-${k}`).checked ? "true" : "false";
    });
    try {
      await api("/api/settings", { method: "PATCH", body: JSON.stringify({ values }) });
      toast("تنظیمات ذخیره شد.");
      loadDashboard();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  document.getElementById("tgSaveCredsBtn")?.addEventListener("click", async () => {
    try {
      const apiId = document.getElementById("tgApiIdInput").value.trim();
      const apiHash = document.getElementById("tgApiHashInput").value.trim();
      const proxy = document.getElementById("tgProxyInput").value.trim();
      const res = await api("/api/telegram/config", {
        method: "POST",
        body: JSON.stringify({ api_id: apiId, api_hash: apiHash, proxy }),
      });
      document.getElementById("tgApiHashInput").value = "";
      renderTelegramPanel(res);
      document.getElementById("tgStatusInfoBox").textContent = res.message;
      toast("اطلاعات api_id و api_hash تلگرام با موفقیت در نشست ذخیره شد.");
    } catch (e) {
      toast(e.message, "err");
    }
  });

  document.getElementById("tgCheckStatusBtn")?.addEventListener("click", async () => {
    try {
      const res = await api("/api/telegram/status");
      renderTelegramPanel(res);
      const box = document.getElementById("tgStatusInfoBox");
      box.textContent = res.api_id_configured && res.api_hash_configured
        ? `آماده: api_id (${res.api_id_value}) و api_hash (${res.api_hash_masked}) ثبت شده‌اند و ${res.channels.length} کانال فعال است.`
        : "هنوز api_id یا api_hash وارد نشده است. هر دو را در کادرهای جداگانه بالا وارد و ذخیره کنید.";
      toast("وضعیت تلگرام بررسی شد.");
    } catch (e) {
      toast(e.message, "err");
    }
  });

  document.getElementById("tgClearCredsBtn")?.addEventListener("click", () => {
    openConfirmModal(
      "پاک کردن اطلاعات تلگرام",
      "آیا مطمئن هستید که api_id، api_hash و پراکسی ذخیره‌شده در این نشست پاک شوند؟",
      async () => {
        const res = await api("/api/telegram/config", { method: "DELETE" });
        document.getElementById("tgApiIdInput").value = "";
        document.getElementById("tgApiHashInput").value = "";
        document.getElementById("tgProxyInput").value = "";
        renderTelegramPanel(res);
        toast("اطلاعات اتصال تلگرام پاک شد.");
      },
      "بله، پاک شود"
    );
  });

  document.getElementById("tgImportChannelsBtn")?.addEventListener("click", async () => {
    const raw = document.getElementById("tgBulkChannelsInput").value.trim();
    if (!raw) {
      toast("لطفاً لینک یا آیدی کانال‌ها را وارد یا پیست کنید.", "warn");
      return;
    }
    try {
      const res = await api("/api/telegram/channels/import", {
        method: "POST",
        body: JSON.stringify({ text: raw }),
      });
      document.getElementById("tgBulkChannelsInput").value = "";
      loadSettingsView();
      toast(`${res.added} کانال جدید اضافه شد (مجموع: ${res.total}).`);
    } catch (e) {
      toast(e.message, "err");
    }
  });

  document.getElementById("tgCopyAllChannelsBtn")?.addEventListener("click", () => {
    copyText(STATE.tgChannels.map((c) => `@${c}`).join("\n"), "فهرست کانال‌ها");
  });

  document.getElementById("tgAddBtn").addEventListener("click", async () => {
    try {
      await api("/api/telegram/sources", {
        method: "POST",
        body: JSON.stringify({
          title: document.getElementById("tgTitle").value.trim(),
          source_type: document.getElementById("tgType").value,
          identifier: document.getElementById("tgIdentifier").value.trim(),
        }),
      });
      document.getElementById("tgTitle").value = "";
      document.getElementById("tgIdentifier").value = "";
      toast("منبع تلگرام/سایت ثبت شد.");
      loadSettingsView();
    } catch (e) {
      toast(e.message, "err");
    }
  });

  document.getElementById("releasesBuildBtn")?.addEventListener("click", handleBuildReleases);
  document.getElementById("releasesRefreshBtn")?.addEventListener("click", () => loadReleasesView(true));

  loadDashboard();
  runParseTest();
}

function renderDashboardAnalytics(analytics) {
  const grid = document.getElementById("dashboardAnalyticsGrid");
  if (!grid || !analytics) return;
  const byType = analytics.by_type || [];
  const storage = analytics.drive_storage || [];

  grid.innerHTML = `
    <div class="analytics-card">
      <h3>${t("analytics_by_type")}</h3>
      ${byType.length ? byType.slice(0, 6).map((x) => `
        <div class="bar-row">
          <div class="bar-row-head">
            <span>${esc(mediaTypeLabel(x.media_type))}</span>
            <span>${x.items} (${x.percent}%) · ${x.files} files</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(4, x.percent)}%"></div></div>
        </div>
      `).join("") : `<div class="empty-state">—</div>`}
    </div>
    <div class="analytics-card">
      <h3>${t("analytics_storage")}</h3>
      ${storage.length ? storage.map((d) => `
        <div class="bar-row">
          <div class="bar-row-head">
            <span class="bidi-ltr">${esc(d.label)} — ${esc(d.display_name || "")}</span>
            <span>${d.used_percent}% (${fmtBytes(d.used_bytes)} / ${fmtBytes(d.total_bytes)})</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${d.used_percent}%"></div></div>
        </div>
      `).join("") : `<div class="empty-state">—</div>`}
    </div>
  `;
}

function downloadBlob(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function exportArchiveJson() {
  try {
    const data = await api("/api/export");
    const stamp = new Date().toISOString().slice(0, 10);
    downloadBlob(`smart-media-archive-backup-${stamp}.json`, JSON.stringify(data, null, 2), "application/json;charset=utf-8");
    toast(t("toast_backup_ok"));
  } catch (e) {
    toast(e.message, "err");
  }
}

async function exportMissingEpisodesCsv() {
  try {
    const data = await api("/api/episodes/overview?only_issues=true");
    const rows = ["Title_EN,Title_FA,Missing_Episodes,Duplicate_Episodes,Missing_Ranges"];
    for (const r of (data.reports || [])) {
      const m = r.media_item || {};
      const ranges = (r.seasons || []).flatMap((s) => s.missing_ranges || []).concat(r.chapters?.missing_ranges || []).join(" | ");
      rows.push([
        `"${String(m.title_en || "").replace(/"/g, '""')}"`,
        `"${String(m.title_fa || "").replace(/"/g, '""')}"`,
        r.total_missing_episodes || 0,
        r.total_duplicate_episodes || 0,
        `"${ranges.replace(/"/g, '""')}"`,
      ].join(","));
    }
    const stamp = new Date().toISOString().slice(0, 10);
    downloadBlob(`missing-episodes-${stamp}.csv`, "\uFEFF" + rows.join("\n"), "text/csv;charset=utf-8");
    toast(t("toast_csv_ok"));
  } catch (e) {
    toast(e.message, "err");
  }
}

function openShortcutsModal() {
  openModal(
    t("shortcuts_title"),
    `<p style="margin-top:0;font-size:13px;color:var(--text-muted);">${esc(t("shortcuts_desc"))}</p>
     <table>
       <tbody>
         <tr><td><code>/</code> &nbsp;|&nbsp; <code>Ctrl + K</code></td><td>${esc(t("sc_search"))}</td></tr>
         <tr><td><code>Esc</code></td><td>${esc(t("sc_esc"))}</td></tr>
         <tr><td><code>Light / Dark</code></td><td>${esc(t("sc_theme"))}</td></tr>
       </tbody>
     </table>
     <div class="alert alert-ok" style="margin-top:14px;">
       <strong>Smart Media Archive Manager v1.1.0</strong> — MIT Open Source License · 9 Languages (FA, EN, TR, AR, ES, FR, DE, RU, JA)
     </div>`
  );
}

/* --- Folders & Multi-Folder Episode Linker --- */
async function loadFoldersView() {
  try {
    const data = await api("/api/folders");
    STATE.folders = data.folders || [];
    STATE.drives = data.drives || [];
    const mediaList = data.media_items || [];

    const existingSet = new Set(STATE.folders.map((f) => f.folder_path));
    STATE.selectedFolders = STATE.selectedFolders.filter((p) => existingSet.has(p));

    const drvSel = document.getElementById("folderAddDrive");
    if (drvSel) {
      drvSel.innerHTML =
        `<option value="">خودکار از مسیر</option>` +
        STATE.drives.map((d) => `<option value="${d.id}">${esc(d.label)} (${esc(d.path)})</option>`).join("");
    }

    const mediaOpts =
      `<option value="">-- ساخت اثر جدید --</option>` +
      mediaList.map((m) => `<option value="${m.id}">${esc(m.title_en || m.title_fa)}${m.title_fa && m.title_en ? ` (${esc(m.title_fa)})` : ""} [${m.file_count}]</option>`).join("");
    const attachSel = document.getElementById("folderAddAttachMedia");
    const targetSel = document.getElementById("folderLinkTargetMedia");
    if (attachSel) attachSel.innerHTML = mediaOpts;
    if (targetSel) {
      targetSel.innerHTML =
        `<option value="">خودکار (بزرگ‌ترین اثر انتخاب‌شده)</option>` +
        mediaList.map((m) => `<option value="${m.id}">${esc(m.title_en || m.title_fa)}${m.title_fa && m.title_en ? ` (${esc(m.title_fa)})` : ""}</option>`).join("");
    }

    renderFoldersTable();
    renderFolderLinkRulesBox();
  } catch (e) {
    toast(e.message, "err");
  }
}

function renderFolderLinkRulesBox() {
  const badge = document.getElementById("folderLinkSelectedBadge");
  if (badge) badge.textContent = `${STATE.selectedFolders.length} پوشه انتخاب‌شده`;

  const box = document.getElementById("folderLinkRulesBox");
  if (!box) return;
  if (!STATE.selectedFolders.length) {
    box.innerHTML = `<div class="alert" style="margin:0;">از جدول پایین دو یا چند پوشه را تیک بزنید تا اینجا لیست شوند و شماره‌گذاری قسمت‌ها تنظیم شود.</div>`;
    return;
  }

  const mode = document.getElementById("folderLinkMode")?.value || "auto_sequence";
  box.innerHTML = `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>ترتیب</th>
            <th>مسیر پوشه انتخاب‌شده</th>
            <th>قسمت‌های فعلی</th>
            ${mode === "custom" ? "<th>فصل هدف</th><th>جابه‌جایی قسمت (Offset)</th>" : ""}
            <th>حذف</th>
          </tr>
        </thead>
        <tbody>
          ${STATE.selectedFolders.map((fp, idx) => {
            const fInfo = STATE.folders.find((x) => x.folder_path === fp);
            const curRule = STATE.folderRules[fp] || { target_season: "", episode_offset: 0 };
            const curRanges = fInfo?.episode_ranges?.length ? fInfo.episode_ranges.join(", ") : fInfo?.chapter_ranges?.length ? `Ch ${fInfo.chapter_ranges.join(", ")}` : "—";
            return `<tr>
              <td><span class="badge badge-info">#${idx + 1}</span></td>
              <td class="path-cell">${esc(fp)}</td>
              <td><code>${esc(curRanges)}</code> (${fInfo?.file_count ?? 0})</td>
              ${mode === "custom" ? `
                <td><input type="number" min="1" class="rule-season-input" data-path="${esc(fp)}" placeholder="حفظ فعلی" value="${esc(curRule.target_season)}" style="width:90px;"></td>
                <td><input type="number" class="rule-offset-input" data-path="${esc(fp)}" value="${Number(curRule.episode_offset || 0)}" style="width:90px;"></td>
              ` : ""}
              <td><button type="button" class="btn btn-sm folder-unsel-btn" data-path="${esc(fp)}">×</button></td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>
    </div>
  `;

  box.querySelectorAll(".rule-season-input").forEach((inp) => {
    inp.addEventListener("input", () => {
      const p = inp.dataset.path;
      STATE.folderRules[p] = { ...(STATE.folderRules[p] || {}), target_season: inp.value ? Number(inp.value) : "" };
    });
  });
  box.querySelectorAll(".rule-offset-input").forEach((inp) => {
    inp.addEventListener("input", () => {
      const p = inp.dataset.path;
      STATE.folderRules[p] = { ...(STATE.folderRules[p] || {}), episode_offset: Number(inp.value || 0) };
    });
  });
  box.querySelectorAll(".folder-unsel-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      STATE.selectedFolders = STATE.selectedFolders.filter((p) => p !== btn.dataset.path);
      renderFoldersTable();
      renderFolderLinkRulesBox();
    });
  });
}

function renderFoldersTable() {
  const wrap = document.getElementById("foldersTableWrap");
  if (!wrap) return;
  if (!STATE.folders.length) {
    wrap.innerHTML = `<div class="empty-state">هنوز پوشه‌ای ثبت نشده است.</div>`;
    return;
  }

  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>انتخاب</th>
          <th>مسیر پوشه</th>
          <th>درایو</th>
          <th>اثر متصل</th>
          <th>فصل / قسمت‌ها</th>
          <th>فایل‌ها</th>
          <th>عملیات</th>
        </tr>
      </thead>
      <tbody>
        ${STATE.folders.map((f) => {
          const checked = STATE.selectedFolders.includes(f.folder_path);
          const titles = (f.media_titles || []).map((m) => m.title_en || m.title_fa).join("، ") || "—";
          const epTxt = f.episode_ranges?.length
            ? `S${f.seasons?.join(",") || "1"} · E[${f.episode_ranges.join(", ")}]`
            : f.chapter_ranges?.length
            ? `Ch[${f.chapter_ranges.join(", ")}]`
            : "—";
          return `<tr>
            <td><input type="checkbox" class="folder-link-cb" data-path="${esc(f.folder_path)}" ${checked ? "checked" : ""} style="width:17px;height:17px;cursor:pointer;"></td>
            <td>
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="path-cell">${esc(f.folder_path)}</span>
                <button type="button" class="copy-mini-btn" data-copy-text="${esc(f.folder_path)}">${t("copy")}</button>
              </div>
              ${f.is_custom ? `<span class="badge badge-info">${t("badge_custom")}</span>` : ""}
            </td>
            <td><span class="badge">${esc(f.drive_label)}</span></td>
            <td><strong>${esc(titles)}</strong></td>
            <td><code>${esc(epTxt)}</code></td>
            <td>${f.file_count}</td>
            <td>
              <button type="button" class="btn btn-sm btn-danger folder-del-btn" data-path="${esc(f.folder_path)}">${t("delete")}</button>
            </td>
          </tr>`;
        }).join("")}
      </tbody>
    </table>
  `;

  wrap.querySelectorAll(".folder-link-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      const p = cb.dataset.path;
      if (cb.checked) {
        if (!STATE.selectedFolders.includes(p)) STATE.selectedFolders.push(p);
      } else {
        STATE.selectedFolders = STATE.selectedFolders.filter((x) => x !== p);
      }
      renderFolderLinkRulesBox();
    });
  });

  wrap.querySelectorAll(".folder-del-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.path;
      openConfirmModal(
        "حذف پوشه از آرشیو",
        `آیا پوشه «${p}» و فایل‌های ایندکس‌شده آن از لیست آرشیو حذف شود؟ (فایل واقعی روی هارد پاک نمی‌شود)`,
        async () => {
          try {
            await api("/api/folders", {
              method: "DELETE",
              body: JSON.stringify({ folder_path: p }),
            });
            toast("پوشه از آرشیو حذف شد.");
            loadFoldersView();
            loadDashboard();
          } catch (e) {
            toast(e.message, "err");
          }
        },
        "بله، حذف شود"
      );
    });
  });
}

async function handleAddFolder() {
  try {
    const folder_path = document.getElementById("folderAddPath").value.trim();
    if (!folder_path) {
      pickFromThisPc("folder");
      return;
    }
    const driveVal = document.getElementById("folderAddDrive").value;
    const attachVal = document.getElementById("folderAddAttachMedia").value;
    const title_en = document.getElementById("folderAddTitleEn").value.trim();
    const title_fa = document.getElementById("folderAddTitleFa").value.trim();
    const media_type = document.getElementById("folderAddType").value;
    const season = Number(document.getElementById("folderAddSeason").value || 1);
    const epFromRaw = document.getElementById("folderAddEpFrom").value;
    const epToRaw = document.getElementById("folderAddEpTo").value;
    const quality = document.getElementById("folderAddQuality").value;

    const res = await api("/api/folders", {
      method: "POST",
      body: JSON.stringify({
        folder_path,
        drive_id: driveVal ? Number(driveVal) : null,
        attach_media_id: attachVal ? Number(attachVal) : null,
        title_en,
        title_fa,
        media_type,
        season,
        episode_from: epFromRaw ? Number(epFromRaw) : null,
        episode_to: epToRaw ? Number(epToRaw) : null,
        quality,
      }),
    });

    document.getElementById("folderAddPath").value = "";
    document.getElementById("folderAddTitleEn").value = "";
    document.getElementById("folderAddTitleFa").value = "";
    document.getElementById("folderAddEpFrom").value = "";
    document.getElementById("folderAddEpTo").value = "";

    toast(`پوشه اضافه شد (${res.files_added} قسمت ثبت شد).`);
    await loadFoldersView();
    loadDashboard();
  } catch (e) {
    toast(e.message, "err");
  }
}

function buildFolderLinkPayload() {
  const mode = document.getElementById("folderLinkMode")?.value || "auto_sequence";
  const targetVal = document.getElementById("folderLinkTargetMedia")?.value;
  return {
    folder_paths: [...STATE.selectedFolders],
    target_media_id: targetVal ? Number(targetVal) : null,
    unified_title_en: document.getElementById("folderLinkTitleEn")?.value.trim() || "",
    unified_title_fa: document.getElementById("folderLinkTitleFa")?.value.trim() || "",
    mode,
    rules: STATE.selectedFolders.map((fp) => ({
      folder_path: fp,
      target_season: STATE.folderRules[fp]?.target_season ? Number(STATE.folderRules[fp].target_season) : null,
      episode_offset: Number(STATE.folderRules[fp]?.episode_offset || 0),
    })),
  };
}

function renderLinkAnalysisBox(res, isPreview) {
  const out = document.getElementById("folderLinkPreviewOut");
  if (!out) return;
  const ep = res.episode_analysis || {};
  const m = res.target_media || {};
  out.innerHTML = `
    <div class="alert ${isPreview ? "alert-warn" : "alert-ok"}">
      <strong>${isPreview ? "پیش‌نمایش ترکیب پوشه‌ها:" : "پوشه‌ها با موفقیت وصل و تنظیم شدند:"}</strong>
      ${esc(m.title_en || m.title_fa)} ${m.title_fa && m.title_en ? `— ${esc(m.title_fa)}` : ""}
      (${ep.total_files || 0} فایل در ${(ep.folders || []).length} پوشه)
      <div style="margin-top:8px;">
        ${(res.adjustments || []).map((a) => `
          <div style="font-size:12px;margin-top:3px;">
            <bdi dir="ltr">${esc(a.folder_path)}</bdi>:
            قبل <code>${esc(a.before_ranges?.join(", ") || "—")}</code> ←
            بعد <code>${esc(a.after_ranges?.join(", ") || "—")}</code>
            ${a.target_season ? `(فصل ${a.target_season})` : ""}
            ${a.episode_offset ? `(جابه‌جایی +${a.episode_offset})` : ""}
          </div>`).join("")}
      </div>
      <div style="margin-top:8px;">
        ${(ep.seasons || []).map((s) => `
          <div style="font-size:12px;">
            <strong>فصل ${s.season}:</strong> موجود <code>${s.present_ranges.join(", ")}</code>
            ${s.missing_ranges.length ? ` | ناقص: <strong style="color:var(--danger);">${s.missing_ranges.join(", ")}</strong>` : " | کامل"}
          </div>`).join("")}
      </div>
    </div>
  `;
}

async function runFolderLinkPreview() {
  try {
    const res = await api("/api/folders/link-preview", {
      method: "POST",
      body: JSON.stringify(buildFolderLinkPayload()),
    });
    renderLinkAnalysisBox(res, true);
    toast("پیش‌نمایش ترکیب قسمت‌ها آماده شد.");
  } catch (e) {
    toast(e.message, "err");
  }
}

async function runFolderLinkApply() {
  try {
    const payload = buildFolderLinkPayload();
    const res = await api("/api/folders/link", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    renderLinkAnalysisBox(res, false);
    STATE.selectedFolders = [];
    toast(`${res.connected_folders} پوشه وصل و ${res.updated_files} فایل تنظیم شد.`);
    await loadFoldersView();
    loadDashboard();
  } catch (e) {
    toast(e.message, "err");
  }
}

/* --- Releases & Downloads --- */
async function loadReleasesView(forceRefresh = false) {
  const localWrap = document.getElementById("releasesLocalWrap");
  const ghWrap = document.getElementById("releasesGithubWrap");
  const noteWrap = document.getElementById("releasesGithubStatusNote");
  const syncBadge = document.getElementById("releasesSyncBadge");
  if (!localWrap || !ghWrap) return;

  localWrap.innerHTML = `<div class="empty-state">در حال بررسی بسته‌های Release...</div>`;
  try {
    const data = await api(`/api/releases${forceRefresh ? "?refresh=1" : ""}`);
    const ghLink = document.getElementById("releasesOpenGithubLink");
    if (ghLink && data.releases_url) ghLink.href = data.releases_url;

    const locals = data.local_packages || [];
    localWrap.innerHTML = locals.length
      ? `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>نام فایل (Package)</th>
                <th>نوع بسته</th>
                <th>حجم</th>
                <th>تاریخ ساخت</th>
                <th>دانلود</th>
              </tr>
            </thead>
            <tbody>
              ${locals
                .map(
                  (pkg) => `
                  <tr>
                    <td><strong class="bidi-ltr">${esc(pkg.name)}</strong></td>
                    <td><span class="badge badge-info">${esc(pkg.label)}</span></td>
                    <td>${esc(pkg.size_label)}</td>
                    <td>${fmtDate(pkg.updated_at)}</td>
                    <td>
                      <a class="btn btn-sm btn-primary" href="${esc(pkg.download_url)}" download="${esc(pkg.name)}">${t("releases_download_btn")}</a>
                    </td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `
      : `<div class="empty-state">هنوز بسته‌ای ساخته نشده است. روی دکمه «${t("releases_build_btn")}» کلیک کنید.</div>`;

    const gh = data.github || { status: "offline", releases: [] };
    const ghReleases = gh.releases || [];
    const hasCurrentVersionOnGh = ghReleases.some(
      (r) => String(r.tag_name || "").replace(/^v/i, "") === String(data.current_version || "").replace(/^v/i, "")
    );

    if (syncBadge) {
      syncBadge.textContent = hasCurrentVersionOnGh
        ? `v${data.current_version} منتشرشده در گیت‌هاب`
        : `نسخه محلی v${data.current_version}`;
      syncBadge.className = hasCurrentVersionOnGh ? "badge badge-ok" : "badge badge-warn";
    }

    if (noteWrap) {
      if (!hasCurrentVersionOnGh) {
        noteWrap.innerHTML = `
          <div class="alert alert-warn">
            نسخه فعلی <strong>v${esc(data.current_version)}</strong> هنوز به مخزن گیت‌هاب پوش نشده است (مخزن فعلی آخرین بار تا
            <code>${esc(ghReleases[0]?.tag_name || "—")}</code> منتشر شده).
            پس از پوش کردن تغییرات روی شاخه <code>main</code>، گیت‌هاب به‌صورت خودکار فایل‌های
            <strong>Setup.exe</strong>، <strong>SmartMediaArchiveManager.exe</strong> و <strong>Portable-win64.zip</strong> را در صفحه
            <a href="${esc(data.releases_url)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);text-decoration:underline;">GitHub Releases</a>
            منتشر می‌کند.
          </div>`;
      } else {
        noteWrap.innerHTML = `
          <div class="alert alert-ok">نسخه <strong>v${esc(data.current_version)}</strong> روی GitHub Releases فعال و آماده دانلود است.</div>`;
      }
    }

    ghWrap.innerHTML = ghReleases.length
      ? ghReleases
          .map(
            (rel) => `
            <div class="panel" style="margin-bottom:12px;background:var(--bg-elevated);">
              <div class="panel-header" style="margin-bottom:10px;">
                <div>
                  <strong>${esc(rel.name || rel.tag_name)}</strong>
                  <span class="badge badge-ok" style="margin-inline-start:6px;">${esc(rel.tag_name)}</span>
                  <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${fmtDate(rel.published_at)}</div>
                </div>
                <a class="btn btn-sm" href="${esc(rel.html_url)}" target="_blank" rel="noopener noreferrer">مشاهده در گیت‌هاب</a>
              </div>
              ${
                rel.assets && rel.assets.length
                  ? `<div class="table-wrap"><table>
                      <thead><tr><th>فایل</th><th>حجم</th><th>تعداد دانلود</th><th>دریافت</th></tr></thead>
                      <tbody>
                        ${rel.assets
                          .map(
                            (a) => `
                            <tr>
                              <td><strong class="bidi-ltr">${esc(a.name)}</strong></td>
                              <td>${esc(a.size_label)}</td>
                              <td>${Number(a.download_count || 0)}</td>
                              <td><a class="btn btn-sm btn-primary" href="${esc(a.browser_download_url)}" target="_blank" rel="noopener noreferrer">${t("releases_download_btn")}</a></td>
                            </tr>`
                          )
                          .join("")}
                      </tbody>
                    </table></div>`
                  : `<div class="empty-state">فایلی ضمیمه نشده است.</div>`
              }
            </div>`
          )
          .join("")
      : `<div class="empty-state">${gh.status === "offline" ? "دسترسی به API گیت‌هاب موقتاً برقرار نشد." : "هنوز Release ای در گیت‌هاب ثبت نشده است."}</div>`;
  } catch (e) {
    localWrap.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`;
  }
}

async function handleBuildReleases() {
  const btn = document.getElementById("releasesBuildBtn");
  if (btn) btn.disabled = true;
  try {
    const res = await api("/api/releases/build", { method: "POST" });
    toast(res.message || "بسته‌های Release ساخته شدند.");
    await loadReleasesView(false);
  } catch (e) {
    toast(e.message, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.addEventListener("DOMContentLoaded", init);
