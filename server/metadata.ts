import path from 'path';
import {
  ARCHIVE_EXTENSIONS,
  AUDIO_EXTENSIONS,
  BOOK_EXTENSIONS,
  GAME_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from './config.ts';

const DIGIT_MAP: Record<string, string> = {
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

const ARABIC_CHAR_MAP: Record<string, string> = {
  'ي': 'ی',
  'ى': 'ی',
  'ك': 'ک',
  'ؤ': 'و',
  'إ': 'ا',
  'أ': 'ا',
  'آ': 'ا',
  'ة': 'ه',
  '\u200c': ' ',
  '\u200f': '',
  '\u200e': '',
  '\ufeff': '',
};

const PERSIAN_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const LATIN_CHAR_RE = /[A-Za-z]/;

const QUALITY_RE = /(?<![A-Za-z0-9])(2160p|4k|uhd|1440p|1080p|1080i|720p|540p|480p|360p|240p)(?![A-Za-z0-9])/i;
const CODEC_TAG_RE = /(?<![A-Za-z0-9])(x264|x265|h\.?264|h\.?265|hevc|av1|10bit|8bit|bluray|bdrip|web-?dl|webrip|hdr10?|aac|flac|dual[-_\s]?audio|multi[-_\s]?sub|hardsub|softsub|sub|farsisub|dub|farsi|persian)(?![A-Za-z0-9])/gi;
const YEAR_RE = /(?<!\d)(19\d{2}|20[0-3]\d)(?!\d)/;
const SXXEYY_RE = /(?<![A-Za-z0-9])S(\d{1,2})\s*[.\-_ ]?\s*E(?:P)?(\d{1,4})(?![0-9])/i;
const SEASON_WORD_RE = /(?:season|فصل)\s*[.\-_ ]?\s*(\d{1,2})(?!\d)/i;
const ORDINAL_SEASON_RE = /\b(\d{1,2})(?:st|nd|rd|th)\s+season\b/i;
const SEASON_SHORT_RE = /(?<![A-Za-z0-9])S(\d{1,2})(?![A-Za-z0-9])/i;
const PART_RE = /(?:part|cour|بخش|پارت)\s*[.\-_ ]?\s*(\d{1,2})(?!\d)/i;
const CHAPTER_RE = /(?:chapter|chap|ch\.?|چپتر|فصل\s*مانهوا)\s*[.\-_ ]?\s*(\d{1,4}(?:\.\d{1,2})?)(?!\d)/i;
const EPISODE_WORD_RE = /(?:episode|ep\.?|قسمت)\s*[.\-_ ]?\s*(\d{1,4})(?!\d)/i;
const EPISODE_SHORT_RE = /(?<![A-Za-z0-9])E(\d{1,4})(?!\d)/i;
const BRACKET_NUM_RE = /[\[(](\d{2,4})[\])]/;
const DASH_EPISODE_RE = /\s[-–—]\s*(\d{1,4})(?=\s|$|\[|\(|\.)/;
const ABS_EPISODE_RE = /(?<![A-Za-z0-9])(?:abs\.?|#)\s*(\d{1,4})(?!\d)/i;
const NOISE_WORD_RE = /\b(?:farsi|persian|sub|dub|end|complete|final|uncensored|remastered|extended|special|ova|ona|batch|collection)\b/gi;
const RELEASE_GROUP_RE = /^\s*\[[^\]]{1,25}\]\s*(?=[A-Za-z\u0600-\u06FF])/;
const SPACE_RE = /\s+/g;

const DOUBLE_EPISODE_RE = /(?<![A-Za-z0-9])(?:S(\d{1,2})\s*[.\-_ ]?\s*)?E(?:P)?(\d{1,4})\s*(?:[-–—~]|E)\s*(?:E(?:P)?)?(\d{1,4})(?!\d)/i;
const VERSION_TAG_RE = /(?<![A-Za-z])v([2-9])(?![A-Za-z0-9])/i;
const SPECIAL_TYPE_RE = /(?<![A-Za-z0-9])(ova|ona|oad|special|sp|nced|ncop)(?![A-Za-z0-9])/i;
const SUB_EXTS = new Set(['.srt', '.ass', '.ssa', '.vtt', '.sub', '.idx']);

export interface ParsedMedia {
  raw_name: string;
  title_en: string;
  title_fa: string;
  extra_aliases: string[];
  year: number | null;
  season: number | null;
  episode: number | null;
  episode_end: number | null;
  abs_episode: number | null;
  part: number | null;
  chapter: number | null;
  version: number | null;
  special_type: 'ova' | 'ona' | 'special' | 'movie' | null;
  is_subtitle: boolean;
  is_archive_bundle: boolean;
  quality: string;
  extension: string;
  media_type_hint: string;
}

export function sanitizeWindowsName(name: string): string {
  return String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
}

export function formatStandardFolderName(
  titleEn: string,
  titleFa: string,
  year: number | null,
): string {
  const en = sanitizeWindowsName(titleEn);
  const fa = sanitizeWindowsName(titleFa);
  const yr = year && year >= 1900 && year <= 2039 ? `[${year}]` : '';
  if (en && fa && yr) return `${en}&${fa} ${yr}`;
  if (en && fa) return `${en}&${fa}`;
  if (en && yr) return `${en} ${yr}`;
  if (fa && yr) return `${fa} ${yr}`;
  return en || fa || 'Untitled';
}

export function normalizePersian(text: string): string {
  if (!text) return '';
  let out = '';
  for (const ch of text) {
    out += DIGIT_MAP[ch] ?? ARABIC_CHAR_MAP[ch] ?? ch;
  }
  return out.replace(SPACE_RE, ' ').trim();
}

export function normalizeForSearch(text: string): string {
  if (!text) return '';
  return normalizePersian(text)
    .toLowerCase()
    .replace(/[\[\](){}._\-–—&+=:;,/\\|!?"'~`@#$%^*<>]+/g, ' ')
    .replace(SPACE_RE, ' ')
    .trim();
}

export function compactKey(text: string): string {
  return normalizeForSearch(text).replace(/\s+/g, '');
}

export function cleanPathTail(p: string): string {
  return p.replace(/[\\/]+$/, '');
}

export function detectLanguage(text: string): 'fa' | 'en' | 'mixed' | 'other' {
  const hasFa = PERSIAN_CHAR_RE.test(text);
  const hasEn = LATIN_CHAR_RE.test(text);
  if (hasFa && hasEn) return 'mixed';
  if (hasFa) return 'fa';
  if (hasEn) return 'en';
  return 'other';
}

function stripExtension(name: string, isFile: boolean): [string, string] {
  if (!isFile) return [name, ''];
  const ext = path.extname(name).toLowerCase();
  const known =
    VIDEO_EXTENSIONS.has(ext) ||
    ARCHIVE_EXTENSIONS.has(ext) ||
    BOOK_EXTENSIONS.has(ext) ||
    AUDIO_EXTENSIONS.has(ext) ||
    GAME_EXTENSIONS.has(ext) ||
    ['.srt', '.ass', '.ssa', '.vtt', '.sub', '.idx', '.jpg', '.jpeg', '.png', '.webp'].includes(ext);
  if (known) return [name.slice(0, -ext.length), ext];
  return [name, ''];
}

function cleanTitleFragment(text: string): string {
  return text
    .replace(CODEC_TAG_RE, ' ')
    .replace(NOISE_WORD_RE, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/^[-\s–—_=+&()\[\]]+|[-\s–—_=+&()\[\]]+$/g, '')
    .replace(SPACE_RE, ' ')
    .trim();
}

function isNoiseOnly(text: string): boolean {
  const c = compactKey(text);
  if (!c) return true;
  if (/^\d+$/.test(c)) return true;
  return ['sub', 'dub', 'farsi', 'persian', 'end', 'final', 'complete', 'hd', 'fhd', 'uhd', 'raw'].includes(c);
}

function dedupePreserve(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const cleaned = item.trim();
    const k = compactKey(cleaned);
    if (cleaned && k && !seen.has(k)) {
      seen.add(k);
      out.push(cleaned);
    }
  }
  return out;
}

function splitBilingualParts(text: string): [string[], string[]] {
  const rawSegments = text
    .replace(/[\[\]()]/g, ' | ')
    .replace(/[&=]/g, ' | ')
    .split('|')
    .map((s) => cleanTitleFragment(s))
    .filter((s) => s && !isNoiseOnly(s));

  const enParts: string[] = [];
  const faParts: string[] = [];

  for (const seg of rawSegments) {
    const lang = detectLanguage(seg);
    if (lang === 'en') {
      enParts.push(seg);
    } else if (lang === 'fa') {
      faParts.push(seg);
    } else if (lang === 'mixed') {
      const enFrag = cleanTitleFragment(seg.replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g, ' '));
      const faFrag = cleanTitleFragment(seg.replace(/[A-Za-z]+/g, ' '));
      if (enFrag && !isNoiseOnly(enFrag)) enParts.push(enFrag);
      if (faFrag && !isNoiseOnly(faFrag)) faParts.push(faFrag);
    }
  }

  return [dedupePreserve(enParts), dedupePreserve(faParts)];
}

export function inferMediaType(
  filename: string,
  ext: string,
  parentPath = '',
  hasChapter = false,
): string {
  const ctx = normalizeForSearch(`${parentPath} ${filename}`);
  const extL = ext.toLowerCase();
  const keywordRules: Array<[string, string[]]> = [
    ['donghua', ['donghua', 'دونگهوا', 'دانگهوا', 'chinese anime', 'انیمیشن چینی']],
    ['manhwa', ['manhwa', 'مانهوا', 'webtoon', 'وبتون']],
    ['manga', ['manga', 'مانگا']],
    ['comics', ['comic', 'comics', 'کمیک', 'کامیک']],
    ['anime', ['anime', 'انیمه', 'انیمیشن ژاپنی']],
    ['cartoon', ['cartoon', 'کارتون']],
    ['animation', ['animation', 'انیمیشن']],
    ['tv_series', ['tv series', 'series', 'سریال']],
    ['movie', ['movie', 'movies', 'film', 'فیلم', 'سینمایی']],
    ['music', ['music', 'audio', 'ost', 'soundtrack', 'موزیک', 'آهنگ', 'موسیقی']],
    ['game', ['game', 'games', 'بازی', 'setup']],
    ['pdf', ['book', 'books', 'ebook', 'novel', 'کتاب', 'رمان']],
  ];

  for (const [mtype, keywords] of keywordRules) {
    if (keywords.some((kw) => ctx.includes(kw))) {
      if (mtype === 'pdf' && VIDEO_EXTENSIONS.has(extL)) continue;
      return mtype;
    }
  }

  if (BOOK_EXTENSIONS.has(extL)) return 'pdf';
  if (AUDIO_EXTENSIONS.has(extL)) return 'music';
  if (GAME_EXTENSIONS.has(extL)) return 'game';
  if (ARCHIVE_EXTENSIONS.has(extL)) return hasChapter ? 'manhwa' : 'comics';
  if (VIDEO_EXTENSIONS.has(extL)) return hasChapter ? 'anime' : 'other';
  return 'other';
}

export function parseMediaName(
  rawName: string,
  isFile = true,
  parentPath = '',
): ParsedMedia {
  const original = rawName.trim();
  const [stem, ext] = stripExtension(original, isFile);
  let working = normalizePersian(stem).replace(RELEASE_GROUP_RE, '');

  const result: ParsedMedia = {
    raw_name: original,
    title_en: '',
    title_fa: '',
    extra_aliases: [],
    year: null,
    season: null,
    episode: null,
    episode_end: null,
    abs_episode: null,
    part: null,
    chapter: null,
    version: null,
    special_type: null,
    is_subtitle: SUB_EXTS.has(ext),
    is_archive_bundle: ARCHIVE_EXTENSIONS.has(ext),
    quality: '',
    extension: ext,
    media_type_hint: 'other',
  };

  // Quality
  const qm = working.match(QUALITY_RE);
  if (qm) {
    result.quality = qm[1].toLowerCase() === '4k' ? '2160p' : qm[1].toLowerCase();
    working = working.replace(QUALITY_RE, ' ');
  }

  // Year
  const ym = working.match(YEAR_RE);
  if (ym) {
    result.year = Number(ym[1]);
    working = working.replace(YEAR_RE, ' ');
  }

  // Revision version tag (e.g. E04v2)
  const vm = working.match(VERSION_TAG_RE);
  if (vm) {
    result.version = Number(vm[1]);
    working = working.replace(VERSION_TAG_RE, ' ');
  }

  // Special / OVA / ONA
  const spm = working.match(SPECIAL_TYPE_RE);
  if (spm) {
    const k = spm[1].toLowerCase();
    if (k === 'ova' || k === 'oad') result.special_type = 'ova';
    else if (k === 'ona') result.special_type = 'ona';
    else result.special_type = 'special';
  }

  // Absolute episode hint (e.g. "abs 120" or "#120")
  const absm = working.match(ABS_EPISODE_RE);
  if (absm) {
    result.abs_episode = Number(absm[1]);
    working = working.replace(ABS_EPISODE_RE, ' ');
  }

  // Double episode (e.g. S01E01-E02, E03-04, S01E03E04)
  const dbl = working.match(DOUBLE_EPISODE_RE);
  if (dbl) {
    const sNum = dbl[1] ? Number(dbl[1]) : null;
    const ep1 = Number(dbl[2]);
    const ep2 = Number(dbl[3]);
    if (ep2 > ep1 && ep2 - ep1 <= 5) {
      if (sNum !== null) result.season = sNum;
      result.episode = ep1;
      result.episode_end = ep2;
      working = working.replace(DOUBLE_EPISODE_RE, ' ');
    }
  }

  // SxxEyy
  if (result.episode === null) {
    const se = working.match(SXXEYY_RE);
    if (se) {
      result.season = Number(se[1]);
      result.episode = Number(se[2]);
      working = working.replace(SXXEYY_RE, ' ');
    }
  }

  // Season word / ordinal
  if (result.season === null) {
    const sw = working.match(SEASON_WORD_RE);
    if (sw) {
      result.season = Number(sw[1]);
      working = working.replace(SEASON_WORD_RE, ' ');
    } else {
      const ow = working.match(ORDINAL_SEASON_RE);
      if (ow) {
        result.season = Number(ow[1]);
        working = working.replace(ORDINAL_SEASON_RE, ' ');
      }
    }
  }

  // Part / Cour
  const pm = working.match(PART_RE);
  if (pm) {
    result.part = Number(pm[1]);
    working = working.replace(PART_RE, ' ');
  }

  // Chapter
  const cm = working.match(CHAPTER_RE);
  if (cm) {
    result.chapter = Number(cm[1]);
    working = working.replace(CHAPTER_RE, ' ');
  }

  // Episode word
  if (result.episode === null) {
    const ew = working.match(EPISODE_WORD_RE);
    if (ew) {
      result.episode = Number(ew[1]);
      working = working.replace(EPISODE_WORD_RE, ' ');
    }
  }

  // Bracket number like (05) or [069]
  const bn = working.match(BRACKET_NUM_RE);
  if (bn) {
    const num = Number(bn[1]);
    if (num > 0 && num < 1900) {
      if (result.episode === null && result.chapter === null) {
        if (ARCHIVE_EXTENSIONS.has(ext)) result.chapter = num;
        else result.episode = num;
        working = working.replace(BRACKET_NUM_RE, ' ');
      } else if (result.abs_episode === null && result.episode !== null) {
        result.abs_episode = num;
        working = working.replace(BRACKET_NUM_RE, ' ');
      }
    }
  }

  // Short E01 / S02
  if (result.episode === null) {
    const es = working.match(EPISODE_SHORT_RE);
    if (es) {
      result.episode = Number(es[1]);
      working = working.replace(EPISODE_SHORT_RE, ' ');
    }
  }
  if (result.season === null) {
    const ss = working.match(SEASON_SHORT_RE);
    if (ss) {
      result.season = Number(ss[1]);
      working = working.replace(SEASON_SHORT_RE, ' ');
    }
  }

  // Trailing dash episode e.g. "One Piece - 045"
  if (result.episode === null && result.chapter === null) {
    const de = working.match(DASH_EPISODE_RE);
    if (de) {
      const num = Number(de[1]);
      if (num < 1900) {
        if (ARCHIVE_EXTENSIONS.has(ext)) result.chapter = num;
        else result.episode = num;
        working = working.replace(DASH_EPISODE_RE, ' ');
      }
    }
  }

  // Remove codec noise
  working = working.replace(CODEC_TAG_RE, ' ');

  const [enParts, faParts] = splitBilingualParts(working);
  if (enParts.length > 0) {
    // Preserve numbers that belong inside titles (e.g. "Mob Psycho 100", "Kaiju No. 8", "Ben 10", "86")
    const candidateEn = enParts[0];
    const hasTitleNumMarker = /\b(?:no\.?|num(?:ber)?|vol\.?|part|mob\s+psycho|ben)\s+\d{1,3}$/i.test(candidateEn);
    const trailingNumMatch = candidateEn.match(/\s+(\d{1,3})$/);
    const shouldStripTrailing =
      !hasTitleNumMarker &&
      trailingNumMatch &&
      result.episode !== null &&
      Number(trailingNumMatch[1]) === result.episode &&
      candidateEn.length > trailingNumMatch[0].length + 2;
    const primaryEn = shouldStripTrailing
      ? candidateEn.slice(0, -trailingNumMatch[0].length).trim()
      : candidateEn;
    result.title_en = primaryEn || candidateEn;
    result.extra_aliases.push(...enParts.slice(1));
  }
  if (faParts.length > 0) {
    result.title_fa = faParts[0];
    result.extra_aliases.push(...faParts.slice(1));
  }

  if (result.title_en && isNoiseOnly(result.title_en)) result.title_en = '';
  if (result.title_fa && isNoiseOnly(result.title_fa)) result.title_fa = '';

  const exclude = new Set([compactKey(result.title_en), compactKey(result.title_fa)]);
  result.extra_aliases = dedupePreserve(result.extra_aliases).filter(
    (a) => !exclude.has(compactKey(a)),
  );
  result.media_type_hint = inferMediaType(original, ext, parentPath, result.chapter !== null);
  return result;
}

/** Pure TypeScript Levenshtein similarity score (0..100). */
export function levenshteinRatio(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 100;
  const m = a.length;
  const n = b.length;
  const dp = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  const dist = dp[n];
  return Math.round(((Math.max(m, n) - dist) / Math.max(m, n)) * 1000) / 10;
}

export function scoreCandidate(term: string, candidate: string): number {
  const tn = normalizeForSearch(term);
  const cn = normalizeForSearch(candidate);
  const tc = tn.replace(/\s+/g, '');
  const cc = cn.replace(/\s+/g, '');
  if (!tc || !cc) return 0;
  if (tn === cn || tc === cc) return 100;
  if (cc.includes(tc)) {
    const ratio = tc.length / cc.length;
    return Math.round((86 + Math.min(13, ratio * 13)) * 10) / 10;
  }
  if (tc.length >= 4 && tc.includes(cc) && cc.length >= 4) {
    return 82;
  }
  // Token overlap bonus
  const tTokens = tn.split(' ').filter(Boolean);
  const cTokens = cn.split(' ').filter(Boolean);
  if (tTokens.length > 0 && cTokens.length > 0) {
    let hits = 0;
    for (const tt of tTokens) {
      if (cTokens.some((ct) => ct === tt || (tt.length >= 3 && levenshteinRatio(tt, ct) >= 80))) {
        hits++;
      }
    }
    const tokenScore = (hits / tTokens.length) * 90;
    const fuzzy = levenshteinRatio(tc, cc);
    return Math.round(Math.max(tokenScore, fuzzy) * 10) / 10;
  }
  return levenshteinRatio(tc, cc);
}
