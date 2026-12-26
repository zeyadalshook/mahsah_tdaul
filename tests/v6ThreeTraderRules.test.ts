import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  evaluateStatisticalSignalFilter,
  StatCandleInput,
} from '../shared/statisticalSignalFilter';
import {
  estimateScenarioProbabilities,
  evaluateProbabilitySizing,
} from '../shared/probabilitySizing';
import {
  checkHardStopLossHit,
  enforceStopLossNeverWorsens,
  createInitialCircuitBreakerState,
  recordRealizedPnlForCircuitBreaker,
  normalizeCircuitBreakerForClock,
  normalizeThreeTraderRulesConfig,
} from '../shared/lossCapCircuitBreaker';
import { TradingPlatformSqliteDb } from '../src/db/sqliteDb';
import { AutoTraderEngine } from '../src/lib/brain/autoTrader';
import type { BrainDecision } from '../src/lib/brain/decisionTypes';

function buildStrongTrendCandles(count = 50): StatCandleInput[] {
  const out: StatCandleInput[] = [];
  let price = 100;
  for (let i = 0; i < count; i++) {
    // Persistent clean bullish drift with rising impulse & elevated last volume
    const stepPct = i === count - 1 ? 0.022 : 0.008 + (i % 4 === 0 ? 0.003 : 0.001);
    const open = price;
    price = price * (1 + stepPct);
    const vol = i === count - 1 ? 3500 : 1000 + (i % 5) * 40;
    out.push({
      open,
      high: price * 1.002,
      low: open * 0.999,
      close: price,
      volume: vol,
    });
  }
  return out;
}

function buildChoppyWeakCandles(count = 50): StatCandleInput[] {
  const out: StatCandleInput[] = [];
  let price = 100;
  for (let i = 0; i < count; i++) {
    // Alternating noisy chop with weak declining final volume and negative last drop
    const dir = i % 2 === 0 ? 1 : -1;
    const mag = 0.012 + ((i * 7) % 5) * 0.001;
    const open = price;
    price = price * (1 + dir * mag);
    const vol = i === count - 1 ? 250 : 1200 + (i % 3) * 150;
    out.push({
      open,
      high: Math.max(open, price) * 1.005,
      low: Math.min(open, price) * 0.995,
      close: price,
      volume: vol,
    });
  }
  return out;
}

function makeLongDecision(coin = 'BTC', price = 100): BrainDecision {
  return {
    coin,
    timestamp: Date.now(),
    type: 'ENTER_LONG',
    confidence: 80,
    confluenceCount: 4,
    confluenceGroups: ['Trend', 'Momentum', 'Volume', 'Structure'],
    indicatorGroups: [],
    currentPrice: price,
    entryPrice: price,
    stopLossPrice: price * 0.97,
    takeProfit1Price: price * 1.045,
    takeProfit2Price: price * 1.06,
    riskRewardRatio: 2.0,
    reasoningAr: 'اختبار بوابة الطبقات الثلاث',
    factors: {
      signalScore: 70,
      mtfAlignmentPct: 80,
      fundamentalScore: 75,
      fearGreedValue: 55,
      fundingRatePct: 0.01,
      regime: 'bull',
      atrUsd: 2.0,
      distToSupportPct: 1.5,
      distToResistancePct: 4.5,
    },
    isActionable: true,
  };
}

describe('v6 Three-Trader Rules — 1) Jim Simons Statistical Signal Filter', () => {
  it('accepts strong persistent signal (>= 65) within 0..100 and provides numeric breakdown', () => {
    const res = evaluateStatisticalSignalFilter({
      candles: buildStrongTrendCandles(50),
      direction: 'ENTER_LONG',
      minConfidenceScore: 65,
    });
    assert.ok(res.statConfidenceScore >= 0 && res.statConfidenceScore <= 100);
    assert.equal(res.allowed, true, `Expected >= 65, got ${res.statConfidenceScore}: ${res.reasonAr}`);
    assert.ok(res.statConfidenceScore >= 65);
    assert.ok(res.breakdown.efficiencyRatio > 0.7);
    assert.ok(res.breakdown.volumeZScore > 1);
    assert.ok(res.breakdown.patternSampleSize >= 3);
  });

  it('rejects weak/noisy chop signal (< 65) and insufficient candle series', () => {
    const weak = evaluateStatisticalSignalFilter({
      candles: buildChoppyWeakCandles(50),
      direction: 'ENTER_LONG',
      minConfidenceScore: 65,
    });
    assert.ok(weak.statConfidenceScore >= 0 && weak.statConfidenceScore <= 100);
    assert.equal(weak.allowed, false, `Expected < 65, got ${weak.statConfidenceScore}`);
    assert.ok(weak.statConfidenceScore < 65);

    const shortData = evaluateStatisticalSignalFilter({
      candles: buildStrongTrendCandles(5),
      direction: 'ENTER_LONG',
      minConfidenceScore: 65,
    });
    assert.equal(shortData.allowed, false);
    assert.equal(shortData.statConfidenceScore, 0);
  });
});

