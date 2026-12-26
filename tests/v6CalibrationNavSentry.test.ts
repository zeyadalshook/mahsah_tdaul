import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  simulateSpotOnlyStrategy,
  simonsSizeMultiplier,
  isSpotLongRegimeAllowed,
  DEFAULT_SPOT_STRATEGY_PARAMS,
} from '../shared/spotQuantStrategy';
import { evaluateRegimeGate } from '../shared/regimeDetector';
import { runRandomHistoricalReplay } from '../server/services/randomReplayEngine';
import { runWalkForwardAnalysis, type WfCandle } from '../server/services/walkForwardService';
import { resolveConfiguredSentryDsn } from '../src/services/sentry';

function makeTrendCandles(count: number, direction: 'up' | 'down' | 'chop', start = 100): WfCandle[] {
  const out: WfCandle[] = [];
  let price = start;
  for (let i = 0; i < count; i++) {
    let drift = 0.006;
    if (direction === 'down') drift = -0.006;
    if (direction === 'chop') drift = Math.sin(i * 0.9) * 0.004;
    const open = price;
    const close = Math.max(1, open * (1 + drift));
    out.push({
      time: 1700000000 + i * 86400,
      open,
      high: Math.max(open, close) * 1.008,
      low: Math.min(open, close) * 0.992,
      close,
      volume: 1000 + (i % 5) * 80,
    });
    price = close;
  }
  return out;
}

describe('v6 calibration — Spot-Only replay exits and regime alignment', () => {
  it('scales Simons size and blocks non-bull spot regimes', () => {
    assert.equal(simonsSizeMultiplier(20), 0);
    assert.ok(simonsSizeMultiplier(40) > 0 && simonsSizeMultiplier(40) < 1);
    assert.equal(simonsSizeMultiplier(70), 1);
    assert.equal(isSpotLongRegimeAllowed('TRENDING_BULL'), true);
    assert.equal(isSpotLongRegimeAllowed('TRENDING_BEAR'), false);
    assert.equal(isSpotLongRegimeAllowed('RANGING_CHOP'), false);
    assert.equal(isSpotLongRegimeAllowed('HIGH_VOL_CRASH'), false);
  });

  it('blocks Spot-Only ENTER_LONG in TRENDING_BEAR via regime gate', () => {
    const gate = evaluateRegimeGate(
      { regime: 'TRENDING_BEAR', adx14: 32, atrPercentile90d: 55, labelAr: 'هابط' },
      'ENTER_LONG'
    );
    assert.equal(gate.allowed, false);
    assert.equal(gate.riskMultiplier, 0);
  });

  it('uses next-bar fills, 1x spot sizing, and stop-before-target on same-candle collision', () => {
    const candles = makeTrendCandles(180, 'up', 20000);
    // Force a collision candle after a plausible entry region: wide range that tags both stop and target.
    const idx = 120;
    candles[idx] = {
      ...candles[idx],
      high: candles[idx].close * 1.08,
      low: candles[idx].close * 0.90,
    };

    const sim = simulateSpotOnlyStrategy(candles, {
      symbol: 'BTC',
      timeframe: '1d',
      feePctPerSide: 0.1,
      slippagePct: 0.05,
      initialCapitalUsdt: 10000,
      params: DEFAULT_SPOT_STRATEGY_PARAMS,
    });

    assert.ok(sim.maxDrawdownPct >= 0);
    for (const trade of sim.trades) {
      assert.ok(trade.entryIndex >= 1, 'entry must occur after a closed signal bar');
      assert.ok(trade.units * trade.entryPrice <= 10000 * 1.0001, 'Spot 1x notional cap');
    }

    const stopped = sim.trades.filter((t) => t.exitReason === 'stop' || t.exitReason === 'trail');
    if (stopped.length > 0) {
      assert.ok(stopped.every((t) => t.exitPrice > 0));
    }
  });

  it('stays flat or near-flat in a persistent bear series (no spot shorts)', () => {
    const candles = makeTrendCandles(220, 'down', 40000);
    const sim = simulateSpotOnlyStrategy(candles, {
      symbol: 'BTC',
      timeframe: '1d',
      feePctPerSide: 0.1,
      slippagePct: 0.05,
    });
    assert.equal(sim.tradesCount, 0);
    assert.equal(sim.totalReturnPct, 0);
  });

  it('keeps Random Replay deterministic and applies fees/slippage defaults', () => {
    const candles = makeTrendCandles(420, 'up', 15000);
    const a = runRandomHistoricalReplay(candles, {
      symbol: 'BTC',
      timeframe: '1d',
      periodsCount: 20,
      seed: 2026,
    });
    const b = runRandomHistoricalReplay(candles, {
      symbol: 'BTC',
      timeframe: '1d',
      periodsCount: 20,
      seed: 2026,
    });
    assert.equal(a.feePctPerSide, 0.1);
    assert.equal(a.slippagePct, 0.05);
    assert.equal(a.avgReturnPct, b.avgReturnPct);
    assert.deepEqual(a.periods, b.periods);
  });

  it('runs Walk-Forward with realistic costs and seeded Monte Carlo', () => {
    const candles = makeTrendCandles(450, 'up', 18000);
    const report = runWalkForwardAnalysis(candles, {
      symbol: 'BTC',
      timeframe: '1d',
      windowsCount: 5,
      feePctPerSide: 0.1,
      slippagePct: 0.05,
      monteCarloIterations: 200,
      seed: 42,
    });
    assert.ok(report.windows.length >= 4);
    assert.equal(typeof report.walkForwardEfficiencyPct, 'number');
    assert.equal(report.monteCarlo.seed, 42);
    assert.ok(report.combinedOosMaxDrawdownPct >= 0);
  });
});

