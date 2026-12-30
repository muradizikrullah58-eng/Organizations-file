import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP_DIR_NAME = 'SmartMediaArchiveManager';
export const STATE_FILENAME = 'archive-state.json';
export const POSTERS_DIRNAME = 'posters';
export const LOGS_DIRNAME = 'logs';
export const APP_LOG_FILENAME = 'app.log';

/**
 * Resolves the persistent application data directory:
 * - SMAM_DATA_DIR env var if explicitly provided (used by tests and portable overrides)
 * - Windows: %LOCALAPPDATA%\SmartMediaArchiveManager
 * - macOS:   ~/Library/Application Support/SmartMediaArchiveManager
 * - Linux:   ${XDG_DATA_HOME:-~/.local/share}/SmartMediaArchiveManager
 */
export function resolveDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const override = (env.SMAM_DATA_DIR || '').trim();
  if (override) return path.resolve(override);

  if (platform === 'win32') {
    const localAppData = (env.LOCALAPPDATA || '').trim();
    if (localAppData) return path.join(localAppData, APP_DIR_NAME);
    const home = os.homedir();
    return path.join(home, 'AppData', 'Local', APP_DIR_NAME);
  }

  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_DIR_NAME);
  }

  const xdg = (env.XDG_DATA_HOME || '').trim();
  if (xdg) return path.join(xdg, APP_DIR_NAME);
  return path.join(os.homedir(), '.local', 'share', APP_DIR_NAME);
}

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function ensureDataLayout(dataDir: string): {
  dataDir: string;
  stateFile: string;
  postersDir: string;
  logsDir: string;
  logFile: string;
} {
  const postersDir = path.join(dataDir, POSTERS_DIRNAME);
  const logsDir = path.join(dataDir, LOGS_DIRNAME);
  ensureDir(dataDir);
  ensureDir(postersDir);
  ensureDir(logsDir);
  return {
    dataDir,
    stateFile: path.join(dataDir, STATE_FILENAME),
    postersDir,
    logsDir,
    logFile: path.join(logsDir, APP_LOG_FILENAME),
  };
}

/**
 * Redacts known secrets (api_hash, tmdb_api_key, proxy credentials, bearer tokens, etc.)
 * from any string destined for logs, error messages, or backups.
 */
