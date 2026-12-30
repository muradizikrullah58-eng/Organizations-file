import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  ARCHIVE_EXTENSIONS,
  AUDIO_EXTENSIONS,
  BOOK_EXTENSIONS,
  GAME_EXTENSIONS,
  SUBTITLE_EXTENSIONS,
  VIDEO_EXTENSIONS,
} from './config.ts';
import { parseMediaName } from './metadata.ts';

const execFileAsync = promisify(execFile);

const MEDIA_PICK_EXTS = new Set([
  ...VIDEO_EXTENSIONS,
  ...SUBTITLE_EXTENSIONS,
  ...ARCHIVE_EXTENSIONS,
  ...BOOK_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
  ...GAME_EXTENSIONS,
]);

export interface PickedDiskFile {
  name: string;
  size_bytes: number;
  relative_path: string;
}

export interface InspectedDirectoryInfo {
  folder_path: string;
  folder_name: string;
  drive_label: string;
  is_drive_root: boolean;
  inferred_title_en: string;
  inferred_title_fa: string;
  media_type_hint: string;
  file_count: number;
  total_size_bytes: number;
  files: PickedDiskFile[];
}

export function isDriveRootPath(rawPath: string): boolean {
  const trimmed = String(rawPath || '').trim();
  if (/^[a-zA-Z]:[\\/]?$/.test(trimmed)) return true;
  if (/^\/$/.test(trimmed)) return true;
  return false;
}

export function extractDriveLabel(rawPath: string, fallback = 'D:'): string {
  const trimmed = String(rawPath || '').trim();
  const winMatch = trimmed.match(/^([a-zA-Z]):/);
  if (winMatch) return `${winMatch[1].toUpperCase()}:`;
  if (trimmed.startsWith('/')) return 'SYS:';
  return fallback;
}

export interface SystemDriveInfo {
  device_id: string;
  path: string;
  letter: string;
  slug: string;
  volume_name: string;
  display_name: string;
  drive_type: 'fixed' | 'removable' | 'network' | 'cdrom' | 'ram' | 'unknown';
  drive_type_code: number;
  drive_type_label_fa: string;
  drive_type_label_en: string;
  file_system: string;
  total_bytes: number;
  free_bytes: number;
  used_bytes: number;
  used_pct: number;
  is_online: boolean;
}

export interface SystemDrivesResult {
  platform: string;
  supported: boolean;
  source: 'powershell_cim' | 'non_windows' | 'error';
  message?: string;
  drives: SystemDriveInfo[];
}

export interface BrowseSubfolderEntry {
  name: string;
  path: string;
  is_accessible: boolean;
}

export interface BrowseSubfolderResult {
  current_path: string;
  parent_path: string | null;
  is_online: boolean;
  folders: BrowseSubfolderEntry[];
  error?: string;
}

const SKIP_WALK_DIRS = new Set([
  '$recycle.bin',
  'system volume information',
  'node_modules',
  '.git',
  'recovery',
  '$winreagent',
  'found.000',
  'msocache',
]);

export function driveSlugFromPath(rawPath: string, fallbackId?: number): string {
  const trimmed = String(rawPath || '').trim();
  const winMatch = trimmed.match(/^([a-zA-Z]):/);
  if (winMatch && isDriveRootPath(trimmed)) {
    return winMatch[1].toUpperCase();
  }
  if (/^[a-zA-Z]:?$/.test(trimmed)) {
    return trimmed[0].toUpperCase();
  }
  if (fallbackId && fallbackId > 0) {
    return `folder-${fallbackId}`;
  }
  const cleaned = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'drive';
}

export function isDirectoryAccessible(dirPath: string): boolean {
  const trimmed = String(dirPath || '').trim();
  if (!trimmed) return false;
  try {
    return fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory();
  } catch {
    return false;
  }
}

