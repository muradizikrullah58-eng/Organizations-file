import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_TELEGRAM_CHANNELS, extractTelegramHandles } from './anime_all.ts';
import {
  ARCHIVE_EXTENSIONS,
  AUDIO_EXTENSIONS,
  BOOK_EXTENSIONS,
  BUILTIN_ALIAS_GROUPS,
  DEFAULT_SETTINGS,
  GAME_EXTENSIONS,
  SUBTITLE_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from './config.ts';
import { analyzeEpisodesForItem, compressRanges, type EpisodeFileRow, type MediaItemSummary } from './episodes.ts';
import {
  compactKey,
  detectLanguage,
  formatStandardFolderName,
  normalizeForSearch,
  parseMediaName,
  scoreCandidate,
} from './metadata.ts';
import { driveSlugFromPath, isDirectoryAccessible } from './picker.ts';
import { findLocalPosterInFolder } from './posters.ts';
import {
  clearTelegramVault,
  getVaultEncryptionMode,
  loadTelegramVault,
  saveTelegramVault,
} from './vault.ts';
import {
  appendAppLog,
  atomicWriteJson,
  ensureDataLayout,
  isPathInsideRoot,
  readJsonFile,
  readPosterFromDisk,
  redactSecrets,
  resolveDataDir,
  safeMoveFileNoOverwrite,
  savePosterToDisk,
} from './persistence.ts';

const INDEXABLE_MEDIA_EXTS = new Set([
  ...VIDEO_EXTENSIONS,
  ...SUBTITLE_EXTENSIONS,
  ...ARCHIVE_EXTENSIONS,
  ...BOOK_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
  ...GAME_EXTENSIONS,
]);

const SKIP_DIR_NAMES = new Set([
  '$recycle.bin',
  'system volume information',
  'recovery',
  '$winreagent',
  'found.000',
  'msocache',
  '.git',
  'node_modules',
  '.trash',
  '.spotlight-v100',
  '.fseventsd',
]);

export interface DriveRecord {
  id: number;
  path: string;
  label: string;
  display_name: string;
  media_hint: string;
  notes: string;
  is_custom: boolean;
  is_selected: boolean;
  is_airing?: boolean;
  drive_type?: string;
  volume_name?: string;
  is_online?: boolean;
  total_bytes: number;
  free_bytes: number;
  scan_status: 'never_scanned' | 'scanning' | 'paused' | 'completed' | 'failed';
  last_scan_at: string | null;
  total_files: number;
  total_folders: number;
  total_media_items: number;
}

export interface AliasRecord {
  id: number;
  media_item_id: number | null;
  group_key: string;
  alias_text: string;
  normalized_text: string;
  language: string;
  source: 'builtin' | 'user' | 'learned';
  is_verified: boolean;
  created_at: string;
}

export interface ScanSession {
  id: number;
  drive_id: number;
  drive_label: string;
  scan_type: string;
  status: 'running' | 'paused' | 'cancelled' | 'completed' | 'failed';
  processed_dirs: number;
  processed_files: number;
  new_files: number;
  updated_files: number;
  deleted_files: number;
  renamed_files: number;
  error_count: number;
  current_dir: string;
  started_at: string;
  finished_at: string | null;
  pending_dirs?: string[];
  seen_paths?: string[];
}

export interface LogEntry {
  id: number;
  level: 'info' | 'action' | 'error';
  category: string;
  message: string;
  created_at: string;
}

export interface ScanErrorEntry {
  id: number;
  drive_id: number;
  drive_label: string;
  path: string;
  message: string;
  created_at: string;
}

export interface TelegramSource {
  id: number;
  title: string;
  source_type: 'channel' | 'saved_messages' | 'website';
  identifier: string;
  media_type: string;
  preferred_quality: string;
  fallback_quality: string;
  is_enabled: number;
  read_only: number;
  notes: string;
  created_at: string;
}

export interface OrganizerPlanItem {
  filename: string;
  source_path: string;
  proposed_dest: string;
  size_bytes?: number;
  action: 'move_to_existing' | 'create_new_folder' | 'skip_duplicate' | 'needs_review';
  reason: string;
  media_item_id?: number | null;
}

export interface OrganizerMoveRecord {
  from: string;
  to: string;
  filename: string;
  size_bytes: number;
  media_item_id: number;
  created_media_item: boolean;
  file_id: number;
  drive_id: number;
}

export interface OrganizerBatch {
  batch_id: string;
  created_at: string;
  incoming_folder: string;
  target_root_folder: string;
  moves: OrganizerMoveRecord[];
  undone_at: string | null;
}

export interface PosterBlob {
  data: Buffer;
  mime: string;
}

export interface CustomFolderRecord {
  folder_path: string;
  drive_id: number;
  drive_label: string;
  media_item_id: number | null;
  media_type: string;
  notes: string;
  created_at: string;
}

export interface FolderLinkRule {
  folder_path: string;
  target_season?: number | null;
  episode_offset?: number;
}

export interface PickedFileInput {
  name: string;
  size_bytes?: number;
  relative_path?: string;
}

interface PersistedStateV2 {
  schema_version: 2;
  saved_at: string;
  drives: DriveRecord[];
  mediaItems: MediaItemSummary[];
  files: EpisodeFileRow[];
  aliases: AliasRecord[];
  sessions: ScanSession[];
  logs: LogEntry[];
  errors: ScanErrorEntry[];
  settings: Record<string, string>;
  telegramSources: TelegramSource[];
  telegramConfig: {
    api_id: string;
    proxy: string;
    channels: string[];
    updated_at: string | null;
  };
  autopilotConfig: {
    new_in: string;
    dupes: boolean;
    fetch: boolean;
  };
  posterUrls: Array<[number, string]>;
  customFolders: CustomFolderRecord[];
  organizerHistory: OrganizerBatch[];
  nextId: {
    drive: number;
    media: number;
    file: number;
    alias: number;
    session: number;
    log: number;
    error: number;
    telegram: number;
  };
}

interface CachedPreview {
  preview_id: string;
  incoming_folder: string;
  target_root_folder: string;
  created_at: string;
  items: OrganizerPlanItem[];
}

export interface ArchiveStoreOptions {
  dataDir?: string;
}

const GB = 1024 * 1024 * 1024;

function nowIso(): string {
  return new Date().toISOString();
}

function getFsSpaceSync(targetPath: string): { total_bytes: number; free_bytes: number } {
  try {
    if (!targetPath || !fs.existsSync(targetPath)) {
      return { total_bytes: 0, free_bytes: 0 };
    }
    const statfs = (fs as unknown as { statfsSync?: (p: string) => { bsize: number; blocks: number; bavail: number } }).statfsSync;
    if (typeof statfs === 'function') {
      const s = statfs(targetPath);
      const total = Number(s.blocks) * Number(s.bsize);
      const free = Number(s.bavail) * Number(s.bsize);
      if (Number.isFinite(total) && total > 0) {
        return { total_bytes: Math.round(total), free_bytes: Math.max(0, Math.round(free)) };
      }
    }
  } catch {
    // ignore statfs errors on unsupported filesystems
  }
  return { total_bytes: 0, free_bytes: 0 };
}

async function getFsSpaceAsync(targetPath: string): Promise<{ total_bytes: number; free_bytes: number }> {
  try {
    const statfs = (fs.promises as unknown as { statfs?: (p: string) => Promise<{ bsize: number; blocks: number; bavail: number }> }).statfs;
    if (typeof statfs === 'function') {
      const s = await statfs(targetPath);
      const total = Number(s.blocks) * Number(s.bsize);
      const free = Number(s.bavail) * Number(s.bsize);
      if (Number.isFinite(total) && total > 0) {
        return { total_bytes: Math.round(total), free_bytes: Math.max(0, Math.round(free)) };
      }
    }
  } catch {
    // ignore statfs errors
  }
  return { total_bytes: 0, free_bytes: 0 };
}

function isPermissionOrSkipError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code || '';
  return ['EACCES', 'EPERM', 'ENOENT', 'EBUSY', 'ENOTDIR', 'ELOOP', 'UNKNOWN'].includes(code);
}

export class ArchiveStore {
  readonly dataDir: string;
  readonly stateFile: string;
  readonly postersDir: string;
  readonly logsDir: string;

  drives: DriveRecord[] = [];
  mediaItems: MediaItemSummary[] = [];
  files: EpisodeFileRow[] = [];
  aliases: AliasRecord[] = [];
  sessions: ScanSession[] = [];
  logs: LogEntry[] = [];
  errors: ScanErrorEntry[] = [];
  settings: Record<string, string> = { ...DEFAULT_SETTINGS };
  telegramSources: TelegramSource[] = [];
  telegramConfig: {
    api_id: string;
    api_hash: string; // Kept in memory ONLY (never saved to disk, logs, or backup)
    proxy: string;
    channels: string[];
    updated_at: string | null;
  } = {
    api_id: '',
    api_hash: '',
    proxy: '',
    channels: [...DEFAULT_TELEGRAM_CHANNELS],
    updated_at: null,
  };
  autopilotConfig: {
    new_in: string;
    dupes: boolean;
    fetch: boolean;
  } = {
    new_in: 'در حال پخش',
    dupes: true,
    fetch: false,
  };
  posterBlobs = new Map<number, PosterBlob>();
  posterUrls = new Map<number, string>();
  private posterMissAt = new Map<number, number>();
  private static readonly POSTER_MISS_TTL_MS = 60_000;
  customFolders: CustomFolderRecord[] = [];
  organizerHistory: OrganizerBatch[] = [];

  private lastPreview: CachedPreview | null = null;
  private activeScanPromise: Promise<void> | null = null;
  private pendingDriveQueue: Array<{ driveId: number; scanType: string }> = [];

  activeScan: {
    is_running: boolean;
    status: string;
    drive_id: number | null;
    drive_label: string;
    session_id: number | null;
    processed_dirs: number;
    processed_files: number;
    new_files: number;
    updated_files: number;
    deleted_files: number;
    error_count: number;
    current_dir: string;
    pauseRequested: boolean;
    cancelRequested: boolean;
  } = {
    is_running: false,
    status: 'idle',
    drive_id: null,
    drive_label: '',
    session_id: null,
    processed_dirs: 0,
    processed_files: 0,
    new_files: 0,
    updated_files: 0,
    deleted_files: 0,
    error_count: 0,
    current_dir: '',
    pauseRequested: false,
    cancelRequested: false,
  };

  private nextId = {
    drive: 1,
    media: 1,
    file: 1,
    alias: 1,
    session: 1,
    log: 1,
    error: 1,
    telegram: 1,
  };

  constructor(opts: ArchiveStoreOptions = {}) {
    const layout = ensureDataLayout(opts.dataDir ? path.resolve(opts.dataDir) : resolveDataDir());
    this.dataDir = layout.dataDir;
    this.stateFile = layout.stateFile;
    this.postersDir = layout.postersDir;
    this.logsDir = layout.logsDir;

    const loaded = this.loadFromDisk();
    if (!loaded) {
      this.seedBuiltinAliasesOnly();
      this.save();
    }
  }

  private getSecretValues(): string[] {
    const list: string[] = [];
    if (this.telegramConfig.api_hash) list.push(this.telegramConfig.api_hash);
    if (this.settings.tmdb_api_key) list.push(this.settings.tmdb_api_key);
    return list;
  }

  private seedBuiltinAliasesOnly(): void {
    const t = nowIso();
    for (const [groupKey, names] of BUILTIN_ALIAS_GROUPS) {
      for (const name of names) {
        this.aliases.push({
          id: this.nextId.alias++,
          media_item_id: null,
          group_key: groupKey,
          alias_text: name,
          normalized_text: normalizeForSearch(name),
          language: detectLanguage(name),
          source: 'builtin',
          is_verified: true,
          created_at: t,
        });
      }
    }
  }

  private ensureBuiltinAliasesPresent(): void {
    const t = nowIso();
    for (const [groupKey, names] of BUILTIN_ALIAS_GROUPS) {
      for (const name of names) {
        const norm = normalizeForSearch(name);
        if (!this.aliases.some((a) => a.group_key === groupKey && a.normalized_text === norm)) {
          this.aliases.push({
            id: this.nextId.alias++,
            media_item_id: null,
            group_key: groupKey,
            alias_text: name,
            normalized_text: norm,
            language: detectLanguage(name),
            source: 'builtin',
            is_verified: true,
            created_at: t,
          });
        }
      }
    }
  }

  private loadFromDisk(): boolean {
    const saved = readJsonFile<PersistedStateV2>(this.stateFile);
    if (!saved || saved.schema_version !== 2) return false;

    this.drives = Array.isArray(saved.drives) ? saved.drives : [];
    this.mediaItems = Array.isArray(saved.mediaItems) ? saved.mediaItems : [];
    this.files = Array.isArray(saved.files) ? saved.files : [];
    this.aliases = Array.isArray(saved.aliases) ? saved.aliases : [];
    this.sessions = Array.isArray(saved.sessions) ? saved.sessions : [];
    this.logs = Array.isArray(saved.logs) ? saved.logs : [];
    this.errors = Array.isArray(saved.errors) ? saved.errors : [];
    this.settings = { ...DEFAULT_SETTINGS, ...(saved.settings || {}) };
    this.telegramSources = Array.isArray(saved.telegramSources) ? saved.telegramSources : [];
    const vault = loadTelegramVault(this.dataDir);
    this.telegramConfig = {
      api_id: vault?.api_id || saved.telegramConfig?.api_id || '',
      api_hash: vault?.api_hash || '', // Loaded only from AES-256-GCM vault.enc, never archive-state.json
      proxy: vault?.proxy || saved.telegramConfig?.proxy || '',
      channels: Array.isArray(saved.telegramConfig?.channels) ? saved.telegramConfig.channels : [...DEFAULT_TELEGRAM_CHANNELS],
      updated_at: vault?.updated_at || saved.telegramConfig?.updated_at || null,
    };
    this.autopilotConfig = {
      new_in: saved.autopilotConfig?.new_in || 'در حال پخش',
      dupes: Boolean(saved.autopilotConfig?.dupes ?? true),
      fetch: false,
    };
    this.posterUrls = new Map(Array.isArray(saved.posterUrls) ? saved.posterUrls : []);
    this.customFolders = Array.isArray(saved.customFolders) ? saved.customFolders : [];
    this.organizerHistory = Array.isArray(saved.organizerHistory) ? saved.organizerHistory : [];

    // Re-sync nextId defensively so collisions never occur
    const maxId = (arr: Array<{ id: number }>) => arr.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);
    this.nextId = {
      drive: Math.max(saved.nextId?.drive || 1, maxId(this.drives) + 1),
      media: Math.max(saved.nextId?.media || 1, maxId(this.mediaItems) + 1),
      file: Math.max(saved.nextId?.file || 1, maxId(this.files) + 1),
      alias: Math.max(saved.nextId?.alias || 1, maxId(this.aliases) + 1),
      session: Math.max(saved.nextId?.session || 1, maxId(this.sessions) + 1),
      log: Math.max(saved.nextId?.log || 1, maxId(this.logs) + 1),
      error: Math.max(saved.nextId?.error || 1, maxId(this.errors) + 1),
      telegram: Math.max(saved.nextId?.telegram || 1, maxId(this.telegramSources) + 1),
    };

    // If a previous run exited mid-scan, mark that session paused so user can resume cleanly
    for (const s of this.sessions) {
      if (s.status === 'running') {
        s.status = 'paused';
      }
    }
    for (const d of this.drives) {
      if (d.scan_status === 'scanning') {
        d.scan_status = 'paused';
      }
    }

