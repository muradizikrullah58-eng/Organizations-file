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

export function inspectDirectoryOnDisk(dirPath: string, maxFiles = 500): InspectedDirectoryInfo {
  const clean = String(dirPath || '').trim().replace(/[\\/]+$/, (m) => (isDriveRootPath(dirPath) ? m : ''));
  const driveLabel = extractDriveLabel(dirPath);
  const driveRoot = isDriveRootPath(dirPath);
  const folderName = driveRoot
    ? driveLabel
    : clean.split(/[\\/]/).filter(Boolean).pop() || clean;
  const parsedDir = parseMediaName(folderName, false, clean);

  const collected: PickedDiskFile[] = [];
  let totalBytes = 0;

  function walk(currentDir: string, relPrefix: string, depth: number) {
    if (collected.length >= maxFiles || depth > 2) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (collected.length >= maxFiles) break;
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
      } else if (entry.isDirectory() && depth < 2) {
        if (entry.name.startsWith('.') || entry.name === '$RECYCLE.BIN' || entry.name === 'System Volume Information') {
          continue;
        }
        walk(abs, rel, depth + 1);
      }
    }
  }

  if (fs.existsSync(dirPath)) {
    walk(dirPath, '', 0);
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

export function buildWindowsThisPcPowerShellCommand(title = 'Select Drive or Folder from This PC'): string {
  const b64Title = Buffer.from(String(title || 'Select Drive or Folder from This PC'), 'utf8').toString('base64');
  // Opens native Windows "This PC" (SpecialFolder.MyComputer) dialog allowing selection of any drive OR folder
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    `$title = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Title}'))`,
    '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$dlg.Description = $title',
    '$dlg.UseDescriptionForTitle = $true',
    '$dlg.RootFolder = [System.Environment+SpecialFolder]::MyComputer',
    '$dlg.ShowNewFolderButton = $true',
    'if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }',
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
        { timeout: 120_000, windowsHide: false }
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