export function inspectDirectoryOnDisk(dirPath: string, maxFiles = Number.POSITIVE_INFINITY): InspectedDirectoryInfo {
  const clean = String(dirPath || '').trim().replace(/[\\/]+$/, (m) => (isDriveRootPath(dirPath) ? m : ''));
  const driveLabel = extractDriveLabel(dirPath);
  const driveRoot = isDriveRootPath(dirPath);
  const folderName = driveRoot
    ? driveLabel
    : clean.split(/[\\/]/).filter(Boolean).pop() || clean;
  const parsedDir = parseMediaName(folderName, false, clean);

  const collected: PickedDiskFile[] = [];
  const visitedDirs = new Set<string>();
  const fileLimit = Number.isFinite(maxFiles) && maxFiles > 0 ? maxFiles : Number.POSITIVE_INFINITY;
  let totalBytes = 0;

  function walk(currentDir: string, relPrefix: string) {
    if (collected.length >= fileLimit) return;
    let realKey = currentDir;
    try {
      realKey = fs.realpathSync(currentDir);
    } catch {
      realKey = path.resolve(currentDir);
    }
    const normKey = process.platform === 'win32' ? realKey.toLowerCase() : realKey;
    if (visitedDirs.has(normKey)) return;
    visitedDirs.add(normKey);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (collected.length >= fileLimit) break;
      if (entry.isSymbolicLink()) continue;
      const abs = path.join(currentDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!MEDIA_PICK_EXTS.has(ext)) continue;
        let sz = 0;
        try {
          sz = fs.statSync(abs).size;
        } catch {
          sz = 0;
        }
        collected.push({ name: entry.name, size_bytes: sz, relative_path: rel });
        totalBytes += sz;
      } else if (entry.isDirectory()) {
        const lower = entry.name.toLowerCase();
        if (entry.name.startsWith('.') || SKIP_WALK_DIRS.has(lower)) {
          continue;
        }
        walk(abs, rel);
      }
    }
  }

  if (isDirectoryAccessible(dirPath)) {
    walk(dirPath, '');
  }

  return {
    folder_path: driveRoot && /^[a-zA-Z]:/.test(dirPath) ? `${driveLabel}\\` : clean || dirPath,
    folder_name: folderName,
    drive_label: driveLabel,
    is_drive_root: driveRoot,
    inferred_title_en: parsedDir.title_en || folderName,
    inferred_title_fa: parsedDir.title_fa || '',
    media_type_hint: parsedDir.media_type_hint || 'anime',
    file_count: collected.length,
    total_size_bytes: totalBytes,
    files: collected,
  };
}

export function listSubfoldersOnDisk(dirPath: string): BrowseSubfolderResult {
  const raw = String(dirPath || '').trim();
  const isWinRoot = /^[a-zA-Z]:[\\/]?$/.test(raw);
  const current = isWinRoot ? `${raw[0].toUpperCase()}:\\` : raw;

  if (!raw || !isDirectoryAccessible(current)) {
    return {
      current_path: current || raw,
      parent_path: null,
      is_online: false,
      folders: [],
      error: 'مسیر مورد نظر در دسترس نیست یا درایو آفلاین است.',
    };
  }

  let parentPath: string | null = null;
  if (!isWinRoot && path.resolve(current) !== path.parse(path.resolve(current)).root) {
    parentPath = path.dirname(path.resolve(current));
  }

  const folders: BrowseSubfolderEntry[] = [];
  try {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const lower = entry.name.toLowerCase();
      if (SKIP_WALK_DIRS.has(lower)) continue;
      const fullPath = path.join(current, entry.name);
      folders.push({
        name: entry.name,
        path: fullPath,
        is_accessible: isDirectoryAccessible(fullPath),
      });
    }
    folders.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  } catch (err) {
    return {
      current_path: current,
      parent_path: parentPath,
      is_online: true,
      folders: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }

  return {
    current_path: current,
    parent_path: parentPath,
    is_online: true,
    folders,
  };
}

function mapDriveTypeCode(code: number): {
  drive_type: SystemDriveInfo['drive_type'];
  label_fa: string;
  label_en: string;
} {
  switch (code) {
    case 2:
      return { drive_type: 'removable', label_fa: 'USB / حافظهٔ قابل‌حمل', label_en: 'Removable / USB' };
    case 3:
      return { drive_type: 'fixed', label_fa: 'هارد داخلی / اکسترنال', label_en: 'Local / External Disk' };
    case 4:
      return { drive_type: 'network', label_fa: 'درایو شبکه', label_en: 'Network Drive' };
    case 5:
      return { drive_type: 'cdrom', label_fa: 'درایو نوری', label_en: 'CD/DVD Drive' };
    case 6:
      return { drive_type: 'ram', label_fa: 'رم‌دیسک', label_en: 'RAM Disk' };
    default:
      return { drive_type: 'unknown', label_fa: 'نامشخص', label_en: 'Unknown' };
  }
}

export function buildWindowsLogicalDisksPowerShellCommand(): string {
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,VolumeName,DriveType,Size,FreeSpace,FileSystem | ConvertTo-Json -Compress',
  ].join('; ');
}

