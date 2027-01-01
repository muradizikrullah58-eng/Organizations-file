import { formatStandardFolderName, normalizeForSearch, scoreCandidate } from './metadata.ts';
import { isSafePublicHttpUrl } from './sources.ts';

export interface OnlineSearchResult {
  id: string;
  provider: 'IMDb' | 'AniList' | 'TVMaze' | 'Kitsu' | 'TMDB' | 'Wikipedia';
  title_en: string;
  title_fa: string;
  title_romaji: string;
  year: number | null;
  media_type: string;
  poster_url: string;
  proxy_poster_url: string;
  overview: string;
  external_url: string;
  confidence: number;
  standard_folder_name: string;
}

export interface OnlineSearchResponse {
  query: string;
  resolved_query: string;
  translated_from_fa: boolean;
  results: OnlineSearchResult[];
  total: number;
  offline: boolean;
  elapsed_ms: number;
  cached: boolean;
  message: string;
}

const PERSIAN_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const USER_AGENT = 'SmartMediaArchiveManager/2.0 (desktop-archive-lookup)';

const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const EMPTY_CACHE_TTL_MS = 45 * 1000;
const MAX_SEARCH_CACHE = 200;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const searchCache = new Map<string, CacheEntry<OnlineSearchResponse>>();
const faResolveCache = new Map<string, CacheEntry<{ titleEn: string; titleFa: string; thumbUrl: string } | null>>();
const inFlightSearches = new Map<string, Promise<OnlineSearchResponse>>();

interface ProxyImageEntry {
  data: Buffer;
  mimeType: string;
  expiresAt: number;
}

const IMAGE_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_IMAGE_CACHE_COUNT = 80;
const MAX_IMAGE_CACHE_BYTES = 24 * 1024 * 1024;
const proxyImageCache = new Map<string, ProxyImageEntry>();
let proxyImageCacheBytes = 0;

function trimSearchCache(): void {
  if (searchCache.size <= MAX_SEARCH_CACHE) return;
  const now = Date.now();
  for (const [k, v] of searchCache) {
    if (v.expiresAt <= now) searchCache.delete(k);
  }
  while (searchCache.size > MAX_SEARCH_CACHE) {
    const oldest = searchCache.keys().next().value;
    if (oldest === undefined) break;
    searchCache.delete(oldest);
  }
}

function trimImageCache(): void {
  const now = Date.now();
  for (const [k, v] of proxyImageCache) {
    if (v.expiresAt <= now) {
      proxyImageCacheBytes -= v.data.length;
      proxyImageCache.delete(k);
    }
  }
  while (proxyImageCache.size > MAX_IMAGE_CACHE_COUNT || proxyImageCacheBytes > MAX_IMAGE_CACHE_BYTES) {
    const oldest = proxyImageCache.keys().next().value;
    if (oldest === undefined) break;
    const entry = proxyImageCache.get(oldest);
    if (entry) proxyImageCacheBytes -= entry.data.length;
    proxyImageCache.delete(oldest);
  }
}

export function isPersianText(text: string): boolean {
  return PERSIAN_RE.test(text || '');
}

export function buildProxyPosterUrl(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean || !isSafePublicHttpUrl(clean)) return '';
  return `/api/posters/proxy?url=${encodeURIComponent(clean)}`;
}

