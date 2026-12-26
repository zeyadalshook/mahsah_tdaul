import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  adaptiveEntryCap,
  medianQuoteTurnover,
  passesLiquidityGate,
  sizeV10Opportunities,
  V10,
  V10_ACTIVE,
  V10_BALANCED,
  V10_CONSERVATIVE,
  V10_MIN_TURNOVER_USD,
  v10FloorHit,
} from '../server/paper/v10';
import { V9 } from '../server/paper/v9';
import { initialAccount, observe } from '../server/paper/portfolio';
import type { Market } from '../server/paper/market';
import {
  FOUR_HOURS as step,
  PAPER_DAY_MS as day,
  PAPER_SYMBOLS,
  REPLAY_SYMBOLS,
  V6_REPLAY_SYMBOLS,
  V7_REPLAY_SYMBOLS,
  V8_REPLAY_SYMBOLS,
  V9_REPLAY_SYMBOLS,
  V10_HOLDOUT_SYMBOLS,
  type PaperPosition,
} from '../shared/paperAccount';
import type { Bar } from '../shared/spotReplay';

function makeBars(close: number, volume: number): Bar[] {
  return Array.from({ length: 30 }, (_, i) => ({
    time: 1700000000 + i * 86400,
    open: close,
    high: close * 1.01,
    low: close * 0.99,
    close,
    volume,
  }));
}

function makeFull100Bars(at: number): Bar[] {
  return Array.from({ length: 100 }, (_, i) => {
    const time = (at - (at % day) - (100 - i) * day) / 1000;
    const c = i === 99 ? 105 : 100 + Math.sin(i * 0.9) * 0.5;
    return { time, open: c - 0.2, high: c + 0.5, low: c - 0.5, close: c, volume: 200_000 };
  });
}

test('adaptiveEntryCap scales cleanly by basket size, risk tier, and volatility', () => {
  assert.ok(Math.abs(adaptiveEntryCap(7, 2, V10_CONSERVATIVE) - 0.03) < 1e-9);
  assert.ok(Math.abs(adaptiveEntryCap(3, 2, V10_CONSERVATIVE) - 0.07) < 1e-9);
  assert.ok(Math.abs(adaptiveEntryCap(1, 2, V10_CONSERVATIVE) - 0.12) < 1e-9);
  assert.ok(Math.abs(adaptiveEntryCap(7, 2, V10_BALANCED) - 0.06) < 1e-9);
  assert.ok(Math.abs(adaptiveEntryCap(7, 2, V10_ACTIVE) - 0.09) < 1e-9);
  // Volatility scaling halves cap at 8%+ ATR.
  assert.ok(Math.abs(adaptiveEntryCap(1, 8, V10_CONSERVATIVE) - 0.06) < 1e-9);
});

test('liquidity gate helper computes 20-day median turnover and is disabled by default in clean V10', () => {
  assert.equal(V10.liquidityGate, false);
  assert.equal(V10_BALANCED.liquidityGate, false);
  const liquid = makeBars(100, 300_000); // $30M/day
  const illiquid = makeBars(10, 100_000); // $1M/day
  assert.equal(medianQuoteTurnover(liquid), 30_000_000);
  assert.equal(passesLiquidityGate(liquid, V10_MIN_TURNOVER_USD), true);
  assert.equal(passesLiquidityGate(illiquid, V10_MIN_TURNOVER_USD), false);
  assert.equal(passesLiquidityGate(illiquid, 0), true);
});

test('sizeV10Opportunities respects tier maxExposure and adaptive cap', () => {
  const account = initialAccount(['BTCUSDT', 'ETHUSDT', 'LTCUSDT']);
  const market: Market = {
    BTCUSDT: { at: 1, price: 100, bars: makeBars(100, 1_000_000) },
    ETHUSDT: { at: 1, price: 100, bars: makeBars(100, 1_000_000) },
    LTCUSDT: { at: 1, price: 100, bars: makeBars(100, 1_000_000) },
  };
  for (const a of account.assets) {
    a.price = 100;
    a.selection = { regime: 'TRENDING_BULL', strategy: 'breakout', adx: 25, atrRank: 50, atrPct: 2, reason: '', signal: 'BUY' };
    a.allocation = { day: '2026-01-01', count: 10, mean: 0.05, fraction: 0.2, volumeRatio: 1.5, correlated: false, priority: 0.5 };
  }
  const room = sizeV10Opportunities(account, market, 10_000, V10_BALANCED, 1);
  assert.equal(room, 3000); // 30% max exposure
  assert.ok(account.assets[0].allocation!.fraction * account.assets[0].cash <= 1400 + 1e-6); // 14% cap at N=3 for balanced
});