export function parseWindowsLogicalDisksJson(rawJson: string): SystemDriveInfo[] {
  const trimmed = String(rawJson || '').trim().replace(/^\uFEFF/, '');
  if (!trimmed) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }

  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const result: SystemDriveInfo[] = [];

  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const deviceId = String(row.DeviceID || '').trim().toUpperCase();
    if (!/^[A-Z]:$/.test(deviceId)) continue;

    const letter = deviceId[0];
    const drivePath = `${deviceId}\\`;
    const typeCode = Number(row.DriveType || 0);
    const meta = mapDriveTypeCode(typeCode);
    const volumeName = String(row.VolumeName || '').trim();
    const fileSystem = String(row.FileSystem || '').trim();
    const totalBytes = Math.max(0, Number(row.Size || 0) || 0);
    const freeBytes = Math.max(0, Math.min(totalBytes || Number.POSITIVE_INFINITY, Number(row.FreeSpace || 0) || 0));
    const usedBytes = totalBytes > 0 ? Math.max(0, totalBytes - freeBytes) : 0;
    const usedPct = totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 100)) : 0;
    const isOnline = totalBytes > 0 || Boolean(fileSystem) || typeCode === 4;

    result.push({
      device_id: deviceId,
      path: drivePath,
      letter,
      slug: letter,
      volume_name: volumeName,
      display_name: volumeName ? `${volumeName} (${deviceId})` : `${meta.label_en} (${deviceId})`,
      drive_type: meta.drive_type,
      drive_type_code: typeCode,
      drive_type_label_fa: meta.label_fa,
      drive_type_label_en: meta.label_en,
      file_system: fileSystem,
      total_bytes: Math.round(totalBytes),
      free_bytes: Math.round(freeBytes),
      used_bytes: Math.round(usedBytes),
      used_pct: usedPct,
      is_online: isOnline,
    });
  }

  result.sort((a, b) => a.letter.localeCompare(b.letter));
  return result;
}

export async function detectSystemDrives(): Promise<SystemDrivesResult> {
  if (process.platform !== 'win32') {
    return {
      platform: process.platform,
      supported: false,
      source: 'non_windows',
      message: 'شناسایی خودکار درایوهای Windows با PowerShell فقط در Windows 10/11 فعال است. هیچ درایو ساختگی نمایش داده نمی‌شود.',
      drives: [],
    };
  }

  try {
    const script = buildWindowsLogicalDisksPowerShellCommand();
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 15_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    );
    const drives = parseWindowsLogicalDisksJson(String(stdout || ''));
    return {
      platform: process.platform,
      supported: true,
      source: 'powershell_cim',
      drives,
    };
  } catch (err) {
    return {
      platform: process.platform,
      supported: true,
      source: 'error',
      message: err instanceof Error ? err.message : String(err),
      drives: [],
    };
  }
}

export function buildWindowsThisPcPowerShellCommand(title = 'Select Drive or Folder from This PC'): string {
  const b64Title = Buffer.from(String(title || 'Select Drive or Folder from This PC'), 'utf8').toString('base64');
  // Opens native Windows "This PC" (SpecialFolder.MyComputer) dialog with a TopMost owner form so it always appears in front of the app
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    `$title = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Title}'))`,
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
    '$owner.Width = 0',
    '$owner.Height = 0',
    '$owner.ShowInTaskbar = $false',
    '$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
    '$owner.Opacity = 0',
    '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$dlg.Description = $title',
    '$dlg.UseDescriptionForTitle = $true',
    '$dlg.RootFolder = [System.Environment+SpecialFolder]::MyComputer',
    '$dlg.ShowNewFolderButton = $true',
    '$owner.Show()',
    '$owner.BringToFront()',
    '$owner.Activate()',
    'if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }',
    '$owner.Close()',
    '$owner.Dispose()',
  ].join('; ');
}

export function isNativePickerAvailable(): boolean {
  if (process.platform === 'win32') return true;
  if (process.platform === 'darwin') return true;
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

export async function openNativeThisPcDialog(
  title = 'انتخاب درایو یا پوشه از This PC'
): Promise<
  | { status: 'picked'; path: string; info: InspectedDirectoryInfo }
  | { status: 'cancelled' }
  | { status: 'unsupported_headless'; platform: string }
> {
  if (!isNativePickerAvailable()) {
    return { status: 'unsupported_headless', platform: process.platform };
  }

  try {
    if (process.platform === 'win32') {
      const script = buildWindowsThisPcPowerShellCommand(title);
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-STA', '-NonInteractive', '-Command', script],
        { timeout: 120_000, windowsHide: true }
      );
      const picked = String(stdout || '').trim();
      if (!picked) return { status: 'cancelled' };
      return { status: 'picked', path: picked, info: inspectDirectoryOnDisk(picked) };
    }

    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync(
        'osascript',
        ['-e', 'POSIX path of (choose folder with prompt "Select Drive or Folder")'],
        { timeout: 120_000 }
      );
      const picked = String(stdout || '').trim();
      if (!picked) return { status: 'cancelled' };
      return { status: 'picked', path: picked, info: inspectDirectoryOnDisk(picked) };
    }

    // Linux desktop with DISPLAY
    try {
      const { stdout } = await execFileAsync(
        'zenity',
        ['--file-selection', '--directory', `--title=${title}`],
        { timeout: 120_000 }
      );
      const picked = String(stdout || '').trim();
      if (!picked) return { status: 'cancelled' };
      return { status: 'picked', path: picked, info: inspectDirectoryOnDisk(picked) };
    } catch {
      return { status: 'unsupported_headless', platform: process.platform };
    }
  } catch (err: unknown) {
    const code = (err as { code?: number })?.code;
    if (code === 1) return { status: 'cancelled' };
    return { status: 'unsupported_headless', platform: process.platform };
  }
}
