import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adaptiveEntryCap,
  medianQuoteTurnover,
  passesLiquidityGate,
  sizeV10Opportunities,
  V10,
  V10_MIN_TURNOVER_USD,
  v10FloorHit,
} from '../server/paper/v10';
import { initialAccount } from '../server/paper/portfolio';
import type { Market } from '../server/paper/market';
import type { PaperPosition } from '../shared/paperAccount';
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

test('adaptiveEntryCap equals 3% for 7-coin baskets and scales cleanly for smaller baskets', () => {
  assert.ok(Math.abs(adaptiveEntryCap(7, 2) - 0.03) < 1e-9);
  assert.ok(Math.abs(adaptiveEntryCap(4, 2) - 0.0525) < 1e-9);
  assert.ok(Math.abs(adaptiveEntryCap(3, 2) - 0.07) < 1e-9);
  assert.ok(Math.abs(adaptiveEntryCap(2, 2) - 0.105) < 1e-9);
  assert.ok(Math.abs(adaptiveEntryCap(1, 2) - 0.12) < 1e-9);
  // Volatility scaling halves cap at 8%+ ATR.
  assert.ok(Math.abs(adaptiveEntryCap(1, 8) - 0.06) < 1e-9);
  assert.ok(Math.abs(adaptiveEntryCap(1, 20) - 0.06) < 1e-9);
});

test('liquidity gate uses 20-day median quote turnover and rejects illiquid coins', () => {
  const liquid = makeBars(100, 300_000); // $30M/day
  const illiquid = makeBars(10, 100_000); // $1M/day
  assert.equal(medianQuoteTurnover(liquid), 30_000_000);
  assert.equal(passesLiquidityGate(liquid, V10_MIN_TURNOVER_USD), true);
  assert.equal(passesLiquidityGate(illiquid, V10_MIN_TURNOVER_USD), false);
  assert.equal(passesLiquidityGate(illiquid, 0), true);
});

test('sizeV10Opportunities enforces adaptive cap and liquidity gate without mutating V9', () => {
  const account = initialAccount(['BTCUSDT', 'ETHUSDT', 'LTCUSDT']);
  const market: Market = {
    BTCUSDT: { at: 1, price: 100, bars: makeBars(100, 1_000_000) },
    ETHUSDT: { at: 1, price: 100, bars: makeBars(100, 1_000_000) },
    LTCUSDT: { at: 1, price: 10, bars: makeBars(10, 50_000) }, // $500k/day -> blocked
  };
  for (const a of account.assets) {
    a.price = market[a.symbol]!.price;
    a.selection = { regime: 'TRENDING_BULL', strategy: 'breakout', adx: 25, atrRank: 50, atrPct: 2, reason: '', signal: 'BUY' };
    a.allocation = { day: '2026-01-01', count: 10, mean: 0.05, fraction: 0.2, volumeRatio: 1.5, correlated: false, priority: 0.5 };
  }
  const room = sizeV10Opportunities(account, market, 10_000, V10, 1);
  assert.equal(room, 1500);
  assert.ok(account.assets[0].allocation!.fraction * account.assets[0].cash <= 700 + 1e-6); // 7% cap at N=3
  assert.equal(account.assets[2].allocation!.rejection, 'liquidity');
  assert.equal(account.assets[2].allocation!.fraction, 0);
});

test('v10FloorHit defaults to fixed one-third floor and keeps monotonic trailing stop', () => {
  const pos: PaperPosition = { plan: 'breakout', quantity: 1, cost: 100, entry: 100, openedAt: 1 };
  const sig = { regime: 'RANGING_CHOP' as const, strategy: 'breakout' as const, adx: 20, atrRank: 50, atrPct: 2, reason: '', signal: 'HOLD' as const };
  assert.equal(v10FloorHit(pos, 130, sig, V10), false);
  // Fixed 1/3 floor at 130 is 100 + 30/3 = 110 (whereas adaptive 50% would be 115!).
  assert.ok(Math.abs(pos.trailingStop! - 110) < 1e-9);
  assert.equal(v10FloorHit(pos, 112, sig, V10), false); // stays open at 112
  assert.equal(v10FloorHit(pos, 109.5, sig, V10), true);
});