test('v10FloorHit defaults to fixed one-third floor and observe() enforces V10 policy guards + 4h confirmation', () => {
  const pos: PaperPosition = { plan: 'breakout', quantity: 1, cost: 100, entry: 100, openedAt: 1 };
  const sig = { regime: 'RANGING_CHOP' as const, strategy: 'breakout' as const, adx: 20, atrRank: 50, atrPct: 2, reason: '', signal: 'HOLD' as const };
  assert.equal(v10FloorHit(pos, 130, sig, V10_BALANCED), false);
  assert.ok(Math.abs(pos.trailingStop! - 110) < 1e-9);
  assert.equal(v10FloorHit(pos, 109.5, sig, V10_BALANCED), true);

  const start = Date.UTC(2026, 0, 1);
  const market: Market = Object.fromEntries(
    PAPER_SYMBOLS.map(s => [
      s,
      {
        at: start,
        price: 105,
        bars: makeFull100Bars(start),
        confirmation: { end: start - 1, open: 102, close: 105 },
      },
    ]),
  );
  const acct = initialAccount();
  acct.systemState = 'PAPER';
  assert.throws(
    () => observe(acct, market, start, () => {}, { sizingMode: 'v3', evidence: [], v9: V9, v10: V10_BALANCED }),
    /V10/,
  );

  let buys = 0;
  observe(acct, market, start, e => { if (e.action === 'BUY') buys++; }, {
    sizingMode: 'v3',
    evidence: [],
    v10: V10_BALANCED,
  });
  assert.equal(buys, 7);
  const totalSpent = acct.assets.reduce((s, a) => s + (a.position?.cost ?? 0), 0);
  // Balanced dailyBudget is 10% of $10,000 = $1,000 (double V9's $500!).
  assert.ok(Math.abs(totalSpent - 1000) < 1e-6, `Expected ~$1000 spent, got ${totalSpent}`);
  void step;
});

test('Holdout Basket 7 has zero overlap with Baskets 1-6 and passes strict 4h=1d snapshot integrity', () => {
  const prior42 = new Set<string>([
    ...PAPER_SYMBOLS,
    ...REPLAY_SYMBOLS,
    ...V6_REPLAY_SYMBOLS,
    ...V7_REPLAY_SYMBOLS,
    ...V8_REPLAY_SYMBOLS,
    ...V9_REPLAY_SYMBOLS,
  ]);
  assert.equal(prior42.size, 42);
  assert.equal(V10_HOLDOUT_SYMBOLS.length, 7);
  for (const sym of V10_HOLDOUT_SYMBOLS) {
    assert.equal(prior42.has(sym), false, `Holdout symbol ${sym} must not overlap Baskets 1-6`);
  }

  const snapPath = 'data/v10-holdout-basket7.json';
  assert.equal(existsSync(snapPath), true, 'Holdout Basket 7 snapshot must exist');
  const raw = JSON.parse(readFileSync(snapPath, 'utf8')) as {
    interval: string;
    symbols: string[];
    rows: Record<string, { daily: number[][]; prices: number[][] }>;
  };
  assert.equal(raw.interval, '4h');
  assert.equal(raw.symbols.length, 7);
  for (const sym of raw.symbols) {
    assert.equal(prior42.has(sym), false);
    const entry = raw.rows[sym];
    assert.ok(entry && entry.daily.length === 2285, `Expected 2285 daily rows for ${sym}`);
    assert.ok(entry.prices.length === 1821, `Expected 1821 intraday 4h-days for ${sym}`);
    assert.equal(entry.prices[0].length, 13);
  }
});
