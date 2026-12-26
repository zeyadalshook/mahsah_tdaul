import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { FOUR_HOURS, PAPER_BUDGET, PAPER_DAY_MS as day, PAPER_SYMBOLS } from '../shared/paperAccount';
import type { Bar } from '../shared/spotReplay';
import type { Market } from '../server/paper/market';
import { PaperEngine } from '../server/paper/engine';

function makeBreakoutBars(at: number): Bar[] {
  const dayStart = at - (at % day);
  return Array.from({ length: 100 }, (_, i) => {
    const time = (dayStart - (100 - i) * day) / 1000;
    const c = i === 99 ? 106 : 100 + Math.sin(i * 0.85) * 0.4;
    return { time, open: c - 0.2, high: c + 0.5, low: c - 0.5, close: c, volume: 250_000 };
  });
}

function makeMarket(at: number, confirmUp = true): Market {
  return Object.fromEntries(
    PAPER_SYMBOLS.map(s => [
      s,
      {
        at,
        price: 106,
        bars: makeBreakoutBars(at),
        confirmation: confirmUp ? { end: at - 1, open: 103, close: 106 } : undefined,
      },
    ]),
  );
}

test('PaperEngine runs paper_trial_v10 alongside untouched paper_trial_v9 and persists across restarts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-v10-live-'));
  const dbPath = join(dir, 'paper.db');
  let now = Date.UTC(2026, 0, 2, 0, 0, 0);
  let market = makeMarket(now, true);
  let engine: PaperEngine | undefined;
  let restarted: PaperEngine | undefined;

  t.after(() => {
    restarted?.close();
    engine?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  engine = new PaperEngine(dbPath, async () => market, () => now);
  engine.control('resume');
  await engine.poll();

  const snap1 = engine.snapshot();
  assert.ok(snap1.comparison, 'paper_trial_v9 comparison must remain intact');
  assert.ok(snap1.v10Comparison, 'paper_trial_v10 live comparison must be populated');

  const v10 = snap1.v10Comparison!;
  assert.equal(v10.marks.length, 1);
  assert.equal(v10.decisions.length, PAPER_SYMBOLS.length);
  assert.equal(v10.v9.positions, 7);
  assert.equal(v10.v10Cons.positions, 7);
  assert.equal(v10.v10Bal.positions, 7);
  // V10_BALANCED deploys 10% daily budget ($1,000) vs V9/V10_CONSERVATIVE 5% ($500), so fees are ~2x.
  assert.ok(v10.v10Bal.costs > v10.v10Cons.costs * 1.8, `Expected v10Bal costs (${v10.v10Bal.costs}) > 1.8x v10Cons (${v10.v10Cons.costs})`);
  assert.ok(v10.v9.equity <= PAPER_BUDGET && v10.v9.equity > PAPER_BUDGET - 20);

  // Verify paper_trial_v9 table schema and row were NOT altered or deleted
  engine.close();
  engine = undefined;
  const db = new Database(dbPath, { readonly: true });
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(r => r.name);
  assert.ok(tables.includes('paper_trial_v9'));
  assert.ok(tables.includes('paper_trial_days_v9'));
  assert.ok(tables.includes('paper_trial_v10'));
  assert.ok(tables.includes('paper_trial_days_v10'));
  const v9Row = db.prepare('SELECT state FROM paper_trial_v9 WHERE id=1').get() as { state: string } | undefined;
  assert.ok(v9Row && v9Row.state.length > 50);
  db.close();

  // Reopen engine on next day without 4h confirmation, trigger kill-switch + resume, and verify haltEpoch cancels pending entries
  now = Date.UTC(2026, 0, 3, 0, 0, 0);
  market = makeMarket(now, false);
  restarted = new PaperEngine(dbPath, async () => market, () => now);
  restarted.control('heartbeat');
  await restarted.poll();
  const snap2 = restarted.snapshot();
  assert.equal(snap2.v10Comparison!.marks.length, 2);

  // Move to a fresh flat DB to verify haltEpoch cancels waiting 4h entries across v9, v10Cons, v10Bal
  const dir2 = mkdtempSync(join(tmpdir(), 'paper-v10-halt-'));
  const dbPath2 = join(dir2, 'halt.db');
  let now2 = Date.UTC(2026, 0, 4, 0, 0, 0);
  let eng2: PaperEngine | undefined;
  t.after(() => {
    eng2?.close();
    rmSync(dir2, { recursive: true, force: true });
  });
  eng2 = new PaperEngine(dbPath2, async () => makeMarket(now2, false), () => now2);
  eng2.control('resume');
  await eng2.poll();
  assert.equal(eng2.snapshot().v10Comparison!.decisions[0].v10BalAllocation?.timing?.status, 'waiting');
  eng2.control('kill-switch');
  eng2.control('resume');
  now2 += FOUR_HOURS;
  assert.equal(eng2.snapshot().v10Comparison!.decisions[0].v9Allocation?.timing?.status, 'cancelled');
  assert.equal(eng2.snapshot().v10Comparison!.decisions[0].v10ConsAllocation?.timing?.status, 'cancelled');
  assert.equal(eng2.snapshot().v10Comparison!.decisions[0].v10BalAllocation?.timing?.status, 'cancelled');
});

test('paper_trial_v10 storage failure never rolls back PaperEngine or paper_trial_v9', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-v10-fault-'));
  const dbPath = join(dir, 'fault.db');
  const now = Date.UTC(2026, 0, 5, 0, 0, 0);
  let engine: PaperEngine | undefined;
  let db: Database.Database | undefined;
  t.after(() => {
    engine?.close();
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  engine = new PaperEngine(dbPath, async () => makeMarket(now, true), () => now);
  engine.control('resume');

  // Inject an abort trigger strictly on paper_trial_v10
  db = new Database(dbPath);
  db.exec("CREATE TRIGGER reject_v10 BEFORE INSERT ON paper_trial_v10 BEGIN SELECT RAISE(ABORT, 'simulated v10 failure'); END;");
  db.close();
  db = undefined;

  await engine.poll();
  const snap = engine.snapshot();
  // Main paper account AND paper_trial_v9 MUST succeed completely despite paper_trial_v10 throwing!
  assert.equal(snap.lastComplete, now);
  assert.ok(snap.comparison, 'paper_trial_v9 must still commit');
  assert.equal(snap.comparison!.marks.length, 1);
  assert.equal(snap.v10Comparison, undefined);
});
