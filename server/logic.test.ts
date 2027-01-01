import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { compressRanges, analyzeEpisodesForItem } from './episodes';
import { formatStandardFolderName, normalizePersian, parseMediaName, scoreCandidate } from './metadata';
import { ArchiveStore } from './store';
import { checkLocalRequestOrigin } from './security';
import { saveTelegramVault, loadTelegramVault, clearTelegramVault, getVaultEncryptionMode } from './vault';
import { buildOrderedSources, isSafePublicHttpUrl, parseLinkWebsText } from './sources';
import { findLocalPosterInFolder } from './posters';
import { buildProxyPosterUrl, isPersianText } from './online';
import { VideoJobManager, checkFfmpegStatus, renderPreviewFrame } from './ffmpeg';
import {
  buildCleanDownloadsPlan,
  buildFixNamesPlan,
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
  buildWindowsLogicalDisksPowerShellCommand,
  buildWindowsThisPcPowerShellCommand,
  driveSlugFromPath,
  extractDriveLabel,
  inspectDirectoryOnDisk,
  isDriveRootPath,
  listSubfoldersOnDisk,
  parseWindowsLogicalDisksJson,
} from './picker';

function withTempEnv(fn: (ctx: { tmpRoot: string; dataDir: string }) => void | Promise<void>) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smam-test-'));
  const dataDir = path.join(tmpRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const cleanup = () => fs.rmSync(tmpRoot, { recursive: true, force: true });
  try {
    const res = fn({ tmpRoot, dataDir });
    if (res && typeof (res as Promise<void>).then === 'function') {
      return (res as Promise<void>).finally(cleanup);
    }
    cleanup();
    return undefined;
  } catch (err) {
    cleanup();
    throw err;
  }
}

function writeSizedFile(filePath: string, content: string): number {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  return Buffer.byteLength(content, 'utf8');
}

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

test('Fresh ArchiveStore starts clean without fake drives or media while keeping built-in aliases', () =>
  withTempEnv(({ dataDir }) => {
    const store = new ArchiveStore({ dataDir });
    assert.equal(store.drives.length, 0);
    assert.equal(store.mediaItems.length, 0);
    assert.equal(store.files.length, 0);
    assert.equal(store.sessions.length, 0);
    assert.ok(store.aliases.length >= 6);
    assert.ok(store.aliases.some((a) => a.alias_text.includes('مرتد جاودانه')));
  }));

test('Real async recursive scan indexes nested folders, detects missing/duplicate episodes, and handles deleted files', () =>
  withTempEnv(async ({ tmpRoot, dataDir }) => {
    const mediaRoot = path.join(tmpRoot, 'archive');
    // Show with Season 1 (E01, E02, E03, duplicate E03 720p, missing E04, E05) and Season 2 (E01..E03)
    const sizeEp1 = writeSizedFile(
      path.join(mediaRoot, 'Anime', 'Cang Yuan Tu', 'Season 1', 'Cang.Yuan.Tu.S01E01.1080p.mkv'),
      'ep1-data-content',
    );
    writeSizedFile(
      path.join(mediaRoot, 'Anime', 'Cang Yuan Tu', 'Season 1', 'Cang.Yuan.Tu.S01E02.1080p.mkv'),
      'ep2-data',
    );
    writeSizedFile(
      path.join(mediaRoot, 'Anime', 'Cang Yuan Tu', 'Season 1', 'Cang.Yuan.Tu.S01E03.1080p.mkv'),
      'ep3-1080p',
    );
    writeSizedFile(
      path.join(mediaRoot, 'Anime', 'Cang Yuan Tu', 'Season 1', 'Cang.Yuan.Tu.S01E03.720p.mkv'),
      'ep3-720p',
    );
    writeSizedFile(
      path.join(mediaRoot, 'Anime', 'Cang Yuan Tu', 'Season 1', 'Cang.Yuan.Tu.S01E05.1080p.mkv'),
      'ep5-data',
    );
    for (let ep = 1; ep <= 3; ep += 1) {
      writeSizedFile(
        path.join(mediaRoot, 'Anime', 'Cang Yuan Tu', 'Season 2', `Cang.Yuan.Tu.S02E0${ep}.1080p.mkv`),
        `s2-ep${ep}`,
      );
    }
    // Second series on nested directory to verify >30 real files & Persian/English alias search
    for (let ep = 1; ep <= 25; ep += 1) {
      const epStr = String(ep).padStart(2, '0');
      writeSizedFile(
        path.join(mediaRoot, 'Donghua', 'Xian Ni', `Xian.Ni.S01E${epStr}.1080p.mkv`),
        `xian-ni-${epStr}`,
      );
    }
    // Non-media file must be ignored by scanner
    writeSizedFile(path.join(mediaRoot, 'Anime', 'notes.txt'), 'ignore me');

    const store = new ArchiveStore({ dataDir });
    const drv = store.addCustomDrive({ path: mediaRoot, display_name: 'Temp Archive' });
    assert.equal(drv.scan_status, 'never_scanned');

    store.startScan([drv.id], 'full');
    await store.waitForActiveScan();

    assert.equal(store.files.length, 33);
    const ep1Rec = store.files.find((f) => f.filename === 'Cang.Yuan.Tu.S01E01.1080p.mkv');
    assert.ok(ep1Rec);
    assert.equal(ep1Rec.size_bytes, sizeEp1);
    assert.equal(ep1Rec.path, path.join(mediaRoot, 'Anime', 'Cang Yuan Tu', 'Season 1', 'Cang.Yuan.Tu.S01E01.1080p.mkv'));

    // Smart search using Persian alias expands to English folder scanned from disk
    const searchRes = store.search('مرتد جاودانه');
    assert.ok(searchRes.total_results >= 1);
    const first = searchRes.results[0] as { title_en: string; file_count: number };
    assert.equal(first.title_en.toLowerCase(), 'xian ni');
    assert.equal(first.file_count, 25);

    // Missing & duplicate episode detection from real files
    const cyt = store.mediaItems.find((m) => m.title_en.toLowerCase().includes('cang yuan tu'));
    assert.ok(cyt);
    const cytFiles = store.files.filter((f) => f.media_item_id === cyt.id);
    const analysis = analyzeEpisodesForItem(cyt, cytFiles);
    assert.equal(analysis.total_missing_episodes, 1);
    assert.equal(analysis.total_duplicate_episodes, 1);
    assert.deepEqual(analysis.seasons[0].missing_episodes, [4]);

    // Delete one real file on disk and re-run full scan -> marked deleted cleanly
    const targetDelete = path.join(mediaRoot, 'Donghua', 'Xian Ni', 'Xian.Ni.S01E25.1080p.mkv');
    fs.unlinkSync(targetDelete);
    store.startScan([drv.id], 'full');
    await store.waitForActiveScan();
    assert.equal(store.files.length, 32);
    assert.equal(store.sessions[0].deleted_files, 1);

    const report = store.getDriveReport(drv.id);
    assert.ok(report.total_indexed_bytes > 0);
    assert.ok(Array.isArray(report.extensions) && report.extensions.length > 0);
    assert.equal(report.duplicate_files, 2);
  }));

