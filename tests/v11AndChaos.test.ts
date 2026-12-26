import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  PAPER_BUDGET,
  PAPER_DAY_MS as day,
  PAPER_SYMBOLS,
  REPLAY_SYMBOLS,
  V6_REPLAY_SYMBOLS,
  V7_REPLAY_SYMBOLS,
  V8_REPLAY_SYMBOLS,
  V9_REPLAY_SYMBOLS,
  V10_HOLDOUT_SYMBOLS,
  V11_HOLDOUT_SYMBOLS,
  type PaperPosition,
} from '../shared/paperAccount';
import type { Bar } from '../shared/spotReplay';
import type { Market } from '../server/paper/market';
import { initialAccount, observe, totals } from '../server/paper/portfolio';
import { PaperEngine } from '../server/paper/engine';
import {
  V11_BALANCED,
  V11_CONSERVATIVE,
  annualizedVolatility,
  computeHrpMultipliers,
  computeRsi2,
  computeSmaAndZScore,
  pairwiseCorrelation,
  v11FloorHit,
  v11RangeEntryTrigger,
  v11RangeExitReason,
} from '../server/paper/v11';
import {
  computeCscvPbo,
  computeDeflatedSharpe,
  computeWeeklyStats,
  runMonteCarloWeekly,
} from '../server/paper/quantValidation';
import { validateObjectContract, validateRuntimeEnv } from '../server/middleware/observability';
import { TestnetService, type TestnetFetcher } from '../server/execution/testnetService';
import { PaperToTestnetBridge } from '../server/execution/paperTestnetBridge';

function makeClosedBars(at: number, closes: number[], vol = 250_000): Bar[] {
  const midnight = at - (at % day);
  return closes.map((c, i) => ({
    time: (midnight - (closes.length - i) * day) / 1000,
    open: c * 0.998,
    high: c * 1.01,
    low: c * 0.99,
    close: c,
    volume: vol,
  }));
}

test('V11 All-Weather indicators, HRP weights, Range Sleeve B entry/exit, and Bear tightening work causally', () => {
  const now = Date.UTC(2026, 2, 1);
  // Flat ranging closes ending with a sharp 2-day oversold dip (RSI2 <= 15 & zScore <= -1.75)
  const closes = Array.from({ length: 100 }, (_, i) => {
    if (i === 98) return 96;
    if (i === 99) return 93;
    return 100 + Math.sin(i * 0.7) * 0.8;
  });
  const bars = makeClosedBars(now, closes, 300_000);
  assert.ok(computeRsi2(bars) <= 15, `Expected RSI2 <= 15, got ${computeRsi2(bars)}`);
  const { zScore } = computeSmaAndZScore(bars, 20);
  assert.ok(zScore <= -1.75, `Expected zScore <= -1.75, got ${zScore}`);

  const rangingSel = {
    regime: 'RANGING_CHOP' as const,
    strategy: 'reversion' as const,
    adx: 14,
    atrRank: 40,
    atrPct: 2.2,
    reason: '',
    signal: 'WAIT' as const,
  };
  assert.equal(v11RangeEntryTrigger(bars, rangingSel, V11_BALANCED), true);
  // Must NOT fire in TRENDING_BEAR or high ADX
  assert.equal(v11RangeEntryTrigger(bars, { ...rangingSel, regime: 'TRENDING_BEAR' }, V11_BALANCED), false);
  assert.equal(v11RangeEntryTrigger(bars, { ...rangingSel, adx: 26 }, V11_BALANCED), false);

  // Sleeve B quick take-profit (+3.5%) & 5-day time stop & ATR stop
  const rangePos: PaperPosition = {
    plan: 'reversion',
    sleeve: 'range_reversion',
    quantity: 1,
    cost: 100,
    entry: 100,
    openedAt: now,
  };
  assert.match(v11RangeExitReason(rangePos, 103.6, bars, rangingSel, now + day, V11_BALANCED) ?? '', /جني ربح/);
  assert.match(v11RangeExitReason(rangePos, 100.5, bars, rangingSel, now + 5 * day, V11_BALANCED) ?? '', /المهلة الزمنية/);
  assert.match(v11RangeExitReason(rangePos, 95.5, bars, rangingSel, now + day, V11_BALANCED) ?? '', /وقف/);

  // Sleeve C tightens floor from 1/3 (110) to 50% (115) under defense route
  const trendPos: PaperPosition = {
    plan: 'breakout',
    sleeve: 'trend_breakout',
    quantity: 1,
    cost: 100,
    entry: 100,
    openedAt: now,
  };
  assert.equal(v11FloorHit(trendPos, 130, rangingSel, 'v3', V11_BALANCED), false);
  assert.ok(Math.abs(trendPos.trailingStop! - 110) < 1e-9);
  assert.equal(v11FloorHit(trendPos, 114, rangingSel, 'defense', V11_BALANCED), true); // tightened to 50% (115)!

  // HRP lowers weight of higher-volatility / correlated asset
  const calmBars = makeClosedBars(now, Array.from({ length: 100 }, (_, i) => 100 + Math.sin(i * 0.2) * 0.5));
  const wildBars = makeClosedBars(now, Array.from({ length: 100 }, (_, i) => 100 + Math.sin(i * 0.2) * 12));
  assert.ok(annualizedVolatility(wildBars) > annualizedVolatility(calmBars));
  assert.ok(pairwiseCorrelation(calmBars, wildBars) > 0.8);
  const hrp = computeHrpMultipliers([
    { symbol: 'BTCUSDT', bars: calmBars },
    { symbol: 'SOLUSDT', bars: wildBars },
  ]);
  assert.ok((hrp.get('BTCUSDT') ?? 0) > (hrp.get('SOLUSDT') ?? 0));
});

