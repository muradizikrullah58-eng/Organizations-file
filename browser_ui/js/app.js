'use strict';

(() => {
  // ===== STATE =====
  const STATE = {
    view: 'dashboard',
    lang: localStorage.getItem('smam_lang') || 'fa',
    theme: localStorage.getItem('smam_theme') || 'light',
    activeDriveId: 0, // 0 = همه (ALL)
    drives: [],
    allCard: null,
    activeTasks: null,
    activePreviewId: null,
    activePreviewItems: [],
    historyBatches: [],
    logoPos: 'bottom-right',
    pollTimer: null,
    previewObjectUrl: null,
    paletteTimer: null,
    paletteSeq: 0,
    paletteAbort: null,
    paletteOnlineAbort: null,
    archiveSeq: 0,
    archiveAbort: null,
    archiveOnlineAbort: null,
    archiveLayout: localStorage.getItem('smam_archive_layout') || 'wall',
    prevNums: {},
    activeDriveSlug: '',
    driveDetail: null,
    driveTab: 'works',
    driveSearchQuery: '',
    driveSearchItems: null,
    systemDrivesData: null,
  };

  // ===== UTILITIES =====
  const $ = (id) => document.getElementById(id);

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isRtlLang(lang) {
    if (window.SMAM_I18N && window.SMAM_I18N.getLangMeta) {
      return window.SMAM_I18N.getLangMeta(lang).dir === 'rtl';
    }
    return lang === 'fa' || lang === 'ar';
  }

  function i18nKey(key, fallback) {
    if (window.SMAM_I18N && window.SMAM_I18N.t) {
      const val = window.SMAM_I18N.t(STATE.lang, key);
      if (val && val !== key) return val;
    }
    return fallback;
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i += 1;
    }
    return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso);
      const locale = (window.SMAM_I18N && window.SMAM_I18N.getLangMeta)
        ? window.SMAM_I18N.getLangMeta(STATE.lang).locale
        : (STATE.lang === 'fa' ? 'fa-IR' : STATE.lang);
      return d.toLocaleString(locale, {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return String(iso);
    }
  }

  function tr(faText, enText) {
    return isRtlLang(STATE.lang) ? faText : enText;
  }

  function toast(message, kind = 'info') {
    const wrap = $('toastContainer');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = `toast ${kind === 'ok' ? 'ok' : kind === 'err' ? 'err' : kind === 'warn' ? 'warn' : ''}`;
    el.textContent = String(message || '');
    wrap.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 4500);
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body !== 'string') {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const resp = await fetch(url, { ...opts, headers });
    const ct = resp.headers.get('content-type') || '';
    if (resp.ok && opts.responseType === 'blob') {
      return resp.blob();
    }
    let data = null;
    if (ct.includes('application/json')) {
      data = await resp.json().catch(() => null);
    } else {
      const txt = await resp.text().catch(() => '');
      if (!resp.ok) {
        throw new Error(txt || `${tr('خطای ارتباط', 'Request failed')} (${resp.status})`);
      }
      return txt;
    }
    if (!resp.ok) {
      const msg = (data && (data.detail || data.error || data.message)) || `${tr('خطای ارتباط', 'Request failed')} (${resp.status})`;
      throw new Error(msg);
    }
    return data;
  }

  function openModal(title, htmlContent) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = htmlContent;
    $('modalBackdrop').classList.add('open');
  }

  function closeModal() {
    $('modalBackdrop').classList.remove('open');
  }

  function mediaTypeLabel(type) {
    const map = {
      anime: tr('انیمه', 'Anime'),
      donghua: tr('دونگهوا', 'Donghua'),
      cartoon: tr('کارتون', 'Cartoon'),
      manhwa: tr('مانهوا', 'Manhwa'),
      movie: tr('فیلم', 'Movie'),
      tv_series: tr('سریال', 'Series'),
    };
    return map[type] || type || '—';
  }

  function scanStatusLabel(status) {
    const map = {
      never_scanned: i18nKey('kpi_never_scanned', tr('اسکن نشده', 'Never scanned')),
      idle: i18nKey('kpi_ready', tr('آماده', 'Ready')),
      scanning: i18nKey('kpi_scanning', tr('در حال اسکن', 'Scanning')),
      running: i18nKey('kpi_scanning', tr('در حال اسکن', 'Scanning')),
      paused: i18nKey('kpi_paused', tr('متوقف‌شده', 'Paused')),
      completed: tr('تکمیل‌شده', 'Completed'),
      cancelled: tr('لغوشده', 'Cancelled'),
      failed: tr('خطا', 'Error'),
      error: tr('خطا', 'Error'),
      offline: tr('آفلاین', 'Offline'),
    };
    return map[status] || status || '—';
  }

  function scanStatusBadgeClass(status) {
    if (status === 'scanning' || status === 'running') return 'badge-scan';
    if (status === 'paused') return 'badge-warn';
    if (status === 'failed' || status === 'error') return 'badge-err';
    if (status === 'completed' || status === 'idle') return 'badge-ok';
    return 'badge-neutral';
  }

  // ===== THEME & LANGUAGE =====
  function applyTheme(theme) {
    STATE.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', STATE.theme);
    localStorage.setItem('smam_theme', STATE.theme);
    const btn = $('themeToggleBtn');
    if (btn) {
      const label = STATE.theme === 'dark'
        ? i18nKey('theme_day', tr('حالت روشن', 'Light Mode'))
        : i18nKey('theme_night', tr('حالت تاریک', 'Dark Mode'));
      btn.setAttribute('title', label);
      btn.setAttribute('aria-label', label);
    }
  }

  const VIEW_TITLES = {
    dashboard: { fa: 'داشبورد', en: 'Dashboard' },
    'this-pc': { fa: 'این رایانه (This PC)', en: 'This PC' },
    drive: { fa: 'درایو', en: 'Drive' },
    archive: { fa: 'آرشیو', en: 'Archive' },
    incoming: { fa: 'فایل‌های جدید', en: 'New Files' },
    telegram: { fa: 'تلگرام', en: 'Telegram' },
    video: { fa: 'ابزار ویدیو', en: 'Video Tools' },
    settings: { fa: 'تنظیمات', en: 'Settings' },
  };

  function getViewTitle(view) {
    if (view === 'drive' && STATE.driveDetail?.drive) {
      return STATE.driveDetail.drive.display_name || STATE.driveDetail.drive.label || tr('درایو', 'Drive');
    }
    const meta = VIEW_TITLES[view] || VIEW_TITLES.dashboard;
    return tr(meta.fa, meta.en);
  }

  function applyLanguage(lang) {
    const supported = ['fa', 'en', 'tr', 'ar', 'es', 'fr', 'de', 'ru', 'ja'];
    STATE.lang = supported.includes(lang) ? lang : 'fa';
    localStorage.setItem('smam_lang', STATE.lang);
    document.documentElement.lang = STATE.lang;
    document.documentElement.dir = isRtlLang(STATE.lang) ? 'rtl' : 'ltr';
    const sel = $('langQuickSelect');
    if (sel) sel.value = STATE.lang;

    // Update static elements using SMAM_I18N keys first, then fa/en fallback
    document.querySelectorAll('[data-i18n-fa]').forEach((el) => {
      const key = el.getAttribute('data-i18n-key');
      const fa = el.getAttribute('data-i18n-fa') || '';
      const en = el.getAttribute('data-i18n-en') || fa;
      if (key && window.SMAM_I18N && window.SMAM_I18N.t) {
        const val = window.SMAM_I18N.t(STATE.lang, key);
        if (val && val !== key) {
          el.textContent = val;
          return;
        }
      }
      el.textContent = isRtlLang(STATE.lang) ? fa : en;
    });

    const pInput = $('paletteSearchInput');
    if (pInput) {
      pInput.placeholder = tr(
        'جست‌وجو با نام فارسی، انگلیسی یا روماجی...',
        'Search Persian, English, or Romaji title...',
      );
    }

    setTopbarTitle(getViewTitle(STATE.view));
    applyTheme(STATE.theme);
    updateDriveContextLabel();
    renderHeroSummary();
    updateTopbarStatus();
  }

  function setTopbarTitle(text) {
    const el = $('topbarTitle');
    if (!el) return;
    const val = String(text || '');
    el.textContent = val;
    el.classList.toggle('ltr-iso', looksLikePathOrDrive(val));
  }

  function updateDriveContextLabel() {
    const el = $('activeDriveContext');
    if (!el) return;
    if (STATE.activeDriveId === 0) {
      el.textContent = tr('همهٔ درایوها', 'All Drives');
      el.classList.remove('ltr-iso');
    } else {
      const drv = STATE.drives.find((d) => d.id === STATE.activeDriveId);
      const name = drv ? `${drv.display_name || drv.label}` : `#${STATE.activeDriveId}`;
      el.textContent = name;
      el.classList.toggle('ltr-iso', looksLikePathOrDrive(name));
    }
  }

  function closeMobileSidebar() {
    document.body.classList.remove('sidebar-open');
  }

  // ===== NAVIGATION & HASH ROUTING (#/this-pc, #/drive/D) =====
  function parseRouteFromHash() {
    const raw = String(window.location.hash || '').replace(/^#\/?/, '').trim();
    if (!raw) return { view: 'dashboard', slug: '' };
    const parts = raw.split('/').filter(Boolean);
    if (parts[0] === 'drive' && parts[1]) {
      return { view: 'drive', slug: decodeURIComponent(parts[1]) };
    }
    if (VIEW_TITLES[parts[0]] && parts[0] !== 'drive') {
      return { view: parts[0], slug: '' };
    }
    return { view: 'dashboard', slug: '' };
  }

  function setRouteHash(view, slug = '') {
    const target = view === 'drive' && slug
      ? `#/drive/${encodeURIComponent(slug)}`
      : `#/${view}`;
    if (window.location.hash !== target) {
      window.location.hash = target;
    }
  }

  function renderSidebarDrives() {
    const group = $('sidebarDrivesGroup');
    const list = $('sidebarDrivesList');
    if (!group || !list) return;
    if (!STATE.drives.length) {
      group.style.display = 'none';
      list.innerHTML = '';
      return;
    }
    group.style.display = '';
    list.innerHTML = STATE.drives.map((d) => {
      const slug = d.slug || String(d.id);
      const isActive = STATE.view === 'drive' && STATE.activeDriveSlug.toLowerCase() === slug.toLowerCase();
      const online = d.is_online !== false;
      const shortLabel = d.label || slug;
      const titleText = d.display_name && d.display_name !== shortLabel ? d.display_name : d.path || shortLabel;
      const titleIsPath = looksLikePathOrDrive(titleText);
      return `
        <button type="button" class="sidebar-drive-item ${isActive ? 'active' : ''}" data-sidebar-drive-slug="${esc(slug)}" title="${esc(d.path)} (${online ? tr('آنلاین', 'Online') : tr('آفلاین', 'Offline')})">
          <span class="sidebar-drive-main">
            <span class="sidebar-drive-label ltr-iso">${esc(shortLabel)}</span>
            <span class="sidebar-drive-name ${titleIsPath ? 'ltr-iso' : ''}">${esc(titleText)}</span>
          </span>
          <span class="sidebar-drive-dot ${online ? 'online' : 'offline'}" aria-label="${online ? tr('آنلاین', 'Online') : tr('آفلاین', 'Offline')}"></span>
        </button>
      `;
    }).join('');

    list.querySelectorAll('[data-sidebar-drive-slug]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slug = btn.getAttribute('data-sidebar-drive-slug') || '';
        if (slug) navigateToDrive(slug);
      });
    });
  }

  function navigateToDrive(slug) {
    STATE.activeDriveSlug = String(slug || '').trim();
    STATE.driveSearchQuery = '';
    STATE.driveSearchItems = null;
    STATE.driveTab = 'works';
    setRouteHash('drive', STATE.activeDriveSlug);
    switchView('drive', { skipHash: true, driveSlug: STATE.activeDriveSlug });
  }

  function switchView(view, opts = {}) {
    if (!VIEW_TITLES[view]) return;
    STATE.view = view;
    if (!opts.skipHash) {
      setRouteHash(view, opts.driveSlug || STATE.activeDriveSlug);
    }
    closeMobileSidebar();
    document.querySelectorAll('#mainNav .nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-view') === view);
    });
    document.querySelectorAll('.view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${view}`);
    });
    renderSidebarDrives();
    setTopbarTitle(getViewTitle(view));

    if (view === 'dashboard') loadDashboard();
    else if (view === 'this-pc') loadThisPcView();
    else if (view === 'drive') loadDrivePage(opts.driveSlug || STATE.activeDriveSlug);
    else if (view === 'archive') loadArchiveView();
    else if (view === 'incoming') loadIncomingView();
    else if (view === 'telegram') loadTelegramView();
    else if (view === 'video') loadVideoView();
    else if (view === 'settings') loadSettingsView();
  }

  // ===== DONUT CHART SVG (#6D4AFF → #06B6D4 Animated Ring) =====
  function renderHeroRingSvg(pct) {
    const clamped = Math.max(0, Math.min(100, Number(pct || 0)));
    const r = 46;
    const c = 2 * Math.PI * r;
    const offset = c - (clamped / 100) * c;
    return `
      <div class="donut-wrap">
        <svg viewBox="0 0 112 112" aria-hidden="true">
          <defs>
            <linearGradient id="heroRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="${clamped >= 90 ? '#ef4444' : '#6D4AFF'}" />
              <stop offset="100%" stop-color="${clamped >= 90 ? '#f97316' : '#06B6D4'}" />
            </linearGradient>
          </defs>
          <circle cx="56" cy="56" r="${r}" fill="none" stroke="rgba(255,255,255,0.11)" stroke-width="9"></circle>
          <circle class="donut-ring-progress" cx="56" cy="56" r="${r}" fill="none" stroke="url(#heroRingGrad)" stroke-width="9"
            stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"></circle>
        </svg>
        <div class="donut-center">
          <strong class="ltr-iso">${clamped}%</strong>
          <span>${tr('پر شده', 'Used')}</span>
        </div>
      </div>
    `;
  }

  function animateCount(el, target) {
    if (!el) return;
    const goal = Math.max(0, Math.round(Number(target || 0)));
    const key = el.id || '';
    const start = Number(STATE.prevNums[key] || 0);
    STATE.prevNums[key] = goal;
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || start === goal || !Number.isFinite(start)) {
      el.textContent = String(goal);
      return;
    }
    const dur = 380;
    const t0 = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = String(Math.round(start + (goal - start) * eased));
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function updateGreeting() {
    const el = $('dashGreetingTitle');
    if (!el) return;
    const h = new Date().getHours();
    if (h >= 5 && h < 12) el.textContent = tr('صبح بخیر', 'Good morning');
    else if (h >= 12 && h < 18) el.textContent = tr('عصر بخیر', 'Good afternoon');
    else el.textContent = tr('شب بخیر', 'Good evening');
  }

  function updateTopbarStatus() {
    const badge = $('topbarStatusBadge');
    const txt = $('topbarStatusText');
    if (!badge || !txt) return;

    const scan = STATE.activeTasks?.scan;
    const hasErrDrive = STATE.drives.some((d) => d.scan_status === 'failed' || d.scan_status === 'error' || (d.error_count || 0) > 0);
    if (scan && scan.is_running) {
      badge.className = 'status-badge badge-scan';
      txt.textContent = tr('در حال اسکن', 'Scanning');
    } else if (scan && scan.status === 'paused') {
      badge.className = 'status-badge badge-warn';
      txt.textContent = tr('متوقف‌شده', 'Paused');
    } else if (hasErrDrive) {
      badge.className = 'status-badge badge-err';
      txt.textContent = tr('خطای درایو', 'Drive Error');
    } else {
      badge.className = 'status-badge badge-ok';
      txt.textContent = tr('آماده', 'Ready');
    }
  }

  function renderHeroSummary() {
    const selectedDrive = STATE.activeDriveId > 0
      ? STATE.drives.find((d) => d.id === STATE.activeDriveId)
      : null;
    const card = selectedDrive || STATE.allCard || {
      used_pct: 0, used_bytes: 0, total_bytes: 0, free_bytes: 0,
      indexed_bytes: 0, shows_count: 0, files_count: 0, folders_count: 0,
      missing_count: 0, duplicate_count: 0, error_count: 0,
      scan_status: 'idle', last_scan_at: null,
    };

    const pct = Math.max(0, Math.min(100, Number(card.used_pct || 0)));
    const usedVal = Number(card.total_bytes || 0) > 0 ? card.used_bytes : card.indexed_bytes;
    const totalVal = Number(card.total_bytes || 0);

    const ringSlot = $('heroRingSlot');
    if (ringSlot) ringSlot.innerHTML = renderHeroRingSvg(pct);

    const scopePill = $('heroScopePill');
    if (scopePill) {
      scopePill.textContent = selectedDrive
        ? `${selectedDrive.display_name || selectedDrive.label}`
        : tr('همهٔ درایوها', 'All Drives');
    }

    const heroPill = $('heroStatusPill');
    const heroStatusText = $('heroStatusText');
    if (heroPill && heroStatusText) {
      let st = card.scan_status || 'idle';
      const hasErr = STATE.drives.some((d) => d.scan_status === 'failed' || d.scan_status === 'error') || Number(card.error_count || 0) > 0;
      if ((st === 'idle' || st === 'completed') && hasErr) st = 'error';
      heroPill.className = 'hero-pill hero-status-pill' +
        (st === 'scanning' || st === 'running' ? ' is-scan' : st === 'paused' ? ' is-warn' : (st === 'failed' || st === 'error') ? ' is-err' : '');
      heroStatusText.textContent = scanStatusLabel(st);
    }

    const usedEl = $('heroUsedValue');
    if (usedEl) usedEl.textContent = formatBytes(usedVal);
    const totalEl = $('heroTotalValue');
    if (totalEl) totalEl.textContent = `/ ${formatBytes(totalVal)}`;
    const metaEl = $('heroMetaLine');
    if (metaEl) {
      const fCount = Number(card.folders_count || 0);
      const dCount = STATE.drives.length;
      const enFolders = fCount === 1 ? 'folder' : 'folders';
      const enDrives = dCount === 1 ? 'drive' : 'drives';
      metaEl.textContent = selectedDrive
        ? `${selectedDrive.path || selectedDrive.label} · ${fCount} ${tr('پوشه', enFolders)}`
        : `${dCount} ${tr('درایو', enDrives)} · ${fCount} ${tr('پوشه', enFolders)}`;
    }

    updateGreeting();
    if ($('heroFreeValue')) $('heroFreeValue').textContent = formatBytes(card.free_bytes);
    animateCount($('heroShowsValue'), card.shows_count || 0);
    if ($('heroLastScanValue')) $('heroLastScanValue').textContent = formatDate(card.last_scan_at);

    // 4 Small Stat Cards (smooth count-up)
    animateCount($('statWorksVal'), card.shows_count || 0);
    if ($('statWorksSub')) {
      const dCount = STATE.drives.length;
      $('statWorksSub').textContent = `${dCount} ${tr('درایو ثبت‌شده', dCount === 1 ? 'registered drive' : 'registered drives')}`;
    }
    animateCount($('statMissingVal'), card.missing_count || 0);
    if ($('statMissingSub')) $('statMissingSub').textContent = card.missing_count > 0 ? tr('نیازمند بررسی قسمت‌ها', 'Episodes missing') : tr('کامل از فایل‌های واقعی', 'Verified from disk');
    animateCount($('statDupesVal'), card.duplicate_count || 0);
    if ($('statDupesSub')) $('statDupesSub').textContent = card.duplicate_count > 0 ? tr('فایل‌های هم‌قسمت شناسایی شد', 'Duplicate episodes found') : tr('بدون تکراری', 'No duplicates');
    animateCount($('statFilesVal'), card.files_count || 0);
    const errCount = Number(card.error_count || 0);
    if ($('statErrorsSub')) $('statErrorsSub').textContent = `${errCount} ${tr('خطای اسکن', errCount === 1 ? 'scan error' : 'scan errors')}`;
    const errIco = $('statErrorsIco');
    if (errIco) errIco.className = `mini-stat-ico ${errCount > 0 ? 'ico-err' : 'ico-ok'}`;

    // Sidebar disk meter (always reflects total archive)
    const allCard = STATE.allCard || card;
    const sPct = Math.max(0, Math.min(100, Number(allCard.used_pct || 0)));
    if ($('sidebarUsagePct')) $('sidebarUsagePct').textContent = `${sPct}%`;
    if ($('sidebarUsageFill')) $('sidebarUsageFill').style.width = `${sPct}%`;
    if ($('sidebarUsedText')) $('sidebarUsedText').textContent = formatBytes(allCard.total_bytes > 0 ? allCard.used_bytes : allCard.indexed_bytes);
    if ($('sidebarFreeText')) $('sidebarFreeText').textContent = `${formatBytes(allCard.free_bytes)} ${tr('خالی', 'free')}`;

    const driveHint = $('driveCountHint');
    if (driveHint) {
      const dCount = STATE.drives.length;
      driveHint.textContent = `${dCount} ${tr('مورد', dCount === 1 ? 'item' : 'items')}`;
    }
  }

  // ===== DASHBOARD (Independent Drive Cards + Recent Poster Grid) =====
  async function loadDashboard() {
    try {
      const data = await api('/api/drives/cards');
      STATE.allCard = data.all_card || null;
      STATE.drives = Array.isArray(data.drives) ? data.drives : [];
      if (STATE.activeDriveId > 0 && !STATE.drives.some((d) => d.id === STATE.activeDriveId)) {
        STATE.activeDriveId = 0;
      }
      renderHeroSummary();
      renderDriveCards();
      renderSidebarDrives();
      updateTopbarStatus();
      populateDriveFilterSelect();
      updateDriveContextLabel();
      await loadRecentPosters();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function looksLikePathOrDrive(str) {
    const s = String(str || '').trim();
    return /^[a-zA-Z]:([\\/]|$)/.test(s) || s.includes('\\') || s.startsWith('/');
  }

  function buildDriveCardHtml(card, isAll) {
    const selected = STATE.activeDriveId === card.id;
    const isOffline = !isAll && card.is_online === false;
    let effectiveStatus = card.scan_status || 'idle';
    if (isOffline) {
      effectiveStatus = 'offline';
    } else if (isAll && (effectiveStatus === 'idle' || effectiveStatus === 'completed') && Number(card.error_count || 0) > 0) {
      effectiveStatus = 'error';
    }
    const statusText = scanStatusLabel(effectiveStatus);
    const badgeCls = isOffline ? 'badge-warn' : scanStatusBadgeClass(effectiveStatus);
    const pct = Math.max(0, Math.min(100, Number(card.used_pct || 0)));
    const spaceSummary = card.total_bytes > 0
      ? `${formatBytes(card.used_bytes)} / ${formatBytes(card.total_bytes)}`
      : formatBytes(card.indexed_bytes);
    const rawTitle = isAll ? tr('همهٔ درایوها', 'All Drives') : (card.display_name || card.label || '');
    const titleIsPath = !isAll && looksLikePathOrDrive(rawTitle);
    const slug = card.slug || String(card.id);

    return `
      <article class="drive-card ${selected ? 'selected' : ''} ${isOffline ? 'is-offline' : ''}" data-drive-card="${card.id}" data-drive-slug="${esc(slug)}" role="button" tabindex="0" aria-pressed="${selected}">
        <div class="drive-card-head">
          <div style="min-width:0;">
            <div class="drive-card-title ${titleIsPath ? 'ltr-iso' : ''}">${esc(rawTitle)}</div>
            <div class="drive-card-meta ${isAll ? '' : 'mono-path'}">${isAll ? tr('جمع کل آرشیو', 'Total Archive Summary') : esc(card.path || card.label)}</div>
            ${card.is_airing ? `<div class="drive-card-meta" style="color:var(--accent-solid);font-weight:700;margin-top:4px;">● ${tr('درحال پخش', 'Airing')}</div>` : ''}
          </div>
          <span class="status-badge ${badgeCls}"><span class="status-dot"></span>${esc(statusText)}</span>
        </div>

        <div class="drive-progress-row">
          <div class="drive-progress-labels">
            <span class="ltr-iso">${esc(spaceSummary)}</span>
            <span class="tabular ltr-iso">${pct}%</span>
          </div>
          <div class="drive-progress-track">
            <div class="drive-progress-fill ${pct >= 90 ? 'is-high' : ''}" style="width:${pct}%;"></div>
          </div>
        </div>

        <div class="drive-stats-grid">
          <div class="stat-line"><span class="k">${tr('آثار', 'Titles')}</span><span class="v">${card.shows_count}</span></div>
          <div class="stat-line"><span class="k">${tr('فایل‌ها', 'Files')}</span><span class="v">${card.files_count}</span></div>
          <div class="stat-line"><span class="k">${tr('ناقص', 'Missing')}</span><span class="v ${card.missing_count > 0 ? 'warn' : 'ok'}">${card.missing_count}</span></div>
          <div class="stat-line"><span class="k">${tr('تکراری', 'Dupes')}</span><span class="v ${card.duplicate_count > 0 ? 'warn' : 'ok'}">${card.duplicate_count}</span></div>
          <div class="stat-line"><span class="k">${tr('خطاها', 'Errors')}</span><span class="v ${card.error_count > 0 ? 'danger' : 'ok'}">${card.error_count}</span></div>
          <div class="stat-line"><span class="k">${tr('خالی', 'Free')}</span><span class="v ltr-iso">${formatBytes(card.free_bytes)}</span></div>
        </div>

        <div class="drive-card-meta">${tr('آخرین اسکن:', 'Last scan:')} ${esc(formatDate(card.last_scan_at))}</div>

        ${isAll ? `
          <div class="drive-card-actions">
            <button type="button" class="btn btn-primary btn-sm" data-card-action="scan-all">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><polygon points="10 8 16 12 10 16 10 8"></polygon></svg>
              <span>${tr('اسکن همه', 'Scan All')}</span>
            </button>
            ${(effectiveStatus === 'scanning' || effectiveStatus === 'running')
              ? `<button type="button" class="btn btn-secondary btn-sm" data-card-action="pause-scan">${tr('توقف', 'Pause')}</button>`
              : ''}
          </div>
        ` : `
          <div class="drive-card-actions">
            <button type="button" class="btn btn-primary btn-sm" data-card-action="open-page" data-drive-slug="${esc(slug)}">
              <span>${tr('باز کردن صفحه', 'Open Page')}</span>
            </button>
            <button type="button" class="btn btn-secondary btn-sm" data-card-action="scan" data-drive-id="${card.id}" title="${tr('اسکن درایو', 'Scan Drive')}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"></path><path d="M21 3v5h-5"></path></svg>
              <span>${tr('اسکن', 'Scan')}</span>
            </button>
            ${card.paused_session_id
              ? `<button type="button" class="btn btn-secondary btn-sm" data-card-action="resume" data-session-id="${card.paused_session_id}">${tr('ادامه', 'Resume')}</button>`
              : ((effectiveStatus === 'scanning' || effectiveStatus === 'running')
                ? `<button type="button" class="btn btn-secondary btn-sm" data-card-action="pause-scan">${tr('توقف', 'Pause')}</button>`
                : '')
            }
            <button type="button" class="btn-icon-sq ${card.is_airing ? 'is-active' : ''}" data-card-action="toggle-airing" data-drive-id="${card.id}" data-airing="${card.is_airing ? '1' : '0'}" title="${card.is_airing ? tr('برداشتن برچسب درحال پخش', 'Unmark Airing') : tr('علامت‌گذاری درحال پخش', 'Mark Airing')}" aria-label="${card.is_airing ? tr('عادی', 'Unmark Airing') : tr('درحال پخش', 'Mark Airing')}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v4"></path><circle cx="12" cy="12" r="3"></circle><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"></path></svg>
            </button>
            <button type="button" class="btn-icon-sq is-danger" data-card-action="remove" data-drive-id="${card.id}" title="${tr('حذف از فهرست برنامه', 'Remove from list')}" aria-label="${tr('حذف', 'Remove')}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>
            </button>
          </div>
        `}
      </article>
    `;
  }

  function renderDriveCards() {
    const grid = $('driveCardsGrid');
    if (!grid) return;
    if (!STATE.allCard && STATE.drives.length === 0) {
      grid.innerHTML = `<div class="empty-state">${tr('هنوز درایو یا پوشه‌ای اضافه نشده است. دکمهٔ «+ افزودن درایو» را بزنید.', 'No drives or folders added yet. Click "+ Add Drive" to begin.')}</div>`;
      return;
    }
    const parts = [];
    if (STATE.allCard && STATE.drives.length > 0) parts.push(buildDriveCardHtml(STATE.allCard, true));
    for (const d of STATE.drives) parts.push(buildDriveCardHtml(d, false));
    if (!parts.length) {
      grid.innerHTML = `<div class="empty-state">${tr('هنوز درایو یا پوشه‌ای اضافه نشده است. دکمهٔ «افزودن درایو» را بزنید.', 'No drives or folders added yet. Click "Add Drive" to begin.')}</div>`;
      return;
    }
    grid.innerHTML = parts.join('');

    grid.querySelectorAll('[data-drive-card]').forEach((cardEl) => {
      const selectCard = () => {
        STATE.activeDriveId = Number(cardEl.getAttribute('data-drive-card') || 0);
        renderHeroSummary();
        renderDriveCards();
        updateDriveContextLabel();
        loadRecentPosters();
      };
      cardEl.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        selectCard();
      });
      cardEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectCard();
        }
      });
    });

    bindDriveCardActions(grid, loadDashboard);
  }

  function bindDriveCardActions(grid, refreshFn) {
    grid.querySelectorAll('[data-card-action]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const act = btn.getAttribute('data-card-action');
        const drvId = Number(btn.getAttribute('data-drive-id') || 0);
        try {
          if (act === 'open-page') {
            const slug = btn.getAttribute('data-drive-slug') || '';
            if (slug) navigateToDrive(slug);
          } else if (act === 'scan' && drvId > 0) {
            await api('/api/scan/start', { method: 'POST', body: { drive_ids: [drvId], scan_type: 'full' } });
            toast(tr('اسکن واقعی درایو آغاز شد.', 'Drive scan started.'), 'ok');
            pollTasksOnce();
            setTimeout(refreshFn, 600);
          } else if (act === 'scan-all') {
            const ids = STATE.drives.map((d) => d.id);
            if (!ids.length) {
              toast(tr('ابتدا یک درایو یا پوشه اضافه کنید.', 'Add a drive or folder first.'), 'warn');
              return;
            }
            await api('/api/scan/start', { method: 'POST', body: { drive_ids: ids, scan_type: 'full' } });
            toast(tr('اسکن همهٔ درایوها آغاز شد.', 'Scan started for all drives.'), 'ok');
            pollTasksOnce();
          } else if (act === 'pause-scan') {
            await api('/api/scan/pause', { method: 'POST' });
            toast(tr('درخواست توقف اسکن ارسال شد.', 'Pause requested.'), 'warn');
            pollTasksOnce();
          } else if (act === 'resume') {
            const sid = Number(btn.getAttribute('data-session-id') || 0);
            await api(`/api/scan/resume/${sid}`, { method: 'POST' });
            toast(tr('اسکن از سر گرفته شد.', 'Scan resumed.'), 'ok');
            pollTasksOnce();
          } else if (act === 'toggle-airing' && drvId > 0) {
            const currentlyAiring = btn.getAttribute('data-airing') === '1';
            await api(`/api/drives/${drvId}`, { method: 'PATCH', body: { is_airing: !currentlyAiring } });
            toast(tr('وضعیت «درحال پخش» درایو تغییر کرد.', 'Airing flag updated.'), 'ok');
            refreshFn();
          } else if (act === 'remove' && drvId > 0) {
            const drv = STATE.drives.find((d) => d.id === drvId);
            openModal(
              tr('حذف از فهرست برنامه', 'Remove from App List'),
              `
                <p style="margin-bottom:14px;">${tr('آیا مطمئن هستید که', 'Remove')} <strong>${esc(drv?.display_name || drv?.label || '')}</strong> ${tr('از فهرست برنامه حذف شود؟ هیچ فایلی روی هارد شما حذف نمی‌شود.', 'from the app list? No files on disk will be deleted.')}</p>
                <div class="btn-row">
                  <button type="button" class="btn btn-danger" id="confirmDeleteDriveBtn">${tr('بله، از فهرست حذف کن', 'Yes, Remove')}</button>
                  <button type="button" class="btn" id="cancelDeleteDriveBtn">${tr('انصراف', 'Cancel')}</button>
                </div>
              `,
            );
            $('cancelDeleteDriveBtn')?.addEventListener('click', closeModal);
            $('confirmDeleteDriveBtn')?.addEventListener('click', async () => {
              try {
                await api(`/api/drives/${drvId}`, { method: 'DELETE' });
                closeModal();
                toast(tr('درایو فقط از فهرست برنامه حذف شد.', 'Removed from list.'), 'ok');
                if (STATE.activeDriveId === drvId) STATE.activeDriveId = 0;
                refreshFn();
              } catch (err2) {
                toast(err2.message, 'err');
              }
            });
          }
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    });
  }

  // ===== DETERMINISTIC AUTO-GENERATED COVER (when no poster exists) =====
  const COVER_GRADIENTS = [
    'linear-gradient(145deg, #4338ca 0%, #6D4AFF 48%, #06B6D4 100%)',
    'linear-gradient(145deg, #0f172a 0%, #1d4ed8 55%, #0ea5e9 100%)',
    'linear-gradient(145deg, #3b0764 0%, #7c3aed 55%, #ec4899 100%)',
    'linear-gradient(145deg, #064e3b 0%, #059669 55%, #06b6d4 100%)',
    'linear-gradient(145deg, #1e1b4b 0%, #4f46e5 55%, #8b5cf6 100%)',
    'linear-gradient(145deg, #450a0a 0%, #b91c1c 55%, #f59e0b 100%)',
    'linear-gradient(145deg, #172554 0%, #0369a1 55%, #2dd4bf 100%)',
    'linear-gradient(145deg, #312e81 0%, #6366f1 55%, #38bdf8 100%)',
  ];

  function hashString(str) {
    let h = 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i += 1) {
      h = ((h << 5) - h) + s.charCodeAt(i);
      h |= 0;
    }
    return Math.abs(h);
  }

  function getCoverGradient(item) {
    const key = item.title_en || item.title_fa || String(item.id || 'media');
    return COVER_GRADIENTS[hashString(key) % COVER_GRADIENTS.length];
  }

  function buildGeneratedCoverHtml(item) {
    const label = item.title_en || item.title_fa || '?';
    const initial = label.trim().slice(0, 2).toUpperCase();
    const grad = getCoverGradient(item);
    return `
      <div class="poster-gen-cover" style="background:${grad};">
        <span class="poster-gen-badge">${esc(mediaTypeLabel(item.media_type))}</span>
        <div class="poster-gen-initial ltr-iso">${esc(initial)}</div>
        <div class="poster-gen-title">${esc(label)}</div>
      </div>
    `;
  }

  function renderSkeletonCards(count = 6) {
    return Array.from({ length: count }, () => `
      <div class="skeleton-card" aria-hidden="true">
        <div class="skeleton-box skeleton-poster"></div>
        <div class="skeleton-box skeleton-line"></div>
        <div class="skeleton-box skeleton-line short"></div>
      </div>
    `).join('');
  }

  function renderPosterCard(item) {
    const title = item.title_fa && item.title_en
      ? `${item.title_en} — ${item.title_fa}`
      : (item.title_en || item.title_fa || tr('بدون نام', 'Untitled'));
    const imgUrl = item.poster_api_url || (item.poster_path ? `/api/media/${item.id}/poster-image` : '');
    const metaParts = [mediaTypeLabel(item.media_type)];
    if (item.year) metaParts.push(String(item.year));

    const epCount = Number(item.file_count || 0);
    const missingChip = item.completeness_status === 'incomplete'
      ? `<span class="overlay-chip is-miss">${tr('دارای افتادگی', 'Missing Ep')}</span>`
      : '';
    const dupChip = item.has_duplicates
      ? `<span class="overlay-chip is-dup">${tr('تکراری', 'Dup')}</span>`
      : '';

    return `
      <button type="button" class="poster-card" data-media-id="${item.id}">
        <div class="poster-frame">
          ${imgUrl
            ? `<img src="${esc(imgUrl)}" alt="${esc(title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.insertAdjacentHTML('afterbegin', this.dataset.fallback); this.remove();" data-fallback="${esc(buildGeneratedCoverHtml(item))}" />`
            : buildGeneratedCoverHtml(item)
          }
          <div class="poster-hover-overlay">
            <div class="poster-overlay-row">
              <span class="overlay-chip tabular">${epCount} ${tr('فایل', 'files')}</span>
              ${missingChip}
              ${dupChip}
            </div>
          </div>
        </div>
        <div class="poster-body">
          <div class="poster-title">${esc(title)}</div>
          <div class="poster-meta">${esc(metaParts.join(' · '))}</div>
        </div>
      </button>
    `;
  }

  async function loadRecentPosters() {
    const grid = $('recentPosterGrid');
    const heading = $('recentPostersHeading');
    if (!grid) return;
    if (heading) {
      if (STATE.activeDriveId === 0) {
        heading.textContent = tr('تازه اضافه‌شده', 'Recently Added');
      } else {
        const drv = STATE.drives.find((d) => d.id === STATE.activeDriveId);
        heading.textContent = `${tr('تازه اضافه‌شده', 'Recently Added')} — ${drv?.display_name || drv?.label || ''}`;
      }
    }
    grid.classList.remove('is-empty');
    grid.innerHTML = renderSkeletonCards(5);
    try {
      const data = await api(`/api/posters/recent?drive_id=${STATE.activeDriveId}&limit=24`);
      const items = data.items || [];
      if (!items.length) {
        grid.classList.add('is-empty');
        grid.innerHTML = `
          <div class="empty-state">
            <div class="empty-ico" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="m10 9 5 3-5 3z"></path></svg>
            </div>
            <div><strong>${tr('هنوز پوستری ایندکس نشده است', 'No works indexed yet')}</strong></div>
            <div class="meta-line">${tr('پس از افزودن یک درایو یا پوشه واقعی و اجرای اسکن، آثار تازه با پوستر اینجا نمایش داده می‌شوند.', 'Add a drive or folder and run a scan to see your poster cinema row here.')}</div>
          </div>
        `;
        return;
      }
      grid.innerHTML = items.map(renderPosterCard).join('');
      grid.querySelectorAll('[data-media-id]').forEach((el) => {
        el.addEventListener('click', () => openMediaDetail(Number(el.getAttribute('data-media-id'))));
      });
    } catch (err) {
      grid.classList.add('is-empty');
      grid.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
    }
  }

  function closeCinemaDetail() {
    $('cinemaDetailBackdrop')?.classList.remove('open');
  }

  function renderEpisodeMapHtml(epInfo) {
    const seasons = epInfo.seasons || [];
    if (!seasons.length) {
      return `<div class="notice">${tr('اطلاعات قسمت/فصل از نام فایل‌ها استخراج نشده است.', 'No season/episode numbering detected from filenames.')}</div>`;
    }
    const blocks = seasons.map((s) => {
      const present = Array.isArray(s.present_episodes) ? s.present_episodes : [];
      const missing = Array.isArray(s.missing_episodes) ? s.missing_episodes : [];
      const dupes = Array.isArray(s.duplicate_episodes) ? s.duplicate_episodes : [];
      const dupSet = new Set(dupes);
      const missSet = new Set(missing);
      const maxEp = Math.max(0, ...present, ...missing, ...dupes);
      const tiles = [];
      for (let ep = 1; ep <= Math.min(maxEp, 200); ep += 1) {
        const cls = dupSet.has(ep) ? 'is-dup' : missSet.has(ep) ? 'is-miss' : present.includes(ep) ? 'is-ok' : '';
        if (!cls) continue;
        tiles.push(`<div class="ep-tile ${cls}" title="${tr('قسمت', 'Episode')} ${ep}">${ep}</div>`);
      }
      return `
        <div class="ep-season-block">
          <div class="ep-season-head">
            <span>${tr('فصل', 'Season')} ${s.season}</span>
            <span class="meta-line tabular">${present.length} ${tr('موجود', 'present')} · ${missing.length} ${tr('گم‌شده', 'missing')} · ${dupes.length} ${tr('تکراری', 'dup')}</span>
          </div>
          <div class="ep-grid">${tiles.join('') || `<div class="meta-line">—</div>`}</div>
        </div>
      `;
    }).join('');
    return `
      <div style="display:flex;flex-direction:column;gap:14px;">
        <div class="ep-legend">
          <span class="ep-legend-item"><span class="ep-swatch ok"></span>${tr('موجود', 'Present')}</span>
          <span class="ep-legend-item"><span class="ep-swatch miss"></span>${tr('گم‌شده', 'Missing')}</span>
          <span class="ep-legend-item"><span class="ep-swatch dup"></span>${tr('تکراری', 'Duplicate')}</span>
        </div>
        ${blocks}
      </div>
    `;
  }

  async function openMediaDetail(mediaId) {
    try {
      const [detail, epInfo] = await Promise.all([
        api(`/api/media/${mediaId}`),
        api(`/api/media/${mediaId}/episodes`),
      ]);
      const m = detail.item;
      const files = detail.files || [];
      const firstVideo = files.find((f) => /\.(mkv|mp4|avi|mov|wmv|webm|ts)$/i.test(f.filename || ''));
      const imgUrl = m.poster_api_url || (m.poster_path ? `/api/media/${m.id}/poster-image` : '');
      const coverGrad = getCoverGradient(m);
      const ambientStyle = imgUrl
        ? `background-image:url('${esc(imgUrl)}');`
        : `background:${coverGrad};`;

      $('cinemaDetailContent').innerHTML = `
        <div class="cinema-hero-banner">
          <div class="cinema-ambient-bg" style="${ambientStyle}"></div>
          <div class="cinema-ambient-scrim"></div>
          <div class="cinema-poster-slot">
            ${imgUrl ? `<img src="${esc(imgUrl)}" alt="${esc(m.title_en || m.title_fa || '')}" referrerpolicy="no-referrer" onerror="this.parentElement.innerHTML=this.dataset.fallback;" data-fallback="${esc(buildGeneratedCoverHtml(m))}" />` : buildGeneratedCoverHtml(m)}
          </div>
          <div class="cinema-hero-info">
            <div class="btn-row">
              <span class="hero-pill">${esc(mediaTypeLabel(m.media_type))}</span>
              ${m.year ? `<span class="hero-pill ltr-iso">${esc(m.year)}</span>` : ''}
              <span class="hero-pill tabular">${files.length} ${tr('فایل', 'files')}</span>
            </div>
            <h2 class="cinema-hero-title">${esc(m.title_en || m.title_fa || tr('بدون نام', 'Untitled'))}</h2>
            ${m.title_fa && m.title_en ? `<div class="cinema-hero-sub">${esc(m.title_fa)}</div>` : ''}
            <div class="mono-path" style="color:#B8C0D9;font-size:11.5px;">${esc(m.primary_folder_path || '—')}</div>
            <div class="btn-row" style="margin-top:4px;">
              <button type="button" class="btn btn-hero-white btn-sm" id="modalFetchPosterBtn">${tr('یافتن و ذخیرهٔ پوستر', 'Find & Cache Poster')}</button>
              ${firstVideo ? `<button type="button" class="btn btn-hero-ghost btn-sm" id="modalSendToVideoBtn">${tr('ابزار ویدیو (FFmpeg)', 'Send to FFmpeg')}</button>` : ''}
              ${m.primary_folder_path ? `<button type="button" class="btn btn-hero-ghost btn-sm" id="modalOpenFolderBtn">${tr('باز کردن پوشه', 'Open Folder')}</button>` : ''}
            </div>
          </div>
        </div>
        <div class="cinema-detail-scroll">
          <div>
            <h3 style="font-size:15px;font-weight:800;margin-bottom:10px;">${tr('نقشهٔ قسمت‌ها', 'Episode Map')}</h3>
            ${renderEpisodeMapHtml(epInfo)}
          </div>
          <div id="modalPosterCandidates"></div>
          <div>
            <h3 style="font-size:15px;font-weight:800;margin-bottom:10px;">${tr('فایل‌های ایندکس‌شده', 'Indexed Files')}</h3>
            <div class="table-wrap" style="max-height:240px;overflow-y:auto;">
              <table class="data-table">
                <thead><tr><th>${tr('فایل', 'File')}</th><th>${tr('فصل/قسمت', 'S/E')}</th><th>${tr('کیفیت', 'Quality')}</th><th>${tr('حجم', 'Size')}</th></tr></thead>
                <tbody>
                  ${files.slice(0, 80).map((f) => `
                    <tr>
                      <td class="mono-path">${esc(f.filename)}</td>
                      <td class="tabular ltr-iso">S${f.parsed_season ?? '?'}E${f.parsed_episode ?? f.parsed_chapter ?? '?'}</td>
                      <td>${esc(f.quality || '—')}</td>
                      <td class="tabular ltr-iso">${formatBytes(f.size_bytes)}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;

      $('cinemaDetailBackdrop')?.classList.add('open');

      $('modalOpenFolderBtn')?.addEventListener('click', async () => {
        try {
          const res = await api('/api/open-explorer', { method: 'POST', body: { path: m.primary_folder_path } });
          if (res.status === 'opened') toast(tr('پوشه باز شد.', 'Folder opened.'), 'ok');
          else toast(res.detail || tr('در این محیط پشتیبانی نمی‌شود.', 'Unsupported here.'), 'warn');
        } catch (err) {
          toast(err.message, 'err');
        }
      });

      $('modalSendToVideoBtn')?.addEventListener('click', () => {
        closeCinemaDetail();
        $('vidPathInput').value = firstVideo.path || '';
        switchView('video');
      });

      $('modalFetchPosterBtn')?.addEventListener('click', async () => {
        const box = $('modalPosterCandidates');
        box.innerHTML = `<div class="drive-card-meta">${tr('در حال جست‌وجوی پوستر...', 'Searching posters...')}</div>`;
        try {
          const res = await api('/api/posters/search', {
            method: 'POST',
            body: { title_en: m.title_en, title_fa: m.title_fa, media_type: m.media_type, year: m.year },
          });
          const list = res.candidates || [];
          if (!list.length) {
            box.innerHTML = `<div class="notice warn">${tr('پوستر آنلاینی پیدا نشد. می‌توانید poster.jpg را مستقیماً در پوشهٔ اثر قرار دهید.', 'No online posters found. Place poster.jpg directly in the folder.')}</div>`;
            return;
          }
          box.innerHTML = `
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px;">
              ${list.slice(0, 8).map((c) => `
                <div style="border:1px solid var(--border);border-radius:10px;padding:6px;display:flex;flex-direction:column;gap:6px;">
                  <img src="${esc(c.proxy_poster_url || c.poster_url)}" alt="${esc(c.title)}" referrerpolicy="no-referrer" style="width:100%;aspect-ratio:2/3;object-fit:cover;border-radius:6px;background:var(--bg-surface-soft);" />
                  <div class="drive-card-meta" style="font-size:11.5px;display:flex;justify-content:space-between;gap:4px;"><span>${esc(c.provider || c.source || '')}</span><span>${esc(c.year || '')}</span></div>
                  <button type="button" class="btn btn-primary btn-sm" data-cache-url="${esc(c.poster_url)}">${tr('ذخیره آفلاین', 'Cache Offline')}</button>
                </div>
              `).join('')}
            </div>
          `;
          box.querySelectorAll('[data-cache-url]').forEach((b) => {
            b.addEventListener('click', async () => {
              try {
                await api(`/api/posters/cache/${mediaId}`, {
                  method: 'POST',
                  body: { poster_url: b.getAttribute('data-cache-url') },
                });
                toast(tr('پوستر با موفقیت به‌صورت آفلاین ذخیره شد.', 'Poster cached offline.'), 'ok');
                openMediaDetail(mediaId);
                if (STATE.view === 'dashboard') loadRecentPosters();
                else if (STATE.view === 'archive') runArchiveSearch();
              } catch (err) {
                toast(err.message, 'err');
              }
            });
          });
        } catch (err) {
          box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
        }
      });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  // ===== ADD DRIVE / FOLDER MODAL =====
  async function openAddDriveOrFolderModal(mode = 'drive') {
    const isDrive = mode === 'drive';
    openModal(
      isDrive ? tr('افزودن درایو جدید', 'Add Drive') : tr('افزودن پوشهٔ آرشیو', 'Add Folder'),
      `
        <div style="display:flex;flex-direction:column;gap:14px;">
          <div class="field">
            <label for="addPathInput">${isDrive ? tr('مسیر درایو یا ریشه (مثلاً D:\\)', 'Drive Path (e.g. D:\\)') : tr('مسیر پوشه (مثلاً D:\\Anime\\در حال پخش)', 'Folder Path')}</label>
            <div class="btn-row">
              <input type="text" id="addPathInput" class="input" style="flex:1;direction:ltr;" placeholder="${isDrive ? 'D:\\' : 'D:\\Anime'}" />
              <button type="button" class="btn btn-sm" id="addNativePickBtn">${tr('انتخاب از This PC', 'Browse This PC')}</button>
            </div>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="addLabelInput">${tr('نام نمایشی', 'Display Name')}</label>
              <input type="text" id="addLabelInput" class="input" placeholder="${isDrive ? tr('هارد انیمه', 'Anime HDD') : tr('انیمه‌های درحال پخش', 'Airing Anime')}" />
            </div>
            <div class="field">
              <label for="addHintInput">${tr('نوع محتوا', 'Media Hint')}</label>
              <select id="addHintInput" class="select">
                <option value="mixed">${tr('ترکیبی', 'Mixed')}</option>
                <option value="anime">${tr('انیمه', 'Anime')}</option>
                <option value="donghua">${tr('دونگهوا', 'Donghua')}</option>
                <option value="manhwa">${tr('مانهوا', 'Manhwa')}</option>
                <option value="movie">${tr('فیلم', 'Movie')}</option>
                <option value="tv_series">${tr('سریال', 'Series')}</option>
              </select>
            </div>
          </div>
          <label class="check-row"><input type="checkbox" id="addAiringCheck" /> ${tr('علامت‌گذاری به‌عنوان پوشه/درایو «درحال پخش»', 'Mark as Airing folder/drive')}</label>
          <div class="btn-row">
            <button type="button" class="btn btn-primary" id="addConfirmBtn">${tr('ثبت', 'Add')}</button>
            <button type="button" class="btn" id="addCancelBtn">${tr('انصراف', 'Cancel')}</button>
          </div>
        </div>
      `,
    );

    $('addCancelBtn')?.addEventListener('click', closeModal);
    $('addNativePickBtn')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/system/pick-folder', { method: 'POST', body: { title: tr('انتخاب مسیر از This PC', 'Select Folder') } });
        if (res.path) $('addPathInput').value = res.path;
        else if (res.cancelled) toast(tr('انتخاب لغو شد.', 'Cancelled.'), 'info');
        else toast(res.detail || tr('انتخابگر بومی در این سیستم در دسترس نیست؛ مسیر را دستی وارد کنید.', 'Native picker unavailable here; enter path manually.'), 'warn');
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    $('addConfirmBtn')?.addEventListener('click', async () => {
      const rawPath = $('addPathInput').value.trim();
      const displayName = $('addLabelInput').value.trim();
      const mediaHint = $('addHintInput').value;
      const isAiring = $('addAiringCheck').checked;
      if (!rawPath) {
        toast(tr('لطفاً مسیر را وارد کنید.', 'Please enter a path.'), 'warn');
        return;
      }
      try {
        const res = await api('/api/drives/custom', {
          method: 'POST',
          body: { path: rawPath, display_name: displayName || rawPath, media_hint: mediaHint, is_airing: isAiring },
        });
        if (res.drive && isAiring) {
          await api(`/api/drives/${res.drive.id}`, { method: 'PATCH', body: { is_airing: true } });
        }
        closeModal();
        toast(tr('مسیر با موفقیت اضافه شد.', 'Added successfully.'), 'ok');
        loadDashboard();
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  }

  // ===== ARCHIVE VIEW =====
  function populateDriveFilterSelect() {
    const sel = $('archiveDriveFilter');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = `<option value="">${tr('همهٔ درایوها', 'All Drives')}</option>` +
      STATE.drives.map((d) => `<option value="${d.id}">${esc(d.display_name || d.label)} (${esc(d.label)})</option>`).join('');
    if (prev && STATE.drives.some((d) => String(d.id) === prev)) sel.value = prev;
    else if (STATE.activeDriveId > 0) sel.value = String(STATE.activeDriveId);
  }

  async function loadArchiveView() {
    if (!STATE.drives.length) {
      const dData = await api('/api/drives/cards').catch(() => ({ drives: [] }));
      STATE.drives = dData.drives || [];
    }
    populateDriveFilterSelect();
    await Promise.all([runArchiveSearch(), loadAliases()]);
  }

  function renderArchiveListView(items) {
    return `
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>${tr('پوستر', 'Poster')}</th><th>${tr('نام اثر', 'Title')}</th><th>${tr('نوع', 'Type')}</th><th>${tr('سال', 'Year')}</th><th>${tr('فایل‌ها', 'Files')}</th><th>${tr('وضعیت', 'Status')}</th></tr></thead>
          <tbody>
            ${items.map((m) => {
              const title = m.title_en || m.title_fa || tr('بدون نام', 'Untitled');
              const imgUrl = m.poster_api_url || (m.poster_path ? `/api/media/${m.id}/poster-image` : '');
              return `
                <tr class="clickable-row" data-media-id="${m.id}">
                  <td style="width:60px;">
                    <div class="palette-thumb" style="width:36px;height:52px;">
                      ${imgUrl
                        ? `<img src="${esc(imgUrl)}" alt="${esc(title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.innerHTML=this.dataset.fallback;" data-fallback="${esc(buildPaletteThumbFallback(m))}" />`
                        : buildPaletteThumbFallback(m)}
                    </div>
                  </td>
                  <td><strong>${esc(title)}</strong>${m.title_fa && m.title_en ? `<div class="drive-card-meta">${esc(m.title_fa)}</div>` : ''}</td>
                  <td>${esc(mediaTypeLabel(m.media_type))}</td>
                  <td class="tabular ltr-iso">${m.year || '—'}</td>
                  <td class="tabular">${m.file_count || 0}</td>
                  <td>
                    ${m.completeness_status === 'incomplete' ? `<span class="status-badge badge-err"><span class="status-dot"></span>${tr('ناقص', 'Missing')}</span>` : `<span class="status-badge badge-ok"><span class="status-dot"></span>${tr('کامل', 'Complete')}</span>`}
                    ${m.has_duplicates ? ` <span class="status-badge badge-dup"><span class="status-dot"></span>${tr('تکراری', 'Dup')}</span>` : ''}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderOnlinePosterCard(item, idx) {
    const title = item.title_fa && item.title_en && item.title_fa !== item.title_en
      ? `${item.title_en} — ${item.title_fa}`
      : (item.title_en || item.title_fa || tr('بدون نام', 'Untitled'));
    const imgUrl = item.proxy_poster_url || item.poster_url || '';
    const metaParts = [mediaTypeLabel(item.media_type)];
    if (item.year) metaParts.push(String(item.year));
    if (item.provider) metaParts.push(item.provider);
    return `
      <button type="button" class="poster-card" data-online-idx="${idx}">
        <div class="poster-frame">
          ${imgUrl
            ? `<img src="${esc(imgUrl)}" alt="${esc(title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.insertAdjacentHTML('afterbegin', this.dataset.fallback); this.remove();" data-fallback="${esc(buildGeneratedCoverHtml(item))}" />`
            : buildGeneratedCoverHtml(item)
          }
          <div class="poster-hover-overlay">
            <div class="poster-overlay-row">
              <span class="overlay-chip is-online">${esc(item.provider || tr('آنلاین', 'Online'))}</span>
              ${item.year ? `<span class="overlay-chip tabular">${esc(item.year)}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="poster-body">
          <div class="poster-title">${esc(title)}</div>
          <div class="poster-meta">${esc(metaParts.join(' · '))}</div>
        </div>
      </button>
    `;
  }

  function openOnlineDetail(item) {
    if (!item) return;
    const title = item.title_en || item.title_fa || tr('بدون نام', 'Untitled');
    const imgUrl = item.proxy_poster_url || item.poster_url || '';
    const coverGrad = getCoverGradient(item);
    const ambientStyle = imgUrl
      ? `background-image:url('${esc(imgUrl)}');`
      : `background:${coverGrad};`;
    const folderName = item.standard_folder_name || title;
    const safeExtUrl = /^https?:\/\//i.test(item.external_url || '') ? item.external_url : '';

    $('cinemaDetailContent').innerHTML = `
      <div class="cinema-hero-banner">
        <div class="cinema-ambient-bg" style="${ambientStyle}"></div>
        <div class="cinema-ambient-scrim"></div>
        <div class="cinema-poster-slot">
          ${imgUrl ? `<img src="${esc(imgUrl)}" alt="${esc(title)}" referrerpolicy="no-referrer" onerror="this.parentElement.innerHTML=this.dataset.fallback;" data-fallback="${esc(buildGeneratedCoverHtml(item))}" />` : buildGeneratedCoverHtml(item)}
        </div>
        <div class="cinema-hero-info">
          <div class="btn-row">
            <span class="hero-pill">${esc(item.provider || tr('آنلاین', 'Online'))}</span>
            <span class="hero-pill">${esc(mediaTypeLabel(item.media_type))}</span>
            ${item.year ? `<span class="hero-pill ltr-iso">${esc(item.year)}</span>` : ''}
          </div>
          <h2 class="cinema-hero-title">${esc(title)}</h2>
          ${item.title_fa && item.title_fa !== title ? `<div class="cinema-hero-sub">${esc(item.title_fa)}</div>` : ''}
          ${item.title_romaji ? `<div class="cinema-hero-sub ltr-iso">${esc(item.title_romaji)}</div>` : ''}
          <div style="color:#B8C0D9;font-size:12px;">${tr('نام پوشه استاندارد:', 'Standard folder:')} <span class="mono-path ltr-iso" style="color:#E2E8F0;unicode-bidi:isolate;">${esc(folderName)}</span></div>
          <div class="btn-row" style="margin-top:4px;">
            <button type="button" class="btn btn-hero-white btn-sm" id="onlineCopyFolderBtn">${tr('کپی نام پوشه', 'Copy Folder Name')}</button>
            ${safeExtUrl ? `<a class="btn btn-hero-ghost btn-sm" href="${esc(safeExtUrl)}" target="_blank" rel="noopener noreferrer">${tr('مشاهده در منبع', 'Open Source')}</a>` : ''}
          </div>
        </div>
      </div>
      <div class="cinema-detail-scroll">
        <div>
          <h3 style="font-size:15px;font-weight:800;margin-bottom:8px;">${tr('معرفی اثر (آنلاین)', 'Overview (Online)')}</h3>
          <p style="font-size:13.5px;line-height:1.75;color:var(--text-secondary);">${esc(item.overview || tr('توضیحاتی از منبع آنلاین دریافت نشد.', 'No synopsis available from this source.'))}</p>
        </div>
        <div class="notice">${tr('این اثر از اینترنت دریافت شده و هنوز در درایوهای اسکن‌شدهٔ شما پیدا نشد.', 'Fetched live from the internet — not yet found on your scanned local drives.')}</div>
      </div>
    `;
    $('cinemaDetailBackdrop')?.classList.add('open');
    $('onlineCopyFolderBtn')?.addEventListener('click', () => {
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(folderName).then(
          () => toast(tr('نام پوشه کپی شد.', 'Folder name copied.'), 'ok'),
          () => toast(folderName, 'ok'),
        );
      } else {
        toast(folderName, 'ok');
      }
    });
  }

  async function runArchiveSearch() {
    const grid = $('archivePosterGrid');
    const q = $('archiveSearchInput')?.value.trim() || '';
    const driveId = $('archiveDriveFilter')?.value || '';
    const mediaType = $('archiveTypeFilter')?.value || '';
    const missingOnly = Boolean($('archiveMissingOnly')?.checked);
    const dupesOnly = Boolean($('archiveDupesOnly')?.checked);
    const airingOnly = Boolean($('archiveAiringOnly')?.checked);

    const seq = ++STATE.archiveSeq;
    if (STATE.archiveAbort) STATE.archiveAbort.abort();
    if (STATE.archiveOnlineAbort) STATE.archiveOnlineAbort.abort();
    const localAbort = new AbortController();
    STATE.archiveAbort = localAbort;

    grid.className = STATE.archiveLayout === 'list' ? '' : 'poster-grid';
    if (STATE.archiveLayout === 'wall') grid.innerHTML = renderSkeletonCards(8);

    try {
      const qs = new URLSearchParams();
      if (q) qs.set('q', q);
      if (driveId) qs.set('drive_id', driveId);
      if (mediaType) qs.set('media_type', mediaType);
      qs.set('limit', '120');

      let items = [];
      if (q) {
        const res = await fetch(`/api/search?${qs.toString()}`, { signal: localAbort.signal });
        if (!res.ok) throw new Error('خطا در جست‌وجوی محلی');
        const data = await res.json();
        items = data.results || [];
      } else {
        const res = await fetch(`/api/media?limit=200${mediaType ? `&media_type=${encodeURIComponent(mediaType)}` : ''}`, { signal: localAbort.signal });
        if (!res.ok) throw new Error('خطا در خواندن کتابخانه');
        const data = await res.json();
        items = data.items || [];
        if (driveId) items = items.filter((m) => String(m.primary_drive_id) === driveId);
      }

      if (seq !== STATE.archiveSeq) return;

      if (missingOnly) items = items.filter((m) => m.completeness_status === 'incomplete');
      if (dupesOnly) items = items.filter((m) => m.has_duplicates);
      if (airingOnly) {
        const airingIds = new Set(STATE.drives.filter((d) => d.is_airing).map((d) => d.id));
        items = items.filter((m) => airingIds.has(m.primary_drive_id));
      }

      const localHtml = items.length
        ? (STATE.archiveLayout === 'list' ? renderArchiveListView(items) : items.map(renderPosterCard).join(''))
        : '';

      if (q && q.length >= 2) {
        grid.className = '';
        grid.innerHTML = `
          ${localHtml
            ? `<div class="${STATE.archiveLayout === 'list' ? '' : 'poster-grid'}">${localHtml}</div>`
            : `<div class="notice" id="archiveLocalNotice" style="margin-bottom:16px;">${tr('در درایوهای اسکن‌شده پیدا نشد — در حال جست‌وجوی خودکار در اینترنت...', 'Not found on scanned drives — searching the internet automatically...')}</div>`
          }
          <div id="archiveOnlineSection" style="margin-top:20px;">
            <div class="online-section-head">
              <strong>${tr('نتایج آنلاین از اینترنت', 'Online Results')}</strong>
              <span class="meta-line" id="archiveOnlineStatus">${tr('در حال اتصال خودکار به منابع آنلاین...', 'Connecting to online databases...')}</span>
            </div>
            <div class="poster-grid" id="archiveOnlineGrid">${renderSkeletonCards(5)}</div>
          </div>
        `;
        grid.querySelectorAll('[data-media-id]').forEach((el) => {
          el.addEventListener('click', () => openMediaDetail(Number(el.getAttribute('data-media-id'))));
        });

        const onlineAbort = new AbortController();
        STATE.archiveOnlineAbort = onlineAbort;
        fetch(`/api/search/online?q=${encodeURIComponent(q)}${mediaType ? `&media_type=${encodeURIComponent(mediaType)}` : ''}&limit=10`, { signal: onlineAbort.signal })
          .then((r) => r.json())
          .then((onlineRes) => {
            if (seq !== STATE.archiveSeq) return;
            const oGrid = $('archiveOnlineGrid');
            const oStatus = $('archiveOnlineStatus');
            const localNotice = $('archiveLocalNotice');
            if (!oGrid) return;
            const onlineItems = onlineRes.results || [];
            if (localNotice) {
              localNotice.textContent = onlineItems.length
                ? tr('در درایوهای اسکن‌شده پیدا نشد؛ نتایج واقعی به‌صورت خودکار از اینترنت دریافت شد.', 'Not found on scanned drives — showing live online results.')
                : tr('این اثر در درایوهای اسکن‌شده و منابع آنلاین پیدا نشد.', 'Not found on scanned drives or online sources.');
            }
            if (oStatus) {
              oStatus.textContent = onlineRes.translated_from_fa
                ? `${onlineItems.length} ${tr('نتیجه', 'results')} (${onlineRes.resolved_query}) · ${onlineRes.elapsed_ms || 0}ms`
                : onlineRes.offline
                  ? tr('اینترنت در دسترس نیست', 'Offline')
                  : `${onlineItems.length} ${tr('نتیجه', 'results')} · ${onlineRes.elapsed_ms || 0}ms`;
            }
            if (!onlineItems.length) {
              oGrid.innerHTML = `<div class="empty-state">${esc(onlineRes.message || tr('نتیجهٔ آنلاینی یافت نشد.', 'No online results found.'))}</div>`;
              return;
            }
            oGrid.innerHTML = onlineItems.map((it, i) => renderOnlinePosterCard(it, i)).join('');
            oGrid.querySelectorAll('[data-online-idx]').forEach((el) => {
              el.addEventListener('click', () => openOnlineDetail(onlineItems[Number(el.getAttribute('data-online-idx'))]));
            });
          })
          .catch(() => {
            if (seq !== STATE.archiveSeq) return;
            const oGrid = $('archiveOnlineGrid');
            if (oGrid) oGrid.innerHTML = `<div class="notice warn">${tr('اتصال به اینترنت برقرار نشد.', 'Could not connect to online sources.')}</div>`;
          });
        return;
      }

      if (!items.length) {
        grid.className = 'poster-grid';
        grid.innerHTML = `
          <div class="empty-state">
            <div class="empty-ico" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path></svg>
            </div>
            <div><strong>${tr('نتیجه‌ای یافت نشد', 'No matching works found')}</strong></div>
            <div class="meta-line">${tr('عبارت جست‌وجو یا فیلترها را تغییر دهید، یا یک درایو را اسکن کنید.', 'Try a different query or filter, or scan a drive first.')}</div>
          </div>
        `;
        return;
      }

      grid.innerHTML = localHtml;
      grid.querySelectorAll('[data-media-id]').forEach((el) => {
        el.addEventListener('click', () => openMediaDetail(Number(el.getAttribute('data-media-id'))));
      });
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (seq !== STATE.archiveSeq) return;
      grid.className = 'poster-grid';
      grid.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
    }
  }

  async function loadAliases() {
    const box = $('aliasListBox');
    if (!box) return;
    try {
      const data = await api('/api/aliases');
      const groups = data.groups || [];
      if (!groups.length) {
        box.innerHTML = `<div class="drive-card-meta">${tr('نام جایگزینی ثبت نشده است.', 'No aliases registered.')}</div>`;
        return;
      }
      box.innerHTML = groups.slice(0, 40).map((g) => {
        const names = (g.aliases || []).map((a) => String(a.text || a.alias_text || '').trim()).filter(Boolean);
        return `
        <div style="padding:7px 0;border-bottom:1px solid var(--border);font-size:13px;display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;">
          <strong class="ltr-iso" style="color:var(--text-main);">${esc(g.group_key)}</strong>
          <span style="color:var(--text-muted);">${esc(names.join(' ، ') || '—')}</span>
        </div>
      `;
      }).join('');
    } catch (err) {
      box.innerHTML = `<div class="drive-card-meta">${esc(err.message)}</div>`;
    }
  }

  async function runArchiveTool(kind) {
    const out = $('archiveToolOutput');
    out.innerHTML = `<div class="notice">${tr('در حال بررسی...', 'Checking...')}</div>`;
    try {
      if (kind === 'fixnames') {
        const res = await api('/api/tools/fixnames-preview');
        const items = res.items || [];
        if (!items.length) {
          out.innerHTML = `<div class="notice ok">${tr('همهٔ نام پوشه‌ها تمیز هستند.', 'All folder names look clean.')}</div>`;
          return;
        }
        out.innerHTML = `
          <div class="table-wrap" style="margin-bottom:16px;">
            <table class="data-table">
              <thead><tr><th>${tr('نام فعلی', 'Current')}</th><th>${tr('پیشنهاد استاندارد', 'Suggested')}</th></tr></thead>
              <tbody>${items.slice(0, 30).map((i) => `<tr><td class="mono-path">${esc(i.old_name)}</td><td class="mono-path">${esc(i.new_name)}</td></tr>`).join('')}</tbody>
            </table>
          </div>
        `;
      } else if (kind === 'dupes') {
        const res = await api('/api/tools/dupes-preview');
        const groups = res.groups || [];
        if (!groups.length) {
          out.innerHTML = `<div class="notice ok">${tr('پوشهٔ تکراری یافت نشد.', 'No duplicate folders found.')}</div>`;
          return;
        }
        out.innerHTML = `<div class="notice warn" style="margin-bottom:14px;">${groups.length} ${tr('گروه تکراری شناسایی شد:', 'duplicate groups found:')} ${esc(groups.slice(0, 8).map((g) => g.title || g.key).join('، '))}</div>`;
      } else if (kind === 'missing') {
        const res = await api('/api/tools/airing');
        const list = res.items || res.airing || [];
        out.innerHTML = `<div class="notice" style="margin-bottom:14px;">${list.length} ${tr('مورد درحال پخش بررسی شد.', 'airing titles checked.')}${res.message ? ` — ${esc(res.message)}` : ''}</div>`;
      } else if (kind === 'marveldc') {
        const res = await api('/api/tools/marveldc');
        const missing = res.missing || [];
        out.innerHTML = `<div class="notice ${missing.length ? 'warn' : 'ok'}" style="margin-bottom:14px;">Marvel / DC: ${missing.length} ${tr('اثر غایب از', 'missing out of')} ${res.total || 0}.</div>`;
      }
    } catch (err) {
      out.innerHTML = `<div class="notice danger" style="margin-bottom:14px;">${esc(err.message)}</div>`;
    }
  }

  // ===== NEW FILES / ORGANIZER VIEW =====
  async function loadIncomingView() {
    try {
      const sData = await api('/api/settings');
      if (sData.settings?.incoming_folder && !$('incFolderInput').value) {
        $('incFolderInput').value = sData.settings.incoming_folder;
      }
      if (STATE.drives[0]?.path && !$('incTargetRootInput').value) {
        $('incTargetRootInput').value = STATE.drives[0].path;
      }
      await loadOrganizerHistory();
    } catch {
      // ignore initial settings load error
    }
  }

  async function loadOrganizerHistory() {
    const box = $('incHistoryBox');
    try {
      const res = await api('/api/organizer/history');
      STATE.historyBatches = res.batches || [];
      const activeUndo = STATE.historyBatches.find((b) => !b.undone);
      $('incUndoBtn').disabled = !activeUndo;
      if (!STATE.historyBatches.length) {
        box.innerHTML = `<div class="drive-card-meta">${tr('هنوز انتقالی انجام نشده است.', 'No move batches recorded yet.')}</div>`;
        return;
      }
      box.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>${tr('زمان', 'Time')}</th><th>${tr('تعداد فایل', 'Files')}</th><th>${tr('وضعیت', 'Status')}</th><th>${tr('عملیات', 'Action')}</th></tr></thead>
            <tbody>
              ${STATE.historyBatches.slice(0, 20).map((b) => `
                <tr>
                  <td>${esc(formatDate(b.created_at))}</td>
                  <td class="tabular">${b.moved_count || (b.moves || []).length}</td>
                  <td>${b.undone ? tr('برگردانده‌شده', 'Undone') : tr('انجام‌شده', 'Applied')}</td>
                  <td>${b.undone ? '—' : `<button type="button" class="btn btn-sm" data-undo-batch="${esc(b.batch_id)}">${tr('برگرداندن (Undo)', 'Undo')}</button>`}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
      box.querySelectorAll('[data-undo-batch]').forEach((btn) => {
        btn.addEventListener('click', () => runUndoBatch(btn.getAttribute('data-undo-batch')));
      });
    } catch (err) {
      box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
    }
  }

  async function runOrganizerPreview() {
    const inc = $('incFolderInput').value.trim();
    const target = $('incTargetRootInput').value.trim();
    if (!inc) {
      toast(tr('مسیر پوشهٔ فایل‌های جدید را وارد کنید.', 'Enter incoming folder path.'), 'warn');
      return;
    }
    const box = $('incPreviewTableBox');
    box.innerHTML = `<div class="notice">${tr('در حال تحلیل فایل‌های واقعی...', 'Analyzing real files...')}</div>`;
    try {
      const res = await api('/api/organizer/preview', {
        method: 'POST',
        body: { incoming_folder: inc, target_root_folder: target },
      });
      STATE.activePreviewId = res.preview_id || null;
      STATE.activePreviewItems = res.items || [];
      if (!STATE.activePreviewItems.length) {
        $('incApplyBtn').disabled = true;
        box.innerHTML = `<div class="notice ok">${tr('فایل رسانه‌ای برای مرتب‌سازی در این پوشه پیدا نشد.', 'No media files found in this folder.')}</div>`;
        return;
      }
      const needsReview = STATE.activePreviewItems.filter((i) => i.action === 'needs_review').length;
      const movable = STATE.activePreviewItems.filter((i) => i.action === 'move_to_existing' || i.action === 'create_new_folder').length;
      $('incApplyBtn').disabled = movable === 0;

      box.innerHTML = `
        <div class="notice ${needsReview > 0 ? 'warn' : 'ok'}" style="margin-bottom:14px;">
          ${STATE.activePreviewItems.length} ${tr('فایل بررسی شد ·', 'files scanned ·')}
          ${movable} ${tr('آمادهٔ انتقال ·', 'ready to move ·')}
          ${needsReview} ${tr('نیاز به بررسی دستی', 'needs manual review')}
        </div>
        <label class="check-row" style="margin-bottom:14px;">
          <input type="checkbox" id="incConfirmMoveCheck" />
          ${tr('مقایسهٔ «قبل» و «بعد» را بررسی کردم و اجازهٔ انتقال ایمن فایل‌های انتخاب‌شده را می‌دهم.', 'I reviewed the Before / After plan and confirm moving selected files.')}
        </label>
        <div class="org-diff-list">
          ${STATE.activePreviewItems.map((it, idx) => {
            const isMovable = it.action === 'move_to_existing' || it.action === 'create_new_folder';
            const badgeCls = isMovable ? 'badge-ok' : it.action === 'needs_review' ? 'badge-warn' : 'badge-neutral';
            return `
              <div class="org-diff-card">
                <div class="org-diff-head">
                  <label class="check-row">
                    <input type="checkbox" data-org-idx="${idx}" ${isMovable ? 'checked' : ''} ${isMovable ? '' : 'disabled'} />
                    <strong class="mono-path">${esc(it.filename)}</strong>
                  </label>
                  <div class="btn-row">
                    <span class="meta-line tabular ltr-iso">${formatBytes(it.size_bytes)}</span>
                    <span class="status-badge ${badgeCls}"><span class="status-dot"></span>${esc(it.action)}</span>
                  </div>
                </div>
                <div class="org-diff-cols">
                  <div class="org-box">
                    <div class="org-box-label">${tr('قبل (مسیر فعلی)', 'BEFORE (CURRENT PATH)')}</div>
                    <div class="mono-path">${esc(it.source_path || it.filename)}</div>
                  </div>
                  <div class="org-arrow" aria-hidden="true">${isRtlLang(STATE.lang) ? '←' : '→'}</div>
                  <div class="org-box ${isMovable ? 'is-after' : ''}">
                    <div class="org-box-label">${tr('بعد (مقصد پیشنهادی)', 'AFTER (PROPOSED DESTINATION)')}</div>
                    <div class="mono-path">${esc(it.proposed_dest || tr('انتقال انجام نمی‌شود', 'No move planned'))}</div>
                  </div>
                </div>
                ${it.reason ? `<div class="drive-card-meta">${esc(it.reason)}</div>` : ''}
              </div>
            `;
          }).join('')}
        </div>
      `;
    } catch (err) {
      $('incApplyBtn').disabled = true;
      box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
    }
  }

  async function runOrganizerApply() {
    if (!STATE.activePreviewId) return;
    const confirmed = Boolean($('incConfirmMoveCheck')?.checked);
    if (!confirmed) {
      toast(tr('لطفاً ابتدا تیک تأیید پیش‌نمایش را بزنید.', 'Please check the confirmation box first.'), 'warn');
      return;
    }
    const chosen = [];
    document.querySelectorAll('[data-org-idx]').forEach((cb) => {
      if (cb.checked) chosen.push(STATE.activePreviewItems[Number(cb.getAttribute('data-org-idx'))]);
    });
    if (!chosen.length) {
      toast(tr('هیچ فایلی انتخاب نشده است.', 'No files selected.'), 'warn');
      return;
    }
    try {
      const res = await api('/api/organizer/apply', {
        method: 'POST',
        body: { items: chosen, user_confirmed: true, preview_id: STATE.activePreviewId },
      });
      toast(`${res.moved_count} ${tr('فایل با موفقیت منتقل شد.', 'files moved safely.')}${res.skipped_count ? ` (${res.skipped_count} ${tr('رد شد', 'skipped')})` : ''}`, 'ok');
      $('incApplyBtn').disabled = true;
      await loadOrganizerHistory();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function runUndoBatch(batchId) {
    try {
      const res = await api('/api/organizer/undo', { method: 'POST', body: batchId ? { batch_id: batchId } : {} });
      toast(`${res.restored_count || 0} ${tr('فایل به مسیر اصلی برگردانده شد.', 'files restored to original paths.')}`, 'ok');
      await loadOrganizerHistory();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function runSourceLookup() {
    const raw = $('incFolderInput').value.trim();
    const guessed = raw ? raw.split(/[\\/]/).filter(Boolean).pop() : '';
    openModal(
      tr('جست‌وجوی نام از منابع (ترتیب anime_all.py)', 'Source Priority Lookup'),
      `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="btn-row">
            <input type="text" id="srcQueryInput" class="input" style="flex:1;" value="${esc(guessed)}" placeholder="Solo Leveling" />
            <button type="button" class="btn btn-primary" id="srcRunBtn">${tr('جست‌وجو', 'Lookup')}</button>
          </div>
          <div id="srcModalResults" class="drive-card-meta">${tr('ترتیب: تلگرام ← valamoviez.org ← mymoviz.co ← link_webs.txt ← AniList/TMDB', 'Order: Telegram → valamoviez.org → mymoviz.co → link_webs.txt → AniList/TMDB')}</div>
        </div>
      `,
    );
    const execute = async () => {
      const q = $('srcQueryInput').value.trim();
      if (!q) return;
      const box = $('srcModalResults');
      box.textContent = tr('در حال جست‌وجو...', 'Searching...');
      try {
        const res = await api(`/api/sources/lookup?q=${encodeURIComponent(q)}`);
        const hits = res.candidates || [];
        if (!hits.length) {
          box.innerHTML = `<div class="notice warn">${tr('نتیجه‌ای از منابع دریافت نشد.', 'No results returned from sources.')}</div>`;
          return;
        }
        box.innerHTML = hits.map((h) => `
          <div style="padding:10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;">
            <strong>${esc(h.title_en || h.title || '')}</strong>${h.title_fa ? ` & ${esc(h.title_fa)}` : ''} ${h.year ? `[${esc(h.year)}]` : ''}
            <div class="drive-card-meta">${tr('منبع:', 'Source:')} ${esc(h.source || '')}</div>
          </div>
        `).join('');
      } catch (err) {
        box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
      }
    };
    $('srcRunBtn')?.addEventListener('click', execute);
  }

  // ===== TELEGRAM VIEW =====
  async function loadTelegramView() {
    try {
      const [status, bridge, dlData] = await Promise.all([
        api('/api/telegram/status'),
        api('/api/telegram/bridge/status'),
        api('/api/telegram/downloads'),
      ]);
      if (status.proxy) $('tgProxyInput').value = status.proxy;
      $('tgApiIdInput').placeholder = status.api_id_configured ? tr('ذخیره شده (رمزگذاری)', 'Configured (encrypted)') : '12345678';
      $('tgApiHashInput').placeholder = status.api_hash_configured ? (status.api_hash_masked || '••••••••') : '32-char hex';

      const encLabel = bridge.encryption_mode === 'dpapi'
        ? tr('DPAPI + AES-256-GCM', 'DPAPI + AES-256-GCM')
        : tr('AES-256-GCM', 'AES-256-GCM');
      const tgBadge = $('tgBridgeStatusText');
      if (tgBadge) {
        tgBadge.className = `status-badge ${bridge.logged_in ? 'badge-ok' : bridge.telethon_installed ? 'badge-warn' : 'badge-neutral'}`;
        tgBadge.textContent = bridge.logged_in
          ? `${tr('متصل:', 'Connected:')} ${bridge.username || 'OK'} · ${encLabel}`
          : `${bridge.telethon_installed ? tr('آمادهٔ ورود', 'Ready to sign in') : tr('Telethon نصب نیست', 'Telethon missing')} · ${encLabel}`;
      }

      const notice = $('tgNoticeBox');
      if (bridge.logged_in) {
        notice.className = 'notice ok';
        notice.textContent = `${tr('حساب تلگرام متصل است:', 'Telegram connected:')} ${bridge.username || ''}`;
      } else if (!bridge.telethon_installed) {
        notice.className = 'notice warn';
        notice.textContent = bridge.message || tr('برای دانلود واقعی از تلگرام، فایل python_helper\\install_helper.bat را روی ویندوز اجرا کنید.', 'Run python_helper\\install_helper.bat to install Telethon.');
      } else {
        notice.className = 'notice';
        notice.textContent = bridge.message || tr('اطلاعات API ID و API Hash را ذخیره کرده و سپس کد ورود بگیرید.', 'Save API ID and API Hash, then request a login code.');
      }

      const channels = status.channels || [];
      $('tgChannelsListBox').innerHTML = channels.length
        ? channels.map((ch) => `<span style="display:inline-flex;align-items:center;gap:6px;margin:0 0 6px 8px;padding:4px 10px;border:1px solid var(--border);border-radius:6px;">@${esc(ch)} <button type="button" class="btn btn-sm" style="min-height:22px;padding:0 6px;" data-del-channel="${esc(ch)}">×</button></span>`).join('')
        : tr('هنوز کانالی اضافه نشده است.', 'No channels added yet.');

      $('tgChannelsListBox').querySelectorAll('[data-del-channel]').forEach((b) => {
        b.addEventListener('click', async () => {
          await api(`/api/telegram/channels/${encodeURIComponent(b.getAttribute('data-del-channel'))}`, { method: 'DELETE' });
          loadTelegramView();
        });
      });

      renderTelegramQueue(dlData.downloads || []);
    } catch (err) {
      $('tgNoticeBox').className = 'notice danger';
      $('tgNoticeBox').textContent = err.message;
    }
  }

  function renderTelegramQueue(downloads) {
    const box = $('tgDownloadQueueBox');
    if (!downloads.length) {
      box.innerHTML = `<div class="drive-card-meta">${tr('صف دانلود خالی است.', 'Download queue is empty.')}</div>`;
      return;
    }
    box.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>${tr('فایل', 'File')}</th><th>${tr('کیفیت', 'Quality')}</th><th>${tr('پیشرفت', 'Progress')}</th><th>${tr('وضعیت', 'Status')}</th><th>${tr('کنترل', 'Controls')}</th></tr></thead>
          <tbody>
            ${downloads.map((d) => `
              <tr>
                <td class="mono-path">${esc(d.filename)}</td>
                <td>${esc(d.quality || '—')}</td>
                <td class="tabular">${d.progress_pct || 0}% (${formatBytes(d.downloaded_bytes)} / ${formatBytes(d.total_bytes)})</td>
                <td>${esc(d.status)}${d.error ? ` — ${esc(d.error)}` : ''}</td>
                <td class="btn-row">
                  <button type="button" class="btn btn-sm" data-dl-ctrl="pause" data-dl-id="${esc(d.task_id)}">${tr('توقف', 'Pause')}</button>
                  <button type="button" class="btn btn-sm" data-dl-ctrl="resume" data-dl-id="${esc(d.task_id)}">${tr('ادامه', 'Resume')}</button>
                  <button type="button" class="btn btn-sm btn-danger" data-dl-ctrl="cancel" data-dl-id="${esc(d.task_id)}">${tr('لغو', 'Cancel')}</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
    box.querySelectorAll('[data-dl-ctrl]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          const res = await api('/api/telegram/downloads/control', {
            method: 'POST',
            body: { task_id: b.getAttribute('data-dl-id'), action: b.getAttribute('data-dl-ctrl') },
          });
          renderTelegramQueue(res.downloads || []);
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    });
  }

  // ===== VIDEO TOOLS (FFmpeg) =====
  async function loadVideoView() {
    try {
      const st = await api('/api/ffmpeg/status');
      const ffBadge = $('ffmpegStatusLine');
      if (ffBadge) {
        ffBadge.className = `status-badge ${st.available ? 'badge-ok' : 'badge-warn'}`;
        ffBadge.textContent = st.available ? `FFmpeg ${st.version || 'OK'}` : tr('FFmpeg یافت نشد', 'FFmpeg missing');
      }
      const box = $('ffmpegNoticeBox');
      if (st.available) {
        box.className = 'notice ok';
        box.textContent = `${tr('موتور FFmpeg آماده است.', 'FFmpeg engine is ready.')} ${st.has_libass ? tr('(پشتیبانی libass برای زیرنویس فارسی فعال)', '(libass enabled for Persian RTL subtitles)') : tr('(توجه: libass فعال نیست؛ برخی زیرنویس‌ها ممکن است ساده رندر شوند)', '(libass not detected)')}`;
      } else {
        box.className = 'notice warn';
        box.textContent = st.message || tr('FFmpeg نصب نیست. در نسخهٔ ویندوز کنار برنامه بسته‌بندی می‌شود.', 'FFmpeg not found.');
      }
      await refreshVideoJobs();
    } catch (err) {
      $('ffmpegNoticeBox').className = 'notice danger';
      $('ffmpegNoticeBox').textContent = err.message;
    }
  }

  function collectVideoOptions() {
    return {
      video_path: $('vidPathInput').value.trim(),
      subtitle_path: $('vidSubInput').value.trim() || undefined,
      subtitle_font: $('vidFontInput').value.trim() || 'Vazirmatn',
      subtitle_font_size: Number($('vidFontSizeInput').value || 24),
      subtitle_margin_v: Number($('vidMarginInput').value || 28),
      logo_path: $('vidLogoInput').value.trim() || undefined,
      logo_position: STATE.logoPos,
      logo_size_pct: Number($('vidLogoSizeInput').value || 12),
      logo_opacity: Number($('vidLogoOpacityInput').value || 85) / 100,
      output_dir: $('vidOutDirInput').value.trim() || undefined,
    };
  }

  async function refreshVideoJobs() {
    const box = $('vidJobsBox');
    try {
      const sum = await api('/api/video/jobs');
      const jobs = sum.jobs || [];
      if (!jobs.length) {
        box.innerHTML = `<div class="drive-card-meta">${tr('صف پردازش خالی است.', 'Video queue is empty.')}</div>`;
        return;
      }
      box.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>${tr('ویدیو', 'Video')}</th><th>${tr('خروجی', 'Output')}</th><th>${tr('پیشرفت', 'Progress')}</th><th>${tr('وضعیت', 'Status')}</th></tr></thead>
            <tbody>
              ${jobs.map((j) => `
                <tr>
                  <td class="mono-path">${esc(j.video_path)}</td>
                  <td class="mono-path">${esc(j.output_path)}</td>
                  <td class="tabular">${j.progress_pct || 0}%</td>
                  <td>${esc(j.status)}${j.error ? ` — ${esc(j.error)}` : ''}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } catch (err) {
      box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
    }
  }

  // ===== SETTINGS VIEW =====
  async function loadSettingsView() {
    try {
      const [sRes, lRes] = await Promise.all([api('/api/settings'), api('/api/logs?limit=60')]);
      const s = sRes.settings || {};
      $('setIncomingInput').value = s.incoming_folder || '';
      $('setAiringAnimeInput').value = s.airing_anime_folder || '';
      $('setAiringManhwaInput').value = s.airing_manhwa_folder || '';
      $('setLinkWebsInput').value = s.link_webs_text || '';
      $('setReadOnlyCheck').checked = String(s.read_only_mode || 'true').toLowerCase() === 'true';
      $('setLocalPosterCheck').checked = String(s.poster_prefer_local || 'true').toLowerCase() !== 'false';
      $('setTmdbKeyInput').value = sRes.tmdb_api_key_configured ? '••••••••' : '';

      const roLine = $('readOnlyStatusLine');
      const roDot = $('sidebarSafetyDot');
      const isRo = $('setReadOnlyCheck').checked;
      if (roLine) {
        roLine.textContent = isRo
          ? i18nKey('safety_ro', tr('حالت فقط‌خواندنی فعال', 'Read-only mode active'))
          : i18nKey('safety_rw', tr('حالت انتقال ایمن فعال', 'Safe move mode active'));
      }
      if (roDot) roDot.className = `status-dot ${isRo ? 'ok' : 'warn'}`;

      renderSettingsLogs(lRes.logs || []);
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function renderSettingsLogs(logs) {
    const box = $('settingsLogsBox');
    if (!logs.length) {
      box.innerHTML = `<div class="drive-card-meta">${tr('گزارشی ثبت نشده است.', 'No logs recorded.')}</div>`;
      return;
    }
    box.innerHTML = logs.map((l) => `
      <div style="padding:7px 0;border-bottom:1px solid var(--border);font-size:13px;">
        <span style="color:var(--text-muted);">${esc(formatDate(l.created_at || l.timestamp))}</span>
        <strong style="margin:0 6px;">[${esc(l.level || 'INFO')}]</strong>
        <span>${esc(l.message)}</span>
      </div>
    `).join('');
  }

  async function openReleasesModal() {
    openModal(tr('نسخه‌ها و فایل‌های نصبی (Releases)', 'Releases & Installers'), `<div class="drive-card-meta">${tr('در حال دریافت اطلاعات...', 'Loading...')}</div>`);
    try {
      const res = await api('/api/releases');
      const local = res.local_packages || [];
      const gh = res.github?.releases || [];
      $('modalBody').innerHTML = `
        <div style="display:flex;flex-direction:column;gap:14px;">
          <div class="notice">${tr('نسخهٔ فعلی:', 'Current version:')} <strong>v${esc(res.current_version)}</strong> · <a href="${esc(res.releases_url)}" target="_blank" rel="noopener" style="color:var(--accent);">GitHub Releases</a></div>
          <div>
            <h3 style="margin-bottom:8px;">${tr('بسته‌های محلی', 'Local Packages')}</h3>
            ${local.length ? local.map((p) => `<div class="stat-line"><span class="mono-path">${esc(p.filename)}</span><a class="btn btn-sm" href="/api/releases/download/${encodeURIComponent(p.filename)}">${tr('دانلود', 'Download')} (${formatBytes(p.size_bytes)})</a></div>`).join('') : `<div class="drive-card-meta">${tr('فایل محلی در پوشه release نیست.', 'No local packages in release/.')}</div>`}
          </div>
          <div>
            <h3 style="margin-bottom:8px;">GitHub Releases</h3>
            ${gh.length ? gh.slice(0, 3).map((r) => `<div style="margin-bottom:8px;"><strong>${esc(r.tag_name || r.name)}</strong> (${esc((r.assets || []).map((a) => a.name).join(', ') || '—')})</div>`).join('') : `<div class="drive-card-meta">${tr('نسخهٔ منتشرشده یافت نشد.', 'No published releases found.')}</div>`}
          </div>
        </div>
      `;
    } catch (err) {
      $('modalBody').innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
    }
  }

  // ===== GLOBAL BOTTOM PROGRESS BAR =====
  async function pollTasksOnce() {
    try {
      const t = await api('/api/tasks/active');
      STATE.activeTasks = t;
      const bar = $('globalProgressBar');
      const scanActive = t.scan && (t.scan.is_running || t.scan.status === 'paused');
      const vidActive = t.video && (t.video.status === 'running' || t.video.status === 'paused' || t.video.status === 'queued');
      const dlActive = t.download && (t.download.status === 'downloading' || t.download.status === 'paused' || t.download.status === 'queued');

      let label = '';
      let pct = 0;
      let mode = '';
      if (scanActive) {
        mode = 'scan';
        pct = Number(t.scan.progress_pct || 0);
        label = `${tr('اسکن:', 'Scan:')} ${t.scan.current_drive || ''} — ${t.scan.processed_files || 0} ${tr('فایل', 'files')}`;
      } else if (vidActive) {
        mode = 'video';
        pct = Number(t.video.progress_pct || 0);
        label = `${tr('FFmpeg:', 'FFmpeg:')} ${t.video.label || ''} (${t.video.queued_count || 0} ${tr('در صف', 'queued')})`;
      } else if (dlActive) {
        mode = 'download';
        pct = Number(t.download.progress_pct || 0);
        label = `${tr('دانلود تلگرام:', 'Telegram:')} ${t.download.label || ''}`;
      }

      if (mode) {
        bar.setAttribute('data-task-mode', mode);
        bar.classList.add('visible');
        $('globalProgressLabel').textContent = label;
        $('globalProgressFill').style.width = `${Math.max(2, Math.min(100, pct))}%`;
        $('globalProgressPct').textContent = `${Math.round(pct)}%`;
      } else {
        bar.classList.remove('visible');
      }

      // Hide Pause button in hero summary when no scan is running
      const heroPauseBtn = $('heroPauseBtn');
      if (heroPauseBtn) {
        heroPauseBtn.style.display = scanActive ? '' : 'none';
      }

      // Live Animated Scan Card
      const liveCard = $('liveScanCard');
      if (liveCard) {
        if (scanActive) {
          const isPaused = t.scan.status === 'paused';
          liveCard.classList.add('active');
          liveCard.classList.toggle('is-paused', isPaused);
          const sPct = Math.max(0, Math.min(100, Number(t.scan.progress_pct || 0)));
          if ($('liveScanTitle')) $('liveScanTitle').textContent = isPaused ? tr('اسکن متوقف شده است', 'Scan paused') : tr('در حال اسکن واقعی آرشیو...', 'Scanning archive live...');
          if ($('liveScanPct')) $('liveScanPct').textContent = `${Math.round(sPct)}%`;
          if ($('liveScanFiles')) $('liveScanFiles').textContent = `${t.scan.processed_files || 0} ${tr('فایل', 'files')}`;
          if ($('liveScanFolder')) $('liveScanFolder').textContent = t.scan.current_path || t.scan.current_drive || '—';
          if ($('liveScanFill')) $('liveScanFill').style.width = `${Math.max(2, sPct)}%`;
        } else {
          liveCard.classList.remove('active', 'is-paused');
        }
      }

      updateTopbarStatus();
    } catch {
      // silent during transient reconnects
    }
  }

  // ===== CTRL+K COMMAND PALETTE (Works + Pages + Actions) =====
  function populatePaletteDriveSelect() {
    const sel = $('paletteDriveSelect');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = `<option value="0">${tr('همهٔ درایوها', 'All Drives')}</option>` +
      STATE.drives.map((d) => {
        const label = d.display_name || d.label || `#${d.id}`;
        const suffix = d.is_online === false ? ` (${tr('آفلاین', 'Offline')})` : '';
        return `<option value="${d.id}">${esc(label)}${esc(suffix)}</option>`;
      }).join('');
    if (prev && (prev === '0' || STATE.drives.some((d) => String(d.id) === prev))) {
      sel.value = prev;
    } else if (STATE.activeDriveId > 0 && STATE.drives.some((d) => d.id === STATE.activeDriveId)) {
      sel.value = String(STATE.activeDriveId);
    } else {
      sel.value = '0';
    }
  }

  function buildPaletteThumbFallback(m) {
    const label = m.title_en || m.title_fa || '?';
    const initial = label.trim().slice(0, 2).toUpperCase();
    const grad = getCoverGradient(m);
    return `<div class="palette-thumb-gen ltr-iso" style="background:${grad};">${esc(initial)}</div>`;
  }

  function openSearchPalette() {
    const bd = $('searchPaletteBackdrop');
    if (!bd) return;
    populatePaletteDriveSelect();
    bd.classList.add('open');
    const inp = $('paletteSearchInput');
    if (inp) {
      inp.focus();
      inp.select();
    }
    runPaletteSearch(inp ? inp.value.trim() : '');
  }

  function closeSearchPalette() {
    $('searchPaletteBackdrop')?.classList.remove('open');
  }

  function renderPaletteOnlineRows(onlineItems) {
    return onlineItems.map((m, idx) => {
      const title = m.title_en || m.title_fa || tr('بدون نام', 'Untitled');
      const fullTitle = m.title_fa && m.title_en && m.title_fa !== m.title_en
        ? `${m.title_en} — ${m.title_fa}`
        : (m.title_romaji ? `${title} (${m.title_romaji})` : title);
      const imgUrl = m.proxy_poster_url || m.poster_url || '';
      const metaParts = [m.provider || tr('آنلاین', 'Online'), mediaTypeLabel(m.media_type)];
      if (m.year) metaParts.push(String(m.year));
      return `
        <button type="button" class="palette-item" data-palette-online="${idx}">
          <div class="palette-item-main">
            <div class="palette-thumb">
              ${imgUrl
                ? `<img src="${esc(imgUrl)}" alt="${esc(title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.innerHTML=this.dataset.fallback;" data-fallback="${esc(buildPaletteThumbFallback(m))}" />`
                : buildPaletteThumbFallback(m)}
            </div>
            <div style="min-width:0;flex:1;">
              <div class="palette-item-title">${esc(fullTitle)}</div>
              <div class="palette-item-sub">${esc(metaParts.join(' · '))}</div>
            </div>
          </div>
          <span class="status-badge badge-info">${esc(m.provider || tr('آنلاین', 'Online'))}</span>
        </button>
      `;
    }).join('');
  }

  async function runPaletteSearch(query) {
    const box = $('paletteResults');
    if (!box) return;
    const rawQ = String(query || '').trim();
    const ql = rawQ.toLowerCase();
    const driveId = Number($('paletteDriveSelect')?.value || 0);

    const seq = ++STATE.paletteSeq;
    if (STATE.paletteAbort) STATE.paletteAbort.abort();
    if (STATE.paletteOnlineAbort) STATE.paletteOnlineAbort.abort();
    const localAbort = new AbortController();
    STATE.paletteAbort = localAbort;

    const pages = [
      { view: 'dashboard', title: tr('داشبورد', 'Dashboard'), sub: tr('نمای کلی، فضا و آثار تازه', 'Overview, disk space & recent') },
      { view: 'this-pc', title: tr('این رایانه (This PC)', 'This PC'), sub: tr('انتخاب درایوهای واقعی سیستم', 'Real system drives') },
      { view: 'archive', title: tr('آرشیو و کتابخانه', 'Archive & Library'), sub: tr('دیوار پوستر و فهرست آثار', 'Poster wall & list view') },
      { view: 'incoming', title: tr('فایل‌های جدید (مرتب‌سازی)', 'New Files (Organizer)'), sub: tr('مقایسه قبل/بعد و انتقال امن', 'Before/After & safe move') },
      { view: 'telegram', title: tr('تلگرام', 'Telegram'), sub: tr('اتصال کانال‌ها و صف دانلود', 'Channels & download queue') },
      { view: 'video', title: tr('ابزار ویدیو (FFmpeg)', 'Video Tools (FFmpeg)'), sub: tr('زیرنویس فارسی و لوگو', 'Subtitles & logo') },
      { view: 'settings', title: tr('تنظیمات', 'Settings'), sub: tr('مسیرها، پشتیبان و لاگ', 'Paths, backup & logs') },
    ].filter((p) => !ql || p.title.toLowerCase().includes(ql) || p.sub.toLowerCase().includes(ql) || p.view.includes(ql));

    const actions = [
      { act: 'add-drive', title: tr('افزودن درایو جدید', 'Add New Drive'), sub: tr('درایو کامل یا ریشه', 'Full drive or root path') },
      { act: 'add-folder', title: tr('افزودن پوشهٔ آرشیو', 'Add Archive Folder'), sub: tr('پوشهٔ اختصاصی', 'Custom folder path') },
      { act: 'scan-all', title: tr('اسکن همهٔ درایوها', 'Scan All Drives'), sub: tr('اسکن واقعی زیرپوشه‌ها', 'Real recursive scan') },
      { act: 'toggle-theme', title: tr('تغییر حالت روز / شب', 'Toggle Light / Dark Mode'), sub: STATE.theme === 'dark' ? tr('تغییر به روشن', 'Switch to light') : tr('تغییر به تاریک', 'Switch to dark') },
      { act: 'refresh-space', title: tr('به‌روزرسانی فضای دیسک', 'Refresh Disk Space'), sub: tr('خواندن دوبارهٔ ظرفیت', 'Re-read real space') },
    ].filter((a) => !ql || a.title.toLowerCase().includes(ql) || a.sub.toLowerCase().includes(ql) || a.act.includes(ql));

    let mediaList = [];
    try {
      const url = rawQ
        ? `/api/search?q=${encodeURIComponent(rawQ)}${driveId > 0 ? `&drive_id=${driveId}` : ''}&limit=10`
        : `/api/posters/recent?drive_id=${driveId}&limit=8`;
      const resp = await fetch(url, { signal: localAbort.signal });
      if (resp.ok) {
        const data = await resp.json();
        mediaList = data.results || data.items || [];
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      mediaList = [];
    }

    if (seq !== STATE.paletteSeq) return;

    const sections = [];
    if (mediaList.length) {
      sections.push(`
        <div class="palette-group-label">${tr('آثار آرشیو محلی', 'LOCAL ARCHIVE')}</div>
        ${mediaList.map((m) => {
          const title = m.title_en || m.title_fa || tr('بدون نام', 'Untitled');
          const fullTitle = m.title_fa && m.title_en ? `${m.title_en} — ${m.title_fa}` : title;
          const imgUrl = m.poster_api_url || (m.poster_path ? `/api/media/${m.id}/poster-image` : '');
          const driveLabels = Array.isArray(m.locations) && m.locations.length
            ? [...new Set(m.locations.map((l) => l.drive_label).filter(Boolean))].join(', ')
            : (m.drive_label || '');
          const metaParts = [
            mediaTypeLabel(m.media_type),
            m.year || '—',
            `${m.file_count || 0} ${tr('فایل', 'files')}`,
          ];
          if (driveLabels) metaParts.push(driveLabels);
          return `
            <button type="button" class="palette-item" data-palette-id="${m.id}">
              <div class="palette-item-main">
                <div class="palette-thumb">
                  ${imgUrl
                    ? `<img src="${esc(imgUrl)}" alt="${esc(title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.innerHTML=this.dataset.fallback;" data-fallback="${esc(buildPaletteThumbFallback(m))}" />`
                    : buildPaletteThumbFallback(m)}
                </div>
                <div style="min-width:0;flex:1;">
                  <div class="palette-item-title">${esc(fullTitle)}</div>
                  <div class="palette-item-sub">${esc(metaParts.join(' · '))}</div>
                </div>
              </div>
              <span class="status-badge badge-neutral">${tr('نمایش', 'Open')}</span>
            </button>
          `;
        }).join('')}
      `);
    }

    if (rawQ.length >= 2) {
      sections.push(`
        <div id="paletteOnlineSlot">
          <div class="palette-group-label">${tr('نتایج آنلاین (اینترنت)', 'ONLINE RESULTS')}</div>
          <div class="palette-online-loading">
            <span class="mini-spinner" aria-hidden="true"></span>
            <span>${tr('در حال اتصال خودکار به اینترنت و دریافت پوسترها...', 'Searching online databases & posters automatically...')}</span>
          </div>
        </div>
      `);
    } else if (rawQ && !mediaList.length) {
      sections.push(`<div class="palette-empty">${tr('حداقل ۲ حرف برای جست‌وجوی آنلاین وارد کنید.', 'Type at least 2 characters for automatic online search.')}</div>`);
    }

    if (pages.length) {
      sections.push(`
        <div class="palette-group-label">${tr('صفحه‌ها', 'PAGES')}</div>
        ${pages.map((p) => `
          <button type="button" class="palette-item" data-palette-view="${p.view}">
            <div>
              <div class="palette-item-title">${esc(p.title)}</div>
              <div class="palette-item-sub">${esc(p.sub)}</div>
            </div>
            <span class="status-badge badge-neutral">${tr('رفتن', 'Go')}</span>
          </button>
        `).join('')}
      `);
    }
    if (actions.length) {
      sections.push(`
        <div class="palette-group-label">${tr('کارهای سریع', 'ACTIONS')}</div>
        ${actions.map((a) => `
          <button type="button" class="palette-item" data-palette-act="${a.act}">
            <div>
              <div class="palette-item-title">${esc(a.title)}</div>
              <div class="palette-item-sub">${esc(a.sub)}</div>
            </div>
            <span class="status-badge badge-ok">${tr('اجرا', 'Run')}</span>
          </button>
        `).join('')}
      `);
    }

    if (!sections.length) {
      box.innerHTML = `<div class="palette-empty">${tr('نتیجه‌ای پیدا نشد.', 'No results found.')}</div>`;
      return;
    }
    box.innerHTML = sections.join('');

    box.querySelectorAll('[data-palette-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeSearchPalette();
        openMediaDetail(Number(btn.getAttribute('data-palette-id')));
      });
    });
    box.querySelectorAll('[data-palette-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeSearchPalette();
        switchView(btn.getAttribute('data-palette-view'));
      });
    });
    box.querySelectorAll('[data-palette-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.getAttribute('data-palette-act');
        closeSearchPalette();
        if (act === 'add-drive') openAddDriveOrFolderModal('drive');
        else if (act === 'add-folder') openAddDriveOrFolderModal('folder');
        else if (act === 'toggle-theme') applyTheme(STATE.theme === 'dark' ? 'light' : 'dark');
        else if (act === 'refresh-space') {
          await api('/api/drives/refresh', { method: 'POST' }).catch(() => {});
          loadDashboard();
        } else if (act === 'scan-all') {
          $('heroScanAllBtn')?.click();
        }
      });
    });

    // Automatically query the internet in parallel for ANY search >= 2 chars
    if (rawQ.length >= 2) {
      const onlineAbort = new AbortController();
      STATE.paletteOnlineAbort = onlineAbort;
      fetch(`/api/search/online?q=${encodeURIComponent(rawQ)}&limit=8`, { signal: onlineAbort.signal })
        .then((r) => r.json())
        .then((onlineRes) => {
          if (seq !== STATE.paletteSeq) return;
          const slot = $('paletteOnlineSlot');
          if (!slot) return;
          const onlineItems = onlineRes.results || [];
          const labelSuffix = onlineRes.translated_from_fa && onlineRes.resolved_query
            ? ` · ${esc(onlineRes.resolved_query)}`
            : '';
          if (!onlineItems.length) {
            slot.innerHTML = `
              <div class="palette-group-label">${tr('نتایج آنلاین (اینترنت)', 'ONLINE RESULTS')}</div>
              <div class="palette-empty">${esc(onlineRes.message || tr('نتیجهٔ آنلاینی پیدا نشد.', 'No online results found.'))}</div>
            `;
            return;
          }
          slot.innerHTML = `
            <div class="palette-group-label">${tr('نتایج آنلاین (اینترنت)', 'ONLINE RESULTS')}${labelSuffix} <span style="opacity:0.7;">(${onlineRes.elapsed_ms || 0}ms)</span></div>
            ${renderPaletteOnlineRows(onlineItems)}
          `;
          slot.querySelectorAll('[data-palette-online]').forEach((btn) => {
            btn.addEventListener('click', () => {
              closeSearchPalette();
              openOnlineDetail(onlineItems[Number(btn.getAttribute('data-palette-online'))]);
            });
          });
        })
        .catch((err) => {
          if (err && err.name === 'AbortError') return;
          if (seq !== STATE.paletteSeq) return;
          const slot = $('paletteOnlineSlot');
          if (slot) {
            slot.innerHTML = `
              <div class="palette-group-label">${tr('نتایج آنلاین (اینترنت)', 'ONLINE RESULTS')}</div>
              <div class="palette-empty">${tr('اتصال به اینترنت برقرار نشد؛ فقط نتایج محلی نمایش داده شدند.', 'Could not connect to the internet; showing local results only.')}</div>
            `;
          }
        });
    }
  }

  // ===== EVENT WIRING =====
  function bindEvents() {
    // Mobile sidebar drawer
    $('mobileMenuBtn')?.addEventListener('click', () => {
      document.body.classList.toggle('sidebar-open');
    });
    $('sidebarScrim')?.addEventListener('click', closeMobileSidebar);

    // Sidebar nav (strictly 6 sections)
    document.querySelectorAll('#mainNav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')));
    });

    // Topbar controls
    $('langQuickSelect')?.addEventListener('change', (e) => {
      applyLanguage(e.target.value);
      if (STATE.view === 'dashboard') loadDashboard();
    });
    $('themeToggleBtn')?.addEventListener('click', () => {
      applyTheme(STATE.theme === 'dark' ? 'light' : 'dark');
    });
    $('topAddDriveBtn')?.addEventListener('click', () => openAddDriveOrFolderModal('drive'));
    $('quickSearchBtn')?.addEventListener('click', openSearchPalette);

    // Ctrl+K / Escape keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        openSearchPalette();
      } else if (e.key === 'Escape') {
        closeSearchPalette();
        closeCinemaDetail();
        closeModal();
        closeMobileSidebar();
      }
    });
    $('paletteCloseBtn')?.addEventListener('click', closeSearchPalette);
    $('searchPaletteBackdrop')?.addEventListener('click', (e) => {
      if (e.target === $('searchPaletteBackdrop')) closeSearchPalette();
    });
    $('paletteSearchInput')?.addEventListener('input', (e) => {
      clearTimeout(STATE.paletteTimer);
      const q = e.target.value.trim();
      STATE.paletteTimer = setTimeout(() => runPaletteSearch(q), 120);
    });
    $('paletteSearchInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(STATE.paletteTimer);
        runPaletteSearch(e.target.value.trim());
      }
    });
    $('paletteSearchBtn')?.addEventListener('click', () => {
      clearTimeout(STATE.paletteTimer);
      runPaletteSearch(($('paletteSearchInput')?.value || '').trim());
    });
    $('paletteDriveSelect')?.addEventListener('change', () => {
      clearTimeout(STATE.paletteTimer);
      runPaletteSearch(($('paletteSearchInput')?.value || '').trim());
    });

    // Cinema Media Detail Modal
    $('cinemaCloseBtn')?.addEventListener('click', closeCinemaDetail);
    $('cinemaDetailBackdrop')?.addEventListener('click', (e) => {
      if (e.target === $('cinemaDetailBackdrop')) closeCinemaDetail();
    });

    // Live Scan Card controls
    $('liveScanPauseBtn')?.addEventListener('click', () => $('gpPauseBtn')?.click());
    $('liveScanResumeBtn')?.addEventListener('click', () => $('gpResumeBtn')?.click());
    $('liveScanCancelBtn')?.addEventListener('click', () => $('gpCancelBtn')?.click());

    // Library Wall / List toggle
    document.querySelectorAll('#archiveViewToggle .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-layout') === STATE.archiveLayout);
      btn.addEventListener('click', () => {
        STATE.archiveLayout = btn.getAttribute('data-layout') || 'wall';
        localStorage.setItem('smam_archive_layout', STATE.archiveLayout);
        document.querySelectorAll('#archiveViewToggle .seg-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        runArchiveSearch();
      });
    });

    // Modal
    $('modalCloseBtn')?.addEventListener('click', closeModal);
    $('modalBackdrop')?.addEventListener('click', (e) => {
      if (e.target === $('modalBackdrop')) closeModal();
    });

    // Hero card actions
    $('heroScanAllBtn')?.addEventListener('click', async () => {
      const targetIds = STATE.activeDriveId > 0 ? [STATE.activeDriveId] : STATE.drives.map((d) => d.id);
      if (!targetIds.length) {
        toast(tr('ابتدا یک درایو یا پوشه اضافه کنید.', 'Add a drive or folder first.'), 'warn');
        return;
      }
      try {
        await api('/api/scan/start', { method: 'POST', body: { drive_ids: targetIds, scan_type: 'full' } });
        toast(tr('اسکن واقعی آغاز شد.', 'Scan started.'), 'ok');
        pollTasksOnce();
        setTimeout(loadDashboard, 600);
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('heroPauseBtn')?.addEventListener('click', async () => {
      try {
        await api('/api/scan/pause', { method: 'POST' });
        toast(tr('درخواست توقف اسکن ارسال شد.', 'Pause requested.'), 'warn');
        pollTasksOnce();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    // Dashboard actions
    $('dashAddFolderBtn')?.addEventListener('click', () => openAddDriveOrFolderModal('folder'));
    $('dashRefreshDrivesBtn')?.addEventListener('click', async () => {
      try {
        await api('/api/drives/refresh', { method: 'POST' });
        await loadDashboard();
        toast(tr('فضای درایوها به‌روزرسانی شد.', 'Drive space refreshed.'), 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('dashViewAllArchiveBtn')?.addEventListener('click', () => switchView('archive'));

    // This PC actions
    $('thisPcRefreshBtn')?.addEventListener('click', () => loadThisPcView(true));
    $('thisPcNativePickerBtn')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/system/pick-folder', {
          method: 'POST',
          body: { title: tr('انتخاب درایو یا پوشه از This PC', 'Select Drive or Folder from This PC') },
        });
        if (res.status === 'picked' && res.path) {
          const opened = await api('/api/system/drives/open', {
            method: 'POST',
            body: { path: res.path, display_name: res.info?.folder_name || undefined },
          });
          toast(
            opened.created
              ? tr('مسیر جدید اضافه شد.', 'Path added.')
              : tr('این مسیر قبلاً ثبت شده بود و صفحهٔ آن باز شد.', 'Already registered — opened its page.'),
            'ok',
          );
          await loadDashboard();
          navigateToDrive(opened.slug);
        } else if (res.status === 'unsupported_headless') {
          toast(tr('پنجرهٔ بومی Windows در این محیط فعال نیست؛ از مرور پوشه‌ها یا مسیر دستی استفاده کنید.', 'Native Windows dialog unavailable in this environment.'), 'warn');
        }
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    // Dedicated Per-Drive Page actions
    $('driveBackThisPcBtn')?.addEventListener('click', () => switchView('this-pc'));
    $('driveBrowseBtn')?.addEventListener('click', () => {
      const p = STATE.driveDetail?.drive?.path || '';
      if (p) openSubfolderBrowser(p);
    });
    $('driveRefreshBtn')?.addEventListener('click', async () => {
      try {
        await api('/api/drives/refresh', { method: 'POST' });
        await loadDrivePage(STATE.activeDriveSlug);
        toast(tr('اطلاعات درایو به‌روزرسانی شد.', 'Drive info refreshed.'), 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('driveScanBtn')?.addEventListener('click', async () => {
      const drvId = STATE.driveDetail?.drive?.id;
      if (!drvId) return;
      try {
        await api('/api/scan/start', { method: 'POST', body: { drive_ids: [drvId], scan_type: 'full' } });
        toast(tr('اسکن کامل این درایو آغاز شد.', 'Full drive scan started.'), 'ok');
        pollTasksOnce();
        setTimeout(() => loadDrivePage(STATE.activeDriveSlug), 700);
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('driveDeleteBtn')?.addEventListener('click', () => {
      const drv = STATE.driveDetail?.drive;
      if (!drv) return;
      openModal(
        tr('حذف درایو از فهرست برنامه', 'Remove Drive from List'),
        `
          <p style="margin-bottom:14px;">${tr('آیا مطمئن هستید که', 'Remove')} <strong>${esc(drv.display_name || drv.label)}</strong> ${tr('از برنامه حذف شود؟ هیچ فایلی روی هارد حذف نمی‌شود.', 'from the app? No files on disk will be deleted.')}</p>
          <div class="btn-row">
            <button type="button" class="btn btn-danger" id="confirmDrivePageDelBtn">${tr('بله، حذف کن', 'Yes, Remove')}</button>
            <button type="button" class="btn" id="cancelDrivePageDelBtn">${tr('انصراف', 'Cancel')}</button>
          </div>
        `,
      );
      $('cancelDrivePageDelBtn')?.addEventListener('click', closeModal);
      $('confirmDrivePageDelBtn')?.addEventListener('click', async () => {
        try {
          await api(`/api/drives/${drv.id}`, { method: 'DELETE' });
          closeModal();
          toast(tr('درایو از فهرست برنامه حذف شد.', 'Drive removed.'), 'ok');
          await loadDashboard();
          switchView('this-pc');
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    });
    $('driveLocalSearchBtn')?.addEventListener('click', runDriveScopedSearch);
    $('driveLocalSearchInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runDriveScopedSearch();
    });
    document.querySelectorAll('#driveSubTabs .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        STATE.driveTab = btn.getAttribute('data-drive-tab') || 'works';
        document.querySelectorAll('#driveSubTabs .seg-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderDriveSubTab();
      });
    });

    window.addEventListener('hashchange', () => {
      const route = parseRouteFromHash();
      if (route.view !== STATE.view || (route.view === 'drive' && route.slug !== STATE.activeDriveSlug)) {
        switchView(route.view, { skipHash: true, driveSlug: route.slug });
      }
    });

    // Archive actions
    $('archiveSearchBtn')?.addEventListener('click', runArchiveSearch);
    $('archiveSearchInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runArchiveSearch();
    });
    $('archiveDriveFilter')?.addEventListener('change', runArchiveSearch);
    $('archiveTypeFilter')?.addEventListener('change', runArchiveSearch);
    $('archiveMissingOnly')?.addEventListener('change', runArchiveSearch);
    $('archiveDupesOnly')?.addEventListener('change', runArchiveSearch);
    $('archiveAiringOnly')?.addEventListener('change', runArchiveSearch);
    $('archiveFixNamesBtn')?.addEventListener('click', () => runArchiveTool('fixnames'));
    $('archiveDupesBtn')?.addEventListener('click', () => runArchiveTool('dupes'));
    $('archiveMissingAiringBtn')?.addEventListener('click', () => runArchiveTool('missing'));
    $('archiveMarvelDcBtn')?.addEventListener('click', () => runArchiveTool('marveldc'));
    $('aliasBulkAddBtn')?.addEventListener('click', async () => {
      const txt = $('aliasBulkInput').value.trim();
      if (!txt) return;
      try {
        const res = await api('/api/aliases/import', { method: 'POST', body: { text: txt } });
        toast(`${res.added || 0} ${tr('نام جایگزین ثبت شد.', 'aliases added.')}`, 'ok');
        $('aliasBulkInput').value = '';
        loadAliases();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    // Incoming / Organizer actions
    $('incPickBtn')?.addEventListener('click', async () => {
      const res = await api('/api/system/pick-folder', { method: 'POST', body: { title: tr('انتخاب پوشه فایل‌های جدید', 'Select Incoming Folder') } }).catch((e) => ({ detail: e.message }));
      if (res.path) $('incFolderInput').value = res.path;
      else if (!res.cancelled) toast(res.detail || tr('انتخابگر بومی در دسترس نیست.', 'Native picker unavailable.'), 'warn');
    });
    $('incPickTargetBtn')?.addEventListener('click', async () => {
      const res = await api('/api/system/pick-folder', { method: 'POST', body: { title: tr('انتخاب پوشه مقصد آرشیو', 'Select Target Folder') } }).catch((e) => ({ detail: e.message }));
      if (res.path) $('incTargetRootInput').value = res.path;
      else if (!res.cancelled) toast(res.detail || tr('انتخابگر بومی در دسترس نیست.', 'Native picker unavailable.'), 'warn');
    });
    $('incPreviewBtn')?.addEventListener('click', runOrganizerPreview);
    $('incApplyBtn')?.addEventListener('click', runOrganizerApply);
    $('incUndoBtn')?.addEventListener('click', () => {
      const active = STATE.historyBatches.find((b) => !b.undone);
      if (active) runUndoBatch(active.batch_id);
    });
    $('incRefreshHistoryBtn')?.addEventListener('click', loadOrganizerHistory);
    $('incLookupSourceBtn')?.addEventListener('click', runSourceLookup);
    $('incCleanCheckBtn')?.addEventListener('click', async () => {
      const folder = $('incFolderInput').value.trim();
      const box = $('incPreviewTableBox');
      try {
        const res = await api(`/api/tools/clean-preview${folder ? `?folder=${encodeURIComponent(folder)}` : ''}`);
        if (!res.available) {
          box.innerHTML = `<div class="notice warn">${esc(res.message || tr('مسیر پوشه دانلود مشخص نیست.', 'Incoming folder not set.'))}</div>`;
          return;
        }
        box.innerHTML = `<div class="notice">${res.summary.total} ${tr('فایل بررسی شد:', 'checked:')} ${res.summary.broken} ${tr('خراب/ناقص', 'broken')} · ${res.summary.duplicate} ${tr('تکراری', 'duplicate')} · ${res.summary.good} ${tr('سالم', 'healthy')}</div>`;
      } catch (err) {
        box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
      }
    });

    // Telegram actions
    $('tgSaveVaultBtn')?.addEventListener('click', async () => {
      const body = {};
      if ($('tgApiIdInput').value.trim()) body.api_id = $('tgApiIdInput').value.trim();
      if ($('tgApiHashInput').value.trim()) body.api_hash = $('tgApiHashInput').value.trim();
      body.proxy = $('tgProxyInput').value.trim();
      try {
        await api('/api/telegram/config', { method: 'POST', body });
        $('tgApiIdInput').value = '';
        $('tgApiHashInput').value = '';
        toast(tr('اطلاعات تلگرام با رمزگذاری در خزانه محلی ذخیره شد.', 'Saved securely to encrypted vault.'), 'ok');
        loadTelegramView();
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('tgClearVaultBtn')?.addEventListener('click', async () => {
      try {
        await api('/api/telegram/config', { method: 'DELETE' });
        toast(tr('اطلاعات تلگرام پاک شد.', 'Telegram credentials cleared.'), 'ok');
        loadTelegramView();
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('tgCheckStatusBtn')?.addEventListener('click', loadTelegramView);
    $('tgSendCodeBtn')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/telegram/auth/send-code', { method: 'POST', body: { phone: $('tgPhoneInput').value.trim() } });
        toast(res.message || tr('کد ورود به تلگرام ارسال شد.', 'Login code sent.'), 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('tgSignInBtn')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/telegram/auth/sign-in', {
          method: 'POST',
          body: { code: $('tgCodeInput').value.trim(), password: $('tg2faInput').value },
        });
        toast(res.message || tr('ورود انجام شد.', 'Signed in.'), 'ok');
        loadTelegramView();
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('tgSearchBtn')?.addEventListener('click', async () => {
      const q = $('tgSearchInput').value.trim();
      const box = $('tgSearchResultsBox');
      if (!q) return;
      box.innerHTML = `<div class="notice">${tr('در حال جست‌وجو در کانال‌ها...', 'Searching channels...')}</div>`;
      try {
        const res = await api('/api/telegram/search', { method: 'POST', body: { query: q } });
        const list = res.results || [];
        if (!list.length) {
          box.innerHTML = `<div class="notice warn">${tr('موردی پیدا نشد.', 'No results found.')}</div>`;
          return;
        }
        box.innerHTML = `
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>${tr('کانال', 'Channel')}</th><th>${tr('فایل', 'File')}</th><th>${tr('کیفیت / نوع', 'Quality')}</th><th>${tr('حجم', 'Size')}</th><th></th></tr></thead>
              <tbody>
                ${list.map((r, idx) => `
                  <tr>
                    <td>@${esc(r.channel)}</td>
                    <td class="mono-path">${esc(r.filename || r.caption || '')}</td>
                    <td>${esc(r.quality || '—')} ${esc(r.audio_tag || '')}</td>
                    <td class="tabular">${formatBytes(r.size_bytes)}</td>
                    <td><button type="button" class="btn btn-primary btn-sm" data-tg-dl="${idx}">${tr('دانلود', 'Download')}</button></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `;
        box.querySelectorAll('[data-tg-dl]').forEach((b) => {
          b.addEventListener('click', async () => {
            const item = list[Number(b.getAttribute('data-tg-dl'))];
            try {
              await api('/api/telegram/downloads/start', {
                method: 'POST',
                body: {
                  channel: item.channel,
                  message_id: item.message_id,
                  filename: item.filename,
                  quality: item.quality,
                  total_bytes: item.size_bytes,
                },
              });
              toast(tr('به صف دانلود اضافه شد.', 'Added to download queue.'), 'ok');
              loadTelegramView();
            } catch (err) {
              toast(err.message, 'err');
            }
          });
        });
      } catch (err) {
        box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
      }
    });
    const runCompare = async (forward) => {
      const box = $('tgSearchResultsBox');
      box.innerHTML = `<div class="notice">${tr('در حال مقایسهٔ آثار درحال پخش با کانال‌ها...', 'Comparing airing shows with channels...')}</div>`;
      try {
        const res = await api('/api/telegram/compare-airing', { method: 'POST', body: { forward_to_saved: forward } });
        const missing = res.missing || [];
        box.innerHTML = `<div class="notice ${missing.length ? 'warn' : 'ok'}">${missing.length} ${tr('قسمت جدید/غایب پیدا شد.', 'missing/new episodes found.')}${forward ? ` (${res.forwarded || 0} ${tr('به Saved Messages ارسال شد', 'forwarded to Saved Messages')})` : ''}</div>`;
      } catch (err) {
        box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
      }
    };
    $('tgCompareAiringBtn')?.addEventListener('click', () => runCompare(false));
    $('tgForwardMissingBtn')?.addEventListener('click', () => runCompare(true));
    $('tgRefreshQueueBtn')?.addEventListener('click', loadTelegramView);
    $('tgAddChannelsBtn')?.addEventListener('click', async () => {
      const text = $('tgChannelsBulkInput').value.trim();
      if (!text) return;
      try {
        const res = await api('/api/telegram/channels/import', { method: 'POST', body: { text } });
        toast(`${res.added || 0} ${tr('کانال اضافه شد.', 'channels added.')}`, 'ok');
        $('tgChannelsBulkInput').value = '';
        loadTelegramView();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    // Video Tools actions
    $('vidLogoPosGrid')?.querySelectorAll('.pos-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        STATE.logoPos = btn.getAttribute('data-pos') || 'bottom-right';
        $('vidLogoPosGrid').querySelectorAll('.pos-btn').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });
    $('vidLogoSizeInput')?.addEventListener('input', (e) => {
      $('vidLogoSizeVal').textContent = e.target.value;
    });
    $('vidLogoOpacityInput')?.addEventListener('input', (e) => {
      $('vidLogoOpacityVal').textContent = e.target.value;
    });
    $('vidPreviewBtn')?.addEventListener('click', async () => {
      const opts = collectVideoOptions();
      if (!opts.video_path) {
        toast(tr('ابتدا مسیر ویدیو را وارد کنید.', 'Enter video path first.'), 'warn');
        return;
      }
      const box = $('vidPreviewBox');
      box.innerHTML = `<span class="drive-card-meta">${tr('در حال ساخت تصویر پیش‌نمایش...', 'Rendering preview frame...')}</span>`;
      try {
        const blob = await api('/api/video/preview', { method: 'POST', body: opts, responseType: 'blob' });
        if (STATE.previewObjectUrl) URL.revokeObjectURL(STATE.previewObjectUrl);
        STATE.previewObjectUrl = URL.createObjectURL(blob);
        box.innerHTML = `<img src="${STATE.previewObjectUrl}" alt="Video preview frame" />`;
      } catch (err) {
        box.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
      }
    });
    $('vidEnqueueBtn')?.addEventListener('click', async () => {
      const opts = collectVideoOptions();
      if (!opts.video_path) {
        toast(tr('ابتدا مسیر ویدیو را وارد کنید.', 'Enter video path first.'), 'warn');
        return;
      }
      try {
        await api('/api/video/enqueue', { method: 'POST', body: opts });
        toast(tr('کار پردازش ویدیو به صف FFmpeg اضافه شد.', 'Added to FFmpeg queue.'), 'ok');
        await refreshVideoJobs();
        pollTasksOnce();
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('vidPauseBtn')?.addEventListener('click', async () => { await api('/api/video/pause', { method: 'POST' }); refreshVideoJobs(); });
    $('vidResumeBtn')?.addEventListener('click', async () => { await api('/api/video/resume', { method: 'POST' }); refreshVideoJobs(); });
    $('vidCancelBtn')?.addEventListener('click', async () => { await api('/api/video/cancel', { method: 'POST', body: {} }); refreshVideoJobs(); });
    $('vidRefreshJobsBtn')?.addEventListener('click', refreshVideoJobs);

    // Settings actions
    $('setSaveBtn')?.addEventListener('click', async () => {
      try {
        await api('/api/settings', {
          method: 'PATCH',
          body: {
            values: {
              incoming_folder: $('setIncomingInput').value.trim(),
              tmdb_api_key: $('setTmdbKeyInput').value.trim(),
              airing_anime_folder: $('setAiringAnimeInput').value.trim(),
              airing_manhwa_folder: $('setAiringManhwaInput').value.trim(),
              read_only_mode: $('setReadOnlyCheck').checked ? 'true' : 'false',
              poster_prefer_local: $('setLocalPosterCheck').checked ? 'true' : 'false',
              link_webs_text: $('setLinkWebsInput').value,
            },
          },
        });
        toast(tr('تنظیمات با موفقیت ذخیره شد.', 'Settings saved.'), 'ok');
        loadSettingsView();
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('backupExportBtn')?.addEventListener('click', async () => {
      try {
        const data = await api('/api/export');
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `smam-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast(tr('پشتیبان کامل دانلود شد.', 'Backup exported.'), 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('backupRestoreBtn')?.addEventListener('click', () => $('backupFileInput')?.click());
    $('backupFileInput')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        const res = await api('/api/backup/restore', { method: 'POST', body: json });
        toast(`${tr('بازیابی انجام شد:', 'Restored:')} ${res.drives || 0} ${tr('درایو', 'drives')}`, 'ok');
        loadDashboard();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        e.target.value = '';
      }
    });
    $('openReleasesBtn')?.addEventListener('click', openReleasesModal);
    $('refreshLogsBtn')?.addEventListener('click', loadSettingsView);

    // Global progress controls
    const dispatchGlobalCtrl = async (action) => {
      const mode = $('globalProgressBar')?.getAttribute('data-task-mode');
      try {
        if (mode === 'scan') {
          if (action === 'pause') await api('/api/scan/pause', { method: 'POST' });
          else if (action === 'cancel') await api('/api/scan/cancel', { method: 'POST' });
          else if (action === 'resume' && STATE.activeTasks?.scan?.session_id) {
            await api(`/api/scan/resume/${STATE.activeTasks.scan.session_id}`, { method: 'POST' });
          }
        } else if (mode === 'video') {
          await api(`/api/video/${action}`, { method: 'POST', body: {} });
        } else if (mode === 'download' && STATE.activeTasks?.download?.id) {
          await api('/api/telegram/downloads/control', {
            method: 'POST',
            body: { task_id: STATE.activeTasks.download.id, action },
          });
        }
        pollTasksOnce();
      } catch (err) {
        toast(err.message, 'err');
      }
    };
    $('gpPauseBtn')?.addEventListener('click', () => dispatchGlobalCtrl('pause'));
    $('gpResumeBtn')?.addEventListener('click', () => dispatchGlobalCtrl('resume'));
    $('gpCancelBtn')?.addEventListener('click', () => dispatchGlobalCtrl('cancel'));
  }

  // ===== IN-APP THIS PC VIEW =====
  function driveTypeLabel(item) {
    if (isRtlLang(STATE.lang)) return item.drive_type_label_fa || item.drive_type || '—';
    return item.drive_type_label_en || item.drive_type || '—';
  }

  async function loadThisPcView(showToastOnDone = false) {
    const notice = $('thisPcStatusNotice');
    const grid = $('thisPcDrivesGrid');
    const regGrid = $('thisPcRegisteredGrid');
    if (grid) grid.innerHTML = `<div class="empty-state">${tr('در حال خواندن درایوهای واقعی سیستم...', 'Reading real system drives...')}</div>`;

    try {
      const [sysData, cardsData] = await Promise.all([
        api('/api/system/drives'),
        api('/api/drives/cards'),
      ]);
      STATE.systemDrivesData = sysData;
      STATE.allCard = cardsData.all_card || null;
      STATE.drives = Array.isArray(cardsData.drives) ? cardsData.drives : [];
      renderSidebarDrives();

      if (notice) {
        if (sysData.message) {
          notice.style.display = '';
          notice.className = `notice ${sysData.source === 'error' ? 'danger' : 'warn'}`;
          notice.textContent = sysData.message;
        } else {
          notice.style.display = 'none';
        }
      }

      const detected = Array.isArray(sysData.drives) ? sysData.drives : [];
      if ($('thisPcDetectedCount')) $('thisPcDetectedCount').textContent = `${detected.length} ${tr('درایو', detected.length === 1 ? 'drive' : 'drives')}`;
      if (grid) {
        if (!detected.length) {
          grid.innerHTML = `<div class="empty-state">${
            sysData.supported
              ? tr('هیچ درایو فعالی شناسایی نشد. دکمهٔ تازه‌سازی را بزنید.', 'No active drives detected. Click Refresh.')
              : tr('شناسایی خودکار PowerShell فقط در Windows 10/11 اجرا می‌شود. هیچ درایو ساختگی نمایش داده نمی‌شود.', 'PowerShell drive detection runs on Windows 10/11 only. No fake drives are shown.')
          }</div>`;
        } else {
          grid.innerHTML = detected.map((d) => {
            const pct = Math.max(0, Math.min(100, Number(d.used_pct || 0)));
            const badgeCls = d.is_online ? (d.already_added ? 'badge-ok' : 'badge-neutral') : 'badge-warn';
            const badgeText = !d.is_online
              ? tr('آفلاین', 'Offline')
              : d.already_added
                ? tr('افزوده‌شده', 'Added')
                : tr('جدید', 'New');
            return `
              <article class="drive-card ${d.is_online ? '' : 'is-offline'}" data-sys-drive-path="${esc(d.path)}" role="button" tabindex="0">
                <div class="drive-card-head">
                  <div style="min-width:0;">
                    <div class="drive-card-title ltr-iso">${esc(d.device_id)} ${d.volume_name ? `· ${esc(d.volume_name)}` : ''}</div>
                    <div class="drive-card-meta">${esc(driveTypeLabel(d))}${d.file_system ? ` · ${esc(d.file_system)}` : ''}</div>
                  </div>
                  <span class="status-badge ${badgeCls}"><span class="status-dot"></span>${esc(badgeText)}</span>
                </div>
                <div class="drive-progress-row">
                  <div class="drive-progress-labels">
                    <span class="ltr-iso">${d.total_bytes > 0 ? `${formatBytes(d.used_bytes)} / ${formatBytes(d.total_bytes)}` : '—'}</span>
                    <span class="tabular ltr-iso">${pct}%</span>
                  </div>
                  <div class="drive-progress-track">
                    <div class="drive-progress-fill ${pct >= 90 ? 'is-high' : ''}" style="width:${pct}%;"></div>
                  </div>
                </div>
                <div class="drive-stats-grid">
                  <div class="stat-line"><span class="k">${tr('فضای کل', 'Total')}</span><span class="v ltr-iso">${formatBytes(d.total_bytes)}</span></div>
                  <div class="stat-line"><span class="k">${tr('فضای خالی', 'Free')}</span><span class="v ltr-iso">${formatBytes(d.free_bytes)}</span></div>
                </div>
                <div class="drive-card-actions">
                  <button type="button" class="btn btn-primary btn-sm" data-sys-open="${esc(d.path)}">${d.already_added ? tr('باز کردن صفحهٔ درایو', 'Open Drive Page') : tr('افزودن و باز کردن', 'Add & Open')}</button>
                  ${d.is_online ? `<button type="button" class="btn btn-secondary btn-sm" data-sys-browse="${esc(d.path)}">${tr('مرور پوشه‌ها', 'Browse Folders')}</button>` : ''}
                </div>
              </article>
            `;
          }).join('');

          const openSysDrive = async (drivePath) => {
            const meta = detected.find((x) => x.path === drivePath);
            if (!meta) return;
            try {
              const res = await api('/api/system/drives/open', {
                method: 'POST',
                body: {
                  path: meta.path,
                  label: meta.device_id,
                  display_name: meta.volume_name ? `${meta.volume_name} (${meta.device_id})` : meta.device_id,
                  volume_name: meta.volume_name,
                  drive_type: meta.drive_type,
                  total_bytes: meta.total_bytes,
                  free_bytes: meta.free_bytes,
                },
              });
              toast(
                res.created
                  ? tr('درایو به آرشیو اضافه شد.', 'Drive added to archive.')
                  : tr('درایو قبلاً ثبت شده بود؛ صفحهٔ آن باز شد.', 'Drive already registered — opened.'),
                'ok',
              );
              await loadDashboard();
              navigateToDrive(res.slug);
            } catch (err) {
              toast(err.message, 'err');
            }
          };

          grid.querySelectorAll('[data-sys-drive-path]').forEach((el) => {
            el.addEventListener('click', (e) => {
              if (e.target.closest('button')) return;
              openSysDrive(el.getAttribute('data-sys-drive-path') || '');
            });
            el.addEventListener('keydown', (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openSysDrive(el.getAttribute('data-sys-drive-path') || '');
              }
            });
          });
          grid.querySelectorAll('[data-sys-open]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              openSysDrive(btn.getAttribute('data-sys-open') || '');
            });
          });
          grid.querySelectorAll('[data-sys-browse]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              openSubfolderBrowser(btn.getAttribute('data-sys-browse') || '');
            });
          });
        }
      }

      // Registered Archive Drives section (shows offline drives safely!)
      if ($('thisPcRegisteredCount')) $('thisPcRegisteredCount').textContent = `${STATE.drives.length} ${tr('مورد', STATE.drives.length === 1 ? 'item' : 'items')}`;
      if (regGrid) {
        if (!STATE.drives.length) {
          regGrid.innerHTML = `<div class="empty-state">${tr('هنوز درایو یا پوشه‌ای در برنامه ثبت نشده است.', 'No drives or folders registered yet.')}</div>`;
        } else {
          regGrid.innerHTML = STATE.drives.map((d) => buildDriveCardHtml(d, false)).join('');
          bindDriveCardActions(regGrid, () => loadThisPcView(false));
          regGrid.querySelectorAll('[data-drive-card]').forEach((el) => {
            el.addEventListener('click', (e) => {
              if (e.target.closest('button')) return;
              navigateToDrive(el.getAttribute('data-drive-slug') || '');
            });
          });
        }
      }

      if (showToastOnDone) {
        toast(tr('فهرست درایوها تازه‌سازی شد.', 'Drives list refreshed.'), 'ok');
      }
    } catch (err) {
      if (grid) grid.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
    }
  }

  // ===== INLINE SUBFOLDER BROWSER MODAL =====
  async function openSubfolderBrowser(startPath) {
    const loadDir = async (dirPath) => {
      openModal(
        tr('انتخاب پوشه داخل درایو', 'Pick Subfolder Inside Drive'),
        `<div class="drive-card-meta">${tr('در حال خواندن پوشه‌ها...', 'Loading folders...')}</div>`,
      );
      try {
        const res = await api(`/api/system/browse?path=${encodeURIComponent(dirPath)}`);
        const parentBtn = res.parent_path
          ? `<button type="button" class="btn btn-secondary btn-sm" id="subBrowseUpBtn">↑ ${tr('پوشهٔ بالاتر', 'Parent Folder')}</button>`
          : '';
        const listHtml = res.error
          ? `<div class="notice warn" style="margin-top:10px;">${esc(res.error)}</div>`
          : res.folders.length
            ? `<div class="subfolder-list">${res.folders.map((f) => `
                <div class="subfolder-row">
                  <button type="button" class="subfolder-row-main" data-sub-enter="${esc(f.path)}">
                    <span>📁 ${esc(f.name)}</span>
                  </button>
                  <button type="button" class="btn btn-primary btn-sm" data-sub-pick="${esc(f.path)}">${tr('انتخاب این پوشه', 'Select')}</button>
                </div>
              `).join('')}</div>`
            : `<div class="empty-state" style="margin-top:10px;">${tr('زیرپوشه‌ای در این مسیر پیدا نشد.', 'No subfolders found here.')}</div>`;

        $('modalBody').innerHTML = `
          <div class="drive-card-meta mono-path ltr-iso" style="margin-bottom:10px;">${esc(res.current_path)}</div>
          <div class="btn-row">
            ${parentBtn}
            ${res.is_online ? `<button type="button" class="btn btn-primary btn-sm" id="subBrowseSelectCurrentBtn">${tr('افزودن همین مسیر به آرشیو', 'Add Current Path')}</button>` : ''}
          </div>
          ${listHtml}
        `;
        $('subBrowseUpBtn')?.addEventListener('click', () => loadDir(res.parent_path));
        $('subBrowseSelectCurrentBtn')?.addEventListener('click', async () => {
          try {
            const opened = await api('/api/system/drives/open', { method: 'POST', body: { path: res.current_path } });
            closeModal();
            toast(opened.created ? tr('پوشه اضافه شد.', 'Folder added.') : tr('قبلاً ثبت شده بود؛ صفحه باز شد.', 'Already registered — opened.'), 'ok');
            await loadDashboard();
            navigateToDrive(opened.slug);
          } catch (err) {
            toast(err.message, 'err');
          }
        });
        $('modalBody').querySelectorAll('[data-sub-enter]').forEach((btn) => {
          btn.addEventListener('click', () => loadDir(btn.getAttribute('data-sub-enter') || ''));
        });
        $('modalBody').querySelectorAll('[data-sub-pick]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const picked = btn.getAttribute('data-sub-pick') || '';
            try {
              const opened = await api('/api/system/drives/open', { method: 'POST', body: { path: picked } });
              closeModal();
              toast(opened.created ? tr('پوشه اضافه شد.', 'Folder added.') : tr('قبلاً ثبت شده بود؛ صفحه باز شد.', 'Already registered — opened.'), 'ok');
              await loadDashboard();
              navigateToDrive(opened.slug);
            } catch (err) {
              toast(err.message, 'err');
            }
          });
        });
      } catch (err) {
        $('modalBody').innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
      }
    };
    await loadDir(startPath);
  }

  // ===== DEDICATED PER-DRIVE PAGE (#/drive/D) =====
  async function loadDrivePage(slug) {
    if (!slug) {
      switchView('this-pc');
      return;
    }
    STATE.activeDriveSlug = slug;
    const content = $('driveTabContent');
    if (content) content.innerHTML = `<div class="empty-state">${tr('در حال بارگذاری اطلاعات این درایو...', 'Loading drive details...')}</div>`;
    try {
      const detail = await api(`/api/drives/by-key/${encodeURIComponent(slug)}/detail`);
      STATE.driveDetail = detail;
      STATE.activeDriveId = detail.drive.id;
      const cardsData = await api('/api/drives/cards');
      STATE.drives = Array.isArray(cardsData.drives) ? cardsData.drives : [];
      STATE.allCard = cardsData.all_card || null;
      renderSidebarDrives();
      updateDriveContextLabel();
      renderDrivePage();
    } catch (err) {
      STATE.driveDetail = null;
      if ($('drivePageTitle')) $('drivePageTitle').textContent = tr('درایو یافت نشد', 'Drive Not Found');
      if ($('drivePageSubtitle')) $('drivePageSubtitle').textContent = err.message;
      if (content) content.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
    }
  }

  function renderDrivePage() {
    const detail = STATE.driveDetail;
    if (!detail) return;
    const d = detail.drive;
    const isOnline = d.is_online !== false;

    const driveTitle = d.display_name || d.label || d.slug || STATE.activeDriveSlug;
    setTopbarTitle(driveTitle);
    const titleEl = $('drivePageTitle');
    if (titleEl) {
      titleEl.textContent = driveTitle;
      titleEl.classList.toggle('ltr-iso', looksLikePathOrDrive(driveTitle));
    }
    const subEl = $('drivePageSubtitle');
    if (subEl) {
      subEl.textContent = d.path || '';
      subEl.classList.toggle('ltr-iso', looksLikePathOrDrive(d.path));
    }
    if ($('driveHeroLetterPill')) $('driveHeroLetterPill').textContent = d.label || d.slug;

    const onlinePill = $('driveHeroOnlinePill');
    if (onlinePill) onlinePill.className = `hero-pill hero-status-pill ${isOnline ? '' : 'is-warn'}`;
    if ($('driveHeroOnlineText')) $('driveHeroOnlineText').textContent = isOnline ? tr('آنلاین', 'Online') : tr('آفلاین', 'Offline');

    const typePill = $('driveHeroTypePill');
    if (typePill) {
      if (d.drive_type) {
        typePill.style.display = '';
        typePill.textContent = d.drive_type;
      } else {
        typePill.style.display = 'none';
      }
    }

    const offlineNotice = $('driveOfflineNotice');
    if (offlineNotice) {
      if (!isOnline) {
        offlineNotice.style.display = '';
        offlineNotice.textContent = tr(
          'این درایو در حال حاضر متصل نیست («آفلاین»). تمام معلومات قبلی آن بدون حذف حفظ شده‌اند و پس از اتصال دوباره قابل اسکن است.',
          'This drive is currently disconnected ("Offline"). All saved data is preserved and ready once reconnected.',
        );
      } else {
        offlineNotice.style.display = 'none';
      }
    }

    const scanBtn = $('driveScanBtn');
    if (scanBtn) scanBtn.disabled = !isOnline;
    const browseBtn = $('driveBrowseBtn');
    if (browseBtn) browseBtn.disabled = !isOnline;

    const pct = Math.max(0, Math.min(100, Number(d.used_pct || 0)));
    if ($('driveHeroRingSlot')) $('driveHeroRingSlot').innerHTML = renderHeroRingSvg(pct);
    if ($('driveHeroUsedVal')) $('driveHeroUsedVal').textContent = formatBytes(d.total_bytes > 0 ? d.used_bytes : d.indexed_bytes);
    if ($('driveHeroTotalVal')) $('driveHeroTotalVal').textContent = `/ ${formatBytes(d.total_bytes)}`;
    if ($('driveHeroPathLine')) $('driveHeroPathLine').textContent = d.path;
    if ($('driveHeroFreeVal')) $('driveHeroFreeVal').textContent = formatBytes(d.free_bytes);
    if ($('driveHeroIndexedVal')) $('driveHeroIndexedVal').textContent = formatBytes(d.indexed_bytes);
    if ($('driveHeroLastScanVal')) $('driveHeroLastScanVal').textContent = formatDate(d.last_scan_at);

    if ($('driveStatFoldersVal')) $('driveStatFoldersVal').textContent = String(d.folders_count || 0);
    if ($('driveStatFilesSub')) $('driveStatFilesSub').textContent = `${d.files_count || 0} ${tr('فایل', d.files_count === 1 ? 'file' : 'files')}`;
    if ($('driveStatWorksVal')) $('driveStatWorksVal').textContent = String(d.shows_count || 0);
    if ($('driveStatMissingVal')) $('driveStatMissingVal').textContent = String(d.missing_count || 0);
    if ($('driveStatDupesVal')) $('driveStatDupesVal').textContent = String(d.duplicate_count || 0);
    if ($('driveStatErrorsSub')) $('driveStatErrorsSub').textContent = `${d.error_count || 0} ${tr('خطا', d.error_count === 1 ? 'error' : 'errors')}`;

    const inp = $('driveLocalSearchInput');
    if (inp) inp.placeholder = `${tr('جست‌وجو فقط در', 'Search only inside')} ${d.label || d.display_name}...`;

    renderDriveSubTab();
  }

  async function runDriveScopedSearch() {
    const detail = STATE.driveDetail;
    if (!detail) return;
    const q = ($('driveLocalSearchInput')?.value || '').trim();
    STATE.driveSearchQuery = q;
    if (!q) {
      STATE.driveSearchItems = null;
      renderDriveSubTab();
      return;
    }
    try {
      const res = await api(`/api/drives/${detail.drive.id}/search?q=${encodeURIComponent(q)}&limit=120`);
      const matchedIds = new Set((res.results || []).map((r) => r.id));
      STATE.driveSearchItems = detail.items.filter((it) => matchedIds.has(it.id));
      STATE.driveTab = 'works';
      document.querySelectorAll('#driveSubTabs .seg-btn').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-drive-tab') === 'works');
      });
      renderDriveSubTab();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function renderDriveSubTab() {
    const box = $('driveTabContent');
    const detail = STATE.driveDetail;
    if (!box || !detail) return;

    if (STATE.driveTab === 'works') {
      const list = STATE.driveSearchItems !== null ? STATE.driveSearchItems : detail.items;
      if (!list.length) {
        box.innerHTML = `<div class="empty-state">${
          STATE.driveSearchQuery
            ? tr('اثری با این جست‌وجو در این درایو پیدا نشد.', 'No matching works in this drive.')
            : tr('هنوز اثری در این درایو ایندکس نشده است. اسکن کامل را بزنید.', 'No works indexed in this drive yet. Run a full scan.')
        }</div>`;
        return;
      }
      box.innerHTML = `<div class="poster-grid">${list.map((m) => {
        const title = m.title_fa || m.title_en || tr('بدون نام', 'Untitled');
        const imgUrl = m.poster_api_url || (m.poster_path ? `/api/media/${m.id}/poster-image` : '');
        return `
          <button type="button" class="poster-card" data-drive-media="${m.id}">
            <div class="poster-frame">
              ${imgUrl
                ? `<img src="${esc(imgUrl)}" alt="${esc(title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.insertAdjacentHTML('afterbegin', this.dataset.fallback); this.remove();" data-fallback="${esc(buildGeneratedCoverHtml(m))}" />`
                : buildGeneratedCoverHtml(m)}
              <div class="poster-hover-overlay">
                <div class="poster-overlay-row">
                  <span class="overlay-chip tabular">${m.file_count || 0} ${tr('فایل', 'files')}</span>
                  ${m.missing_count > 0 ? `<span class="overlay-chip is-miss">${m.missing_count} ${tr('ناقص', 'miss')}</span>` : ''}
                  ${m.duplicate_count > 0 ? `<span class="overlay-chip is-dup">${m.duplicate_count} ${tr('تکراری', 'dup')}</span>` : ''}
                </div>
              </div>
            </div>
            <div class="poster-body">
              <div class="poster-title">${esc(title)}</div>
              <div class="poster-meta">${esc(mediaTypeLabel(m.media_type))} · <span class="ltr-iso">${formatBytes(m.size_bytes)}</span></div>
            </div>
          </button>
        `;
      }).join('')}</div>`;
      box.querySelectorAll('[data-drive-media]').forEach((el) => {
        el.addEventListener('click', () => openMediaDetail(Number(el.getAttribute('data-drive-media'))));
      });
      return;
    }

    if (STATE.driveTab === 'folders') {
      if (!detail.folders.length) {
        box.innerHTML = `<div class="empty-state">${tr('پوشه‌ای در این درایو ایندکس نشده است.', 'No folders indexed in this drive.')}</div>`;
        return;
      }
      box.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>${tr('پوشه', 'Folder')}</th>
                <th>${tr('مسیر', 'Path')}</th>
                <th>${tr('آثار', 'Works')}</th>
                <th>${tr('فایل‌ها', 'Files')}</th>
                <th>${tr('حجم', 'Size')}</th>
                <th>${tr('وضعیت', 'Status')}</th>
              </tr>
            </thead>
            <tbody>
              ${detail.folders.map((f) => `
                <tr>
                  <td><strong>${esc(f.folder_name)}</strong></td>
                  <td class="mono-path ltr-iso">${esc(f.folder_path)}</td>
                  <td class="tabular">${f.media_count}</td>
                  <td class="tabular">${f.files_count}</td>
                  <td class="ltr-iso tabular">${formatBytes(f.total_bytes)}</td>
                  <td><span class="status-badge ${f.is_online ? 'badge-ok' : 'badge-warn'}">${f.is_online ? tr('آنلاین', 'Online') : tr('آفلاین', 'Offline')}</span></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
      return;
    }

    if (STATE.driveTab === 'missing') {
      if (!detail.missing_summary.length) {
        box.innerHTML = `<div class="empty-state">${tr('قسمت یا فصل گم‌شده‌ای در این درایو پیدا نشد.', 'No missing episodes or chapters in this drive.')}</div>`;
        return;
      }
      box.innerHTML = detail.missing_summary.map((m) => `
        <div class="subfolder-row" style="margin-bottom:8px;">
          <div style="min-width:0;">
            <strong>${esc(m.title_fa || m.title_en)}</strong>
            <div class="drive-card-meta">${m.seasons.map((s) => `S${String(s.season).padStart(2, '0')}: ${s.missing_episodes.slice(0, 20).join(', ')}`).join(' | ')}${m.missing_chapters > 0 ? ` (${m.missing_chapters} ${tr('فصل', 'ch')})` : ''}</div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-drive-media="${m.media_item_id}">${tr('نقشهٔ قسمت‌ها', 'Episode Map')}</button>
        </div>
      `).join('');
      box.querySelectorAll('[data-drive-media]').forEach((el) => {
        el.addEventListener('click', () => openMediaDetail(Number(el.getAttribute('data-drive-media'))));
      });
      return;
    }

    if (STATE.driveTab === 'dupes') {
      if (!detail.duplicate_files.length) {
        box.innerHTML = `<div class="empty-state">${tr('فایل تکراری در این درایو پیدا نشد.', 'No duplicate files in this drive.')}</div>`;
        return;
      }
      box.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>${tr('اثر', 'Work')}</th>
                <th>${tr('نام فایل', 'Filename')}</th>
                <th>${tr('کیفیت', 'Quality')}</th>
                <th>${tr('حجم', 'Size')}</th>
              </tr>
            </thead>
            <tbody>
              ${detail.duplicate_files.map((f) => `
                <tr>
                  <td>${esc(f.title || '—')}</td>
                  <td class="mono-path ltr-iso">${esc(f.filename)}</td>
                  <td>${esc(f.parsed_quality || '—')}</td>
                  <td class="ltr-iso tabular">${formatBytes(f.size_bytes)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
      return;
    }

    if (STATE.driveTab === 'errors') {
      if (!detail.recent_errors.length) {
        box.innerHTML = `<div class="empty-state">${tr('خطایی برای این درایو ثبت نشده است.', 'No scan errors recorded for this drive.')}</div>`;
        return;
      }
      box.innerHTML = detail.recent_errors.map((e) => `
        <div class="notice danger" style="margin-bottom:8px;">
          <div class="mono-path ltr-iso" style="font-size:12px;margin-bottom:4px;">${esc(e.path)}</div>
          <div>${esc(e.message)}</div>
        </div>
      `).join('');
    }
  }

  // ===== BOOT =====
  function init() {
    applyTheme(STATE.theme);
    applyLanguage(STATE.lang);
    bindEvents();
    const initialRoute = parseRouteFromHash();
    if (initialRoute.view !== 'dashboard') {
      loadDashboard().finally(() => {
        switchView(initialRoute.view, { skipHash: true, driveSlug: initialRoute.slug });
      });
    } else {
      loadDashboard();
    }
    loadSettingsView().catch(() => {});
    pollTasksOnce();
    STATE.pollTimer = setInterval(pollTasksOnce, 2500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
