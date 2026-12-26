import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  detectMarketRegime,
  evaluateRegimeGate,
  RegimeCandle,
} from '../shared/regimeDetector';
import {
  calculateAtrVolatilitySizedPosition,
  evaluateCorrelationExposureCap,
  computePearsonCorrelation,
} from '../shared/portfolioRisk';
import {
  TradingPlatformSqliteDb,
  evaluateStrategyGraduation,
  GraduationTradeRecord,
} from '../src/db/sqliteDb';
import {
  runWalkForwardAnalysis,
  runMonteCarloSimulation,
  WfCandle,
} from '../server/services/walkForwardService';
import {
  generateFreqtradeStrategyBundle,
  parseFreqtradeBacktestJson,
} from '../server/services/freqtradeBridge';
import { CvdAggregator } from '../server/services/cvdStreamService';

function makeTrendingCandles(
  count: number,
  direction: 'up' | 'down',
  startPrice = 100
): RegimeCandle[] {
  const out: RegimeCandle[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const step = direction === 'up' ? 0.008 : -0.008;
    const open = price;
    const close = price * (1 + step);
    const high = Math.max(open, close) * 1.004;
    const low = Math.min(open, close) * 0.996;
    out.push({ time: 1700000000 + i * 14400, open, high, low, close, volume: 1000 });
    price = close;
  }
  return out;
}

function makeRangingCandles(count: number, basePrice = 100): RegimeCandle[] {
  const out: RegimeCandle[] = [];
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.9) * 0.6;
    const open = basePrice + wave;
    const close = basePrice + Math.sin((i + 1) * 0.9) * 0.6;
    const high = Math.max(open, close) + 0.35;
    const low = Math.min(open, close) - 0.35;
    out.push({ time: 1700000000 + i * 14400, open, high, low, close, volume: 500 });
  }
  return out;
}

function makeCrashVolatilityCandles(count: number, basePrice = 100): RegimeCandle[] {
  const out: RegimeCandle[] = makeRangingCandles(count - 10, basePrice);
  let price = out[out.length - 1].close;
  for (let i = 0; i < 10; i++) {
    const open = price;
    const close = price * (i % 2 === 0 ? 0.88 : 0.91);
    const high = open * 1.06;
    const low = close * 0.86;
    out.push({
      time: 1700000000 + (count - 10 + i) * 14400,
      open,
      high,
      low,
      close,
      volume: 10000,
    });
    price = close;
  }
  return out;
}

function makeWfCandles(count = 420): WfCandle[] {
  const out: WfCandle[] = [];
  let price = 30000;
  for (let i = 0; i < count; i++) {
    const cycle = Math.sin(i / 14) * 0.014 + Math.cos(i / 37) * 0.008 + 0.0008;
    const open = price;
    const close = Math.max(100, open * (1 + cycle));
    const high = Math.max(open, close) * 1.008;
    const low = Math.min(open, close) * 0.992;
    out.push({
      time: 1700000000 + i * 14400,
      open,
      high,
      low,
      close,
      volume: 1500 + (i % 10) * 100,
    });
    price = close;
  }
  return out;
}

describe('v4 Quant Upgrade — 1) Market Regime Detector', () => {
  it('classifies TRENDING_BULL and TRENDING_BEAR with clear ADX and EMA alignment', () => {
    const bull = detectMarketRegime(makeTrendingCandles(220, 'up'), {
      symbol: 'BTC',
      timeframe: '4h',
    });
    assert.equal(bull.regime, 'TRENDING_BULL');
    assert.equal(bull.emaAlignment, 'BULLISH');
    assert.equal(bull.allowTrendAutoEntry, true);
    assert.equal(bull.riskMultiplier, 1);

    const bear = detectMarketRegime(makeTrendingCandles(220, 'down', 50000), {
      symbol: 'BTC',
      timeframe: '4h',
    });
    assert.equal(bear.regime, 'TRENDING_BEAR');
    assert.equal(bear.emaAlignment, 'BEARISH');
    assert.equal(bear.allowTrendAutoEntry, true);
  });

  it('classifies RANGING_CHOP and blocks auto trend entry', () => {
    const chop = detectMarketRegime(makeRangingCandles(220, 100), {
      symbol: 'ETH',
      timeframe: '4h',
    });
    assert.equal(chop.regime, 'RANGING_CHOP');
    assert.equal(chop.allowTrendAutoEntry, false);

    const gate = evaluateRegimeGate(chop, 'ENTER_LONG');
    assert.equal(gate.allowed, false);
    assert.equal(gate.riskMultiplier, 0);
  });

  it('classifies HIGH_VOL_CRASH and halves position risk multiplier', () => {
    const crash = detectMarketRegime(makeCrashVolatilityCandles(220, 100), {
      symbol: 'SOL',
      timeframe: '4h',
    });
    assert.equal(crash.regime, 'HIGH_VOL_CRASH');
    assert.ok(crash.atrPercentile90d >= 90);
    assert.equal(crash.riskMultiplier, 0.5);

    const gate = evaluateRegimeGate(crash, 'ENTER_LONG');
    assert.equal(gate.allowed, true);
    assert.equal(gate.riskMultiplier, 0.5);
  });
});

