import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { APP_VERSION } from './config.ts';

const execFileAsync = promisify(execFile);

export const GITHUB_REPO = 'muradizikrullah58-eng/smart-media-archive-manager';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;
export const GITHUB_ACTIONS_URL = `${GITHUB_REPO_URL}/actions`;

export type ReleaseArtifactKind = 'setup_exe' | 'standalone_exe' | 'portable_zip' | 'universal_tar' | 'other';

export interface LocalReleaseArtifact {
  name: string;
  kind: ReleaseArtifactKind;
  label: string;
  size_bytes: number;
  size_label: string;
  updated_at: string;
  download_url: string;
}

export interface GitHubReleaseAsset {
  name: string;
  size: number;
  size_label: string;
  download_count: number;
  browser_download_url: string;
}

export interface GitHubReleaseSummary {
  id: number;
  tag_name: string;
  name: string;
  published_at: string;
  prerelease: boolean;
  html_url: string;
  assets: GitHubReleaseAsset[];
}

export function formatByteSize(bytes: number): string {
  const n = Number(bytes || 0);
  if (n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = n;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx >= 2 ? 2 : 1)} ${units[idx]}`;
}

export function classifyReleaseArtifact(filename: string): { kind: ReleaseArtifactKind; label: string } {
  const lower = filename.toLowerCase();
  if (lower.includes('setup') && lower.endsWith('.exe')) {
    return { kind: 'setup_exe', label: 'Windows Setup Installer (.exe)' };
  }
  if (lower.endsWith('.exe')) {
    return { kind: 'standalone_exe', label: 'Standalone Single-File EXE (.exe)' };
  }
  if (lower.endsWith('.zip')) {
    return { kind: 'portable_zip', label: 'Portable Archive (.zip)' };
  }
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    return { kind: 'universal_tar', label: 'Universal Cross-Platform Bundle (.tar.gz)' };
  }
  return { kind: 'other', label: 'Release Package' };
}

export function resolveSafeReleaseFile(releaseDir: string, requestedName: string): string | null {
  const cleanName = String(requestedName || '').trim();
  if (!cleanName || cleanName.includes('..') || cleanName.includes('/') || cleanName.includes('\\')) {
    return null;
  }
  const baseName = path.basename(cleanName);
  if (baseName !== cleanName) return null;
  const rootResolved = path.resolve(releaseDir);
  const targetResolved = path.resolve(rootResolved, baseName);
  if (!targetResolved.startsWith(rootResolved + path.sep)) return null;
  if (!fs.existsSync(targetResolved)) return null;
  const stat = fs.statSync(targetResolved);
  if (!stat.isFile()) return null;
  return targetResolved;
}

const RELEASE_EXTENSIONS = ['.exe', '.zip', '.tar.gz', '.tgz', '.appimage', '.dmg', '.msi'];

export function scanLocalReleases(releaseDir: string): LocalReleaseArtifact[] {
  if (!fs.existsSync(releaseDir)) return [];
  const entries = fs.readdirSync(releaseDir, { withFileTypes: true });
  const results: LocalReleaseArtifact[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (!RELEASE_EXTENSIONS.some((ext) => lower.endsWith(ext))) continue;
    const full = path.join(releaseDir, entry.name);
    const stat = fs.statSync(full);
    const { kind, label } = classifyReleaseArtifact(entry.name);
    results.push({
      name: entry.name,
      kind,
      label,
      size_bytes: stat.size,
      size_label: formatByteSize(stat.size),
      updated_at: stat.mtime.toISOString(),
      download_url: `/api/releases/download/${encodeURIComponent(entry.name)}`,
    });
  }

  const order: Record<ReleaseArtifactKind, number> = {
    setup_exe: 0,
    standalone_exe: 1,
    portable_zip: 2,
    universal_tar: 3,
    other: 4,
  };
  results.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
  return results;
}

let cachedGithubResult: { fetchedAt: number; payload: { status: 'ok' | 'offline'; error?: string; releases: GitHubReleaseSummary[] } } | null = null;

export async function fetchGitHubReleases(forceRefresh = false): Promise<{
  status: 'ok' | 'offline';
  error?: string;
  releases: GitHubReleaseSummary[];
}> {
  const now = Date.now();
  if (!forceRefresh && cachedGithubResult && now - cachedGithubResult.fetchedAt < 60_000) {
    return cachedGithubResult.payload;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases`, {
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `SmartMediaArchiveManager/${APP_VERSION}`,
      },
    });
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }
    const raw = (await res.json()) as Array<{
      id: number;
      tag_name: string;
      name: string;
      published_at: string;
      prerelease: boolean;
      html_url: string;
      assets?: Array<{
        name: string;
        size: number;
        download_count: number;
        browser_download_url: string;
      }>;
    }>;
    const releases: GitHubReleaseSummary[] = (Array.isArray(raw) ? raw : []).map((r) => ({
      id: r.id,
      tag_name: r.tag_name,
      name: r.name || r.tag_name,
      published_at: r.published_at,
      prerelease: Boolean(r.prerelease),
      html_url: r.html_url,
      assets: (r.assets || []).map((a) => ({
        name: a.name,
        size: a.size,
        size_label: formatByteSize(a.size),
        download_count: a.download_count || 0,
        browser_download_url: a.browser_download_url,
      })),
    }));
    const payload = { status: 'ok' as const, releases };
    cachedGithubResult = { fetchedAt: now, payload };
    return payload;
  } catch (err) {
    const payload = {
      status: 'offline' as const,
      error: (err as Error).message,
      releases: cachedGithubResult?.payload.releases || [],
    };
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

export async function buildLocalReleaseBundles(rootDir: string): Promise<LocalReleaseArtifact[]> {
  const scriptPath = path.join(rootDir, 'packaging', 'build_universal_release.mjs');
  if (!fs.existsSync(scriptPath)) {
    throw new Error('Release packager script not found.');
  }
  await execFileAsync(process.execPath, [scriptPath], { cwd: rootDir, timeout: 60_000 });
  return scanLocalReleases(path.join(rootDir, 'release'));
}
