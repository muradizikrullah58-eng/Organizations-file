import fs from 'node:fs';
import path from 'node:path';
import { searchOnlineCatalog } from './online.ts';
import { savePosterToDisk } from './persistence.ts';
import { isSafePublicHttpUrl } from './sources.ts';

export interface PosterCandidate {
  title: string;
  provider: string;
  source: string;
  external_id: string;
  year: number | null;
  poster_url: string;
  proxy_poster_url: string;
  overview: string;
  confidence: number;
}

const LOCAL_POSTER_NAMES = [
  'poster.jpg',
  'poster.jpeg',
  'poster.png',
  'poster.webp',
  'cover.jpg',
  'cover.jpeg',
  'cover.png',
  'cover.webp',
  'folder.jpg',
  'folder.png',
];

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** Step 1 of poster priority: always check poster.jpg / cover.jpg inside the series folder first. */
export function findLocalPosterInFolder(folderPath: string): {
  fullPath: string;
  fileName: string;
  mimeType: string;
  data: Buffer;
} | null {
  if (!folderPath || !fs.existsSync(folderPath)) return null;
  for (const name of LOCAL_POSTER_NAMES) {
    const candidate = path.join(folderPath, name);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const size = fs.statSync(candidate).size;
        if (size > 0 && size <= 10 * 1024 * 1024) {
          const ext = path.extname(name).toLowerCase();
          return {
            fullPath: candidate,
            fileName: name,
            mimeType: MIME_BY_EXT[ext] || 'image/jpeg',
            data: fs.readFileSync(candidate),
          };
        }
      }
    } catch {
      // ignore unreadable file
    }
  }
  return null;
}

/** Downloads an online poster safely and caches it locally in <dataDir>/posters/ for offline viewing. */
export async function downloadAndCachePoster(
  posterUrl: string,
  mediaId: number,
  dataDir: string,
): Promise<{ fileName: string; fullPath: string; mimeType: string; sizeBytes: number }> {
  if (!isSafePublicHttpUrl(posterUrl)) {
    throw new Error('آدرس تصویر نامعتبر یا غیرمجاز است.');
  }
  const resp = await fetch(posterUrl, {
    headers: { 'User-Agent': 'SmartMediaArchiveManager/2' },
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    throw new Error(`دانلود پوستر ناموفق بود (HTTP ${resp.status}).`);
  }
  const contentType = (resp.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
  if (!contentType.startsWith('image/')) {
    throw new Error('لینک انتخاب‌شده یک فایل تصویر معتبر نیست.');
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
    throw new Error('حجم تصویر باید بین ۱ بایت تا ۱۰ مگابایت باشد.');
  }
  const saved = savePosterToDisk(dataDir, mediaId, buf, contentType);
  return { ...saved, sizeBytes: buf.length };
}

export async function searchPosterCandidates(
  titleEn: string,
  titleFa: string,
  mediaType = 'anime',
  year: number | null = null,
  tmdbApiKey = '',
): Promise<{ candidates: PosterCandidate[]; query: string; message: string }> {
  const query = (titleEn || titleFa || '').trim();
  if (!query) {
    return { candidates: [], query: '', message: 'نام اثر برای جست‌وجوی پوستر وارد نشده است.' };
  }

  const res = await searchOnlineCatalog(query, {
    mediaType,
    year,
    tmdbApiKey,
    limit: 10,
  });

  const candidates: PosterCandidate[] = res.results
    .filter((r) => Boolean(r.poster_url))
    .map((r) => ({
      title: r.title_en,
      provider: r.provider,
      source: r.provider,
      external_id: r.id,
      year: r.year,
      poster_url: r.poster_url,
      proxy_poster_url: r.proxy_poster_url,
      overview: r.overview,
      confidence: r.confidence,
    }));

  if (!candidates.length && titleFa && titleEn && titleFa.trim() !== titleEn.trim()) {
    const resFa = await searchOnlineCatalog(titleFa.trim(), { mediaType, year, tmdbApiKey, limit: 8 });
    for (const r of resFa.results) {
      if (!r.poster_url) continue;
      candidates.push({
        title: r.title_en,
        provider: r.provider,
        source: r.provider,
        external_id: r.id,
        year: r.year,
        poster_url: r.poster_url,
        proxy_poster_url: r.proxy_poster_url,
        overview: r.overview,
        confidence: r.confidence,
      });
    }
  }

  candidates.sort((a, b) => b.confidence - a.confidence);
  return {
    candidates,
    query: res.resolved_query || query,
    message: candidates.length
      ? `${candidates.length} پوستر پیشنهادی پیدا شد.`
      : res.offline
        ? 'اتصال اینترنت در دسترس نیست. می‌توانید پوستر را دستی بارگذاری کنید.'
        : 'پوستری در جست‌وجوی آنلاین پیدا نشد. می‌توانید پوستر را دستی بارگذاری کنید.',
  };
}
