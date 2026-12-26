import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';

// Online, WAL-safe SQLite backup using VACUUM INTO.
// Never copies a live .db file directly while writers are active.
export function backupSqliteDatabase(options?: {
  dbPath?: string;
  outDir?: string;
  keepDays?: number;
}) {
  const dbPath = resolve(options?.dbPath ?? 'data/trading_platform.db');
  const outDir = resolve(options?.outDir ?? 'data/backups');
  const keepDays = Math.max(1, options?.keepDays ?? 14);

  if (!existsSync(dbPath)) {
    throw Error(`SQLite database not found at ${dbPath}`);
  }
  mkdirSync(outDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = join(outDir, `trading_platform_${stamp}.db`);
  const escaped = dest.replace(/'/g, "''");

  const db = new Database(dbPath, { readonly: true });
  try {
    db.exec(`VACUUM INTO '${escaped}'`);
  } finally {
    db.close();
  }

  // Verify backup opens cleanly and passes integrity check.
  const verify = new Database(dest, { readonly: true });
  try {
    const check = verify.pragma('integrity_check', { simple: true });
    if (check !== 'ok') throw Error(`Backup integrity check failed: ${String(check)}`);
  } finally {
    verify.close();
  }

  // Prune backups older than retention window.
  const cutoff = Date.now() - keepDays * 86_400_000;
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

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isMain || process.argv.some(a => a.includes('backupSqlite'))) {
  const result = backupSqliteDatabase();
  console.log(`SQLite backup verified: ${result.dest} (${result.bytes} bytes, pruned=${result.pruned})`);
}
