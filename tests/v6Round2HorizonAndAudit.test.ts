import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  resolveReplayHorizon,
  runRandomHistoricalReplay,
  REPLAY_HORIZON_PRESETS,
} from '../server/services/randomReplayEngine';
import { runMultiCoinTruthAudit } from '../server/services/multiCoinAuditService';
import { simulateSpotOnlyStrategy } from '../shared/spotQuantStrategy';
import type { WfCandle } from '../server/services/walkForwardService';

function loadDaily(symbol: string): WfCandle[] {
  const raw = JSON.parse(fs.readFileSync(path.resolve(`data/${symbol}USDT.json`), 'utf8'));
  return (Array.isArray(raw) ? raw : []).map((c: any, i: number) => ({
    time: c.time ?? i,
    open: Number(c.open),
    high: Number(c.high),
    low: Number(c.low),
    close: Number(c.close),
    volume: Number(c.volume) || 0,
  }));
}

function makeTrendCandles(count: number, start = 100): WfCandle[] {
  const out: WfCandle[] = [];
  let price = start;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = open * 1.004;
    out.push({
      time: 1700000000 + i * 86400,
      open,
      high: close * 1.006,
      low: open * 0.995,
      close,
      volume: 1200,
    });
    price = close;
  }
  return out;
}

describe('v6 round 2 — replay horizon presets', () => {
  it('resolves short and swing presets without changing fee defaults', () => {
    assert.deepEqual(resolveReplayHorizon({ horizonPreset: 'short' }), {
      preset: 'short',
      minDays: 14,
      maxDays: 30,
    });
    assert.deepEqual(resolveReplayHorizon({ horizonPreset: 'swing' }), {
      preset: 'swing',
      minDays: 45,
      maxDays: 90,
    });
    assert.equal(REPLAY_HORIZON_PRESETS.swing.maxDays, 90);
  });

  it('runs short and swing presets independently and reports horizon metadata', () => {
    const candles = loadDaily('BTC');
    const shortRep = runRandomHistoricalReplay(candles, {
      symbol: 'BTC',
      timeframe: '1d',
      horizonPreset: 'short',
      seed: 2026,
    });
    const swingRep = runRandomHistoricalReplay(candles, {
      symbol: 'BTC',
      timeframe: '1d',
      horizonPreset: 'swing',
      seed: 2026,
    });

    assert.equal(shortRep.horizonPreset, 'short');
    assert.equal(shortRep.minDays, 14);
    assert.equal(shortRep.maxDays, 30);
    assert.equal(swingRep.horizonPreset, 'swing');
    assert.equal(swingRep.minDays, 45);
    assert.equal(swingRep.maxDays, 90);
    assert.equal(shortRep.feePctPerSide, 0.1);
    assert.equal(swingRep.slippagePct, 0.05);
    assert.ok(shortRep.verdict === 'PASS' || shortRep.verdict === 'FAIL');
    assert.ok(swingRep.verdict === 'PASS' || swingRep.verdict === 'FAIL');
    assert.notEqual(shortRep.periods[0]?.durationDays, swingRep.periods[0]?.durationDays);
  });
});

describe('v6 round 2 — strategy refinements remain conservative', () => {
  it('does not open shorts and keeps Spot 1x notional on a rising series', () => {
    const sim = simulateSpotOnlyStrategy(makeTrendCandles(220, 20000), {
      symbol: 'BTC',
      timeframe: '1d',
      feePctPerSide: 0.1,
      slippagePct: 0.05,
      initialCapitalUsdt: 10000,
    });
    for (const trade of sim.trades) {
      assert.ok(trade.units * trade.entryPrice <= 10000 * 1.0001);
      assert.ok(trade.entryIndex >= 1);
    }
  });

  it('keeps the Round 1 BTC daily short-window result honest and unchanged', () => {
    const report = runRandomHistoricalReplay(loadDaily('BTC'), {
      symbol: 'BTC',
      timeframe: '1d',
      horizonPreset: 'short',
      seed: 2026,
    });
    assert.equal(report.verdict, 'FAIL');
    assert.equal(report.avgReturnPct, -0.04);
    assert.equal(report.overallProfitFactor, 0.09);
    assert.equal(report.totalTrades, 8);
  });
});

describe('v6 round 2 — multi-coin truth-test audit', () => {
  it('returns BTC/ETH/SOL rows with replay, walk-forward, graduation, and Arabic verdicts', () => {
    const report = runMultiCoinTruthAudit(
      {
        BTC: { candles: loadDaily('BTC'), dataSource: 'fallback', timeframe: '1d' },
        ETH: { candles: loadDaily('ETH'), dataSource: 'fallback', timeframe: '1d' },
        SOL: { candles: loadDaily('SOL'), dataSource: 'fallback', timeframe: '1d' },
      },
      { seed: 2026 }
    );

    assert.deepEqual(report.symbols, ['BTC', 'ETH', 'SOL']);
    assert.equal(report.dryRun, true);
    assert.equal(report.spotOnly, true);
    assert.equal(report.rows.length, 3);
    for (const row of report.rows) {
      assert.ok(row.shortReplay.verdict === 'PASS' || row.shortReplay.verdict === 'FAIL');
      assert.ok(row.swingReplay.verdict === 'PASS' || row.swingReplay.verdict === 'FAIL');
      assert.equal(typeof row.walkForward.walkForwardEfficiencyPct, 'number');
      assert.equal(typeof row.walkForward.combinedOosReturnPct, 'number');
      assert.ok(row.maxDrawdownPct >= 0);
      assert.ok(row.graduation.status === 'LOCKED' || row.graduation.status === 'ELIGIBLE');
      assert.ok(row.verdictAr.length > 10);
    }
    const btc = report.rows.find((r) => r.symbol === 'BTC')!;
    assert.equal(btc.shortReplay.verdict, 'FAIL');
    assert.equal(btc.shortReplay.overallProfitFactor, 0.09);
  });

  it('exposes the multi-coin audit route and horizon selector in source', () => {
    const server = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    const ui = fs.readFileSync(path.resolve('src/components/suite/PerformanceAnalyticsTab.tsx'), 'utf8');
    assert.match(server, /\/api\/backtest\/multi-coin-audit/);
    assert.match(ui, /multi-coin-audit-card/);
    assert.match(ui, /سوينغ 45–90 يوماً/);
    assert.match(ui, /قصير 14–30 يوماً/);
  });
});
