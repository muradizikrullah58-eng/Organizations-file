import fs from 'node:fs';
import path from 'node:path';
import { parseMediaName, scoreCandidate } from './metadata.ts';
import type { ArchiveStore } from './store.ts';

export const DEFAULT_TELEGRAM_CHANNELS: string[] = [
  'AnimotionArt',
  'aniplus',
  'FilimokamAnim',
  'Anime0city1',
  'ArmyManhwa',
  'WebtoonFarsifoladi',
  'FilmSerial2026NamaGroup',
  'ArchiveKuraiScans',
  'farghehsayehroshen',
  'RegaMovie',
  'Manhwa_Center_1',
  'Anime_Center_1',
  'Animation_onyx',
  'EmperorAnime',
  'manskee',
  'AnimeLand_a',
  'mangaup',
  'KuraiScans',
  'ManhwaDimension',
  'myanimelist',
  'AnimeLand_7',
  'AnimeLand_5',
  'AnimeCinema17',
  'soullandsh27',
  'Filiimokam',
  'KoreanGemdrama',
];

export interface MarvelDcEntry {
  company: 'DC' | 'Marvel';
  kind: 'S' | 'M';
  year: number;
  title: string;
  variants: string[];
}

const RAW_MARVEL_DC = `
DC|S|1992|Batman: The Animated Series|Batman TAS
DC|S|1996|Superman: The Animated Series
DC|S|1999|Batman Beyond
DC|S|2001|Justice League
DC|S|2003|Teen Titans
DC|S|2004|Justice League Unlimited
DC|S|2008|Batman: The Brave and the Bold
DC|S|2010|Young Justice
DC|S|2011|Green Lantern: The Animated Series
DC|S|2013|Teen Titans Go!
DC|S|2019|Harley Quinn
DC|S|2023|My Adventures with Superman
DC|S|2024|Batman: Caped Crusader
DC|S|2024|Creature Commandos
DC|M|1993|Batman: Mask of the Phantasm
DC|M|2000|Batman Beyond: Return of the Joker
DC|M|2008|Justice League: The New Frontier
DC|M|2010|Batman: Under the Red Hood
DC|M|2010|Justice League: Crisis on Two Earths
DC|M|2012|Batman: The Dark Knight Returns, Part 1
DC|M|2013|Batman: The Dark Knight Returns, Part 2
DC|M|2013|Justice League: The Flashpoint Paradox
DC|M|2014|Justice League: War
DC|M|2016|Batman: The Killing Joke
DC|M|2017|The Lego Batman Movie
DC|M|2018|The Death of Superman
DC|M|2018|Batman Ninja
DC|M|2019|Batman: Hush
DC|M|2020|Justice League Dark: Apokolips War
DC|M|2020|Superman: Red Son
DC|M|2021|Batman: The Long Halloween, Part One
DC|M|2021|Batman: The Long Halloween, Part Two
DC|M|2021|Injustice
DC|M|2024|Justice League: Crisis on Infinite Earths, Part One
DC|M|2024|Justice League: Crisis on Infinite Earths, Part Two
DC|M|2024|Justice League: Crisis on Infinite Earths, Part Three
DC|M|2024|Watchmen: Chapter I
DC|M|2024|Watchmen: Chapter II
DC|M|2025|Batman Ninja vs. Yakuza League
Marvel|S|1992|X-Men: The Animated Series|X-Men 1992;X-Men TAS
Marvel|S|1994|Spider-Man: The Animated Series|Spider-Man 1994
Marvel|S|2000|X-Men: Evolution
Marvel|S|2008|The Spectacular Spider-Man
Marvel|S|2009|Wolverine and the X-Men
Marvel|S|2010|The Avengers: Earth's Mightiest Heroes
Marvel|S|2012|Ultimate Spider-Man
Marvel|S|2013|Avengers Assemble
Marvel|S|2015|Guardians of the Galaxy
Marvel|S|2017|Marvel's Spider-Man
Marvel|S|2021|What If...?
Marvel|S|2021|Marvel's Hit-Monkey
Marvel|S|2022|I Am Groot
Marvel|S|2024|X-Men '97
Marvel|S|2025|Your Friendly Neighborhood Spider-Man
Marvel|S|2025|Marvel Zombies
Marvel|S|2025|Eyes of Wakanda
Marvel|M|2006|Ultimate Avengers
Marvel|M|2009|Hulk Vs.
Marvel|M|2010|Planet Hulk
Marvel|M|2014|Big Hero 6
Marvel|M|2018|Spider-Man: Into the Spider-Verse
Marvel|M|2023|Spider-Man: Across the Spider-Verse
`;

