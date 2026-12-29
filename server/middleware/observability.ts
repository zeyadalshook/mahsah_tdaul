import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type LogLevel = 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  event: string;
  correlationId?: string;
  meta?: Record<string, unknown>;
}

export function structuredLog(
  level: LogLevel,
  event: string,
  meta?: Record<string, unknown>,
  correlationId?: string,
): StructuredLogEntry {
  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...(correlationId ? { correlationId } : {}),
    ...(meta ? { meta } : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  return entry;
}

export function correlationIdMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    const incoming = (req.get('X-Request-Id') ?? '').trim();
    const id = /^[a-zA-Z0-9_-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', id);
    (req as Request & { correlationId?: string }).correlationId = id;
    next();
  };
}

export interface EnvValidationReport {
  ok: boolean;
  dryRunEnforced: boolean;
  authMode: 'local_operator' | 'supabase';
  testnetEnabled: boolean;
  testnetAutoBridge: boolean;
  bridgeEngine: string;
  warnings: string[];
  errors: string[];
}

export function validateRuntimeEnv(env: NodeJS.ProcessEnv = process.env): EnvValidationReport {
  const warnings: string[] = [];
  const errors: string[] = [];
  const isProd = env.NODE_ENV === 'production';
  const dryRunEnforced = (env.DRY_RUN ?? 'true') !== 'false';
  const rawAuth = (env.AUTH_MODE ?? 'local_operator').trim().toLowerCase();
  const authMode: 'local_operator' | 'supabase' = rawAuth === 'supabase' ? 'supabase' : 'local_operator';
  const testnetEnabled = env.TESTNET_ENABLED === 'true';
  const testnetAutoBridge = env.TESTNET_AUTO_BRIDGE === 'true';
  const bridgeEngine = (env.TESTNET_BRIDGE_ENGINE ?? 'paper').trim() || 'paper';

  if (!dryRunEnforced) {
    errors.push('DRY_RUN must remain true until all paper & Testnet promotion gates pass.');
  }
  const opToken = (env.PAPER_OPERATOR_TOKEN ?? '').trim();
  if (opToken && !/^[a-zA-Z0-9_-]{32,128}$/.test(opToken)) {
    errors.push('PAPER_OPERATOR_TOKEN must be 32-128 alphanumeric/hyphen/underscore characters.');
  }
  if (isProd && authMode === 'supabase' && !(env.SUPABASE_JWT_SECRET ?? '').trim()) {
    errors.push('SUPABASE_JWT_SECRET is required when NODE_ENV=production and AUTH_MODE=supabase.');
  }
  if (isProd && authMode === 'local_operator' && !opToken && !(env.API_OPERATOR_TOKEN ?? '').trim()) {
    warnings.push('No operator token configured in production; sensitive API endpoints will fail closed with 503.');
  }
  if (testnetEnabled) {
    if (!(env.BINANCE_TESTNET_API_KEY ?? '').trim() || !(env.BINANCE_TESTNET_API_SECRET ?? '').trim()) {
      errors.push('TESTNET_ENABLED=true requires BINANCE_TESTNET_API_KEY and BINANCE_TESTNET_API_SECRET.');
    }
    if (!opToken) {
      errors.push('TESTNET_ENABLED=true requires PAPER_OPERATOR_TOKEN.');
    }
  }
  if (testnetAutoBridge && !testnetEnabled) {
    warnings.push('TESTNET_AUTO_BRIDGE=true is inactive while TESTNET_ENABLED is not true.');
  }
  const validEngines = new Set(['paper', 'v9', 'v10Cons', 'v10Bal', 'v11Cons', 'v11Bal', 'v12Cons', 'v12Bal']);
  if (!validEngines.has(bridgeEngine)) {
    warnings.push(`Unknown TESTNET_BRIDGE_ENGINE "${bridgeEngine}"; falling back to "paper".`);
  }
  if (env.TELEGRAM_DAILY_DIGEST === 'true' && (!(env.TELEGRAM_BOT_TOKEN ?? '').trim() || !(env.TELEGRAM_CHAT_ID ?? '').trim())) {
    warnings.push('TELEGRAM_DAILY_DIGEST=true is inactive without TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.');
  }

  return {
    ok: errors.length === 0,
    dryRunEnforced,
    authMode,
    testnetEnabled,
    testnetAutoBridge,
    bridgeEngine,
    warnings,
    errors,
  };
}

export type FieldRule = {
  type: 'string' | 'number' | 'boolean';
  required?: boolean;
  min?: number;
  max?: number;
  pattern?: RegExp;
  enum?: readonly string[];
};

export function validateObjectContract(
  input: unknown,
  schema: Record<string, FieldRule>,
): { ok: true; data: Record<string, unknown> } | { ok: false; errors: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['Payload must be a JSON object'] };
  }
  const src = input as Record<string, unknown>;
  const errors: string[] = [];
  const data: Record<string, unknown> = {};

  for (const [key, rule] of Object.entries(schema)) {
    const val = src[key];
    if (val === undefined || val === null || val === '') {
      if (rule.required) errors.push(`Missing required field: ${key}`);
      continue;
    }
    if (rule.type === 'string') {
      if (typeof val !== 'string') { errors.push(`Field ${key} must be a string`); continue; }
      if (rule.min !== undefined && val.length < rule.min) errors.push(`Field ${key} shorter than ${rule.min}`);
      if (rule.max !== undefined && val.length > rule.max) errors.push(`Field ${key} longer than ${rule.max}`);
      if (rule.pattern && !rule.pattern.test(val)) errors.push(`Field ${key} failed format validation`);
      if (rule.enum && !rule.enum.includes(val)) errors.push(`Field ${key} must be one of: ${rule.enum.join(', ')}`);
      data[key] = val;
    } else if (rule.type === 'number') {
      const n = typeof val === 'number' ? val : Number(val);
      if (!Number.isFinite(n)) { errors.push(`Field ${key} must be a finite number`); continue; }
      if (rule.min !== undefined && n < rule.min) errors.push(`Field ${key} below minimum ${rule.min}`);
      if (rule.max !== undefined && n > rule.max) errors.push(`Field ${key} above maximum ${rule.max}`);
      data[key] = n;
    } else if (rule.type === 'boolean') {
      if (typeof val !== 'boolean') { errors.push(`Field ${key} must be a boolean`); continue; }
      data[key] = val;
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, data };
}
