import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFLUENCE_WEIGHTS,
  DEFAULT_MARKET_METRICS,
  MarketMetrics,
  scoreConfluenceIndicators,
  evaluateMasterConfluence,
  parseConfluencePayload,
  syncMetricsWithIfpAnalysis,
} from '../src/utils/masterConfluenceEngine';
import { analyzeIfpSignal } from '../src/utils/ifpEngine';

test('Master Confluence Engine: weights sum exactly to 1.00 across 14 indicators', () => {
  const keys = Object.keys(CONFLUENCE_WEIGHTS) as (keyof typeof CONFLUENCE_WEIGHTS)[];
  assert.equal(keys.length, 14);
  const sum = keys.reduce((acc, k) => acc + CONFLUENCE_WEIGHTS[k], 0);
  assert.ok(Math.abs(sum - 1.0) < 1e-9, `Expected weights sum to be 1.0, got ${sum}`);
});

test('Master Confluence Engine: normalizes all 14 indicators identically to Python reference formulas', () => {
  const m: MarketMetrics = {
    ifp_value: 1.08,
    ifp_sma90: 1.01,
    ifp_gap_change: 0.012,
    whale_ratio: 0.82,
    exchange_netflow_z: -1.1,
    ssr_oscillator: -0.8,
    mvrv_z: 1.5,
    nupl: 0.45,
    asopr: 1.02,
    sth_mvrv: 0.98,
    coinbase_premium: 0.05,
    etf_netflow_musd: 250,
    puell_multiple: 1.1,
    spot_cvd_trend: 0.6,
    futures_cvd_trend: -0.2,
    elr_z_score: -0.5,
    funding_rate: 0.01,
    liq_zone_bias: 1.0,
  };

  const scores = scoreConfluenceIndicators(m);
  assert.equal(scores.ifp, 100);
  assert.ok(Math.abs(scores.whale_ratio - 45) < 1e-6);
  assert.ok(Math.abs(scores.netflow - 55) < 1e-6);
  assert.ok(Math.abs(scores.ssr - 40) < 1e-6);
  assert.ok(Math.abs(scores.mvrv - 13.5) < 1e-6);
  assert.ok(Math.abs(scores.nupl - 0) < 1e-6);
  assert.ok(Math.abs(scores.asopr - 30) < 1e-6);
  assert.ok(Math.abs(scores.sth_mvrv - 28) < 1e-6);
  assert.ok(Math.abs(scores.cb_premium - 50) < 1e-6);
  assert.ok(Math.abs(scores.etf_flow - 83.333333) < 0.01);
  assert.ok(Math.abs(scores.puell - 21) < 1e-6);
  assert.ok(Math.abs(scores.cvd_divergence - 48) < 1e-6);
  assert.ok(Math.abs(scores.leverage_funding - -2.5) < 1e-6);
  assert.equal(scores.liquidation_bias, 100);

  const res = evaluateMasterConfluence(m);
  assert.equal(Math.round((res.buyPowerPct + res.sellPowerPct) * 100) / 100, 100);
  assert.ok(res.buyPowerPct >= 60 && res.buyPowerPct < 85);
  assert.equal(res.decisionTier, 'MODERATE_BUY');
  assert.equal(res.sectors.length, 4);
});

test('Master Confluence Engine: triggers STRONG BUY (>=75%) and STRONG SELL (<=25%) thresholds', () => {
  const extremeBull: MarketMetrics = {
    ifp_value: 1.25,
    ifp_sma90: 1.0,
    ifp_gap_change: 0.02,
    whale_ratio: 0.74,
    exchange_netflow_z: -1.8,
    ssr_oscillator: -1.8,
    mvrv_z: -0.4,
    nupl: 0.1,
    asopr: 1.06,
    sth_mvrv: 0.82,
    coinbase_premium: 0.12,
    etf_netflow_musd: 350,
    puell_multiple: 0.5,
    spot_cvd_trend: 0.95,
    futures_cvd_trend: -0.5,
    elr_z_score: -1.5,
    funding_rate: -0.01,
    liq_zone_bias: 1.0,
  };
  const bullRes = evaluateMasterConfluence(extremeBull);
  assert.ok(bullRes.buyPowerPct >= 75);
  assert.equal(bullRes.decisionTier, 'STRONG_BUY');

  const extremeBear: MarketMetrics = {
    ifp_value: 0.82,
    ifp_sma90: 1.05,
    ifp_gap_change: -0.03,
    whale_ratio: 0.95,
    exchange_netflow_z: 1.9,
    ssr_oscillator: 1.9,
    mvrv_z: 4.1,
    nupl: 0.82,
    asopr: 0.94,
    sth_mvrv: 1.32,
    coinbase_premium: -0.1,
    etf_netflow_musd: -320,
    puell_multiple: 2.8,
    spot_cvd_trend: -0.9,
    futures_cvd_trend: 0.8,
    elr_z_score: 1.9,
    funding_rate: 0.045,
    liq_zone_bias: -1.0,
  };
  const bearRes = evaluateMasterConfluence(extremeBear);
  assert.ok(bearRes.buyPowerPct <= 25);
  assert.equal(bearRes.decisionTier, 'STRONG_SELL');
});