export function loadMarvelDcList(): MarvelDcEntry[] {
  return RAW_MARVEL_DC.trim()
    .split('\n')
    .map((line) => line.split('|').map((s) => s.trim()))
    .filter((p) => p.length >= 4)
    .map((p) => ({
      company: p[0] === 'DC' ? 'DC' : 'Marvel',
      kind: p[1].toUpperCase() === 'S' ? 'S' : 'M',
      year: Number(p[2]),
      title: p[3],
      variants: [p[3], ...(p[4] ? p[4].split(';').map((x) => x.trim()) : [])],
    }));
}

function normSimple(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function cleanFolderNameFix(raw: string): string | null {
  const m = raw.match(/^(.*?)\s*(\[\d{4}\])?\s*$/);
  if (!m) return null;
  const body = m[1] || '';
  const yr = m[2] || '';

  const parts = body.split('&').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) {
    if (!/[\u0600-\u06FF]/.test(raw) && /(1080p|720p|480p|web[-_. ]?dl|x264|x265|@\w+)/i.test(raw)) {
      const parsed = parseMediaName(raw, false);
      const title = (parsed.title_en || '').trim();
      const y = parsed.year ? ` [${parsed.year}]` : yr ? ` ${yr}` : '';
      if (title.length >= 3) {
        const next = `${title}${y}`.trim();
        return next !== raw ? next : null;
      }
    }
    return null;
  }

  const badNotice = /(زیرنویس\s*اضافه|عضو\s*کانال|لینک\s*دانلود|مدت\s*زمان|آرت\s*انیموشن|انیموشن\s*آرت|امتیاز|اطلاعات|حذفیات|کیفیت\s*عالی|بدون\s*سانسور)/i;
  const cleanParts: string[] = [];
  parts.forEach((p, i) => {
    if (i >= 1 && /^(?:imdb\s*)?[\d۰-۹]+(?:[.,][\d۰-۹]+)?(?:\s*\/\s*10)?$/i.test(p)) return;
    if (badNotice.test(p)) return;
    let cleaned = p;
    if (i === 0) {
      cleaned = cleaned.replace(/\s+[a-z]$/, '').trim();
    }
    if (cleaned && !cleanParts.includes(cleaned)) cleanParts.push(cleaned);
  });

  if (!cleanParts.length) return null;
  const joined = `${cleanParts.join('&')}${yr ? ` ${yr}` : ''}`.replace(/\s{2,}/g, ' ').trim();
  return joined !== raw ? joined : null;
}