function stripWikiDisambiguation(title: string): string {
  return String(title || '')
    .replace(/\s*\([^)]*(?:film|movie|tv series|television|series|anime|manga|manhwa|novel|video game|franchise|فیلم|مجموعه تلویزیونی|انیمه|مانگا|سریال)[^)]*\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanHtml(text: string): string {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function mapImdbType(qid?: string): string {
  const q = String(qid || '').toLowerCase();
  if (q === 'movie' || q === 'tvmovie' || q === 'short') return 'movie';
  if (q === 'tvseries' || q === 'tvminiseries' || q === 'tvspecial') return 'tv_series';
  if (q === 'videogame') return 'game';
  return 'other';
}

function mapAniListType(type?: string, country?: string): string {
  if (type === 'MANGA') {
    if (country === 'KR') return 'manhwa';
    return 'manga';
  }
  if (country === 'CN') return 'donghua';
  return 'anime';
}

/** Resolves a Persian query (e.g. "سولو لولینگ", "تلقین", "فرار از زندان", "ارباب حلقه ها") to an official English title via Wikidata (primary) + Wikipedia (fallback). */
export async function resolvePersianToEnglishTitle(
  query: string,
): Promise<{ titleEn: string; titleFa: string; thumbUrl: string } | null> {
  const clean = query.trim();
  if (!clean || !isPersianText(clean)) return null;

  const key = normalizeForSearch(clean);
  const cached = faResolveCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const fromWikidata = async (): Promise<{ titleEn: string; titleFa: string; thumbUrl: string } | null> => {
    try {
      const wdUrl =
        `https://www.wikidata.org/w/api.php?action=wbsearchentities&language=fa&uselang=en&format=json&limit=6&search=${encodeURIComponent(clean)}`;
      const resp = await fetch(wdUrl, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(3000),
      });
      if (!resp.ok) return null;
      const json = (await resp.json()) as {
        search?: Array<{
          label?: string;
          description?: string;
          match?: { text?: string };
        }>;
      };
      const items = (json.search || []).filter((s) => Boolean(s.label && /[A-Za-z]/.test(s.label)));
      if (!items.length) return null;
      const mediaDescRe = /\b(film|movie|television|tv series|series|anime|manga|manhwa|donghua|webtoon|web novel|novel|comic|animated|animation|cartoon|franchise|video game)\b/i;
      const seasonNoiseRe = /,?\s*season\s+\d+/i;
      const ranked = items
        .map((s, idx) => {
          const desc = s.description || '';
          const label = s.label || '';
          let sc = 0;
          if (mediaDescRe.test(desc)) sc += 30;
          if (/film|television series|anime|manga|manhwa|web novel/i.test(desc)) sc += 15;
          if (seasonNoiseRe.test(label)) sc -= 20;
          if (/video game/i.test(desc)) sc -= 5;
          if (s.match?.text) sc += Math.round(scoreCandidate(clean, s.match.text) * 0.25);
          return { s, sc, idx };
        })
        .sort((a, b) => b.sc - a.sc || a.idx - b.idx);
      const best = ranked[0]?.s;
      if (!best?.label) return null;
      return {
        titleEn: stripWikiDisambiguation(best.label),
        titleFa: clean,
        thumbUrl: '',
      };
    } catch {
      return null;
    }
  };

  const fromWikipedia = async (): Promise<{ titleEn: string; titleFa: string; thumbUrl: string } | null> => {
    try {
      const apiUrl =
        `https://fa.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(clean)}` +
        `&gsrlimit=5&prop=langlinks|pageimages&lllang=en&piprop=thumbnail&pithumbsize=400&format=json&origin=*`;
      const resp = await fetch(apiUrl, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(3000),
      });
      if (!resp.ok) return null;
      const json = (await resp.json()) as {
        query?: {
          pages?: Record<
            string,
            {
              index?: number;
              title?: string;
              langlinks?: Array<{ '*': string }>;
              thumbnail?: { source?: string };
            }
          >;
        };
      };
      const pages = Object.values(json.query?.pages || {}).sort(
        (a, b) => (a.index ?? 99) - (b.index ?? 99),
      );
      const mediaHintRe = /\([^)]*(?:فیلم|مجموعه|تلویزیونی|سریال|انیمه|مانگا|مانهوا|دونگهوا|انیمیشن|کارتون|film|movie|tv|series|anime|manga)[^)]*\)/i;
      const noisePageRe = /^(?:\d{4}\s+in\s+|list\s+of\s+|the\s+game\s+awards)/i;
      const ranked = pages
        .filter((p) => {
          const en = p.langlinks?.[0]?.['*'] || '';
          return Boolean(en) && !noisePageRe.test(en.trim());
        })
        .map((p) => {
          const faTitle = stripWikiDisambiguation(p.title || '');
          const enTitle = p.langlinks?.[0]?.['*'] || '';
          const sim = Math.max(scoreCandidate(clean, faTitle), scoreCandidate(clean, p.title || ''));
          const hintBonus = sim >= 70 && mediaHintRe.test(`${p.title || ''} ${enTitle}`) ? 18 : 0;
          return { p, score: sim + hintBonus, idx: p.index ?? 99 };
        })
        .sort((a, b) => b.score - a.score || a.idx - b.idx);
      const best = ranked[0]?.p;
      if (!best?.langlinks?.[0]?.['*']) return null;
      return {
        titleEn: stripWikiDisambiguation(best.langlinks[0]['*']),
        titleFa: stripWikiDisambiguation(best.title || clean),
        thumbUrl: best.thumbnail?.source || '',
      };
    } catch {
      return null;
    }
  };

  const wd = await fromWikidata();
  const resolved = wd || (await fromWikipedia()) || null;

  if (resolved) {
    faResolveCache.set(key, {
      value: resolved,
      expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
    });
  }
  return resolved;
}

