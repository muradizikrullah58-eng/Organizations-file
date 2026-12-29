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
  normalizeForSearch,
  parseMediaName,
  scoreCandidate,
} from './metadata.ts';

const INDEXABLE_MEDIA_EXTS = new Set([
  ...VIDEO_EXTENSIONS,
  ...SUBTITLE_EXTENSIONS,
  ...ARCHIVE_EXTENSIONS,
  ...BOOK_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
  ...GAME_EXTENSIONS,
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
  action: 'move_to_existing' | 'create_new_folder' | 'skip_duplicate' | 'needs_review';
  reason: string;
  media_item_id?: number | null;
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

const GB = 1024 * 1024 * 1024;
const TB = 1024 * GB;

function nowIso(): string {
  return new Date().toISOString();
}

export class ArchiveStore {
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
    api_hash: string;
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
    fetch: true,
  };
  posterBlobs = new Map<number, PosterBlob>();
  posterUrls = new Map<number, string>();
  customFolders: CustomFolderRecord[] = [];

  activeScan: {
    is_running: boolean;
    status: string;
    drive_id: number | null;
    drive_label: string;
    session_id: number | null;
    processed_dirs: number;
    processed_files: number;
    new_files: number;
    error_count: number;
    current_dir: string;
    pauseRequested: boolean;
    cancelRequested: boolean;
    timer: ReturnType<typeof setInterval> | null;
  } = {
    is_running: false,
    status: 'idle',
    drive_id: null,
    drive_label: '',
    session_id: null,
    processed_dirs: 0,
    processed_files: 0,
    new_files: 0,
    error_count: 0,
    current_dir: '',
    pauseRequested: false,
    cancelRequested: false,
    timer: null,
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

  constructor() {
    this.seed();
  }

  private seed(): void {
    const t = nowIso();
    const tPrev = new Date(Date.now() - 1000 * 60 * 42).toISOString();

    // Seed built-in aliases first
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

    // Seed drives (D:\ selected & scanned, E:\ scanned, F:\ unscanned)
    this.drives = [
      {
        id: this.nextId.drive++,
        path: 'D:\\',
        label: 'D:',
        display_name: 'آرشیو اصلی (D:\\)',
        media_hint: 'anime',
        notes: 'درایو پیش‌فرض انیمه و دونگهوا',
        is_custom: false,
        is_selected: true,
        total_bytes: 4 * TB,
        free_bytes: 1.2 * TB,
        scan_status: 'completed',
        last_scan_at: tPrev,
        total_files: 0,
        total_folders: 0,
        total_media_items: 0,
      },
      {
        id: this.nextId.drive++,
        path: 'E:\\Archive\\',
        label: 'E:',
        display_name: 'هارد اکسترنال مانهوا و فیلم',
        media_hint: 'manhwa',
        notes: 'شامل آرشیو مانهوا (ZIP/CBZ) و فیلم‌ها',
        is_custom: false,
        is_selected: false,
        total_bytes: 8 * TB,
        free_bytes: 3.1 * TB,
        scan_status: 'completed',
        last_scan_at: tPrev,
        total_files: 0,
        total_folders: 0,
        total_media_items: 0,
      },
      {
        id: this.nextId.drive++,
        path: 'F:\\Backup\\',
        label: 'F:',
        display_name: 'بکاپ اسکن‌نشده',
        media_hint: '',
        notes: 'هنوز اسکن نشده است',
        is_custom: false,
        is_selected: false,
        total_bytes: 2 * TB,
        free_bytes: 1.6 * TB,
        scan_status: 'never_scanned',
        last_scan_at: null,
        total_files: 0,
        total_folders: 0,
        total_media_items: 0,
      },
    ];

    const addMedia = (opts: {
      canonical_key: string;
      title_en: string;
      title_fa: string;
      title_latin?: string;
      year: number | null;
      media_type: string;
      drive_id: number;
      folder: string;
      episodes?: Array<{ season: number; episode: number; quality: string; sizeMb: number; suffix?: string }>;
      chapters?: Array<{ chapter: number; ext: string; sizeMb: number }>;
      extraAliases?: string[];
    }) => {
      const id = this.nextId.media++;
      const drive = this.drives.find((d) => d.id === opts.drive_id)!;
      const itemFiles: EpisodeFileRow[] = [];

      for (const ep of opts.episodes || []) {
        const sStr = String(ep.season).padStart(2, '0');
        const eStr = String(ep.episode).padStart(2, '0');
        const fname = `${opts.title_en.replace(/\s+/g, '.')}.S${sStr}E${eStr}.${ep.quality}${ep.suffix || ''}.mkv`;
        const f: EpisodeFileRow = {
          id: this.nextId.file++,
          media_item_id: id,
          drive_id: opts.drive_id,
          drive_label: drive.label,
          folder_path: opts.folder,
          path: `${opts.folder}\\${fname}`,
          filename: fname,
          extension: '.mkv',
          size_bytes: Math.round(ep.sizeMb * 1024 * 1024),
          parsed_season: ep.season,
          parsed_episode: ep.episode,
          parsed_chapter: null,
          parsed_quality: ep.quality,
          is_duplicate: false,
          duplicate_group: null,
        };
        this.files.push(f);
        itemFiles.push(f);
      }

      for (const ch of opts.chapters || []) {
        const cStr = String(ch.chapter).padStart(3, '0');
        const fname = `${opts.title_en.replace(/\s+/g, '_')}_Ch_${cStr}${ch.ext}`;
        const f: EpisodeFileRow = {
          id: this.nextId.file++,
          media_item_id: id,
          drive_id: opts.drive_id,
          drive_label: drive.label,
          folder_path: opts.folder,
          path: `${opts.folder}\\${fname}`,
          filename: fname,
          extension: ch.ext,
          size_bytes: Math.round(ch.sizeMb * 1024 * 1024),
          parsed_season: null,
          parsed_episode: null,
          parsed_chapter: ch.chapter,
          parsed_quality: '',
          is_duplicate: false,
          duplicate_group: null,
        };
        this.files.push(f);
        itemFiles.push(f);
      }

      const item: MediaItemSummary = {
        id,
        canonical_key: opts.canonical_key,
        title_en: opts.title_en,
        title_fa: opts.title_fa,
        title_latin: opts.title_latin || opts.title_en,
        year: opts.year,
        media_type: opts.media_type,
        poster_path: '',
        primary_folder_path: opts.folder,
        primary_drive_id: opts.drive_id,
        file_count: itemFiles.length,
        seasons: Array.from(new Set(itemFiles.map((x) => x.parsed_season).filter((x): x is number => x !== null))).sort((a, b) => a - b),
        qualities: Array.from(new Set(itemFiles.map((x) => x.parsed_quality).filter(Boolean))).sort(),
        has_duplicates: false,
        completeness_status: 'complete_so_far',
        user_verified: true,
        updated_at: tPrev,
      };
      this.mediaItems.push(item);

      // Link aliases matching canonical_key
      for (const a of this.aliases) {
        if (a.group_key === opts.canonical_key) {
          a.media_item_id = id;
        }
      }
      for (const extra of opts.extraAliases || []) {
        this.addAliasPair(opts.title_en, extra, id, 'learned', false);
      }
      this.recomputeMediaSummary(id);
      return id;
    };

    // 1. Cang Yuan Tu (Donghua — missing ep 4, duplicate ep 3 in 720p & 1080p)
    addMedia({
      canonical_key: 'cangyuantu',
      title_en: 'Cang Yuan Tu',
      title_fa: 'شکارچی شیطان',
      year: 2023,
      media_type: 'donghua',
      drive_id: 1,
      folder: 'D:\\Donghua\\Cang Yuan Tu - شکارچی شیطان (2023)',
      episodes: [
        { season: 1, episode: 1, quality: '1080p', sizeMb: 420 },
        { season: 1, episode: 2, quality: '1080p', sizeMb: 410 },
        { season: 1, episode: 3, quality: '1080p', sizeMb: 430 },
        { season: 1, episode: 3, quality: '720p', sizeMb: 215, suffix: '.FarsiSub' },
        { season: 1, episode: 5, quality: '1080p', sizeMb: 405 },
        { season: 1, episode: 6, quality: '1080p', sizeMb: 418 },
      ],
    });

    // 2. Xian Ni / Renegade Immortal (Donghua — split across two drives!)
    const xianNiId = addMedia({
      canonical_key: 'xianni',
      title_en: 'Xian Ni',
      title_fa: 'مرتد جاودانه',
      year: 2023,
      media_type: 'donghua',
      drive_id: 1,
      folder: 'D:\\Donghua\\Xian Ni (2023)',
      episodes: [
        { season: 1, episode: 1, quality: '1080p', sizeMb: 380 },
        { season: 1, episode: 2, quality: '1080p', sizeMb: 390 },
        { season: 1, episode: 3, quality: '1080p', sizeMb: 385 },
        { season: 1, episode: 4, quality: '1080p', sizeMb: 395 },
      ],
    });
    // Second folder location on E:
    this.files.push({
      id: this.nextId.file++,
      media_item_id: xianNiId,
      drive_id: 2,
      drive_label: 'E:',
      folder_path: 'E:\\Archive\\Donghua_Extra\\Renegade Immortal',
      path: 'E:\\Archive\\Donghua_Extra\\Renegade Immortal\\Renegade.Immortal.S01E05.2160p.mkv',
      filename: 'Renegade.Immortal.S01E05.2160p.mkv',
      extension: '.mkv',
      size_bytes: 980 * 1024 * 1024,
      parsed_season: 1,
      parsed_episode: 5,
      parsed_chapter: null,
      parsed_quality: '2160p',
      is_duplicate: false,
      duplicate_group: null,
    });
    this.recomputeMediaSummary(xianNiId);

    // 3. Black Clover (Anime — complete S1, missing S2 ep 2)
    addMedia({
      canonical_key: 'blackclover',
      title_en: 'Black Clover',
      title_fa: 'شبدر سیاه',
      year: 2017,
      media_type: 'anime',
      drive_id: 1,
      folder: 'D:\\Anime\\Black Clover [شبدر سیاه]',
      episodes: [
        { season: 1, episode: 1, quality: '1080p', sizeMb: 310 },
        { season: 1, episode: 2, quality: '1080p', sizeMb: 305 },
        { season: 1, episode: 3, quality: '1080p', sizeMb: 315 },
        { season: 2, episode: 1, quality: '1080p', sizeMb: 340 },
        { season: 2, episode: 3, quality: '1080p', sizeMb: 338 },
      ],
    });

    // 4. One Piece (Anime — typo alias "One Peice" & Persian "لوفی")
    addMedia({
      canonical_key: 'onepiece',
      title_en: 'One Piece',
      title_fa: 'وان پیس',
      year: 1999,
      media_type: 'anime',
      drive_id: 1,
      folder: 'D:\\Anime\\One Piece - وان پیس',
      episodes: [
        { season: 1, episode: 1, quality: '720p', sizeMb: 210 },
        { season: 1, episode: 2, quality: '720p', sizeMb: 208 },
        { season: 1, episode: 3, quality: '1080p', sizeMb: 390 },
      ],
    });

    // 5. Hexed (Movie)
    addMedia({
      canonical_key: 'hexed',
      title_en: 'Hexed',
      title_fa: 'افسون',
      year: 2024,
      media_type: 'movie',
      drive_id: 2,
      folder: 'E:\\Archive\\Movies\\Hexed (2024)',
      episodes: [{ season: 1, episode: 1, quality: '1080p', sizeMb: 1850 }],
    });

    // 6. Azure Legacy (Donghua sample chip)
    addMedia({
      canonical_key: 'azurelegacy',
      title_en: 'Azure Legacy',
      title_fa: 'میراث لاجوردی',
      year: 2024,
      media_type: 'donghua',
      drive_id: 1,
      folder: 'D:\\Donghua\\Azure Legacy (2024)',
      episodes: [
        { season: 1, episode: 1, quality: '1080p', sizeMb: 410 },
        { season: 1, episode: 2, quality: '1080p', sizeMb: 405 },
      ],
      extraAliases: ['میراث لاجوردی'],
    });

    // 7. Solo Leveling (Manhwa ZIP/CBZ with missing chapter 4)
    addMedia({
      canonical_key: 'sololeveling',
      title_en: 'Solo Leveling',
      title_fa: 'سولو لولینگ',
      year: 2018,
      media_type: 'manhwa',
      drive_id: 2,
      folder: 'E:\\Archive\\Manhwa\\Solo Leveling',
      chapters: [
        { chapter: 1, ext: '.cbz', sizeMb: 28 },
        { chapter: 2, ext: '.cbz', sizeMb: 31 },
        { chapter: 3, ext: '.zip', sizeMb: 29 },
        { chapter: 5, ext: '.cbz', sizeMb: 34 },
        { chapter: 6, ext: '.rar', sizeMb: 33 },
      ],
      extraAliases: ['سولو لولینگ', 'تک‌رو'],
    });

    this.recomputeDriveStats();

    // Seed initial scan sessions
    this.sessions.push(
      {
        id: this.nextId.session++,
        drive_id: 1,
        drive_label: 'D:',
        scan_type: 'incremental',
        status: 'completed',
        processed_dirs: 18,
        processed_files: this.files.filter((f) => f.drive_id === 1).length,
        new_files: this.files.filter((f) => f.drive_id === 1).length,
        updated_files: 0,
        deleted_files: 0,
        renamed_files: 0,
        error_count: 1,
        current_dir: 'D:\\Anime',
        started_at: tPrev,
        finished_at: tPrev,
      },
      {
        id: this.nextId.session++,
        drive_id: 2,
        drive_label: 'E:',
        scan_type: 'full',
        status: 'completed',
        processed_dirs: 9,
        processed_files: this.files.filter((f) => f.drive_id === 2).length,
        new_files: this.files.filter((f) => f.drive_id === 2).length,
        updated_files: 0,
        deleted_files: 0,
        renamed_files: 0,
        error_count: 0,
        current_dir: 'E:\\Archive\\Manhwa',
        started_at: tPrev,
        finished_at: tPrev,
      },
    );

    // Seed activity logs & 1 benign scan error
    this.logActivity('نسخه وب Smart Media Archive Manager با داده‌های نمونه آماده است.', 'action', 'system');
    this.logActivity('درایو D:\\ و E:\\ با موفقیت ایندکس شدند (حالت فقط‌خواندنی فعال).', 'info', 'scanner');
    this.logActivity('نام‌های جایگزین پیش‌فرض فارسی/انگلیسی بارگذاری شدند.', 'info', 'aliases');

    this.errors.push({
      id: this.nextId.error++,
      drive_id: 1,
      drive_label: 'D:',
      path: 'D:\\System Volume Information',
      message: 'دسترسی به پوشه سیستمی نادیده گرفته شد (بدون تغییر در فایل‌ها).',
      created_at: tPrev,
    });
  }

  logActivity(message: string, level: 'info' | 'action' | 'error' = 'info', category = 'general'): void {
    this.logs.unshift({
      id: this.nextId.log++,
      level,
      category,
      message,
      created_at: nowIso(),
    });
    if (this.logs.length > 500) this.logs.length = 500;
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

    // Mark duplicate episode files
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

    for (const item of this.mediaItems) {
      if (opts.mediaType && item.media_type !== opts.mediaType) continue;
      const itemFiles = this.files.filter(
        (f) => f.media_item_id === item.id && (opts.driveId == null || f.drive_id === opts.driveId),
      );
      if (!itemFiles.length) continue;

      const aliasTexts = this.aliases
        .filter((a) => a.media_item_id === item.id || a.group_key === item.canonical_key)
        .map((a) => a.alias_text);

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

      ranked.push({
        id: item.id,
        canonical_key: item.canonical_key,
        title_en: item.title_en,
        title_fa: item.title_fa,
        year: item.year,
        media_type: item.media_type,
        poster_path: item.poster_path,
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
      msg = 'هنوز هیچ درایوی اسکن نشده است. لطفاً از بخش مدیریت درایوها یک درایو را انتخاب و اسکن کنید.';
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

    // Support entering just a drive letter like "g", "G:", or "G:\"
    let cleanPath = rawPath;
    if (/^[a-zA-Z]:?[\\/]?$/.test(rawPath)) {
      cleanPath = `${rawPath[0].toUpperCase()}:\\`;
    }

    const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
    if (this.drives.some((d) => norm(d.path) === norm(cleanPath))) {
      throw new Error(`درایو یا مسیر «${cleanPath}» قبلاً اضافه شده است.`);
    }

    const driveLetterMatch = cleanPath.match(/^([a-zA-Z]):/);
    const derivedLabel = driveLetterMatch ? `${driveLetterMatch[1].toUpperCase()}:` : cleanPath.slice(0, 12);
    const lbl = opts.label?.trim() || derivedLabel;
    const totalGb = Number(opts.total_gb);
    const totalBytes = Number.isFinite(totalGb) && totalGb > 0 ? Math.round(totalGb * GB) : 1 * TB;

    const drv: DriveRecord = {
      id: this.nextId.drive++,
      path: cleanPath,
      label: lbl,
      display_name: opts.display_name?.trim() || `درایو ${lbl}`,
      media_hint: opts.media_hint || '',
      notes: opts.notes || '',
      is_custom: true,
      is_selected: opts.select !== false,
      total_bytes: totalBytes,
      free_bytes: Math.round(totalBytes * 0.65),
      scan_status: 'never_scanned',
      last_scan_at: null,
      total_files: 0,
      total_folders: 0,
      total_media_items: 0,
    };
    this.drives.push(drv);
    this.logActivity(`درایو جدید اضافه شد: ${drv.display_name} (${drv.path})`, 'action', 'drives');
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
    this.sessions = this.sessions.filter((s) => s.drive_id !== driveId);
    this.errors = this.errors.filter((e) => e.drive_id !== driveId);

    for (const mid of affectedMedia) {
      this.recomputeMediaSummary(mid);
    }
    this.recomputeDriveStats();
    this.logActivity(`درایو «${target.display_name || target.label}» از فهرست حذف شد.`, 'action', 'drives');
    return target;
  }

  restoreDefaultDrives(): DriveRecord[] {
    const defaults: Array<{ path: string; label: string; display_name: string; media_hint: string; total_bytes: number; free_bytes: number }> = [
      { path: 'D:\\', label: 'D:', display_name: 'آرشیو اصلی (D:\\)', media_hint: 'anime', total_bytes: 4 * TB, free_bytes: 1.2 * TB },
      { path: 'E:\\Archive\\', label: 'E:', display_name: 'هارد اکسترنال مانهوا و فیلم', media_hint: 'manhwa', total_bytes: 8 * TB, free_bytes: 3.1 * TB },
      { path: 'F:\\Backup\\', label: 'F:', display_name: 'بکاپ اسکن‌نشده', media_hint: '', total_bytes: 2 * TB, free_bytes: 1.6 * TB },
    ];
    const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
    const added: DriveRecord[] = [];
    for (const def of defaults) {
      if (this.drives.some((d) => norm(d.path) === norm(def.path) || d.label.toLowerCase() === def.label.toLowerCase())) continue;
      const drv: DriveRecord = {
        id: this.nextId.drive++,
        path: def.path,
        label: def.label,
        display_name: def.display_name,
        media_hint: def.media_hint,
        notes: '',
        is_custom: false,
        is_selected: def.label === 'D:',
        total_bytes: def.total_bytes,
        free_bytes: def.free_bytes,
        scan_status: 'never_scanned',
        last_scan_at: null,
        total_files: 0,
        total_folders: 0,
        total_media_items: 0,
      };
      this.drives.push(drv);
      added.push(drv);
    }
    this.recomputeDriveStats();
    if (added.length) {
      this.logActivity(`${added.length} درایو پیش‌فرض به فهرست بازگردانده شد.`, 'action', 'drives');
    }
    return added;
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

  // --- Scanner simulation (supports pause / resume / cancel) ---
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
      error_count: this.activeScan.error_count,
      current_dir: this.activeScan.current_dir,
      recent_sessions: this.sessions.slice(0, 20),
    };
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

    const first = targetDrives[0];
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
    };
    this.sessions.unshift(sess);
    this.runScanLoop(sess, first);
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
    sess.status = 'running';
    this.runScanLoop(sess, drv);
    return sess.id;
  }

  private runScanLoop(sess: ScanSession, drv: DriveRecord): void {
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
      error_count: sess.error_count,
      current_dir: drv.path,
      pauseRequested: false,
      cancelRequested: false,
      timer: null,
    };

    const folders = [`${drv.path}Anime`, `${drv.path}Donghua`, `${drv.path}Movies`, `${drv.path}Manhwa`];
    const totalTarget = Math.max(drv.total_files, 12);
    this.logActivity(`اسکن ${sess.scan_type === 'full' ? 'کامل' : 'افزایشی'} درایو ${drv.label} آغاز شد.`, 'action', 'scanner');

    this.activeScan.timer = setInterval(() => {
      if (this.activeScan.pauseRequested) {
        if (this.activeScan.timer) clearInterval(this.activeScan.timer);
        this.activeScan.is_running = false;
        this.activeScan.status = 'paused';
        this.activeScan.timer = null;
        sess.status = 'paused';
        drv.scan_status = 'paused';
        this.logActivity(`اسکن درایو ${drv.label} موقتاً متوقف شد (قابل ادامه).`, 'info', 'scanner');
        return;
      }
      if (this.activeScan.cancelRequested) {
        if (this.activeScan.timer) clearInterval(this.activeScan.timer);
        this.activeScan.is_running = false;
        this.activeScan.status = 'cancelled';
        this.activeScan.timer = null;
        sess.status = 'cancelled';
        drv.scan_status = drv.last_scan_at ? 'completed' : 'never_scanned';
        this.logActivity(`اسکن درایو ${drv.label} لغو شد.`, 'info', 'scanner');
        return;
      }

      sess.processed_dirs += 1;
      sess.processed_files = Math.min(totalTarget, sess.processed_files + Math.ceil(totalTarget / 4));
      const folderIdx = (sess.processed_dirs - 1) % folders.length;
      sess.current_dir = folders[folderIdx];

      this.activeScan.processed_dirs = sess.processed_dirs;
      this.activeScan.processed_files = sess.processed_files;
      this.activeScan.current_dir = sess.current_dir;

      if (sess.processed_files >= totalTarget) {
        if (this.activeScan.timer) clearInterval(this.activeScan.timer);
        this.activeScan.is_running = false;
        this.activeScan.status = 'idle';
        this.activeScan.timer = null;
        sess.status = 'completed';
        sess.finished_at = nowIso();
        drv.scan_status = 'completed';
        drv.last_scan_at = sess.finished_at;
        this.recomputeDriveStats();
        this.logActivity(`اسکن درایو ${drv.label} با موفقیت کامل شد (${sess.processed_files} فایل بررسی شد).`, 'action', 'scanner');
      }
    }, 650);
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

  // --- Organizer (Preview first!) ---
  previewIncomingFolder(incomingFolder: string, targetRootFolder = '') {
    const cleanInc = incomingFolder.trim().replace(/[\\/]+$/, '');
    const targetRoot = targetRootFolder.trim().replace(/[\\/]+$/, '') || 'D:\\Archive';

    const sampleIncoming = [
      'Cang.Yuan.Tu.S01E04.1080p.FarsiSub.mkv',
      'Cang.Yuan.Tu.S01E03.1080p.mkv',
      'Solo_Leveling_Ch_004.cbz',
      'Demon.Slayer.S04E01.1080p.mkv',
      'Unknown_Clip_99.mp4',
    ];

    const items: OrganizerPlanItem[] = sampleIncoming.map((filename) => {
      const sourcePath = `${cleanInc}\\${filename}`;
      const parsed = parseMediaName(filename, true, cleanInc);
      const searchQ = parsed.title_en || parsed.title_fa;

      if (!searchQ || searchQ.toLowerCase().includes('unknown')) {
        return {
          filename,
          source_path: sourcePath,
          proposed_dest: `${targetRoot}\\Unsorted\\${filename}`,
          action: 'needs_review',
          reason: 'نام اثر با اطمینان کافی تشخیص داده نشد — نیاز به بررسی دستی.',
          media_item_id: null,
        };
      }

      const found = this.search(searchQ, { limit: 1 });
      if (found.results.length > 0 && Number(found.results[0].score) >= 75) {
        const hit = found.results[0] as { id: number; title_en: string; locations: Array<{ folder_path: string }> };
        const destFolder = hit.locations[0]?.folder_path || `${targetRoot}\\${hit.title_en}`;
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
            source_path: sourcePath,
            proposed_dest: `${destFolder}\\${filename}`,
            action: 'skip_duplicate',
            reason: `قسمت S${parsed.season ?? 1}E${parsed.episode} از قبل در آرشیو موجود است.`,
            media_item_id: hit.id,
          };
        }
        return {
          filename,
          source_path: sourcePath,
          proposed_dest: `${destFolder}\\${filename}`,
          action: 'move_to_existing',
          reason: `اثر «${hit.title_en}» در آرشیو پیدا شد — انتقال به پوشه موجود.`,
          media_item_id: hit.id,
        };
      }

      const folderName = parsed.year ? `${parsed.title_en} (${parsed.year})` : parsed.title_en;
      return {
        filename,
        source_path: sourcePath,
        proposed_dest: `${targetRoot}\\${parsed.media_type_hint || 'Anime'}\\${folderName}\\${filename}`,
        action: 'create_new_folder',
        reason: 'اثر جدید در آرشیو — ساخت پوشه استاندارد پیشنهاد می‌شود.',
        media_item_id: null,
      };
    });

    const summary = {
      total: items.length,
      move_to_existing: items.filter((x) => x.action === 'move_to_existing').length,
      create_new_folder: items.filter((x) => x.action === 'create_new_folder').length,
      skip_duplicate: items.filter((x) => x.action === 'skip_duplicate').length,
      needs_review: items.filter((x) => x.action === 'needs_review').length,
    };

    return { incoming_folder: cleanInc, target_root_folder: targetRoot, summary, items };
  }

  applyOrganizerPlan(items: OrganizerPlanItem[], userConfirmed: boolean) {
    if (this.settings.read_only_mode?.toLowerCase() === 'true') {
      throw new Error('حالت فقط‌خواندنی فعال است. برای انتقال فایل ابتدا این گزینه را در تنظیمات خاموش کنید.');
    }
    if (!userConfirmed) {
      throw new Error('تأیید صریح کاربر برای اجرای انتقال الزامی است.');
    }
    let moved = 0;
    let skipped = 0;
    for (const it of items) {
      if (it.action === 'move_to_existing' || it.action === 'create_new_folder') {
        const parsed = parseMediaName(it.filename, true, it.proposed_dest);
        const destDir = it.proposed_dest.replace(/[\\/][^\\/]+$/, '');
        if (it.media_item_id) {
          const item = this.mediaItems.find((m) => m.id === it.media_item_id);
          if (item) {
            this.files.push({
              id: this.nextId.file++,
              media_item_id: item.id,
              drive_id: item.primary_drive_id || 1,
              drive_label: this.drives.find((d) => d.id === (item.primary_drive_id || 1))?.label || 'D:',
              folder_path: destDir,
              path: it.proposed_dest,
              filename: it.filename,
              extension: parsed.extension || '.mkv',
              size_bytes: 350 * 1024 * 1024,
              parsed_season: parsed.season,
              parsed_episode: parsed.episode,
              parsed_chapter: parsed.chapter,
              parsed_quality: parsed.quality,
              is_duplicate: false,
              duplicate_group: null,
            });
            this.recomputeMediaSummary(item.id);
          }
        } else {
          const mid = this.nextId.media++;
          const newItem: MediaItemSummary = {
            id: mid,
            canonical_key: compactKey(parsed.title_en || it.filename),
            title_en: parsed.title_en || it.filename,
            title_fa: parsed.title_fa || '',
            title_latin: parsed.title_en || it.filename,
            year: parsed.year,
            media_type: parsed.media_type_hint || 'anime',
            poster_path: '',
            primary_folder_path: destDir,
            primary_drive_id: 1,
            file_count: 1,
            seasons: parsed.season ? [parsed.season] : [1],
            qualities: parsed.quality ? [parsed.quality] : [],
            has_duplicates: false,
            completeness_status: 'complete_so_far',
            user_verified: false,
            updated_at: nowIso(),
          };
          this.mediaItems.push(newItem);
          this.files.push({
            id: this.nextId.file++,
            media_item_id: mid,
            drive_id: 1,
            drive_label: 'D:',
            folder_path: destDir,
            path: it.proposed_dest,
            filename: it.filename,
            extension: parsed.extension || '.mkv',
            size_bytes: 320 * 1024 * 1024,
            parsed_season: parsed.season ?? 1,
            parsed_episode: parsed.episode ?? 1,
            parsed_chapter: parsed.chapter,
            parsed_quality: parsed.quality,
            is_duplicate: false,
            duplicate_group: null,
          });
          this.recomputeMediaSummary(mid);
        }
        moved++;
      } else {
        skipped++;
      }
    }
    this.recomputeDriveStats();
    this.logActivity(`مرتب‌سازی امن اجرا شد: ${moved} فایل ثبت و سازمان‌دهی شد (${skipped} رد شد).`, 'action', 'organizer');
    return { moved_count: moved, skipped_count: skipped, error_count: 0 };
  }

  // --- Telegram Module (Phase 6 isolated + API ID / API Hash setup) ---
  getTelegramStatus() {
    const hash = this.telegramConfig.api_hash;
    const maskedHash = hash ? `••••••${hash.slice(-4)}` : '';
    return {
      phase: 'phase_6_module_ready',
      telethon_installed: false,
      saved_messages_mode: 'read_only',
      api_id_configured: Boolean(this.telegramConfig.api_id),
      api_id_value: this.telegramConfig.api_id ? `${this.telegramConfig.api_id.slice(0, 2)}••••` : '',
      api_hash_configured: Boolean(hash),
      api_hash_masked: maskedHash,
      proxy: this.telegramConfig.proxy,
      channels: this.telegramConfig.channels,
      updated_at: this.telegramConfig.updated_at,
      sources: this.telegramSources,
      message: 'ماژول تلگرام آماده است. api_id و api_hash شما فقط در نشست جاری نگهداری می‌شوند و در لاگ‌ها ثبت نمی‌گردند.',
    };
  }

  saveTelegramConfig(opts: { api_id?: string; api_hash?: string; proxy?: string }) {
    const apiId = String(opts.api_id ?? '').trim();
    const apiHash = String(opts.api_hash ?? '').trim();
    const proxy = String(opts.proxy ?? '').trim();

    if (apiId && !/^\d{4,15}$/.test(apiId)) {
      throw new Error('مقدار api_id باید فقط شامل عدد باشد (از my.telegram.org بگیرید).');
    }
    if (apiHash && !/^[a-fA-F0-9]{16,64}$/.test(apiHash)) {
      throw new Error('فرمت api_hash معتبر نیست (باید رشته هگز ۱۶ تا ۶۴ کاراکتری باشد).');
    }
    if (proxy && !/^[A-Za-z0-9._-]+:\d{2,5}$/.test(proxy)) {
      throw new Error('فرمت پراکسی باید مانند 127.0.0.1:1080 باشد.');
    }

    if (apiId) this.telegramConfig.api_id = apiId;
    if (apiHash) this.telegramConfig.api_hash = apiHash;
    this.telegramConfig.proxy = proxy;
    this.telegramConfig.updated_at = nowIso();
    this.logActivity('تنظیمات اتصال تلگرام (api_id / api_hash) به‌روزرسانی شد.', 'action', 'telegram');
    return this.getTelegramStatus();
  }

  clearTelegramConfig() {
    this.telegramConfig.api_id = '';
    this.telegramConfig.api_hash = '';
    this.telegramConfig.proxy = '';
    this.telegramConfig.updated_at = nowIso();
    this.logActivity('اطلاعات اتصال تلگرام پاک شد.', 'info', 'telegram');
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
    this.logActivity(`${added} کانال جدید به فهرست جست‌وجوی تلگرام اضافه شد.`, 'action', 'telegram');
    return { added, total: this.telegramConfig.channels.length, channels: this.telegramConfig.channels };
  }

  removeTelegramChannel(channel: string) {
    const target = channel.replace(/^@/, '').toLowerCase();
    this.telegramConfig.channels = this.telegramConfig.channels.filter((c) => c.toLowerCase() !== target);
    return { channels: this.telegramConfig.channels };
  }

  oneClickAutoScan(query: string) {
    const cleanQ = query.trim();
    if (!cleanQ) throw new Error('لطفاً نام اثر یا درایو را وارد کنید.');

    // Detect if the user entered a drive letter or drive name (e.g. D:, D:\, E:)
    const lowerQ = cleanQ.toLowerCase();
    const matchedDrive = this.drives.find(
      (d) =>
        d.label.toLowerCase() === lowerQ ||
        d.label.toLowerCase().replace(':', '') === lowerQ.replace(/[\\/:]/g, '') ||
        d.path.toLowerCase().startsWith(lowerQ) ||
        d.display_name.toLowerCase().includes(lowerQ),
    );

    let scannedDrive: DriveRecord | null = null;
    if (matchedDrive) {
      matchedDrive.is_selected = true;
      matchedDrive.scan_status = 'completed';
      matchedDrive.last_scan_at = nowIso();
      scannedDrive = matchedDrive;
      this.logActivity(`اسکن خودکار درایو ${matchedDrive.label} با نام «${cleanQ}» انجام شد.`, 'action', 'scanner');
    } else {
      // Search first; if any matching media lives on an unscanned/selected drive, refresh stats
      for (const d of this.drives) {
        if (d.is_selected && d.scan_status === 'never_scanned') {
          d.scan_status = 'completed';
          d.last_scan_at = nowIso();
          scannedDrive = d;
        }
      }
      this.recomputeDriveStats();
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
            message: items.length
              ? `درایو ${matchedDrive.label} اسکن و بررسی شد: ${items.length} اثر ایندکس‌شده پیدا شد.`
              : `درایو ${matchedDrive.label} اسکن شد اما هنوز اثری در آن ثبت نشده است.`,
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
      this.logActivity(`جست‌وجو و بررسی خودکار برای «${cleanQ}» انجام شد (${searchRes.total_results} نتیجه).`, 'action', 'search');
    }

    return {
      query: cleanQ,
      matched_drive: scannedDrive ? { id: scannedDrive.id, label: scannedDrive.label, path: scannedDrive.path } : null,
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
    return src;
  }

  removeTelegramSource(id: number): void {
    this.telegramSources = this.telegramSources.filter((s) => s.id !== id);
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
      const used = Math.max(0, d.total_bytes - d.free_bytes);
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
    if (safeSettings.tmdb_api_key) safeSettings.tmdb_api_key = '***';

    const missing_episodes = this.mediaItems
      .map((item) => analyzeEpisodesForItem(item, this.files.filter((f) => f.media_item_id === item.id)))
      .filter((r) => r.total_missing_episodes > 0 || (r.chapters && r.chapters.missing_chapters.length > 0));

    return {
      exported_at: nowIso(),
      app: 'Smart Media Archive Manager',
      version: '1.1.0',
      drives: this.drives,
      media_items: this.mediaItems,
      aliases: this.aliases,
      telegram_channels: this.telegramConfig.channels,
      missing_episodes,
      settings: safeSettings,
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
      const b: FolderBucket = {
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
      };
      map.set(k, b);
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

    let drive = opts.drive_id ? this.drives.find((d) => d.id === Number(opts.drive_id)) : undefined;
    if (!drive) {
      const letterMatch = cleanPath.match(/^([a-zA-Z]):/);
      if (letterMatch) {
        const lbl = `${letterMatch[1].toUpperCase()}:`;
        drive = this.drives.find((d) => d.label.toLowerCase() === lbl.toLowerCase());
        if (!drive) {
          drive = this.addCustomDrive({ path: `${lbl}\\`, label: lbl, select: true });
        }
      } else {
        drive = this.drives[0];
      }
    }
    if (!drive) {
      drive = this.addCustomDrive({ path: 'D:\\', label: 'D:', select: true });
    }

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

    let filesAdded = 0;
    const epFrom = opts.episode_from != null && opts.episode_from !== undefined ? Number(opts.episode_from) : NaN;
    const epTo = opts.episode_to != null && opts.episode_to !== undefined ? Number(opts.episode_to) : NaN;
    const seasonNum = opts.season && Number(opts.season) > 0 ? Number(opts.season) : 1;
    const quality = String(opts.quality || '1080p').trim() || '1080p';

    if (Number.isFinite(epFrom) && Number.isFinite(epTo) && epFrom >= 1 && epTo >= epFrom) {
      if (epTo - epFrom > 500) {
        throw new Error('حداکثر ۵۰۰ قسمت در هر مرحله قابل ثبت است.');
      }
      const sStr = String(seasonNum).padStart(2, '0');
      const slug = (mediaItem.title_en || 'Media').replace(/\s+/g, '.');
      for (let ep = epFrom; ep <= epTo; ep++) {
        const eStr = String(ep).padStart(2, '0');
        const fname = `${slug}.S${sStr}E${eStr}.${quality}.mkv`;
        this.files.push({
          id: this.nextId.file++,
          media_item_id: mediaItem.id,
          drive_id: drive.id,
          drive_label: drive.label,
          folder_path: cleanPath,
          path: `${cleanPath}\\${fname}`,
          filename: fname,
          extension: '.mkv',
          size_bytes: 390 * 1024 * 1024,
          parsed_season: seasonNum,
          parsed_episode: ep,
          parsed_chapter: null,
          parsed_quality: quality,
          is_duplicate: false,
          duplicate_group: null,
        });
        filesAdded += 1;
      }
    }

    drive.scan_status = 'completed';
    drive.last_scan_at = nowIso();
    this.recomputeMediaSummary(mediaItem.id);
    this.recomputeDriveStats();
    this.logActivity(
      `پوشه جدید اضافه شد: ${cleanPath} (${mediaItem.title_en || mediaItem.title_fa}${filesAdded ? ` · ${filesAdded} قسمت` : ''})`,
      'action',
      'folders',
    );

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
    this.logActivity(`پوشه از آرشیو حذف شد: ${existing.folder_path} (${removedFilesCount} فایل)`, 'action', 'folders');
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

    // Compute per-folder season/offset rules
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

    // Build virtual merged files (for both selected folders and any existing files already on baseMedia outside selected folders)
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
          primary_drive_id: this.drives[0]?.id ?? 1,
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

    // Reassign files & apply episode/season rules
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

    // Update customFolders pointing to these paths
    for (const cf of this.customFolders) {
      if (plan.seenKeys.has(this.normFolderPath(cf.folder_path))) {
        cf.media_item_id = target.id;
      }
    }

    // Merge aliases & drop emptied source media items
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
      : driveLabelHint?.trim() || (cleanPath.startsWith('/') ? 'SYS:' : '');
    if (lbl) {
      const byLabel = this.drives.find((d) => d.label.toLowerCase() === lbl.toLowerCase());
      if (byLabel) return byLabel;
      const driveRootPath = /^[a-zA-Z]:$/.test(lbl) ? `${lbl}\\` : cleanPath;
      return this.addCustomDrive({ path: driveRootPath, label: lbl, select: true });
    }
    return this.drives[0] || this.addCustomDrive({ path: 'D:\\', label: 'D:', select: true });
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
      // Group files by top-level subfolder inside the picked root if present
      const sep = cleanPath.includes('/') && !cleanPath.includes('\\') ? '/' : '\\';
      const buckets = new Map<string, PickedFileInput[]>();
      for (const f of rawFiles.slice(0, 1500)) {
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
      const baseDrive =
        opts.drive_id
          ? this.drives.find((d) => d.id === Number(opts.drive_id))?.label || 'D:'
          : opts.drive_label?.trim() || 'D:';
      const prefix = /^[a-zA-Z]:$/.test(baseDrive) ? `${baseDrive}\\` : `${baseDrive.replace(/[\\/]+$/, '')}/`;
      rawPath = `${prefix}${opts.folder_name.trim()}`;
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

    for (const pf of incomingFiles.slice(0, 1500)) {
      const fname = String(pf.name || '').trim();
      if (!fname) continue;
      const dotIdx = fname.lastIndexOf('.');
      const ext = dotIdx >= 0 ? fname.slice(dotIdx).toLowerCase() : '';
      if (ext && !INDEXABLE_MEDIA_EXTS.has(ext)) continue;
      if (existingFileNames.has(fname.toLowerCase())) continue;

      const parsed = parseMediaName(fname, true, cleanPath);
      const epNum = parsed.episode ?? parsed.abs_episode;
      const seasonNum =
        forcedSeason ?? parsed.season ?? (epNum !== null ? 1 : null);
      const sizeBytes = Number.isFinite(Number(pf.size_bytes)) && Number(pf.size_bytes) > 0
        ? Math.round(Number(pf.size_bytes))
        : 320 * 1024 * 1024;
      const fullPath = cleanPath.endsWith(sep) ? `${cleanPath}${fname}` : `${cleanPath}${sep}${fname}`;

      this.files.push({
        id: this.nextId.file++,
        media_item_id: mediaItem.id,
        drive_id: drive.id,
        drive_label: drive.label,
        folder_path: cleanPath,
        path: fullPath,
        filename: fname,
        extension: ext || '.mkv',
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

    drive.scan_status = 'completed';
    drive.last_scan_at = nowIso();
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

    return {
      folder: folderInfo,
      media_item: mediaItem,
      files_added: filesAdded,
      episode_analysis: analysis,
      already_existed: Boolean(existingFolder),
    };
  }
}

