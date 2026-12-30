import net from 'node:net';
import { formatStandardFolderName } from './metadata.ts';

export interface LinkWebsConfig {
  sites: string[];
  tmdbKey: string;
}

export interface SourceLookupResult {
  source: string;
  title_en: string;
  title_fa: string;
  year: number | null;
  url: string;
  poster_url: string;
  confidence: number;
  standard_folder_name: string;
}

const PRIVATE_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|\[::1\]|169\.254\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)$/i;

export function isSafePublicHttpUrl(rawUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = u.hostname.toLowerCase();
  if (!host || PRIVATE_HOST_RE.test(host)) return false;
  if (net.isIPv4(host) || net.isIPv6(host)) {
    if (host.startsWith('10.') || host.startsWith('127.') || host.startsWith('169.254.') || host.startsWith('192.168.')) {
      return false;
    }
    if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
      return false;
    }
  }
  return true;
}

export function parseLinkWebsText(rawText: string): LinkWebsConfig {
  const sites: string[] = [];
  let tmdbKey = '';
  const seen = new Set<string>();

  for (const rawLine of String(rawText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    const tmdbMatch = line.match(/^tmdb(?:_api)?_key\s*=\s*(.+)$/i);
    if (tmdbMatch) {
      tmdbKey = tmdbMatch[1].trim();
      continue;
    }

    const withProto = /^https?:\/\//i.test(line) ? line : `https://${line}`;
    try {
      const u = new URL(withProto);
      if (isSafePublicHttpUrl(u.origin)) {
        const cleanOrigin = u.origin.replace(/\/+$/, '');
        if (!seen.has(cleanOrigin.toLowerCase())) {
          seen.add(cleanOrigin.toLowerCase());
          sites.push(cleanOrigin);
        }
      }
    } catch {
      // ignore invalid lines
    }
  }

  return { sites, tmdbKey };
}

/** Builds the strict anime_all.py lookup priority list:
 *  Telegram -> valamoviez.org -> mymoviz.co -> custom sites from link_webs.txt
 */
export function buildOrderedSources(linkWebsText: string): string[] {
  const parsed = parseLinkWebsText(linkWebsText);
  const fixedDefaults = ['https://valamoviez.org', 'https://mymoviz.co'];
  const out: string[] = ['telegram'];
  const seen = new Set<string>(['telegram']);

  for (const u of [...fixedDefaults, ...parsed.sites]) {
    const norm = u.replace(/\/+$/, '').toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(u.replace(/\/+$/, ''));
    }
  }
  return out;
}

