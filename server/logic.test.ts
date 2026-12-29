import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compressRanges, analyzeEpisodesForItem } from './episodes';
import { normalizePersian, parseMediaName, scoreCandidate } from './metadata';
import { ArchiveStore } from './store';
import {
  cleanFolderNameFix,
  extractTelegramHandles,
  checkMissingMarvelDc,
} from './anime_all';
import {
  classifyReleaseArtifact,
  formatByteSize,
  resolveSafeReleaseFile,
  scanLocalReleases,
} from './releases';
import {
  buildWindowsThisPcPowerShellCommand,
  extractDriveLabel,
  inspectDirectoryOnDisk,
  isDriveRootPath,
} from './picker';

test('normalizePersian converts Persian digits and Arabic letters', () => {
  assert.equal(normalizePersian('فصل ۲ قسمت ۱۲ ي ك'), 'فصل 2 قسمت 12 ی ک');
});

test('parseMediaName handles bilingual bracketed filenames', () => {
  const parsed = parseMediaName('black.clover[شبدر سیاه]', true);
  assert.equal(parsed.title_en.toLowerCase(), 'black clover');
  assert.equal(parsed.title_fa, 'شبدر سیاه');

  const ep = parseMediaName('Cang.Yuan.Tu.S01E04.1080p.FarsiSub.mkv', true);
  assert.equal(ep.season, 1);
  assert.equal(ep.episode, 4);
  assert.equal(ep.quality, '1080p');

  const abs = parseMediaName('Azure Legacy[2026][S3E03][069].[1080p].mkv', true);
  assert.equal(abs.title_en, 'Azure Legacy');
  assert.equal(abs.year, 2026);
  assert.equal(abs.season, 3);
  assert.equal(abs.episode, 3);
  assert.equal(abs.abs_episode, 69);
  assert.equal(abs.quality, '1080p');
});

test('scoreCandidate matches exact, compact, and fuzzy names', () => {
  assert.equal(scoreCandidate('Black Clover', 'BlackClover'), 100);
  assert.ok(scoreCandidate('One Peice', 'One Piece') >= 75);
});

test('compressRanges condenses consecutive episode numbers', () => {
  assert.deepEqual(compressRanges([1, 2, 3, 5, 7, 8, 9]), ['1-3', '5', '7-9']);
  assert.deepEqual(compressRanges([]), []);
});

test('ArchiveStore smart search expands Persian alias to English title and multi-drive hits', () => {
  const store = new ArchiveStore();
  const res = store.search('مرتد جاودانه');
  assert.ok(res.total_results >= 1);
  const first = res.results[0] as { title_en: string; folder_count: number };
  assert.equal(first.title_en, 'Xian Ni');
  assert.equal(first.folder_count, 2);
});

test('ArchiveStore episodes analyzer detects missing and duplicate episodes', () => {
  const store = new ArchiveStore();
  const item = store.mediaItems.find((m) => m.canonical_key === 'cangyuantu')!;
  const files = store.files.filter((f) => f.media_item_id === item.id);
  const analysis = analyzeEpisodesForItem(item, files);
  assert.equal(analysis.total_missing_episodes, 1);
  assert.equal(analysis.total_duplicate_episodes, 1);
  assert.deepEqual(analysis.seasons[0].missing_episodes, [4]);
});

test('ArchiveStore organizer requires user confirmation and respects read-only mode', () => {
  const store = new ArchiveStore();
  const preview = store.previewIncomingFolder('D:\\Downloads\\NewMedia', 'D:\\Archive');
  assert.ok(preview.items.length >= 4);
  assert.throws(() => store.applyOrganizerPlan(preview.items, true));
  store.settings.read_only_mode = 'false';
  assert.throws(() => store.applyOrganizerPlan(preview.items, false));
  const res = store.applyOrganizerPlan(preview.items, true);
  assert.ok(res.moved_count >= 1);
});

test('cleanFolderNameFix cleans Telegram suffix and raw release names', () => {
  assert.equal(cleanFolderNameFix('Demon Slayer&زیرنویس اضافه شد [2024]'), 'Demon Slayer [2024]');
  const cleaned = cleanFolderNameFix('DAVID.2025.720p.WEB-DL.x264@Filiimokam');
  assert.ok(cleaned && cleaned.includes('DAVID') && cleaned.includes('[2025]'));
  assert.equal(cleanFolderNameFix('Clean Folder [2024]'), null);
});

test('extractTelegramHandles parses links, @mentions, dedupes, and skips bots', () => {
  const handles = extractTelegramHandles(
    'https://t.me/AnimotionArt\n@AnimeLand_a\nhttps://t.me/s/animotionart\n@my_helper_bot',
  );
  assert.deepEqual(handles, ['AnimotionArt', 'AnimeLand_a']);
});

