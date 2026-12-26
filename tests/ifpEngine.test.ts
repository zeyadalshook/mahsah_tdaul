import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateIfpSeries,
  analyzeIfpSignal,
  applyIfpConfirmationFilter,
  parseIfpCsv,
  buildSampleIfpCsv,
  IfpRawInputRecord,
} from '../src/utils/ifpEngine';
import { evaluateUnifiedDecisionPipeline } from '../src/utils/unifiedDecisionPipeline';
import { runCompleteTechnicalAnalysis } from '../src/utils/technicalIndicators';
import { CoinDetail, OHLCV } from '../src/types/crypto';

function makeDailyRecords(values: number[], startDateMs = Date.UTC(2025, 0, 1)): IfpRawInputRecord[] {
  return values.map((val, idx) => {
    const d = new Date(startDateMs + idx * 86400000);
    const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate()
    ).padStart(2, '0')}`;
    return {
      date: dateStr,
      spotDerivativesRatio: val,
      derivativesInflow: Math.round(val * 10000),
      derivativesOutflow: 10000,
    };
  });
}

test('IFP Engine: calculates exact 90-day Simple Moving Average (IFP_SMA_90) and null prior to day 90', () => {
  const values = Array.from({ length: 100 }, (_, i) => (i < 90 ? 1.0 : 2.0));
  const records = makeDailyRecords(values);
  const series = calculateIfpSeries(records, { smaPeriod: 90, smoothEmaPeriod: 1 });

  assert.equal(series.length, 100);
  assert.equal(series[0].sma90, null);
  assert.equal(series[88].sma90, null);
  assert.equal(series[89].sma90, 1.0);
  assert.equal(series[89].spread, 0);

  // At index 90, window has 89 ones and 1 two => average = 91 / 90 = 1.0111
  assert.ok(series[90].sma90 !== null);
  assert.ok(Math.abs(series[90].sma90 - 91 / 90) < 0.001);
  assert.ok(series[90].spread !== null && series[90].spread > 0.9);
});

test('IFP Engine: detects Bullish Signal when IFP > SMA_90 with widening positive divergence', () => {
  const values = [
    ...Array.from({ length: 95 }, () => 1.0),
    1.05,
    1.12,
    1.21,
    1.33,
    1.48,
  ];
  const result = analyzeIfpSignal(makeDailyRecords(values), { smaPeriod: 90 });

  assert.equal(result.signal, 'BULLISH');
  assert.equal(result.gapState, 'WIDENING_UP');
  assert.equal(result.isDiverging, true);
  assert.ok(result.latest && result.latest.sma90 !== null && result.latest.ifp > result.latest.sma90);
});

test('IFP Engine: detects Bearish Signal when IFP < SMA_90 with widening negative divergence', () => {
  const values = [
    ...Array.from({ length: 95 }, () => 1.5),
    1.42,
    1.34,
    1.24,
    1.12,
    0.98,
  ];
  const result = analyzeIfpSignal(makeDailyRecords(values), { smaPeriod: 90 });

  assert.equal(result.signal, 'BEARISH');
  assert.equal(result.gapState, 'WIDENING_DOWN');
  assert.equal(result.isDiverging, true);
  assert.ok(result.latest && result.latest.sma90 !== null && result.latest.ifp < result.latest.sma90);
});

test('IFP Engine: detects Golden Crossover and Bearish Crossunder', () => {
  const crossUpValues = [
    ...Array.from({ length: 95 }, () => 1.2),
    0.9,
    0.9,
    0.9,
    0.9,
    1.6, // sharp jump above SMA90
  ];
  const seriesUp = calculateIfpSeries(makeDailyRecords(crossUpValues), {
    smaPeriod: 90,
    smoothEmaPeriod: 1,
  });
  const resUp = analyzeIfpSignal(seriesUp, { smaPeriod: 90 });
  assert.equal(resUp.signal, 'CROSSOVER_BULLISH');
  assert.equal(resUp.crossoverDetected, 'BULLISH');

  const crossDownValues = [
    ...Array.from({ length: 95 }, () => 1.0),
    1.3,
    1.3,
    1.3,
    1.3,
    0.7, // sharp drop below SMA90
  ];
  const seriesDown = calculateIfpSeries(makeDailyRecords(crossDownValues), {
    smaPeriod: 90,
    smoothEmaPeriod: 1,
  });
  const resDown = analyzeIfpSignal(seriesDown, { smaPeriod: 90 });
  assert.equal(resDown.signal, 'CROSSUNDER_BEARISH');
  assert.equal(resDown.crossoverDetected, 'BEARISH');
});

test('IFP Engine: detects Trend Reversal Alert on sharp convergence (gap contraction)', () => {
  const values = [
    ...Array.from({ length: 92 }, () => 1.0),
    1.45,
    1.45,
    1.45,
    1.38,
    1.26,
    1.15,
    1.08, // still slightly above SMA90 (~1.03), but shrinking rapidly toward SMA90
  ];
  const series = calculateIfpSeries(makeDailyRecords(values), {
    smaPeriod: 90,
    smoothEmaPeriod: 1,
  });
  const res = analyzeIfpSignal(series, { smaPeriod: 90 });

  assert.equal(res.signal, 'REVERSAL_ALERT_BEARISH');
  assert.equal(res.gapState, 'CONVERGING');
  assert.equal(res.isConverging, true);
});

test('IFP CSV Parser: parses CryptoQuant/Glassnode style CSV and sample template', () => {
  const sampleCsv = buildSampleIfpCsv(120);
  const parsed = parseIfpCsv(sampleCsv);
  assert.equal(parsed.length, 120);
  assert.ok(parsed[0].derivativesInflow && parsed[0].derivativesInflow > 0);
  assert.ok(parsed[0].derivativesOutflow && parsed[0].derivativesOutflow > 0);

  const analysis = analyzeIfpSignal(parsed, { smaPeriod: 90 });
  assert.equal(analysis.validSmaCount, 31); // 120 - 90 + 1
});

test('IFP Confirmation Filter: confirms aligned trades, contradicts opposite trades, and stays passive without price setup', () => {
  const bullishRecords = makeDailyRecords([
    ...Array.from({ length: 95 }, () => 1.0),
    1.1,
    1.2,
    1.3,
    1.4,
    1.5,
  ]);
  const bullishIfp = analyzeIfpSignal(bullishRecords, { smaPeriod: 90 });

  const confirmLong = applyIfpConfirmationFilter(bullishIfp, 'LONG');
  assert.equal(confirmLong.status, 'CONFIRMED');
  assert.ok(confirmLong.confidenceAdjustment > 0);

  const contradictShort = applyIfpConfirmationFilter(bullishIfp, 'SHORT');
  assert.equal(contradictShort.status, 'CONTRADICTED');
  assert.ok(contradictShort.confidenceAdjustment < 0);

  const passiveCheck = applyIfpConfirmationFilter(bullishIfp, null);
  assert.equal(passiveCheck.status, 'NEUTRAL');
  assert.equal(passiveCheck.confidenceAdjustment, 0);

  // Verify UnifiedDecisionPipeline keeps IFP strictly as confirmation filter (never standalone trigger)
  const flatKlines: OHLCV[] = Array.from({ length: 60 }, (_, idx) => ({
    time: 1700000000 + idx * 86400,
    open: 100,
    high: 100.5,
    low: 99.5,
    close: 100,
    volume: 100000,
  }));
  const flatAnalysis = runCompleteTechnicalAnalysis(flatKlines, 100, 50, 0, 0);
  const dummyCoin: CoinDetail = {
    id: 'bitcoin',
    symbol: 'BTC',
    name: 'Bitcoin',
    image: '',
    current_price: 100,
    market_cap: 1e12,
    market_cap_rank: 1,
    fully_diluted_valuation: 1e12,
    total_volume: 1e10,
    high_24h: 100.5,
    low_24h: 99.5,
    price_change_24h: 0,
    price_change_percentage_24h: 0,
    circulating_supply: 19e6,
    total_supply: 21e6,
    max_supply: 21e6,
    ath: 120,
    ath_change_percentage: -16,
    ath_date: '2025-01-01',
    atl: 10,
    atl_change_percentage: 900,
    atl_date: '2020-01-01',
    last_updated: new Date().toISOString(),
  };

  const pipelineRes = evaluateUnifiedDecisionPipeline({
    coin: dummyCoin,
    analysis: flatAnalysis,
    klines: flatKlines,
    ifpAnalysis: bullishIfp,
  });

  assert.equal(pipelineRes.finalDecision, 'DO_NOT_ENTER');
  assert.ok(pipelineRes.ifpConfirmation);
});