async function queryWordPressSearch(baseUrl: string, query: string): Promise<SourceLookupResult | null> {
  if (!isSafePublicHttpUrl(baseUrl)) return null;
  const searchUrl = `${baseUrl}/wp-json/wp/v2/search?search=${encodeURIComponent(query)}&per_page=3`;
  if (!isSafePublicHttpUrl(searchUrl)) return null;

  try {
    const resp = await fetch(searchUrl, {
      headers: { Accept: 'application/json', 'User-Agent': 'SmartMediaArchiveManager/2' },
      signal: AbortSignal.timeout(4500),
    });
    if (!resp.ok) return null;
    const rows = (await resp.json()) as Array<{ title?: string; url?: string }>;
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const first = rows[0];
    const title = String(first.title || '').replace(/<[^>]+>/g, '').trim();
    const yrMatch = title.match(/\b(19\d{2}|20[0-3]\d)\b/);
    const year = yrMatch ? Number(yrMatch[1]) : null;
    const faMatch = title.match(/[\u0600-\u06FF][\u0600-\u06FF\s\u200c]+/);
    const titleFa = faMatch ? faMatch[0].trim() : '';
    const titleEn = title
      .replace(/[\u0600-\u06FF\u200c]+/g, ' ')
      .replace(/\b(19\d{2}|20[0-3]\d)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || query;
    const hostLabel = new URL(baseUrl).hostname;

    return {
      source: hostLabel,
      title_en: titleEn,
      title_fa: titleFa,
      year,
      url: String(first.url || baseUrl),
      poster_url: '',
      confidence: 70,
      standard_folder_name: formatStandardFolderName(titleEn, titleFa, year),
    };
  } catch {
    return null;
  }
}

export async function lookupTitleAcrossSources(opts: {
  query: string;
  linkWebsText: string;
  telegramSearchFn?: (q: string) => Promise<SourceLookupResult | null>;
  tmdbApiKey?: string;
}): Promise<{
  ordered_sources: string[];
  results: SourceLookupResult[];
  best: SourceLookupResult | null;
}> {
  const query = opts.query.trim();
  const ordered = buildOrderedSources(opts.linkWebsText);
  const results: SourceLookupResult[] = [];
  if (!query) return { ordered_sources: ordered, results, best: null };

  // 1. Telegram first (only when live Telethon helper is connected)
  if (opts.telegramSearchFn) {
    try {
      const tg = await opts.telegramSearchFn(query);
      if (tg) results.push(tg);
    } catch {
      // fall through cleanly to web sources
    }
  }

  // 2. valamoviez.org -> mymoviz.co -> custom sites in link_webs.txt
  for (const src of ordered) {
    if (src === 'telegram') continue;
    const hit = await queryWordPressSearch(src, query);
    if (hit) results.push(hit);
    if (results.length >= 4) break;
  }

  // 3. AniList fallback for reliable year / official title / vertical poster
  try {
    const resp = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        query: `query ($search: String) { Page(page:1, perPage:3) { media(search:$search) { id title { english romaji } startDate { year } coverImage { large } siteUrl } } }`,
        variables: { search: query },
      }),
      signal: AbortSignal.timeout(4500),
    });
    if (resp.ok) {
      const json = (await resp.json()) as {
        data?: {
          Page?: {
            media?: Array<{
              title?: { english?: string; romaji?: string };
              startDate?: { year?: number };
              coverImage?: { large?: string };
              siteUrl?: string;
            }>;
          };
        };
      };
      const m = json.data?.Page?.media?.[0];
      if (m) {
        const en = m.title?.english || m.title?.romaji || query;
        const yr = m.startDate?.year ?? null;
        results.push({
          source: 'anilist.co',
          title_en: en,
          title_fa: '',
          year: yr,
          url: m.siteUrl || '',
          poster_url: m.coverImage?.large || '',
          confidence: 80,
          standard_folder_name: formatStandardFolderName(en, '', yr),
        });
      }
    }
  } catch {
    // offline safe
  }

  // 4. Optional TMDB fallback when configured
  const tmdbKey = (opts.tmdbApiKey || parseLinkWebsText(opts.linkWebsText).tmdbKey || '').trim();
  if (tmdbKey) {
    try {
      const tmdbUrl = `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(tmdbKey)}&query=${encodeURIComponent(query)}&language=fa-IR`;
      const resp = await fetch(tmdbUrl, { signal: AbortSignal.timeout(4500) });
      if (resp.ok) {
        const json = (await resp.json()) as {
          results?: Array<{
            title?: string;
            name?: string;
            original_title?: string;
            original_name?: string;
            release_date?: string;
            first_air_date?: string;
            poster_path?: string;
            id?: number;
          }>;
        };
        const r = json.results?.[0];
        if (r) {
          const en = r.original_title || r.original_name || query;
          const faCandidate = r.title || r.name || '';
          const titleFa = /[\u0600-\u06FF]/.test(faCandidate) ? faCandidate : '';
          const dateStr = r.release_date || r.first_air_date || '';
          const year = dateStr.length >= 4 ? Number(dateStr.slice(0, 4)) : null;
          results.push({
            source: 'themoviedb.org',
            title_en: en,
            title_fa: titleFa,
            year,
            url: r.id ? `https://www.themoviedb.org/${r.id}` : 'https://www.themoviedb.org',
            poster_url: r.poster_path ? `https://image.tmdb.org/t/p/w500${r.poster_path}` : '',
            confidence: 85,
            standard_folder_name: formatStandardFolderName(en, titleFa, year),
          });
        }
      }
    } catch {
      // offline safe
    }
  }

  return { ordered_sources: ordered, results, best: results[0] || null };
}
