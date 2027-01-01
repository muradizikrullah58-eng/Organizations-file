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
      signal: AbortSignal.timeout(2200),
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

  // 2. Run valamoviez.org / mymoviz.co / custom sites in parallel with AniList/IMDb/TVMaze/Kitsu/TMDB
  const wpSites = ordered.filter((src) => src !== 'telegram').slice(0, 4);
  const tmdbKey = (opts.tmdbApiKey || parseLinkWebsText(opts.linkWebsText).tmdbKey || '').trim();

  const [wpSettled, catalogResp] = await Promise.all([
    Promise.allSettled(wpSites.map((src) => queryWordPressSearch(src, query))),
    import('./online.ts').then((mod) =>
      mod.searchOnlineCatalog(query, { tmdbApiKey: tmdbKey, limit: 6 }),
    ).catch(() => null),
  ]);

  for (const s of wpSettled) {
    if (s.status === 'fulfilled' && s.value) results.push(s.value);
  }

  if (catalogResp && catalogResp.results.length) {
    for (const r of catalogResp.results) {
      results.push({
        source: r.provider.toLowerCase(),
        title_en: r.title_en,
        title_fa: r.title_fa,
        year: r.year,
        url: r.external_url,
        poster_url: r.poster_url,
        confidence: r.confidence,
        standard_folder_name: r.standard_folder_name,
      });
    }
  }

  return { ordered_sources: ordered, results, best: results[0] || null };
}