test('Real scanner supports pause, resume, and cancel controls', () =>
  withTempEnv(async ({ tmpRoot, dataDir }) => {
    const mediaRoot = path.join(tmpRoot, 'big-archive');
    for (let d = 1; d <= 15; d += 1) {
      for (let e = 1; e <= 3; e += 1) {
        writeSizedFile(
          path.join(mediaRoot, `Show${d}`, `Show${d}.S01E0${e}.1080p.mkv`),
          `data-${d}-${e}`,
        );
      }
    }

    const store = new ArchiveStore({ dataDir });
    const drv = store.addCustomDrive({ path: mediaRoot, display_name: 'Pause Test' });

    // Start and pause immediately
    const [sessId] = store.startScan([drv.id], 'full');
    store.requestPause();
    await store.waitForActiveScan();

    const sessAfterPause = store.sessions.find((s) => s.id === sessId)!;
    assert.ok(['paused', 'completed'].includes(sessAfterPause.status));

    if (sessAfterPause.status === 'paused') {
      assert.ok(Array.isArray(sessAfterPause.pending_dirs));
      store.resumeScan(sessId);
      await store.waitForActiveScan();
    }
    assert.equal(store.files.length, 45);
    assert.equal(store.sessions.find((s) => s.id === sessId)?.status, 'completed');

    // Start and cancel
    const [cancelSessId] = store.startScan([drv.id], 'incremental');
    store.requestCancel();
    await store.waitForActiveScan();
    const cancelSess = store.sessions.find((s) => s.id === cancelSessId)!;
    assert.ok(['cancelled', 'completed'].includes(cancelSess.status));
  }));

test('Real scanner records unreadable/missing directory errors without crashing', () =>
  withTempEnv(async ({ tmpRoot, dataDir }) => {
    const mediaRoot = path.join(tmpRoot, 'err-archive');
    writeSizedFile(path.join(mediaRoot, 'GoodShow', 'GoodShow.S01E01.1080p.mkv'), 'ok');
    const lockedDir = path.join(mediaRoot, 'LockedDir');
    writeSizedFile(path.join(lockedDir, 'Secret.S01E01.1080p.mkv'), 'secret');

    const store = new ArchiveStore({ dataDir });
    const drv = store.addCustomDrive({ path: mediaRoot, display_name: 'Error Test' });

    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    if (!isRoot && process.platform !== 'win32') {
      fs.chmodSync(lockedDir, 0o000);
    }
    try {
      store.startScan([drv.id], 'full');
      await store.waitForActiveScan();
      // Scanner must finish cleanly and index the accessible show
      assert.equal(drv.scan_status, 'completed');
      assert.ok(store.files.some((f) => f.filename === 'GoodShow.S01E01.1080p.mkv'));
      if (!isRoot && process.platform !== 'win32') {
        assert.ok(store.errors.some((e) => e.path.includes('LockedDir')));
      }
    } finally {
      if (!isRoot && process.platform !== 'win32') {
        fs.chmodSync(lockedDir, 0o755);
      }
    }

    // Missing drive path records error instead of throwing/crashing
    const missingPath = path.join(tmpRoot, 'does-not-exist-drive');
    const missingDrv = store.addCustomDrive({ path: missingPath, display_name: 'Missing' });
    store.startScan([missingDrv.id], 'full');
    await store.waitForActiveScan();
    assert.ok(store.errors.some((e) => e.drive_id === missingDrv.id));
  }));

test('ArchiveStore persists drives, files, aliases, settings, and poster blobs across reload', () =>
  withTempEnv(async ({ tmpRoot, dataDir }) => {
    const mediaRoot = path.join(tmpRoot, 'persist-media');
    writeSizedFile(path.join(mediaRoot, 'Solo Leveling', 'Solo.Leveling.S01E01.1080p.mkv'), 'solo-ep1');

    const store1 = new ArchiveStore({ dataDir });
    const drv = store1.addCustomDrive({ path: mediaRoot, display_name: 'Persistent Drive' });
    store1.startScan([drv.id], 'full');
    await store1.waitForActiveScan();

    store1.importAliasesBulk('Solo Leveling = سولو لولینگ = تک‌رو');
    store1.settings.read_only_mode = 'false';
    const mediaId = store1.mediaItems[0].id;
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    store1.setPosterBlob(mediaId, fakePng, 'image/png');
    store1.save();

    // Reload brand-new ArchiveStore from the same dataDir
    const store2 = new ArchiveStore({ dataDir });
    assert.equal(store2.drives.length, 1);
    assert.equal(store2.drives[0].display_name, 'Persistent Drive');
    assert.equal(store2.files.length, 1);
    assert.equal(store2.settings.read_only_mode, 'false');
    assert.ok(store2.aliases.some((a) => a.alias_text === 'سولو لولینگ'));
    const loadedPoster = store2.getPosterBlob(mediaId);
    assert.ok(loadedPoster);
    assert.equal(loadedPoster.mime, 'image/png');
    assert.deepEqual(loadedPoster.data, fakePng);
  }));