test('checkMissingMarvelDc filters company and type accurately', () => {
  const store = new ArchiveStore();
  const dcSeries = checkMissingMarvelDc(store, { only: 'DC', type: 'series' });
  assert.ok(dcSeries.total > 0);
  assert.ok(dcSeries.missing.every((m) => m.company === 'DC' && m.kind === 'S'));
});

test('ArchiveStore Telegram config validates and masks api_hash and imports channels', () => {
  const store = new ArchiveStore();
  assert.throws(() => store.saveTelegramConfig({ api_id: 'abc' }));
  assert.throws(() => store.saveTelegramConfig({ api_hash: 'short' }));
  const saved = store.saveTelegramConfig({
    api_id: '12345678',
    api_hash: '0123456789abcdef0123456789abcdef',
    proxy: '127.0.0.1:1080',
  });
  assert.equal(saved.api_id_configured, true);
  assert.equal(saved.api_hash_configured, true);
  assert.ok(!saved.api_hash_masked.includes('0123456789'));
  assert.ok(saved.api_hash_masked.endsWith('cdef'));

  const imp = store.importTelegramChannels('https://t.me/NewTestChannel1\n@AnimotionArt');
  assert.equal(imp.added, 1);

  const cleared = store.clearTelegramConfig();
  assert.equal(cleared.api_id_configured, false);
  assert.equal(cleared.api_hash_configured, false);
});

test('ArchiveStore oneClickAutoScan scans drive label and searches Persian title', () => {
  const store = new ArchiveStore();
  const byDrive = store.oneClickAutoScan('D:');
  assert.equal(byDrive.matched_drive?.label, 'D:');
  assert.ok(byDrive.search.total_results >= 1);

  const byDriveF = store.oneClickAutoScan('F:');
  assert.equal(byDriveF.matched_drive?.label, 'F:');
  assert.equal(store.drives.find((d) => d.label === 'F:')?.scan_status, 'completed');

  const byTitle = store.oneClickAutoScan('مرتد جاودانه');
  assert.ok(byTitle.search.total_results >= 1);
  assert.ok(byTitle.episode_summaries.length >= 1);
});

test('ArchiveStore getDriveReport returns UI-compatible summary fields', () => {
  const store = new ArchiveStore();
  const report = store.getDriveReport(1);
  assert.ok(report.total_indexed_bytes > 0);
  assert.ok(Array.isArray(report.extensions) && report.extensions.length > 0);
  assert.equal(typeof report.duplicate_files, 'number');
});

test('ArchiveStore adds custom drives by letter, prevents duplicates, deletes any drive, and restores defaults', () => {
  const store = new ArchiveStore();
  const added = store.addCustomDrive({ path: 'g', display_name: 'هارد انیمه', total_gb: 2000 });
  assert.equal(added.path, 'G:\\');
  assert.equal(added.label, 'G:');
  assert.throws(() => store.addCustomDrive({ path: 'G:\\' }));

  const initialCount = store.drives.length;
  store.deleteDrive(added.id);
  assert.equal(store.drives.length, initialCount - 1);

  // Can delete default drive too (e.g. F:)
  const driveF = store.drives.find((d) => d.label === 'F:')!;
  store.deleteDrive(driveF.id);
  assert.equal(store.drives.find((d) => d.label === 'F:'), undefined);

  // Restore defaults brings back only missing default drive(s)
  const restored = store.restoreDefaultDrives();
  assert.equal(restored.length, 1);
  assert.equal(restored[0].label, 'F:');
  assert.equal(store.restoreDefaultDrives().length, 0);
});

test('i18n dictionary supports 9 international languages with complete keys and RTL/LTR directions', async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(import.meta.url);
  const i18n = req('../browser_ui/js/i18n.js') as {
    LANGUAGES: Array<{ code: string; dir: string }>;
    TRANSLATIONS: Record<string, Record<string, string>>;
    getLangMeta: (code: string) => { code: string; dir: string };
    t: (lang: string, key: string) => string;
  };

  const expectedCodes = ['fa', 'en', 'tr', 'ar', 'es', 'fr', 'de', 'ru', 'ja'];
  assert.deepEqual(i18n.LANGUAGES.map((l) => l.code), expectedCodes);
  assert.equal(i18n.getLangMeta('fa').dir, 'rtl');
  assert.equal(i18n.getLangMeta('ar').dir, 'rtl');
  assert.equal(i18n.getLangMeta('en').dir, 'ltr');
  assert.equal(i18n.getLangMeta('tr').dir, 'ltr');

  const baseKeys = Object.keys(i18n.TRANSLATIONS.en);
  for (const code of expectedCodes) {
    const dict = i18n.TRANSLATIONS[code];
    assert.ok(dict, `Missing translation table for ${code}`);
    for (const k of baseKeys) {
      assert.ok(typeof dict[k] === 'string' && dict[k].length > 0, `Missing key "${k}" in language "${code}"`);
    }
  }
  assert.equal(i18n.t('tr', 'nav_drives'), 'Sürücü Yönetimi');
  assert.equal(i18n.t('en', 'nav_drives'), 'Drive Manager');
});