test('Master Confluence Engine: emits critical warning when Futures push up against bearish IFP & Coinbase Premium', () => {
  const conflictMetrics: MarketMetrics = {
    ...DEFAULT_MARKET_METRICS,
    ifp_value: 0.93,
    ifp_sma90: 1.02,
    ifp_gap_change: -0.015,
    coinbase_premium: -0.05,
    spot_cvd_trend: -0.35,
    futures_cvd_trend: 0.72,
    elr_z_score: 1.35,
    funding_rate: 0.028,
  };

  const res = evaluateMasterConfluence(conflictMetrics);
  const leverageAlert = res.conflictAlerts.find((a) => a.id === 'leverage_driven_rally_risk');
  assert.ok(leverageAlert, 'Expected leverage_driven_rally_risk conflict alert');
  assert.equal(leverageAlert.severity, 'CRITICAL');
  assert.ok(leverageAlert.titleAr.includes('صعود مدفوع بالرافعة المالية'));
});

test('Master Confluence Engine: parses JSON/CSV payloads and syncs with IFP Engine output', () => {
  const csv = [
    'whale_ratio,mvrv_z,coinbase_premium,etf_netflow_musd',
    '0.79,0.9,0.07,320',
  ].join('\n');

  const parsedCsv = parseConfluencePayload(csv, DEFAULT_MARKET_METRICS);
  assert.equal(parsedCsv.whale_ratio, 0.79);
  assert.equal(parsedCsv.mvrv_z, 0.9);
  assert.equal(parsedCsv.coinbase_premium, 0.07);
  assert.equal(parsedCsv.etf_netflow_musd, 320);

  const kvCsv = [
    'metric,value',
    'whale_ratio,0.88',
    'funding_rate,0.022',
  ].join('\n');
  const parsedKv = parseConfluencePayload(kvCsv, DEFAULT_MARKET_METRICS);
  assert.equal(parsedKv.whale_ratio, 0.88);
  assert.equal(parsedKv.funding_rate, 0.022);

  // Sync with IFP Engine output
  const ifpRecords = Array.from({ length: 100 }, (_, i) => {
    const d = new Date(Date.UTC(2025, 0, 1) + i * 86400000);
    const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate()
    ).padStart(2, '0')}`;
    return {
      date: dateStr,
      spotDerivativesRatio: i < 95 ? 1.0 : 1.15 + (i - 95) * 0.05,
    };
  });
  const ifpAnalysis = analyzeIfpSignal(ifpRecords, { smaPeriod: 90 });
  const synced = syncMetricsWithIfpAnalysis(DEFAULT_MARKET_METRICS, ifpAnalysis);
  assert.equal(synced.ifp_value, ifpAnalysis.latest!.ifp);
  assert.equal(synced.ifp_sma90, ifpAnalysis.latest!.sma90);
});

test('Master Confluence Engine: generates bounded 24-hour sector sparklines and anchors custom hourly history', () => {
  const defaultRes = evaluateMasterConfluence(DEFAULT_MARKET_METRICS);
  assert.equal(defaultRes.sectors.length, 4);

  for (const sec of defaultRes.sectors) {
    assert.equal(sec.history24h.length, 24);
    assert.equal(sec.history24h[sec.history24h.length - 1], sec.score);
    for (const v of sec.history24h) {
      assert.ok(v >= -100 && v <= 100);
    }
    const expectedDelta = Math.round((sec.history24h[23] - sec.history24h[0]) * 10) / 10;
    assert.equal(sec.delta24h, expectedDelta);
  }

  const customSeries = Array.from({ length: 24 }, (_, i) => -20 + i * 2);
  const withCustomHist = evaluateMasterConfluence(DEFAULT_MARKET_METRICS, {
    sectorHistory24h: { exchange_flows: customSeries },
  });
  const exSector = withCustomHist.sectors.find((s) => s.id === 'exchange_flows')!;
  assert.equal(exSector.history24h.length, 24);
  assert.equal(exSector.history24h[0], -20);
  assert.equal(exSector.history24h[23], exSector.score);
});

