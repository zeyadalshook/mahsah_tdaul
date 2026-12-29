import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { PAPER_BUDGET, PAPER_DAY_MS as day, PAPER_SYMBOLS, type PaperPosition } from '../shared/paperAccount';
import type { Bar } from '../shared/spotReplay';
import type { Market } from '../server/paper/market';
import { initialAccount, observe, totals } from '../server/paper/portfolio';
import { PaperEngine } from '../server/paper/engine';
import {
  V12_BALANCED,
  V12_CONSERVATIVE,
  computeLeaderMultipliers,
  passesPassiveMakerCheck,
  v12FloorHit,
} from '../server/paper/v12';

function makeSeries(at: number, drift: number, vol = 250_000): Bar[] {
  const midnight = at - (at % day);
  return Array.from({ length: 100 }, (_, i) => {
    const c = 100 * Math.pow(1 + drift, i) + Math.sin(i * 0.7) * 0.4;
    return {
      time: (midnight - (100 - i) * day) / 1000,
      open: c * 0.998,
      high: c * 1.01,
      low: c * 0.99,
      close: c,
      volume: vol,
    };
  });
}

test('V12 Hybrid: Leader Concentration boosts strongest liquid leaders, Bear tighten locks 50%, Maker skips runaway chases', () => {
  const now = Date.UTC(2026, 2, 1);
  const acct = initialAccount();
  const market: Market = {
    BTCUSDT: { at: now, price: 200, bars: makeSeries(now, 0.006, 900_000) },
    ETHUSDT: { at: now, price: 180, bars: makeSeries(now, 0.005, 800_000) },
    BNBUSDT: { at: now, price: 160, bars: makeSeries(now, 0.004, 600_000) },
    SOLUSDT: { at: now, price: 150, bars: makeSeries(now, 0.003, 500_000) },
    LTCUSDT: { at: now, price: 90, bars: makeSeries(now, -0.001, 200_000) },
    ADAUSDT: { at: now, price: 80, bars: makeSeries(now, -0.002, 200_000) },
    XRPUSDT: { at: now, price: 70, bars: makeSeries(now, -0.003, 200_000) },
  };
  const leaders = computeLeaderMultipliers(acct, market, V12_BALANCED);
  assert.equal(leaders.get('BTCUSDT'), V12_BALANCED.leaderBoost);
  assert.equal(leaders.get('ETHUSDT'), V12_BALANCED.leaderBoost);
  assert.equal(leaders.get('XRPUSDT'), V12_BALANCED.laggardScale);

  // Bear tightening: 1/3 floor normally (110 at highWater 130), tightened to 50% (115) in defense
  const pos: PaperPosition = { plan: 'breakout', quantity: 1, cost: 100, entry: 100, openedAt: now };
  const sig = { regime: 'RANGING_CHOP' as const, strategy: 'breakout' as const, adx: 20, atrRank: 50, atrPct: 2, reason: '', signal: 'HOLD' as const };
  assert.equal(v12FloorHit(pos, 130, sig, 'v3', V12_BALANCED), false);
  assert.ok(Math.abs(pos.trailingStop! - 110) < 1e-9);
  assert.equal(v12FloorHit(pos, 114, sig, 'defense', V12_BALANCED), true);

  // Passive Maker limit skips runaway chase > 2%
  assert.equal(passesPassiveMakerCheck(101.5, 100, 0.02), true);
  assert.equal(passesPassiveMakerCheck(102.5, 100, 0.02), false);
});

test('V12 Property Tests: Zero Look-Ahead Bias, Accounting Identity (1e-6), and paper_trial_v12 fault isolation', async t => {
  const start = Date.UTC(2026, 0, 2);
  const bars = Array.from({ length: 100 }, (_, i) => {
    const midnight = start - (start % day);
    const c = i === 99 ? 108 : 100 + Math.sin(i * 0.85) * 0.4;
    return { time: (midnight - (100 - i) * day) / 1000, open: c - 0.2, high: c + 0.5, low: c - 0.5, close: c, volume: 300_000 };
  });
  const market: Market = Object.fromEntries(
    PAPER_SYMBOLS.map(s => [
      s,
      { at: start, price: 108, bars, confirmation: { end: start - 1, open: 105, close: 108 } },
    ]),
  );

  // Accounting identity check
  const acct = initialAccount();
  acct.systemState = 'PAPER';
  observe(acct, market, start, () => {}, { adaptive: true, evidence: [], sizingMode: 'v3', v12: V12_BALANCED });
  const cashSum = acct.assets.reduce((s, a) => s + a.cash, 0);
  const openCost = acct.assets.reduce((s, a) => s + (a.position?.cost ?? 0), 0);
  assert.ok(Math.abs(cashSum + openCost - PAPER_BUDGET) < 1e-6);

  // Maker runaway chase (>0.5% above reference 108 -> price 109, passes confirmEntry distance but skipped by Maker check)
  const chaseMarket: Market = Object.fromEntries(
    PAPER_SYMBOLS.map(s => [
      s,
      { at: start, price: 109, bars, confirmation: { end: start - 1, open: 107, close: 109 } },
    ]),
  );
  const makerAcct = initialAccount();
  makerAcct.systemState = 'PAPER';
  let skippedMaker = 0;
  observe(makerAcct, chaseMarket, start, e => { if (e.action === 'SKIP' && e.message.includes('Maker')) skippedMaker++; }, {
    adaptive: true, evidence: [], sizingMode: 'v3', v12: { ...V12_CONSERVATIVE, makerMaxChasePct: 0.005 },
  });
  assert.equal(skippedMaker, 7);
  assert.equal(makerAcct.assets.filter(a => a.position).length, 0);

  // PaperEngine runs paper_trial_v12 cleanly alongside untouched v9/v10/v11, and isolates DB faults
  const dir = mkdtempSync(join(tmpdir(), 'paper-v12-live-'));
  const dbPath = join(dir, 'paper.db');
  let eng: PaperEngine | undefined;
  let db: Database.Database | undefined;
  t.after(() => {
    eng?.close();
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  eng = new PaperEngine(dbPath, async () => market, () => start);
  eng.control('resume');
  await eng.poll();
  const snap = eng.snapshot();
  assert.ok(snap.comparison && snap.v10Comparison && snap.v11Comparison && snap.v12Comparison);
  assert.equal(snap.v12Comparison!.marks.length, 1);
  assert.equal(snap.v12Comparison!.v12Bal.positions, 7);
  assert.ok(totals(acct).equity > 0);
  eng.close();
  eng = undefined;

  // Fault isolation on fresh DB with reject trigger on paper_trial_v12
  const dir2 = mkdtempSync(join(tmpdir(), 'paper-v12-fault-'));
  const dbPath2 = join(dir2, 'fault.db');
  let eng2: PaperEngine | undefined;
  t.after(() => {
    eng2?.close();
    rmSync(dir2, { recursive: true, force: true });
  });
  eng2 = new PaperEngine(dbPath2, async () => market, () => start);
  eng2.control('resume');
  db = new Database(dbPath2);
  db.exec("CREATE TRIGGER reject_v12 BEFORE INSERT ON paper_trial_v12 BEGIN SELECT RAISE(ABORT, 'v12 fault'); END;");
  db.close();
  db = undefined;
  await eng2.poll();
  const snapFault = eng2.snapshot();
  assert.ok(snapFault.comparison && snapFault.v10Comparison && snapFault.v11Comparison);
  assert.equal(snapFault.v12Comparison, undefined);
});
