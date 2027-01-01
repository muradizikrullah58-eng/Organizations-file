import 'dotenv/config';
import { execFile } from 'node:child_process';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import {
  buildCleanDownloadsPlan,
  buildDuplicateFoldersPlan,
  buildFixNamesPlan,
  buildSortByYearPlan,
  checkMissingMarvelDc,
  fetchAiringStatus,
  fetchMissingAnimeByYear,
} from './server/anime_all.ts';
import { APP_NAME, APP_VERSION, MEDIA_TYPES } from './server/config.ts';
import { analyzeEpisodesForItem } from './server/episodes.ts';
import { compactKey, parseMediaName } from './server/metadata.ts';
import {
  detectSystemDrives,
  inspectDirectoryOnDisk,
  isNativePickerAvailable,
  listSubfoldersOnDisk,
  openNativeThisPcDialog,
} from './server/picker.ts';
import { appendAppLog, redactSecrets } from './server/persistence.ts';
import {
  VideoJobManager,
  checkFfmpegStatus,
  renderPreviewFrame,
  type VideoJobOptions,
} from './server/ffmpeg.ts';
import { downloadAndCachePoster, searchPosterCandidates } from './server/posters.ts';
import {
  fetchProxiedPosterImage,
  findBestOnlinePosterUrl,
  searchOnlineCatalog,
} from './server/online.ts';
import { lookupTitleAcrossSources } from './server/sources.ts';
import { TelegramBridge } from './server/telegram_bridge.ts';
import {
  GITHUB_ACTIONS_URL,
  GITHUB_RELEASES_URL,
  GITHUB_REPO,
  GITHUB_REPO_URL,
  buildLocalReleaseBundles,
  fetchGitHubReleases,
  resolveSafeReleaseFile,
  scanLocalReleases,
} from './server/releases.ts';
import { createLocalOriginGuard, securityHeadersMiddleware } from './server/security.ts';
import { ArchiveStore, type OrganizerPlanItem, type PickedFileInput } from './server/store.ts';

const candidateRoots = [
  process.env.SMAM_ROOT || '',
  typeof __dirname !== 'undefined' ? __dirname : '',
  typeof __dirname !== 'undefined' ? path.resolve(__dirname, '..') : '',
  process.cwd(),
].filter(Boolean);

const APP_ROOT =
  candidateRoots.find((dir) => fs.existsSync(path.join(dir, 'browser_ui', 'index.html'))) || process.cwd();
const BROWSER_UI_DIR = path.resolve(APP_ROOT, 'browser_ui');
const PUBLIC_ASSETS_DIR = path.resolve(APP_ROOT, 'public', 'assets');

const app = express();
const store = new ArchiveStore();
const videoJobs = new VideoJobManager();
const telegramBridge = new TelegramBridge(store.dataDir);
process.on('SIGTERM', () => telegramBridge.stop());
process.on('SIGINT', () => telegramBridge.stop());

process.on('uncaughtException', (err) => {
  appendAppLog(store.dataDir, 'ERROR', 'uncaughtException', err.stack || err.message);
  console.error('[FATAL] uncaughtException:', redactSecrets(err.message));
});
process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
  appendAppLog(store.dataDir, 'ERROR', 'unhandledRejection', msg);
  console.error('[ERROR] unhandledRejection:', redactSecrets(msg));
});

app.use(securityHeadersMiddleware);
app.use('/api', createLocalOriginGuard());
app.use(express.json({ limit: '10mb' }));
app.use('/static', express.static(BROWSER_UI_DIR));
app.use('/assets', express.static(PUBLIC_ASSETS_DIR));

app.get('/', (_req: Request, res: Response) => {
  res.sendFile(path.join(BROWSER_UI_DIR, 'index.html'));
});

app.get('/favicon.ico', (_req: Request, res: Response) => {
  res.status(204).end();
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', app: APP_NAME, version: APP_VERSION, runtime: 'node' });
});

app.get('/api/dashboard', (_req: Request, res: Response) => {
  res.json({
    stats: store.getDashboardStats(),
    analytics: store.getAnalyticsBreakdown(),
    scan: store.getScanStatus(),
    drives: store.drives,
    recent_logs: store.logs.slice(0, 15),
    media_types: MEDIA_TYPES.map(([key, label]) => ({ key, label })),
    read_only_mode: store.settings.read_only_mode?.toLowerCase() === 'true',
  });
});

app.get('/api/analytics', (_req: Request, res: Response) => {
  res.json(store.getAnalyticsBreakdown());
});

app.get('/api/export', (_req: Request, res: Response) => {
  res.json(store.exportArchiveBackup());
});

// --- Drives ---
app.get('/api/drives', (_req: Request, res: Response) => {
  res.json({ drives: store.drives });
});

app.post('/api/drives/refresh', (_req: Request, res: Response) => {
  store.refreshDriveMetrics();
  res.json({ drives: store.drives });
});