async function queryImdbSuggest(query: string, titleFaHint: string): Promise<OnlineSearchResult[]> {
  const norm = query.trim().toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  if (!norm) return [];
  const first = norm[0];
  const url = `https://v3.sg.media-imdb.com/suggestion/${encodeURIComponent(first)}/${encodeURIComponent(norm)}.json`;
  const resp = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(3000),
  });
  if (!resp.ok) return [];
  const json = (await resp.json()) as {
    d?: Array<{
      id?: string;
      l?: string;
      y?: number;
      qid?: string;
      q?: string;
      s?: string;
      i?: { imageUrl?: string };
    }>;
  };
  const out: OnlineSearchResult[] = [];
  for (const row of (json.d || []).slice(0, 8)) {
    const title = String(row.l || '').trim();
    if (!title) continue;
    // Skip pure actor/person records without movie/tv qid
    if (!row.qid && row.id?.startsWith('nm')) continue;
    const rawImg = row.i?.imageUrl || '';
    const thumb = rawImg ? rawImg.replace(/\._V1_.*\./, '._V1_SX450.') : '';
    const year = typeof row.y === 'number' && row.y >= 1900 && row.y <= 2035 ? row.y : null;
    const mtype = mapImdbType(row.qid);
    out.push({
      id: `imdb:${row.id || title}`,
      provider: 'IMDb',
      title_en: title,
      title_fa: titleFaHint,
      title_romaji: '',
      year,
      media_type: mtype,
      poster_url: thumb,
      proxy_poster_url: buildProxyPosterUrl(thumb),
      overview: row.s ? `${row.q ? `${row.q} · ` : ''}${row.s}` : '',
      external_url: row.id ? `https://www.imdb.com/title/${encodeURIComponent(row.id)}/` : 'https://www.imdb.com',
      confidence: Math.round(scoreCandidate(query, title)),
      standard_folder_name: formatStandardFolderName(title, titleFaHint, year),
    });
  }
  return out;
}

async function queryAniList(
  query: string,
  titleFaHint: string,
  preferredType = '',
): Promise<OnlineSearchResult[]> {
  const isManga = ['manhwa', 'manga', 'comics'].includes(preferredType);
  const typeClause = isManga ? ', type: MANGA' : preferredType === 'anime' || preferredType === 'donghua' ? ', type: ANIME' : '';
  const resp = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify({
      query: `
        query ($search: String) {
          Page(page: 1, perPage: 6) {
            media(search: $search${typeClause}) {
              id
              type
              countryOfOrigin
              title { english romaji }
              startDate { year }
              coverImage { large medium }
              description(asHtml: false)
              siteUrl
            }
          }
        }
      `,
      variables: { search: query },
    }),
    signal: AbortSignal.timeout(3200),
  });
  if (!resp.ok) return [];
  const json = (await resp.json()) as {
    data?: {
      Page?: {
        media?: Array<{
          id: number;
          type?: string;
          countryOfOrigin?: string;
          title?: { english?: string; romaji?: string };
          startDate?: { year?: number };
          coverImage?: { large?: string; medium?: string };
          description?: string;
          siteUrl?: string;
        }>;
      };
    };
  };
  const out: OnlineSearchResult[] = [];
  for (const m of json.data?.Page?.media || []) {
    const en = (m.title?.english || m.title?.romaji || '').trim();
    const romaji = (m.title?.romaji || '').trim();
    const posterUrl = m.coverImage?.large || m.coverImage?.medium || '';
    if (!en) continue;
    const year = m.startDate?.year ?? null;
    const conf = Math.round(
      Math.max(
        scoreCandidate(query, en),
        romaji ? scoreCandidate(query, romaji) : 0,
      ),
    );
    out.push({
      id: `anilist:${m.id}`,
      provider: 'AniList',
      title_en: en,
      title_fa: titleFaHint,
      title_romaji: romaji && romaji.toLowerCase() !== en.toLowerCase() ? romaji : '',
      year,
      media_type: mapAniListType(m.type, m.countryOfOrigin),
      poster_url: posterUrl,
      proxy_poster_url: buildProxyPosterUrl(posterUrl),
      overview: cleanHtml(m.description || '').slice(0, 220),
      external_url: m.siteUrl || `https://anilist.co`,
      confidence: conf,
      standard_folder_name: formatStandardFolderName(en, titleFaHint, year),
    });
  }
  return out;
}

