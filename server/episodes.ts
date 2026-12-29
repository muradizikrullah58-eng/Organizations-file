import { ARCHIVE_EXTENSIONS } from './config.ts';

export interface EpisodeFileRow {
  id: number;
  media_item_id: number;
  drive_id: number;
  drive_label: string;
  folder_path: string;
  path: string;
  filename: string;
  extension: string;
  size_bytes: number;
  parsed_season: number | null;
  parsed_episode: number | null;
  parsed_chapter: number | null;
  parsed_quality: string;
  is_duplicate: boolean;
  duplicate_group: string | null;
}

export interface MediaItemSummary {
  id: number;
  canonical_key: string;
  title_en: string;
  title_fa: string;
  title_latin: string;
  year: number | null;
  media_type: string;
  poster_path: string;
  primary_folder_path: string;
  primary_drive_id: number | null;
  file_count: number;
  seasons: number[];
  qualities: string[];
  has_duplicates: boolean;
  completeness_status: string;
  user_verified: boolean;
  updated_at: string;
}

export function compressRanges(nums: number[]): string[] {
  if (!nums.length) return [];
  const ordered = Array.from(new Set(nums)).sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = ordered[0];
  let prev = ordered[0];
  for (let i = 1; i < ordered.length; i++) {
    const n = ordered[i];
    if (n === prev + 1) {
      prev = n;
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = prev = n;
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return ranges;
}

export function analyzeEpisodesForItem(item: MediaItemSummary, files: EpisodeFileRow[]) {
  const seasons = new Map<number, Map<number, EpisodeFileRow[]>>();
  const chapters = new Map<number, EpisodeFileRow[]>();
  const qualities = new Set<string>();
  const folders = new Set<string>();

  for (const f of files) {
    folders.add(f.folder_path);
    if (f.parsed_quality) qualities.add(f.parsed_quality);
    if (f.parsed_episode !== null) {
      const s = f.parsed_season ?? 1;
      const e = f.parsed_episode;
      if (!seasons.has(s)) seasons.set(s, new Map());
      const epMap = seasons.get(s)!;
      if (!epMap.has(e)) epMap.set(e, []);
      epMap.get(e)!.push(f);
    } else if (f.parsed_chapter !== null) {
      const ch = f.parsed_chapter;
      if (!chapters.has(ch)) chapters.set(ch, []);
      chapters.get(ch)!.push(f);
    }
  }

  let totalMissingEpisodes = 0;
  let totalDuplicateEpisodes = 0;
  const seasonReports = Array.from(seasons.keys())
    .sort((a, b) => a - b)
    .map((sNum) => {
      const epMap = seasons.get(sNum)!;
      const present = Array.from(epMap.keys()).sort((a, b) => a - b);
      const maxEp = present.length ? present[present.length - 1] : 0;
      const missing: number[] = [];
      for (let e = 1; e <= maxEp; e++) {
        if (!epMap.has(e)) missing.push(e);
      }
      const duplicateEpisodes: Array<{ episode: number; count: number; qualities: string[] }> = [];
      for (const eNum of present) {
        const efiles = epMap.get(eNum)!;
        if (efiles.length > 1) {
          duplicateEpisodes.push({
            episode: eNum,
            count: efiles.length,
            qualities: Array.from(new Set(efiles.map((x) => x.parsed_quality || 'نامشخص'))).sort(),
          });
        }
      }
      totalMissingEpisodes += missing.length;
      totalDuplicateEpisodes += duplicateEpisodes.length;
      return {
        season: sNum,
        present_count: present.length,
        highest_episode: maxEp,
        present_ranges: compressRanges(present),
        missing_episodes: missing,
        missing_ranges: compressRanges(missing),
        duplicate_episodes: duplicateEpisodes,
        is_complete_so_far: missing.length === 0,
      };
    });

  let chaptersReport: {
    present_count: number;
    highest_chapter: number;
    present_ranges: string[];
    missing_chapters: number[];
    missing_ranges: string[];
    archive_files_count: number;
  } | null = null;

  if (chapters.size > 0) {
    const chNums = Array.from(chapters.keys()).sort((a, b) => a - b);
    const intNums = Array.from(new Set(chNums.map((n) => Math.floor(n)))).sort((a, b) => a - b);
    const maxCh = intNums[intNums.length - 1];
    const missingCh: number[] = [];
    for (let c = 1; c <= maxCh; c++) {
      if (!intNums.includes(c)) missingCh.push(c);
    }
    const archiveCount = files.filter((f) => ARCHIVE_EXTENSIONS.has(f.extension.toLowerCase())).length;
    chaptersReport = {
      present_count: chNums.length,
      highest_chapter: chNums[chNums.length - 1],
      present_ranges: compressRanges(intNums),
      missing_chapters: missingCh,
      missing_ranges: compressRanges(missingCh),
      archive_files_count: archiveCount,
    };
  }

  return {
    media_item: item,
    total_files: files.length,
    folders: Array.from(folders),
    is_split_across_folders: folders.size > 1,
    qualities: Array.from(qualities).sort(),
    seasons: seasonReports,
    chapters: chaptersReport,
    total_missing_episodes: totalMissingEpisodes,
    total_duplicate_episodes: totalDuplicateEpisodes,
  };
}
