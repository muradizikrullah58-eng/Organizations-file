import { scoreCandidate } from './metadata.ts';

export interface PosterCandidate {
  title: string;
  provider: string;
  external_id: string;
  year: number | null;
  poster_url: string;
  overview: string;
  confidence: number;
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