async function queryTvMaze(query: string, titleFaHint: string): Promise<OnlineSearchResult[]> {
  const resp = await fetch(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(3000),
  });
  if (!resp.ok) return [];
  const rows = (await resp.json()) as Array<{
    show?: {
      id?: number;
      name?: string;
      premiered?: string;
      summary?: string;
      url?: string;
      type?: string;
      image?: { medium?: string; original?: string };
    };
  }>;
  const out: OnlineSearchResult[] = [];
  for (const row of (rows || []).slice(0, 5)) {
    const s = row.show;
    if (!s?.name) continue;
    const posterUrl = s.image?.medium || s.image?.original || '';
    const year = s.premiered && s.premiered.length >= 4 ? Number(s.premiered.slice(0, 4)) : null;
    out.push({
      id: `tvmaze:${s.id || s.name}`,
      provider: 'TVMaze',
      title_en: s.name,
      title_fa: titleFaHint,
      title_romaji: '',
      year: year && Number.isFinite(year) ? year : null,
      media_type: String(s.type || '').toLowerCase() === 'animation' ? 'animation' : 'tv_series',
      poster_url: posterUrl,
      proxy_poster_url: buildProxyPosterUrl(posterUrl),
      overview: cleanHtml(s.summary || '').slice(0, 220),
      external_url: s.url || 'https://www.tvmaze.com',
      confidence: Math.round(scoreCandidate(query, s.name)),
      standard_folder_name: formatStandardFolderName(s.name, titleFaHint, year),
    });
  }
  return out;
}

async function queryKitsu(
  query: string,
  titleFaHint: string,
  preferredType = '',
): Promise<OnlineSearchResult[]> {
  const endpoint = ['manhwa', 'manga', 'comics'].includes(preferredType) ? 'manga' : 'anime';
  const resp = await fetch(
    `https://kitsu.io/api/edge/${endpoint}?filter[text]=${encodeURIComponent(query)}&page[limit]=5`,
    {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.api+json' },
      signal: AbortSignal.timeout(3000),
    },
  );
  if (!resp.ok) return [];
  const json = (await resp.json()) as {
    data?: Array<{
      id: string;
      attributes?: {
        canonicalTitle?: string;
        slug?: string;
        startDate?: string;
        synopsis?: string;
        posterImage?: { medium?: string; large?: string; original?: string };
      };
    }>;
  };
  const out: OnlineSearchResult[] = [];
  for (const item of json.data || []) {
    const title = (item.attributes?.canonicalTitle || '').trim();
    const posterUrl =
      item.attributes?.posterImage?.medium ||
      item.attributes?.posterImage?.large ||
      item.attributes?.posterImage?.original ||
      '';
    if (!title || !posterUrl) continue;
    const yr = item.attributes?.startDate ? Number(item.attributes.startDate.slice(0, 4)) : null;
    out.push({
      id: `kitsu:${endpoint}:${item.id}`,
      provider: 'Kitsu',
      title_en: title,
      title_fa: titleFaHint,
      title_romaji: '',
      year: yr && Number.isFinite(yr) ? yr : null,
      media_type: endpoint === 'manga' ? 'manga' : 'anime',
      poster_url: posterUrl,
      proxy_poster_url: buildProxyPosterUrl(posterUrl),
      overview: cleanHtml(item.attributes?.synopsis || '').slice(0, 220),
      external_url: item.attributes?.slug ? `https://kitsu.io/${endpoint}/${item.attributes.slug}` : 'https://kitsu.io',
      confidence: Math.round(scoreCandidate(query, title)),
      standard_folder_name: formatStandardFolderName(title, titleFaHint, yr),
    });
  }
  return out;
}