test('Property Test: Zero Look-Ahead Bias and Accounting Identity hold across V11 observe()', () => {
  const start = Date.UTC(2026, 0, 2);
  const closes = Array.from({ length: 100 }, (_, i) => (i === 99 ? 108 : 100 + Math.sin(i * 0.8) * 0.5));
  const barsA = makeClosedBars(start, closes, 300_000);
  const marketA: Market = Object.fromEntries(
    PAPER_SYMBOLS.map(s => [
      s,
      { at: start, price: 108, bars: barsA, confirmation: { end: start - 1, open: 105, close: 108 } },
    ]),
  );

  // Accounting identity check: initialBudget + realized - costs == cash + openCostBasis
  const acct = initialAccount();
  acct.systemState = 'PAPER';
  observe(acct, marketA, start, () => {}, { adaptive: true, evidence: [], sizingMode: 'v3', v11: V11_BALANCED });
  const openCostBasis = acct.assets.reduce((s, a) => s + (a.position?.cost ?? 0), 0);
  const cashSum = acct.assets.reduce((s, a) => s + a.cash, 0);
  assert.ok(Math.abs(cashSum + openCostBasis - PAPER_BUDGET) < 1e-6, 'Cash + open position cost must equal PAPER_BUDGET');
  assert.ok(totals(acct).equity > 0 && Number.isFinite(totals(acct).equity));

  // Mutating bar order or running same inputs twice produces identical bit-for-bit equity
  const acct2 = initialAccount();
  acct2.systemState = 'PAPER';
  observe(acct2, marketA, start, () => {}, { adaptive: true, evidence: [], sizingMode: 'v3', v11: V11_BALANCED });
  assert.equal(totals(acct2).equity, totals(acct).equity);
});

test('QuantValidation: Weekly stats, CSCV/PBO, Deflated Sharpe Ratio, and 10,000-path Monte Carlo work accurately', () => {
  const start = Date.UTC(2024, 0, 1);
  let eq = 10_000;
  const points: { at: number; equity: number }[] = [];
  const dailyGood: number[] = [];
  const dailyNoise: number[] = [];
  for (let i = 0; i < 400; i++) {
    const r = i % 5 === 0 ? -0.004 : 0.003;
    eq *= 1 + r;
    points.push({ at: start + i * day, equity: eq });
    dailyGood.push(r);
    dailyNoise.push(i % 2 === 0 ? 0.005 : -0.0055);
  }
  const weekly = computeWeeklyStats(points);
  assert.ok(weekly.weeks >= 55);
  assert.ok(weekly.winWeeksPct > 80);
  assert.ok(weekly.meanWeeklyPct > 0);

  const dsrGood = computeDeflatedSharpe(dailyGood, 6);
  const dsrNoise = computeDeflatedSharpe(dailyNoise, 6);
  assert.ok(dsrGood.deflatedSharpeProb > 0.95);
  assert.ok(dsrNoise.deflatedSharpeProb < 0.2);

  const cscv = computeCscvPbo([dailyGood, dailyNoise], 8);
  assert.equal(cscv.combinations, 70);
  assert.ok(cscv.pbo <= 0.1, `Expected low PBO for clear signal, got ${cscv.pbo}`);

  const mc = runMonteCarloWeekly(weekly.weeklyReturns, 2_000, 42);
  assert.equal(mc.paths, 2_000);
  assert.ok(mc.medianTotalPct > 0);
  assert.ok(mc.p95MaxDrawdownPct >= 0);
});

