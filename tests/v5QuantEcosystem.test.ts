import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  FREE_LIVE_CONFLUENCE_WEIGHTS,
  CONFLUENCE_WEIGHTS,
  DEFAULT_MARKET_METRICS,
  evaluateMasterConfluence,
  IndicatorMetaMap,
} from '../src/utils/masterConfluenceEngine';
import { runRandomHistoricalReplay } from '../server/services/randomReplayEngine';
import {
  computePearsonCorrelation,
  evaluateCorrelationExposureCap,
} from '../shared/portfolioRisk';
import {
  validateOpenBbApiUrl,
  fetchOpenBbMacroBrief,
  computeQuantStatsMetrics,
  computeRiskParityWeights,
  generateQuantEcosystemExport,
} from '../server/services/quantEcosystemService';
import {
  validateOllamaBaseUrl,
  buildDeterministicResearchBrief,
  generateResearchBrief,
} from '../server/services/researchAgentsService';
import type { WfCandle } from '../server/services/walkForwardService';

function makeMultiRegimeCandles(count = 720): WfCandle[] {
  const out: WfCandle[] = [];
  let price = 40000;
  for (let i = 0; i < count; i++) {
    let drift = 0.004;
    if (i > 180 && i <= 360) drift = -0.0038;
    else if (i > 360 && i <= 540) drift = Math.sin(i * 0.8) * 0.002;
    else if (i > 540 && i <= 600) drift = (i % 2 === 0 ? -0.045 : 0.025);
    const open = price;
    const close = Math.max(1000, open * (1 + drift + Math.sin(i / 11) * 0.006));
    const spread = i > 540 && i <= 600 ? 0.04 : 0.009;
    const high = Math.max(open, close) * (1 + spread);
    const low = Math.min(open, close) * (1 - spread);
    out.push({ time: 1700000000 + i * 14400, open, high, low, close, volume: 1000 + (i % 7) * 150 });
    price = close;
  }
  return out;
}

describe('v5 — 1) Free-Live Spot Mode Coverage (≥ 80% without paid keys)', () => {
  it('sums FREE_LIVE_CONFLUENCE_WEIGHTS strictly to 1.00 and preserves classic weights', () => {
    const freeSum = Object.values(FREE_LIVE_CONFLUENCE_WEIGHTS).reduce((s, w) => s + w, 0);
    const classicSum = Object.values(CONFLUENCE_WEIGHTS).reduce((s, w) => s + w, 0);
    assert.ok(Math.abs(freeSum - 1.0) < 1e-9, `freeSum=${freeSum}`);
    assert.ok(Math.abs(classicSum - 1.0) < 1e-9, `classicSum=${classicSum}`);
  });

  it('achieves >= 90% liveDataCoveragePct using only free public feeds (no CryptoQuant/Glassnode)', () => {
    const now = new Date().toISOString();
    const freeLiveMeta: IndicatorMetaMap = {
      ifp: { status: 'live', sourceName: 'Binance Spot/Futures Ratio', fetchedAt: now },
      whale_ratio: { status: 'live', sourceName: 'Binance Top Trader L/S', fetchedAt: now },
      netflow: { status: 'live', sourceName: 'DefiLlama Stablecoin 7d', fetchedAt: now },
      ssr: { status: 'live', sourceName: 'DefiLlama TVL 7d', fetchedAt: now },
      mvrv: { status: 'live', sourceName: 'Alternative.me Fear & Greed', fetchedAt: now },
      asopr: { status: 'live', sourceName: 'CoinGecko BTC Dominance', fetchedAt: now },
      cb_premium: { status: 'live', sourceName: 'Coinbase + Binance Spot', fetchedAt: now },
      cvd_divergence: { status: 'live', sourceName: 'Binance Spot/Futures CVD', fetchedAt: now },
      leverage_funding: { status: 'live', sourceName: 'Binance Funding + OI', fetchedAt: now },
      liquidation_bias: { status: 'live', sourceName: 'Binance Orderbook ±1%', fetchedAt: now },
      etf_flow: { status: 'fallback', sourceName: 'Paid optional', fetchedAt: now },
      puell: { status: 'fallback', sourceName: 'Paid optional', fetchedAt: now },
      nupl: { status: 'fallback', sourceName: 'Paid optional', fetchedAt: now },
      sth_mvrv: { status: 'fallback', sourceName: 'Paid optional', fetchedAt: now },
    };

    const res = evaluateMasterConfluence(DEFAULT_MARKET_METRICS, {
      indicatorMeta: freeLiveMeta,
      weightMode: 'free_live',
      updatedAt: now,
    });
    assert.equal(res.weightMode, 'free_live');
    assert.ok(res.liveDataCoveragePct >= 95, `Expected >=95%, got ${res.liveDataCoveragePct}%`);
    assert.equal(res.isLowLiveCoverage, false);
    assert.equal(res.liveIndicatorsCount, 10);
    assert.equal(res.fallbackIndicatorsCount, 4);
  });
});