async function queryTmdb(
  query: string,
  titleFaHint: string,
  apiKey: string,
): Promise<OnlineSearchResult[]> {
  if (!apiKey) return [];
  const url = `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(apiKey)}&query=${encodeURIComponent(query)}&language=fa-IR`;
  const resp = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(3000),
  });
  if (!resp.ok) return [];
  const json = (await resp.json()) as {
    results?: Array<{
      id?: number;
      media_type?: string;
      title?: string;
      name?: string;
      original_title?: string;
      original_name?: string;
      release_date?: string;
      first_air_date?: string;
      poster_path?: string;
      overview?: string;
    }>;
  };
  const out: OnlineSearchResult[] = [];
  for (const r of (json.results || []).slice(0, 6)) {
    if (r.media_type === 'person') continue;
    const en = (r.original_title || r.original_name || r.title || r.name || '').trim();
    if (!en) continue;
    const faCandidate = (r.title || r.name || '').trim();
    const titleFa = isPersianText(faCandidate) ? faCandidate : titleFaHint;
    const dateStr = r.release_date || r.first_air_date || '';
    const year = dateStr.length >= 4 ? Number(dateStr.slice(0, 4)) : null;
    const posterUrl = r.poster_path ? `https://image.tmdb.org/t/p/w500${r.poster_path}` : '';
    out.push({
      id: `tmdb:${r.media_type || 'm'}:${r.id}`,
      provider: 'TMDB',
      title_en: en,
      title_fa: titleFa,
      title_romaji: '',
      year: year && Number.isFinite(year) ? year : null,
      media_type: r.media_type === 'tv' ? 'tv_series' : 'movie',
      poster_url: posterUrl,
      proxy_poster_url: buildProxyPosterUrl(posterUrl),
      overview: cleanHtml(r.overview || '').slice(0, 220),
      external_url: r.id ? `https://www.themoviedb.org/${r.media_type || 'movie'}/${r.id}` : 'https://www.themoviedb.org',
      confidence: Math.round(scoreCandidate(query, en)) + 4,
      standard_folder_name: formatStandardFolderName(en, titleFa, year),
    });
  }
  return out;
}

function dedupeAndRankOnlineResults(
  items: OnlineSearchResult[],
  query: string,
  preferredType: string,
  limit: number,
): OnlineSearchResult[] {
  const bestByKey = new Map<string, OnlineSearchResult>();
  for (const item of items) {
    const key = `${normalizeForSearch(item.title_en).replace(/\s+/g, '')}|${item.year || ''}`;
    if (!key || key === '|') continue;
    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, item);
      continue;
    }
    const existingScore = (existing.poster_url ? 20 : 0) + existing.confidence + (existing.provider === 'AniList' && ['anime', 'manhwa', 'manga', 'donghua'].includes(preferredType) ? 8 : 0);
    const nextScore = (item.poster_url ? 20 : 0) + item.confidence + (item.provider === 'AniList' && ['anime', 'manhwa', 'manga', 'donghua'].includes(preferredType) ? 8 : 0);
    if (nextScore > existingScore) {
      if (!item.title_fa && existing.title_fa) item.title_fa = existing.title_fa;
      if (!item.overview && existing.overview) item.overview = existing.overview;
      bestByKey.set(key, item);
    } else if (!existing.poster_url && item.poster_url) {
      existing.poster_url = item.poster_url;
      existing.proxy_poster_url = item.proxy_poster_url;
    } else if (!existing.title_fa && item.title_fa) {
      existing.title_fa = item.title_fa;
    }
  }

  const ranked = Array.from(bestByKey.values()).map((r) => {
    let bonus = 0;
    if (r.poster_url) bonus += 16;
    if (preferredType && r.media_type === preferredType) bonus += 10;
    if (r.provider === 'IMDb' && ['movie', 'tv_series'].includes(preferredType)) bonus += 6;
    if (r.provider === 'AniList' && ['anime', 'donghua', 'manhwa', 'manga'].includes(preferredType)) bonus += 8;
    const baseScore = Math.max(r.confidence, Math.round(scoreCandidate(query, r.title_en)));
    return { item: r, rankScore: baseScore + bonus };
  });

  ranked.sort((a, b) => b.rankScore - a.rankScore || (b.item.year || 0) - (a.item.year || 0));
  return ranked.slice(0, limit).map((x) => x.item);
}