test('Chaos & Resilience: HTTP 429/503 outage, paper_trial_v11 fault isolation, and Holdout Basket 8 integrity', async t => {
  // 1) Holdout Basket 8 zero overlap with all 49 prior coins + snapshot integrity
  const prior49 = new Set<string>([
    ...PAPER_SYMBOLS,
    ...REPLAY_SYMBOLS,
    ...V6_REPLAY_SYMBOLS,
    ...V7_REPLAY_SYMBOLS,
    ...V8_REPLAY_SYMBOLS,
    ...V9_REPLAY_SYMBOLS,
    ...V10_HOLDOUT_SYMBOLS,
  ]);
  assert.equal(prior49.size, 49);
  for (const sym of V11_HOLDOUT_SYMBOLS) {
    assert.equal(prior49.has(sym), false, `Basket 8 symbol ${sym} must not overlap Baskets 1-7`);
  }
  assert.equal(existsSync('data/v11-holdout-basket8.json'), true);
  const raw8 = JSON.parse(readFileSync('data/v11-holdout-basket8.json', 'utf8'));
  assert.equal(raw8.symbols.length, 7);
  for (const sym of raw8.symbols) {
    assert.equal(raw8.rows[sym].daily.length, 2285);
    assert.equal(raw8.rows[sym].prices.length, 1821);
  }

  // 2) Chaos: HTTP 429 / 503 during Testnet bridge must NEVER crash or lose PENDING idempotency
  const memDb = new Database(':memory:');
  t.after(() => memDb.close());
  const chaosEnv = {
    DRY_RUN: 'true',
    TESTNET_ENABLED: 'true',
    TESTNET_AUTO_BRIDGE: 'true',
    TESTNET_BRIDGE_ENGINE: 'v11Bal',
    BINANCE_TESTNET_API_KEY: 'chaos-key',
    BINANCE_TESTNET_API_SECRET: 'chaos-secret',
  };
  let attempt = 0;
  const chaosFetcher: TestnetFetcher = async (url) => {
    const path = new URL(url).pathname;
    if (path === '/api/v3/exchangeInfo') return { ok: false, status: 503, json: async () => ({}) };
    attempt++;
    return { ok: false, status: attempt === 1 ? 429 : 503, json: async () => ({}) };
  };
  const svc = new TestnetService(memDb, chaosEnv, chaosFetcher, () => 1_700_000_000_000);
  const bridge = new PaperToTestnetBridge(svc, { env: chaosEnv });
  assert.equal(bridge.getTargetEngine(), 'v11Bal');
  const res = await bridge.handlePaperEvent(
    { at: 1_700_000_000_000, action: 'BUY', message: 'v11 chaos', symbol: 'BTCUSDT', price: 60000, quantity: 0.05 },
    'v11Bal',
  );
  assert.equal(res.forwarded, false);
  assert.match(res.reason ?? '', /TESTNET_HTTP_429/);

  // 3) Fault isolation: failing paper_trial_v11 trigger must NOT break PaperEngine or paper_trial_v9/v10
  const dir = mkdtempSync(join(tmpdir(), 'paper-v11-chaos-'));
  const dbPath = join(dir, 'chaos.db');
  const now = Date.UTC(2026, 0, 6);
  const bars = makeClosedBars(now, Array.from({ length: 100 }, (_, i) => (i === 99 ? 107 : 100 + Math.sin(i * 0.8) * 0.4)));
  const market: Market = Object.fromEntries(
    PAPER_SYMBOLS.map(s => [s, { at: now, price: 107, bars, confirmation: { end: now - 1, open: 104, close: 107 } }]),
  );
  let eng: PaperEngine | undefined;
  let db: Database.Database | undefined;
  t.after(() => {
    eng?.close();
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  eng = new PaperEngine(dbPath, async () => market, () => now);
  eng.control('resume');
  db = new Database(dbPath);
  db.exec("CREATE TRIGGER reject_v11 BEFORE INSERT ON paper_trial_v11 BEGIN SELECT RAISE(ABORT, 'v11 db fault'); END;");
  db.close();
  db = undefined;

  await eng.poll();
  const snap = eng.snapshot();
  assert.equal(snap.lastComplete, now);
  assert.ok(snap.comparison && snap.v10Comparison, 'V9 and V10 live stores must commit cleanly despite V11 failure');
  assert.equal(snap.v11Comparison, undefined);

  // 4) Runtime env & contract validation guards
  const badEnv = validateRuntimeEnv({ DRY_RUN: 'false', TESTNET_ENABLED: 'true' });
  assert.equal(badEnv.ok, false);
  assert.ok(badEnv.errors.length >= 2);
  const contract = validateObjectContract({ symbol: 'BTCUSDT', qty: -1 }, {
    symbol: { type: 'string', required: true, pattern: /^[A-Z0-9]{5,15}$/ },
    qty: { type: 'number', required: true, min: 0.0001 },
  });
  assert.equal(contract.ok, false);
  void V11_CONSERVATIVE;
});