export function extractTelegramHandles(rawText: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of rawText.split(/[\r\n,;\s]+/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const urlMatch = trimmed.match(/(?:https?:\/\/)?(?:www\.)?t\.me\/(?:s\/)?([A-Za-z][A-Za-z0-9_]{3,31})(?:[/?#]|$)/i);
    const handleMatch = urlMatch || (!trimmed.includes('://') ? trimmed.match(/^@?([A-Za-z][A-Za-z0-9_]{3,31})$/) : null);
    if (!handleMatch) continue;
    const handle = handleMatch[1];
    if (handle.toLowerCase().endsWith('bot')) continue;
    const lower = handle.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(handle);
    }
  }
  return out;
}

export function checkMissingMarvelDc(
  store: ArchiveStore,
  opts: { only?: string; type?: string } = {},
) {
  const all = loadMarvelDcList().filter((item) => {
    if (opts.only && item.company.toLowerCase() !== opts.only.toLowerCase()) return false;
    if (opts.type) {
      const want = opts.type.toLowerCase().startsWith('s') ? 'S' : 'M';
      if (item.kind !== want) return false;
    }
    return true;
  });

  const ownedNames = store.mediaItems.flatMap((m) => [m.title_en, m.title_latin, m.title_fa]).filter(Boolean);
  const ownedNorms = new Set(ownedNames.map(normSimple));

  const missing: MarvelDcEntry[] = [];
  let ownedCount = 0;
  for (const entry of all) {
    const isOwned = entry.variants.some((v) => {
      const k = normSimple(v);
      return ownedNorms.has(k) || ownedNames.some((o) => scoreCandidate(v, o) >= 88);
    });
    if (isOwned) ownedCount++;
    else missing.push(entry);
  }

  return {
    total: all.length,
    owned_count: ownedCount,
    missing_count: missing.length,
    missing,
  };
}

export function buildSortByYearPlan(store: ArchiveStore) {
  return store.mediaItems.map((m) => {
    const folder = m.primary_folder_path || '';
    const targetFolder = m.year && folder
      ? path.join(path.dirname(folder), String(m.year), path.basename(folder))
      : null;
    return {
      id: m.id,
      title: m.title_en || m.title_fa,
      current_folder: folder,
      year: m.year,
      target_folder: targetFolder,
      suggested_bucket: m.year ? `[${m.year}]` : 'نامشخص (نیاز به جست‌وجوی آنلاین)',
      can_sort: Boolean(m.year && folder),
    };
  });
}

const INCOMPLETE_EXTS = new Set(['.part', '.crdownload', '.tmp', '.download', '.partial', '.aria2']);

export function buildCleanDownloadsPlan(store?: ArchiveStore, folderOverride?: string) {
  const targetFolder = String(folderOverride || store?.settings?.incoming_folder || '').trim();
  if (!targetFolder) {
    return {
      folder: '',
      available: false,
      message: 'مسیر پوشه دانلودها هنوز تنظیم نشده است. مسیر را در تنظیمات یا کادر بالا وارد کنید.',
      summary: { total: 0, good: 0, broken: 0, duplicate: 0 },
      files: [] as Array<{ name: string; path: string; size_bytes: number; status: 'good' | 'broken' | 'duplicate'; reason: string }>,
    };
  }
  const resolved = path.resolve(targetFolder);
  if (!fs.existsSync(resolved)) {
    return {
      folder: resolved,
      available: false,
      message: `پوشه دانلودها پیدا نشد: ${resolved}`,
      summary: { total: 0, good: 0, broken: 0, duplicate: 0 },
      files: [] as Array<{ name: string; path: string; size_bytes: number; status: 'good' | 'broken' | 'duplicate'; reason: string }>,
    };
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return {
        folder: resolved,
        available: false,
        message: `مسیر انتخاب‌شده پوشه نیست: ${resolved}`,
        summary: { total: 0, good: 0, broken: 0, duplicate: 0 },
        files: [],
      };
    }
  } catch (err) {
    return {
      folder: resolved,
      available: false,
      message: err instanceof Error ? err.message : String(err),
      summary: { total: 0, good: 0, broken: 0, duplicate: 0 },
      files: [],
    };
  }

  const indexedNames = new Set((store?.files || []).map((f) => f.filename.toLowerCase()));
  const results: Array<{ name: string; path: string; size_bytes: number; status: 'good' | 'broken' | 'duplicate'; reason: string }> = [];

  const stack = [resolved];
  while (stack.length > 0) {
    const cur = stack.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!ent.isFile()) continue;
      let sizeBytes = 0;
      try {
        sizeBytes = fs.statSync(full).size;
      } catch {
        continue;
      }
      const ext = path.extname(ent.name).toLowerCase();
      if (INCOMPLETE_EXTS.has(ext)) {
        results.push({ name: ent.name, path: full, size_bytes: sizeBytes, status: 'broken', reason: `پسوند ناتمام (${ext})` });
      } else if (sizeBytes === 0) {
        results.push({ name: ent.name, path: full, size_bytes: sizeBytes, status: 'broken', reason: 'حجم صفر بایت' });
      } else if (indexedNames.has(ent.name.toLowerCase())) {
        results.push({ name: ent.name, path: full, size_bytes: sizeBytes, status: 'duplicate', reason: 'فایلی با همین نام در آرشیو موجود است' });
      } else {
        results.push({ name: ent.name, path: full, size_bytes: sizeBytes, status: 'good', reason: 'فایل سالم (فقط بررسی شد، چیزی حذف نشده)' });
      }
    }
  }

  return {
    folder: resolved,
    available: true,
    message: results.length ? '' : 'فایلی در پوشه دانلودها پیدا نشد.',
    summary: {
      total: results.length,
      good: results.filter((f) => f.status === 'good').length,
      broken: results.filter((f) => f.status === 'broken').length,
      duplicate: results.filter((f) => f.status === 'duplicate').length,
    },
    files: results,
  };
}

