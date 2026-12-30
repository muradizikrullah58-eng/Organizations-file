import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export interface TelegramVaultData {
  api_id: string;
  api_hash: string;
  proxy: string;
  phone: string;
  updated_at: string;
}

interface EncryptedEnvelope {
  v: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
}

function getVaultPaths(dataDir: string) {
  return {
    vaultFile: path.join(dataDir, 'vault.enc'),
    keyFile: path.join(dataDir, 'vault.key'),
    dpapiFile: path.join(dataDir, 'vault.key.dpapi'),
  };
}

function wrapKeyWithWindowsDpapi(rawKey: Buffer): Buffer | null {
  if (process.platform !== 'win32') return null;
  try {
    const b64 = rawKey.toString('base64');
    const ps = [
      'Add-Type -AssemblyName System.Security;',
      `$raw = [Convert]::FromBase64String('${b64}');`,
      '$enc = [System.Security.Cryptography.ProtectedData]::Protect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
      '[Convert]::ToBase64String($enc);',
    ].join(' ');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    }).trim();
    return out ? Buffer.from(out, 'base64') : null;
  } catch {
    return null;
  }
}

function unwrapKeyWithWindowsDpapi(wrapped: Buffer): Buffer | null {
  if (process.platform !== 'win32') return null;
  try {
    const b64 = wrapped.toString('base64');
    const ps = [
      'Add-Type -AssemblyName System.Security;',
      `$enc = [Convert]::FromBase64String('${b64}');`,
      '$raw = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
      '[Convert]::ToBase64String($raw);',
    ].join(' ');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    }).trim();
    return out ? Buffer.from(out, 'base64') : null;
  } catch {
    return null;
  }
}

function getOrCreateMasterKey(dataDir: string): { key: Buffer; mode: 'dpapi' | 'local_key' } {
  fs.mkdirSync(dataDir, { recursive: true });
  const { keyFile, dpapiFile } = getVaultPaths(dataDir);

  if (process.platform === 'win32' && fs.existsSync(dpapiFile)) {
    const unwrapped = unwrapKeyWithWindowsDpapi(fs.readFileSync(dpapiFile));
    if (unwrapped && unwrapped.length === 32) {
      return { key: unwrapped, mode: 'dpapi' };
    }
  }

  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile);
    if (raw.length === 32) {
      return { key: raw, mode: 'local_key' };
    }
  }

  const fresh = crypto.randomBytes(32);
  if (process.platform === 'win32') {
    const wrapped = wrapKeyWithWindowsDpapi(fresh);
    if (wrapped) {
      fs.writeFileSync(dpapiFile, wrapped, { mode: 0o600 });
      return { key: fresh, mode: 'dpapi' };
    }
  }
  fs.writeFileSync(keyFile, fresh, { mode: 0o600 });
  return { key: fresh, mode: 'local_key' };
}

export function saveTelegramVault(dataDir: string, data: Omit<TelegramVaultData, 'updated_at'>): {
  encryption_mode: 'dpapi' | 'local_key';
  updated_at: string;
} {
  const { vaultFile } = getVaultPaths(dataDir);
  const { key, mode } = getOrCreateMasterKey(dataDir);
  const iv = crypto.randomBytes(12);
  const updatedAt = new Date().toISOString();
  const payload = JSON.stringify({
    api_id: String(data.api_id || '').trim(),
    api_hash: String(data.api_hash || '').trim(),
    proxy: String(data.proxy || '').trim(),
    phone: String(data.phone || '').trim(),
    updated_at: updatedAt,
  });

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  const envelope: EncryptedEnvelope = {
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
  const tmpFile = `${vaultFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmpFile, JSON.stringify(envelope, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, vaultFile);
  return { encryption_mode: mode, updated_at: updatedAt };
}

export function loadTelegramVault(dataDir: string): TelegramVaultData | null {
  const { vaultFile } = getVaultPaths(dataDir);
  if (!fs.existsSync(vaultFile)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(vaultFile, 'utf8')) as EncryptedEnvelope;
    if (raw.v !== 1 || raw.alg !== 'aes-256-gcm') return null;
    const { key } = getOrCreateMasterKey(dataDir);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(raw.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(raw.tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(raw.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(decrypted) as TelegramVaultData;
    return {
      api_id: String(parsed.api_id || ''),
      api_hash: String(parsed.api_hash || ''),
      proxy: String(parsed.proxy || ''),
      phone: String(parsed.phone || ''),
      updated_at: String(parsed.updated_at || ''),
    };
  } catch {
    return null;
  }
}

export function clearTelegramVault(dataDir: string): void {
  const { vaultFile } = getVaultPaths(dataDir);
  try {
    if (fs.existsSync(vaultFile)) fs.unlinkSync(vaultFile);
  } catch {
    // ignore
  }
}

export function getVaultEncryptionMode(dataDir: string): 'dpapi' | 'local_key' | 'empty' {
  const { vaultFile, dpapiFile } = getVaultPaths(dataDir);
  if (!fs.existsSync(vaultFile)) return 'empty';
  return fs.existsSync(dpapiFile) ? 'dpapi' : 'local_key';
}
