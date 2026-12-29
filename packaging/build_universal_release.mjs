import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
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
const ZIP_NAME = `SmartMediaArchiveManager-Portable-v${VERSION}.zip`;
const ZIP_PATH = path.join(RELEASE_DIR, ZIP_NAME);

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

// Pure-Node zero-dependency CRC32 + ZIP writer (cross-platform: Linux, macOS, Windows)
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(dir, prefix, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      collectFiles(abs, rel, out);
    } else if (entry.isFile()) {
      out.push({ abs, rel });
    }
  }
  return out;
}

function writeZipArchive(stageDir, rootFolderName, outZipPath) {
  const files = collectFiles(stageDir, rootFolderName);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const raw = fs.readFileSync(file.abs);
    const compressed = zlib.deflateRawSync(raw, { level: 6 });
    const nameBuf = Buffer.from(file.rel.replace(/\\/g, '/'), 'utf8');
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // compression method = deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central file header signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(outZipPath, Buffer.concat([...localParts, ...centralParts, eocd]));
}

console.log(`==> Building server bundle for v${VERSION}...`);
execSync('npm run build:bundle', { cwd: ROOT, stdio: 'inherit' });

const serverBundlePath = path.join(ROOT, 'dist', 'server.cjs');
if (!fs.existsSync(serverBundlePath)) {
  throw new Error('Build failed: dist/server.cjs was not generated.');
}

console.log('==> Staging Release directory...');
fs.rmSync(STAGE_DIR, { recursive: true, force: true });
fs.mkdirSync(STAGE_DIR, { recursive: true });

fs.copyFileSync(serverBundlePath, path.join(STAGE_DIR, 'server.cjs'));
fs.copyFileSync(path.join(ROOT, 'packaging', 'desktop_launcher.cjs'), path.join(STAGE_DIR, 'desktop_launcher.cjs'));
copyRecursive(path.join(ROOT, 'browser_ui'), path.join(STAGE_DIR, 'browser_ui'));
copyRecursive(path.join(ROOT, 'public', 'assets'), path.join(STAGE_DIR, 'public', 'assets'));
if (fs.existsSync(path.join(ROOT, 'installer', 'app.ico'))) {
  fs.copyFileSync(path.join(ROOT, 'installer', 'app.ico'), path.join(STAGE_DIR, 'app.ico'));
}

for (const docFile of ['LICENSE', 'README.md', 'GUIDE_FA.md', 'CHANGELOG.md']) {
  const srcDoc = path.join(ROOT, docFile);
  if (fs.existsSync(srcDoc)) {
    fs.copyFileSync(srcDoc, path.join(STAGE_DIR, docFile));
  }
}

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

if (fs.existsSync(TAR_PATH)) fs.rmSync(TAR_PATH, { force: true });
console.log(`==> Creating ${TAR_NAME}...`);
execSync(`tar -czf "${TAR_NAME}" "${STAGE_NAME}"`, { cwd: RELEASE_DIR, stdio: 'inherit' });
if (!fs.existsSync(TAR_PATH) || fs.statSync(TAR_PATH).size === 0) {
  throw new Error(`Archive creation failed: ${TAR_PATH}`);
}

if (fs.existsSync(ZIP_PATH)) fs.rmSync(ZIP_PATH, { force: true });
console.log(`==> Creating ${ZIP_NAME}...`);
writeZipArchive(STAGE_DIR, STAGE_NAME, ZIP_PATH);
if (!fs.existsSync(ZIP_PATH) || fs.statSync(ZIP_PATH).size === 0) {
  throw new Error(`ZIP creation failed: ${ZIP_PATH}`);
}

console.log(
  `==> Release bundles ready:\n  - ${TAR_NAME} (${(fs.statSync(TAR_PATH).size / (1024 * 1024)).toFixed(2)} MB)\n  - ${ZIP_NAME} (${(fs.statSync(ZIP_PATH).size / (1024 * 1024)).toFixed(2)} MB)`
);