    this.ensureBuiltinAliasesPresent();
    return true;
  }

  save(): void {
    const safeSessions = this.sessions.slice(0, 40).map((s) => ({
      ...s,
      // Persist pending_dirs ONLY when paused so resume works across restarts
      pending_dirs: s.status === 'paused' ? (s.pending_dirs || []) : undefined,
      seen_paths: undefined,
    }));

    const payload: PersistedStateV2 = {
      schema_version: 2,
      saved_at: nowIso(),
      drives: this.drives,
      mediaItems: this.mediaItems,
      files: this.files,
      aliases: this.aliases,
      sessions: safeSessions,
      logs: this.logs.slice(0, 500),
      errors: this.errors.slice(0, 500),
      settings: this.settings,
      telegramSources: this.telegramSources,
      telegramConfig: {
        api_id: this.telegramConfig.api_id,
        // Never persist api_hash to disk
        proxy: redactSecrets(this.telegramConfig.proxy),
        channels: this.telegramConfig.channels,
        updated_at: this.telegramConfig.updated_at,
      },
      autopilotConfig: this.autopilotConfig,
      posterUrls: Array.from(this.posterUrls.entries()),
      customFolders: this.customFolders,
      organizerHistory: this.organizerHistory.slice(0, 100),
      nextId: this.nextId,
    };

    try {
      atomicWriteJson(this.stateFile, payload, 0o600);
    } catch (err) {
      appendAppLog(
        this.dataDir,
        'ERROR',
        'persistence',
        `Failed to save state: ${err instanceof Error ? err.message : String(err)}`,
        this.getSecretValues(),
      );
    }
  }

  logActivity(message: string, level: 'info' | 'action' | 'error' = 'info', category = 'general'): void {
    const safeMessage = redactSecrets(message, this.getSecretValues());
    this.logs.unshift({
      id: this.nextId.log++,
      level,
      category,
      message: safeMessage,
      created_at: nowIso(),
    });
    if (this.logs.length > 500) this.logs.length = 500;
    appendAppLog(
      this.dataDir,
      level === 'error' ? 'ERROR' : 'INFO',
      category,
      safeMessage,
      this.getSecretValues(),
    );
  }

  // --- Poster Persistence ---
  setPosterBlob(mediaId: number, data: Buffer, mime: string): { fileName: string; fullPath: string; mimeType: string } {
    const saved = savePosterToDisk(this.dataDir, mediaId, data, mime);
    this.posterBlobs.set(mediaId, { data, mime: saved.mimeType });
    this.posterMissAt.delete(mediaId);
    const item = this.mediaItems.find((m) => m.id === mediaId);
    if (item) {
      item.poster_path = `uploaded:${saved.fileName}`;
      item.updated_at = nowIso();
    }
    this.save();
    return saved;
  }

  clearPosterMiss(mediaId: number): void {
    this.posterMissAt.delete(mediaId);
  }

  getPosterApiUrl(mediaId: number, includeAuto = true): string | null {
    const item = this.mediaItems.find((m) => m.id === mediaId);
    const hasPoster = Boolean(
      item?.poster_path ||
      this.posterBlobs.has(mediaId) ||
      this.posterUrls.has(mediaId) ||
      this.getPosterBlob(mediaId),
    );
    if (hasPoster) return `/api/media/${mediaId}/poster-image`;
    if (includeAuto && this.settings.online_lookup_enabled !== 'false') {
      return `/api/media/${mediaId}/poster-image?auto=1`;
    }
    return null;
  }

  getPosterBlob(mediaId: number): PosterBlob | null {
    const mem = this.posterBlobs.get(mediaId);
    if (mem) return mem;
    const missAt = this.posterMissAt.get(mediaId);
    if (missAt && Date.now() - missAt < ArchiveStore.POSTER_MISS_TTL_MS) {
      return null;
    }
    // Priority 1: Check local poster.jpg / cover.jpg inside the series folder first!
    const item = this.mediaItems.find((m) => m.id === mediaId);
    if (item && this.settings.poster_prefer_local !== 'false' && item.primary_folder_path) {
      const localFolderPoster = findLocalPosterInFolder(item.primary_folder_path);
      if (localFolderPoster) {
        const blob = { data: localFolderPoster.data, mime: localFolderPoster.mimeType };
        this.posterBlobs.set(mediaId, blob);
        this.posterMissAt.delete(mediaId);
        return blob;
      }
    }
    // Priority 2: Cached online/uploaded poster in <dataDir>/posters/
    const fromDisk = readPosterFromDisk(this.dataDir, mediaId);
    if (fromDisk) {
      const blob = { data: fromDisk.data, mime: fromDisk.mimeType };
      this.posterBlobs.set(mediaId, blob);
      this.posterMissAt.delete(mediaId);
      return blob;
    }
    this.posterMissAt.set(mediaId, Date.now());
    return null;
  }

  getIndependentDriveCards() {
    const cards = this.drives.map((d) => {
      const driveFiles = this.files.filter((f) => f.drive_id === d.id);
      const mediaIds = new Set(driveFiles.map((f) => f.media_item_id));
      const folderSet = new Set(driveFiles.map((f) => f.folder_path));
      const indexedBytes = driveFiles.reduce((acc, f) => acc + f.size_bytes, 0);
      const duplicateFiles = driveFiles.filter((f) => f.is_duplicate).length;
      const errorCount = this.errors.filter((e) => e.drive_id === d.id).length;

      let missingEpisodes = 0;
      for (const mid of mediaIds) {
        const item = this.mediaItems.find((m) => m.id === mid);
        if (!item) continue;
        const itemDriveFiles = driveFiles.filter((f) => f.media_item_id === mid);
        const analysis = analyzeEpisodesForItem(item, itemDriveFiles);
        missingEpisodes += analysis.total_missing_episodes + (analysis.chapters?.missing_chapters.length || 0);
      }

      const usedBytes = d.total_bytes > 0 ? Math.max(0, d.total_bytes - d.free_bytes) : indexedBytes;
      const totalBytes = d.total_bytes > 0 ? d.total_bytes : indexedBytes;
      const usedPct = totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 100)) : 0;
      const activeSess = this.sessions.find((s) => s.drive_id === d.id && (s.status === 'running' || s.status === 'paused'));
      const isOnline = isDirectoryAccessible(d.path);
      d.is_online = isOnline;

      return {
        id: d.id,
        slug: driveSlugFromPath(d.path, d.id),
        label: d.label,
        path: d.path,
        display_name: d.display_name,
        volume_name: d.volume_name || '',
        drive_type: d.drive_type || '',
        is_online: isOnline,
        media_hint: d.media_hint,
        is_airing: Boolean(d.is_airing),
        is_selected: d.is_selected,
        scan_status: d.scan_status,
        last_scan_at: d.last_scan_at,
        shows_count: mediaIds.size,
        files_count: driveFiles.length,
        folders_count: folderSet.size,
        total_bytes: totalBytes,
        used_bytes: usedBytes,
        free_bytes: d.free_bytes,
        indexed_bytes: indexedBytes,
        used_pct: usedPct,
        duplicate_count: duplicateFiles,
        missing_count: missingEpisodes,
        error_count: errorCount,
        paused_session_id: activeSess?.status === 'paused' ? activeSess.id : null,
      };
    });

    const totalBytesAll = cards.reduce((a, c) => a + c.total_bytes, 0);
    const usedBytesAll = cards.reduce((a, c) => a + c.used_bytes, 0);
    const freeBytesAll = cards.reduce((a, c) => a + c.free_bytes, 0);
    const allCard = {
      id: 0,
      slug: 'all',
      label: 'همه',
      path: '',
      display_name: 'جمع کل آرشیو',
      volume_name: '',
      drive_type: 'all',
      is_online: cards.some((c) => c.is_online),
      media_hint: 'all',
      is_airing: false,
      is_selected: true,
      scan_status: this.activeScan.is_running ? 'scanning' : 'idle',
      last_scan_at: cards.map((c) => c.last_scan_at).filter(Boolean).sort().reverse()[0] || null,
      shows_count: this.mediaItems.length,
      files_count: this.files.length,
      folders_count: new Set(this.files.map((f) => f.folder_path)).size,
      total_bytes: totalBytesAll,
      used_bytes: usedBytesAll,
      free_bytes: freeBytesAll,
      indexed_bytes: cards.reduce((a, c) => a + c.indexed_bytes, 0),
      used_pct: totalBytesAll > 0 ? Math.min(100, Math.round((usedBytesAll / totalBytesAll) * 100)) : 0,
      duplicate_count: cards.reduce((a, c) => a + c.duplicate_count, 0),
      missing_count: cards.reduce((a, c) => a + c.missing_count, 0),
      error_count: this.errors.length,
      paused_session_id: null,
    };

    return { all_card: allCard, drives: cards };
  }

  recomputeMediaSummary(mediaId: number): void {
    const item = this.mediaItems.find((m) => m.id === mediaId);
    if (!item) return;
    const itemFiles = this.files.filter((f) => f.media_item_id === mediaId);
    const analysis = analyzeEpisodesForItem(item, itemFiles);
    item.file_count = itemFiles.length;
    item.seasons = analysis.seasons.map((s) => s.season);
    item.qualities = analysis.qualities;
    item.has_duplicates = analysis.total_duplicate_episodes > 0;
    const missingCh = analysis.chapters ? analysis.chapters.missing_chapters.length : 0;
    item.completeness_status =
      analysis.total_missing_episodes > 0 || missingCh > 0 ? 'incomplete' : 'complete_so_far';

    const epBuckets = new Map<string, EpisodeFileRow[]>();
    for (const f of itemFiles) {
      if (f.parsed_episode !== null) {
        const key = `${mediaId}-S${f.parsed_season ?? 1}E${f.parsed_episode}`;
        if (!epBuckets.has(key)) epBuckets.set(key, []);
        epBuckets.get(key)!.push(f);
      }
    }
    for (const [key, bucket] of epBuckets) {
      const isDup = bucket.length > 1;
      for (const f of bucket) {
        f.is_duplicate = isDup;
        f.duplicate_group = isDup ? key : null;
      }
    }
  }

  recomputeDriveStats(): void {
    for (const d of this.drives) {
      const df = this.files.filter((f) => f.drive_id === d.id);
      d.total_files = df.length;
      d.total_folders = new Set(df.map((f) => f.folder_path)).size;
      d.total_media_items = new Set(df.map((f) => f.media_item_id)).size;
    }
  }

  getDashboardStats() {
    const folders = new Set(this.files.map((f) => f.folder_path));
    const totalSize = this.files.reduce((acc, f) => acc + f.size_bytes, 0);
    const scannedDrives = this.drives.filter((d) => d.scan_status === 'completed').length;
    const selectedDrives = this.drives.filter((d) => d.is_selected).length;
    const unscannedDrives = this.drives.filter((d) => d.scan_status === 'never_scanned').length;
    const latestSession = this.sessions[0] || null;
    const dupFiles = this.files.filter((f) => f.is_duplicate).length;
    const missingItems = this.mediaItems.filter((m) => m.completeness_status === 'incomplete').length;

    return {
      media_items: this.mediaItems.length,
      total_size_bytes: totalSize,
      total_files: this.files.length,
      total_folders: folders.size,
      scanned_drives: scannedDrives,
      total_drives: this.drives.length,
      selected_drives: selectedDrives,
      unscanned_drives: unscannedDrives,
      last_scan_at: latestSession?.finished_at || latestSession?.started_at || null,
      new_files_last_scan: latestSession?.new_files || 0,
      error_count: this.errors.length,
      duplicate_files: dupFiles,
      missing_episodes_items: missingItems,
      alias_count: this.aliases.length,
    };
  }

  // --- Aliases ---
  listAliasGroups(query = '') {
    const groups = new Map<
      string,
      {
        group_key: string;
        media_item_id: number | null;
        media_title_en: string;
        media_title_fa: string;
        aliases: Array<{
          id: number;
          text: string;
          normalized: string;
          language: string;
          source: string;
          is_verified: boolean;
          created_at: string;
        }>;
      }
    >();

    for (const a of this.aliases) {
      let g = groups.get(a.group_key);
      if (!g) {
        const media = a.media_item_id ? this.mediaItems.find((m) => m.id === a.media_item_id) : undefined;
        g = {
          group_key: a.group_key,
          media_item_id: a.media_item_id,
          media_title_en: media?.title_en || '',
          media_title_fa: media?.title_fa || '',
          aliases: [],
        };
        groups.set(a.group_key, g);
      }
      if (a.media_item_id && !g.media_item_id) {
        const media = this.mediaItems.find((m) => m.id === a.media_item_id);
        g.media_item_id = a.media_item_id;
        g.media_title_en = media?.title_en || '';
        g.media_title_fa = media?.title_fa || '';
      }
      g.aliases.push({
        id: a.id,
        text: a.alias_text,
        normalized: a.normalized_text,
        language: a.language,
        source: a.source,
        is_verified: a.is_verified,
        created_at: a.created_at,
      });
    }

    let out = Array.from(groups.values()).sort((a, b) => a.group_key.localeCompare(b.group_key));
    if (query.trim()) {
      const qn = normalizeForSearch(query);
      const qc = compactKey(query);
      out = out.filter(
        (g) =>
          g.aliases.some((a) => a.normalized.includes(qn) || a.normalized.replace(/\s+/g, '').includes(qc)) ||
          normalizeForSearch(g.group_key).includes(qn),
      );
    }
    return out;
  }

  findGroupKeyForText(text: string): string | null {
    const norm = normalizeForSearch(text);
    const comp = compactKey(text);
    if (!norm) return null;
    const exact = this.aliases.find((a) => a.normalized_text === norm);
    if (exact) return exact.group_key;
    const byComp = this.aliases.find((a) => a.normalized_text.replace(/\s+/g, '') === comp);
    return byComp?.group_key ?? null;
  }

  expandQueryTerms(query: string): string[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const terms: string[] = [trimmed];
    const seen = new Set<string>([trimmed.toLowerCase()]);
    const norm = normalizeForSearch(trimmed);
    const comp = compactKey(trimmed);

    const matchedGroups = new Set<string>();
    for (const a of this.aliases) {
      const aNorm = a.normalized_text;
      const aComp = aNorm.replace(/\s+/g, '');
      if (norm === aNorm || comp === aComp) {
        matchedGroups.add(a.group_key);
      } else if (comp.length >= 4 && (comp.includes(aComp) || aComp.includes(comp))) {
        const shorter = Math.min(comp.length, aComp.length);
        const longer = Math.max(comp.length, aComp.length);
        if (shorter / Math.max(longer, 1) >= 0.72) {
          matchedGroups.add(a.group_key);
        }
      }
    }

    for (const a of this.aliases) {
      if (matchedGroups.has(a.group_key)) {
        const k = a.alias_text.toLowerCase();
        if (!seen.has(k)) {
          seen.add(k);
          terms.push(a.alias_text);
        }
      }
    }
    return terms;
  }

  addAliasPair(
    primaryName: string,
    aliasName: string,
    mediaItemId: number | null = null,
    source: 'user' | 'learned' = 'user',
    logIt = true,
  ) {
    const pClean = primaryName.trim();
    const aClean = aliasName.trim();
    if (!pClean || !aClean) {
      throw new Error('هر دو نام اصلی و نام جایگزین باید وارد شوند.');
    }
    const gk =
      this.findGroupKeyForText(pClean) ||
      this.findGroupKeyForText(aClean) ||
      compactKey(pClean) ||
      compactKey(aClean);
    const now = nowIso();
    for (const txt of [pClean, aClean]) {
      const norm = normalizeForSearch(txt);
      if (!norm) continue;
      const existing = this.aliases.find((a) => a.group_key === gk && a.normalized_text === norm);
      if (existing) {
        if (mediaItemId !== null) existing.media_item_id = mediaItemId;
        existing.is_verified = true;
      } else {
        this.aliases.push({
          id: this.nextId.alias++,
          media_item_id: mediaItemId,
          group_key: gk,
          alias_text: txt,
          normalized_text: norm,
          language: detectLanguage(txt),
          source,
          is_verified: true,
          created_at: now,
        });
      }
    }
    if (mediaItemId !== null) {
      for (const a of this.aliases) {
        if (a.group_key === gk) a.media_item_id = mediaItemId;
      }
    }
    if (logIt) {
      this.logActivity(`نام جایگزین ثبت شد: ${pClean} = ${aClean}`, 'info', 'aliases');
      this.save();
    }
    return {
      group_key: gk,
      aliases: this.aliases.filter((a) => a.group_key === gk).map((a) => a.alias_text),
    };
  }

  deleteAlias(aliasId: number): void {
    const idx = this.aliases.findIndex((a) => a.id === aliasId);
    if (idx === -1) throw new Error('نام جایگزین یافت نشد.');
    const [removed] = this.aliases.splice(idx, 1);
    this.logActivity(`نام جایگزین حذف شد: ${removed.alias_text}`, 'info', 'aliases');
    this.save();
  }

  // --- Search ---
  search(q: string, opts: { mediaType?: string; driveId?: number | null; limit?: number } = {}) {
    const rawQ = q.trim();
    const limit = opts.limit ?? 50;
    const threshold = Math.max(40, Math.min(98, Number(this.settings.fuzzy_threshold || 62)));
    const scannedDrives = this.drives.filter((d) => d.scan_status === 'completed');
    const unscannedDrives = this.drives.filter((d) => d.scan_status !== 'completed');

    if (!rawQ) {
      return {
        query: '',
        expanded_terms: [],
        results: [],
        total_results: 0,
        scanned_drives_count: scannedDrives.length,
        unscanned_drives: unscannedDrives.map((d) => ({
          id: d.id,
          label: d.label,
          path: d.path,
          display_name: d.display_name,
        })),
        message: 'عبارتی برای جست‌وجو وارد کنید.',
      };
    }

    const expandedTerms = this.expandQueryTerms(rawQ);
    const ranked: Array<Record<string, unknown>> = [];

    // Pre-index files and aliases ONCE for O(F + A + M) instant search
    const filesByMedia = new Map<number, typeof this.files>();
    for (const f of this.files) {
      if (opts.driveId != null && f.drive_id !== opts.driveId) continue;
      let bucket = filesByMedia.get(f.media_item_id);
      if (!bucket) {
        bucket = [];
        filesByMedia.set(f.media_item_id, bucket);
      }
      bucket.push(f);
    }

    const aliasesByMedia = new Map<number, string[]>();
    const aliasesByGroup = new Map<string, string[]>();
    for (const a of this.aliases) {
      if (a.media_item_id != null) {
        let mb = aliasesByMedia.get(a.media_item_id);
        if (!mb) {
          mb = [];
          aliasesByMedia.set(a.media_item_id, mb);
        }
        mb.push(a.alias_text);
      }
      if (a.group_key) {
        let gb = aliasesByGroup.get(a.group_key);
        if (!gb) {
          gb = [];
          aliasesByGroup.set(a.group_key, gb);
        }
        gb.push(a.alias_text);
      }
    }

    for (const item of this.mediaItems) {
      if (opts.mediaType && item.media_type !== opts.mediaType) continue;
      const itemFiles = filesByMedia.get(item.id);
      if (!itemFiles || !itemFiles.length) continue;

      const aliasTexts = [
        ...(aliasesByMedia.get(item.id) || []),
        ...(aliasesByGroup.get(item.canonical_key) || []),
      ];

      const candidates = [
        item.title_en,
        item.title_fa,
        item.title_latin,
        ...aliasTexts,
        ...itemFiles.slice(0, 10).map((f) => f.filename),
      ].filter(Boolean);

      const seenC = new Set<string>();
      const uniqueC: string[] = [];
      for (const c of candidates) {
        const ck = compactKey(c);
        if (ck && !seenC.has(ck)) {
          seenC.add(ck);
          uniqueC.push(c);
        }
      }

      let bestScore = 0;
      let matchedVia = '';
      let matchedTerm = '';
      for (const term of expandedTerms) {
        for (const cand of uniqueC) {
          const sc = scoreCandidate(term, cand);
          if (sc > bestScore) {
            bestScore = sc;
            matchedVia = cand;
            matchedTerm = term;
          }
          if (bestScore >= 100) break;
        }
        if (bestScore >= 100) break;
      }

      if (bestScore < threshold) continue;

      const locMap = new Map<
        string,
        {
          drive_id: number;
          drive_label: string;
          folder_path: string;
          file_count: number;
          episodes: Set<number>;
          chapters: Set<number>;
          seasons: Set<number>;
          qualities: Set<string>;
          sample_files: string[];
        }
      >();
      for (const f of itemFiles) {
        const k = `${f.drive_id}|${f.folder_path}`;
        let loc = locMap.get(k);
        if (!loc) {
          loc = {
            drive_id: f.drive_id,
            drive_label: f.drive_label,
            folder_path: f.folder_path,
            file_count: 0,
            episodes: new Set(),
            chapters: new Set(),
            seasons: new Set(),
            qualities: new Set(),
            sample_files: [],
          };
          locMap.set(k, loc);
        }
        loc.file_count++;
        if (f.parsed_episode !== null) loc.episodes.add(f.parsed_episode);
        if (f.parsed_chapter !== null) loc.chapters.add(f.parsed_chapter);
        if (f.parsed_season !== null) loc.seasons.add(f.parsed_season);
        if (f.parsed_quality) loc.qualities.add(f.parsed_quality);
        if (loc.sample_files.length < 5) loc.sample_files.push(f.filename);
      }

      const locations = Array.from(locMap.values()).map((loc) => ({
        drive_id: loc.drive_id,
        drive_label: loc.drive_label,
        folder_path: loc.folder_path,
        file_count: loc.file_count,
        episode_count: loc.episodes.size || loc.chapters.size,
        seasons: Array.from(loc.seasons).sort((a, b) => a - b),
        qualities: Array.from(loc.qualities).sort(),
        sample_files: loc.sample_files,
      }));

      const epSet = new Set(itemFiles.filter((f) => f.parsed_episode !== null).map((f) => `${f.parsed_season ?? 1}-${f.parsed_episode}`));
      const chSet = new Set(itemFiles.filter((f) => f.parsed_chapter !== null).map((f) => f.parsed_chapter));

      const posterApiUrl = this.getPosterApiUrl(item.id, true);

      ranked.push({
        id: item.id,
        canonical_key: item.canonical_key,
        title_en: item.title_en,
        title_fa: item.title_fa,
        year: item.year,
        media_type: item.media_type,
        poster_path: item.poster_path,
        poster_api_url: posterApiUrl,
        file_count: itemFiles.length,
        episode_count: epSet.size || chSet.size,
        seasons: item.seasons,
        qualities: item.qualities,
        has_duplicates: item.has_duplicates,
        completeness_status: item.completeness_status,
        folder_count: locations.length,
        locations,
        score: bestScore,
        matched_term: matchedTerm,
        matched_via: matchedVia,
        aliases: Array.from(new Set(aliasTexts)).sort(),
      });
    }

    ranked.sort((a, b) => {
      const sd = Number(b.score) - Number(a.score);
      if (sd !== 0) return sd;
      return Number(b.file_count) - Number(a.file_count);
    });
    const finalResults = ranked.slice(0, limit);

    let msg: string;
    if (finalResults.length > 0) {
      msg = `${finalResults.length} اثر مرتبط با «${rawQ}» پیدا شد.`;
    } else if (scannedDrives.length === 0) {
      msg = 'هنوز هیچ درایو واقعی اسکن نشده است. لطفاً از بخش مدیریت درایوها یک درایو یا پوشه را اضافه و اسکن کنید.';
    } else {
      msg = 'این اثر در درایوهای اسکن‌شده پیدا نشد.';
      if (unscannedDrives.length > 0) {
        const labels = unscannedDrives.map((d) => d.label).join('، ');
        msg += ` (توجه: درایوهای ${labels} هنوز اسکن نشده‌اند.)`;
      }
    }

    return {
      query: rawQ,
      expanded_terms: expandedTerms,
      results: finalResults,
      total_results: finalResults.length,
      scanned_drives_count: scannedDrives.length,
      unscanned_drives: unscannedDrives.map((d) => ({
        id: d.id,
        label: d.label,
        path: d.path,
        display_name: d.display_name,
      })),
      message: msg,
    };
  }

  // --- Drives ---
  addCustomDrive(opts: {
    path: string;
    label?: string;
    display_name?: string;
    media_hint?: string;
    select?: boolean;
    notes?: string;
    total_gb?: number;
  }) {
    const rawPath = String(opts.path || '').trim();
    if (!rawPath) throw new Error('حرف یا مسیر درایو الزامی است.');

    let cleanPath = rawPath;
    if (/^[a-zA-Z]:?[\\/]?$/.test(rawPath)) {
      cleanPath = `${rawPath[0].toUpperCase()}:\\`;
    } else if (process.platform !== 'win32' && rawPath.startsWith('/')) {
      cleanPath = path.resolve(rawPath);
    }

    const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
    if (this.drives.some((d) => norm(d.path) === norm(cleanPath))) {
      throw new Error(`درایو یا مسیر «${cleanPath}» قبلاً اضافه شده است.`);
    }

    const driveLetterMatch = cleanPath.match(/^([a-zA-Z]):/);
    const derivedLabel = driveLetterMatch
      ? `${driveLetterMatch[1].toUpperCase()}:`
      : path.basename(cleanPath) || cleanPath.slice(0, 14);
    const lbl = opts.label?.trim() || derivedLabel;

    const realSpace = getFsSpaceSync(cleanPath);
    const manualGb = Number(opts.total_gb);
    const totalBytes =
      realSpace.total_bytes > 0
        ? realSpace.total_bytes
        : Number.isFinite(manualGb) && manualGb > 0
          ? Math.round(manualGb * GB)
          : 0;
    const freeBytes = realSpace.total_bytes > 0 ? realSpace.free_bytes : 0;

    const drv: DriveRecord = {
      id: this.nextId.drive++,
      path: cleanPath,
      label: lbl,
      display_name: opts.display_name?.trim() || lbl,
      media_hint: opts.media_hint || '',
      notes: opts.notes || '',
      is_custom: true,
      is_selected: opts.select !== false,
      total_bytes: totalBytes,
      free_bytes: freeBytes,
      scan_status: 'never_scanned',
      last_scan_at: null,
      total_files: 0,
      total_folders: 0,
      total_media_items: 0,
    };
    this.drives.push(drv);
    this.logActivity(`درایو جدید اضافه شد: ${drv.display_name} (${drv.path})`, 'action', 'drives');
    this.save();
    return drv;
  }

  deleteDrive(driveId: number): DriveRecord {
    const idx = this.drives.findIndex((d) => d.id === driveId);
    if (idx === -1) throw new Error('درایو مورد نظر یافت نشد.');
    const target = this.drives[idx];
    if (this.activeScan.is_running && this.activeScan.drive_id === driveId) {
      throw new Error('این درایو در حال اسکن است؛ ابتدا اسکن را لغو یا متوقف کنید.');
    }

    this.drives.splice(idx, 1);
    const affectedMedia = new Set(
      this.files.filter((f) => f.drive_id === driveId).map((f) => f.media_item_id),
    );
    this.files = this.files.filter((f) => f.drive_id !== driveId);
    this.customFolders = this.customFolders.filter((cf) => cf.drive_id !== driveId);
    this.sessions = this.sessions.filter((s) => s.drive_id !== driveId);
    this.errors = this.errors.filter((e) => e.drive_id !== driveId);

    for (const mid of affectedMedia) {
      this.recomputeMediaSummary(mid);
      const m = this.mediaItems.find((x) => x.id === mid);
      if (m && m.file_count === 0) {
        this.mediaItems = this.mediaItems.filter((x) => x.id !== mid);
      }
    }
    this.recomputeDriveStats();
    this.logActivity(`درایو «${target.display_name || target.label}» از فهرست حذف شد.`, 'action', 'drives');
    this.save();
    return target;
  }

  refreshDriveMetrics(): DriveRecord[] {
    for (const d of this.drives) {
      const online = isDirectoryAccessible(d.path);
      d.is_online = online;
      if (!online) {
        // Keep last persisted disk capacity and indexed data when a drive is disconnected
        continue;
      }
      const space = getFsSpaceSync(d.path);
      if (space.total_bytes > 0) {
        d.total_bytes = space.total_bytes;
        d.free_bytes = space.free_bytes;
      }
    }
    this.recomputeDriveStats();
    this.save();
    return this.drives;
  }

  upsertDriveFromSystem(opts: {
    path: string;
    label?: string;
    display_name?: string;
    volume_name?: string;
    drive_type?: string;
    total_bytes?: number;
    free_bytes?: number;
  }): { drive: DriveRecord; created: boolean; slug: string } {
    const rawPath = String(opts.path || '').trim();
    if (!rawPath) throw new Error('حرف یا مسیر درایو الزامی است.');

    let cleanPath = rawPath;
    if (/^[a-zA-Z]:?[\\/]?$/.test(rawPath)) {
      cleanPath = `${rawPath[0].toUpperCase()}:\\`;
    } else if (process.platform !== 'win32' && rawPath.startsWith('/')) {
      cleanPath = path.resolve(rawPath);
    }

    const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
    const existing = this.drives.find((d) => norm(d.path) === norm(cleanPath));
    const online = isDirectoryAccessible(cleanPath);

    if (existing) {
      existing.is_online = online;
      if (opts.volume_name != null && opts.volume_name.trim()) existing.volume_name = opts.volume_name.trim();
      if (opts.drive_type != null && opts.drive_type.trim()) existing.drive_type = opts.drive_type.trim();
      if (opts.display_name && (!existing.display_name || existing.display_name === existing.label)) {
        existing.display_name = opts.display_name.trim();
      }
      if (online) {
        const realTotal = Number(opts.total_bytes || 0);
        const realFree = Number(opts.free_bytes || 0);
        if (realTotal > 0) {
          existing.total_bytes = Math.round(realTotal);
          existing.free_bytes = Math.max(0, Math.round(realFree));
        } else {
          const sp = getFsSpaceSync(cleanPath);
          if (sp.total_bytes > 0) {
            existing.total_bytes = sp.total_bytes;
            existing.free_bytes = sp.free_bytes;
          }
        }
      }
      this.save();
      return { drive: existing, created: false, slug: driveSlugFromPath(existing.path, existing.id) };
    }

    const drive = this.addCustomDrive({
      path: cleanPath,
      label: opts.label,
      display_name: opts.display_name,
      select: true,
    });
    drive.is_online = online;
    if (opts.volume_name?.trim()) drive.volume_name = opts.volume_name.trim();
    if (opts.drive_type?.trim()) drive.drive_type = opts.drive_type.trim();
    const realTotal = Number(opts.total_bytes || 0);
    const realFree = Number(opts.free_bytes || 0);
    if (realTotal > 0) {
      drive.total_bytes = Math.round(realTotal);
      drive.free_bytes = Math.max(0, Math.round(realFree));
    }
    this.save();
    return { drive, created: true, slug: driveSlugFromPath(drive.path, drive.id) };
  }

  resolveDriveByKey(key: string | number): DriveRecord | null {
    const raw = String(key ?? '').trim();
    if (!raw) return null;
    if (/^\d+$/.test(raw)) {
      return this.drives.find((d) => d.id === Number(raw)) || null;
    }
    const lower = raw.toLowerCase().replace(/[\\/]+$/, '');
    const letterMatch = lower.match(/^([a-z]):?$/);
    if (letterMatch) {
      const targetLetter = `${letterMatch[1]}:`;
      return (
        this.drives.find(
          (d) => d.label.toLowerCase() === targetLetter || d.path.toLowerCase().startsWith(targetLetter),
        ) || null
      );
    }
    return (
      this.drives.find(
        (d) =>
          driveSlugFromPath(d.path, d.id).toLowerCase() === lower ||
          d.path.replace(/[\\/]+$/, '').toLowerCase() === lower ||
          d.label.replace(/:$/, '').toLowerCase() === lower,
      ) || null
    );
  }

  getDriveDetail(key: string | number) {
    const drv = this.resolveDriveByKey(key);
    if (!drv) throw new Error('درایو مورد نظر یافت نشد.');

    const allCards = this.getIndependentDriveCards();
    const card = allCards.drives.find((c) => c.id === drv.id)!;
    const driveFiles = this.files.filter((f) => f.drive_id === drv.id);

    // Folders scoped strictly to this drive
    const folderMap = new Map<
      string,
      {
        folder_path: string;
        folder_name: string;
        files_count: number;
        total_bytes: number;
        media_ids: Set<number>;
        duplicate_count: number;
      }
    >();
    for (const f of driveFiles) {
      const fp = f.folder_path || drv.path;
      let entry = folderMap.get(fp);
      if (!entry) {
        entry = {
          folder_path: fp,
          folder_name: fp.split(/[\\/]/).filter(Boolean).pop() || fp,
          files_count: 0,
          total_bytes: 0,
          media_ids: new Set<number>(),
          duplicate_count: 0,
        };
        folderMap.set(fp, entry);
      }
      entry.files_count += 1;
      entry.total_bytes += f.size_bytes;
      entry.media_ids.add(f.media_item_id);
      if (f.is_duplicate) entry.duplicate_count += 1;
    }

    const folders = Array.from(folderMap.values())
      .map((x) => ({
        folder_path: x.folder_path,
        folder_name: x.folder_name,
        files_count: x.files_count,
        total_bytes: x.total_bytes,
        media_count: x.media_ids.size,
        duplicate_count: x.duplicate_count,
        is_online: isDirectoryAccessible(x.folder_path),
      }))
      .sort((a, b) => a.folder_name.localeCompare(b.folder_name, 'en', { sensitivity: 'base' }));

    // Media items scoped strictly to files on this drive
    const mediaIds = new Set(driveFiles.map((f) => f.media_item_id));
    const items: Array<{
      id: number;
      title_en: string;
      title_fa: string;
      media_type: string;
      year: number | null;
      poster_path: string | null;
      poster_api_url: string | null;
      file_count: number;
      size_bytes: number;
      missing_count: number;
      missing_summary: string;
      duplicate_count: number;
      qualities: string[];
      folder_path: string;
      completeness_status: string;
      drive_label: string;
    }> = [];
    const missingSummary: Array<{
      media_item_id: number;
      title_en: string;
      title_fa: string;
      media_type: string;
      missing_episodes: number;
      missing_chapters: number;
      seasons: Array<{ season: number; missing_episodes: number[]; present_count: number }>;
    }> = [];

    for (const mid of mediaIds) {
      const m = this.mediaItems.find((x) => x.id === mid);
      if (!m) continue;
      const mDriveFiles = driveFiles.filter((f) => f.media_item_id === mid);
      const analysis = analyzeEpisodesForItem(m, mDriveFiles);
      const missingCh = analysis.chapters?.missing_chapters.length || 0;
      const missingTotal = analysis.total_missing_episodes + missingCh;
      const dupCount = mDriveFiles.filter((f) => f.is_duplicate).length;
      const sizeBytes = mDriveFiles.reduce((a, b) => a + b.size_bytes, 0);
      const missingSeasons = analysis.seasons
        .filter((s) => s.missing_episodes.length > 0)
        .map((s) => ({
          season: s.season,
          missing_episodes: s.missing_episodes,
          present_count: s.present_count,
        }));
      const missingText = missingSeasons.length
        ? missingSeasons.map((s) => `S${String(s.season).padStart(2, '0')}: ${s.missing_episodes.slice(0, 12).join(', ')}`).join(' | ')
        : missingCh > 0
          ? `${missingCh} فصل`
          : '';

      const posterApiUrl = this.getPosterApiUrl(m.id, true);
      items.push({
        id: m.id,
        title_en: m.title_en,
        title_fa: m.title_fa,
        media_type: m.media_type,
        year: m.year,
        poster_path: m.poster_path,
        poster_api_url: posterApiUrl,
        file_count: mDriveFiles.length,
        size_bytes: sizeBytes,
        missing_count: missingTotal,
        missing_summary: missingText,
        duplicate_count: dupCount,
        qualities: analysis.qualities,
        folder_path: mDriveFiles[0]?.folder_path || m.primary_folder_path,
        completeness_status: missingTotal > 0 ? 'incomplete' : 'complete_so_far',
        drive_label: drv.label,
      });

      if (missingTotal > 0) {
        missingSummary.push({
          media_item_id: m.id,
          title_en: m.title_en,
          title_fa: m.title_fa,
          media_type: m.media_type,
          missing_episodes: analysis.total_missing_episodes,
          missing_chapters: missingCh,
          seasons: missingSeasons,
        });
      }
    }

    items.sort((a, b) => (a.title_en || a.title_fa).localeCompare(b.title_en || b.title_fa, 'en', { sensitivity: 'base' }));

    const duplicateFiles = driveFiles
      .filter((f) => f.is_duplicate)
      .map((f) => {
        const m = this.mediaItems.find((x) => x.id === f.media_item_id);
        return {
          id: f.id,
          media_item_id: f.media_item_id,
          title: m?.title_fa || m?.title_en || '',
          filename: f.filename,
          path: f.path,
          size_bytes: f.size_bytes,
          parsed_season: f.parsed_season,
          parsed_episode: f.parsed_episode,
          parsed_quality: f.parsed_quality,
          duplicate_group: f.duplicate_group,
        };
      });

    return {
      drive: card,
      folders,
      items,
      missing_summary: missingSummary,
      duplicate_files: duplicateFiles,
      recent_errors: this.errors.filter((e) => e.drive_id === drv.id).slice(0, 100),
      sessions: this.sessions
        .filter((s) => s.drive_id === drv.id)
        .slice(0, 15)
        .map((s) => ({ ...s, pending_dirs: undefined, seen_paths: undefined })),
    };
  }

  getDriveReport(driveId: number) {
    const d = this.drives.find((x) => x.id === driveId);
    if (!d) throw new Error('درایو مورد نظر یافت نشد.');
    const driveFiles = this.files.filter((f) => f.drive_id === driveId);
    const driveSessions = this.sessions.filter((s) => s.drive_id === driveId);
    const driveErrors = this.errors.filter((e) => e.drive_id === driveId);
    const totalBytes = driveFiles.reduce((a, b) => a + b.size_bytes, 0);
    const duplicateFiles = driveFiles.filter((f) => f.is_duplicate).length;
    const extMap = new Map<string, { extension: string; count: number; total_bytes: number }>();
    for (const f of driveFiles) {
      const ext = f.extension || '(بدون پسوند)';
      const prev = extMap.get(ext) || { extension: ext, count: 0, total_bytes: 0 };
      prev.count++;
      prev.total_bytes += f.size_bytes;
      extMap.set(ext, prev);
    }
    const extensions = Array.from(extMap.values()).sort((a, b) => b.count - a.count);
    return {
      drive: d,
      total_indexed_bytes: totalBytes,
      duplicate_files: duplicateFiles,
      extensions,
      summary: {
        total_files: driveFiles.length,
        total_size_bytes: totalBytes,
        total_folders: new Set(driveFiles.map((f) => f.folder_path)).size,
        total_media_items: new Set(driveFiles.map((f) => f.media_item_id)).size,
      },
      sessions: driveSessions,
      recent_errors: driveErrors,
    };
  }

  // --- REAL Asynchronous Recursive Filesystem Scanner ---
  getScanStatus() {
    return {
      is_running: this.activeScan.is_running,
      status: this.activeScan.status,
      drive_id: this.activeScan.drive_id,
      drive_label: this.activeScan.drive_label,
      session_id: this.activeScan.session_id,
      processed_dirs: this.activeScan.processed_dirs,
      processed_files: this.activeScan.processed_files,
      new_files: this.activeScan.new_files,
      updated_files: this.activeScan.updated_files,
      deleted_files: this.activeScan.deleted_files,
      error_count: this.activeScan.error_count,
      current_dir: this.activeScan.current_dir,
      recent_sessions: this.sessions.slice(0, 20).map((s) => ({
        ...s,
        pending_dirs: undefined,
        seen_paths: undefined,
      })),
    };
  }

  async waitForActiveScan(): Promise<void> {
    if (this.activeScanPromise) {
      await this.activeScanPromise;
    }
  }

  startScan(driveIds: number[], scanType = 'incremental'): number[] {
    if (this.activeScan.is_running) {
      throw new Error('یک عملیات اسکن در حال اجرا است.');
    }
    const targetDrives = driveIds.length
      ? this.drives.filter((d) => driveIds.includes(d.id))
      : this.drives.filter((d) => d.is_selected);

    if (!targetDrives.length) {
      throw new Error('هیچ درایوی برای اسکن انتخاب نشده است.');
    }

    const [first, ...rest] = targetDrives;
    this.pendingDriveQueue = rest.map((d) => ({ driveId: d.id, scanType }));

    const sess: ScanSession = {
      id: this.nextId.session++,
      drive_id: first.id,
      drive_label: first.label,
      scan_type: scanType,
      status: 'running',
      processed_dirs: 0,
      processed_files: 0,
      new_files: 0,
      updated_files: 0,
      deleted_files: 0,
      renamed_files: 0,
      error_count: 0,
      current_dir: first.path,
      started_at: nowIso(),
      finished_at: null,
      pending_dirs: [first.path],
    };
    this.sessions.unshift(sess);
    this.activeScanPromise = this.runScanLoop(sess, first);
    return [sess.id];
  }

  resumeScan(sessionId: number): number {
    if (this.activeScan.is_running) {
      throw new Error('یک اسکن دیگر در حال اجرا است.');
    }
    const sess = this.sessions.find((s) => s.id === sessionId);
    if (!sess || sess.status !== 'paused') {
      throw new Error('جلسه اسکن متوقف‌شده یافت نشد.');
    }
    const drv = this.drives.find((d) => d.id === sess.drive_id);
    if (!drv) throw new Error('درایو مربوطه یافت نشد.');
    if (!Array.isArray(sess.pending_dirs) || sess.pending_dirs.length === 0) {
      sess.pending_dirs = [drv.path];
    }
    sess.status = 'running';
    this.activeScanPromise = this.runScanLoop(sess, drv);
    return sess.id;
  }

  private recordScanError(drv: DriveRecord, sess: ScanSession, targetPath: string, message: string): void {
    const safeMsg = redactSecrets(message, this.getSecretValues());
    this.errors.unshift({
      id: this.nextId.error++,
      drive_id: drv.id,
      drive_label: drv.label,
      path: targetPath,
      message: safeMsg,
      created_at: nowIso(),
    });
    if (this.errors.length > 500) this.errors.length = 500;
    sess.error_count += 1;
    this.activeScan.error_count = sess.error_count;
    appendAppLog(this.dataDir, 'WARN', 'scanner', `[${drv.label}] ${targetPath}: ${safeMsg}`, this.getSecretValues());
  }

  private findOrCreateMediaForFile(
    drv: DriveRecord,
    folderPath: string,
    filename: string,
    parsed: ReturnType<typeof parseMediaName>,
  ): MediaItemSummary {
    const folderBase = path.basename(folderPath);
    const parentBase = path.basename(path.dirname(folderPath));
    // If folder is named like "Season 1", "S02", "S1", use parent folder for series title
    const isSeasonSub = /^(?:season\s*\d+|s\d{1,2}|فصل\s*[\d۰-۹]+|part\s*\d+|specials?|extras?)$/i.test(folderBase);
    const titleSource = isSeasonSub && parentBase && parentBase !== path.basename(drv.path)
      ? parentBase
      : folderBase && folderBase !== path.basename(drv.path)
        ? folderBase
        : filename;

    const folderParsed = parseMediaName(titleSource, false, folderPath);
    const titleEn = (folderParsed.title_en || parsed.title_en || titleSource).trim();
    const titleFa = (folderParsed.title_fa || parsed.title_fa || '').trim();
    const mediaType = folderParsed.media_type_hint || parsed.media_type_hint || drv.media_hint || 'anime';
    const year = folderParsed.year || parsed.year || null;

    // 1. Check alias groups first (links Persian/English/Romaji names automatically!)
    const aliasGroup =
      this.findGroupKeyForText(titleEn) ||
      (titleFa ? this.findGroupKeyForText(titleFa) : null) ||
      (parsed.title_en ? this.findGroupKeyForText(parsed.title_en) : null);

    const canonicalKey = aliasGroup || compactKey(titleEn || titleFa || filename) || `media${this.nextId.media}`;

    let media = this.mediaItems.find((m) => m.canonical_key === canonicalKey);
    if (!media && aliasGroup) {
      const linkedAlias = this.aliases.find((a) => a.group_key === aliasGroup && a.media_item_id !== null);
      if (linkedAlias?.media_item_id) {
        media = this.mediaItems.find((m) => m.id === linkedAlias.media_item_id);
      }
    }

    if (media) {
      if (!media.title_fa && titleFa) media.title_fa = titleFa;
      if (!media.year && year) media.year = year;
      media.updated_at = nowIso();
      return media;
    }

    const newId = this.nextId.media++;
    media = {
      id: newId,
      canonical_key: canonicalKey,
      title_en: titleEn || titleFa || filename,
      title_fa: titleFa,
      title_latin: titleEn || filename,
      year,
      media_type: mediaType,
      poster_path: '',
      primary_folder_path: folderPath,
      primary_drive_id: drv.id,
      file_count: 0,
      seasons: [],
      qualities: [],
      has_duplicates: false,
      completeness_status: 'complete_so_far',
      user_verified: false,
      updated_at: nowIso(),
    };
    this.mediaItems.push(media);

    // Link existing builtin/user aliases matching this group
    for (const a of this.aliases) {
      if (a.group_key === canonicalKey && a.media_item_id === null) {
        a.media_item_id = newId;
      }
    }
    if (titleEn && titleFa) {
      this.addAliasPair(titleEn, titleFa, newId, 'learned', false);
    }
    return media;
  }

  private async runScanLoop(sess: ScanSession, drv: DriveRecord): Promise<void> {
    drv.scan_status = 'scanning';
    this.activeScan = {
      is_running: true,
      status: 'running',
      drive_id: drv.id,
      drive_label: drv.label,
      session_id: sess.id,
      processed_dirs: sess.processed_dirs,
      processed_files: sess.processed_files,
      new_files: sess.new_files,
      updated_files: sess.updated_files,
      deleted_files: sess.deleted_files,
      error_count: sess.error_count,
      current_dir: sess.current_dir || drv.path,
      pauseRequested: false,
      cancelRequested: false,
    };

    this.logActivity(`اسکن واقعی ${sess.scan_type === 'full' ? 'کامل' : 'افزایشی'} درایو ${drv.label} (${drv.path}) آغاز شد.`, 'action', 'scanner');

    const rootResolved = path.resolve(drv.path);
    try {
      const rootStat = await fs.promises.stat(rootResolved);
      if (!rootStat.isDirectory()) {
        throw new Error('مسیر انتخاب‌شده یک پوشه یا درایو معتبر نیست.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      drv.is_online = false;
      this.recordScanError(drv, sess, rootResolved, `درایو آفلاین است یا دسترسی به مسیر اصلی ممکن نشد (اطلاعات ذخیره‌شده پاک نشد): ${msg}`);
      sess.status = 'failed';
      sess.finished_at = nowIso();
      drv.scan_status = 'failed';
      this.activeScan.is_running = false;
      this.activeScan.status = 'failed';
      this.pendingDriveQueue = [];
      this.save();
      return;
    }

    drv.is_online = true;
    // Refresh real disk capacity when available
    const space = await getFsSpaceAsync(rootResolved);
    if (space.total_bytes > 0) {
      drv.total_bytes = space.total_bytes;
      drv.free_bytes = space.free_bytes;
    }

    const queue: string[] = Array.isArray(sess.pending_dirs) && sess.pending_dirs.length
      ? [...sess.pending_dirs]
      : [rootResolved];

    const seenPaths = new Set<string>(sess.seen_paths || []);
    const existingByPath = new Map<string, EpisodeFileRow>();
    const pathNorm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    for (const f of this.files) {
      if (f.drive_id === drv.id) {
        existingByPath.set(pathNorm(path.resolve(f.path)), f);
      }
    }

    const touchedMediaIds = new Set<number>();
    let opsSinceYield = 0;
    let opsSinceSave = 0;

    const yieldIfNeeded = async () => {
      opsSinceYield += 1;
      if (opsSinceYield >= 16) {
        opsSinceYield = 0;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };

    try {
      while (queue.length > 0) {
        if (this.activeScan.pauseRequested) {
          sess.status = 'paused';
          sess.pending_dirs = queue;
          sess.seen_paths = Array.from(seenPaths);
          drv.scan_status = 'paused';
          this.activeScan.is_running = false;
          this.activeScan.status = 'paused';
          this.pendingDriveQueue = [];
          for (const mid of touchedMediaIds) this.recomputeMediaSummary(mid);
          this.recomputeDriveStats();
          this.logActivity(`اسکن درایو ${drv.label} متوقف شد (${queue.length} پوشه باقی‌مانده برای ادامه).`, 'info', 'scanner');
          this.save();
          return;
        }
        if (this.activeScan.cancelRequested) {
          sess.status = 'cancelled';
          sess.pending_dirs = undefined;
          sess.seen_paths = undefined;
          drv.scan_status = drv.last_scan_at ? 'completed' : 'never_scanned';
          this.activeScan.is_running = false;
          this.activeScan.status = 'cancelled';
          this.pendingDriveQueue = [];
          for (const mid of touchedMediaIds) this.recomputeMediaSummary(mid);
          this.recomputeDriveStats();
          this.logActivity(`اسکن درایو ${drv.label} لغو شد.`, 'info', 'scanner');
          this.save();
          return;
        }

        const currentDir = queue.shift()!;
        sess.current_dir = currentDir;
        this.activeScan.current_dir = currentDir;

        let dirHandle: fs.Dir;
        try {
          dirHandle = await fs.promises.opendir(currentDir);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.recordScanError(drv, sess, currentDir, `خطای دسترسی به پوشه (نادیده گرفته شد): ${msg}`);
          await yieldIfNeeded();
          continue;
        }

        sess.processed_dirs += 1;
        this.activeScan.processed_dirs = sess.processed_dirs;

        try {
          for await (const dirent of dirHandle) {
            if (this.activeScan.pauseRequested || this.activeScan.cancelRequested) {
              // Put current directory back so resume re-checks remaining entries safely
              queue.unshift(currentDir);
              break;
            }

            const fullPath = path.join(currentDir, dirent.name);

            if (dirent.isDirectory()) {
              if (!SKIP_DIR_NAMES.has(dirent.name.toLowerCase())) {
                queue.push(fullPath);
              }
              await yieldIfNeeded();
              continue;
            }

            if (dirent.isSymbolicLink()) {
              await yieldIfNeeded();
              continue;
            }

            if (!dirent.isFile()) {
              await yieldIfNeeded();
              continue;
            }

            const ext = path.extname(dirent.name).toLowerCase();
            if (!INDEXABLE_MEDIA_EXTS.has(ext)) {
              await yieldIfNeeded();
              continue;
            }

            let stat: fs.Stats;
            try {
              stat = await fs.promises.stat(fullPath);
            } catch (err) {
              if (isPermissionOrSkipError(err)) {
                this.recordScanError(drv, sess, fullPath, `خواندن فایل ممکن نشد: ${err instanceof Error ? err.message : String(err)}`);
                continue;
              }
              throw err;
            }

            const normFull = pathNorm(path.resolve(fullPath));
            seenPaths.add(normFull);
            sess.processed_files += 1;
            this.activeScan.processed_files = sess.processed_files;

            const existing = existingByPath.get(normFull);
            if (existing) {
              if (existing.size_bytes !== stat.size) {
                existing.size_bytes = stat.size;
                sess.updated_files += 1;
                this.activeScan.updated_files = sess.updated_files;
                touchedMediaIds.add(existing.media_item_id);
              }
            } else {
              const parsed = parseMediaName(dirent.name, true, currentDir);
              const media = this.findOrCreateMediaForFile(drv, currentDir, dirent.name, parsed);
              const epNum = parsed.episode ?? parsed.abs_episode;
              const seasonNum = parsed.season ?? (epNum !== null ? 1 : null);

              const row: EpisodeFileRow = {
                id: this.nextId.file++,
                media_item_id: media.id,
                drive_id: drv.id,
                drive_label: drv.label,
                folder_path: currentDir,
                path: fullPath,
                filename: dirent.name,
                extension: ext,
                size_bytes: stat.size,
                parsed_season: seasonNum,
                parsed_episode: epNum,
                parsed_chapter: parsed.chapter,
                parsed_quality: parsed.quality || '',
                is_duplicate: false,
                duplicate_group: null,
              };
              this.files.push(row);
              existingByPath.set(normFull, row);
              sess.new_files += 1;
              this.activeScan.new_files = sess.new_files;
              touchedMediaIds.add(media.id);
            }

            opsSinceSave += 1;
            if (opsSinceSave >= 250) {
              opsSinceSave = 0;
              sess.pending_dirs = queue;
              for (const mid of touchedMediaIds) this.recomputeMediaSummary(mid);
              this.recomputeDriveStats();
              this.save();
            }

            await yieldIfNeeded();
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.recordScanError(drv, sess, currentDir, `خطا حین خواندن پوشه: ${msg}`);
        }
      }

      // Check for deleted files on disk when performing a full scan
      if (sess.scan_type === 'full') {
        const beforeCount = this.files.length;
        const surviving: EpisodeFileRow[] = [];
        for (const f of this.files) {
          if (f.drive_id === drv.id) {
            const k = pathNorm(path.resolve(f.path));
            if (!seenPaths.has(k)) {
              sess.deleted_files += 1;
              touchedMediaIds.add(f.media_item_id);
              continue;
            }
          }
          surviving.push(f);
        }
        if (surviving.length !== beforeCount) {
          this.files = surviving;
        }
        this.activeScan.deleted_files = sess.deleted_files;
      }

      for (const mid of touchedMediaIds) {
        this.recomputeMediaSummary(mid);
        const m = this.mediaItems.find((x) => x.id === mid);
        if (m && m.file_count === 0) {
          this.mediaItems = this.mediaItems.filter((x) => x.id !== mid);
        }
      }
      this.recomputeDriveStats();

      sess.status = 'completed';
      sess.finished_at = nowIso();
      sess.pending_dirs = undefined;
      sess.seen_paths = undefined;
      drv.scan_status = 'completed';
      drv.last_scan_at = sess.finished_at;

      this.activeScan.is_running = false;
      this.activeScan.status = 'idle';

      this.logActivity(
        `اسکن واقعی درایو ${drv.label} کامل شد: ${sess.processed_files} فایل بررسی، ${sess.new_files} جدید، ${sess.updated_files} تغییر، ${sess.deleted_files} حذف‌شده، ${sess.error_count} خطا.`,
        'action',
        'scanner',
      );
      this.save();

      // Continue with next queued selected drive if any
      const nextJob = this.pendingDriveQueue.shift();
      if (nextJob) {
        const nextDrive = this.drives.find((d) => d.id === nextJob.driveId);
        if (nextDrive) {
          const nextSess: ScanSession = {
            id: this.nextId.session++,
            drive_id: nextDrive.id,
            drive_label: nextDrive.label,
            scan_type: nextJob.scanType,
            status: 'running',
            processed_dirs: 0,
            processed_files: 0,
            new_files: 0,
            updated_files: 0,
            deleted_files: 0,
            renamed_files: 0,
            error_count: 0,
            current_dir: nextDrive.path,
            started_at: nowIso(),
            finished_at: null,
            pending_dirs: [nextDrive.path],
          };
          this.sessions.unshift(nextSess);
          await this.runScanLoop(nextSess, nextDrive);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.recordScanError(drv, sess, drv.path, `خطای غیرمنتظره اسکن: ${msg}`);
      sess.status = 'failed';
      sess.finished_at = nowIso();
      drv.scan_status = 'failed';
      this.activeScan.is_running = false;
      this.activeScan.status = 'failed';
      this.pendingDriveQueue = [];
      this.save();
    }
  }

  requestPause(): boolean {
    if (!this.activeScan.is_running) return false;
    this.activeScan.pauseRequested = true;
    return true;
  }

  requestCancel(): boolean {
    if (!this.activeScan.is_running) return false;
    this.activeScan.cancelRequested = true;
    return true;
  }

  // --- REAL Organizer (Preview -> Explicit Confirmation -> Safe Move -> Undo) ---
  previewIncomingFolder(incomingFolder: string, targetRootFolder = '') {
    const cleanInc = String(incomingFolder || '').trim();
    if (!cleanInc) {
      throw new Error('لطفاً مسیر پوشه فایل‌های جدید (Downloads) را وارد کنید.');
    }
    const incResolved = path.resolve(cleanInc);
    if (!fs.existsSync(incResolved)) {
      throw new Error(`پوشه ورودی پیدا نشد: ${cleanInc}`);
    }
    const incStat = fs.statSync(incResolved);
    if (!incStat.isDirectory()) {
      throw new Error(`مسیر ورودی یک پوشه نیست: ${cleanInc}`);
    }

    const defaultTarget = this.drives[0]?.path || path.join(path.dirname(incResolved), 'OrganizedArchive');
    const targetRoot = path.resolve(targetRootFolder.trim() || defaultTarget);

    // Collect real files (top-level + nested inside incoming folder)
    const discoveredFiles: Array<{ fullPath: string; filename: string; sizeBytes: number }> = [];
    const stack = [incResolved];
    while (stack.length > 0) {
      const cur = stack.shift()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (ent.name.includes('.smam-copy-')) continue;
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) {
          if (!SKIP_DIR_NAMES.has(ent.name.toLowerCase())) stack.push(full);
          continue;
        }
        if (!ent.isFile()) continue;
        const ext = path.extname(ent.name).toLowerCase();
        if (!INDEXABLE_MEDIA_EXTS.has(ext)) continue;
        try {
          const st = fs.statSync(full);
          discoveredFiles.push({ fullPath: full, filename: ent.name, sizeBytes: st.size });
        } catch {
          continue;
        }
      }
    }

    const items: OrganizerPlanItem[] = discoveredFiles.map(({ fullPath, filename, sizeBytes }) => {
      const parsed = parseMediaName(filename, true, path.dirname(fullPath));
      const searchQ = (parsed.title_en || parsed.title_fa || '').trim();

      if (sizeBytes === 0) {
        return {
          filename,
          source_path: fullPath,
          proposed_dest: path.join(targetRoot, 'Unsorted', filename),
          size_bytes: sizeBytes,
          action: 'needs_review',
          reason: 'حجم فایل صفر بایت است — نیاز به بررسی دستی.',
          media_item_id: null,
        };
      }

      if (!searchQ || searchQ.length < 2 || searchQ.toLowerCase().includes('unknown')) {
        return {
          filename,
          source_path: fullPath,
          proposed_dest: path.join(targetRoot, 'Unsorted', filename),
          size_bytes: sizeBytes,
          action: 'needs_review',
          reason: 'نام اثر با اطمینان کافی تشخیص داده نشد — نیاز به بررسی دستی.',
          media_item_id: null,
        };
      }

      const found = this.search(searchQ, { limit: 1 });
      if (found.results.length > 0 && Number(found.results[0].score) >= 75) {
        const hit = found.results[0] as { id: number; title_en: string; locations: Array<{ folder_path: string }> };
        const destFolder = hit.locations[0]?.folder_path || path.join(targetRoot, hit.title_en);
        const proposedDest = path.join(destFolder, filename);

        if (fs.existsSync(proposedDest)) {
          return {
            filename,
            source_path: fullPath,
            proposed_dest: proposedDest,
            size_bytes: sizeBytes,
            action: 'skip_duplicate',
            reason: 'فایل با همین نام از قبل در مقصد وجود دارد (بازنویسی مجاز نیست).',
            media_item_id: hit.id,
          };
        }

        const existingSameEp =
          parsed.episode !== null &&
          this.files.some(
            (f) =>
              f.media_item_id === hit.id &&
              (f.parsed_season ?? 1) === (parsed.season ?? 1) &&
              f.parsed_episode === parsed.episode,
          );
        if (existingSameEp) {
          return {
            filename,
            source_path: fullPath,
            proposed_dest: proposedDest,
            size_bytes: sizeBytes,
            action: 'skip_duplicate',
            reason: `قسمت S${parsed.season ?? 1}E${parsed.episode} از قبل در آرشیو موجود است.`,
            media_item_id: hit.id,
          };
        }

        const existingSameCh =
          parsed.chapter !== null &&
          this.files.some((f) => f.media_item_id === hit.id && f.parsed_chapter === parsed.chapter);
        if (existingSameCh) {
          return {
            filename,
            source_path: fullPath,
            proposed_dest: proposedDest,
            size_bytes: sizeBytes,
            action: 'skip_duplicate',
            reason: `چپتر ${parsed.chapter} از قبل در آرشیو موجود است.`,
            media_item_id: hit.id,
          };
        }

        return {
          filename,
          source_path: fullPath,
          proposed_dest: proposedDest,
          size_bytes: sizeBytes,
          action: 'move_to_existing',
          reason: `اثر «${hit.title_en}» در آرشیو پیدا شد — انتقال به پوشه موجود.`,
          media_item_id: hit.id,
        };
      }

      const folderName = formatStandardFolderName(parsed.title_en, parsed.title_fa, parsed.year);
      const bucket = parsed.media_type_hint || 'Anime';
      const proposedDest = path.join(targetRoot, bucket, folderName, filename);

      if (fs.existsSync(proposedDest)) {
        return {
          filename,
          source_path: fullPath,
          proposed_dest: proposedDest,
          size_bytes: sizeBytes,
          action: 'skip_duplicate',
          reason: 'فایل با همین نام از قبل در مقصد وجود دارد (بازنویسی مجاز نیست).',
          media_item_id: null,
        };
      }

      return {
        filename,
        source_path: fullPath,
        proposed_dest: proposedDest,
        size_bytes: sizeBytes,
        action: 'create_new_folder',
        reason: 'اثر جدید در آرشیو — ساخت پوشه استاندارد و انتقال ایمن پیشنهاد می‌شود.',
        media_item_id: null,
      };
    });

    const previewId = `prev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.lastPreview = {
      preview_id: previewId,
      incoming_folder: incResolved,
      target_root_folder: targetRoot,
      created_at: nowIso(),
      items,
    };

    const summary = {
      total: items.length,
      move_to_existing: items.filter((x) => x.action === 'move_to_existing').length,
      create_new_folder: items.filter((x) => x.action === 'create_new_folder').length,
      skip_duplicate: items.filter((x) => x.action === 'skip_duplicate').length,
      needs_review: items.filter((x) => x.action === 'needs_review').length,
    };

    return {
      preview_id: previewId,
      incoming_folder: incResolved,
      target_root_folder: targetRoot,
      summary,
      items,
    };
  }

  getOrganizerHistory() {
    return this.organizerHistory.slice(0, 50);
  }

  applyOrganizerPlan(items: OrganizerPlanItem[], userConfirmed: boolean, previewId?: string) {
    if (this.settings.read_only_mode?.toLowerCase() === 'true') {
      throw new Error('حالت فقط‌خواندنی فعال است. برای انتقال فایل ابتدا این گزینه را در تنظیمات خاموش کنید.');
    }
    if (!userConfirmed) {
      throw new Error('تأیید صریح کاربر برای اجرای انتقال الزامی است.');
    }
    if (!this.lastPreview) {
      throw new Error('ابتدا باید پیش‌نمایش پوشه ورودی را اجرا کنید.');
    }
    if (previewId && previewId !== this.lastPreview.preview_id) {
      throw new Error('پیش‌نمایش منقضی شده است؛ لطفاً دوباره پیش‌نمایش بگیرید.');
    }

    const previewSourceMap = new Map(
      this.lastPreview.items.map((p) => [path.resolve(p.source_path), p]),
    );

    const moves: OrganizerMoveRecord[] = [];
    const errors: Array<{ source_path: string; dest_path: string; message: string }> = [];
    let skipped = 0;

    for (const reqItem of items) {
      if (reqItem.action !== 'move_to_existing' && reqItem.action !== 'create_new_folder') {
        skipped++;
        continue;
      }

      const srcResolved = path.resolve(reqItem.source_path);
      const previewed = previewSourceMap.get(srcResolved);
      if (!previewed || !isPathInsideRoot(srcResolved, this.lastPreview.incoming_folder)) {
        errors.push({
          source_path: reqItem.source_path,
          dest_path: reqItem.proposed_dest,
          message: 'فایل در پیش‌نمایش تأییدشده وجود ندارد.',
        });
        continue;
      }

      // Always move to the exact server-computed destination from the preview
      const dstResolved = path.resolve(previewed.proposed_dest);
      if (fs.existsSync(dstResolved)) {
        skipped++;
        errors.push({
          source_path: srcResolved,
          dest_path: dstResolved,
          message: 'فایل مقصد از قبل وجود دارد (بازنویسی انجام نشد).',
        });
        continue;
      }

      let realSize = 0;
      try {
        const st = fs.lstatSync(srcResolved);
        if (!st.isFile()) {
          skipped++;
          continue;
        }
        realSize = st.size;
      } catch (err) {
        errors.push({
          source_path: srcResolved,
          dest_path: dstResolved,
          message: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      try {
        safeMoveFileNoOverwrite(srcResolved, dstResolved);
      } catch (err) {
        errors.push({
          source_path: srcResolved,
          dest_path: dstResolved,
          message: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      const destDir = path.dirname(dstResolved);
      const parsed = parseMediaName(previewed.filename, true, destDir);
      let mediaItemId: number;
      let createdMediaItem = false;
      let driveId: number;

      if (previewed.media_item_id && this.mediaItems.some((m) => m.id === previewed.media_item_id)) {
        const existingMedia = this.mediaItems.find((m) => m.id === previewed.media_item_id)!;
        mediaItemId = existingMedia.id;
        driveId = existingMedia.primary_drive_id || (this.drives[0]?.id ?? 0);
      } else {
        const matchingDrive = this.drives.find((d) => isPathInsideRoot(dstResolved, d.path));
        driveId = matchingDrive?.id ?? (this.drives[0]?.id ?? 0);
        const mid = this.nextId.media++;
        const newItem: MediaItemSummary = {
          id: mid,
          canonical_key: compactKey(parsed.title_en || previewed.filename) || `media${mid}`,
          title_en: parsed.title_en || previewed.filename,
          title_fa: parsed.title_fa || '',
          title_latin: parsed.title_en || previewed.filename,
          year: parsed.year,
          media_type: parsed.media_type_hint || 'anime',
          poster_path: '',
          primary_folder_path: destDir,
          primary_drive_id: driveId,
          file_count: 0,
          seasons: parsed.season ? [parsed.season] : [],
          qualities: parsed.quality ? [parsed.quality] : [],
          has_duplicates: false,
          completeness_status: 'complete_so_far',
          user_verified: false,
          updated_at: nowIso(),
        };
        this.mediaItems.push(newItem);
        mediaItemId = mid;
        createdMediaItem = true;
      }

      const driveLabel = this.drives.find((d) => d.id === driveId)?.label || path.parse(dstResolved).root || 'LOCAL';
      const fileId = this.nextId.file++;
      this.files.push({
        id: fileId,
        media_item_id: mediaItemId,
        drive_id: driveId,
        drive_label: driveLabel,
        folder_path: destDir,
        path: dstResolved,
        filename: previewed.filename,
        extension: path.extname(previewed.filename).toLowerCase(),
        size_bytes: realSize,
        parsed_season: parsed.season,
        parsed_episode: parsed.episode ?? parsed.abs_episode,
        parsed_chapter: parsed.chapter,
        parsed_quality: parsed.quality || '',
        is_duplicate: false,
        duplicate_group: null,
      });
      this.recomputeMediaSummary(mediaItemId);

      moves.push({
        from: srcResolved,
        to: dstResolved,
        filename: previewed.filename,
        size_bytes: realSize,
        media_item_id: mediaItemId,
        created_media_item: createdMediaItem,
        file_id: fileId,
        drive_id: driveId,
      });
    }

    let batchId: string | null = null;
    if (moves.length > 0) {
      batchId = `batch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      this.organizerHistory.unshift({
        batch_id: batchId,
        created_at: nowIso(),
        incoming_folder: this.lastPreview.incoming_folder,
        target_root_folder: this.lastPreview.target_root_folder,
        moves,
        undone_at: null,
      });
      if (this.organizerHistory.length > 100) this.organizerHistory.length = 100;
    }

    this.lastPreview = null;
    this.recomputeDriveStats();
    this.logActivity(
      `مرتب‌سازی واقعی اجرا شد: ${moves.length} فایل منتقل شد (${skipped} رد شد، ${errors.length} خطا).`,
      errors.length > 0 && moves.length === 0 ? 'error' : 'action',
      'organizer',
    );
    this.save();

    return {
      batch_id: batchId,
      moved_count: moves.length,
      skipped_count: skipped,
      error_count: errors.length,
      errors,
      moves,
    };
  }

  undoOrganizerBatch(batchId?: string) {
    const batch = batchId
      ? this.organizerHistory.find((b) => b.batch_id === batchId)
      : this.organizerHistory.find((b) => !b.undone_at);

    if (!batch) {
      throw new Error('هیچ عملیات انتقالی برای برگرداندن (Undo) پیدا نشد.');
    }
    if (batch.undone_at) {
      throw new Error('این عملیات قبلاً برگردانده شده است.');
    }

    let restored = 0;
    let skipped = 0;
    const errors: Array<{ from: string; to: string; message: string }> = [];
    const affectedMedia = new Set<number>();

    for (const move of [...batch.moves].reverse()) {
      if (!fs.existsSync(move.to)) {
        skipped++;
        errors.push({ from: move.to, to: move.from, message: 'فایل در مقصد فعلی پیدا نشد.' });
        continue;
      }
      if (fs.existsSync(move.from)) {
        skipped++;
        errors.push({ from: move.to, to: move.from, message: 'فایلی در مسیر قبلی وجود دارد (بازنویسی انجام نشد).' });
        continue;
      }
      try {
        safeMoveFileNoOverwrite(move.to, move.from);
        this.files = this.files.filter((f) => f.id !== move.file_id);
        affectedMedia.add(move.media_item_id);
        restored++;
      } catch (err) {
        errors.push({
          from: move.to,
          to: move.from,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    for (const mid of affectedMedia) {
      this.recomputeMediaSummary(mid);
      const m = this.mediaItems.find((x) => x.id === mid);
      if (m && m.file_count === 0) {
        this.mediaItems = this.mediaItems.filter((x) => x.id !== mid);
      }
    }

    if (restored > 0 && skipped === 0 && errors.length === 0) {
      batch.undone_at = nowIso();
    } else if (restored > 0) {
      batch.undone_at = nowIso();
    }

    this.recomputeDriveStats();
    this.logActivity(
      `برگرداندن (Undo) انتقال انجام شد: ${restored} فایل به مسیر اصلی بازگشت (${skipped} رد شد، ${errors.length} خطا).`,
      'action',
      'organizer',
    );
    this.save();

    return {
      batch_id: batch.batch_id,
      restored_count: restored,
      skipped_count: skipped,
      error_count: errors.length,
      errors,
    };
  }

  // --- Telegram Module (Config & channel management only; MTProto not bundled in Node app) ---
  getTelegramStatus() {
    const hash = this.telegramConfig.api_hash;
    const maskedHash = hash ? `••••••${hash.slice(-4)}` : '';
    const encMode = getVaultEncryptionMode(this.dataDir);
    return {
      phase: 'telethon_bridge',
      encryption_mode: encMode,
      telethon_installed: false,
      live_search_available: false,
      saved_messages_mode: 'read_only',
      api_id_configured: Boolean(this.telegramConfig.api_id),
      api_id_value: this.telegramConfig.api_id ? `${this.telegramConfig.api_id.slice(0, 2)}••••` : '',
      api_hash_configured: Boolean(hash),
      api_hash_masked: maskedHash,
      proxy: this.telegramConfig.proxy,
      channels: this.telegramConfig.channels,
      updated_at: this.telegramConfig.updated_at,
      sources: this.telegramSources,
      message:
        'اطلاعات حساب تلگرام در خزانهٔ محلی رمزگذاری‌شده (AES-256-GCM / DPAPI) نگهداری می‌شود و هرگز در لاگ، GitHub یا فایل backup قرار نمی‌گیرد.',
    };
  }

  saveTelegramConfig(opts: { api_id?: string; api_hash?: string; proxy?: string; phone?: string }) {
    const apiId = String(opts.api_id ?? '').trim();
    const apiHash = String(opts.api_hash ?? '').trim();
    const proxy = String(opts.proxy ?? '').trim();

    if (apiId && !/^\d{4,15}$/.test(apiId)) {
      throw new Error('مقدار api_id باید فقط شامل عدد باشد (از my.telegram.org بگیرید).');
    }
    if (apiHash && !/^[a-fA-F0-9]{16,64}$/.test(apiHash)) {
      throw new Error('فرمت api_hash معتبر نیست (باید رشته هگز ۱۶ تا ۶۴ کاراکتری باشد).');
    }
    if (proxy && !/^(?:socks5:\/\/|socks4:\/\/|https?:\/\/)?[A-Za-z0-9._-]+:\d{2,5}$/i.test(proxy)) {
      throw new Error('فرمت پراکسی باید مانند 127.0.0.1:1080 یا socks5://127.0.0.1:1080 باشد.');
    }

    if (apiId) this.telegramConfig.api_id = apiId;
    if (apiHash) this.telegramConfig.api_hash = apiHash;
    this.telegramConfig.proxy = proxy;
    const savedVault = saveTelegramVault(this.dataDir, {
      api_id: this.telegramConfig.api_id,
      api_hash: this.telegramConfig.api_hash,
      proxy: this.telegramConfig.proxy,
      phone: String(opts.phone || ''),
    });
    this.telegramConfig.updated_at = savedVault.updated_at;
    this.logActivity(`اطلاعات تلگرام با رمزگذاری (${savedVault.encryption_mode}) ذخیره شد.`, 'action', 'telegram');
    this.save();
    return this.getTelegramStatus();
  }

  clearTelegramConfig() {
    this.telegramConfig.api_id = '';
    this.telegramConfig.api_hash = '';
    this.telegramConfig.proxy = '';
    this.telegramConfig.updated_at = nowIso();
    clearTelegramVault(this.dataDir);
    this.logActivity('خزانهٔ رمزگذاری‌شده و اطلاعات اتصال تلگرام پاک شد.', 'info', 'telegram');
    this.save();
    return this.getTelegramStatus();
  }

  importTelegramChannels(rawText: string) {
    const found = extractTelegramHandles(rawText);
    if (!found.length) throw new Error('هیچ لینک یا آیدی کانال معتبری پیدا نشد.');
    const existingLower = new Set(this.telegramConfig.channels.map((c) => c.toLowerCase()));
    let added = 0;
    for (const h of found) {
      if (!existingLower.has(h.toLowerCase())) {
        this.telegramConfig.channels.push(h);
        existingLower.add(h.toLowerCase());
        added++;
      }
    }
    this.logActivity(`${added} کانال جدید به فهرست تلگرام اضافه شد.`, 'action', 'telegram');
    this.save();
    return { added, total: this.telegramConfig.channels.length, channels: this.telegramConfig.channels };
  }

  removeTelegramChannel(channel: string) {
    const target = channel.replace(/^@/, '').toLowerCase();
    this.telegramConfig.channels = this.telegramConfig.channels.filter((c) => c.toLowerCase() !== target);
    this.save();
    return { channels: this.telegramConfig.channels };
  }

  oneClickAutoScan(query: string) {
    const cleanQ = query.trim();
    if (!cleanQ) throw new Error('لطفاً نام اثر یا درایو را وارد کنید.');

    const lowerQ = cleanQ.toLowerCase();
    const matchedDrive = this.drives.find(
      (d) =>
        d.label.toLowerCase() === lowerQ ||
        d.label.toLowerCase().replace(':', '') === lowerQ.replace(/[\\/:]/g, '') ||
        d.path.toLowerCase().startsWith(lowerQ) ||
        d.display_name.toLowerCase().includes(lowerQ),
    );

    let scanStarted = false;
    let scanError: string | null = null;
    if (matchedDrive) {
      matchedDrive.is_selected = true;
      if (fs.existsSync(matchedDrive.path)) {
        try {
          if (!this.activeScan.is_running) {
            this.startScan([matchedDrive.id], 'incremental');
            scanStarted = true;
          }
        } catch (err) {
          scanError = err instanceof Error ? err.message : String(err);
        }
      } else {
        scanError = `مسیر درایو ${matchedDrive.path} روی این سیستم در دسترس نیست.`;
      }
    }

    const searchRes = matchedDrive
      ? (() => {
          const driveMediaIds = new Set(this.files.filter((f) => f.drive_id === matchedDrive.id).map((f) => f.media_item_id));
          const items = this.mediaItems
            .filter((m) => driveMediaIds.has(m.id))
            .map((m) => {
              const df = this.files.filter((f) => f.media_item_id === m.id && f.drive_id === matchedDrive.id);
              const folders = Array.from(new Set(df.map((f) => f.folder_path)));
              return {
                id: m.id,
                canonical_key: m.canonical_key,
                title_en: m.title_en,
                title_fa: m.title_fa,
                year: m.year,
                media_type: m.media_type,
                file_count: df.length,
                completeness_status: m.completeness_status,
                has_duplicates: m.has_duplicates,
                score: 100,
                matched_term: matchedDrive.label,
                matched_via: matchedDrive.path,
                locations: folders.map((fp) => ({
                  drive_id: matchedDrive.id,
                  drive_label: matchedDrive.label,
                  folder_path: fp,
                  file_count: df.filter((x) => x.folder_path === fp).length,
                })),
              };
            });
          return {
            query: cleanQ,
            expanded_terms: [matchedDrive.label, matchedDrive.path],
            results: items,
            total_results: items.length,
            scanned_drives_count: this.drives.filter((d) => d.scan_status === 'completed').length,
            unscanned_drives: [],
            message: scanError
              ? scanError
              : scanStarted
                ? `اسکن واقعی درایو ${matchedDrive.label} آغاز شد (${items.length} اثر فعلی در ایندکس).`
                : `${items.length} اثر ایندکس‌شده در درایو ${matchedDrive.label} موجود است.`,
          };
        })()
      : this.search(cleanQ, { driveId: null });

    const episodeSummaries = (searchRes.results as Array<{ id: number; title_en: string; title_fa: string }>)
      .slice(0, 8)
      .map((r) => {
        const item = this.mediaItems.find((m) => m.id === r.id);
        if (!item) return null;
        const itemFiles = this.files.filter((f) => f.media_item_id === item.id);
        const ep = analyzeEpisodesForItem(item, itemFiles);
        return {
          id: item.id,
          title: item.title_en || item.title_fa,
          missing_episodes: ep.total_missing_episodes,
          duplicate_episodes: ep.total_duplicate_episodes,
          missing_chapters: ep.chapters ? ep.chapters.missing_chapters.length : 0,
        };
      })
      .filter(Boolean);

    if (!matchedDrive) {
      this.logActivity(`جست‌وجو برای «${cleanQ}» انجام شد (${searchRes.total_results} نتیجه).`, 'action', 'search');
      this.save();
    }

    return {
      query: cleanQ,
      matched_drive: matchedDrive ? { id: matchedDrive.id, label: matchedDrive.label, path: matchedDrive.path } : null,
      scan_started: scanStarted,
      scan_error: scanError,
      search: searchRes,
      episode_summaries: episodeSummaries,
    };
  }

  addTelegramSource(opts: {
    title: string;
    source_type: string;
    identifier: string;
    media_type?: string;
    preferred_quality?: string;
    fallback_quality?: string;
    notes?: string;
  }) {
    if (!['saved_messages', 'channel', 'website'].includes(opts.source_type)) {
      throw new Error('نوع منبع نامعتبر است.');
    }
    if (!opts.title.trim() || !opts.identifier.trim()) {
      throw new Error('عنوان و آیدی منبع الزامی است.');
    }
    const src: TelegramSource = {
      id: this.nextId.telegram++,
      title: opts.title.trim(),
      source_type: opts.source_type as 'saved_messages' | 'channel' | 'website',
      identifier: opts.identifier.trim(),
      media_type: opts.media_type || 'anime',
      preferred_quality: opts.preferred_quality || '1080p',
      fallback_quality: opts.fallback_quality || '720p',
      is_enabled: 0,
      read_only: 1,
      notes: opts.notes?.trim() || '',
      created_at: nowIso(),
    };
    this.telegramSources.unshift(src);
    this.logActivity(`منبع تلگرام/وب‌سایت ثبت شد: ${src.title}`, 'action', 'telegram');
    this.save();
    return src;
  }

  removeTelegramSource(id: number): void {
    this.telegramSources = this.telegramSources.filter((s) => s.id !== id);
    this.save();
  }

  getAnalyticsBreakdown() {
    const typeCounts = new Map<string, { media_type: string; items: number; files: number; bytes: number }>();
    for (const item of this.mediaItems) {
      const entry = typeCounts.get(item.media_type) || {
        media_type: item.media_type,
        items: 0,
        files: 0,
        bytes: 0,
      };
      entry.items += 1;
      entry.files += item.file_count;
      const itemBytes = this.files
        .filter((f) => f.media_item_id === item.id)
        .reduce((acc, f) => acc + f.size_bytes, 0);
      entry.bytes += itemBytes;
      typeCounts.set(item.media_type, entry);
    }

    const totalItems = Math.max(1, this.mediaItems.length);
    const by_type = Array.from(typeCounts.values())
      .map((x) => ({
        ...x,
        percent: Math.round((x.items / totalItems) * 100),
      }))
      .sort((a, b) => b.items - a.items);

    const drive_storage = this.drives.map((d) => {
      const used = d.total_bytes > 0 ? Math.max(0, d.total_bytes - d.free_bytes) : 0;
      const used_percent = d.total_bytes > 0 ? Math.min(100, Math.round((used / d.total_bytes) * 100)) : 0;
      return {
        id: d.id,
        label: d.label,
        display_name: d.display_name,
        total_bytes: d.total_bytes,
        free_bytes: d.free_bytes,
        used_bytes: used,
        used_percent,
      };
    });

    return { by_type, drive_storage };
  }

  exportArchiveBackup() {
    const safeSettings = { ...this.settings };
    if (safeSettings.tmdb_api_key) safeSettings.tmdb_api_key = '[REDACTED]';

    const missing_episodes = this.mediaItems
      .map((item) => analyzeEpisodesForItem(item, this.files.filter((f) => f.media_item_id === item.id)))
      .filter((r) => r.total_missing_episodes > 0 || (r.chapters && r.chapters.missing_chapters.length > 0));

    return {
      exported_at: nowIso(),
      app: 'Smart Media Archive Manager',
      version: '1.1.0',
      drives: this.drives,
      media_items: this.mediaItems,
      files: this.files,
      files_count: this.files.length,
      aliases: this.aliases,
      telegram_channels: this.telegramConfig.channels,
      missing_episodes,
      organizer_history: this.organizerHistory,
      custom_folders: this.customFolders,
      settings: safeSettings,
    };
  }

  /** Safe full restore from backup JSON (never overwrites Telegram secrets or redacted keys). */
  restoreArchiveBackup(payload: Record<string, unknown>) {
    if (!payload || typeof payload !== 'object') {
      throw new Error('فایل پشتیبان نامعتبر است.');
    }
    if (Array.isArray(payload.drives)) {
      this.drives = payload.drives as DriveRecord[];
    }
    if (Array.isArray(payload.media_items)) {
      this.mediaItems = payload.media_items as MediaItemSummary[];
    }
    if (Array.isArray(payload.files)) {
      this.files = payload.files as EpisodeFileRow[];
    }
    if (Array.isArray(payload.aliases)) {
      this.aliases = payload.aliases as AliasRecord[];
    }
    if (Array.isArray(payload.telegram_channels)) {
      this.telegramConfig.channels = payload.telegram_channels.filter((x): x is string => typeof x === 'string');
    }
    if (Array.isArray(payload.organizer_history)) {
      this.organizerHistory = payload.organizer_history as OrganizerBatch[];
    }
    if (Array.isArray(payload.custom_folders)) {
      this.customFolders = payload.custom_folders as CustomFolderRecord[];
    }
    if (payload.settings && typeof payload.settings === 'object') {
      const incoming = payload.settings as Record<string, string>;
      for (const [k, v] of Object.entries(incoming)) {
        if (k === 'tmdb_api_key' && (v === '[REDACTED]' || v === '***')) continue;
        if (typeof v === 'string') this.settings[k] = v;
      }
    }
    const maxId = (arr: Array<{ id?: number }>) => arr.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);
    this.nextId = {
      drive: Math.max(this.nextId.drive, maxId(this.drives) + 1),
      media: Math.max(this.nextId.media, maxId(this.mediaItems) + 1),
      file: Math.max(this.nextId.file, maxId(this.files) + 1),
      alias: Math.max(this.nextId.alias, maxId(this.aliases) + 1),
      session: this.nextId.session,
      log: this.nextId.log,
      error: this.nextId.error,
      telegram: this.nextId.telegram,
    };
    this.ensureBuiltinAliasesPresent();
    this.logActivity('پشتیبان آرشیو با موفقیت بازیابی شد (کلیدهای تلگرام دست‌نخورده ماندند).', 'action', 'backup');
    this.save();
    return {
      ok: true,
      drives: this.drives.length,
      media_items: this.mediaItems.length,
      files: this.files.length,
      aliases: this.aliases.length,
    };
  }

  importAliasesBulk(rawText: string) {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    let added = 0;
    for (const line of lines) {
      const parts = line.split(/\s*(?:=|\||->|—)\s*/);
      if (parts.length < 2) continue;
      const primary = parts[0].trim();
      for (let i = 1; i < parts.length; i++) {
        const alias = parts[i].trim();
        if (!primary || !alias) continue;
        try {
          this.addAliasPair(primary, alias, null, 'user', false);
          added += 1;
        } catch {
          // skip invalid pair
        }
      }
    }
    if (added > 0) {
      this.logActivity(`${added} نام جایگزین به‌صورت گروهی وارد شد.`, 'action', 'aliases');
      this.save();
    }
    return { added };
  }

  // --- Folders & Multi-Folder Episode Alignment ---
  private normFolderPath(p: string): string {
    return p.trim().replace(/[\\/]+$/, '').toLowerCase();
  }

  listFolders() {
    type FolderBucket = {
      folder_path: string;
      drive_id: number;
      drive_label: string;
      is_custom: boolean;
      notes: string;
      media_ids: Set<number>;
      seasons: Set<number>;
      episodes: number[];
      chapters: number[];
      qualities: Set<string>;
      file_count: number;
      total_bytes: number;
    };

    const map = new Map<string, FolderBucket>();

    for (const cf of this.customFolders) {
      const k = this.normFolderPath(cf.folder_path);
      if (!k) continue;
      map.set(k, {
        folder_path: cf.folder_path,
        drive_id: cf.drive_id,
        drive_label: cf.drive_label,
        is_custom: true,
        notes: cf.notes || '',
        media_ids: new Set(cf.media_item_id ? [cf.media_item_id] : []),
        seasons: new Set(),
        episodes: [],
        chapters: [],
        qualities: new Set(),
        file_count: 0,
        total_bytes: 0,
      });
    }

    for (const f of this.files) {
      const k = this.normFolderPath(f.folder_path);
      if (!k) continue;
      let b = map.get(k);
      if (!b) {
        b = {
          folder_path: f.folder_path.replace(/[\\/]+$/, ''),
          drive_id: f.drive_id,
          drive_label: f.drive_label,
          is_custom: false,
          notes: '',
          media_ids: new Set(),
          seasons: new Set(),
          episodes: [],
          chapters: [],
          qualities: new Set(),
          file_count: 0,
          total_bytes: 0,
        };
        map.set(k, b);
      }
      b.file_count += 1;
      b.total_bytes += f.size_bytes;
      b.media_ids.add(f.media_item_id);
      if (f.parsed_season !== null) b.seasons.add(f.parsed_season);
      if (f.parsed_episode !== null) b.episodes.push(f.parsed_episode);
      if (f.parsed_chapter !== null) b.chapters.push(Math.floor(f.parsed_chapter));
      if (f.parsed_quality) b.qualities.add(f.parsed_quality);
    }

    return Array.from(map.values())
      .map((b) => {
        const mediaTitles = Array.from(b.media_ids)
          .map((id) => this.mediaItems.find((m) => m.id === id))
          .filter((m): m is MediaItemSummary => Boolean(m))
          .map((m) => ({
            id: m.id,
            title_en: m.title_en,
            title_fa: m.title_fa,
            media_type: m.media_type,
          }));
        return {
          folder_path: b.folder_path,
          drive_id: b.drive_id,
          drive_label: b.drive_label,
          is_custom: b.is_custom,
          notes: b.notes,
          file_count: b.file_count,
          total_bytes: b.total_bytes,
          media_ids: Array.from(b.media_ids),
          media_titles: mediaTitles,
          seasons: Array.from(b.seasons).sort((a, b2) => a - b2),
          episode_ranges: compressRanges(b.episodes),
          chapter_ranges: compressRanges(b.chapters),
          qualities: Array.from(b.qualities).sort(),
        };
      })
      .sort((a, b) => a.folder_path.localeCompare(b.folder_path));
  }

  addCustomFolder(opts: {
    folder_path: string;
    drive_id?: number | null;
    attach_media_id?: number | null;
    title_en?: string;
    title_fa?: string;
    media_type?: string;
    year?: number | null;
    season?: number | null;
    episode_from?: number | null;
    episode_to?: number | null;
    quality?: string;
    notes?: string;
  }) {
    const cleanPath = String(opts.folder_path || '').trim().replace(/[\\/]+$/, '');
    if (!cleanPath) {
      throw new Error('مسیر پوشه الزامی است.');
    }
    const key = this.normFolderPath(cleanPath);
    if (this.listFolders().some((f) => this.normFolderPath(f.folder_path) === key)) {
      throw new Error(`پوشه «${cleanPath}» قبلاً در آرشیو ثبت شده است.`);
    }

    const drive = this.resolveOrCreateDriveForPath(cleanPath, opts.drive_id);

    let mediaItem: MediaItemSummary | undefined;
    if (opts.attach_media_id) {
      mediaItem = this.mediaItems.find((m) => m.id === Number(opts.attach_media_id));
      if (!mediaItem) {
        throw new Error('اثر انتخاب‌شده برای اتصال پوشه یافت نشد.');
      }
    } else {
      const baseName = cleanPath.split(/[\\/]/).filter(Boolean).pop() || cleanPath;
      const parsed = parseMediaName(baseName, false, cleanPath);
      const tEn = String(opts.title_en || '').trim() || parsed.title_en || baseName;
      const tFa = String(opts.title_fa || '').trim() || parsed.title_fa || '';
      const mType = String(opts.media_type || '').trim() || parsed.media_type_hint || 'anime';
      const yr = opts.year ? Number(opts.year) : parsed.year;
      const newId = this.nextId.media++;
      mediaItem = {
        id: newId,
        canonical_key: compactKey(tEn || tFa || baseName) || `media${newId}`,
        title_en: tEn,
        title_fa: tFa,
        title_latin: tEn,
        year: yr,
        media_type: mType,
        poster_path: '',
        primary_folder_path: cleanPath,
        primary_drive_id: drive.id,
        file_count: 0,
        seasons: [],
        qualities: [],
        has_duplicates: false,
        completeness_status: 'complete_so_far',
        user_verified: true,
        updated_at: nowIso(),
      };
      this.mediaItems.push(mediaItem);
      if (tEn && tFa) {
        this.addAliasPair(tEn, tFa, newId, 'user', false);
      }
    }

    const customRec: CustomFolderRecord = {
      folder_path: cleanPath,
      drive_id: drive.id,
      drive_label: drive.label,
      media_item_id: mediaItem.id,
      media_type: mediaItem.media_type,
      notes: String(opts.notes || '').trim(),
      created_at: nowIso(),
    };
    this.customFolders.push(customRec);

    // Index REAL files if the folder exists on disk (never fabricate synthetic .mkv rows!)
    let filesAdded = 0;
    if (fs.existsSync(cleanPath)) {
      try {
        const st = fs.statSync(cleanPath);
        if (st.isDirectory()) {
          const entries = fs.readdirSync(cleanPath, { withFileTypes: true });
          const forcedSeason = opts.season && Number(opts.season) > 0 ? Number(opts.season) : null;
          for (const ent of entries) {
            if (!ent.isFile()) continue;
            const ext = path.extname(ent.name).toLowerCase();
            if (!INDEXABLE_MEDIA_EXTS.has(ext)) continue;
            const fullPath = path.join(cleanPath, ent.name);
            const fStat = fs.statSync(fullPath);
            const parsed = parseMediaName(ent.name, true, cleanPath);
            const epNum = parsed.episode ?? parsed.abs_episode;
            this.files.push({
              id: this.nextId.file++,
              media_item_id: mediaItem.id,
              drive_id: drive.id,
              drive_label: drive.label,
              folder_path: cleanPath,
              path: fullPath,
              filename: ent.name,
              extension: ext,
              size_bytes: fStat.size,
              parsed_season: forcedSeason ?? parsed.season ?? (epNum !== null ? 1 : null),
              parsed_episode: epNum,
              parsed_chapter: parsed.chapter,
              parsed_quality: parsed.quality || String(opts.quality || ''),
              is_duplicate: false,
              duplicate_group: null,
            });
            filesAdded += 1;
          }
          drive.scan_status = 'completed';
          drive.last_scan_at = nowIso();
        }
      } catch (err) {
        this.logActivity(`خواندن پوشه ${cleanPath} با خطا مواجه شد: ${err instanceof Error ? err.message : String(err)}`, 'error', 'folders');
      }
    }

    this.recomputeMediaSummary(mediaItem.id);
    this.recomputeDriveStats();
    this.logActivity(
      `پوشه ثبت شد: ${cleanPath} (${mediaItem.title_en || mediaItem.title_fa} · ${filesAdded} فایل واقعی ایندکس شد)`,
      'action',
      'folders',
    );
    this.save();

    const folderInfo = this.listFolders().find((f) => this.normFolderPath(f.folder_path) === key);
    return { folder: folderInfo, media_item: mediaItem, files_added: filesAdded };
  }

  deleteFolder(folderPath: string) {
    const key = this.normFolderPath(folderPath);
    if (!key) throw new Error('مسیر پوشه نامعتبر است.');

    const existing = this.listFolders().find((f) => this.normFolderPath(f.folder_path) === key);
    if (!existing) throw new Error('پوشه مورد نظر یافت نشد.');

    this.customFolders = this.customFolders.filter((cf) => this.normFolderPath(cf.folder_path) !== key);
    const affectedMediaIds = new Set(
      this.files.filter((f) => this.normFolderPath(f.folder_path) === key).map((f) => f.media_item_id),
    );
    const removedFilesCount = this.files.filter((f) => this.normFolderPath(f.folder_path) === key).length;
    this.files = this.files.filter((f) => this.normFolderPath(f.folder_path) !== key);

    for (const mid of affectedMediaIds) {
      this.recomputeMediaSummary(mid);
      const m = this.mediaItems.find((x) => x.id === mid);
      if (m && m.file_count === 0) {
        this.mediaItems = this.mediaItems.filter((x) => x.id !== mid);
      }
    }
    this.recomputeDriveStats();
    this.logActivity(`پوشه از آرشیو حذف شد: ${existing.folder_path} (${removedFilesCount} فایل از ایندکس)`, 'action', 'folders');
    this.save();
    return { removed_folder: existing.folder_path, removed_files: removedFilesCount };
  }

  private buildFolderLinkPlan(opts: {
    folder_paths: string[];
    target_media_id?: number | null;
    unified_title_en?: string;
    unified_title_fa?: string;
    media_type?: string;
    mode?: 'keep' | 'auto_sequence' | 'custom';
    rules?: FolderLinkRule[];
  }) {
    const rawPaths = Array.isArray(opts.folder_paths) ? opts.folder_paths.map((p) => String(p).trim()).filter(Boolean) : [];
    const seenKeys = new Set<string>();
    const orderedKeys: string[] = [];
    const keyToPath = new Map<string, string>();
    const allFolders = this.listFolders();

    for (const p of rawPaths) {
      const k = this.normFolderPath(p);
      const matched = allFolders.find((f) => this.normFolderPath(f.folder_path) === k);
      if (!matched) {
        throw new Error(`پوشه «${p}» در آرشیو یافت نشد.`);
      }
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        orderedKeys.push(k);
        keyToPath.set(k, matched.folder_path);
      }
    }

    if (orderedKeys.length < 2) {
      throw new Error('برای وصل کردن و تنظیم قسمت‌ها حداقل ۲ پوشه را انتخاب کنید.');
    }

    const mode = opts.mode || 'keep';
    const customRulesMap = new Map<string, FolderLinkRule>();
    for (const r of opts.rules || []) {
      customRulesMap.set(this.normFolderPath(r.folder_path), r);
    }

    const selectedFiles = this.files.filter((f) => seenKeys.has(this.normFolderPath(f.folder_path)));
    const sourceMediaIds = new Set<number>();
    for (const k of orderedKeys) {
      const cf = this.customFolders.find((x) => this.normFolderPath(x.folder_path) === k);
      if (cf?.media_item_id) sourceMediaIds.add(cf.media_item_id);
    }
    for (const f of selectedFiles) sourceMediaIds.add(f.media_item_id);

    let baseMedia: MediaItemSummary | undefined = opts.target_media_id
      ? this.mediaItems.find((m) => m.id === Number(opts.target_media_id))
      : undefined;
    if (!baseMedia) {
      const candidates = Array.from(sourceMediaIds)
        .map((id) => this.mediaItems.find((m) => m.id === id))
        .filter((m): m is MediaItemSummary => Boolean(m))
        .sort((a, b) => b.file_count - a.file_count);
      baseMedia = candidates[0];
    }

    const titleEn = String(opts.unified_title_en || '').trim() || baseMedia?.title_en || 'Unified Media';
    const titleFa = String(opts.unified_title_fa || '').trim() || baseMedia?.title_fa || '';
    const mediaType = String(opts.media_type || '').trim() || baseMedia?.media_type || 'anime';

    let runningMaxEp = 0;
    const folderAdjustments: Array<{
      folder_path: string;
      file_count: number;
      target_season: number | null;
      episode_offset: number;
      before_ranges: string[];
      after_ranges: string[];
    }> = [];

    const ruleByKey = new Map<string, { target_season: number | null; episode_offset: number }>();

    for (let idx = 0; idx < orderedKeys.length; idx++) {
      const k = orderedKeys[idx];
      const fPath = keyToPath.get(k)!;
      const folderFiles = selectedFiles.filter((f) => this.normFolderPath(f.folder_path) === k);
      const eps = folderFiles.map((f) => f.parsed_episode).filter((n): n is number => n !== null);
      const beforeRanges = compressRanges(eps);

      let assignedSeason: number | null = null;
      let epOffset = 0;

      if (mode === 'custom') {
        const cr = customRulesMap.get(k);
        assignedSeason = cr?.target_season != null && Number(cr.target_season) > 0 ? Number(cr.target_season) : null;
        epOffset = cr?.episode_offset != null && Number.isFinite(Number(cr.episode_offset)) ? Math.trunc(Number(cr.episode_offset)) : 0;
      } else if (mode === 'auto_sequence' && eps.length > 0) {
        const minEp = Math.min(...eps);
        const maxEp = Math.max(...eps);
        if (idx > 0 && runningMaxEp > 0 && minEp <= runningMaxEp) {
          epOffset = runningMaxEp - minEp + 1;
        }
        runningMaxEp = Math.max(runningMaxEp, maxEp + epOffset);
      }

      const afterEps = eps.map((e) => Math.max(1, e + epOffset));
      const afterRanges = compressRanges(afterEps);
      ruleByKey.set(k, { target_season: assignedSeason, episode_offset: epOffset });
      folderAdjustments.push({
        folder_path: fPath,
        file_count: folderFiles.length,
        target_season: assignedSeason,
        episode_offset: epOffset,
        before_ranges: beforeRanges,
        after_ranges: afterRanges,
      });
    }

    const targetId = baseMedia?.id ?? -1;
    const mergedFiles: EpisodeFileRow[] = [];
    for (const f of this.files) {
      const fk = this.normFolderPath(f.folder_path);
      if (seenKeys.has(fk)) {
        const rule = ruleByKey.get(fk)!;
        const newSeason = rule.target_season ?? f.parsed_season;
        const newEp = f.parsed_episode !== null ? Math.max(1, f.parsed_episode + rule.episode_offset) : null;
        mergedFiles.push({
          ...f,
          media_item_id: targetId,
          parsed_season: newSeason,
          parsed_episode: newEp,
        });
      } else if (baseMedia && f.media_item_id === baseMedia.id) {
        mergedFiles.push({ ...f });
      }
    }

    const virtualMedia: MediaItemSummary = baseMedia
      ? { ...baseMedia, title_en: titleEn, title_fa: titleFa, media_type: mediaType }
      : {
          id: targetId,
          canonical_key: compactKey(titleEn || titleFa) || 'unified',
          title_en: titleEn,
          title_fa: titleFa,
          title_latin: titleEn,
          year: null,
          media_type: mediaType,
          poster_path: '',
          primary_folder_path: folderAdjustments[0].folder_path,
          primary_drive_id: this.drives[0]?.id ?? 0,
          file_count: mergedFiles.length,
          seasons: [],
          qualities: [],
          has_duplicates: false,
          completeness_status: 'complete_so_far',
          user_verified: true,
          updated_at: nowIso(),
        };

    const episodeAnalysis = analyzeEpisodesForItem(virtualMedia, mergedFiles);
    return {
      orderedKeys,
      seenKeys,
      ruleByKey,
      sourceMediaIds,
      baseMedia,
      virtualMedia,
      folderAdjustments,
      episodeAnalysis,
    };
  }

  previewLinkFolders(opts: {
    folder_paths: string[];
    target_media_id?: number | null;
    unified_title_en?: string;
    unified_title_fa?: string;
    media_type?: string;
    mode?: 'keep' | 'auto_sequence' | 'custom';
    rules?: FolderLinkRule[];
  }) {
    const plan = this.buildFolderLinkPlan(opts);
    return {
      target_media: plan.virtualMedia,
      adjustments: plan.folderAdjustments,
      episode_analysis: plan.episodeAnalysis,
    };
  }

  linkAndAlignFolders(opts: {
    folder_paths: string[];
    target_media_id?: number | null;
    unified_title_en?: string;
    unified_title_fa?: string;
    media_type?: string;
    mode?: 'keep' | 'auto_sequence' | 'custom';
    rules?: FolderLinkRule[];
  }) {
    const plan = this.buildFolderLinkPlan(opts);
    let target = plan.baseMedia;

    if (!target) {
      const nid = this.nextId.media++;
      target = {
        ...plan.virtualMedia,
        id: nid,
        canonical_key: compactKey(plan.virtualMedia.title_en || plan.virtualMedia.title_fa) || `media${nid}`,
        updated_at: nowIso(),
      };
      this.mediaItems.push(target);
    } else {
      target.title_en = plan.virtualMedia.title_en;
      target.title_fa = plan.virtualMedia.title_fa;
      target.media_type = plan.virtualMedia.media_type;
      target.user_verified = true;
      target.updated_at = nowIso();
    }

    let updatedFiles = 0;
    for (const f of this.files) {
      const fk = this.normFolderPath(f.folder_path);
      if (!plan.seenKeys.has(fk)) continue;
      const rule = plan.ruleByKey.get(fk)!;
      f.media_item_id = target.id;
      if (rule.target_season !== null) {
        f.parsed_season = rule.target_season;
      }
      if (f.parsed_episode !== null && rule.episode_offset !== 0) {
        f.parsed_episode = Math.max(1, f.parsed_episode + rule.episode_offset);
      }
      updatedFiles += 1;
    }

    for (const cf of this.customFolders) {
      if (plan.seenKeys.has(this.normFolderPath(cf.folder_path))) {
        cf.media_item_id = target.id;
      }
    }

    for (const srcId of plan.sourceMediaIds) {
      if (srcId === target.id) continue;
      const srcMedia = this.mediaItems.find((m) => m.id === srcId);
      if (srcMedia) {
        if (srcMedia.title_en && target.title_en) {
          this.addAliasPair(target.title_en, srcMedia.title_en, target.id, 'learned', false);
        }
        if (srcMedia.title_fa && target.title_en) {
          this.addAliasPair(target.title_en, srcMedia.title_fa, target.id, 'learned', false);
        }
      }
      for (const a of this.aliases) {
        if (a.media_item_id === srcId) {
          a.media_item_id = target.id;
        }
      }
      const remainingFiles = this.files.some((f) => f.media_item_id === srcId);
      const remainingFolders = this.customFolders.some((cf) => cf.media_item_id === srcId);
      if (!remainingFiles && !remainingFolders) {
        this.mediaItems = this.mediaItems.filter((m) => m.id !== srcId);
      } else {
        this.recomputeMediaSummary(srcId);
      }
    }

    if (target.title_en && target.title_fa) {
      this.addAliasPair(target.title_en, target.title_fa, target.id, 'user', false);
    }

    this.recomputeMediaSummary(target.id);
    this.recomputeDriveStats();

    const finalFiles = this.files.filter((f) => f.media_item_id === target.id);
    const analysis = analyzeEpisodesForItem(target, finalFiles);

    this.logActivity(
      `${plan.folderAdjustments.length} پوشه برای اثر «${target.title_en || target.title_fa}» وصل و تنظیم قسمت شد (${updatedFiles} فایل).`,
      'action',
      'folders',
    );
    this.save();

    return {
      target_media: target,
      connected_folders: plan.folderAdjustments.length,
      updated_files: updatedFiles,
      adjustments: plan.folderAdjustments,
      episode_analysis: analysis,
    };
  }

  private resolveOrCreateDriveForPath(
    cleanPath: string,
    driveId?: number | null,
    driveLabelHint?: string,
  ): DriveRecord {
    if (driveId) {
      const byId = this.drives.find((d) => d.id === Number(driveId));
      if (byId) return byId;
    }
    const letterMatch = cleanPath.match(/^([a-zA-Z]):/);
    const lbl = letterMatch
      ? `${letterMatch[1].toUpperCase()}:`
      : driveLabelHint?.trim() || path.basename(cleanPath) || 'LOCAL';
    if (lbl) {
      const byLabel = this.drives.find((d) => d.label.toLowerCase() === lbl.toLowerCase());
      if (byLabel) return byLabel;
      const driveRootPath = /^[a-zA-Z]:$/.test(lbl) ? `${lbl}\\` : cleanPath;
      return this.addCustomDrive({ path: driveRootPath, label: lbl, select: true });
    }
    return this.drives[0] || this.addCustomDrive({ path: cleanPath, label: lbl, select: true });
  }

  importPickedDrive(opts: {
    folder_path: string;
    label?: string;
    display_name?: string;
    media_hint?: string;
    total_gb?: number;
    files?: PickedFileInput[];
  }) {
    const rawPath = String(opts.folder_path || '').trim();
    if (!rawPath) throw new Error('مسیر درایو یا پوشه الزامی است.');

    let cleanPath = rawPath;
    if (/^[a-zA-Z]:?[\\/]?$/.test(rawPath)) {
      cleanPath = `${rawPath[0].toUpperCase()}:\\`;
    } else {
      cleanPath = rawPath.replace(/[\\/]+$/, '') || rawPath;
    }

    const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
    let drive = this.drives.find((d) => norm(d.path) === norm(cleanPath));
    let created = false;
    if (!drive) {
      drive = this.addCustomDrive({
        path: cleanPath,
        label: opts.label,
        display_name: opts.display_name,
        media_hint: opts.media_hint,
        total_gb: opts.total_gb,
        select: true,
      });
      created = true;
    } else {
      drive.is_selected = true;
      if (opts.display_name?.trim()) drive.display_name = opts.display_name.trim();
      if (opts.media_hint !== undefined) drive.media_hint = opts.media_hint;
    }

    let filesAdded = 0;
    const rawFiles = Array.isArray(opts.files) ? opts.files : [];
    if (rawFiles.length > 0) {
      const sep = cleanPath.includes('/') && !cleanPath.includes('\\') ? '/' : '\\';
      const buckets = new Map<string, PickedFileInput[]>();
      for (const f of rawFiles) {
        const rel = String(f.relative_path || f.name || '').replace(/\\/g, '/');
        const parts = rel.split('/').filter(Boolean);
        const subFolder =
          parts.length >= 2
            ? `${cleanPath.replace(/[\\/]+$/, '')}${sep}${parts.slice(0, -1).join(sep)}`
            : cleanPath;
        if (!buckets.has(subFolder)) buckets.set(subFolder, []);
        buckets.get(subFolder)!.push(f);
      }
      for (const [subPath, subFiles] of buckets) {
        const res = this.importPickedFolder({
          folder_path: subPath,
          drive_id: drive.id,
          media_type: opts.media_hint || undefined,
          files: subFiles,
        });
        filesAdded += res.files_added;
      }
    }

    if (filesAdded > 0) {
      drive.scan_status = 'completed';
      drive.last_scan_at = nowIso();
    }
    this.recomputeDriveStats();
    this.save();
    return { drive, created, files_added: filesAdded };
  }

  importPickedFolder(opts: {
    folder_path: string;
    drive_id?: number | null;
    drive_label?: string;
    folder_name?: string;
    attach_media_id?: number | null;
    title_en?: string;
    title_fa?: string;
    media_type?: string;
    year?: number | null;
    season?: number | null;
    quality?: string;
    notes?: string;
    files?: PickedFileInput[];
  }) {
    let rawPath = String(opts.folder_path || '').trim();
    if (!rawPath && opts.folder_name) {
      const baseDrive = opts.drive_id
        ? this.drives.find((d) => d.id === Number(opts.drive_id))?.label || ''
        : opts.drive_label?.trim() || '';
      if (baseDrive) {
        const prefix = /^[a-zA-Z]:$/.test(baseDrive) ? `${baseDrive}\\` : `${baseDrive.replace(/[\\/]+$/, '')}/`;
        rawPath = `${prefix}${opts.folder_name.trim()}`;
      } else {
        rawPath = opts.folder_name.trim();
      }
    }
    if (!rawPath) throw new Error('مسیر پوشه الزامی است.');

    const isRootWin = /^[a-zA-Z]:[\\/]?$/.test(rawPath);
    const cleanPath = isRootWin
      ? `${rawPath[0].toUpperCase()}:\\`
      : rawPath.replace(/[\\/]+$/, '') || rawPath;
    const key = this.normFolderPath(cleanPath);

    const drive = this.resolveOrCreateDriveForPath(cleanPath, opts.drive_id, opts.drive_label);
    drive.is_selected = true;

    const existingFolder = this.listFolders().find((f) => this.normFolderPath(f.folder_path) === key);
    const sep = cleanPath.includes('/') && !cleanPath.includes('\\') ? '/' : '\\';
    const baseName = opts.folder_name?.trim() || cleanPath.split(/[\\/]/).filter(Boolean).pop() || cleanPath;

    let mediaItem: MediaItemSummary | undefined;
    if (opts.attach_media_id) {
      mediaItem = this.mediaItems.find((m) => m.id === Number(opts.attach_media_id));
      if (!mediaItem) {
        throw new Error('اثر انتخاب‌شده برای اتصال پوشه یافت نشد.');
      }
    } else if (existingFolder && existingFolder.media_ids.length > 0) {
      mediaItem = this.mediaItems.find((m) => m.id === existingFolder.media_ids[0]);
    }

    if (!mediaItem) {
      const parsed = parseMediaName(baseName, false, cleanPath);
      const firstFileName = Array.isArray(opts.files) && opts.files[0]?.name ? opts.files[0].name : '';
      const parsedFileHint = firstFileName ? parseMediaName(firstFileName, true, cleanPath) : null;
      const tEn =
        String(opts.title_en || '').trim() ||
        parsed.title_en ||
        parsedFileHint?.title_en ||
        baseName;
      const tFa = String(opts.title_fa || '').trim() || parsed.title_fa || parsedFileHint?.title_fa || '';
      const mType =
        String(opts.media_type || '').trim() ||
        parsed.media_type_hint ||
        parsedFileHint?.media_type_hint ||
        'anime';
      const yr = opts.year ? Number(opts.year) : parsed.year || parsedFileHint?.year || null;
      const newId = this.nextId.media++;
      mediaItem = {
        id: newId,
        canonical_key: compactKey(tEn || tFa || baseName) || `media${newId}`,
        title_en: tEn,
        title_fa: tFa,
        title_latin: tEn,
        year: yr,
        media_type: mType,
        poster_path: '',
        primary_folder_path: cleanPath,
        primary_drive_id: drive.id,
        file_count: 0,
        seasons: [],
        qualities: [],
        has_duplicates: false,
        completeness_status: 'complete_so_far',
        user_verified: true,
        updated_at: nowIso(),
      };
      this.mediaItems.push(mediaItem);
      if (tEn && tFa) {
        this.addAliasPair(tEn, tFa, newId, 'user', false);
      }
    }

    if (!this.customFolders.some((cf) => this.normFolderPath(cf.folder_path) === key)) {
      this.customFolders.push({
        folder_path: cleanPath,
        drive_id: drive.id,
        drive_label: drive.label,
        media_item_id: mediaItem.id,
        media_type: mediaItem.media_type,
        notes: String(opts.notes || '').trim(),
        created_at: nowIso(),
      });
    }

    const existingFileNames = new Set(
      this.files
        .filter((f) => this.normFolderPath(f.folder_path) === key)
        .map((f) => f.filename.toLowerCase()),
    );

    const incomingFiles = Array.isArray(opts.files) ? opts.files : [];
    const fallbackQuality = String(opts.quality || '').trim();
    const forcedSeason = opts.season && Number(opts.season) > 0 ? Number(opts.season) : null;
    let filesAdded = 0;

    for (const pf of incomingFiles) {
      const fname = String(pf.name || '').trim();
      if (!fname) continue;
      const ext = path.extname(fname).toLowerCase();
      if (ext && !INDEXABLE_MEDIA_EXTS.has(ext)) continue;
      if (existingFileNames.has(fname.toLowerCase())) continue;

      const parsed = parseMediaName(fname, true, cleanPath);
      const epNum = parsed.episode ?? parsed.abs_episode;
      const seasonNum = forcedSeason ?? parsed.season ?? (epNum !== null ? 1 : null);
      const sizeBytes =
        Number.isFinite(Number(pf.size_bytes)) && Number(pf.size_bytes) >= 0
          ? Math.round(Number(pf.size_bytes))
          : 0;
      const fullPath = cleanPath.endsWith(sep) ? `${cleanPath}${fname}` : `${cleanPath}${sep}${fname}`;

      this.files.push({
        id: this.nextId.file++,
        media_item_id: mediaItem.id,
        drive_id: drive.id,
        drive_label: drive.label,
        folder_path: cleanPath,
        path: fullPath,
        filename: fname,
        extension: ext,
        size_bytes: sizeBytes,
        parsed_season: seasonNum,
        parsed_episode: epNum,
        parsed_chapter: parsed.chapter,
        parsed_quality: parsed.quality || fallbackQuality || '',
        is_duplicate: false,
        duplicate_group: null,
      });
      existingFileNames.add(fname.toLowerCase());
      filesAdded += 1;
    }

    if (filesAdded > 0) {
      drive.scan_status = 'completed';
      drive.last_scan_at = nowIso();
    }
    this.recomputeMediaSummary(mediaItem.id);
    this.recomputeDriveStats();

    const mediaFiles = this.files.filter((f) => f.media_item_id === mediaItem.id);
    const analysis = analyzeEpisodesForItem(mediaItem, mediaFiles);
    const folderInfo = this.listFolders().find((f) => this.normFolderPath(f.folder_path) === key);

    this.logActivity(
      `از This PC اضافه شد: ${cleanPath} (${mediaItem.title_en || mediaItem.title_fa} · ${filesAdded} فایل جدید)`,
      'action',
      'folders',
    );
    this.save();

    return {
      folder: folderInfo,
      media_item: mediaItem,
      files_added: filesAdded,
      episode_analysis: analysis,
      already_existed: Boolean(existingFolder),
    };
  }
}