export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  if (!input) return '';
  let out = String(input);

  for (const raw of extraSecrets) {
    const secret = String(raw || '').trim();
    if (secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }

  // Mask common key=value / JSON secret fields
  out = out.replace(
    /("(?:api_hash|tmdb_api_key|password|secret|token|authorization)"\s*:\s*")([^"]+)(")/gi,
    '$1[REDACTED]$3',
  );
  out = out.replace(
    /\b(api_hash|tmdb_api_key|password|passwd|secret|token)\s*([:=])\s*([^\s"',;]+)/gi,
    '$1$2[REDACTED]',
  );
  // Mask credentials inside URLs (e.g. socks5://user:pass@host:port)
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3');
  // Mask Bearer tokens
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');

  return out;
}

/**
 * Writes JSON atomically (write temp file in same directory, then rename).
 * Never leaves a half-written corrupted state file on crash or power loss.
 */
export function atomicWriteJson(filePath: string, data: unknown, mode = 0o600): void {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    // Windows fallback when destination briefly held open or rename across edge state
    try {
      fs.copyFileSync(tmpPath, filePath);
      fs.unlinkSync(tmpPath);
    } catch {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }
}

export function readJsonFile<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function appendAppLog(
  dataDir: string,
  level: 'INFO' | 'WARN' | 'ERROR',
  category: string,
  message: string,
  extraSecrets: string[] = [],
  filename = APP_LOG_FILENAME,
): void {
  try {
    const logsDir = path.join(dataDir, LOGS_DIRNAME);
    ensureDir(logsDir);
    const logPath = path.join(logsDir, filename);
    const safeMsg = redactSecrets(message, extraSecrets).replace(/[\r\n]+/g, ' | ');
    const line = `[${new Date().toISOString()}] [${level}] [${category}] ${safeMsg}\n`;
    fs.appendFileSync(logPath, line, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Logging must never crash the main application loop
  }
}

export function mimeToPosterExt(mimeType: string): string {
  const m = String(mimeType || '').toLowerCase();
  if (m.includes('png')) return '.png';
  if (m.includes('webp')) return '.webp';
  if (m.includes('gif')) return '.gif';
  if (m.includes('bmp')) return '.bmp';
  return '.jpg';
}

export function posterExtToMime(ext: string): string {
  const e = String(ext || '').toLowerCase();
  if (e === '.png') return 'image/png';
  if (e === '.webp') return 'image/webp';
  if (e === '.gif') return 'image/gif';
  if (e === '.bmp') return 'image/bmp';
  return 'image/jpeg';
}

export function savePosterToDisk(
  dataDir: string,
  mediaId: number,
  data: Buffer,
  mimeType: string,
): { fileName: string; fullPath: string; mimeType: string } {
  const postersDir = path.join(dataDir, POSTERS_DIRNAME);
  ensureDir(postersDir);
  const ext = mimeToPosterExt(mimeType);
  const fileName = `media_${mediaId}${ext}`;
  const fullPath = path.join(postersDir, fileName);
  // Remove older extension variants for the same mediaId so stale posters aren't served
  for (const oldExt of ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']) {
    if (oldExt === ext) continue;
    const oldPath = path.join(postersDir, `media_${mediaId}${oldExt}`);
    if (fs.existsSync(oldPath)) {
      try {
        fs.unlinkSync(oldPath);
      } catch {
        // ignore
      }
    }
  }
  fs.writeFileSync(fullPath, data);
  return { fileName, fullPath, mimeType: posterExtToMime(ext) };
}

export function readPosterFromDisk(
  dataDir: string,
  mediaId: number,
): { data: Buffer; mimeType: string } | null {
  const postersDir = path.join(dataDir, POSTERS_DIRNAME);
  if (!fs.existsSync(postersDir)) return null;
  for (const ext of ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']) {
    const p = path.join(postersDir, `media_${mediaId}${ext}`);
    if (fs.existsSync(p)) {
      try {
        const data = fs.readFileSync(p);
        return { data, mimeType: posterExtToMime(ext) };
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Safely moves a file without EVER overwriting an existing destination or deleting the source
 * unless a cross-device copy has been byte-size verified.
 */
export function safeMoveFileNoOverwrite(sourcePath: string, destPath: string): { moved: true; method: 'rename' | 'copy_verify' } {
  const srcResolved = path.resolve(sourcePath);
  const dstResolved = path.resolve(destPath);

  if (srcResolved === dstResolved) {
    throw new Error('مسیر مبدأ و مقصد یکسان هستند.');
  }
  if (!fs.existsSync(srcResolved)) {
    throw new Error('فایل مبدأ پیدا نشد.');
  }
  const srcStat = fs.lstatSync(srcResolved);
  if (!srcStat.isFile()) {
    throw new Error('مورد مبدأ یک فایل معمولی نیست.');
  }
  if (fs.existsSync(dstResolved)) {
    throw new Error('فایل مقصد از قبل وجود دارد (بازنویسی مجاز نیست).');
  }

  ensureDir(path.dirname(dstResolved));

  try {
    fs.renameSync(srcResolved, dstResolved);
    return { moved: true, method: 'rename' };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV') throw err;
  }

  // Cross-device move (e.g. C:\ to D:\): copy to temp file in destination dir, verify size,
  // atomically link/rename WITHOUT overwriting, then remove source ONLY after verified copy.
  const tmpDest = `${dstResolved}.smam-copy-${process.pid}-${Date.now()}.tmp`;
  try {
    fs.copyFileSync(srcResolved, tmpDest, fs.constants.COPYFILE_EXCL);
    const tmpStat = fs.statSync(tmpDest);
    if (tmpStat.size !== srcStat.size) {
      throw new Error('اندازه فایل کپی‌شده با مبدأ مطابقت ندارد.');
    }
    if (fs.existsSync(dstResolved)) {
      throw new Error('فایل مقصد هم‌زمان ایجاد شد (بازنویسی مجاز نیست).');
    }
    // Exclusive move via hard link + unlink prevents any TOCTOU overwrite
    try {
      fs.linkSync(tmpDest, dstResolved);
      fs.unlinkSync(tmpDest);
    } catch {
      if (fs.existsSync(dstResolved)) {
        throw new Error('فایل مقصد هم‌زمان ایجاد شد (بازنویسی مجاز نیست).');
      }
      fs.renameSync(tmpDest, dstResolved);
    }
    fs.unlinkSync(srcResolved);
    return { moved: true, method: 'copy_verify' };
  } catch (err) {
    if (fs.existsSync(tmpDest)) {
      try {
        fs.unlinkSync(tmpDest);
      } catch {
        // ignore temp cleanup failure
      }
    }
    throw err;
  }
}

export function isPathInsideRoot(targetPath: string, rootPath: string): boolean {
  const normRoot = path.resolve(rootPath);
  const normTarget = path.resolve(targetPath);
  const cmpRoot = process.platform === 'win32' ? normRoot.toLowerCase() : normRoot;
  const cmpTarget = process.platform === 'win32' ? normTarget.toLowerCase() : normTarget;
  if (cmpTarget === cmpRoot) return true;
  const withSep = cmpRoot.endsWith(path.sep) ? cmpRoot : cmpRoot + path.sep;
  return cmpTarget.startsWith(withSep);
}
