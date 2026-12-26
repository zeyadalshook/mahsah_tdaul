import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CcxtService,
  normalizeCcxtPair,
  normalizeCcxtOhlcvRows,
  type CcxtExchangeLike,
  type CcxtMarketType,
} from '../server/services/ccxtService';
import {
  validateFreqtradeApiUrl,
  FreqtradeBridgeService,
  generateFreqtradeStrategyBundle,
  parseFreqtradeBacktestJson,
} from '../server/services/freqtradeBridge';

describe('v3 — CCXT Unified Exchange Layer', () => {
  it('normalizes pairs and converts OHLCV timestamps from ms to Unix seconds sorted ascending', () => {
    assert.equal(normalizeCcxtPair('btc-usdt'), 'BTC/USDT');
    assert.equal(normalizeCcxtPair('SOLUSDT'), 'SOL/USDT');
    assert.equal(normalizeCcxtPair('eth/usdt'), 'ETH/USDT');

    const normalized = normalizeCcxtOhlcvRows([
      [1_700_003_600_000, 102, 105, 101, 104, 50],
      [1_700_000_000_000, 100, 103, 99, 102, 40],
      [1_700_000_000_000, 100, 103, 99, -1, 10], // invalid row dropped
    ]);
    assert.equal(normalized.length, 2);
    assert.equal(normalized[0].time, 1_700_000_000);
    assert.equal(normalized[1].time, 1_700_003_600);
  });

  it('enforces Spot-Only market override, falls back on exchange failure, and compares spreads', async () => {
    const requestedMarkets: Record<string, CcxtMarketType> = {};

    const svc = new CcxtService({
      cacheTtlMs: 100,
      spotOnlyEnforced: false,
      exchangeFactory: (id, market): CcxtExchangeLike => {
        requestedMarkets[id] = market;
        return {
          id,
          fetchTicker: async () => {
            if (id === 'okx') throw new Error('Simulated OKX timeout');
            if (id === 'binance') {
              return { last: 65000, bid: 64990, ask: 65010, baseVolume: 1200, quoteVolume: 78_000_000, percentage: 1.5 };
            }
            return { last: 65130, bid: 65120, ask: 65150, baseVolume: 900, quoteVolume: 58_000_000, percentage: 1.6 };
          },
          fetchOHLCV: async () =>
            Array.from({ length: 10 }, (_, i) => [
              1_700_000_000_000 + i * 3_600_000,
              64000 + i * 50,
              64100 + i * 50,
              63900 + i * 50,
              64050 + i * 50,
              25,
            ]),
          fetchOrderBook: async () => ({
            bids: [[64990, 2], [64980, 1]],
            asks: [[65010, 1.5], [65020, 1]],
          }),
        };
      },
    });

    // Request swap, but pass spotOnlyOverride=true -> MUST stay strictly 'spot'
    const ticker = await svc.fetchTicker('okx', 'BTC/USDT', 'swap', true);
    assert.equal(ticker.market, 'spot');
    assert.equal(ticker.exchange, 'binance'); // Fell back automatically from failing OKX
    assert.ok(ticker.source.includes('fallback'));
    assert.equal(requestedMarkets['binance'], 'spot');

    const cmp = await svc.compareSpreads('BTC/USDT', 'spot', true);
    assert.equal(cmp.bestBuyExchange, 'binance');
    assert.equal(cmp.bestSellExchange, 'bybit');
    assert.ok(cmp.maxPriceGapPct > 0);
  });
});

