import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FOUR_HOURS, PAPER_DAY_MS as day, PAPER_SYMBOLS, type Allocation, type PaperPosition,
  type Outcome, type Selection } from '../shared/paperAccount';
import { allocate } from '../server/paper/allocation';
import { initialAccount, observe } from '../server/paper/portfolio';
import { PaperEngine } from '../server/paper/engine';
import type { Market } from '../server/paper/market';
import { adaptiveFloorHit, assessOpportunity, rankWeight, V9 } from '../server/paper/v9';
import { executionPrice } from '../server/paper/executionImpact';
import { V8 } from '../server/paper/v8';

const start = Date.UTC(2026, 0, 1);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, a + ' vs ' + b);
const policy = { sizingMode: 'v3' as const, evidence: [], v9: V9 };
const buy: Selection = { strategy: 'breakout', signal: 'BUY', regime: 'RANGING_CHOP', adx: 24, atrPct: 2, atrRank: 50, reason: '' };
function ticks(at: number, bullish = true): Market {
  const bars = Array.from({ length: 100 }, (_, i) => {
    const c = i === 99 ? 101.4 : 100 + Math.sin(i * 0.9) * 0.6;
    return { time: (start - (100 - i) * day) / 1000, open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 100000 };
  });
  return Object.fromEntries(PAPER_SYMBOLS.map(s => [s, {
    at, price: 101.4, bars, confirmation: { end: at - 1, open: bullish ? 100 : 102, close: 101.4 },
  }]));
}

function candidates(count = 1) {
  const a = initialAccount();
  a.day = '2026-01-01';
  for (const asset of a.assets.slice(0, count)) {
    asset.signal = 'BUY';
    asset.selection = buy;
  }
  return a;
}

function size(a: ReturnType<typeof candidates>, evidence: Outcome[] = [], depth = 1) {
  allocate(a, ticks(start), evidence, start, undefined, 'v3', undefined, false, { trend: true }, true, V9, depth);
  return a.assets[0].allocation!;
}

test('V9 uses symmetric midranks, treats ties equally and cannot use current-quarter outcomes', () => {
  near(rankWeight(3, [3]), 1);
  near(rankWeight(3, [3,3,3]), 1);
  near(rankWeight(3, [1,3,2]), 1.25);
  near(rankWeight(1, [2,1,3]), 0.75);
  near(rankWeight(3, [1,3,3]), 1.125);
  const from = Date.UTC(2025, 0, 1);
  const first: Outcome = { at: from, plan: 'breakout', regime: buy.regime, net: 0.04 };
  const last = { ...first, at: start - 1, net: -0.01 };
  const control = size(candidates(), [first, last]);
  const actual = size(candidates(), [
    { ...first, at: from - 1 }, first, last, { ...first, at: start }, { ...first, at: start + day },
    { ...first, regime: 'TRENDING_BULL' }, { ...first, plan: 'trend' },
  ]);
  assert.equal(actual.count, 2);
  assert.deepEqual(actual, control);
  const prev = ticks(start).BTCUSDT!.bars![79].close;
  const momentum = (101.4 / prev - 1) / (0.02 * Math.sqrt(20));
  near(actual.priority!, (0.03/14) / (0.01 + Math.sqrt((12*0.03**2 + 0.01**2) / 14)) + momentum/4);
  near(actual.rankWeight!, 1);
});

test('V9 trend requires a new five-session closing high and volume at least the prior median', () => {
  const bars = ticks(start).BTCUSDT!.bars!;
  const trend: Selection = { ...buy, strategy: 'trend' };
  const request = (ratio: number, signal = trend, rules = V9) => {
    const s: Allocation = { day: '', count: 0, mean: null, fraction: 0.1, volumeRatio: ratio, correlated: false };
    assessOpportunity(s, signal, bars, [], rules);
    return s;
  };
  assert.equal(request(1).fraction, 0.1);
  assert.equal(request(0.99).rejection, 'trendFollowThrough');
  bars[93].close = 105;
  assert.equal(request(1).fraction, 0.1);
  bars[94].close = bars[99].close;
  assert.equal(request(1).fraction, 0);
  assert.equal(request(1, buy).fraction, 0.1);
});

test('V9 keeps individual, participation, daily and open exposure limits on all simultaneous orders', () => {
  const one = candidates();
  const position = size(one);
  assert.equal(position.sizeLimited, true);
  near(position.fraction * one.assets[0].cash, 300);
  const thin = candidates();
  const limited = size(thin, [], 0.01);
  near(limited.fraction * thin.assets[0].cash, 101.4);
  assert.equal(limited.liquidityLimited, true);
  const many = candidates(7);
  size(many);
  near(many.assets.reduce((n, a) => n + a.allocation!.fraction * a.cash, 0), 500);
  for (const invested of [1400, 1500, 1600]) {
    const a = candidates();
    const holding = a.assets[1];
    holding.position = { cost: 1000, quantity: 10, entry: 100, openedAt: start - day };
    holding.price = invested / 10;
    holding.cash -= 1000;
    a.assets[2].cash -= invested - 1000;
    const s = size(a);
    near(s.fraction * a.assets[0].cash, Math.max(0, 1500-invested));
    if (invested >= 1500) near(s.fraction, 0);
  }
});

