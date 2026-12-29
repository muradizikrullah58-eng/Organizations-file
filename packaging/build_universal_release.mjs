import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkgJson.version && pkgJson.version !== '0.0.0' ? pkgJson.version : '1.1.0';
const RELEASE_DIR = path.join(ROOT, 'release');
const STAGE_NAME = `SmartMediaArchiveManager-v${VERSION}-Universal`;
const STAGE_DIR = path.join(RELEASE_DIR, STAGE_NAME);
const TAR_NAME = `SmartMediaArchiveManager-Universal-Node-v${VERSION}.tar.gz`;
const TAR_PATH = path.join(RELEASE_DIR, TAR_NAME);

function copyRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

console.log(`==> Building server bundle for v${VERSION}...`);
execSync('npm run build:bundle', { cwd: ROOT, stdio: 'inherit' });

const serverBundlePath = path.join(ROOT, 'dist', 'server.cjs');
if (!fs.existsSync(serverBundlePath)) {
  throw new Error('Build failed: dist/server.cjs was not generated.');
}

console.log('==> Staging Universal Release directory...');
fs.rmSync(STAGE_DIR, { recursive: true, force: true });
fs.mkdirSync(STAGE_DIR, { recursive: true });

fs.copyFileSync(serverBundlePath, path.join(STAGE_DIR, 'server.cjs'));
fs.copyFileSync(path.join(ROOT, 'packaging', 'desktop_launcher.cjs'), path.join(STAGE_DIR, 'desktop_launcher.cjs'));
copyRecursive(path.join(ROOT, 'browser_ui'), path.join(STAGE_DIR, 'browser_ui'));
copyRecursive(path.join(ROOT, 'public', 'assets'), path.join(STAGE_DIR, 'public', 'assets'));

for (const docFile of ['LICENSE', 'README.md', 'GUIDE_FA.md', 'CHANGELOG.md']) {
  const srcDoc = path.join(ROOT, docFile);
  if (fs.existsSync(srcDoc)) {
    fs.copyFileSync(srcDoc, path.join(STAGE_DIR, docFile));
  }
}

// Create lightweight cross-platform launchers inside Universal bundle
fs.writeFileSync(
  path.join(STAGE_DIR, 'Start-Windows-Desktop.bat'),
  `@echo off\r\ntitle Smart Media Archive Manager (v${VERSION})\r\ncd /d "%~dp0"\r\nset SMAM_ROOT=%~dp0\r\nnode "%~dp0desktop_launcher.cjs"\r\n`,
  'utf8'
);

fs.writeFileSync(
  path.join(STAGE_DIR, 'Start-Windows-Browser.bat'),
  `@echo off\r\ntitle Smart Media Archive Manager - Browser (v${VERSION})\r\ncd /d "%~dp0"\r\nset SMAM_ROOT=%~dp0\r\nnode "%~dp0desktop_launcher.cjs" --browser\r\n`,
  'utf8'
);

const shPath = path.join(STAGE_DIR, 'Start-Linux-macOS.sh');
fs.writeFileSync(
  shPath,
  `#!/usr/bin/env bash\nset -e\nDIR="$(cd "$(dirname "$0")" && pwd)"\nexport SMAM_ROOT="$DIR"\nexec node "$DIR/desktop_launcher.cjs" "$@"\n`,
  { encoding: 'utf8', mode: 0o755 }
);
try {
  fs.chmodSync(shPath, 0o755);
} catch {
  // Ignore chmod errors on Windows filesystems
}

if (fs.existsSync(TAR_PATH)) {
  fs.rmSync(TAR_PATH, { force: true });
}

console.log(`==> Creating ${TAR_NAME}...`);
execSync(`tar -czf "${TAR_NAME}" "${STAGE_NAME}"`, { cwd: RELEASE_DIR, stdio: 'inherit' });

if (!fs.existsSync(TAR_PATH) || fs.statSync(TAR_PATH).size === 0) {
  throw new Error(`Archive creation failed: ${TAR_PATH}`);
}

const bytes = fs.statSync(TAR_PATH).size;
console.log(`==> Universal Release ready: ${TAR_PATH} (${(bytes / (1024 * 1024)).toFixed(2)} MB)`);