/**
 * Automatically searches real online databases in parallel (IMDb, AniList, TVMaze, Kitsu, optional TMDB)
 * with automatic Persian->English title resolution via Wikipedia langlinks and fast in-memory caching.
 */
export async function searchOnlineCatalog(
  rawQuery: string,
  opts: { mediaType?: string; tmdbApiKey?: string; limit?: number; year?: number | null } = {},
): Promise<OnlineSearchResponse> {
  const started = Date.now();
  const query = String(rawQuery || '').trim();
  const mediaType = String(opts.mediaType || '').trim();
  const limit = Math.max(1, Math.min(20, Number(opts.limit || 10)));
  const tmdbKey = String(opts.tmdbApiKey || '').trim();

  if (!query || query.length < 2) {
    return {
      query,
      resolved_query: query,
      translated_from_fa: false,
      results: [],
      total: 0,
      offline: false,
      elapsed_ms: Date.now() - started,
      cached: false,
      message: 'حداقل ۲ حرف برای جست‌وجوی آنلاین وارد کنید.',
    };
  }

  const cacheKey = `${normalizeForSearch(query)}|${mediaType}|${limit}|${tmdbKey ? 't' : 'n'}`;
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.value, cached: true, elapsed_ms: Date.now() - started };
  }

  const inflight = inFlightSearches.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<OnlineSearchResponse> => {
    let resolvedQuery = query;
    let titleFaHint = isPersianText(query) ? query : '';
    let translatedFromFa = false;
    let wikiFallback: OnlineSearchResult | null = null;

    if (isPersianText(query)) {
      const faResolved = await resolvePersianToEnglishTitle(query);
      if (faResolved?.titleEn) {
        resolvedQuery = faResolved.titleEn;
        titleFaHint = faResolved.titleFa || query;
        translatedFromFa = true;
        if (faResolved.thumbUrl) {
          wikiFallback = {
            id: `wiki:${faResolved.titleEn}`,
            provider: 'Wikipedia',
            title_en: faResolved.titleEn,
            title_fa: titleFaHint,
            title_romaji: '',
            year: null,
            media_type: mediaType || 'other',
            poster_url: faResolved.thumbUrl,
            proxy_poster_url: buildProxyPosterUrl(faResolved.thumbUrl),
            overview: '',
            external_url: `https://en.wikipedia.org/wiki/${encodeURIComponent(faResolved.titleEn.replace(/\s+/g, '_'))}`,
            confidence: 74,
            standard_folder_name: formatStandardFolderName(faResolved.titleEn, titleFaHint, null),
          };
        }
      }
    }

    const providers: Array<Promise<OnlineSearchResult[]>> = [
      queryImdbSuggest(resolvedQuery, titleFaHint),
      queryAniList(resolvedQuery, titleFaHint, mediaType),
      queryTvMaze(resolvedQuery, titleFaHint),
    ];
    if (['anime', 'donghua', 'manhwa', 'manga', 'comics', ''].includes(mediaType)) {
      providers.push(queryKitsu(resolvedQuery, titleFaHint, mediaType));
    }
    if (tmdbKey) {
      providers.push(queryTmdb(resolvedQuery, titleFaHint, tmdbKey));
    }

    const settled = await Promise.allSettled(providers);
    let anyFulfilled = false;
    const collected: OnlineSearchResult[] = [];
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        anyFulfilled = true;
        collected.push(...s.value);
      }
    }
    if (!collected.length && wikiFallback) {
      collected.push(wikiFallback);
      anyFulfilled = true;
    }

    const results = dedupeAndRankOnlineResults(collected, resolvedQuery, mediaType, limit);
    const offline = !anyFulfilled && results.length === 0;
    const out: OnlineSearchResponse = {
      query,
      resolved_query: resolvedQuery,
      translated_from_fa: translatedFromFa,
      results,
      total: results.length,
      offline,
      elapsed_ms: Date.now() - started,
      cached: false,
      message: offline
        ? 'اتصال به اینترنت برقرار نشد. فقط نتایج محلی نمایش داده شدند.'
        : results.length
          ? `${results.length} نتیجهٔ آنلاین با پوستر پیدا شد.`
          : 'نتیجه‌ای در منابع آنلاین پیدا نشد.',
    };

    if (!offline && !(results.length === 0 && isPersianText(query) && !translatedFromFa)) {
      searchCache.set(cacheKey, {
        value: out,
        expiresAt: Date.now() + (results.length ? SEARCH_CACHE_TTL_MS : EMPTY_CACHE_TTL_MS),
      });
      trimSearchCache();
    }
    return out;
  })();

  inFlightSearches.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightSearches.delete(cacheKey);
  }
}