app.post('/api/drives/custom', (req: Request, res: Response) => {
  try {
    const drive = store.addCustomDrive(req.body || {});
    res.json({ drive });
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/drives/import-picked', (req: Request, res: Response) => {
  try {
    const folderPath = String(req.body?.folder_path || '').trim();
    let files: PickedFileInput[] = Array.isArray(req.body?.files) ? req.body.files : [];
    let inferredName = String(req.body?.display_name || '').trim();
    let mediaHint = String(req.body?.media_hint || '').trim();
    if (!files.length && folderPath && fs.existsSync(folderPath)) {
      const inspected = inspectDirectoryOnDisk(folderPath);
      files = inspected.files;
      if (!inferredName && !inspected.is_drive_root) inferredName = inspected.folder_name;
      if (!mediaHint) mediaHint = inspected.media_type_hint;
    }
    const result = store.importPickedDrive({
      folder_path: folderPath,
      label: req.body?.label ? String(req.body.label) : undefined,
      display_name: inferredName || undefined,
      media_hint: mediaHint || undefined,
      total_gb: req.body?.total_gb ? Number(req.body.total_gb) : undefined,
      files,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.patch('/api/drives/:driveId/select', (req: Request, res: Response) => {
  const drive = store.drives.find((d) => d.id === Number(req.params.driveId));
  if (!drive) {
    res.status(404).json({ detail: 'درایو مورد نظر یافت نشد.' });
    return;
  }
  drive.is_selected = Boolean(req.body?.selected);
  store.save();
  res.json({ drive });
});

app.post('/api/drives/select-all', (req: Request, res: Response) => {
  const selected = Boolean(req.body?.selected);
  for (const d of store.drives) d.is_selected = selected;
  store.save();
  res.json({ drives: store.drives });
});

app.get('/api/drives/cards', (_req: Request, res: Response) => {
  res.json(store.getIndependentDriveCards());
});

app.patch('/api/drives/:driveId', (req: Request, res: Response) => {
  const drive = store.drives.find((d) => d.id === Number(req.params.driveId));
  if (!drive) {
    res.status(404).json({ detail: 'درایو مورد نظر یافت نشد.' });
    return;
  }
  if (req.body?.display_name != null) drive.display_name = String(req.body.display_name);
  if (req.body?.media_hint != null) drive.media_hint = String(req.body.media_hint);
  if (req.body?.notes != null) drive.notes = String(req.body.notes);
  if (typeof req.body?.is_airing === 'boolean') drive.is_airing = req.body.is_airing;
  store.save();
  res.json({ drive });
});

app.delete('/api/drives/:driveId', (req: Request, res: Response) => {
  try {
    const removed = store.deleteDrive(Number(req.params.driveId));
    res.json({ ok: true, removed });
  } catch (err) {
    const msg = (err as Error).message;
    res.status(msg.includes('یافت نشد') ? 404 : 400).json({ detail: msg });
  }
});

app.post('/api/drives/restore-defaults', (_req: Request, res: Response) => {
  store.refreshDriveMetrics();
  res.json({
    ok: true,
    added_count: 0,
    drives: store.drives,
    message: 'درایوهای نمونه حذف شده‌اند؛ لطفاً درایو یا پوشه واقعی خود را از This PC اضافه کنید.',
  });
});

app.get('/api/drives/:driveId/report', (req: Request, res: Response) => {
  try {
    res.json(store.getDriveReport(Number(req.params.driveId)));
  } catch (err) {
    res.status(404).json({ detail: (err as Error).message });
  }
});

app.get('/api/drives/by-key/:key/detail', (req: Request, res: Response) => {
  try {
    res.json(store.getDriveDetail(String(req.params.key || '')));
  } catch (err) {
    res.status(404).json({ detail: (err as Error).message });
  }
});

app.get('/api/drives/:driveId/search', (req: Request, res: Response) => {
  const driveId = Number(req.params.driveId);
  const q = String(req.query.q || '');
  const mediaType = String(req.query.media_type || '');
  const limit = req.query.limit ? Number(req.query.limit) : 100;
  res.json(store.search(q, { mediaType, driveId, limit }));
});

// --- Folders & Multi-Folder Episode Linking ---
app.get('/api/folders', (_req: Request, res: Response) => {
  res.json({
    folders: store.listFolders(),
    drives: store.drives,
    media_items: store.mediaItems.map((m) => ({
      id: m.id,
      title_en: m.title_en,
      title_fa: m.title_fa,
      media_type: m.media_type,
      file_count: m.file_count,
    })),
  });
});

app.post('/api/folders', (req: Request, res: Response) => {
  try {
    res.json(store.addCustomFolder(req.body || {}));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/folders/import-picked', (req: Request, res: Response) => {
  try {
    const folderPath = String(req.body?.folder_path || '').trim();
    let files: PickedFileInput[] = Array.isArray(req.body?.files) ? req.body.files : [];
    let inspectedTitleEn = String(req.body?.title_en || '').trim();
    let inspectedTitleFa = String(req.body?.title_fa || '').trim();
    let mediaType = String(req.body?.media_type || '').trim();
    let folderName = String(req.body?.folder_name || '').trim();
    if (!files.length && folderPath && fs.existsSync(folderPath)) {
      const inspected = inspectDirectoryOnDisk(folderPath);
      files = inspected.files;
      if (!folderName) folderName = inspected.folder_name;
      if (!inspectedTitleEn) inspectedTitleEn = inspected.inferred_title_en;
      if (!inspectedTitleFa) inspectedTitleFa = inspected.inferred_title_fa;
      if (!mediaType) mediaType = inspected.media_type_hint;
    }
    const result = store.importPickedFolder({
      folder_path: folderPath,
      drive_id: req.body?.drive_id ? Number(req.body.drive_id) : null,
      drive_label: req.body?.drive_label ? String(req.body.drive_label) : undefined,
      folder_name: folderName || undefined,
      attach_media_id: req.body?.attach_media_id ? Number(req.body.attach_media_id) : null,
      title_en: inspectedTitleEn || undefined,
      title_fa: inspectedTitleFa || undefined,
      media_type: mediaType || undefined,
      year: req.body?.year ? Number(req.body.year) : null,
      season: req.body?.season ? Number(req.body.season) : null,
      quality: req.body?.quality ? String(req.body.quality) : undefined,
      notes: req.body?.notes ? String(req.body.notes) : undefined,
      files,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.delete('/api/folders', (req: Request, res: Response) => {
  try {
    const folderPath = String(req.body?.folder_path || req.query.folder_path || '');
    res.json(store.deleteFolder(folderPath));
  } catch (err) {
    const msg = (err as Error).message;
    res.status(msg.includes('یافت نشد') ? 404 : 400).json({ detail: msg });
  }
});

app.post('/api/folders/link-preview', (req: Request, res: Response) => {
  try {
    res.json(store.previewLinkFolders(req.body || {}));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/folders/link', (req: Request, res: Response) => {
  try {
    res.json(store.linkAndAlignFolders(req.body || {}));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

// --- Scanner ---
app.post('/api/scan/start', (req: Request, res: Response) => {
  try {
    const driveIds = Array.isArray(req.body?.drive_ids) ? req.body.drive_ids.map(Number) : [];
    const scanType = typeof req.body?.scan_type === 'string' ? req.body.scan_type : 'incremental';
    const sessionIds = store.startScan(driveIds, scanType);
    res.json({ session_ids: sessionIds, status: 'started' });
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/scan/pause', (_req: Request, res: Response) => {
  res.json({ requested: store.requestPause() });
});

app.post('/api/scan/cancel', (_req: Request, res: Response) => {
  res.json({ requested: store.requestCancel() });
});

app.post('/api/scan/resume/:sessionId', (req: Request, res: Response) => {
  try {
    const sid = store.resumeScan(Number(req.params.sessionId));
    res.json({ session_id: sid, status: 'resumed' });
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.get('/api/scan/status', (_req: Request, res: Response) => {
  res.json(store.getScanStatus());
});

// --- Smart Search ---
app.get('/api/search', (req: Request, res: Response) => {
  const q = String(req.query.q || '');
  const mediaType = String(req.query.media_type || '');
  const rawDriveId = Number(req.query.drive_id);
  const driveId = Number.isFinite(rawDriveId) && rawDriveId > 0 ? rawDriveId : null;
  const limit = req.query.limit ? Number(req.query.limit) : 50;
  res.json(store.search(q, { mediaType, driveId, limit }));
});

// --- Automatic Online Catalog Search (IMDb, AniList, TVMaze, Kitsu, Wikipedia FA->EN, optional TMDB) ---
app.get('/api/search/online', async (req: Request, res: Response) => {
  const q = String(req.query.q || '').trim();
  const mediaType = String(req.query.media_type || '').trim();
  const limit = req.query.limit ? Number(req.query.limit) : 10;
  if (store.settings.online_lookup_enabled === 'false') {
    res.json({
      query: q,
      resolved_query: q,
      translated_from_fa: false,
      results: [],
      total: 0,
      offline: false,
      elapsed_ms: 0,
      cached: false,
      message: 'جست‌وجوی آنلاین در تنظیمات خاموش است.',
    });
    return;
  }
  try {
    const out = await searchOnlineCatalog(q, {
      mediaType,
      limit,
      tmdbApiKey: store.settings.tmdb_api_key || '',
    });
    res.json(out);
  } catch (err) {
    res.json({
      query: q,
      resolved_query: q,
      translated_from_fa: false,
      results: [],
      total: 0,
      offline: true,
      elapsed_ms: 0,
      cached: false,
      message: (err as Error).message || 'خطا در اتصال به اینترنت.',
    });
  }
});

// --- Media Library ---
app.get('/api/media', (req: Request, res: Response) => {
  const mediaType = String(req.query.media_type || '');
  const completeness = String(req.query.completeness || '');
  const missingPoster = String(req.query.missing_poster || '') === 'true';
  const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));

  let items = store.mediaItems.filter((m) => m.file_count > 0);
  if (mediaType) items = items.filter((m) => m.media_type === mediaType);
  if (completeness) items = items.filter((m) => m.completeness_status === completeness);
  if (missingPoster) items = items.filter((m) => !m.poster_path);

  const enriched = items
    .slice(0, limit)
    .map((m) => ({
      ...m,
      poster_api_url: store.getPosterApiUrl(m.id, true),
      drive_label: store.drives.find((d) => d.id === m.primary_drive_id)?.label || '',
    }));
  res.json({ items: enriched, total: enriched.length });
});

app.get('/api/media/:mediaId', (req: Request, res: Response) => {
  const id = Number(req.params.mediaId);
  const item = store.mediaItems.find((m) => m.id === id);
  if (!item) {
    res.status(404).json({ detail: 'اثر مورد نظر یافت نشد.' });
    return;
  }
  const files = store.files
    .filter((f) => f.media_item_id === id)
    .sort((a, b) => (a.parsed_season ?? 1) - (b.parsed_season ?? 1) || (a.parsed_episode ?? 0) - (b.parsed_episode ?? 0) || (a.parsed_chapter ?? 0) - (b.parsed_chapter ?? 0));
  const aliases = store.aliases.filter((a) => a.media_item_id === id || a.group_key === item.canonical_key);
  res.json({
    item: {
      ...item,
      poster_api_url: store.getPosterApiUrl(id, true),
    },
    files,
    aliases,
  });
});

app.patch('/api/media/:mediaId', (req: Request, res: Response) => {
  const id = Number(req.params.mediaId);
  const item = store.mediaItems.find((m) => m.id === id);
  if (!item) {
    res.status(404).json({ detail: 'اثر مورد نظر یافت نشد.' });
    return;
  }
  if (req.body?.title_en !== undefined) item.title_en = String(req.body.title_en).trim();
  if (req.body?.title_fa !== undefined) item.title_fa = String(req.body.title_fa).trim();
  if (req.body?.year !== undefined) item.year = req.body.year ? Number(req.body.year) : null;
  if (req.body?.media_type !== undefined) item.media_type = String(req.body.media_type);
  item.user_verified = true;
  item.updated_at = new Date().toISOString();

  if (req.body?.learn_aliases !== false) {
    const primary = item.title_en || item.title_fa;
    if (primary && item.title_en) store.addAliasPair(primary, item.title_en, id, 'learned', false);
    if (primary && item.title_fa) store.addAliasPair(primary, item.title_fa, id, 'learned', false);
  }
  store.logActivity(`اطلاعات اثر اصلاح و یادگیری شد: ${item.title_en} / ${item.title_fa}`, 'action', 'media');
  store.save();
  res.json({ item });
});

app.get('/api/media/:mediaId/episodes', (req: Request, res: Response) => {
  const id = Number(req.params.mediaId);
  const item = store.mediaItems.find((m) => m.id === id);
  if (!item) {
    res.status(404).json({ detail: 'اثر مورد نظر یافت نشد.' });
    return;
  }
  const files = store.files.filter((f) => f.media_item_id === id);
  res.json(analyzeEpisodesForItem(item, files));
});

const autoPosterInFlight = new Map<number, Promise<boolean>>();
const autoPosterMissAt = new Map<number, number>();
const AUTO_POSTER_MISS_TTL_MS = 5 * 60 * 1000;

async function ensureAutoFetchedPoster(id: number): Promise<boolean> {
  const item = store.mediaItems.find((m) => m.id === id);
  if (!item) return false;
  if (store.getPosterBlob(id)) return true;

  const existingUrl = store.posterUrls.get(id);
  if (existingUrl) {
    try {
      const saved = await downloadAndCachePoster(existingUrl, id, store.dataDir);
      item.poster_path = `uploaded:${saved.fileName}`;
      store.save();
      return Boolean(store.getPosterBlob(id));
    } catch {
      return false;
    }
  }

  if (store.settings.online_lookup_enabled === 'false') return false;
  const missAt = autoPosterMissAt.get(id);
  if (missAt && Date.now() - missAt < AUTO_POSTER_MISS_TTL_MS) return false;

  const pending = autoPosterInFlight.get(id);
  if (pending) return pending;

  const task = (async () => {
    try {
      const best = await findBestOnlinePosterUrl(
        item.title_en,
        item.title_fa,
        item.media_type,
        item.year,
        store.settings.tmdb_api_key || '',
      );
      if (!best?.posterUrl) {
        autoPosterMissAt.set(id, Date.now());
        return false;
      }
      const saved = await downloadAndCachePoster(best.posterUrl, id, store.dataDir);
      item.poster_path = `uploaded:${saved.fileName}`;
      store.posterUrls.set(id, best.posterUrl);
      store.clearPosterMiss(id);
      if (!item.year && best.year) item.year = best.year;
      store.logActivity(
        `پوستر «${item.title_en || item.title_fa}» به‌صورت خودکار از ${best.provider} دریافت و ذخیره شد.`,
        'action',
        'posters',
      );
      store.save();
      // Force reload from disk on next getPosterBlob()
      autoPosterMissAt.delete(id);
      return true;
    } catch {
      autoPosterMissAt.set(id, Date.now());
      return false;
    }
  })();

  autoPosterInFlight.set(id, task);
  try {
    return await task;
  } finally {
    autoPosterInFlight.delete(id);
  }
}

app.get('/api/posters/proxy', async (req: Request, res: Response) => {
  const rawUrl = String(req.query.url || '').trim();
  if (!rawUrl) {
    res.status(400).end();
    return;
  }
  try {
    const img = await fetchProxiedPosterImage(rawUrl);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.type(img.mimeType).send(img.data);
  } catch {
    res.status(404).end();
  }
});

app.get('/api/media/:mediaId/poster-image', async (req: Request, res: Response) => {
  const id = Number(req.params.mediaId);
  const blob = store.getPosterBlob(id);
  if (blob) {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type(blob.mime).send(blob.data);
    return;
  }
  const remoteUrl = store.posterUrls.get(id);
  if (remoteUrl) {
    try {
      const img = await fetchProxiedPosterImage(remoteUrl);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.type(img.mimeType).send(img.data);
      return;
    } catch {
      // Fall through to auto-fetch / 404
    }
  }
  if (req.query.auto === '1' || store.settings.online_lookup_enabled !== 'false') {
    const fetched = await ensureAutoFetchedPoster(id);
    if (fetched) {
      const cachedBlob = store.getPosterBlob(id);
      if (cachedBlob) {
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.type(cachedBlob.mime).send(cachedBlob.data);
        return;
      }
      const fetchedUrl = store.posterUrls.get(id);
      if (fetchedUrl) {
        try {
          const img = await fetchProxiedPosterImage(fetchedUrl);
          res.setHeader('Cache-Control', 'public, max-age=3600');
          res.type(img.mimeType).send(img.data);
          return;
        } catch {
          // ignore
        }
      }
    }
  }
  res.status(404).json({ detail: 'پوستر ثبت نشده است.' });
});

// --- Episodes Overview ---
app.get('/api/episodes/overview', (req: Request, res: Response) => {
  const onlyIssues = String(req.query.only_issues || '') === 'true';
  let reports = store.mediaItems.map((item) => {
    const files = store.files.filter((f) => f.media_item_id === item.id);
    return analyzeEpisodesForItem(item, files);
  });
  if (onlyIssues) {
    reports = reports.filter(
      (r) =>
        r.total_missing_episodes > 0 ||
        r.total_duplicate_episodes > 0 ||
        (r.chapters && r.chapters.missing_chapters.length > 0),
    );
  }
  res.json({ reports });
});

// --- Aliases ---
app.get('/api/aliases', (req: Request, res: Response) => {
  const q = String(req.query.q || '');
  res.json({ groups: store.listAliasGroups(q) });
});

app.post('/api/aliases', (req: Request, res: Response) => {
  try {
    const result = store.addAliasPair(
      String(req.body?.primary_name || ''),
      String(req.body?.alias_name || ''),
      req.body?.media_item_id ? Number(req.body.media_item_id) : null,
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/aliases/import', (req: Request, res: Response) => {
  try {
    const result = store.importAliasesBulk(String(req.body?.text || ''));
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.delete('/api/aliases/:aliasId', (req: Request, res: Response) => {
  try {
    store.deleteAlias(Number(req.params.aliasId));
    res.json({ ok: true });
  } catch (err) {
    res.status(404).json({ detail: (err as Error).message });
  }
});

// --- Posters ---
app.post('/api/posters/search', async (req: Request, res: Response) => {
  const result = await searchPosterCandidates(
    String(req.body?.title_en || ''),
    String(req.body?.title_fa || ''),
    String(req.body?.media_type || 'anime'),
    req.body?.year ? Number(req.body.year) : null,
    store.settings.tmdb_api_key || '',
  );
  res.json(result);
});

app.post('/api/posters/attach', (req: Request, res: Response) => {
  const id = Number(req.body?.media_item_id);
  const posterUrl = String(req.body?.poster_url || '');
  const item = store.mediaItems.find((m) => m.id === id);
  if (!item || !posterUrl) {
    res.status(400).json({ detail: 'اثر یا آدرس پوستر نامعتبر است.' });
    return;
  }
  store.posterUrls.set(id, posterUrl);
  store.clearPosterMiss(id);
  item.poster_path = posterUrl;
  store.logActivity(`پوستر برای «${item.title_en || item.title_fa}» متصل شد.`, 'action', 'posters');
  store.save();
  res.json({ ok: true, poster_path: posterUrl });
});

app.post('/api/posters/upload/:mediaId', express.raw({ type: '*/*', limit: '8mb' }), (req: Request, res: Response) => {
  const id = Number(req.params.mediaId);
  const item = store.mediaItems.find((m) => m.id === id);
  if (!item) {
    res.status(404).json({ detail: 'اثر مورد نظر یافت نشد.' });
    return;
  }
  const contentType = String(req.headers['content-type'] || '');
  const raw = req.body as Buffer;
  let imageBuf = raw;
  let mime = 'image/jpeg';

  // Extract raw image bytes from multipart/form-data cleanly without extra dependencies
  const boundaryMatch = contentType.match(/boundary=([^\s;]+)/i);
  if (boundaryMatch && Buffer.isBuffer(raw)) {
    const boundary = `--${boundaryMatch[1]}`;
    const rawStr = raw.toString('latin1');
    const parts = rawStr.split(boundary);
    for (const part of parts) {
      if (part.includes('Content-Type: image/')) {
        const mimeMatch = part.match(/Content-Type:\s*(image\/[^\r\n;]+)/i);
        if (mimeMatch) mime = mimeMatch[1].trim();
        const headerEnd = part.indexOf('\r\n\r\n');
        if (headerEnd !== -1) {
          const bodyLatin = part.slice(headerEnd + 4).replace(/\r\n$/, '');
          imageBuf = Buffer.from(bodyLatin, 'latin1');
          break;
        }
      }
    }
  }

  store.setPosterBlob(id, imageBuf, mime);
  store.logActivity(`پوستر دستی برای «${item.title_en || item.title_fa}» روی دیسک ذخیره شد.`, 'action', 'posters');
  res.json({ ok: true, poster_path: item.poster_path });
});

// --- Organizer (Preview -> Explicit Confirmation -> Safe Move -> Undo) ---
app.post('/api/organizer/preview', (req: Request, res: Response) => {
  try {
    const inc = String(req.body?.incoming_folder || '');
    const target = String(req.body?.target_root_folder || '');
    if (!inc.trim()) {
      res.status(400).json({ detail: 'مسیر پوشه ورودی الزامی است.' });
      return;
    }
    res.json(store.previewIncomingFolder(inc, target));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/organizer/apply', (req: Request, res: Response) => {
  try {
    const items = (Array.isArray(req.body?.items) ? req.body.items : []) as OrganizerPlanItem[];
    const userConfirmed = Boolean(req.body?.user_confirmed);
    const previewId = typeof req.body?.preview_id === 'string' ? req.body.preview_id : undefined;
    res.json(store.applyOrganizerPlan(items, userConfirmed, previewId));
  } catch (err) {
    const msg = (err as Error).message;
    res.status(msg.includes('فقط‌خواندنی') || msg.includes('تأیید') ? 403 : 400).json({ detail: msg });
  }
});

app.get('/api/organizer/history', (_req: Request, res: Response) => {
  res.json({ batches: store.getOrganizerHistory() });
});

app.post('/api/organizer/undo', (req: Request, res: Response) => {
  try {
    const batchId = typeof req.body?.batch_id === 'string' && req.body.batch_id.trim()
      ? req.body.batch_id.trim()
      : undefined;
    res.json(store.undoOrganizerBatch(batchId));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

// --- Parse Tester ---
app.post('/api/parse-test', (req: Request, res: Response) => {
  const name = String(req.body?.name || '');
  const isFile = req.body?.is_file !== false;
  res.json(parseMediaName(name, isFile));
});

// --- System Capabilities, In-App This PC Drives & Subfolder Browser ---
app.get('/api/system/capabilities', (_req: Request, res: Response) => {
  res.json({
    native_picker_available: isNativePickerAvailable(),
    platform: process.platform,
  });
});

app.get('/api/system/drives', async (_req: Request, res: Response) => {
  const detected = await detectSystemDrives();
  const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
  const annotated = detected.drives.map((drv) => {
    const existing = store.drives.find((d) => norm(d.path) === norm(drv.path));
    return {
      ...drv,
      already_added: Boolean(existing),
      existing_drive_id: existing ? existing.id : null,
      existing_slug: existing ? drv.slug : null,
      registered_shows_count: existing ? existing.total_media_items : 0,
      registered_files_count: existing ? existing.total_files : 0,
    };
  });
  res.json({
    ...detected,
    drives: annotated,
  });
});

app.post('/api/system/drives/open', (req: Request, res: Response) => {
  try {
    const result = store.upsertDriveFromSystem({
      path: String(req.body?.path || ''),
      label: req.body?.label ? String(req.body.label) : undefined,
      display_name: req.body?.display_name ? String(req.body.display_name) : undefined,
      volume_name: req.body?.volume_name ? String(req.body.volume_name) : undefined,
      drive_type: req.body?.drive_type ? String(req.body.drive_type) : undefined,
      total_bytes: req.body?.total_bytes ? Number(req.body.total_bytes) : undefined,
      free_bytes: req.body?.free_bytes ? Number(req.body.free_bytes) : undefined,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.get('/api/system/browse', (req: Request, res: Response) => {
  const rawPath = String(req.query.path || '').trim();
  res.json(listSubfoldersOnDisk(rawPath));
});

app.post('/api/system/pick-folder', async (req: Request, res: Response) => {
  const title = typeof req.body?.title === 'string' && req.body.title.trim()
    ? req.body.title.trim()
    : 'انتخاب درایو یا پوشه از This PC';
  const result = await openNativeThisPcDialog(title);
  res.json(result);
});

// --- File Explorer (real on Windows/desktop, honest unsupported_headless otherwise) ---
app.post('/api/open-explorer', (req: Request, res: Response) => {
  const rawPath = String(req.body?.path || '').trim();
  if (!rawPath) {
    res.status(400).json({ status: 'invalid_path', detail: 'مسیر پوشه خالی است.' });
    return;
  }
  const resolved = path.resolve(rawPath);
  if (!fs.existsSync(resolved)) {
    res.status(404).json({ status: 'not_found', detail: 'مسیر مورد نظر روی دیسک وجود ندارد.', path: rawPath });
    return;
  }
  if (process.platform === 'win32') {
    execFile('explorer.exe', [resolved], (err) => {
      if (err) {
        appendAppLog(store.dataDir, 'WARN', 'explorer', err.message);
      }
    });
    res.json({ status: 'opened', path: resolved });
    return;
  }
  if (process.platform === 'darwin') {
    execFile('open', [resolved], () => {});
    res.json({ status: 'opened', path: resolved });
    return;
  }
  if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    execFile('xdg-open', [resolved], () => {});
    res.json({ status: 'opened', path: resolved });
    return;
  }
  res.json({
    status: 'unsupported_headless',
    path: resolved,
    detail: 'باز کردن پوشه در این محیط بدون رابط گرافیکی (headless) پشتیبانی نمی‌شود.',
  });
});

// --- Logs & Errors ---
app.get('/api/logs', (req: Request, res: Response) => {
  const level = String(req.query.level || '');
  const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
  const logs = level ? store.logs.filter((l) => l.level === level) : store.logs;
  res.json({ logs: logs.slice(0, limit) });
});

app.get('/api/errors', (req: Request, res: Response) => {
  const rawDriveId = Number(req.query.drive_id);
  const driveId = Number.isFinite(rawDriveId) && rawDriveId > 0 ? rawDriveId : null;
  const limit = Math.min(500, Math.max(1, Number(req.query.limit || 200)));
  const errors = driveId !== null ? store.errors.filter((e) => e.drive_id === driveId) : store.errors;
  res.json({ errors: errors.slice(0, limit) });
});

// --- Settings ---
const MASKED_SECRET_SENTINEL = '••••••••';

app.get('/api/settings', (_req: Request, res: Response) => {
  const safeSettings = { ...store.settings };
  const tmdbConfigured = Boolean(safeSettings.tmdb_api_key);
  if (tmdbConfigured) safeSettings.tmdb_api_key = MASKED_SECRET_SENTINEL;
  res.json({
    settings: safeSettings,
    tmdb_api_key_configured: tmdbConfigured,
    data_dir: store.dataDir,
  });
});

app.patch('/api/settings', (req: Request, res: Response) => {
  const values = req.body?.values || {};
  for (const [k, v] of Object.entries(values)) {
    const strVal = String(v);
    // Do not overwrite saved TMDB key with the masked placeholder returned by GET /api/settings
    if (k === 'tmdb_api_key' && strVal === MASKED_SECRET_SENTINEL) continue;
    store.settings[k] = strVal;
  }
  store.logActivity('تنظیمات برنامه به‌روزرسانی شد.', 'info', 'settings');
  store.save();
  const safeSettings = { ...store.settings };
  if (safeSettings.tmdb_api_key) safeSettings.tmdb_api_key = MASKED_SECRET_SENTINEL;
  res.json({ settings: safeSettings });
});

// --- Telegram Module (Phase 6) ---
app.get('/api/telegram/status', (_req: Request, res: Response) => {
  res.json(store.getTelegramStatus());
});

app.post('/api/telegram/sources', (req: Request, res: Response) => {
  try {
    const source = store.addTelegramSource(req.body || {});
    res.json({ source });
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.delete('/api/telegram/sources/:sourceId', (req: Request, res: Response) => {
  store.removeTelegramSource(Number(req.params.sourceId));
  res.json({ ok: true });
});

app.post('/api/telegram/config', (req: Request, res: Response) => {
  try {
    res.json(store.saveTelegramConfig(req.body || {}));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.delete('/api/telegram/config', (_req: Request, res: Response) => {
  res.json(store.clearTelegramConfig());
});

app.post('/api/telegram/channels/import', (req: Request, res: Response) => {
  try {
    res.json(store.importTelegramChannels(String(req.body?.text || '')));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.delete('/api/telegram/channels/:channel', (req: Request, res: Response) => {
  res.json(store.removeTelegramChannel(String(req.params.channel || '')));
});

// --- One-Click Scan + Search + Episode Check ---
app.post('/api/auto-scan', (req: Request, res: Response) => {
  try {
    res.json(store.oneClickAutoScan(String(req.body?.query || '')));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

// --- Anime All-in-One Tools ---
app.get('/api/tools/sort-preview', (_req: Request, res: Response) => {
  res.json({ items: buildSortByYearPlan(store) });
});

app.get('/api/tools/clean-preview', (req: Request, res: Response) => {
  const folder = typeof req.query.folder === 'string' ? req.query.folder : undefined;
  res.json(buildCleanDownloadsPlan(store, folder));
});

app.get('/api/tools/fixnames-preview', (_req: Request, res: Response) => {
  res.json(buildFixNamesPlan(store));
});

app.get('/api/tools/dupes-preview', (_req: Request, res: Response) => {
  res.json(buildDuplicateFoldersPlan(store));
});

app.get('/api/tools/marveldc', (req: Request, res: Response) => {
  res.json(
    checkMissingMarvelDc(store, {
      only: String(req.query.only || ''),
      type: String(req.query.type || ''),
    }),
  );
});

app.get('/api/tools/missing', async (req: Request, res: Response) => {
  try {
    const year = String(req.query.year || '2026');
    const minPop = Number(req.query.min_pop || 3000);
    res.json(await fetchMissingAnimeByYear(year, store, minPop));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.get('/api/tools/airing', async (_req: Request, res: Response) => {
  res.json(await fetchAiringStatus(store));
});

app.get('/api/tools/autopilot', (_req: Request, res: Response) => {
  res.json({
    config: store.autopilotConfig,
    sort: buildSortByYearPlan(store).length,
    fixnames: buildFixNamesPlan(store),
    dupes: buildDuplicateFoldersPlan(store),
    clean: buildCleanDownloadsPlan(store),
    missing_episodes_items: store.mediaItems.filter((m) => m.completeness_status === 'incomplete').length,
    telegram_ready: false,
    telegram_reason: 'اتصال زنده MTProto/Telethon در این نسخه Node.js فعال نیست.',
    channels_count: store.telegramConfig.channels.length,
  });
});

app.patch('/api/tools/autopilot', (req: Request, res: Response) => {
  if (typeof req.body?.new_in === 'string') store.autopilotConfig.new_in = req.body.new_in.trim();
  if (typeof req.body?.dupes === 'boolean') store.autopilotConfig.dupes = req.body.dupes;
  if (typeof req.body?.fetch === 'boolean') store.autopilotConfig.fetch = req.body.fetch;
  store.logActivity('تنظیمات اتوپایلوت ذخیره شد.', 'action', 'autopilot');
  store.save();
  res.json({ config: store.autopilotConfig });
});

app.post('/api/tools/autopilot/run', (req: Request, res: Response) => {
  const previewOnly = req.body?.preview !== false;
  const cleanPlan = buildCleanDownloadsPlan(store);
  const fixPlan = buildFixNamesPlan(store);
  const dupesPlan = buildDuplicateFoldersPlan(store);
  const missingPosters = store.mediaItems.filter((m) => !m.poster_path).length;
  const incompleteCount = store.mediaItems.filter((m) => m.completeness_status === 'incomplete').length;

  // Honest statuses: never claim "انجام شد" for steps that only inspect or are unavailable!
  const steps = [
    {
      name: 'CLEAN / AUTO (بررسی فایل‌های جدید)',
      status: cleanPlan.available ? 'بررسی شد (بدون انتقال)' : 'نیاز به تنظیم مسیر دانلودها',
      detail: cleanPlan.available
        ? `${cleanPlan.summary.total} فایل واقعی بررسی شد (${cleanPlan.summary.broken} ناتمام، ${cleanPlan.summary.duplicate} تکراری). برای انتقال از بخش «مرتب‌سازی» تأیید کنید.`
        : cleanPlan.message,
    },
    {
      name: 'FIXNAMES (پیشنهاد اصلاح نام پوشه‌ها)',
      status: 'فقط پیش‌نمایش (بدون تغییر نام روی دیسک)',
      detail: `${fixPlan.count} مورد واقعی نیازمند تمیزسازی شناسایی شد`,
    },
    ...(store.autopilotConfig.dupes
      ? [{
          name: 'DUPES (پوشه‌های تکراری)',
          status: 'بررسی شد',
          detail: `${dupesPlan.total_groups} گروه تکراری در آرشیو واقعی`,
        }]
      : []),
    {
      name: 'COVERS (پوسترهای غایب)',
      status: 'نیاز به تأیید دستی',
      detail: `${missingPosters} اثر بدون پوستر (دانلود خودکار بدون تأیید شما انجام نمی‌شود)`,
    },
    {
      name: 'EPISODES (گزارش قسمت‌های ناقص)',
      status: 'بررسی شد',
      detail: `${incompleteCount} اثر دارای افتادگی در فایل‌های واقعی`,
    },
    ...(store.autopilotConfig.fetch
      ? [{
          name: 'FETCH (جست‌وجوی زنده تلگرام)',
          status: 'غیرفعال',
          detail: 'ماژول MTProto/Telethon در این نسخه Node.js وجود ندارد.',
        }]
      : []),
  ];
  store.logActivity(`گزارش بررسی اتوپایلوت (${previewOnly ? 'پیش‌نمایش' : 'اجرای ایمن'}) ساخته شد.`, 'action', 'autopilot');
  store.save();
  res.json({ preview: previewOnly, steps });
});

// --- Releases & Downloads ---
const RELEASE_DIR = path.resolve(APP_ROOT, 'release');

app.get('/api/releases', async (req: Request, res: Response) => {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const localPackages = scanLocalReleases(RELEASE_DIR);
  const github = await fetchGitHubReleases(forceRefresh);
  res.json({
    current_version: APP_VERSION,
    repo: GITHUB_REPO,
    repo_url: GITHUB_REPO_URL,
    releases_url: GITHUB_RELEASES_URL,
    actions_url: GITHUB_ACTIONS_URL,
    local_packages: localPackages,
    github,
  });
});

app.post('/api/releases/build', async (_req: Request, res: Response) => {
  try {
    const localPackages = await buildLocalReleaseBundles(APP_ROOT);
    store.logActivity(`بسته‌های Release نسخه ${APP_VERSION} با موفقیت ساخته شدند.`, 'action', 'releases');
    res.json({
      ok: true,
      current_version: APP_VERSION,
      local_packages: localPackages,
      message: `بسته‌های قابل دانلود نسخه ${APP_VERSION} ساخته شدند.`,
    });
  } catch (err) {
    res.status(500).json({ detail: (err as Error).message });
  }
});

app.get('/api/releases/download/:filename', (req: Request, res: Response) => {
  const safePath = resolveSafeReleaseFile(RELEASE_DIR, req.params.filename);
  if (!safePath) {
    res.status(404).json({ detail: 'فایل بسته Release یافت نشد.' });
    return;
  }
  res.download(safePath, path.basename(safePath));
});

// --- Source Priority Chain (Telegram -> valamoviez.org -> mymoviz.co -> link_webs.txt -> AniList/TMDB) ---
app.get('/api/sources/lookup', async (req: Request, res: Response) => {
  const q = String(req.query.q || '').trim();
  if (!q) {
    res.status(400).json({ detail: 'نام اثر برای جست‌وجو وارد نشده است.' });
    return;
  }
  try {
    const out = await lookupTitleAcrossSources({
      query: q,
      linkWebsText: store.settings.link_webs_text || '',
      tmdbApiKey: store.settings.tmdb_api_key || '',
    });
    res.json(out);
  } catch (err) {
    res.status(500).json({ detail: (err as Error).message });
  }
});

// --- Offline Poster Caching & Dashboard Recent Grid ---
app.get('/api/posters/recent', (req: Request, res: Response) => {
  const driveId = req.query.drive_id ? Number(req.query.drive_id) : 0;
  const limit = Math.min(60, Math.max(6, Number(req.query.limit || 24)));
  const driveMediaIds = driveId > 0
    ? new Set(store.files.filter((f) => f.drive_id === driveId).map((f) => f.media_item_id))
    : null;
  const items = [...store.mediaItems]
    .filter((m) => !driveMediaIds || driveMediaIds.has(m.id))
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
    .slice(0, limit)
    .map((m) => {
      const relevantFiles = driveId > 0
        ? store.files.filter((f) => f.media_item_id === m.id && f.drive_id === driveId)
        : store.files.filter((f) => f.media_item_id === m.id);
      return {
        id: m.id,
        title_en: m.title_en,
        title_fa: m.title_fa,
        year: m.year,
        media_type: m.media_type,
        file_count: relevantFiles.length,
        completeness_status: m.completeness_status,
        has_duplicates: m.has_duplicates,
        primary_folder_path: m.primary_folder_path,
        poster_api_url: store.getPosterApiUrl(m.id, true),
      };
    });
  res.json({ items, total: items.length });
});

app.post('/api/posters/cache/:mediaId', async (req: Request, res: Response) => {
  const id = Number(req.params.mediaId);
  const item = store.mediaItems.find((m) => m.id === id);
  if (!item) {
    res.status(404).json({ detail: 'اثر یافت نشد.' });
    return;
  }
  const posterUrl = String(req.body?.poster_url || '').trim();
  if (!posterUrl) {
    res.status(400).json({ detail: 'آدرس تصویر الزامی است.' });
    return;
  }
  try {
    const saved = await downloadAndCachePoster(posterUrl, id, store.dataDir);
    item.poster_path = `uploaded:${saved.fileName}`;
    store.posterUrls.set(id, posterUrl);
    store.clearPosterMiss(id);
    store.logActivity(`پوستر «${item.title_en || item.title_fa}» به‌صورت آفلاین ذخیره شد.`, 'action', 'posters');
    store.save();
    res.json({ ok: true, poster_url: `/api/media/${id}/poster-image`, size_bytes: saved.sizeBytes });
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

// --- FFmpeg Video Tools (Persian RTL Subtitle Burn-in & Logo Overlay) ---
app.get('/api/ffmpeg/status', async (_req: Request, res: Response) => {
  res.json(await checkFfmpegStatus());
});

app.post('/api/video/preview', async (req: Request, res: Response) => {
  try {
    const opts = (req.body || {}) as VideoJobOptions;
    const png = await renderPreviewFrame(opts);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(png);
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/video/enqueue', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const list: VideoJobOptions[] = Array.isArray(body.jobs) ? body.jobs : [body];
    const created = list.map((opts) => videoJobs.enqueue(opts));
    store.logActivity(`${created.length} کار ویدیو به صف FFmpeg اضافه شد.`, 'action', 'video');
    res.json({ ok: true, created, summary: videoJobs.getActiveSummary() });
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.get('/api/video/jobs', (_req: Request, res: Response) => {
  res.json(videoJobs.getActiveSummary());
});

app.post('/api/video/pause', (_req: Request, res: Response) => {
  videoJobs.pause();
  res.json({ ok: true, summary: videoJobs.getActiveSummary() });
});

app.post('/api/video/resume', (_req: Request, res: Response) => {
  videoJobs.resume();
  res.json({ ok: true, summary: videoJobs.getActiveSummary() });
});

app.post('/api/video/cancel', (req: Request, res: Response) => {
  videoJobs.cancel(typeof req.body?.job_id === 'string' ? req.body.job_id : undefined);
  res.json({ ok: true, summary: videoJobs.getActiveSummary() });
});

// --- Python Telethon Helper Bridge (Real Login, Search, Airing Compare, Resumable Downloads) ---
app.get('/api/telegram/bridge/status', async (_req: Request, res: Response) => {
  res.json(await telegramBridge.getStatus());
});

app.post('/api/telegram/auth/send-code', async (req: Request, res: Response) => {
  try {
    const phone = String(req.body?.phone || '').trim();
    if (!phone) {
      res.status(400).json({ detail: 'شماره تلفن الزامی است.' });
      return;
    }
    res.json(await telegramBridge.sendCode(phone));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/telegram/auth/sign-in', async (req: Request, res: Response) => {
  try {
    const code = String(req.body?.code || '').trim();
    const password = String(req.body?.password || '').trim();
    res.json(await telegramBridge.signIn(code, password));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/telegram/search', async (req: Request, res: Response) => {
  try {
    const query = String(req.body?.query || '').trim();
    const channels = Array.isArray(req.body?.channels) && req.body.channels.length
      ? req.body.channels.map(String)
      : store.telegramConfig.channels;
    const limit = Math.min(40, Math.max(5, Number(req.body?.limit || 20)));
    res.json(await telegramBridge.searchChannels(query, channels, limit));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/telegram/compare-airing', async (req: Request, res: Response) => {
  try {
    const forward = Boolean(req.body?.forward_to_saved);
    const channels = Array.isArray(req.body?.channels) && req.body.channels.length
      ? req.body.channels.map(String)
      : store.telegramConfig.channels;
    const airingDriveIds = new Set(store.drives.filter((d) => d.is_airing).map((d) => d.id));
    const shows = store.mediaItems
      .filter((m) => airingDriveIds.size === 0 || store.files.some((f) => f.media_item_id === m.id && airingDriveIds.has(f.drive_id)))
      .slice(0, 30)
      .map((m) => {
        const eps = store.files
          .filter((f) => f.media_item_id === m.id && f.parsed_episode !== null)
          .map((f) => f.parsed_episode as number);
        return { title: m.title_en || m.title_fa, have_episodes: Array.from(new Set(eps)) };
      });
    res.json(await telegramBridge.compareAiring(shows, channels, forward));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.get('/api/telegram/downloads', async (_req: Request, res: Response) => {
  res.json({ downloads: await telegramBridge.syncDownloads() });
});

app.post('/api/telegram/downloads/start', async (req: Request, res: Response) => {
  try {
    const destDir = String(req.body?.dest_dir || store.settings.incoming_folder || '').trim();
    if (!destDir) {
      res.status(400).json({ detail: 'ابتدا مسیر پوشهٔ دانلودها (فایل‌های جدید) را در تنظیمات مشخص کنید.' });
      return;
    }
    const item = await telegramBridge.startDownload({
      channel: String(req.body?.channel || ''),
      message_id: Number(req.body?.message_id || 0),
      filename: String(req.body?.filename || ''),
      dest_dir: destDir,
      quality: String(req.body?.quality || ''),
      total_bytes: Number(req.body?.total_bytes || 0),
    });
    res.json({ ok: true, item });
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

app.post('/api/telegram/downloads/control', async (req: Request, res: Response) => {
  try {
    const taskId = String(req.body?.task_id || '');
    const action = req.body?.action as 'pause' | 'resume' | 'cancel';
    if (!['pause', 'resume', 'cancel'].includes(action)) {
      res.status(400).json({ detail: 'عملیات نامعتبر است.' });
      return;
    }
    await telegramBridge.controlDownload(taskId, action);
    res.json({ ok: true, downloads: await telegramBridge.syncDownloads() });
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

// --- Full Safe Backup Restore ---
app.post('/api/backup/restore', (req: Request, res: Response) => {
  try {
    res.json(store.restoreArchiveBackup(req.body || {}));
  } catch (err) {
    res.status(400).json({ detail: (err as Error).message });
  }
});

// --- Unified Active Task Progress Bar (Scan + FFmpeg + Telegram) ---
app.get('/api/tasks/active', async (_req: Request, res: Response) => {
  const vSum = videoJobs.getActiveSummary();
  const dlList = telegramBridge.downloads;
  const activeDl = dlList.find((d) => d.status === 'downloading' || d.status === 'paused' || d.status === 'queued') || null;
  res.json({
    scan: store.activeScan,
    video: vSum.active_job
      ? {
          id: vSum.active_job.id,
          status: vSum.active_job.status,
          progress_pct: vSum.active_job.progress_pct,
          label: path.basename(vSum.active_job.video_path),
          queued_count: vSum.queued_count,
        }
      : null,
    download: activeDl
      ? {
          id: activeDl.task_id,
          status: activeDl.status,
          progress_pct: activeDl.progress_pct,
          label: activeDl.filename,
        }
      : null,
  });
});

// SPA fallback
app.get('*', (_req: Request, res: Response) => {
  res.sendFile(path.join(BROWSER_UI_DIR, 'index.html'));
});

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || (process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1');
app.listen(PORT, HOST, () => {
  appendAppLog(store.dataDir, 'INFO', 'server', `Started ${APP_NAME} v${APP_VERSION} on http://${HOST}:${PORT} (${compactKey(APP_NAME)})`);
  console.log(`[${APP_NAME}] running on http://${HOST}:${PORT}`);
});