test('Secrets (api_hash and tmdb_api_key) never leak into persisted state, logs, or backups', () =>
  withTempEnv(({ dataDir }) => {
    const rawHash = '0123456789abcdef0123456789abcdef';
    const rawTmdb = 'tmdb_super_secret_key_987654';
    const store = new ArchiveStore({ dataDir });
    store.settings.tmdb_api_key = rawTmdb;
    const savedCfg = store.saveTelegramConfig({
      api_id: '12345678',
      api_hash: rawHash,
      proxy: '127.0.0.1:1080',
    });
    assert.equal(savedCfg.api_hash_configured, true);
    assert.ok(!savedCfg.api_hash_masked.includes('0123456789'));

    store.logActivity(`test leak check ${rawHash} ${rawTmdb}`, 'info', 'test');
    store.save();

    const stateJson = fs.readFileSync(path.join(dataDir, 'archive-state.json'), 'utf8');
    assert.ok(!stateJson.includes(rawHash), 'api_hash must never be saved to disk');
    const parsedState = JSON.parse(stateJson) as { logs?: Array<{ message: string }> };
    assert.ok(
      !(JSON.stringify(parsedState.logs || []).includes(rawTmdb)),
      'tmdb_api_key must be redacted in persisted logs',
    );
    assert.ok(
      !(JSON.stringify(store.logs).includes(rawTmdb)),
      'tmdb_api_key must be redacted in memory logs',
    );

    const logPath = path.join(dataDir, 'logs', 'app.log');
    if (fs.existsSync(logPath)) {
      const appLog = fs.readFileSync(logPath, 'utf8');
      assert.ok(!appLog.includes(rawHash), 'api_hash must never appear in app.log');
      assert.ok(!appLog.includes(rawTmdb), 'tmdb_api_key must never appear in app.log');
    }

    const backup = store.exportArchiveBackup();
    const backupStr = JSON.stringify(backup);
    assert.ok(!backupStr.includes(rawHash), 'api_hash must never appear in backup');
    assert.ok(!backupStr.includes(rawTmdb), 'tmdb_api_key must never appear in backup');
    assert.equal(backup.settings.tmdb_api_key, '[REDACTED]');

    // Reload: api_hash is stored ENCRYPTED inside vault.enc (never plaintext)
    const vaultPath = path.join(dataDir, 'vault.enc');
    assert.ok(fs.existsSync(vaultPath), 'encrypted vault.enc must exist');
    const vaultRaw = fs.readFileSync(vaultPath, 'utf8');
    assert.ok(!vaultRaw.includes(rawHash), 'vault.enc must NOT contain plaintext api_hash');
    const reloaded = new ArchiveStore({ dataDir });
    assert.equal(reloaded.getTelegramStatus().api_hash_configured, true);
    reloaded.clearTelegramConfig();
    assert.equal(reloaded.getTelegramStatus().api_hash_configured, false);
  }));

test('Real Organizer previews real files, enforces read-only & confirmation, blocks overwrite, moves safely, and supports Undo', () =>
  withTempEnv(({ tmpRoot, dataDir }) => {
    const incomingDir = path.join(tmpRoot, 'incoming');
    const targetRoot = path.join(tmpRoot, 'archive');
    const src1 = path.join(incomingDir, 'Dandadan.S01E01.1080p.mkv');
    const src2 = path.join(incomingDir, 'Dandadan.S01E02.1080p.mkv');
    writeSizedFile(src1, 'dandadan-ep1-payload');
    writeSizedFile(src2, 'dandadan-ep2-payload');

    const store = new ArchiveStore({ dataDir });
    const preview = store.previewIncomingFolder(incomingDir, targetRoot);
    assert.equal(preview.items.length, 2);
    assert.ok(preview.preview_id);
    assert.equal(preview.items[0].source_path, src1);

    // 1. Blocked in read-only mode (default)
    assert.throws(() => store.applyOrganizerPlan(preview.items, true, preview.preview_id));
    assert.equal(fs.existsSync(src1), true);

    // 2. Blocked without explicit user confirmation
    store.settings.read_only_mode = 'false';
    assert.throws(() => store.applyOrganizerPlan(preview.items, false, preview.preview_id));
    assert.equal(fs.existsSync(src1), true);

    // 3. Blocked with mismatched preview_id
    assert.throws(() => store.applyOrganizerPlan(preview.items, true, 'wrong-preview-id'));

    // 4. Destination conflict must NOT overwrite existing file
    const conflictDest = preview.items[1].proposed_dest;
    writeSizedFile(conflictDest, 'EXISTING-USER-FILE');
    const applied = store.applyOrganizerPlan(preview.items, true, preview.preview_id);
    assert.equal(applied.moved_count, 1);
    assert.ok(applied.skipped_count >= 1);
    assert.ok(applied.batch_id);

    // First file really moved on disk
    assert.equal(fs.existsSync(src1), false);
    assert.equal(fs.readFileSync(preview.items[0].proposed_dest, 'utf8'), 'dandadan-ep1-payload');
    // Second file untouched & existing destination preserved!
    assert.equal(fs.existsSync(src2), true);
    assert.equal(fs.readFileSync(conflictDest, 'utf8'), 'EXISTING-USER-FILE');

    // 5. Undo moves file back safely
    const history = store.getOrganizerHistory();
    assert.equal(history.length, 1);
    const undone = store.undoOrganizerBatch(applied.batch_id!);
    assert.equal(undone.restored_count, 1);
    assert.equal(fs.existsSync(src1), true);
    assert.equal(fs.readFileSync(src1, 'utf8'), 'dandadan-ep1-payload');
    assert.equal(fs.existsSync(preview.items[0].proposed_dest), false);

    // Re-running undo on an already undone batch throws
    assert.throws(() => store.undoOrganizerBatch(applied.batch_id!));
  }));