test('V9 adaptive protection changes with closed trend strength and never loosens', () => {
  const p: PaperPosition = { plan: 'trend', entry: 100, quantity: 1, cost: 100, openedAt: start };
  const strong: Selection = { ...buy, regime: 'TRENDING_BULL', adx: 30 };
  assert.equal(adaptiveFloorHit(p, 114, buy, V9), false);
  assert.equal(p.trailingStop, undefined);
  assert.equal(adaptiveFloorHit(p, 120, strong, V9), false);
  near(Number(p.trailingStop), 105);
  assert.equal(adaptiveFloorHit(p, 111, { ...strong, adx: 29.99 }, V9), false);
  near(Number(p.trailingStop), 110);
  assert.equal(adaptiveFloorHit(p, 111, strong, V9), false);
  near(Number(p.trailingStop), 110);
  assert.equal(adaptiveFloorHit(p, 110, undefined, V9), true);
  assert.equal(adaptiveFloorHit({ ...p, plan: 'reversion' }, 100, buy, V9), false);
  const fixed = { ...p, trailingStop: undefined };
  adaptiveFloorHit(fixed, 120, strong, { ...V9, adaptive: false });
  near(fixed.trailingStop!, 100 + 20/3);
});

test('replay slippage changes both fill prices, never the quote, charges fees once and leaves unstressed prices alone', () => {
  near(executionPrice('BUY', 100, 100), 100);
  near(executionPrice('SELL', 100, 100, 1), 99);
  near(executionPrice('BUY', 100, 100, 1e6), 100.55);
  assert.throws(() => executionPrice('BUY', 100, 100, 0), /liquidity/);
  const a = initialAccount();
  a.systemState = 'PAPER';
  assert.throws(() => observe(a, ticks(start), start, () => {}, { ...policy, v8: V8 }), /V9/);
  const stressed = { ...policy, depth: 1 as const };
  observe(a, ticks(start), start, () => {}, stressed);
  const btc = a.assets[0], p = btc.position!;
  assert.equal(btc.price, 101.4);
  assert.ok(p.entry > btc.price);
  near(p.quantity * p.entry * 1.0015, p.cost);
  const next = ticks(start+FOUR_HOURS);
  next.BTCUSDT!.price = 90;
  observe(a, next, start+FOUR_HOURS, e => {
    if (e.action !== 'SELL') return;
    assert.equal(e.quote, 90);
    assert.ok(e.price! < 90);
    near(e.slippageUsdt!, (90 - e.price!) * e.quantity!);
    near(e.pnl!, e.price! * p.quantity * 0.9985 - p.cost);
  }, stressed);
  assert.equal(a.closed, 1);
});

test('V9 pending orders cancel on a halt through SQLite restart, and its armed stop survives a restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-v9-'));
  let now = start;
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const pending of [true, false]) {
    now = start;
    const make = () => new PaperEngine(join(dir, String(pending) + '.db'), async at => {
      if (at === start || pending) return ticks(at, !pending || at !== start);
      if (at === start + FOUR_HOURS) return { BTCUSDT: { at, price: 131.4 } };
      if (at === start + 2 * FOUR_HOURS) {
        const market = ticks(at);
        market.BTCUSDT!.price = 130;
        return market;
      }
      return { BTCUSDT: { at, price: 103 } };
    }, () => now);
    let engine = make();
    try {
      engine.control('resume');
      await engine.poll();
      if (pending) {
        assert.equal(engine.snapshot().comparison!.decisions[0].v9Allocation?.timing?.status, 'waiting');
      } else {
        now += FOUR_HOURS;
        await engine.poll();
        // A price-only quote records the peak, without assuming weak trend.
        const pos = engine.snapshot().comparison!.decisions[0].v9Position!;
        near(pos.highWater!, 131.4);
        assert.equal(pos.trailingStop, undefined);
        now += FOUR_HOURS;
        await engine.poll();
        near(engine.snapshot().comparison!.decisions[0].v9Position!.trailingStop!, 116.4);
        near(engine.snapshot().comparison!.decisions[0].fixedFloorPosition!.trailingStop!, 111.4);
      }
      engine.control('kill-switch');
      engine.close();
      engine = make();
      if (pending) engine.control('resume');
      now += FOUR_HOURS;
      await engine.poll();
      const trial = engine.snapshot().comparison!;
      if (pending) {
        assert.equal(trial.v9.positions, 0);
        assert.equal(trial.decisions[0].v9Allocation?.timing?.status, 'cancelled');
        near(trial.marks[0].v9, 10000);
        near(trial.marks[0].fixedFloor, 10000);
        assert.equal(trial.decisions[0].fixedFloorAllocation?.timing?.status, 'cancelled');
      } else {
        assert.equal(trial.v9.closed, 1);
        const exit = trial.recent.find(e => e.engine === 'v9' && e.action === 'SELL')!;
        assert.equal(exit.price, 103);
        near(exit.stopPrice!, 116.4);
        assert.equal(trial.decisions[0].v9Position, undefined);
      }
    } finally { engine.close(); }
  }
});