test('ArchiveStore analytics breakdown, safe JSON backup export, and bulk alias import work cleanly', () => {
  const store = new ArchiveStore();
  store.settings.tmdb_api_key = 'secret_tmdb_123';

  const analytics = store.getAnalyticsBreakdown();
  assert.ok(analytics.by_type.length > 0);
  assert.equal(analytics.drive_storage.length, store.drives.length);

  const backup = store.exportArchiveBackup();
  assert.equal(backup.version, '1.1.0');
  assert.equal(backup.settings.tmdb_api_key, '***');
  assert.ok(backup.drives.length >= 3);

  const imp = store.importAliasesBulk('Solo Leveling = سولو لولینگ = تک‌رو\nAttack on Titan = حمله به تایتان');
  assert.equal(imp.added, 3);
  const search = store.search('سولو لولینگ');
  assert.ok(search.expanded_terms.some((t) => t.toLowerCase().includes('solo leveling')));
});

test('ArchiveStore adds and deletes custom folders with optional episode ranges', () => {
  const store = new ArchiveStore();
  const initialFolderCount = store.listFolders().length;

  const added = store.addCustomFolder({
    folder_path: 'G:\\Anime\\Kaiju No. 8 (2024)',
    title_en: 'Kaiju No. 8',
    title_fa: 'کایجو شماره ۸',
    season: 1,
    episode_from: 1,
    episode_to: 4,
    quality: '1080p',
  });
  assert.equal(added.files_added, 4);
  assert.equal(store.listFolders().length, initialFolderCount + 1);
  assert.ok(store.drives.some((d) => d.label === 'G:'));
  assert.throws(() => store.addCustomFolder({ folder_path: 'G:\\Anime\\Kaiju No. 8 (2024)\\' }));

  const del = store.deleteFolder('G:\\Anime\\Kaiju No. 8 (2024)');
  assert.equal(del.removed_files, 4);
  assert.equal(store.listFolders().length, initialFolderCount);
});

test('ArchiveStore links multiple folders and auto-sequences overlapping episode numbers', () => {
  const store = new ArchiveStore();
  store.addCustomFolder({
    folder_path: 'D:\\Anime\\TestShow_Part1',
    title_en: 'Test Show',
    season: 1,
    episode_from: 1,
    episode_to: 4,
  });
  store.addCustomFolder({
    folder_path: 'E:\\Backup\\TestShow_Part2',
    title_en: 'Test Show Part 2',
    season: 1,
    episode_from: 1,
    episode_to: 4,
  });

  const preview = store.previewLinkFolders({
    folder_paths: ['D:\\Anime\\TestShow_Part1', 'E:\\Backup\\TestShow_Part2'],
    unified_title_en: 'Test Show',
    mode: 'auto_sequence',
  });
  assert.equal(preview.adjustments[1].episode_offset, 4);
  assert.deepEqual(preview.episode_analysis.seasons[0].present_ranges, ['1-8']);
  assert.equal(preview.episode_analysis.total_missing_episodes, 0);

  const applied = store.linkAndAlignFolders({
    folder_paths: ['D:\\Anime\\TestShow_Part1', 'E:\\Backup\\TestShow_Part2'],
    unified_title_en: 'Test Show Unified',
    unified_title_fa: 'نمایش آزمایشی',
    mode: 'auto_sequence',
  });
  assert.equal(applied.connected_folders, 2);
  assert.equal(applied.updated_files, 8);
  assert.deepEqual(applied.episode_analysis.seasons[0].present_ranges, ['1-8']);
  assert.equal(applied.episode_analysis.folders.length, 2);
  assert.equal(applied.episode_analysis.total_duplicate_episodes, 0);
});