describe('v5 — 2) Auto Random Historical Replay Engine (20 Periods + Survival Report)', () => {
  it('runs 20 stratified periods deterministically with same seed and emits PASS/FAIL Survival Report', () => {
    const candles = makeMultiRegimeCandles(720);
    const repA = runRandomHistoricalReplay(candles, {
      symbol: 'BTC',
      timeframe: '4h',
      periodsCount: 20,
      minDays: 14,
      maxDays: 30,
      seed: 2026,
    });
    const repB = runRandomHistoricalReplay(candles, {
      symbol: 'BTC',
      timeframe: '4h',
      periodsCount: 20,
      minDays: 14,
      maxDays: 30,
      seed: 2026,
    });

    assert.equal(repA.periods.length, 20);
    assert.equal(repA.perRegime.length, 4);
    assert.ok(repA.verdict === 'PASS' || repA.verdict === 'FAIL');
    assert.equal(repA.avgReturnPct, repB.avgReturnPct);
    assert.equal(repA.worstDrawdownPct, repB.worstDrawdownPct);
    assert.equal(repA.overallProfitFactor, repB.overallProfitFactor);
    assert.deepEqual(repA.periods, repB.periods);
  });
});

describe('v5 — 3) Live Pearson Correlation Series Integration', () => {
  it('uses provided return series over static empirical fallback table', () => {
    // Orthogonal (uncorrelated, r ≈ 0) BTC & ETH series proves live Pearson overrides empirical 0.87
    const series = {
      BTC: [0.02, 0.02, -0.02, -0.02, 0.02, 0.02, -0.02, -0.02],
      ETH: [0.02, -0.02, 0.02, -0.02, 0.02, -0.02, 0.02, -0.02],
    };
    const r = computePearsonCorrelation(series.BTC, series.ETH);
    assert.ok(Math.abs(r) < 0.05, `Expected near-zero correlation, got ${r}`);

    const evalRes = evaluateCorrelationExposureCap({
      openPositions: [{ symbol: 'BTC', riskPct: 2.5 }],
      candidateSymbol: 'ETH',
      candidateRiskPct: 1.5,
      maxClusterRiskPct: 3.0,
      returnSeries: series,
    });
    // Because live Pearson correlation is ~0.0 (< 0.80), ETH is NOT clustered with BTC
    assert.equal(evalRes.allowed, true);
    assert.deepEqual(evalRes.clusterMembers, ['ETH']);
    assert.equal(evalRes.pairs[0]?.isHighRiskCluster, false);
  });
});

