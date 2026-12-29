/* Smart Media Archive Manager — Desktop & Portable Launcher */
const http = require('http');
const net = require('net');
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

function waitForHealth(port, attempts = 30) {
  return new Promise((resolve) => {
    let tries = 0;
    const check = () => {
      tries++;
      http
        .get(`http://127.0.0.1:${port}/api/health`, (res) => {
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
    console.log(`Smart Media Archive Manager ready at ${url}`);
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
  const port = await findFreePort(Number(process.env.PORT || 3000));
  process.env.PORT = String(port);

  const serverBundle = path.join(APP_ROOT, 'dist', 'server.cjs');
  const localServerBundle = path.join(APP_ROOT, 'server.cjs');
  if (fs.existsSync(serverBundle)) {
    require(serverBundle);
  } else if (fs.existsSync(localServerBundle)) {
    require(localServerBundle);
  } else {
    console.error('Could not find server bundle (dist/server.cjs). Run npm run build:bundle first.');
    process.exit(1);
  }

  const ok = await waitForHealth(port);
  const url = `http://127.0.0.1:${port}`;
  if (ok) {
    console.log(`[Desktop] Smart Media Archive Manager listening on ${url}`);
    openDesktopWindow(url);
  }
}

main();
