import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { PAPER_DAY_MS as day } from '../shared/paperAccount';
import { PaperEngine } from '../server/paper/engine';
import { evaluatePromotionGates } from '../server/paper/promotionGates';
import { BackupScheduler } from '../server/services/backupScheduler';
import { SreWatchdog } from '../server/services/sreWatchdog';
import { WeeklyDigestScheduler } from '../server/paper/dailyDigest';

test('PromotionGateReport stays LOCKED_IN_PROOF on fresh install and tracks real SQLite metrics honestly', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'promo-gates-'));
  const dbPath = join(dir, 'paper.db');
  const now = Date.UTC(2026, 2, 15, 0, 10, 0);
  let eng: PaperEngine | undefined;
  let db: Database.Database | undefined;
  t.after(() => {
    eng?.close();
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  eng = new PaperEngine(dbPath, async () => ({}), () => now);
  const snap = eng.snapshot();
  db = new Database(dbPath);

  const report = evaluatePromotionGates({
    db,
    snapshot: snap,
    testnetEnabled: false,
    testnetHalted: false,
    drift: null,
    now,
  });
  assert.equal(report.overallStatus, 'LOCKED_IN_PROOF');
  assert.equal(report.paperGate.passed, false);
  assert.equal(report.testnetGate.passed, false);
  assert.equal(report.paperGate.criteria.length, 4);
  assert.equal(report.testnetGate.criteria.length, 4);

  // Verify halted Testnet fails testnet slippage & stop criteria even if fills exist
  const haltedReport = evaluatePromotionGates({
    db,
    snapshot: snap,
    testnetEnabled: true,
    testnetHalted: true,
    drift: { count: 40, avgSlippageBps: 5, maxAbsSlippageBps: 12, totalDriftUsdt: 1.5, halted: true, haltReason: 'drift', recent: [] },
    now,
  });
  assert.equal(haltedReport.testnetGate.passed, false);
  assert.equal(haltedReport.testnetGate.halted, true);
});

test('BackupScheduler performs verified VACUUM INTO backup, prunes old backups, and deduplicates per UTC day', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'backup-sched-'));
  const dbPath = join(dir, 'live.db');
  const outDir = join(dir, 'backups');
  let db: Database.Database | undefined;
  t.after(() => {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  db = new Database(dbPath);
  db.exec("CREATE TABLE sample (id INTEGER PRIMARY KEY, val TEXT); INSERT INTO sample VALUES (1, 'ok');");
  db.close();
  db = undefined;

  let now = Date.UTC(2026, 5, 10, 1, 0, 0);
  // Seed an expired 20-day-old backup file that must be pruned
  const oldFile = join(outDir, 'trading_platform_2026-05-01T00-00-00-000Z.db');
  const sched = new BackupScheduler({ dbPath, outDir, keepDays: 14, env: { AUTO_BACKUP_ENABLED: 'true' }, clock: () => now });
  assert.equal(sched.isEnabled(), true);

  const first = await sched.runIfDue();
  assert.equal(first.ran, true);
  assert.ok(first.dest && existsSync(first.dest));
  assert.ok((first.bytes ?? 0) > 0);

  // Create old dummy backup and force a second backup to verify pruning
  writeFileSync(oldFile, 'old');
  const oldTime = new Date(now - 20 * day);
  utimesSync(oldFile, oldTime, oldTime);

  const skipped = await sched.runIfDue();
  assert.equal(skipped.ran, false);
  assert.equal(skipped.reason, 'ALREADY_BACKED_UP_TODAY');

  const forced = await sched.runIfDue(true);
  assert.equal(forced.ran, true);
  assert.equal(forced.pruned, 1);
  assert.equal(existsSync(oldFile), false);
  assert.ok(readdirSync(outDir).length >= 1);
});