export function buildFixNamesPlan(store: ArchiveStore) {
  const candidates = store.mediaItems.map((m) => ({
    id: m.id as number | null,
    old_name: path.basename(m.primary_folder_path || '') || m.title_en,
    path: m.primary_folder_path,
    source: 'archive' as const,
  }));

  const items = candidates
    .map((c) => {
      const fixed = cleanFolderNameFix(c.old_name);
      return fixed ? { ...c, new_name: fixed, changed: true } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  return { count: items.length, items };
}

export function buildDuplicateFoldersPlan(store: ArchiveStore) {
  const byKey = new Map<string, Array<{ media_id: number; title: string; drive: string; folder: string; file_count: number }>>();
  for (const m of store.mediaItems) {
    const folders = new Map<string, { drive: string; count: number }>();
    for (const f of store.files.filter((x) => x.media_item_id === m.id)) {
      const prev = folders.get(f.folder_path) || { drive: f.drive_label, count: 0 };
      prev.count++;
      folders.set(f.folder_path, prev);
    }
    if (folders.size > 1) {
      byKey.set(
        m.canonical_key,
        Array.from(folders.entries()).map(([folder, meta]) => ({
          media_id: m.id,
          title: m.title_en || m.title_fa,
          drive: meta.drive,
          folder,
          file_count: meta.count,
        })),
      );
    }
  }

  const groups = Array.from(byKey.entries()).map(([key, locs]) => {
    const sorted = [...locs].sort((a, b) => b.file_count - a.file_count);
    return {
      group_key: key,
      keep: sorted[0],
      merge_from: sorted.slice(1),
      reason: 'یک اثر در چند پوشه یا درایو مختلف پخش شده است',
    };
  });

  return { total_groups: groups.length, groups };
}

export async function fetchMissingAnimeByYear(yearRange: string, store: ArchiveStore, minPop = 3000) {
  const match = yearRange.trim().match(/^(\d{4})(?:-(\d{4}))?$/);
  if (!match) {
    throw new Error('فرمت سال باید مثل 2026 یا 2023-2026 باشد.');
  }
  const y1 = Number(match[1]);
  const y2 = Number(match[2] || match[1]);
  const query = `
    query($gt: FuzzyDateInt, $lt: FuzzyDateInt, $pop: Int) {
      Page(page: 1, perPage: 30) {
        media(type: ANIME, isAdult: false, startDate_greater: $gt, startDate_lesser: $lt,
              format_in: [TV, MOVIE, OVA, ONA], popularity_greater: $pop, sort: POPULARITY_DESC) {
          id title { romaji english } format episodes status averageScore popularity
          startDate { year month day } siteUrl
        }
      }
    }
  `;

  try {
    const resp = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        query,
        variables: {
          gt: (y1 - 1) * 10000 + 1231,
          lt: (y2 + 1) * 10000 + 101,
          pop: Math.max(0, minPop - 1),
        },
      }),
      signal: AbortSignal.timeout(7000),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as {
      data?: {
        Page?: {
          media?: Array<{
            id: number;
            title?: { romaji?: string; english?: string };
            format?: string;
            episodes?: number;
            status?: string;
            averageScore?: number;
            popularity?: number;
            startDate?: { year?: number; month?: number; day?: number };
            siteUrl?: string;
          }>;
        };
      };
    };

    const list = data.data?.Page?.media || [];
    const ownedTitles = store.mediaItems.flatMap((m) => [m.title_en, m.title_latin, m.title_fa]).filter(Boolean);
    const missing = list
      .filter((it) => {
        const names = [it.title?.romaji, it.title?.english].filter((x): x is string => Boolean(x));
        return !names.some((n) => ownedTitles.some((o) => scoreCandidate(n, o) >= 85));
      })
      .map((it) => ({
        title_romaji: it.title?.romaji || '',
        title_english: it.title?.english || '',
        format: it.format || '',
        episodes: it.episodes ?? null,
        score: it.averageScore ?? null,
        status: it.status || '',
        year: it.startDate?.year ?? y1,
        url: it.siteUrl || '',
      }));

    return {
      source: 'AniList (زنده)',
      year_range: yearRange,
      total_checked: list.length,
      missing_count: missing.length,
      missing,
    };
  } catch {
    return {
      source: 'آفلاین',
      year_range: yearRange,
      total_checked: 0,
      missing_count: 0,
      missing: [],
      message: 'ارتباط با AniList برقرار نشد. اینترنت یا دسترسی خروجی را بررسی کنید.',
    };
  }
}