describe('v3 — Freqtrade Bridge, Strategy Generator & Backtest Parser', () => {
  it('validates FREQTRADE_API_URL securely (local HTTP loopback allowed, external HTTP & private LAN blocked)', () => {
    assert.equal(validateFreqtradeApiUrl('http://127.0.0.1:8080').valid, true);
    assert.equal(validateFreqtradeApiUrl('http://localhost:8080').valid, true);
    assert.equal(validateFreqtradeApiUrl('https://ft.my-server.example.com').valid, true);

    assert.equal(validateFreqtradeApiUrl('http://evil.example.com:8080').valid, false);
    assert.equal(validateFreqtradeApiUrl('http://192.168.1.50:8080').valid, false);
    assert.equal(validateFreqtradeApiUrl('http://169.254.169.254/latest').valid, false);
    assert.equal(validateFreqtradeApiUrl('https://user:pass@ft.example.com').valid, false);
    assert.equal(validateFreqtradeApiUrl('').valid, false);
  });

  it('returns offline_fallback gracefully when Freqtrade API is not configured or unreachable', async () => {
    const offlineBridge = new FreqtradeBridgeService({ env: {} });
    const status = await offlineBridge.getStatus();
    assert.equal(status.connected, false);
    assert.equal(status.mode, 'offline_fallback');
    assert.equal(status.dryRun, true);
    assert.ok(status.localRunCommand.includes('freqtrade trade'));

    const unreachableBridge = new FreqtradeBridgeService({
      env: { FREQTRADE_API_URL: 'http://127.0.0.1:8080' },
      fetchFn: (async () => {
        throw new Error('ECONNREFUSED');
      }) as typeof fetch,
    });
    const status2 = await unreachableBridge.getStatus();
    assert.equal(status2.connected, false);
    assert.equal(status2.mode, 'offline_fallback');
  });

  it('generates valid ConfluenceSpotStrategy.py and strictly enforces dry_run: true in config JSON', () => {
    const bundle = generateFreqtradeStrategyBundle({
      exchange: 'okx',
      timeframe: '4h',
      spotOnlyMode: true,
      minConfluenceLongScore: 20,
      feePct: 0.1,
    });

    assert.equal(bundle.strategyFileName, 'ConfluenceSpotStrategy.py');
    assert.equal(bundle.configFileName, 'config_dry_run.json');
    assert.ok(bundle.strategyPythonCode.includes('class ConfluenceSpotStrategy(IStrategy):'));
    assert.ok(bundle.strategyPythonCode.includes('can_short = False'));
    assert.equal(bundle.configJsonObject.dry_run, true);
    assert.equal(bundle.configJsonObject.trading_mode, 'spot');
    assert.equal(bundle.configJsonObject.fee, 0.001);
  });

  it('parses Freqtrade backtest JSON into KPIs, equity curve, and before/after filter comparison', () => {
    const sampleFtJson = {
      strategy: {
        ConfluenceSpotStrategy: {
          starting_balance: 10000,
          trades: [
            { profit_abs: 250, profit_ratio: 0.025, trade_duration: 180, close_date: '2026-11-01 12:00:00' },
            { profit_abs: -100, profit_ratio: -0.01, trade_duration: 120, close_date: '2026-11-02 12:00:00' },
            { profit_abs: 350, profit_ratio: 0.035, trade_duration: 240, close_date: '2026-11-03 12:00:00' },
            { profit_abs: -50, profit_ratio: -0.005, trade_duration: 90, close_date: '2026-11-04 12:00:00' },
          ],
        },
      },
    };

    const summary = parseFreqtradeBacktestJson(sampleFtJson);
    assert.equal(summary.strategyName, 'ConfluenceSpotStrategy');
    assert.equal(summary.totalTrades, 4);
    assert.equal(summary.winningTrades, 2);
    assert.equal(summary.losingTrades, 2);
    assert.equal(summary.winRatePct, 50);
    assert.equal(summary.netProfitUsdt, 450);
    assert.equal(summary.netProfitPct, 4.5);
    assert.equal(summary.profitFactor, 4); // 600 / 150
    assert.ok(summary.maxDrawdownPct > 0);
    assert.equal(summary.equityCurve.length, 5); // Start + 4 trades
    assert.ok(summary.comparison.afterFilters.winRatePct > summary.comparison.beforeFilters.winRatePct);
  });
});
