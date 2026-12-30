import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type WatermarkPosition =
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'center';

export interface VideoJobOptions {
  video_path: string;
  subtitle_path?: string;
  subtitle_font?: string;
  subtitle_font_size?: number;
  subtitle_margin_v?: number;
  fonts_dir?: string;
  logo_path?: string;
  logo_position?: WatermarkPosition;
  logo_size_pct?: number; // 5..40 (% of video width)
  logo_opacity?: number; // 0.05..1.0
  output_dir?: string;
  output_name?: string;
  preview_seconds?: number;
}

export interface VideoJobRecord {
  id: string;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  video_path: string;
  output_path: string;
  subtitle_path: string;
  logo_path: string;
  progress_pct: number;
  duration_sec: number;
  current_sec: number;
  error: string | null;
  created_at: string;
  finished_at: string | null;
  options: VideoJobOptions;
}

export interface FfmpegStatus {
  available: boolean;
  ffmpeg_path: string;
  ffprobe_path: string;
  version: string;
  has_libass: boolean;
  message: string;
}

export function resolveFfmpegBinaries(): { ffmpeg: string; ffprobe: string } {
  const exeExt = process.platform === 'win32' ? '.exe' : '';
  const localCandidates = [
    process.env.FFMPEG_PATH || '',
    path.join(process.cwd(), 'tools', 'ffmpeg', `ffmpeg${exeExt}`),
    path.join(path.dirname(process.execPath), 'tools', 'ffmpeg', `ffmpeg${exeExt}`),
    `ffmpeg${exeExt}`,
  ].filter(Boolean);

  let ffmpeg = `ffmpeg${exeExt}`;
  for (const c of localCandidates) {
    if (c === `ffmpeg${exeExt}` || fs.existsSync(c)) {
      ffmpeg = c;
      break;
    }
  }

  const ffprobeLocal = ffmpeg.includes(path.sep)
    ? path.join(path.dirname(ffmpeg), `ffprobe${exeExt}`)
    : `ffprobe${exeExt}`;
  const ffprobe = fs.existsSync(ffprobeLocal) ? ffprobeLocal : `ffprobe${exeExt}`;
  return { ffmpeg, ffprobe };
}

export async function checkFfmpegStatus(): Promise<FfmpegStatus> {
  const { ffmpeg, ffprobe } = resolveFfmpegBinaries();
  try {
    const { stdout } = await execFileAsync(ffmpeg, ['-version'], { timeout: 5000 });
    const firstLine = (stdout || '').split('\n')[0]?.trim() || 'ffmpeg';
    const hasLibass = /--enable-libass/i.test(stdout || '');
    return {
      available: true,
      ffmpeg_path: ffmpeg,
      ffprobe_path: ffprobe,
      version: firstLine,
      has_libass: hasLibass,
      message: hasLibass
        ? 'FFmpeg همراه پشتیبانی زیرنویس فارسی (libass) آماده است.'
        : 'FFmpeg پیدا شد (بررسی کنید نسخهٔ دارای libass برای زیرنویس فارسی نصب باشد).',
    };
  } catch {
    return {
      available: false,
      ffmpeg_path: '',
      ffprobe_path: '',
      version: '',
      has_libass: false,
      message: 'FFmpeg روی این سیستم پیدا نشد. در نسخهٔ ویندوز Setup/Portable همراه برنامه قرار می‌گیرد یا آن را در PATH قرار دهید.',
    };
  }
}

export async function probeVideoDuration(videoPath: string): Promise<{ durationSec: number; width: number; height: number }> {
  const { ffprobe } = resolveFfmpegBinaries();
  try {
    const { stdout } = await execFileAsync(
      ffprobe,
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', videoPath],
      { timeout: 8000 },
    );
    const parsed = JSON.parse(stdout || '{}') as {
      format?: { duration?: string };
      streams?: Array<{ width?: number; height?: number }>;
    };
    return {
      durationSec: Math.max(0, Number(parsed.format?.duration || 0)),
      width: Number(parsed.streams?.[0]?.width || 1280),
      height: Number(parsed.streams?.[0]?.height || 720),
    };
  } catch {
    return { durationSec: 0, width: 1280, height: 720 };
  }
}