describe('v4 Quant Upgrade — 2) Portfolio Risk (ATR Sizing & Correlation Cap)', () => {
  it('halves notional size when ATR% doubles to maintain constant dollar risk', () => {
    const lowVol = calculateAtrVolatilitySizedPosition({
      equity: 10000,
      baseRiskPct: 1.0,
      entryPrice: 100,
      stopLossPrice: 95,
      atrPct: 2.0,
      targetAtrPct: 2.0,
      maxLeverage: 5,
    });
    const highVol = calculateAtrVolatilitySizedPosition({
      equity: 10000,
      baseRiskPct: 1.0,
      entryPrice: 100,
      stopLossPrice: 95,
      atrPct: 4.0,
      targetAtrPct: 2.0,
      maxLeverage: 5,
    });

    assert.equal(lowVol.notionalUsdt, 2000);
    assert.equal(highVol.notionalUsdt, 1000);
    assert.equal(highVol.volatilityScaleFactor, 0.5);
    assert.ok(highVol.units < lowVol.units);
  });

  it('treats >0.80 correlated positions (BTC, ETH, SOL) as one risk cluster capped at 3%', () => {
    const series = {
      BTC: [0.01, -0.02, 0.03, 0.015, -0.01, 0.025, -0.005, 0.02],
      ETH: [0.012, -0.022, 0.033, 0.017, -0.011, 0.028, -0.006, 0.021],
      SOL: [0.015, -0.028, 0.04, 0.021, -0.014, 0.035, -0.008, 0.026],
    };
    assert.ok(computePearsonCorrelation(series.BTC, series.ETH) > 0.8);

    const blocked = evaluateCorrelationExposureCap({
      openPositions: [
        { symbol: 'BTC', riskPct: 1.2 },
        { symbol: 'ETH', riskPct: 1.2 },
      ],
      candidateSymbol: 'SOL',
      candidateRiskPct: 1.0,
      maxClusterRiskPct: 3.0,
      returnSeries: series,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.clusterRiskBeforePct, 2.4);
    assert.equal(blocked.clusterRiskAfterPct, 3.4);
    assert.ok(blocked.clusterMembers.includes('BTC'));
    assert.ok(blocked.clusterMembers.includes('ETH'));

    const allowed = evaluateCorrelationExposureCap({
      openPositions: [{ symbol: 'BTC', riskPct: 1.0 }],
      candidateSymbol: 'ETH',
      candidateRiskPct: 1.0,
      maxClusterRiskPct: 3.0,
      returnSeries: series,
    });
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.clusterRiskAfterPct, 2.0);
  });
});

