import crypto from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson, readJsonFile } from './persistence.ts';
import { loadTelegramVault, getVaultEncryptionMode } from './vault.ts';

export interface TelegramDownloadItem {
  task_id: string;
  channel: string;
  message_id: number;
  filename: string;
  dest_path: string;
  quality: string;
  total_bytes: number;
  downloaded_bytes: number;
  progress_pct: number;
  status: 'queued' | 'downloading' | 'paused' | 'completed' | 'cancelled' | 'error';
  error: string | null;
  created_at: string;
}

export interface TelethonBridgeStatus {
  python_available: boolean;
  python_cmd: string;
  telethon_installed: boolean;
  helper_running: boolean;
  logged_in: boolean;
  username: string;
  encryption_mode: 'dpapi' | 'local_key' | 'empty';
  message: string;
}

export class TelegramBridge {
  private dataDir: string;
  private proc: ChildProcess | null = null;
  private port = 38765;
  private token = crypto.randomBytes(24).toString('hex');
  private helperReady = false;
  downloads: TelegramDownloadItem[] = [];
  fetchedKeys = new Set<string>();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.loadQueue();
  }

  private get queuePath(): string {
    return path.join(this.dataDir, 'telegram-downloads.json');
  }

  private loadQueue(): void {
    const saved = readJsonFile<{ downloads?: TelegramDownloadItem[]; fetched_keys?: string[] }>(this.queuePath);
    if (saved) {
      this.downloads = Array.isArray(saved.downloads) ? saved.downloads : [];
      this.fetchedKeys = new Set(Array.isArray(saved.fetched_keys) ? saved.fetched_keys : []);
    }
  }

  saveQueue(): void {
    atomicWriteJson(this.queuePath, {
      downloads: this.downloads.slice(0, 200),
      fetched_keys: Array.from(this.fetchedKeys).slice(-5000),
    });
  }

  private findPython(): string | null {
    const candidates = process.platform === 'win32'
      ? ['python', 'py', 'python3']
      : ['python3', 'python'];
    for (const cmd of candidates) {
      try {
        execFileSync(cmd, ['--version'], { stdio: 'ignore', timeout: 3000 });
        return cmd;
      } catch {
        // try next
      }
    }
    return null;
  }

  private checkTelethonInstalled(pythonCmd: string): boolean {
    try {
      execFileSync(pythonCmd, ['-c', 'import telethon'], { stdio: 'ignore', timeout: 4000 });
      return true;
    } catch {
      return false;
    }
  }

  private getHelperScriptPath(): string {
    const candidates = [
      path.join(process.cwd(), 'python_helper', 'telegram_service.py'),
      path.join(path.dirname(process.execPath), 'python_helper', 'telegram_service.py'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return candidates[0];
  }

  async ensureStarted(): Promise<boolean> {
    if (this.helperReady && this.proc) return true;
    const pythonCmd = this.findPython();
    if (!pythonCmd || !this.checkTelethonInstalled(pythonCmd)) return false;
    const scriptPath = this.getHelperScriptPath();
    if (!fs.existsSync(scriptPath)) return false;

    const proc = spawn(pythonCmd, [scriptPath], {
      env: {
        ...process.env,
        SMAM_HELPER_PORT: String(this.port),
        SMAM_HELPER_TOKEN: this.token,
        SMAM_DATA_DIR: path.join(this.dataDir, 'telegram'),
      },
      stdio: 'ignore',
      windowsHide: true,
    });
    this.proc = proc;
    proc.on('exit', () => {
      this.helperReady = false;
      this.proc = null;
    });

    for (let i = 0; i < 15; i += 1) {
      try {
        const resp = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(800) });
        if (resp.ok) {
          this.helperReady = true;
          const vault = loadTelegramVault(this.dataDir);
          if (vault && vault.api_id && vault.api_hash) {
            await this.callHelper('/config', 'POST', vault).catch(() => {});
          }
          return true;
        }
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    return false;
  }

  private async callHelper<T = Record<string, unknown>>(
    endpoint: string,
    method: 'GET' | 'POST' = 'GET',
    body?: unknown,
  ): Promise<T> {
    const resp = await fetch(`http://127.0.0.1:${this.port}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60000),
    });
    const data = (await resp.json()) as T & { error?: string };
    if (!resp.ok) {
      throw new Error(data.error || `Telethon helper error (${resp.status})`);
    }
    return data;
  }

  async getStatus(): Promise<TelethonBridgeStatus> {
    const pythonCmd = this.findPython() || '';
    const pythonAvailable = Boolean(pythonCmd);
    const telethonInstalled = pythonAvailable ? this.checkTelethonInstalled(pythonCmd) : false;
    const encMode = getVaultEncryptionMode(this.dataDir);

    if (!pythonAvailable) {
      return {
        python_available: false,
        python_cmd: '',
        telethon_installed: false,
        helper_running: false,
        logged_in: false,
        username: '',
        encryption_mode: encMode,
        message: 'Python 3 نصب نیست. برای اتصال واقعی تلگرام، Python را نصب کرده و python_helper\\install_helper.bat را اجرا کنید.',
      };
    }
    if (!telethonInstalled) {
      return {
        python_available: true,
        python_cmd: pythonCmd,
        telethon_installed: false,
        helper_running: false,
        logged_in: false,
        username: '',
        encryption_mode: encMode,
        message: 'پکیج Telethon نصب نیست. فایل python_helper\\install_helper.bat را اجرا کنید.',
      };
    }

    const started = await this.ensureStarted();
    if (!started) {
      return {
        python_available: true,
        python_cmd: pythonCmd,
        telethon_installed: true,
        helper_running: false,
        logged_in: false,
        username: '',
        encryption_mode: encMode,
        message: 'کمک‌سرویس Telethon اجرا نشد.',
      };
    }

    try {
      const st = await this.callHelper<{ logged_in?: boolean; username?: string; message?: string }>('/auth/status');
      return {
        python_available: true,
        python_cmd: pythonCmd,
        telethon_installed: true,
        helper_running: true,
        logged_in: Boolean(st.logged_in),
        username: st.username || '',
        encryption_mode: encMode,
        message: st.logged_in
          ? `متصل به حساب تلگرام${st.username ? ` (@${st.username})` : ''}.`
          : st.message || 'آمادهٔ ورود به حساب تلگرام با api_id و api_hash.',
      };
    } catch (err) {
      return {
        python_available: true,
        python_cmd: pythonCmd,
        telethon_installed: true,
        helper_running: true,
        logged_in: false,
        username: '',
        encryption_mode: encMode,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async sendCode(phone: string) {
    const vault = loadTelegramVault(this.dataDir);
    if (!vault || !vault.api_id || !vault.api_hash) {
      throw new Error('ابتدا api_id و api_hash را در خزانهٔ رمزگذاری‌شده ذخیره کنید.');
    }
    if (!(await this.ensureStarted())) {
      throw new Error('پکیج Telethon یا Python در این سیستم آماده نیست.');
    }
    return this.callHelper('/auth/send-code', 'POST', {
      api_id: vault.api_id,
      api_hash: vault.api_hash,
      proxy: vault.proxy,
      phone,
    });
  }

  async signIn(code: string, password = '') {
    if (!(await this.ensureStarted())) {
      throw new Error('کمک‌سرویس Telethon آماده نیست.');
    }
    return this.callHelper('/auth/sign-in', 'POST', { code, password });
  }

  async searchChannels(query: string, channels: string[], limit = 20) {
    const vault = loadTelegramVault(this.dataDir);
    if (!vault || !vault.api_id || !vault.api_hash) {
      throw new Error('ابتدا اطلاعات تلگرام (api_id و api_hash) را ذخیره کنید.');
    }
    if (!(await this.ensureStarted())) {
      throw new Error('پکیج Telethon نصب نیست. فایل python_helper\\install_helper.bat را اجرا کنید.');
    }
    return this.callHelper<{ results: Array<Record<string, unknown>> }>('/search', 'POST', {
      api_id: vault.api_id,
      api_hash: vault.api_hash,
      proxy: vault.proxy,
      query,
      channels,
      limit,
    });
  }

  async compareAiring(
    shows: Array<{ title: string; have_episodes: number[] }>,
    channels: string[],
    forwardToSaved = false,
  ) {
    const vault = loadTelegramVault(this.dataDir);
    if (!vault || !vault.api_id || !vault.api_hash) {
      throw new Error('ابتدا اطلاعات تلگرام (api_id و api_hash) را ذخیره کنید.');
    }
    if (!(await this.ensureStarted())) {
      throw new Error('پکیج Telethon نصب نیست.');
    }
    return this.callHelper<{ missing: Array<Record<string, unknown>>; forwarded_count: number }>(
      '/compare-airing',
      'POST',
      {
        api_id: vault.api_id,
        api_hash: vault.api_hash,
        proxy: vault.proxy,
        shows,
        channels,
        forward_to_saved: forwardToSaved,
      },
    );
  }

  async startDownload(opts: {
    channel: string;
    message_id: number;
    filename: string;
    dest_dir: string;
    quality?: string;
    total_bytes?: number;
  }): Promise<TelegramDownloadItem> {
    const key = `${opts.channel.replace(/^@/, '').toLowerCase()}:${opts.message_id}`;
    if (this.fetchedKeys.has(key)) {
      throw new Error('این فایل قبلاً در صف یا آرشیو ثبت شده است (جلوگیری از تکرار).');
    }
    if (!(await this.ensureStarted())) {
      throw new Error('پکیج Telethon یا Python در دسترس نیست. پس از نصب install_helper.bat دوباره امتحان کنید.');
    }
    const safeName = path.basename(opts.filename || `tg_${opts.message_id}`).replace(/[<>:"/\\|?*]/g, '_');
    const destDir = path.resolve(opts.dest_dir);
    fs.mkdirSync(destDir, { recursive: true });
    const destPath = path.join(destDir, safeName);
    const taskId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const item: TelegramDownloadItem = {
      task_id: taskId,
      channel: opts.channel.replace(/^@/, ''),
      message_id: opts.message_id,
      filename: safeName,
      dest_path: destPath,
      quality: opts.quality || '',
      total_bytes: opts.total_bytes || 0,
      downloaded_bytes: 0,
      progress_pct: 0,
      status: 'queued',
      error: null,
      created_at: new Date().toISOString(),
    };
    this.downloads.unshift(item);
    this.fetchedKeys.add(key);
    this.saveQueue();
    await this.callHelper('/download/start', 'POST', {
      task_id: taskId,
      channel: item.channel,
      message_id: item.message_id,
      dest_path: destPath,
    });
    return item;
  }

  async syncDownloads(): Promise<TelegramDownloadItem[]> {
    if (this.helperReady) {
      try {
        const res = await this.callHelper<{ downloads: Array<Partial<TelegramDownloadItem>> }>('/download/status');
        for (const remote of res.downloads || []) {
          const local = this.downloads.find((d) => d.task_id === remote.task_id);
          if (local) {
            if (remote.status) local.status = remote.status;
            if (typeof remote.progress_pct === 'number') local.progress_pct = remote.progress_pct;
            if (typeof remote.downloaded_bytes === 'number') local.downloaded_bytes = remote.downloaded_bytes;
            if (typeof remote.total_bytes === 'number' && remote.total_bytes > 0) local.total_bytes = remote.total_bytes;
            if (remote.dest_path) local.dest_path = remote.dest_path;
            if (remote.error !== undefined) local.error = remote.error || null;
          }
        }
        this.saveQueue();
      } catch {
        // ignore transient poll error
      }
    }
    return this.downloads;
  }

  async controlDownload(taskId: string, action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    if (this.helperReady) {
      await this.callHelper(`/download/${action}`, 'POST', { task_id: taskId }).catch(() => {});
    }
    const local = this.downloads.find((d) => d.task_id === taskId);
    if (local) {
      local.status = action === 'pause' ? 'paused' : action === 'resume' ? 'downloading' : 'cancelled';
      this.saveQueue();
    }
  }

  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.proc = null;
      this.helperReady = false;
    }
  }
}