test('SreWatchdog detects incidents, alerts Telegram once, and enforces 30m cooldown per incident key', async () => {
  const sent: string[] = [];
  const watchdog = new SreWatchdog(
    { TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '123' },
    async (_url, init) => {
      sent.push(init?.body ?? '');
      return { ok: true, status: 200 };
    },
    30 * 60_000,
  );

  const t0 = Date.UTC(2026, 5, 10, 12, 0, 0);
  const res1 = await watchdog.checkAndAlert({
    now: t0,
    systemState: 'PAPER',
    lastComplete: t0 - 10 * 60_000, // 10 min stale (> 5m)
    dbQuickCheck: 'ok',
    testnetHalted: true,
    testnetHaltReason: 'balance drift 1.5%',
    maxDriftPct: 1.5,
  });
  assert.equal(res1.incidents.length, 3);
  assert.equal(res1.dispatchedKeys.length, 3);
  assert.equal(sent.length, 3);

  // Re-check 5 minutes later -> all 3 MUST be throttled by 30m cooldown
  const res2 = await watchdog.checkAndAlert({
    now: t0 + 5 * 60_000,
    systemState: 'PAPER',
    lastComplete: t0 - 10 * 60_000,
    dbQuickCheck: 'ok',
    testnetHalted: true,
    testnetHaltReason: 'balance drift 1.5%',
    maxDriftPct: 1.5,
  });
  assert.equal(res2.dispatchedKeys.length, 0);
  assert.equal(res2.throttledKeys.length, 3);
  assert.equal(sent.length, 3);

  // Re-check after 35 minutes -> cooldown expired, dispatches again
  const res3 = await watchdog.checkAndAlert({
    now: t0 + 35 * 60_000,
    systemState: 'PAPER',
    lastComplete: t0 - 10 * 60_000,
    dbQuickCheck: 'ok',
    testnetHalted: false,
    testnetHaltReason: null,
  });
  assert.deepEqual(res3.dispatchedKeys, ['feed_stale']);
  assert.equal(sent.length, 4);
});

test('WeeklyDigestScheduler sends only on Sunday >= 00:05 UTC and deduplicates across restarts', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());

  let calls = 0;
  const env = { TELEGRAM_DAILY_DIGEST: 'true', TELEGRAM_BOT_TOKEN: 'tok', TELEGRAM_CHAT_ID: '123' };
  const fetcher = async () => { calls++; return { ok: true, status: 200 }; };
  const sched = new WeeklyDigestScheduler(db, env, fetcher);

  const mondaySnap: any = { timestamp: Date.UTC(2026, 0, 5, 1, 0, 0), systemState: 'PAPER', lastComplete: Date.UTC(2026, 0, 5, 1, 0, 0), equity: 10100, maxDrawdownPct: 1.2 };
  const monRes = await sched.maybeSend(mondaySnap);
  assert.equal(monRes.sent, false);
  assert.equal(monRes.reason, 'NOT_SUNDAY_WINDOW');

  // 2026-01-04 is Sunday!
  const sundayEarly: any = { ...mondaySnap, timestamp: Date.UTC(2026, 0, 4, 0, 2, 0), lastComplete: Date.UTC(2026, 0, 4, 0, 2, 0) };
  assert.equal((await sched.maybeSend(sundayEarly)).reason, 'NOT_SUNDAY_WINDOW');

  const sundayReady: any = { ...mondaySnap, timestamp: Date.UTC(2026, 0, 4, 0, 10, 0), lastComplete: Date.UTC(2026, 0, 4, 0, 10, 0) };
  const ok1 = await sched.maybeSend(sundayReady, null, 'v12Bal');
  assert.equal(ok1.sent, true);
  assert.equal(calls, 1);

  // Restarted scheduler same Sunday -> deduplicated!
  const schedRestarted = new WeeklyDigestScheduler(db, env, fetcher);
  const dup = await schedRestarted.maybeSend(sundayReady, null, 'v12Bal');
  assert.equal(dup.sent, false);
  assert.equal(dup.reason, 'ALREADY_SENT_THIS_WEEK');
  assert.equal(calls, 1);
});