describe('v6 Three-Trader Rules — 2) Ray Dalio Multi-Scenario Probability Sizing', () => {
  it('guarantees scenario probabilities sum strictly to 1.00 across all 4 regimes', () => {
    const regimes = ['TRENDING_BULL', 'TRENDING_BEAR', 'RANGING_CHOP', 'HIGH_VOL_CRASH', null] as const;
    for (const r of regimes) {
      const probs = estimateScenarioProbabilities(r, 60, 72);
      const sum = Number((probs.bull + probs.bear + probs.ranging + probs.volatile).toFixed(4));
      assert.equal(sum, 1.0, `Probabilities for ${String(r)} summed to ${sum}`);
      assert.ok(probs.bull >= 0 && probs.bear >= 0 && probs.ranging >= 0 && probs.volatile >= 0);
    }
  });

  it('rejects trade when EV <= 0 or high volatility dominates, and integrates with ATR + live correlation', () => {
    const badEv = evaluateProbabilitySizing({
      direction: 'ENTER_LONG',
      regime: 'TRENDING_BEAR',
      atrPercentile90d: 85,
      statConfidenceScore: 30,
      rewardToRisk: 1.5,
      baseRiskPct: 1.0,
    });
    assert.equal(badEv.allowed, false);
    assert.equal(badEv.allocationMultiplier, 0);
    assert.ok(badEv.expectedValueR <= 0 || badEv.downsideRiskProb >= 0.62);

    const crash = evaluateProbabilitySizing({
      direction: 'ENTER_LONG',
      regime: 'HIGH_VOL_CRASH',
      atrPercentile90d: 96,
      statConfidenceScore: 80,
      rewardToRisk: 2.0,
      baseRiskPct: 1.0,
    });
    assert.equal(crash.allowed, false);
    assert.equal(crash.allocationMultiplier, 0);

    // Bullish healthy trade sized down safely when ATR doubles
    const lowAtr = evaluateProbabilitySizing({
      direction: 'ENTER_LONG',
      regime: 'TRENDING_BULL',
      atrPercentile90d: 35,
      statConfidenceScore: 82,
      rewardToRisk: 2.2,
      baseRiskPct: 1.0,
      equity: 10000,
      entryPrice: 100,
      stopLossPrice: 97,
      atrPct: 2.0,
      maxLeverage: 1,
    });
    const highAtr = evaluateProbabilitySizing({
      direction: 'ENTER_LONG',
      regime: 'TRENDING_BULL',
      atrPercentile90d: 35,
      statConfidenceScore: 82,
      rewardToRisk: 2.2,
      baseRiskPct: 1.0,
      equity: 10000,
      entryPrice: 100,
      stopLossPrice: 97,
      atrPct: 6.0,
      maxLeverage: 1,
    });
    assert.equal(lowAtr.allowed, true);
    assert.equal(highAtr.allowed, true);
    assert.ok((highAtr.finalNotionalUsdt ?? 0) < (lowAtr.finalNotionalUsdt ?? 0));

    // Rejects correlated cluster breaching 3% via live Pearson series
    const corrBlocked = evaluateProbabilitySizing({
      direction: 'ENTER_LONG',
      regime: 'TRENDING_BULL',
      atrPercentile90d: 30,
      statConfidenceScore: 85,
      rewardToRisk: 2.5,
      baseRiskPct: 1.0,
      equity: 10000,
      entryPrice: 100,
      stopLossPrice: 97,
      atrPct: 2.0,
      maxLeverage: 1,
      openPositions: [{ symbol: 'BTC', riskPct: 2.6 }],
      candidateSymbol: 'ETH',
      maxClusterRiskPct: 3.0,
      returnSeries: {
        BTC: [0.01, -0.02, 0.03, -0.01, 0.02, 0.01, -0.02, 0.04],
        ETH: [0.011, -0.022, 0.031, -0.011, 0.021, 0.009, -0.019, 0.042],
      },
    });
    assert.equal(corrBlocked.allowed, false);
    assert.equal(corrBlocked.safetyCappedBy, 'correlation_cap');
  });
});

