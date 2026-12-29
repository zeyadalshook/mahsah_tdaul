import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { structuredLog } from '../middleware/observability';

export type BackupAlertFetcher = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number }>;

export interface BackupRunResult {
  ran: boolean;
  day: string;
  dest?: string;
  bytes?: number;
  pruned?: number;
  reason?: string;
}

export function performVerifiedSqliteBackup(options: {
  dbPath: string;
  outDir: string;
  keepDays?: number;
  now?: number;
}) {
  const dbPath = resolve(options.dbPath);
  const outDir = resolve(options.outDir);
  const keepDays = Math.max(1, options.keepDays ?? 14);
  const now = options.now ?? Date.now();

  if (!existsSync(dbPath)) {
    throw Error(`SQLite database not found at ${dbPath}`);
  }
  mkdirSync(outDir, { recursive: true });

  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  let dest = join(outDir, `trading_platform_${stamp}.db`);
  for (let seq = 1; existsSync(dest); seq++) {
    dest = join(outDir, `trading_platform_${stamp}_${seq}.db`);
  }
  const escaped = dest.replace(/'/g, "''");

  const src = new Database(dbPath, { readonly: true });
  try {
    src.exec(`VACUUM INTO '${escaped}'`);
  } finally {
    src.close();
  }

  const verify = new Database(dest, { readonly: true });
  try {
    const check = verify.pragma('integrity_check', { simple: true });
    if (check !== 'ok') throw Error(`Backup integrity_check failed: ${String(check)}`);
  } finally {
    verify.close();
  }

  const cutoff = now - keepDays * 86_400_000;
  let pruned = 0;
  for (const name of readdirSync(outDir)) {
    if (!name.startsWith('trading_platform_') || !name.endsWith('.db')) continue;
    const full = join(outDir, name);
    if (full !== dest && statSync(full).mtimeMs < cutoff) {
      unlinkSync(full);
      pruned++;
    }
  }
  return { dest, bytes: statSync(dest).size, pruned };
}

// Automated daily UTC backup scheduler using VACUUM INTO + integrity_check + Telegram failure alerts.
export class BackupScheduler {
  private timer?: ReturnType<typeof setInterval>;
  private lastBackupDay: string | null = null;
  private lastBackupAt: number | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly options: {
      dbPath: string;
      outDir?: string;
      keepDays?: number;
      env?: NodeJS.ProcessEnv;
      clock?: () => number;
      fetcher?: BackupAlertFetcher;
    },
  ) {}

  public isEnabled(): boolean {
    const env = this.options.env ?? process.env;
    if (env.NODE_ENV === 'test') return false;
    return env.AUTO_BACKUP_ENABLED === 'true' || env.NODE_ENV === 'production';
  }

  public status() {
    return {
      enabled: this.isEnabled(),
      lastBackupDay: this.lastBackupDay,
      lastBackupAt: this.lastBackupAt,
      lastError: this.lastError,
    };
  }

  private async alertFailure(message: string) {
    const env = this.options.env ?? process.env;
    const token = env.TELEGRAM_BOT_TOKEN?.trim();
    const chatId = env.TELEGRAM_CHAT_ID?.trim();
    if (!token || !chatId) return;
    const fetcher = this.options.fetcher ?? ((url, init) => fetch(url, init));
    try {
      await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: `🚨 فشل النسخ الاحتياطي اليومي لقاعدة البيانات:\n${message}`,
          disable_web_page_preview: true,
        }),
      });
    } catch {
      // Never throw on alert dispatch
    }
  }

  public async runIfDue(force = false): Promise<BackupRunResult> {
    const now = (this.options.clock ?? Date.now)();
    const day = new Date(now).toISOString().slice(0, 10);
    if (!force && this.lastBackupDay === day) {
      return { ran: false, day, reason: 'ALREADY_BACKED_UP_TODAY' };
    }
    try {
      const res = performVerifiedSqliteBackup({
        dbPath: this.options.dbPath,
        outDir: this.options.outDir ?? 'data/backups',
        keepDays: this.options.keepDays ?? 14,
        now,
      });
      this.lastBackupDay = day;
      this.lastBackupAt = now;
      this.lastError = null;
      structuredLog('info', 'backup.completed', { day, bytes: res.bytes, pruned: res.pruned });
      return { ran: true, day, ...res };
    } catch (err: any) {
      const msg = String(err?.message ?? err ?? 'BACKUP_FAILED');
      this.lastError = msg;
      structuredLog('error', 'backup.failed', { day, error: msg });
      await this.alertFailure(msg);
      return { ran: false, day, reason: msg };
    }
  }

  public start(intervalMs = 60 * 60_000) {
    if (!this.isEnabled() || this.timer) return;
    void this.runIfDue();
    this.timer = setInterval(() => void this.runIfDue(), intervalMs);
    this.timer.unref();
  }

  public stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