describe('v5 — 4) QuantStats, CVaR & Risk-Parity Engine', () => {
  it('computes deterministic Sharpe, Sortino, Calmar, Omega, Tail Ratio, VaR95, and CVaR95', () => {
    const returns = [2.4, -1.1, 3.2, -0.8, 1.5, -2.6, 2.9, 0.7, -1.4, 2.1, -3.5, 1.8];
    const qs = computeQuantStatsMetrics(returns, { periodsPerYear: 52 });
    assert.equal(qs.tradesCount, returns.length);
    assert.ok(Number.isFinite(qs.sharpeRatio));
    assert.ok(Number.isFinite(qs.sortinoRatio));
    assert.ok(Number.isFinite(qs.calmarRatio));
    assert.ok(qs.omegaRatio > 0);
    assert.ok(qs.tailRatio > 0);
    assert.ok(qs.var95Pct > 0);
    assert.ok(qs.cvar95Pct >= qs.var95Pct);
    assert.ok(qs.maxDrawdownPct >= 0);
  });

  it('allocates higher inverse-volatility weight to lower-volatility assets summing to 100%', () => {
    const rp = computeRiskParityWeights({
      BTC: [0.5, -0.4, 0.6, -0.5, 0.4, -0.3],
      SOL: [5.0, -4.2, 6.1, -4.8, 5.5, -3.9],
    });
    assert.ok(Math.abs(rp.totalWeightPct - 100) <= 0.1);
    const btc = rp.allocations.find((a) => a.symbol === 'BTC')!;
    const sol = rp.allocations.find((a) => a.symbol === 'SOL')!;
    assert.ok(btc.weightPct > sol.weightPct * 3);
  });
});

describe('v5 — 5) Quant Ecosystem Exporters & OpenBB SSRF Guard', () => {
  it('generates valid templates for QuantStats, Riskfolio, Qlib, LEAN, HftBacktest, and Barter-rs', () => {
    const tools = ['quantstats', 'riskfolio', 'qlib', 'lean', 'hftbacktest', 'barter_rs'] as const;
    for (const tool of tools) {
      const bundle = generateQuantEcosystemExport(tool, {
        symbol: 'BTC',
        symbols: ['BTC', 'ETH', 'SOL'],
        exchange: 'binance',
        returnsPct: [1.2, -0.5, 2.3],
      });
      assert.equal(bundle.tool, tool);
      assert.ok(bundle.files.length >= 1);
      assert.ok(bundle.runCommand.length > 5);
    }

    const qlib = generateQuantEcosystemExport('qlib', { symbols: ['BTC', 'ETH'] });
    assert.ok(qlib.files.some((f) => f.fileName === 'qlib_crypto_factors.yaml'));
    assert.ok(qlib.files[0].content.includes('dry_run: true'));

    const lean = generateQuantEcosystemExport('lean', { symbol: 'ETH' });
    assert.ok(lean.files[0].content.includes('AccountType.CASH'));

    const barter = generateQuantEcosystemExport('barter_rs', { symbols: ['BTC', 'SOL'] });
    assert.ok(barter.files[0].content.includes('spot_only = true'));
  });

  it('blocks SSRF attempts on OPENBB_API_URL and falls back cleanly offline', async () => {
    assert.equal(validateOpenBbApiUrl('http://169.254.169.254/latest/meta-data').valid, false);
    assert.equal(validateOpenBbApiUrl('http://192.168.1.10:6900').valid, false);
    assert.equal(validateOpenBbApiUrl('http://example.com:6900').valid, false);
    assert.equal(validateOpenBbApiUrl('http://127.0.0.1:6900').valid, true);
    assert.equal(validateOpenBbApiUrl('https://openbb.example.org').valid, true);

    const offline = await fetchOpenBbMacroBrief({ env: {} });
    assert.equal(offline.mode, 'offline_fallback');
    assert.equal(offline.connected, false);
    assert.equal(offline.localRunGuide.length, 2);
  });
});