test('buildCleanDownloadsPlan and buildFixNamesPlan use real data only (no hardcoded samples)', () =>
  withTempEnv(async ({ tmpRoot, dataDir }) => {
    const store = new ArchiveStore({ dataDir });
    // Unset incoming folder -> honest available: false, zero sample items
    const unsetPlan = buildCleanDownloadsPlan(store);
    assert.equal(unsetPlan.available, false);
    assert.equal(unsetPlan.files.length, 0);

    // Empty media index -> zero fake fixnames rows
    const emptyFix = buildFixNamesPlan(store);
    assert.equal(emptyFix.count, 0);
    assert.equal(emptyFix.items.length, 0);

    // Real downloads folder with broken, 0-byte, duplicate, and healthy files
    const dlDir = path.join(tmpRoot, 'downloads');
    const archDir = path.join(tmpRoot, 'arch');
    writeSizedFile(path.join(archDir, 'ShowA', 'ShowA.S01E01.1080p.mkv'), 'existing-ep1');
    writeSizedFile(path.join(dlDir, 'incomplete.mkv.part'), 'partial');
    writeSizedFile(path.join(dlDir, 'zero.mkv'), '');
    writeSizedFile(path.join(dlDir, 'ShowA.S01E01.1080p.mkv'), 'dup-ep1');
    writeSizedFile(path.join(dlDir, 'Healthy.S01E02.1080p.mkv'), 'ok-ep2');

    const drv = store.addCustomDrive({ path: archDir, display_name: 'Arch' });
    store.startScan([drv.id], 'full');
    await store.waitForActiveScan();

    const plan = buildCleanDownloadsPlan(store, dlDir);
    assert.equal(plan.available, true);
    assert.equal(plan.files.filter((i) => i.status === 'broken').length, 2);
    assert.equal(plan.files.filter((i) => i.status === 'duplicate').length, 1);
    assert.equal(plan.files.filter((i) => i.status === 'good').length, 1);
  }));

