import fs from 'node:fs';
import path from 'node:path';
import { scoreCandidate } from './metadata.ts';
import { savePosterToDisk } from './persistence.ts';
import { isSafePublicHttpUrl } from './sources.ts';

export interface PosterCandidate {
  title: string;
  provider: string;
  external_id: string;
  year: number | null;
  poster_url: string;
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
  _year: number | null = null,
): Promise<{ candidates: PosterCandidate[]; query: string; message: string }> {
  const query = (titleEn || titleFa || '').trim();
  if (!query) {
    return { candidates: [], query: '', message: 'نام اثر برای جست‌وجوی پوستر وارد نشده است.' };
  }

  const candidates: PosterCandidate[] = [];
  const isAnimeLike = ['anime', 'donghua', 'animation', 'cartoon'].includes(mediaType);
  const isMangaLike = ['manhwa', 'manga', 'comics'].includes(mediaType);

  try {
    if (isAnimeLike || isMangaLike) {
      const gqlType = isMangaLike ? 'MANGA' : 'ANIME';
      const resp = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          query: `
            query ($search: String, $type: MediaType) {
              Page(page: 1, perPage: 6) {
                media(search: $search, type: $type) {
                  id
                  title { romaji english }
                  startDate { year }
                  coverImage { large medium }
                  description(asHtml: false)
                }
              }
            }
          `,
          variables: { search: query, type: gqlType },
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          data?: {
            Page?: {
              media?: Array<{
                id: number;
                title?: { romaji?: string; english?: string };
                startDate?: { year?: number };
                coverImage?: { large?: string; medium?: string };
                description?: string;
              }>;
            };
          };
        };
        for (const m of json.data?.Page?.media || []) {
          const title = m.title?.english || m.title?.romaji || query;
          const url = m.coverImage?.large || m.coverImage?.medium || '';
          if (!url) continue;
          candidates.push({
            title,
            provider: 'AniList',
            external_id: String(m.id),
            year: m.startDate?.year ?? null,
            poster_url: url,
            overview: (m.description || '').replace(/<[^>]+>/g, '').slice(0, 220),
            confidence: Math.round(scoreCandidate(query, title)),
          });
        }
      }
    }
  } catch {
    // Gracefully fall back if outbound lookup is unavailable
  }

  if (candidates.length === 0 && (isAnimeLike || isMangaLike)) {
    try {
      const endpoint = isMangaLike ? 'manga' : 'anime';
      const resp = await fetch(
        `https://kitsu.io/api/edge/${endpoint}?filter[text]=${encodeURIComponent(query)}&page[limit]=6`,
        { signal: AbortSignal.timeout(5000) },
      );
      if (resp.ok) {
        const json = (await resp.json()) as {
          data?: Array<{
            id: string;
            attributes?: {
              canonicalTitle?: string;
              startDate?: string;
              synopsis?: string;
              posterImage?: { medium?: string; original?: string };
            };
          }>;
        };
        for (const item of json.data || []) {
          const title = item.attributes?.canonicalTitle || query;
          const url = item.attributes?.posterImage?.medium || item.attributes?.posterImage?.original || '';
          if (!url) continue;
          const yr = item.attributes?.startDate ? Number(item.attributes.startDate.slice(0, 4)) : null;
          candidates.push({
            title,
            provider: 'Kitsu',
            external_id: item.id,
            year: yr || null,
            poster_url: url,
            overview: (item.attributes?.synopsis || '').slice(0, 220),
            confidence: Math.round(scoreCandidate(query, title)),
          });
        }
      }
    } catch {
      // ignore network error
    }
  }

  candidates.sort((a, b) => b.confidence - a.confidence);
  return {
    candidates,
    query,
    message: candidates.length
      ? `${candidates.length} پوستر پیشنهادی پیدا شد.`
      : 'پوستری در جست‌وجوی آنلاین پیدا نشد. می‌توانید پوستر را دستی بارگذاری کنید.',
  };
}