describe('v5 — 6) Multi-Agent Research Brief (Ollama SSRF Guard & Deterministic Fallback)', () => {
  it('permits ONLY localhost/127.0.0.1 for OLLAMA_BASE_URL', () => {
    assert.equal(validateOllamaBaseUrl('http://127.0.0.1:11434').valid, true);
    assert.equal(validateOllamaBaseUrl('http://localhost:11434').valid, true);
    assert.equal(validateOllamaBaseUrl('http://169.254.169.254:11434').valid, false);
    assert.equal(validateOllamaBaseUrl('http://10.0.0.5:11434').valid, false);
    assert.equal(validateOllamaBaseUrl('https://evil.example.com').valid, false);
  });

  it('returns 3-agent deterministic brief with Risk Officer VETO on RANGING_CHOP or LEVERAGE_TRAP', () => {
    const vetoBrief = buildDeterministicResearchBrief({
      symbol: 'BTC',
      price: 65000,
      regime: 'RANGING_CHOP',
      cvdSignal: 'LEVERAGE_TRAP',
      fearGreedValue: 55,
      stablecoin7dChangePct: 0.4,
      liveDataCoveragePct: 92,
    });
    assert.equal(vetoBrief.providerUsed, 'deterministic');
    assert.equal(vetoBrief.agents.length, 3);
    assert.equal(vetoBrief.finalVerdict, 'REJECT_RISK');
    assert.equal(vetoBrief.agents[2].stance, 'VETO');
  });

  it('uses mocked local Ollama response when available and falls back safely when unreachable', async () => {
    const ollamaBrief = await generateResearchBrief(
      { symbol: 'ETH', price: 3400, regime: 'TRENDING_BULL', spotCvdTrend: 0.5, liveDataCoveragePct: 96 },
      {
        env: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434', OLLAMA_MODEL: 'gemma4:e2b' },
        fetchFn: (async () =>
          new Response(
            JSON.stringify({ response: 'تحليل محلي من Ollama: الاتجاه الصاعد مدعوم بسيولة Spot متزنة مع الالتزام بوقف الخسارة.' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )) as typeof fetch,
      }
    );
    assert.equal(ollamaBrief.providerUsed, 'ollama');
    assert.equal(ollamaBrief.modelName, 'gemma4:e2b');

    const fallbackBrief = await generateResearchBrief(
      { symbol: 'SOL', price: 180, regime: 'TRENDING_BULL', liveDataCoveragePct: 96 },
      {
        env: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434' },
        fetchFn: (async () => {
          throw new Error('ECONNREFUSED');
        }) as typeof fetch,
      }
    );
    assert.equal(fallbackBrief.providerUsed, 'deterministic');
  });

  it('approves ALLOW_RESEARCH_LONG when regime, CVD, stablecoins, and risk are all healthy', () => {
    const okBrief = buildDeterministicResearchBrief({
      symbol: 'BTC',
      price: 68000,
      regime: 'TRENDING_BULL',
      rsi14: 58,
      adx14: 31,
      spotCvdTrend: 0.55,
      futuresCvdTrend: 0.25,
      fearGreedValue: 54,
      stablecoin7dChangePct: 1.4,
      netConfluenceScore: 34,
      liveDataCoveragePct: 96,
      currentClusterRiskPct: 1.0,
      maxClusterRiskPct: 3.0,
      maxDrawdownPct: 4.5,
    });
    assert.equal(okBrief.finalVerdict, 'ALLOW_RESEARCH_LONG');
    assert.equal(okBrief.agents[0].stance, 'BULLISH');
    assert.equal(okBrief.agents[1].stance, 'BULLISH');
    assert.equal(okBrief.agents[2].stance, 'BULLISH');
  });

  it('emits FAIL verdict in RandomReplayEngine when historical candles are insufficient', () => {
    const shortRep = runRandomHistoricalReplay(makeMultiRegimeCandles(20), {
      symbol: 'BTC',
      timeframe: '4h',
      periodsCount: 20,
      seed: 99,
    });
    assert.equal(shortRep.verdict, 'FAIL');
    assert.equal(shortRep.periods.length, 0);
  });
});