export async function findBestOnlinePosterUrl(
  titleEn: string,
  titleFa: string,
  mediaType = 'other',
  year: number | null = null,
  tmdbApiKey = '',
): Promise<{ posterUrl: string; provider: string; titleEn: string; year: number | null } | null> {
  const query = (titleEn || titleFa || '').trim();
  if (!query || query.length < 2) return null;
  const res = await searchOnlineCatalog(query, { mediaType, tmdbApiKey, limit: 6, year });
  const withPoster = res.results.filter((r) => Boolean(r.poster_url) && isSafePublicHttpUrl(r.poster_url));
  if (!withPoster.length) return null;
  if (year) {
    const exactYear = withPoster.find((r) => r.year === year && r.confidence >= 60);
    if (exactYear) {
      return {
        posterUrl: exactYear.poster_url,
        provider: exactYear.provider,
        titleEn: exactYear.title_en,
        year: exactYear.year,
      };
    }
  }
  const best = withPoster[0];
  return {
    posterUrl: best.poster_url,
    provider: best.provider,
    titleEn: best.title_en,
    year: best.year,
  };
}

/** SSRF-safe cached proxy for external poster images so they load reliably inside the browser/iframe. */
export async function fetchProxiedPosterImage(
  rawUrl: string,
): Promise<{ data: Buffer; mimeType: string; cached: boolean }> {
  const cleanUrl = String(rawUrl || '').trim();
  if (!isSafePublicHttpUrl(cleanUrl)) {
    throw new Error('آدرس تصویر نامعتبر یا غیرمجاز است.');
  }

  const cached = proxyImageCache.get(cleanUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return { data: cached.data, mimeType: cached.mimeType, cached: true };
  }

  const resp = await fetch(cleanUrl, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
    },
    signal: AbortSignal.timeout(5500),
  });
  if (!resp.ok) {
    throw new Error(`دریافت پوستر ناموفق بود (HTTP ${resp.status}).`);
  }
  const mimeType = (resp.headers.get('content-type') || 'image/jpeg').toLowerCase().split(';')[0].trim();
  if (!mimeType.startsWith('image/')) {
    throw new Error('لینک انتخاب‌شده تصویر معتبر نیست.');
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  if (!buf.length || buf.length > 5 * 1024 * 1024) {
    throw new Error('حجم تصویر خارج از محدودهٔ مجاز است.');
  }

  proxyImageCache.set(cleanUrl, {
    data: buf,
    mimeType,
    expiresAt: Date.now() + IMAGE_CACHE_TTL_MS,
  });
  proxyImageCacheBytes += buf.length;
  trimImageCache();

  return { data: buf, mimeType, cached: false };
}
