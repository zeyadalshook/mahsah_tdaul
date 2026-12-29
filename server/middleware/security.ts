import { createHmac, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export type AuthMode = 'local_operator' | 'supabase';

export interface SecurityOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  supabaseVerifier?: (token: string, env: NodeJS.ProcessEnv) => Promise<{ userId: string } | null>;
}

const DEFAULT_LOCAL_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function isLoopbackIp(ip: string | undefined): boolean {
  if (!ip) return false;
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export function resolveAllowedOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = (env.ALLOWED_ORIGINS ?? '').trim();
  const list = raw
    ? raw.split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean)
    : DEFAULT_LOCAL_ORIGINS;
  return new Set(list);
}

export function resolveDefaultHost(cliHost: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const fromCli = (cliHost ?? '').trim();
  if (fromCli) return fromCli;
  const fromEnv = (env.HOST ?? '').trim();
  if (fromEnv) return fromEnv;
  return '127.0.0.1';
}

// Strict security headers equivalent to Helmet (no external runtime dependency).
export function securityHeaders(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  const isProd = env.NODE_ENV === 'production';
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Download-Options', 'noopen');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss:; frame-ancestors 'none'; base-uri 'self'",
    );
    if (isProd) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

// Restricted CORS policy. Defaults strictly to localhost origins unless ALLOWED_ORIGINS is configured.
// Optional ALLOW_SAME_HOST_ORIGIN=true permits exact same-host requests behind a reverse proxy or temporary tunnel.
export function restrictedCors(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  const allowed = resolveAllowedOrigins(env);
  const allowSameHost = env.ALLOW_SAME_HOST_ORIGIN === 'true';
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.get('Origin')?.replace(/\/+$/, '');
    if (origin) {
      const host = (req.get('X-Forwarded-Host') || req.get('Host') || '').split(',')[0].trim();
      const sameHost = allowSameHost && !!host && (origin === `https://${host}` || origin === `http://${host}`);
      if (!allowed.has(origin) && !sameHost) {
        return res.status(403).json({ error: 'CORS_ORIGIN_FORBIDDEN' });
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-API-Key');
    }
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  };
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: {
  windowMs: number;
  max: number;
  name: string;
  now?: () => number;
}): RequestHandler {
  const { windowMs, max, name, now = Date.now } = options;
  const buckets = new Map<string, RateBucket>();
  let lastPrune = now();

  return (req: Request, res: Response, next: NextFunction) => {
    const t = now();
    if (t - lastPrune > windowMs) {
      for (const [k, v] of buckets) {
        if (v.resetAt <= t) buckets.delete(k);
      }
      lastPrune = t;
    }
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= t) {
      bucket = { count: 0, resetAt: t + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));
    if (bucket.count > max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - t) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: 'RATE_LIMITED',
        limiter: name,
        retryAfterSeconds: retryAfter,
      });
    }
    next();
  };
}

// Verify an HS256 Supabase JWT locally when SUPABASE_JWT_SECRET is provided.
// No external network calls needed during unit tests or offline hardening.
export function verifySupabaseJwtHs256(token: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): { userId: string } | null {
  if (!secret || secret.length < 16) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    if (header?.alg !== 'HS256') return null;
    const expectedSig = createHmac('sha256', secret)
      .update(`${headerB64}.${payloadB64}`)
      .digest('base64url');
    if (!safeEqual(sigB64, expectedSig)) return null;
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (typeof payload?.exp === 'number' && payload.exp <= nowSec) return null;
    if (typeof payload?.sub !== 'string' || !payload.sub.trim()) return null;
    return { userId: payload.sub.trim() };
  } catch {
    return null;
  }
}

export const SENSITIVE_PREFIXES = [
  '/api/db',
  '/api/signals',
  '/api/alerts',
  '/api/ai',
  '/api/confluence/webhook',
  '/api/rules',
  '/api/trading-agents',
  '/api/jane-street',
  '/api/agents',
  '/api/freqtrade',
  '/api/graduation',
] as const;

export function isSensitivePath(pathname: string): boolean {
  return SENSITIVE_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(prefix + '/'));
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token || null;
}

export function createApiAuthMiddleware(opts: SecurityOptions = {}): RequestHandler {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const mode: AuthMode = env.AUTH_MODE === 'supabase' ? 'supabase' : 'local_operator';

  return async (req: Request, res: Response, next: NextFunction) => {
    // Only guard sensitive endpoints; /api/execution has its own dedicated router & Telegram webhook.
    if (!isSensitivePath(req.path)) return next();

    const isProd = env.NODE_ENV === 'production';
    const strict = isProd || env.REQUIRE_API_AUTH === 'true';
    const token = extractBearerToken(req);

    if (mode === 'supabase') {
      const secret = (env.SUPABASE_JWT_SECRET ?? '').trim();
      if (!opts.supabaseVerifier && secret.length < 16) {
        if (!strict && isLoopbackIp(req.ip || req.socket?.remoteAddress)) return next();
        return res.status(503).json({ error: 'AUTH_NOT_CONFIGURED', mode: 'supabase' });
      }
      if (!token) {
        if (!strict && isLoopbackIp(req.ip || req.socket?.remoteAddress)) return next();
        return res.status(401).json({ error: 'AUTH_REQUIRED', mode: 'supabase' });
      }
      const verified = opts.supabaseVerifier
        ? await opts.supabaseVerifier(token, env)
        : verifySupabaseJwtHs256(token, secret, Math.floor(now() / 1000));
      if (!verified) {
        return res.status(401).json({ error: 'INVALID_SESSION_TOKEN', mode: 'supabase' });
      }
      (req as Request & { authUserId?: string }).authUserId = verified.userId;
      return next();
    }

    // local_operator mode: accept API_OPERATOR_TOKEN or PAPER_OPERATOR_TOKEN (min 32 chars).
    const configured = (env.API_OPERATOR_TOKEN || env.PAPER_OPERATOR_TOKEN || '').trim();
    const configuredValid = /^[a-zA-Z0-9_-]{32,128}$/.test(configured);
    if (token && configuredValid && safeEqual(token, configured)) {
      (req as Request & { authUserId?: string }).authUserId = 'operator';
      return next();
    }
    if (!strict && isLoopbackIp(req.ip || req.socket?.remoteAddress)) {
      return next();
    }
    if (!configuredValid) {
      return res.status(503).json({ error: 'AUTH_NOT_CONFIGURED', mode: 'local_operator' });
    }
    return res.status(401).json({ error: 'OPERATOR_AUTH_REQUIRED', mode: 'local_operator' });
  };
}