test('checkLocalRequestOrigin allows loopback and rejects foreign/cross-site origins', () => {
  assert.equal(
    checkLocalRequestOrigin({ host: '127.0.0.1:3000', origin: 'http://localhost:3000' }).allowed,
    true,
  );
  assert.equal(
    checkLocalRequestOrigin({ host: 'localhost:3000', origin: 'http://127.0.0.1:3000' }).allowed,
    true,
  );
  assert.equal(
    checkLocalRequestOrigin({ host: '127.0.0.1:3000' }).allowed,
    true,
  );
  assert.equal(
    checkLocalRequestOrigin({ host: '127.0.0.1:3000', origin: 'https://evil.example' }).allowed,
    false,
  );
  assert.equal(
    checkLocalRequestOrigin({ host: '127.0.0.1:3000', origin: 'null' }).allowed,
    false,
  );
  assert.equal(
    checkLocalRequestOrigin({ host: '127.0.0.1:3000', secFetchSite: 'cross-site' }).allowed,
    false,
  );
  // Reverse-proxied same-origin requests (X-Forwarded-Host, APP_URL, or HTTPS same-origin behind loopback)
  assert.equal(
    checkLocalRequestOrigin({
      host: '127.0.0.1:3000',
      forwardedHost: 'ais-dev-example.us-west1.run.app',
      origin: 'https://ais-dev-example.us-west1.run.app',
      secFetchSite: 'same-origin',
    }).allowed,
    true,
  );
  assert.equal(
    checkLocalRequestOrigin({
      host: '127.0.0.1:3000',
      origin: 'https://ais-pre-example.us-west1.run.app',
      secFetchSite: 'same-origin',
    }).allowed,
    true,
  );
  assert.equal(
    checkLocalRequestOrigin({
      host: '127.0.0.1:3000',
      origin: 'https://my-app.example.com',
      allowedOrigins: ['https://my-app.example.com'],
    }).allowed,
    true,
  );
  // Plain HTTP non-loopback origin must still be rejected even with same-origin header
  assert.equal(
    checkLocalRequestOrigin({
      host: '127.0.0.1:3000',
      origin: 'http://evil.example',
      secFetchSite: 'same-origin',
    }).allowed,
    false,
  );
  // Foreign .run.app origin without same-origin / forwarded host must be rejected
  assert.equal(
    checkLocalRequestOrigin({
      host: '127.0.0.1:3000',
      origin: 'https://attacker-app.us-west1.run.app',
    }).allowed,
    false,
  );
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

test('checkMissingMarvelDc filters company and type accurately', () =>
  withTempEnv(({ dataDir }) => {
    const store = new ArchiveStore({ dataDir });
    const dcSeries = checkMissingMarvelDc(store, { only: 'DC', type: 'series' });
    assert.ok(dcSeries.total > 0);
    assert.ok(dcSeries.missing.every((m) => m.company === 'DC' && m.kind === 'S'));
  }));

test('ArchiveStore Telegram config validates, masks api_hash, and imports channels', () =>
  withTempEnv(({ dataDir }) => {
    const store = new ArchiveStore({ dataDir });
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
  }));

test('ArchiveStore oneClickAutoScan scans real existing drive and reports unreachable drive honestly', () =>
  withTempEnv(async ({ tmpRoot, dataDir }) => {
    const mediaRoot = path.join(tmpRoot, 'auto-scan-drv');
    writeSizedFile(path.join(mediaRoot, 'Xian Ni', 'Xian.Ni.S01E01.1080p.mkv'), 'ep1');
    const store = new ArchiveStore({ dataDir });
    const drv = store.addCustomDrive({ path: mediaRoot, display_name: 'AutoScanDisk' });

    const byDrive = store.oneClickAutoScan(drv.label);
    assert.equal(byDrive.matched_drive?.label, drv.label);
    assert.equal(byDrive.scan_started, true);
    assert.equal(byDrive.scan_error, null);
    await store.waitForActiveScan();

    const byTitle = store.oneClickAutoScan('مرتد جاودانه');
    assert.ok(byTitle.search.total_results >= 1);
    assert.ok(byTitle.episode_summaries.length >= 1);

    // Unreachable Windows-style path must NOT claim scan succeeded
    const fakeWin = store.addCustomDrive({ path: 'Z:\\', display_name: 'Offline Z' });
    const offline = store.oneClickAutoScan('Z:');
    assert.equal(offline.scan_started, false);
    assert.ok(offline.scan_error);
    assert.equal(store.drives.find((d) => d.id === fakeWin.id)?.scan_status, 'never_scanned');
  }));

test('ArchiveStore adds custom drives, prevents duplicates, and deletes cleanly', () =>
  withTempEnv(({ dataDir }) => {
    const store = new ArchiveStore({ dataDir });
    const added = store.addCustomDrive({ path: 'g', display_name: 'هارد انیمه', total_gb: 2000 });
    assert.equal(added.path, 'G:\\');
    assert.equal(added.label, 'G:');
    assert.throws(() => store.addCustomDrive({ path: 'G:\\' }));

    store.deleteDrive(added.id);
    assert.equal(store.drives.length, 0);
  }));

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

test('ArchiveStore analytics breakdown, bulk alias import, and custom real folders work cleanly', () =>
  withTempEnv(({ tmpRoot, dataDir }) => {
    const folder = path.join(tmpRoot, 'Kaiju No. 8 (2024)');
    writeSizedFile(path.join(folder, 'Kaiju.No.8.S01E01.1080p.mkv'), 'k1');
    writeSizedFile(path.join(folder, 'Kaiju.No.8.S01E02.1080p.mkv'), 'k2');

    const store = new ArchiveStore({ dataDir });
    const added = store.addCustomFolder({
      folder_path: folder,
      title_en: 'Kaiju No. 8',
      title_fa: 'کایجو شماره ۸',
    });
    assert.equal(added.files_added, 2);
    assert.equal(store.listFolders().length, 1);
    assert.throws(() => store.addCustomFolder({ folder_path: `${folder}${path.sep}` }));

    const analytics = store.getAnalyticsBreakdown();
    assert.ok(analytics.by_type.length > 0);
    assert.equal(analytics.drive_storage.length, store.drives.length);

    const imp = store.importAliasesBulk('Kaiju No. 8 = کایجو');
    assert.equal(imp.added, 1);

    const del = store.deleteFolder(folder);
    assert.equal(del.removed_files, 2);
    assert.equal(store.listFolders().length, 0);
  }));

test('ArchiveStore links multiple folders and auto-sequences overlapping episode numbers', () =>
  withTempEnv(({ dataDir }) => {
    const store = new ArchiveStore({ dataDir });
    const p1 = store.importPickedFolder({
      folder_path: 'I:\\Anime\\TestShow_Part1',
      files: [
        { name: 'Test.Show.S01E01.1080p.mkv', size_bytes: 1000 },
        { name: 'Test.Show.S01E02.1080p.mkv', size_bytes: 1000 },
      ],
    });
    const p2 = store.importPickedFolder({
      folder_path: 'J:\\Backup\\TestShow_Part2',
      files: [
        { name: 'Test.Show.S01E01.1080p.mkv', size_bytes: 1000 },
        { name: 'Test.Show.S01E02.1080p.mkv', size_bytes: 1000 },
      ],
    });

    const preview = store.previewLinkFolders({
      folder_paths: [p1.folder!.folder_path, p2.folder!.folder_path],
      unified_title_en: 'Test Show',
      mode: 'auto_sequence',
    });
    assert.equal(preview.adjustments[1].episode_offset, 2);
    assert.deepEqual(preview.episode_analysis.seasons[0].present_ranges, ['1-4']);
    assert.equal(preview.episode_analysis.total_missing_episodes, 0);

    const applied = store.linkAndAlignFolders({
      folder_paths: [p1.folder!.folder_path, p2.folder!.folder_path],
      unified_title_en: 'Test Show Unified',
      unified_title_fa: 'نمایش آزمایشی',
      mode: 'auto_sequence',
    });
    assert.equal(applied.connected_folders, 2);
    assert.equal(applied.updated_files, 4);
    assert.deepEqual(applied.episode_analysis.seasons[0].present_ranges, ['1-4']);
    assert.equal(applied.episode_analysis.folders.length, 2);
    assert.equal(applied.episode_analysis.total_duplicate_episodes, 0);
  }));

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

test('ArchiveStore imports picked drives and folders with real file metadata and links them', () =>
  withTempEnv(({ dataDir }) => {
    const store = new ArchiveStore({ dataDir });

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
  }));

test('Enhanced parseMediaName and formatStandardFolderName follow anime_all.py rules', () => {
  assert.equal(formatStandardFolderName('Solo Leveling', 'سولو لولینگ', 2024), 'Solo Leveling&سولو لولینگ [2024]');
  assert.equal(formatStandardFolderName('Mob Psycho 100', '', 2016), 'Mob Psycho 100 [2016]');

  const dbl = parseMediaName('Frieren.S01E01-E02.1080p.v2.mkv', true);
  assert.equal(dbl.episode, 1);
  assert.equal(dbl.episode_end, 2);
  assert.equal(dbl.version, 2);

  const ova = parseMediaName('Attack.on.Titan.OVA.03.1080p.mkv', true);
  assert.equal(ova.special_type, 'ova');

  const mob = parseMediaName('Mob Psycho 100 S02E05 1080p.mkv', true);
  assert.ok(mob.title_en.includes('100'), `expected 100 preserved in title_en, got ${mob.title_en}`);
  assert.equal(mob.season, 2);
  assert.equal(mob.episode, 5);

  const sub = parseMediaName('Solo.Leveling.S01E01.fa.srt', true);
  assert.equal(sub.is_subtitle, true);
  const zip = parseMediaName('Solo.Leveling.Ch01-10.zip', true);
  assert.equal(zip.is_archive_bundle, true);
});

test('Encrypted Telegram vault saves, loads, and clears without exposing plaintext', () =>
  withTempEnv(({ dataDir }) => {
    const secretHash = 'fedcba9876543210fedcba9876543210';
    saveTelegramVault(dataDir, { api_id: '99887766', api_hash: secretHash, proxy: 'socks5://127.0.0.1:1080', phone: '+93700000000' });
    const mode = getVaultEncryptionMode(dataDir);
    assert.ok(mode === 'local_key' || mode === 'dpapi');
    const raw = fs.readFileSync(path.join(dataDir, 'vault.enc'), 'utf8');
    assert.ok(!raw.includes(secretHash));
    assert.ok(!raw.includes('99887766'));
    const loaded = loadTelegramVault(dataDir);
    assert.equal(loaded?.api_id, '99887766');
    assert.equal(loaded?.api_hash, secretHash);
    clearTelegramVault(dataDir);
    assert.equal(loadTelegramVault(dataDir), null);
    assert.equal(getVaultEncryptionMode(dataDir), 'empty');
  }));

test('sources.ts preserves exact source priority order and blocks SSRF URLs', () => {
  assert.equal(isSafePublicHttpUrl('https://valamoviez.org'), true);
  assert.equal(isSafePublicHttpUrl('http://127.0.0.1:8080'), false);
  assert.equal(isSafePublicHttpUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafePublicHttpUrl('http://192.168.1.5'), false);

  const cfg = parseLinkWebsText('https://example.org\nhttp://127.0.0.1:9000\ntmdb_api_key=abc123\n# comment');
  assert.deepEqual(cfg.sites, ['https://example.org']);
  assert.equal(cfg.tmdbKey, 'abc123');

  const ordered = buildOrderedSources('https://extra-site.org');
  assert.deepEqual(ordered, ['telegram', 'https://valamoviez.org', 'https://mymoviz.co', 'https://extra-site.org']);
});

test('Local poster.jpg inside folder has priority over online poster fallback', () =>
  withTempEnv(async ({ tmpRoot, dataDir }) => {
    const showDir = path.join(tmpRoot, 'ShowPoster');
    writeSizedFile(path.join(showDir, 'ShowPoster.S01E01.1080p.mkv'), 'ep1');
    const localJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    fs.writeFileSync(path.join(showDir, 'poster.jpg'), localJpg);

    const found = findLocalPosterInFolder(showDir);
    assert.ok(found);
    assert.equal(found.mimeType, 'image/jpeg');

    const store = new ArchiveStore({ dataDir });
    const drv = store.addCustomDrive({ path: tmpRoot, display_name: 'PosterDrive' });
    store.startScan([drv.id], 'full');
    await store.waitForActiveScan();

    const item = store.mediaItems[0];
    const blob = store.getPosterBlob(item.id);
    assert.ok(blob);
    assert.equal(blob.mime, 'image/jpeg');
    assert.deepEqual(blob.data, localJpg);
  }));

test('getIndependentDriveCards isolates metrics per drive and sums into all_card', () =>
  withTempEnv(async ({ tmpRoot, dataDir }) => {
    const dirA = path.join(tmpRoot, 'DriveA');
    const dirB = path.join(tmpRoot, 'DriveB');
    writeSizedFile(path.join(dirA, 'Alpha', 'Alpha.S01E01.1080p.mkv'), 'a1');
    writeSizedFile(path.join(dirA, 'Alpha', 'Alpha.S01E03.1080p.mkv'), 'a3'); // missing E02
    writeSizedFile(path.join(dirB, 'Beta', 'Beta.S01E01.1080p.mkv'), 'b1');

    const store = new ArchiveStore({ dataDir });
    const drvA = store.addCustomDrive({ path: dirA, display_name: 'Disk A' });
    const drvB = store.addCustomDrive({ path: dirB, display_name: 'Disk B' });

    store.startScan([drvA.id], 'full');
    await store.waitForActiveScan();

    const snap1 = store.getIndependentDriveCards();
    const cardA1 = snap1.drives.find((c) => c.id === drvA.id)!;
    const cardB1 = snap1.drives.find((c) => c.id === drvB.id)!;
    assert.equal(cardA1.files_count, 2);
    assert.equal(cardA1.missing_count, 1);
    assert.equal(cardB1.files_count, 0);

    // Scanning B must not change A's metrics
    store.startScan([drvB.id], 'full');
    await store.waitForActiveScan();

    const snap2 = store.getIndependentDriveCards();
    const cardA2 = snap2.drives.find((c) => c.id === drvA.id)!;
    const cardB2 = snap2.drives.find((c) => c.id === drvB.id)!;
    assert.equal(cardA2.files_count, 2);
    assert.equal(cardA2.missing_count, 1);
    assert.equal(cardB2.files_count, 1);
    assert.equal(snap2.all_card.files_count, cardA2.files_count + cardB2.files_count);
    assert.equal(snap2.all_card.missing_count, cardA2.missing_count + cardB2.missing_count);
  }));

test('restoreArchiveBackup restores drives/files/settings safely without wiping Telegram vault', () =>
  withTempEnv(({ dataDir }) => {
    const store1 = new ArchiveStore({ dataDir });
    store1.addCustomDrive({ path: 'G:\\', display_name: 'Backup Disk' });
    store1.settings.incoming_folder = 'D:\\Incoming';
    store1.saveTelegramConfig({ api_id: '11223344', api_hash: '00112233445566778899aabbccddeeff' });
    const backup = store1.exportArchiveBackup();

    const dataDir2 = path.join(path.dirname(dataDir), 'data2');
    fs.mkdirSync(dataDir2, { recursive: true });
    const store2 = new ArchiveStore({ dataDir: dataDir2 });
    store2.saveTelegramConfig({ api_id: '55667788', api_hash: 'ffeeddccbbaa99887766554433221100' });
    const restored = store2.restoreArchiveBackup(backup);
    assert.equal(restored.drives, 1);
    assert.equal(store2.settings.incoming_folder, 'D:\\Incoming');
    assert.equal(store2.getTelegramStatus().api_id_configured, true);
    assert.equal(store2.getTelegramStatus().api_hash_configured, true);
  }));

test('FFmpeg engine renders preview PNG and burns Persian SRT + logo without altering original video', () =>
  withTempEnv(async ({ tmpRoot }) => {
    const status = await checkFfmpegStatus();
    if (!status.available) {
      return; // honestly skip only when FFmpeg is absent
    }

    const srcVideo = path.join(tmpRoot, 'sample.mp4');
    const srtFile = path.join(tmpRoot, 'sample.fa.srt');
    const logoFile = path.join(tmpRoot, 'logo.png');

    execFileSync(status.ffmpeg_path, [
      '-y', '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=320x180:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', srcVideo,
    ], { stdio: 'ignore' });
    execFileSync(status.ffmpeg_path, [
      '-y', '-f', 'lavfi', '-i', 'color=c=0xf59e0b:s=32x32:d=1',
      '-frames:v', '1', logoFile,
    ], { stdio: 'ignore' });
    fs.writeFileSync(srtFile, '1\n00:00:00,000 --> 00:00:01,000\nسلام آزمایش زیرنویس\n', 'utf8');

    const origBytes = fs.readFileSync(srcVideo);
    const png = await renderPreviewFrame({
      video_path: srcVideo,
      subtitle_path: status.has_libass ? srtFile : undefined,
      logo_path: logoFile,
      logo_position: 'bottom-right',
      logo_size_pct: 15,
      logo_opacity: 0.85,
      preview_seconds: 0.2,
    });
    assert.ok(png.length > 100);
    assert.equal(png[0], 0x89);
    assert.equal(png[1], 0x50);

    const mgr = new VideoJobManager();
    const outDir = path.join(tmpRoot, 'out');
    const job = mgr.enqueue({
      video_path: srcVideo,
      subtitle_path: status.has_libass ? srtFile : undefined,
      logo_path: logoFile,
      logo_position: 'top-right',
      output_dir: outDir,
    });

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const sum = mgr.getActiveSummary();
      const cur = sum.jobs.find((j) => j.id === job.id);
      if (cur && (cur.status === 'completed' || cur.status === 'failed' || cur.status === 'cancelled')) {
        assert.equal(cur.status, 'completed', cur.error || 'FFmpeg job failed');
        assert.ok(fs.existsSync(cur.output_path));
        assert.ok(cur.output_path !== srcVideo);
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.deepEqual(fs.readFileSync(srcVideo), origBytes, 'Original video must never be modified');
  }));

test('Win32_LogicalDisk parser handles internal, USB, network drives and single-object JSON', () => {
  const cmd = buildWindowsLogicalDisksPowerShellCommand();
  assert.ok(cmd.includes('Get-CimInstance Win32_LogicalDisk'));
  assert.ok(cmd.includes('ConvertTo-Json'));

  const psDialog = buildWindowsThisPcPowerShellCommand('Pick Folder');
  assert.ok(psDialog.includes('TopMost'));
  assert.ok(psDialog.includes('FolderBrowserDialog'));
  assert.ok(psDialog.includes('MyComputer'));

  const single = parseWindowsLogicalDisksJson(JSON.stringify({
    DeviceID: 'd:',
    VolumeName: 'Anime Disk',
    DriveType: 3,
    Size: 1_000_000_000_000,
    FreeSpace: 400_000_000_000,
    FileSystem: 'NTFS',
  }));
  assert.equal(single.length, 1);
  assert.equal(single[0].device_id, 'D:');
  assert.equal(single[0].slug, 'D');
  assert.equal(single[0].used_pct, 60);
  assert.equal(single[0].drive_type, 'fixed');
  assert.equal(single[0].is_online, true);

  const multi = parseWindowsLogicalDisksJson(JSON.stringify([
    { DeviceID: 'E:', VolumeName: 'USB Stick', DriveType: 2, Size: 64_000_000_000, FreeSpace: 32_000_000_000, FileSystem: 'exFAT' },
    { DeviceID: 'Z:', VolumeName: 'NAS Archive', DriveType: 4, Size: 2_000_000_000_000, FreeSpace: 500_000_000_000, FileSystem: 'NTFS' },
  ]));
  assert.equal(multi.length, 2);
  assert.equal(multi[0].drive_type, 'removable');
  assert.equal(multi[1].drive_type, 'network');
  assert.equal(driveSlugFromPath('D:\\'), 'D');
});

test('inspectDirectoryOnDisk has no 500-file cap and no depth limit', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smam-nolimit-'));
  try {
    const deepDir = path.join(tmpRoot, 'L1', 'L2', 'L3', 'L4', 'L5');
    fs.mkdirSync(deepDir, { recursive: true });
    for (let i = 1; i <= 520; i++) {
      const target = i === 520 ? deepDir : tmpRoot;
      fs.writeFileSync(path.join(target, `Show.S01E${String(i).padStart(4, '0')}.mkv`), 'x');
    }
    const info = inspectDirectoryOnDisk(tmpRoot);
    assert.equal(info.file_count, 520, 'Must index all 520 files including level-5 deep folder');
    const browse = listSubfoldersOnDisk(tmpRoot);
    assert.equal(browse.is_online, true);
    assert.equal(browse.folders.length, 1);
    assert.equal(browse.folders[0].name, 'L1');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Per-drive pages isolate data strictly, prevent duplicate adds, and preserve offline drives', () =>
  withTempEnv(({ tmpRoot, dataDir }) => {
    const driveD = path.join(tmpRoot, 'DriveD');
    const driveE = path.join(tmpRoot, 'DriveE');
    fs.mkdirSync(path.join(driveD, 'Solo Leveling'), { recursive: true });
    fs.mkdirSync(path.join(driveE, 'One Piece'), { recursive: true });
    fs.writeFileSync(path.join(driveD, 'Solo Leveling', 'Solo.Leveling.S01E01.mkv'), 'ep1');
    fs.writeFileSync(path.join(driveD, 'Solo Leveling', 'Solo.Leveling.S01E03.mkv'), 'ep3'); // ep2 missing on D
    fs.writeFileSync(path.join(driveE, 'One Piece', 'One.Piece.S01E01.mkv'), 'op1');

    const store = new ArchiveStore({ dataDir });
    const first = store.upsertDriveFromSystem({ path: driveD, label: 'D:', display_name: 'Anime D' });
    assert.equal(first.created, true);
    const repeat = store.upsertDriveFromSystem({ path: driveD, label: 'D:' });
    assert.equal(repeat.created, false, 'Must not duplicate already added drive');
    assert.equal(store.drives.length, 1);

    const second = store.upsertDriveFromSystem({ path: driveE, label: 'E:', display_name: 'Anime E' });
    assert.equal(second.created, true);

    store.importPickedDrive({
      folder_path: driveD,
      files: [
        { name: 'Solo.Leveling.S01E01.mkv', size_bytes: 100, relative_path: 'Solo Leveling/Solo.Leveling.S01E01.mkv' },
        { name: 'Solo.Leveling.S01E03.mkv', size_bytes: 100, relative_path: 'Solo Leveling/Solo.Leveling.S01E03.mkv' },
      ],
    });
    store.importPickedDrive({
      folder_path: driveE,
      files: [
        { name: 'One.Piece.S01E01.mkv', size_bytes: 200, relative_path: 'One Piece/One.Piece.S01E01.mkv' },
      ],
    });

    const detailD = store.getDriveDetail('D');
    assert.equal(detailD.items.length, 1);
    assert.equal(detailD.drive.files_count, 2);
    assert.equal(detailD.drive.missing_count, 1);
    assert.equal(detailD.drive.is_online, true);

    const detailE = store.getDriveDetail('E');
    assert.equal(detailE.items.length, 1);
    assert.equal(detailE.drive.files_count, 1);
    assert.equal(detailE.drive.missing_count, 0);

    // Disconnect Drive D physically — data must stay preserved and marked offline!
    fs.rmSync(driveD, { recursive: true, force: true });
    store.refreshDriveMetrics();

    const reloaded = new ArchiveStore({ dataDir });
    const offlineD = reloaded.getDriveDetail('D');
    assert.equal(offlineD.drive.is_online, false, 'Disconnected drive must show offline');
    assert.equal(offlineD.drive.files_count, 2, 'Offline drive data must be preserved');
    assert.equal(offlineD.items.length, 1);
  }));

test('isPersianText and buildProxyPosterUrl handle Persian titles and block private URLs', () => {
  assert.equal(isPersianText('سولو لولینگ'), true);
  assert.equal(isPersianText('Solo Leveling'), false);
  assert.equal(isPersianText('تلقین Inception'), true);

  assert.equal(buildProxyPosterUrl('http://127.0.0.1:3000/secret.png'), '');
  assert.equal(buildProxyPosterUrl('http://localhost/admin'), '');
  assert.equal(buildProxyPosterUrl('javascript:alert(1)'), '');
  assert.equal(
    buildProxyPosterUrl('https://m.media-amazon.com/images/M/sample._V1_SX450.jpg'),
    '/api/posters/proxy?url=https%3A%2F%2Fm.media-amazon.com%2Fimages%2FM%2Fsample._V1_SX450.jpg',
  );
});

test('getPosterApiUrl returns auto=1 when missing and clears miss cache when poster is saved', () =>
  withTempEnv(({ dataDir }) => {
    const store = new ArchiveStore({ dataDir });
    const driveDir = path.join(dataDir, 'media_drive');
    fs.mkdirSync(path.join(driveDir, 'Inception'), { recursive: true });
    store.upsertDriveFromSystem({ path: driveDir, label: 'M:' });
    store.importPickedDrive({
      folder_path: driveDir,
      files: [{ name: 'Inception.2010.mkv', size_bytes: 500, relative_path: 'Inception/Inception.2010.mkv' }],
    });

    const item = store.mediaItems[0];
    assert.ok(item, 'Media item should exist');
    assert.equal(store.getPosterBlob(item.id), null, 'No poster initially');
    assert.equal(store.getPosterApiUrl(item.id, true), `/api/media/${item.id}/poster-image?auto=1`);
    assert.equal(store.getPosterApiUrl(item.id, false), null);

    const searchHit = store.search('Inception');
    assert.equal(searchHit.results.length, 1);
    assert.equal(searchHit.results[0].poster_api_url, `/api/media/${item.id}/poster-image?auto=1`);

    store.setPosterBlob(item.id, Buffer.from([137, 80, 78, 71]), 'image/png');
    assert.equal(store.getPosterApiUrl(item.id, true), `/api/media/${item.id}/poster-image`);
    assert.ok(store.getPosterBlob(item.id) !== null, 'Poster blob must be returned after clearing miss cache');
  }));