describe('v4 Quant Upgrade — 3) Paper-to-Live Graduation Gate (SQLite)', () => {
  it('locks at 49 trades, low profit factor, or >10% drawdown, and unlocks when all 4 strict criteria pass', () => {
    const buildTrades = (count: number, winAmt: number, lossAmt: number): GraduationTradeRecord[] =>
      Array.from({ length: count }, (_, i) => ({
        realizedPnlUsdt: i % 2 === 0 ? winAmt : -lossAmt,
        feeUsdt: 0,
        signalPrice: 100,
        fillPrice: i % 2 === 0 ? 100.1 : 99.9,
      }));

    // 49 trades -> LOCKED
    const locked49 = evaluateStrategyGraduation('strat_49', buildTrades(49, 100, 50));
    assert.equal(locked49.eligible, false);
    assert.equal(locked49.status, 'LOCKED');
    assert.ok(locked49.missingConditionsAr.length >= 1);

    // 50 trades, PF = 1.35 (< 1.40) -> LOCKED
    const lockedLowPf = evaluateStrategyGraduation('strat_pf', buildTrades(50, 135, 100));
    assert.equal(lockedLowPf.eligible, false);
    assert.equal(lockedLowPf.profitFactor, 1.35);

    // 50 trades, DD > 10% -> LOCKED
    const bigLossTrades: GraduationTradeRecord[] = [
      { realizedPnlUsdt: -1200, signalPrice: 100, fillPrice: 100 },
      ...buildTrades(49, 120, 40),
    ];
    const lockedDd = evaluateStrategyGraduation('strat_dd', bigLossTrades, {
      initialCapitalUsdt: 10000,
    });
    assert.equal(lockedDd.eligible, false);
    assert.ok(lockedDd.maxDrawdownPct > 10);

    // 50 trades, PF >= 1.40, Max DD <= 10%, Expectancy > 0 -> ELIGIBLE
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-grad-test-'));
    const dbPath = path.join(tmpDir, 'test.db');
    let db: TradingPlatformSqliteDb | null = null;
    try {
      db = new TradingPlatformSqliteDb(dbPath);
      const saved = db.evaluateAndPersistStrategyGraduation(
        'strat_ok',
        buildTrades(50, 150, 80),
        { initialCapitalUsdt: 10000 }
      );
      assert.equal(saved.eligible, true);
      assert.equal(saved.status, 'ELIGIBLE');
      assert.equal(saved.closedTrades, 50);
      assert.ok(saved.profitFactor >= 1.4);
      assert.ok(saved.maxDrawdownPct <= 10);
      assert.ok(saved.expectancyNetUsdt > 0);
      assert.ok(saved.executionSlippageDriftPct > 0);

      const loaded = db.getStrategyGraduation('strat_ok');
      assert.ok(loaded);
      assert.equal(loaded.eligible, true);
      assert.equal(loaded.executionSlippageDriftPct, saved.executionSlippageDriftPct);
    } finally {
      db?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('v4 Quant Upgrade — 4) Walk-Forward Out-of-Sample & Seeded Monte Carlo', () => {
  it('runs 4-6 sequential IS/OOS windows and computes WFE % and deterministic 1,000-run Monte Carlo', () => {
    const candles = makeWfCandles(450);
    const report = runWalkForwardAnalysis(candles, {
      symbol: 'BTC',
      timeframe: '4h',
      windowsCount: 5,
      monteCarloIterations: 1000,
      seed: 1337,
    });

    assert.ok(report.windows.length >= 4 && report.windows.length <= 6);
    assert.equal(typeof report.walkForwardEfficiencyPct, 'number');
    assert.equal(typeof report.isOverfitted, 'boolean');
    assert.equal(report.monteCarlo.iterations, 1000);
    assert.equal(report.monteCarlo.seed, 1337);

    // Determinism check with identical seed
    const mcA = runMonteCarloSimulation([2.1, -1.2, 3.0, -0.8, 1.5, -2.0, 2.8, 0.9], {
      iterations: 1000,
      seed: 2026,
    });
    const mcB = runMonteCarloSimulation([2.1, -1.2, 3.0, -0.8, 1.5, -2.0, 2.8, 0.9], {
      iterations: 1000,
      seed: 2026,
    });
    assert.deepEqual(mcA, mcB);
    assert.ok(mcA.p95MaxDrawdownPct >= 0);
    assert.ok(mcA.probabilityOfLossPct >= 0 && mcA.probabilityOfLossPct <= 100);
  });
});

describe('v4 Quant Upgrade — 5) FreqAI Meta-Labeling Generator', () => {
  it('generates ConfluenceFreqAIStrategy.py and config_freqai.json with dry_run strictly true', () => {
    const lgb = generateFreqtradeStrategyBundle({
      mode: 'freqai',
      freqaiModel: 'LightGBMRegressor',
      liveRetrainHours: 12,
      minProbThreshold: 0.62,
      exchange: 'okx',
    });
    assert.equal(lgb.strategyFileName, 'ConfluenceFreqAIStrategy.py');
    assert.equal(lgb.configFileName, 'config_freqai.json');
    assert.ok(lgb.strategyPythonCode.includes('feature_engineering_expand_all'));
    assert.ok(lgb.strategyPythonCode.includes('set_freqai_targets'));
    assert.ok(lgb.strategyPythonCode.includes('meta_win_prob'));
    assert.equal(lgb.configJsonObject.dry_run, true);
    assert.equal(lgb.configJsonObject.freqaimodel, 'LightGBMRegressor');
    const freqaiCfg = lgb.configJsonObject.freqai as Record<string, unknown>;
    assert.equal(freqaiCfg.live_retrain_hours, 12);

    const xgb = generateFreqtradeStrategyBundle({
      mode: 'freqai',
      freqaiModel: 'XGBoostRegressor',
      liveRetrainHours: 24,
    });
    assert.equal(xgb.configJsonObject.freqaimodel, 'XGBoostRegressor');
    assert.equal(xgb.configJsonObject.dry_run, true);
  });

  it('extracts normalized featureImportance from FreqAI backtest JSON', () => {
    const parsed = parseFreqtradeBacktestJson({
      strategy: {
        ConfluenceFreqAIStrategy: {
          trades: [
            {
              open_date: '2026-01-01T00:00:00Z',
              close_date: '2026-01-01T04:00:00Z',
              profit_abs: 25,
              profit_ratio: 0.025,
              trade_duration: 240,
            },
          ],
          feature_importance: {
            confluence_score: 40,
            adx_14: 30,
            rsi_14: 20,
            atr_pct: 10,
          },
        },
      },
    });
    assert.ok(parsed.featureImportance && parsed.featureImportance.length === 4);
    assert.equal(parsed.featureImportance[0].feature, 'confluence_score');
    assert.equal(parsed.featureImportance[0].importancePct, 40);
  });
});

describe('v4 Quant Upgrade — 6) Live Spot vs Futures CVD Stream Aggregator', () => {
  it('detects SPOT_BACKED_BULL when Spot CVD outpaces Futures CVD with positive buying', () => {
    const agg = new CvdAggregator('BTC');
    agg.ingestTrade({ market: 'spot', price: 65000, quantity: 2, isBuyerMaker: false, timestamp: 1000 });
    agg.ingestTrade({ market: 'spot', price: 65150, quantity: 2, isBuyerMaker: false, timestamp: 3000 });
    agg.ingestTrade({ market: 'futures', price: 65150, quantity: 0.8, isBuyerMaker: false, timestamp: 3500 });

    const snap = agg.getSnapshot({ spotWsConnected: true, futuresWsConnected: true });
    assert.equal(snap.isLive, true);
    assert.equal(snap.signal, 'SPOT_BACKED_BULL');
    assert.ok(snap.spotCvdUsd > snap.futuresCvdUsd);
    assert.ok(snap.cvdSpreadUsd > 0);
  });

  it('detects LEVERAGE_TRAP when Futures buys aggressively while Spot sells off on rising price', () => {
    const agg = new CvdAggregator('ETH');
    agg.ingestTrade({ market: 'spot', price: 3400, quantity: 10, isBuyerMaker: true, timestamp: 1000 });
    agg.ingestTrade({ market: 'futures', price: 3425, quantity: 20, isBuyerMaker: false, timestamp: 3000 });
    agg.ingestTrade({ market: 'spot', price: 3430, quantity: 12, isBuyerMaker: true, timestamp: 5000 });

    const snap = agg.getSnapshot({ spotWsConnected: true, futuresWsConnected: true });
    assert.equal(snap.signal, 'LEVERAGE_TRAP');
    assert.ok(snap.futuresCvdUsd > 0);
    assert.ok(snap.spotCvdUsd < 0);
    assert.ok(snap.cvdSpreadUsd < 0);
  });
});