describe('v6 Three-Trader Rules — 3) Hard Stop-Loss & Loss-Cap Circuit Breaker (SQLite)', () => {
  it('enforces immediate Hard Stop-Loss hit and strictly forbids widening stop-loss', () => {
    // Hard Stop triggers
    assert.equal(checkHardStopLossHit('long', 95.0, 95.0).triggered, true);
    assert.equal(checkHardStopLossHit('long', 94.5, 95.0).triggered, true);
    assert.equal(checkHardStopLossHit('long', 95.5, 95.0).triggered, false);
    assert.equal(checkHardStopLossHit('short', 105.0, 105.0).triggered, true);
    assert.equal(checkHardStopLossHit('short', 104.5, 105.0).triggered, false);

    // Non-widening invariant
    const worsenLong = enforceStopLossNeverWorsens('long', 96, 94);
    assert.equal(worsenLong.allowed, false);
    assert.equal(worsenLong.effectiveStopLoss, 96);

    const tightenLong = enforceStopLossNeverWorsens('long', 96, 98);
    assert.equal(tightenLong.allowed, true);
    assert.equal(tightenLong.effectiveStopLoss, 98);

    const worsenShort = enforceStopLossNeverWorsens('short', 104, 106);
    assert.equal(worsenShort.allowed, false);
    assert.equal(worsenShort.effectiveStopLoss, 104);

    const tightenShort = enforceStopLossNeverWorsens('short', 104, 102);
    assert.equal(tightenShort.allowed, true);
    assert.equal(tightenShort.effectiveStopLoss, 102);
  });

  it('trips DAILY (-2%) and WEEKLY (-5%) pause and persists strictly across SQLite close/reopen', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v6_cb_test_'));
    const dbPath = path.join(tmpDir, 'cb_test.db');
    const day1 = new Date('2026-06-08T10:00:00.000Z'); // Monday UTC
    const day2 = new Date('2026-06-09T10:00:00.000Z'); // Tuesday UTC (same week)
    const nextWeek = new Date('2026-06-15T10:00:00.000Z'); // Next Monday UTC

    try {
      // Open DB 1: trip daily cap (-2.2%)
      let db = new TradingPlatformSqliteDb(dbPath);
      db.saveThreeTraderRulesConfig({
        simonsMinConfidenceScore: 65,
        dailyLossCapPct: 2.0,
        weeklyLossCapPct: 5.0,
      });
      // Establish starting UTC day/week base equity = 10,000 USDT
      db.getCircuitBreakerState('default', 10000, day1);
      const rec1 = db.recordCircuitBreakerPnl({
        pnlUsdt: -220, // -2.2% of 10,000
        equityUsdt: 9780,
        symbol: 'BTC',
        now: day1,
      });
      assert.equal(rec1.tripped, true);
      assert.equal(rec1.state.status, 'TRADING_PAUSED_DAILY_CAP');
      assert.equal(rec1.state.isPaused, true);
      db.close();

      // Reopen DB 2 (simulating server restart on SAME UTC day) -> MUST STAY PAUSED
      db = new TradingPlatformSqliteDb(dbPath);
      const reloadedSameDay = db.getCircuitBreakerState('default', 9780, new Date('2026-06-08T18:00:00.000Z'));
      assert.equal(reloadedSameDay.isPaused, true);
      assert.equal(reloadedSameDay.status, 'TRADING_PAUSED_DAILY_CAP');

      // Manual reset without confirmation/reason MUST FAIL
      const badReset = db.resetCircuitBreakerManually({ confirmed: false, reason: 'ok', now: day1 });
      assert.equal(badReset.ok, false);
      assert.equal(badReset.state.isPaused, true);

      // Next UTC day auto-clears daily pause, keeps weekly PnL (-2.2%)
      const onDay2 = db.getCircuitBreakerState('default', 9780, day2);
      assert.equal(onDay2.isPaused, false);
      assert.equal(onDay2.status, 'ACTIVE');
      assert.equal(onDay2.weeklyPnlPct, -2.2);

      // Another -3.0% loss (-300 USDT) pushes weekly PnL to -5.2% -> WEEKLY CAP PAUSE
      const rec2 = db.recordCircuitBreakerPnl({
        pnlUsdt: -300,
        equityUsdt: 9480,
        symbol: 'ETH',
        now: day2,
      });
      assert.equal(rec2.tripped, true);
      assert.equal(rec2.state.status, 'TRADING_PAUSED_WEEKLY_CAP');
      db.close();

      // Reopen on day 3 (same UTC week) -> WEEKLY pause MUST remain locked
      db = new TradingPlatformSqliteDb(dbPath);
      const day3SameWeek = db.getCircuitBreakerState('default', 9480, new Date('2026-06-10T10:00:00.000Z'));
      assert.equal(day3SameWeek.isPaused, true);
      assert.equal(day3SameWeek.status, 'TRADING_PAUSED_WEEKLY_CAP');

      // Next UTC week clears weekly cap automatically
      const rolledWeek = db.getCircuitBreakerState('default', 9480, nextWeek);
      assert.equal(rolledWeek.isPaused, false);
      assert.equal(rolledWeek.status, 'ACTIVE');
      assert.equal(rolledWeek.weeklyPnlPct, 0);

      // Audit log recorded all transitions
      const audit = db.getThreeTraderAuditEvents(20);
      assert.ok(audit.some((e) => e.type === 'DAILY_CAP_PAUSED'));
      assert.ok(audit.some((e) => e.type === 'WEEKLY_CAP_PAUSED'));
      assert.ok(audit.some((e) => e.type === 'UTC_ROLLOVER_RESET'));
      db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('pure circuit breaker normalization preserves active pause within same UTC period', () => {
    const cfg = normalizeThreeTraderRulesConfig({ dailyLossCapPct: 2, weeklyLossCapPct: 5 });
    const t0 = new Date('2026-06-08T08:00:00.000Z');
    const s0 = createInitialCircuitBreakerState(10000, t0);
    const { nextState } = recordRealizedPnlForCircuitBreaker(s0, cfg, {
      pnlUsdt: -250,
      equityUsdt: 9750,
      now: t0,
    });
    const laterSameDay = normalizeCircuitBreakerForClock(
      nextState,
      9750,
      new Date('2026-06-08T23:55:00.000Z')
    );
    assert.equal(laterSameDay.isPaused, true);
    assert.equal(laterSameDay.status, 'TRADING_PAUSED_DAILY_CAP');
  });
});

describe('v6 Three-Trader Rules — 4) AutoTraderEngine Sequential Middleware Integration', () => {
  it('blocks entry when paused by Circuit Breaker, weak Simons score, or approves healthy signal', () => {
    const engine = AutoTraderEngine.getInstance();
    const decision = makeLongDecision('BTC', 100);
    const pausedState = {
      ...createInitialCircuitBreakerState(10000),
      status: 'TRADING_PAUSED_DAILY_CAP' as const,
      isPaused: true,
      dailyPnlPct: -2.5,
      pausedReasonAr: 'توقف يومي تجريبي',
    };

    // 1) Circuit Breaker blocks first
    const cbRes = engine.evaluateConfluenceGate(decision, {
      netConfluenceScore: 55,
      liveDataCoveragePct: 96,
      enforceThreeTraderRules: true,
      circuitBreakerState: pausedState,
      statCandles: buildStrongTrendCandles(50),
    });
    assert.equal(cbRes.allowed, false);
    assert.equal(cbRes.threeTraderAudit?.circuitBreaker.allowed, false);

    // 2) Weak Simons score blocks next
    const weakRes = engine.evaluateConfluenceGate(decision, {
      netConfluenceScore: 55,
      liveDataCoveragePct: 96,
      enforceThreeTraderRules: true,
      circuitBreakerState: createInitialCircuitBreakerState(10000),
      statCandles: buildChoppyWeakCandles(50),
      simonsMinConfidenceScore: 65,
    });
    assert.equal(weakRes.allowed, false);
    assert.equal(weakRes.threeTraderAudit?.simonsFilter?.allowed, false);

    // 3) Healthy signal passes all 3 layers + existing v1-v5 gates
    const goodRes = engine.evaluateConfluenceGate(decision, {
      netConfluenceScore: 55,
      liveDataCoveragePct: 96,
      enforceThreeTraderRules: true,
      circuitBreakerState: createInitialCircuitBreakerState(10000),
      statCandles: buildStrongTrendCandles(50),
      simonsMinConfidenceScore: 65,
      marketRegime: {
        regime: 'TRENDING_BULL',
        adx14: 31,
        atrPercentile90d: 45,
        labelAr: 'صاعد',
        atrPct: 2.2,
      },
      enforceRegimeGate: true,
    });
    assert.equal(goodRes.allowed, true, `Expected allowed, got: ${goodRes.reasonAr}`);
    assert.equal(goodRes.threeTraderAudit?.circuitBreaker.allowed, true);
    assert.equal(goodRes.threeTraderAudit?.simonsFilter?.allowed, true);
    assert.equal(goodRes.threeTraderAudit?.dalioSizing?.allowed, true);
    assert.ok((goodRes.riskMultiplier ?? 0) > 0 && (goodRes.riskMultiplier ?? 0) <= 1);
  });
});
