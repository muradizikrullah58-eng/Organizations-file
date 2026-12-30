import type { Request, Response, NextFunction } from 'express';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function extractHostname(value: string): string | null {
  try {
    const u = new URL(value);
    return u.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function extractHostHeaderName(hostHeader: string): string {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end >= 0 ? raw.slice(0, end + 1) : raw;
  }
  return raw.split(':')[0] || '';
}

export interface LocalOriginCheckResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Checks whether an incoming API request comes from the same origin or local loopback interface
 * (or a non-browser local client without Origin/Sec-Fetch-Site).
 * Rejects requests sent from foreign websites (CSRF / DNS rebinding protection).
 */
export function checkLocalRequestOrigin(input: {
  origin?: string;
  referer?: string;
  secFetchSite?: string;
  host?: string;
  forwardedHost?: string;
  method?: string;
  allowedOrigins?: string[];
}): LocalOriginCheckResult {
  const origin = String(input.origin || '').trim();
  const referer = String(input.referer || '').trim();
  const secFetchSite = String(input.secFetchSite || '').trim().toLowerCase();
  const hostName = extractHostHeaderName(input.host || '');
  const forwardedHosts = String(input.forwardedHost || '')
    .split(',')
    .map((h) => extractHostHeaderName(h))
    .filter(Boolean);

  const extraAllowedOrigins = new Set<string>();
  const extraAllowedHosts = new Set<string>();
  for (const item of input.allowedOrigins || []) {
    const trimmed = String(item || '').trim().toLowerCase();
    if (!trimmed) continue;
    extraAllowedOrigins.add(trimmed.replace(/\/+$/, ''));
    const h = extractHostname(trimmed) || extractHostHeaderName(trimmed);
    if (h) extraAllowedHosts.add(h);
  }

  const isTrustedHost = (candidateHost: string): boolean => {
    if (!candidateHost) return false;
    if (hostName && candidateHost === hostName) return true;
    if (forwardedHosts.includes(candidateHost)) return true;
    if (extraAllowedHosts.has(candidateHost)) return true;
    if (LOOPBACK_HOSTS.has(candidateHost) && (!hostName || LOOPBACK_HOSTS.has(hostName))) {
      return true;
    }
    return false;
  };

  // Explicitly block cross-site browser requests
  if (secFetchSite === 'cross-site') {
    return { allowed: false, reason: 'cross_site_blocked' };
  }

  // If Origin header is present (standard for browser fetch/XHR/POST/CORS)
  if (origin) {
    const lowerOrigin = origin.toLowerCase().replace(/\/+$/, '');
    if (lowerOrigin === 'null') {
      return { allowed: false, reason: 'null_origin_blocked' };
    }
    if (extraAllowedOrigins.has(lowerOrigin)) {
      return { allowed: true };
    }
    const originHost = extractHostname(origin);
    if (!originHost) {
      return { allowed: false, reason: 'invalid_origin' };
    }
    if (isTrustedHost(originHost)) {
      return { allowed: true };
    }
    // Behind a TLS-terminating reverse proxy forwarding to local loopback (e.g. Cloud Run preview),
    // the browser enforces Sec-Fetch-Site: same-origin (cannot be forged by foreign websites).
    if (secFetchSite === 'same-origin' && lowerOrigin.startsWith('https://') && (!hostName || LOOPBACK_HOSTS.has(hostName))) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'foreign_origin_blocked' };
  }

  // If Origin is absent, inspect Referer when provided
  if (referer) {
    const lowerRef = referer.toLowerCase();
    const refHost = extractHostname(referer);
    if (!refHost) {
      return { allowed: false, reason: 'invalid_referer' };
    }
    if (isTrustedHost(refHost)) {
      return { allowed: true };
    }
    if (secFetchSite === 'same-origin' && lowerRef.startsWith('https://') && (!hostName || LOOPBACK_HOSTS.has(hostName))) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'foreign_referer_blocked' };
  }

  // No Origin and no Referer (direct navigation, curl, desktop health check)
  return { allowed: true };
}

export function createLocalOriginGuard() {
  const extraAllowed = [
    ...String(process.env.ALLOWED_ORIGINS || '').split(','),
    process.env.APP_URL || '',
  ]
    .map((s) => s.trim())
    .filter(Boolean);

  return (req: Request, res: Response, next: NextFunction): void => {
    const result = checkLocalRequestOrigin({
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
      referer: typeof req.headers.referer === 'string' ? req.headers.referer : undefined,
      secFetchSite: typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : undefined,
      host: typeof req.headers.host === 'string' ? req.headers.host : undefined,
      forwardedHost: typeof req.headers['x-forwarded-host'] === 'string' ? req.headers['x-forwarded-host'] : undefined,
      method: req.method,
      allowedOrigins: extraAllowed,
    });

    if (!result.allowed) {
      res.status(403).json({
        error: 'درخواست از وب‌سایت دیگر رد شد (محافظت امنیتی محلی).',
        code: result.reason || 'forbidden_origin',
      });
      return;
    }
    next();
  };
}

export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
}
