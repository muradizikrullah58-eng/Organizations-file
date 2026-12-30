export const APP_NAME = 'Smart Media Archive Manager';
export const APP_VERSION = '1.1.0';

export const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.avi', '.mov', '.wmv', '.flv', '.webm',
  '.m4v', '.mpg', '.mpeg', '.ts', '.m2ts', '.ogv', '.3gp',
]);

export const SUBTITLE_EXTENSIONS = new Set(['.srt', '.ass', '.ssa', '.vtt', '.sub', '.idx']);
export const ARCHIVE_EXTENSIONS = new Set(['.zip', '.rar', '.7z', '.cbz', '.cbr', '.cb7']);
export const BOOK_EXTENSIONS = new Set(['.pdf', '.epub', '.mobi', '.azw3', '.djvu']);
export const AUDIO_EXTENSIONS = new Set(['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.wma']);
export const GAME_EXTENSIONS = new Set(['.iso', '.nfo', '.exe', '.msi', '.nsp', '.xci', '.pkg', '.rom', '.bin', '.cue']);
export const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif']);

export const MEDIA_TYPES: Array<[string, string]> = [
  ['anime', 'انیمه (Anime)'],
  ['donghua', 'دونگهوا (Donghua)'],
  ['animation', 'انیمیشن (Animation)'],
  ['cartoon', 'کارتون (Cartoon)'],
  ['movie', 'فیلم (Movies)'],
  ['tv_series', 'سریال (TV Series)'],
  ['manhwa', 'مانهوا (Manhwa)'],
  ['manga', 'مانگا (Manga)'],
  ['comics', 'کمیک (Comics)'],
  ['pdf', 'کتاب / PDF'],
  ['music', 'موسیقی (Music)'],
  ['game', 'بازی (Games)'],
  ['other', 'سایر'],
];

export const DEFAULT_SOURCE_PRIORITY = ['telegram', 'valamoviez.org', 'mymoviz.co', 'link_webs'];

export const DEFAULT_SETTINGS: Record<string, string> = {
  read_only_mode: 'true',
  default_drive: '',
  incoming_folder: '',
  airing_anime_folder: '',
  airing_manhwa_folder: '',
  folder_template: '{english_title}&{persian_title} [{year}]',
  folder_template_no_fa: '{english_title} [{year}]',
  folder_template_no_year: '{english_title}&{persian_title}',
  source_priority: DEFAULT_SOURCE_PRIORITY.join(','),
  link_webs_text: [
    '# منابع دلخواه جست‌وجوی نام و پوستر (هر خط یک آدرس سایت)',
    'https://valamoviez.org',
    'https://mymoviz.co',
    'https://kingofshojo.com',
    'https://www.webtoons.com',
  ].join('\n'),
  poster_filename: 'poster.jpg',
  secondary_poster_filename: 'cover.jpg',
  save_secondary_poster: 'false',
  poster_prefer_local: 'true',
  scan_all_extensions: 'true',
  fuzzy_threshold: '62',
  preferred_quality: '1080p',
  fallback_quality: '720p',
  tmdb_api_key: '',
  online_lookup_enabled: 'true',
  theme: 'dark',
  language: 'fa',
  auto_open_browser: 'true',
  target_archive_roots_json: '{}',
};

export const BUILTIN_ALIAS_GROUPS: Array<[string, string[]]> = [
  ['cangyuantu', ['Cang Yuan Tu', 'CangYuanTu', 'The Demon Hunter', 'شکارچی شیطان']],
  ['xianni', ['Xian Ni', 'Renegade Immortal', 'مرتد جاودانه']],
  ['blackclover', ['Black Clover', 'BlackClover', 'Black Clover 2nd Season', 'شبدر سیاه']],
  ['onepiece', ['One Piece', 'OnePiece', 'One Peice', 'وان پیس', 'لوفی']],
  ['hexed', ['Hexed', 'افسون']],
];