test('Releases module classifies artifacts, formats sizes, blocks path traversal, and scans local packages', () => {
  assert.equal(classifyReleaseArtifact('SmartMediaArchiveManager-Setup.exe').kind, 'setup_exe');
  assert.equal(classifyReleaseArtifact('SmartMediaArchiveManager.exe').kind, 'standalone_exe');
  assert.equal(classifyReleaseArtifact('SmartMediaArchiveManager-Portable-v1.1.0.zip').kind, 'portable_zip');
  assert.equal(classifyReleaseArtifact('SmartMediaArchiveManager-Universal-Node-v1.1.0.tar.gz').kind, 'universal_tar');
  assert.equal(formatByteSize(1536), '1.5 KB');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smam-rel-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'SmartMediaArchiveManager-Portable-v1.1.0.zip'), 'zipbytes');
    fs.writeFileSync(path.join(tmpDir, 'SmartMediaArchiveManager-Universal-Node-v1.1.0.tar.gz'), 'tarbytes');
    fs.writeFileSync(path.join(tmpDir, 'notes.txt'), 'ignored');

    assert.equal(resolveSafeReleaseFile(tmpDir, '../package.json'), null);
    assert.equal(resolveSafeReleaseFile(tmpDir, 'nested/file.zip'), null);
    assert.ok(resolveSafeReleaseFile(tmpDir, 'SmartMediaArchiveManager-Portable-v1.1.0.zip'));

    const items = scanLocalReleases(tmpDir);
    assert.equal(items.length, 2);
    assert.equal(items[0].kind, 'portable_zip');
    assert.equal(items[1].kind, 'universal_tar');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('This PC picker helpers detect drives, build Windows MyComputer PowerShell command, and inspect disk folders', () => {
  assert.equal(isDriveRootPath('G:\\'), true);
  assert.equal(isDriveRootPath('h:'), true);
  assert.equal(isDriveRootPath('G:\\Anime\\Solo Leveling'), false);
  assert.equal(extractDriveLabel('h:\\Series'), 'H:');

  const ps = buildWindowsThisPcPowerShellCommand('Select Archive');
  assert.ok(ps.includes('FolderBrowserDialog'));
  assert.ok(ps.includes('MyComputer'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'Solo.Leveling.S02-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'Solo.Leveling.S02E01.1080p.mkv'), 'ep1');
    fs.writeFileSync(path.join(tmpDir, 'Solo.Leveling.S02E02.1080p.mkv'), 'ep2');
    fs.writeFileSync(path.join(tmpDir, 'readme.txt'), 'ignore-me');

    const info = inspectDirectoryOnDisk(tmpDir);
    assert.equal(info.file_count, 2);
    assert.equal(info.files[0].name, 'Solo.Leveling.S02E01.1080p.mkv');
    assert.equal(info.is_drive_root, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ArchiveStore imports picked drives and folders with real files and links them for episode alignment', () => {
  const store = new ArchiveStore();

  const drvRes = store.importPickedDrive({
    folder_path: 'H:\\',
    display_name: 'External Anime H',
    files: [
      { name: 'Sakamoto.Days.S01E01.1080p.mkv', size_bytes: 500_000_000, relative_path: 'Anime/Sakamoto Days/Sakamoto.Days.S01E01.1080p.mkv' },
      { name: 'Sakamoto.Days.S01E02.1080p.mkv', size_bytes: 510_000_000, relative_path: 'Anime/Sakamoto Days/Sakamoto.Days.S01E02.1080p.mkv' },
    ],
  });
  assert.equal(drvRes.created, true);
  assert.equal(drvRes.drive.label, 'H:');
  assert.equal(drvRes.files_added, 2);

  // Re-importing same drive updates/keeps cleanly without throwing
  const drvRepeat = store.importPickedDrive({ folder_path: 'H:\\' });
  assert.equal(drvRepeat.created, false);

  const p1 = store.importPickedFolder({
    folder_path: 'I:\\Anime\\Dandadan Part 1',
    files: [
      { name: 'Dandadan.S01E01.1080p.mkv', size_bytes: 400_000_000 },
      { name: 'Dandadan.S01E02.1080p.mkv', size_bytes: 400_000_000 },
    ],
  });
  const p2 = store.importPickedFolder({
    folder_path: 'J:\\Downloads\\Dandadan Part 2',
    files: [
      { name: 'Dandadan.S01E01.1080p.mkv', size_bytes: 400_000_000 },
      { name: 'Dandadan.S01E02.1080p.mkv', size_bytes: 400_000_000 },
    ],
  });

  assert.equal(p1.files_added, 2);
  assert.equal(p2.files_added, 2);
  assert.ok(store.drives.some((d) => d.label === 'I:'));
  assert.ok(store.drives.some((d) => d.label === 'J:'));

  const linked = store.linkAndAlignFolders({
    folder_paths: [p1.folder!.folder_path, p2.folder!.folder_path],
    unified_title_en: 'Dandadan',
    mode: 'auto_sequence',
  });
  assert.equal(linked.connected_folders, 2);
  assert.deepEqual(linked.episode_analysis.seasons[0].present_ranges, ['1-4']);
});



