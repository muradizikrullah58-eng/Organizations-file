/* Smart Media Archive Manager — Desktop & Portable Launcher */
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const modeBrowserOnly = process.argv.includes('--browser');
const exeDir = path.dirname(process.execPath);
const candidateRoots = [
  process.env.SMAM_ROOT || '',
  __dirname,
  path.resolve(__dirname, '..'),
  exeDir,
  process.cwd(),
].filter(Boolean);

const APP_ROOT =
  candidateRoots.find((dir) => fs.existsSync(path.join(dir, 'browser_ui', 'index.html'))) || process.cwd();
process.env.SMAM_ROOT = APP_ROOT;
if (!process.env.HOST) process.env.HOST = '127.0.0.1';

function resolveLogDir() {
  if (process.env.SMAM_DATA_DIR && process.env.SMAM_DATA_DIR.trim()) {
    return path.join(path.resolve(process.env.SMAM_DATA_DIR.trim()), 'logs');
  }
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'SmartMediaArchiveManager', 'logs');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'SmartMediaArchiveManager', 'logs');
  }
  const xdg = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'SmartMediaArchiveManager', 'logs');
}

function redact(msg) {
  return String(msg || '')
    .replace(/\b(api_hash|tmdb_api_key|password|passwd|secret|token)\s*([:=])\s*([^\s"',;]+)/gi, '$1$2[REDACTED]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3');
}

const LOG_DIR = resolveLogDir();
const LOG_FILE = path.join(LOG_DIR, 'launcher.log');

function logLine(level, message) {
  const safe = redact(message).replace(/[\r\n]+/g, ' | ');
  const line = `[${new Date().toISOString()}] [${level}] ${safe}\n`;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {
    // ignore logging failure
  }
  if (level === 'ERROR') console.error(safe);
  else console.log(safe);
}

process.on('uncaughtException', (err) => {
  logLine('ERROR', `uncaughtException: ${err && err.stack ? err.stack : String(err)}`);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logLine('ERROR', `unhandledRejection: ${reason && reason.stack ? reason.stack : String(reason)}`);
});

function findFreePort(preferred = 3000) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => {
      const s2 = net.createServer();
      s2.unref();
      s2.listen(0, '127.0.0.1', () => {
        const port = s2.address().port;
        s2.close(() => resolve(port));
      });
    });
    srv.listen(preferred, '127.0.0.1', () => {
      srv.close(() => resolve(preferred));
    });
  });
}

function waitForHealth(port, attempts = 40) {
  return new Promise((resolve) => {
    let tries = 0;
    const check = () => {
      tries++;
      http
        .get(`http://127.0.0.1:${port}/api/health`, (res) => {
          res.resume();
          if (res.statusCode === 200) resolve(true);
          else if (tries < attempts) setTimeout(check, 250);
          else resolve(false);
        })
        .on('error', () => {
          if (tries < attempts) setTimeout(check, 250);
          else resolve(false);
        });
    };
    check();
  });
}

function openDesktopWindow(url) {
  if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  if (process.platform !== 'win32') {
    try {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    } catch {
      // Headless environment
    }
    logLine('INFO', `Smart Media Archive Manager ready at ${url}`);
    return;
  }

  if (!modeBrowserOnly) {
    const browserCandidates = [
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    ];
    const foundBrowser = browserCandidates.find((p) => fs.existsSync(p));
    if (foundBrowser) {
      spawn(foundBrowser, [`--app=${url}`, '--window-size=1360,860'], {
        detached: true,
        stdio: 'ignore',
      }).unref();
      return;
    }
  }

  spawn('cmd', ['/c', 'start', '', url], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
}

async function main() {
  logLine('INFO', `Launching Smart Media Archive Manager from ${APP_ROOT}`);
  const port = await findFreePort(Number(process.env.PORT || 3000));
  process.env.PORT = String(port);
  process.env.HOST = process.env.HOST || '127.0.0.1';

  const serverBundle = path.join(APP_ROOT, 'dist', 'server.cjs');
  const localServerBundle = path.join(APP_ROOT, 'server.cjs');
  if (fs.existsSync(serverBundle)) {
    require(serverBundle);
  } else if (fs.existsSync(localServerBundle)) {
    require(localServerBundle);
  } else {
    logLine('ERROR', 'Could not find server bundle (dist/server.cjs or server.cjs). Run npm run build:bundle first.');
    process.exit(1);
  }

  const ok = await waitForHealth(port);
  const url = `http://127.0.0.1:${port}`;
  if (ok) {
    logLine('INFO', `Server healthy on ${url}`);
    openDesktopWindow(url);
  } else {
    logLine('ERROR', `Health check timed out on ${url}. Check logs in ${LOG_DIR}`);
    process.exit(1);
  }
}

main().catch((err) => {
  logLine('ERROR', err && err.stack ? err.stack : String(err));
  process.exit(1);
});