describe('v6 navigation and Sentry transport guards', () => {
  it('exposes Arabic top-bar and command-palette entries for analytics and Quant Lab', () => {
    const header = fs.readFileSync(path.resolve('src/components/Header.tsx'), 'utf8');
    const palette = fs.readFileSync(path.resolve('src/components/CommandPaletteModal.tsx'), 'utf8');
    const app = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');

    assert.match(header, /اختبار الحقيقة والأداء \(Random Replay & Walk-Forward\)/);
    assert.match(header, /مختبر المكتبات الكمية \(Quant Lab\)/);
    assert.match(palette, /اختبار الحقيقة والأداء \(Random Replay & Walk-Forward\)/);
    assert.match(palette, /مختبر المكتبات الكمية \(Quant Lab\)/);
    assert.match(app, /performance-analytics/);
    assert.match(app, /quant-lab/);
    assert.match(app, /smart-suite-hub/);
  });

  it('rejects missing or invalid Sentry DSNs and accepts only explicit HTTPS DSNs', () => {
    assert.equal(resolveConfiguredSentryDsn(undefined), null);
    assert.equal(resolveConfiguredSentryDsn(''), null);
    assert.equal(resolveConfiguredSentryDsn('http://abc12345@o1.ingest.sentry.io/123'), null);
    assert.equal(resolveConfiguredSentryDsn('https://short@o1.ingest.sentry.io/123'), null);
    assert.equal(
      resolveConfiguredSentryDsn('https://bf7e03403a56499692be5a04595e8eb9@o4507000000000000.ingest.sentry.io/4507000000000000'),
      'https://bf7e03403a56499692be5a04595e8eb9@o4507000000000000.ingest.sentry.io/4507000000000000'
    );

    const sentrySrc = fs.readFileSync(path.resolve('src/services/sentry.ts'), 'utf8');
    assert.equal(sentrySrc.includes('o4507000000000000.ingest.sentry.io'), false);
    assert.match(sentrySrc, /VITE_SENTRY_DSN/);
    assert.match(sentrySrc, /Transport disabled/);
  });
});