export async function fetchAiringStatus(store: ArchiveStore) {
  const targets = store.mediaItems.filter((m) => ['anime', 'donghua'].includes(m.media_type)).slice(0, 8);
  const results: Array<{
    media_id: number;
    title: string;
    title_fa: string;
    status: string;
    episodes: number | null;
    have_files: number;
    next_episode: string;
    site_url: string;
  }> = [];

  for (const m of targets) {
    const q = m.title_en || m.title_latin || m.title_fa;
    let status = 'نامشخص';
    let episodes: number | null = null;
    let nextEp = '—';
    let url = '';
    try {
      const resp = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          query: `query($s: String) { Page(perPage: 1) { media(search: $s, type: ANIME) { status episodes siteUrl nextAiringEpisode { episode airingAt } } } }`,
          variables: { s: q },
        }),
        signal: AbortSignal.timeout(4500),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          data?: {
            Page?: {
              media?: Array<{
                status?: string;
                episodes?: number;
                siteUrl?: string;
                nextAiringEpisode?: { episode?: number; airingAt?: number };
              }>;
            };
          };
        };
        const hit = json.data?.Page?.media?.[0];
        if (hit) {
          const map: Record<string, string> = {
            FINISHED: 'پایان‌یافته',
            RELEASING: 'در حال پخش',
            NOT_YET_RELEASED: 'شروع‌نشده',
            HIATUS: 'توقف موقت',
            CANCELLED: 'لغوشده',
          };
          status = map[hit.status || ''] || hit.status || 'نامشخص';
          episodes = hit.episodes ?? null;
          url = hit.siteUrl || '';
          if (hit.nextAiringEpisode?.episode && hit.nextAiringEpisode?.airingAt) {
            const dt = new Date(hit.nextAiringEpisode.airingAt * 1000);
            nextEp = `قسمت ${hit.nextAiringEpisode.episode} (${dt.toLocaleDateString('fa-IR')})`;
          }
        }
      }
    } catch {
      status = 'عدم دسترسی آنلاین';
    }
    results.push({
      media_id: m.id,
      title: m.title_en,
      title_fa: m.title_fa,
      status,
      episodes,
      have_files: m.file_count,
      next_episode: nextEp,
      site_url: url,
    });
  }
  return { results };
}