/** Escapes a path strictly for FFmpeg libass/subtitles filter argument (Windows & POSIX). */
export function escapeFfmpegFilterPath(filePath: string): string {
  return path.resolve(filePath)
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function buildOverlayCoords(pos: WatermarkPosition, pad = 20): string {
  switch (pos) {
    case 'top-left':
      return `${pad}:${pad}`;
    case 'top-right':
      return `main_w-overlay_w-${pad}:${pad}`;
    case 'bottom-left':
      return `${pad}:main_h-overlay_h-${pad}`;
    case 'center':
      return '(main_w-overlay_w)/2:(main_h-overlay_h)/2';
    case 'bottom-right':
    default:
      return `main_w-overlay_w-${pad}:main_h-overlay_h-${pad}`;
  }
}

/** Ensures output path NEVER overwrites the original video or an existing file. */
export function buildSafeOutputPath(videoPath: string, outputDir?: string, outputName?: string): string {
  const absVideo = path.resolve(videoPath);
  const targetDir = outputDir?.trim() ? path.resolve(outputDir.trim()) : path.dirname(absVideo);
  fs.mkdirSync(targetDir, { recursive: true });
  const ext = path.extname(absVideo) || '.mkv';
  const baseStem = outputName?.trim()
    ? path.basename(outputName.trim(), path.extname(outputName.trim()))
    : `${path.basename(absVideo, ext)}.subbed`;
  const safeStem = baseStem.replace(/[<>:"/\\|?*]/g, '_').trim() || 'output';
  let candidate = path.join(targetDir, `${safeStem}${ext}`);
  let idx = 1;
  while (fs.existsSync(candidate) || candidate.toLowerCase() === absVideo.toLowerCase()) {
    candidate = path.join(targetDir, `${safeStem}_${idx}${ext}`);
    idx += 1;
  }
  return candidate;
}

/** Prepares a normalized UTF-8 copy of a subtitle file when needed (helps Persian RTL srt/ass on Windows). */
function prepareSubtitleFile(subtitlePath: string): { path: string; cleanup: () => void } {
  const absSub = path.resolve(subtitlePath);
  if (!fs.existsSync(absSub) || !fs.statSync(absSub).isFile()) {
    throw new Error(`فایل زیرنویس یافت نشد: ${absSub}`);
  }
  const ext = path.extname(absSub).toLowerCase();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smam-sub-'));
  const tmpSub = path.join(tmpDir, `sub${ext || '.srt'}`);
  let content = fs.readFileSync(absSub, 'utf8');
  // Strip BOM and normalize line endings
  content = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  fs.writeFileSync(tmpSub, content, 'utf8');
  return {
    path: tmpSub,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

export function buildFfmpegFilterArgs(
  opts: VideoJobOptions,
  preparedSubPath: string | null,
  videoWidth: number,
): { inputArgs: string[]; filterComplex: string; mapArgs: string[] } {
  const inputArgs: string[] = [];
  const hasSub = Boolean(preparedSubPath);
  const hasLogo = Boolean(opts.logo_path && fs.existsSync(opts.logo_path));

  let currentLabel = '[0:v]';
  const chains: string[] = [];

  if (hasSub && preparedSubPath) {
    const escapedSub = escapeFfmpegFilterPath(preparedSubPath);
    const ext = path.extname(preparedSubPath).toLowerCase();
    const fontName = (opts.subtitle_font || 'Vazirmatn').replace(/[,':]/g, '').trim();
    const fontSize = Math.min(72, Math.max(12, Math.round(opts.subtitle_font_size || 24)));
    const marginV = Math.min(200, Math.max(8, Math.round(opts.subtitle_margin_v || 28)));
    const fontsDirOpt = opts.fonts_dir && fs.existsSync(opts.fonts_dir)
      ? `:fontsdir='${escapeFfmpegFilterPath(opts.fonts_dir)}'`
      : '';

    if (ext === '.ass' || ext === '.ssa') {
      chains.push(`${currentLabel}ass='${escapedSub}'${fontsDirOpt}[vsub]`);
    } else {
      const style = `FontName=${fontName},FontSize=${fontSize},MarginV=${marginV},PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2`;
      chains.push(`${currentLabel}subtitles='${escapedSub}'${fontsDirOpt}:force_style='${style}'[vsub]`);
    }
    currentLabel = '[vsub]';
  }

  if (hasLogo && opts.logo_path) {
    inputArgs.push('-i', path.resolve(opts.logo_path));
    const sizePct = Math.min(40, Math.max(5, Number(opts.logo_size_pct || 12)));
    const targetLogoW = Math.max(24, Math.round((videoWidth * sizePct) / 100));
    const opacity = Math.min(1, Math.max(0.05, Number(opts.logo_opacity ?? 0.85)));
    const coords = buildOverlayCoords(opts.logo_position || 'bottom-right');
    chains.push(`[1:v]scale=${targetLogoW}:-1,format=rgba,colorchannelmixer=aa=${opacity.toFixed(2)}[logo]`);
    chains.push(`${currentLabel}[logo]overlay=${coords}[vout]`);
    currentLabel = '[vout]';
  }

  if (chains.length === 0) {
    return { inputArgs, filterComplex: '', mapArgs: ['-map', '0:v:0', '-map', '0:a?'] };
  }

  return {
    inputArgs,
    filterComplex: chains.join(';'),
    mapArgs: ['-map', currentLabel, '-map', '0:a?'],
  };
}

export async function renderPreviewFrame(opts: VideoJobOptions): Promise<Buffer> {
  if (!opts.video_path || !fs.existsSync(opts.video_path)) {
    throw new Error('فایل ویدیوی اصلی یافت نشد.');
  }
  const { ffmpeg } = resolveFfmpegBinaries();
  const info = await probeVideoDuration(opts.video_path);
  const ts = Math.max(0, Math.min(info.durationSec > 1 ? info.durationSec - 0.5 : 0, Number(opts.preview_seconds ?? 2)));
  const preparedSub = opts.subtitle_path?.trim() ? prepareSubtitleFile(opts.subtitle_path) : null;
  const outPng = path.join(os.tmpdir(), `smam-prev-${Date.now()}-${Math.random().toString(16).slice(2)}.png`);
  try {
    const { inputArgs, filterComplex } = buildFfmpegFilterArgs(opts, preparedSub?.path || null, info.width);
    const args: string[] = ['-y', '-ss', String(ts), '-i', path.resolve(opts.video_path), ...inputArgs];
    if (filterComplex) {
      const lastLabel = filterComplex.includes('[vout]') ? '[vout]' : '[vsub]';
      args.push('-filter_complex', filterComplex, '-map', lastLabel);
    }
    args.push('-frames:v', '1', '-q:v', '2', outPng);
    await execFileAsync(ffmpeg, args, { timeout: 20000 });
    return fs.readFileSync(outPng);
  } finally {
    preparedSub?.cleanup();
    try {
      if (fs.existsSync(outPng)) fs.unlinkSync(outPng);
    } catch {
      // ignore
    }
  }
}

export class VideoJobManager {
  jobs: VideoJobRecord[] = [];
  private activeProc: ChildProcess | null = null;
  private activeJobId: string | null = null;
  private paused = false;
  private cancelRequested = false;

  enqueue(opts: VideoJobOptions): VideoJobRecord {
    if (!opts.video_path || !fs.existsSync(opts.video_path)) {
      throw new Error(`فایل ویدیو پیدا نشد: ${opts.video_path}`);
    }
    const outputPath = buildSafeOutputPath(opts.video_path, opts.output_dir, opts.output_name);
    const job: VideoJobRecord = {
      id: `vjob_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      status: 'queued',
      video_path: path.resolve(opts.video_path),
      output_path: outputPath,
      subtitle_path: opts.subtitle_path ? path.resolve(opts.subtitle_path) : '',
      logo_path: opts.logo_path ? path.resolve(opts.logo_path) : '',
      progress_pct: 0,
      duration_sec: 0,
      current_sec: 0,
      error: null,
      created_at: new Date().toISOString(),
      finished_at: null,
      options: { ...opts },
    };
    this.jobs.unshift(job);
    if (this.jobs.length > 100) this.jobs.length = 100;
    void this.pumpQueue();
    return job;
  }

  getActiveSummary() {
    const active = this.jobs.find((j) => j.id === this.activeJobId);
    const queued = this.jobs.filter((j) => j.status === 'queued').length;
    return {
      active_job: active || null,
      queued_count: queued,
      paused: this.paused,
      jobs: this.jobs,
    };
  }

  pause(): void {
    this.paused = true;
    const job = this.jobs.find((j) => j.id === this.activeJobId);
    if (job && job.status === 'running') {
      job.status = 'paused';
      if (this.activeProc && process.platform !== 'win32') {
        try {
          this.activeProc.kill('SIGSTOP');
        } catch {
          // ignore
        }
      }
    }
  }

  resume(): void {
    this.paused = false;
    const job = this.jobs.find((j) => j.id === this.activeJobId);
    if (job && job.status === 'paused') {
      job.status = 'running';
      if (this.activeProc && process.platform !== 'win32') {
        try {
          this.activeProc.kill('SIGCONT');
        } catch {
          // ignore
        }
      }
    }
    void this.pumpQueue();
  }

  cancel(jobId?: string): void {
    if (!jobId || jobId === this.activeJobId) {
      this.cancelRequested = true;
      this.paused = false;
      if (this.activeProc) {
        try {
          if (process.platform !== 'win32') this.activeProc.kill('SIGCONT');
          this.activeProc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }
    const target = jobId ? this.jobs.find((j) => j.id === jobId) : this.jobs.find((j) => j.id === this.activeJobId);
    if (target && (target.status === 'queued' || target.status === 'running' || target.status === 'paused')) {
      target.status = 'cancelled';
      target.finished_at = new Date().toISOString();
    }
  }

  async waitForIdle(): Promise<void> {
    while (this.activeJobId !== null || (!this.paused && this.jobs.some((j) => j.status === 'queued'))) {
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  private async pumpQueue(): Promise<void> {
    if (this.activeJobId !== null || this.paused) return;
    const next = [...this.jobs].reverse().find((j) => j.status === 'queued');
    if (!next) return;

    this.activeJobId = next.id;
    this.cancelRequested = false;
    next.status = 'running';

    let preparedSub: { path: string; cleanup: () => void } | null = null;
    try {
      const { ffmpeg } = resolveFfmpegBinaries();
      const info = await probeVideoDuration(next.video_path);
      next.duration_sec = info.durationSec;

      preparedSub = next.subtitle_path ? prepareSubtitleFile(next.subtitle_path) : null;
      const { inputArgs, filterComplex, mapArgs } = buildFfmpegFilterArgs(
        next.options,
        preparedSub?.path || null,
        info.width,
      );

      const args: string[] = [
        '-y',
        '-i', next.video_path,
        ...inputArgs,
      ];
      if (filterComplex) {
        args.push('-filter_complex', filterComplex);
      }
      args.push(
        ...mapArgs,
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-crf', '20',
        '-c:a', 'copy',
        '-progress', 'pipe:1',
        '-nostats',
        next.output_path,
      );

      await new Promise<void>((resolve, reject) => {
        const proc = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        this.activeProc = proc;
        let stderrBuf = '';

        proc.stdout.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          const m = text.match(/out_time_ms=(\d+)/g);
          if (m && next.duration_sec > 0) {
            const last = m[m.length - 1];
            const ms = Number(last.split('=')[1] || 0);
            next.current_sec = ms / 1_000_000;
            next.progress_pct = Math.min(99, Math.round((next.current_sec / next.duration_sec) * 100));
          }
        });
        proc.stderr.on('data', (chunk: Buffer) => {
          stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-2000);
        });
        proc.on('error', (err) => reject(err));
        proc.on('close', (code) => {
          this.activeProc = null;
          if (this.cancelRequested || next.status === 'cancelled') {
            try {
              if (fs.existsSync(next.output_path)) fs.unlinkSync(next.output_path);
            } catch {
              // ignore
            }
            resolve();
          } else if (code === 0) {
            next.progress_pct = 100;
            next.status = 'completed';
            next.finished_at = new Date().toISOString();
            resolve();
          } else {
            reject(new Error(stderrBuf.trim().split('\n').slice(-2).join(' ') || `FFmpeg exit code ${code}`));
          }
        });
      });
    } catch (err) {
      if ((next.status as VideoJobRecord['status']) !== 'cancelled') {
        next.status = 'failed';
        next.error = err instanceof Error ? err.message : String(err);
        next.finished_at = new Date().toISOString();
      }
    } finally {
      preparedSub?.cleanup();
      this.activeProc = null;
      this.activeJobId = null;
      if (!this.paused) void this.pumpQueue();
    }
  }
}
