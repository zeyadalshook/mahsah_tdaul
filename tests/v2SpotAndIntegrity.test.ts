import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  evaluateMasterConfluence,
  DEFAULT_MARKET_METRICS,
  type IndicatorMetaMap,
  type ConfluenceIndicatorKey,
} from '../src/utils/masterConfluenceEngine';
import {
  computeVolumeProfile,
  computeSmtDivergence,
  detectLiquiditySweeps,
  analyzeSpotInstitutionalCoin,
} from '../src/utils/spotInstitutionalRadar';
import {
  isSafeExternalHttpsUrl,
  getChannelReadiness,
  formatSlackPayload,
  formatDiscordPayload,
  formatEmailPayload,
  dispatchMultiChannelSignal,
} from '../src/lib/signals/signalDispatcher';
import { TradingPlatformSqliteDb } from '../src/db/sqliteDb';
import { AutoTraderEngine } from '../src/lib/brain/autoTrader';
import type { OHLCV } from '../src/types/crypto';
import type { BrainDecision } from '../src/lib/brain/decisionTypes';

function makeCandles(closes: number[], baseVol = 1000): OHLCV[] {
  const start = 1_700_000_000;
  return closes.map((c, idx) => ({
    time: start + idx * 3600,
    open: c * 0.995,
    high: c * 1.01,
    low: c * 0.99,
    close: c,
    volume: baseVol + idx * 10,
  }));
}

function makeBullishDecision(symbol = 'BTC', price = 60000): BrainDecision {
  return {
    coin: symbol,
    type: 'ENTER_LONG',
    confidence: 82,
    entryPrice: price,
    stopLossPrice: price * 0.96,
    takeProfit1Price: price * 1.05,
    takeProfit2Price: price * 1.1,
    riskRewardRatio: 2.5,
    reasoningAr: 'إشارة اختبار شراء',
    reasonsAr: ['توافق اختباري'],
    warningsAr: [],
    timeframe: '1h',
    timestamp: Date.now(),
  } as unknown as BrainDecision;
}

function makeShortDecision(symbol = 'BTC', price = 60000): BrainDecision {
  return {
    ...makeBullishDecision(symbol, price),
    type: 'ENTER_SHORT',
    stopLossPrice: price * 1.04,
    takeProfit1Price: price * 0.95,
    takeProfit2Price: price * 0.9,
    reasoningAr: 'إشارة اختبار بيع على المكشوف',
  } as unknown as BrainDecision;
}

describe('v2 — On-Chain Data Integrity & Re-Normalization', () => {
  it('excludes fallback/unavailable indicators and re-normalizes effectiveWeightPct to 100%', () => {
    const now = new Date().toISOString();
    const meta: IndicatorMetaMap = {
      ifp: { status: 'live', sourceName: 'OKX Flow', fetchedAt: now },
      cb_premium: { status: 'live', sourceName: 'Coinbase Live', fetchedAt: now },
      cvd_divergence: { status: 'live', sourceName: 'Binance Spot/Fut', fetchedAt: now },
      whale_ratio: { status: 'fallback', sourceName: 'Fallback Proxy', fetchedAt: now },
      mvrv: { status: 'unavailable', sourceName: 'Glassnode API missing', fetchedAt: now },
    };

    const res = evaluateMasterConfluence(
      { ...DEFAULT_MARKET_METRICS, whale_ratio: 0.99, mvrv_z: 8.5 }, // extreme values on excluded indicators
      { indicatorMeta: meta, updatedAt: now }
    );

    // Only ifp (15%), cb_premium (8%), cvd_divergence (8%) => 31% live coverage
    assert.equal(res.liveDataCoveragePct, 31);
    assert.equal(res.isLowLiveCoverage, true);
    assert.equal(res.liveIndicatorsCount, 3);
    assert.equal(res.fallbackIndicatorsCount, 1);
    assert.ok(res.unavailableIndicatorsCount >= 1);

    // Effective weights of included rows sum to ~100%
    const includedRows = res.indicatorRows.filter((r) => !r.excludedFromScore);
    assert.equal(includedRows.length, 3);
    const totalEff = includedRows.reduce((s, r) => s + r.effectiveWeightPct, 0);
    assert.ok(Math.abs(totalEff - 100) <= 0.3, `expected ~100, got ${totalEff}`);

    // Excluded rows carry 0 effective weight and excludedFromScore === true
    const whaleRow = res.indicatorRows.find((r) => r.key === ('whale_ratio' as ConfluenceIndicatorKey));
    const mvrvRow = res.indicatorRows.find((r) => r.key === ('mvrv' as ConfluenceIndicatorKey));
    assert.equal(whaleRow?.excludedFromScore, true);
    assert.equal(whaleRow?.effectiveWeightPct, 0);
    assert.equal(mvrvRow?.excludedFromScore, true);
    assert.equal(mvrvRow?.effectiveWeightPct, 0);

    // Changing excluded indicator extreme values must NOT alter netConfluenceScore
    const resAlt = evaluateMasterConfluence(
      { ...DEFAULT_MARKET_METRICS, whale_ratio: 0.7, mvrv_z: -1.0 },
      { indicatorMeta: meta, updatedAt: now }
    );
    assert.equal(res.netConfluenceScore, resAlt.netConfluenceScore);
  });

  it('marks isLowLiveCoverage=false when live weight >= 50%', () => {
    const now = new Date().toISOString();
    const meta: IndicatorMetaMap = {
      ifp: { status: 'live', sourceName: 'Live', fetchedAt: now },
      whale_ratio: { status: 'live', sourceName: 'Live', fetchedAt: now },
      netflow: { status: 'live', sourceName: 'Live', fetchedAt: now },
      cb_premium: { status: 'live', sourceName: 'Live', fetchedAt: now },
      cvd_divergence: { status: 'live', sourceName: 'Live', fetchedAt: now },
      leverage_funding: { status: 'live', sourceName: 'Live', fetchedAt: now },
    };
    const res = evaluateMasterConfluence(DEFAULT_MARKET_METRICS, { indicatorMeta: meta, updatedAt: now });
    // 15 + 8 + 7 + 8 + 8 + 6 = 52%
    assert.equal(res.liveDataCoveragePct, 52);
    assert.equal(res.isLowLiveCoverage, false);
  });
});

describe('v2 — AutoTrader Spot-Only & Low Live Coverage Gate', () => {
  it('locks leverage to 1x and blocks ENTER_SHORT when spotOnlyMode is enabled', () => {
    const engine = AutoTraderEngine.getInstance();
    const prevSettings = engine.getState().settings;
    try {
      engine.setSpotOnlyMode(true);
      engine.updateRiskSettings(2.0, 20);
      assert.equal(engine.getState().settings.spotOnlyMode, true);
      assert.equal(engine.getState().settings.maxLeverage, 1);

      const sizing = engine.calculatePositionSize(60000, 59900, 10000, 5);
      assert.ok(sizing.effectiveLeverage <= 1.01, `expected <= 1x leverage, got ${sizing.effectiveLeverage}`);

      const shortGate = engine.evaluateConfluenceGate(makeShortDecision('BTC', 60000), {
        netConfluenceScore: -50,
        liveDataCoveragePct: 80,
      });
      assert.equal(shortGate.allowed, false);
    } finally {
      engine.updateSettings(prevSettings);
    }
  });

  it('blocks auto entry when liveDataCoveragePct < 50% unless explicitly overridden', () => {
    const engine = AutoTraderEngine.getInstance();
    const prevSettings = engine.getState().settings;
    try {
      engine.updateSettings({
        spotOnlyMode: true,
        confluenceGateEnabled: true,
        allowLowCoverageAutoTrade: false,
        minConfluenceLongScore: 10,
      });

      const blocked = engine.evaluateConfluenceGate(makeBullishDecision('BTC', 60000), {
        netConfluenceScore: 45,
        liveDataCoveragePct: 32,
      });
      assert.equal(blocked.allowed, false);

      engine.updateSettings({ allowLowCoverageAutoTrade: true });
      const overridden = engine.evaluateConfluenceGate(makeBullishDecision('BTC', 60000), {
        netConfluenceScore: 45,
        liveDataCoveragePct: 32,
      });
      assert.equal(overridden.allowed, true);
    } finally {
      engine.updateSettings(prevSettings);
    }
  });
});

describe('v2 — Spot Institutional Smart Money Radar', () => {
  it('computes Volume Profile ordering (VAL <= POC <= VAH)', () => {
    const candles = makeCandles(
      Array.from({ length: 50 }, (_, i) => 100 + Math.sin(i / 4) * 5 + i * 0.1)
    );
    const vp = computeVolumeProfile(candles);
    assert.ok(vp.val > 0 && vp.poc > 0 && vp.vah > 0);
    assert.ok(vp.val <= vp.poc && vp.poc <= vp.vah);
  });

  it('detects Bullish SMT divergence when altcoin outperforms falling BTC', () => {
    const btc = makeCandles([100, 99, 98, 97, 96, 95, 94, 93, 92, 91, 90, 89, 88, 87]);
    const sol = makeCandles([100, 100, 101, 102, 101, 102, 103, 103, 104, 104, 105, 106, 106, 107]);
    const smt = computeSmtDivergence('SOL', sol, btc, 14);
    assert.equal(smt.state, 'BULLISH_SMT');
    assert.ok(smt.relativeStrengthPct > 0);
  });

  it('detects SSL sweep and produces valid Spot radar report', () => {
    const base = Array.from({ length: 40 }, () => 100);
    const candles = makeCandles(base);
    // Force a sweep below ref SSL low and close back above
    candles[candles.length - 2] = {
      time: candles[candles.length - 2].time,
      open: 99.8,
      high: 100.5,
      low: 96.0,
      close: 100.2,
      volume: 3000,
    };
    const sweep = detectLiquiditySweeps(candles);
    assert.equal(sweep.sslSwept, true);

    const report = analyzeSpotInstitutionalCoin({
      symbol: 'SOL',
      exchangeSource: 'Binance Spot',
      klines: candles,
      btcKlines: candles,
      fundingRate: 0.04,
      elrZScore: 1.5,
    });
    assert.ok(
      ['INSTITUTIONAL_BUYING', 'ACCUMULATION_START', 'OVERBOUGHT_DISTRIBUTION'].includes(report.phase)
    );
    assert.ok(report.riskRewardRatio > 0);
    assert.ok(report.derivativesWarningAr && report.derivativesWarningAr.length > 0);
  });
});

describe('v2 — Multi-Channel Signal Dispatcher (Slack/Discord/Email/Webhook)', () => {
  it('validates outbound HTTPS URLs strictly and checks Slack/Discord host suffixes', () => {
    assert.equal(isSafeExternalHttpsUrl('https://hooks.slack.com/services/T1/B1/X1', ['hooks.slack.com', 'slack.com']), true);
    assert.equal(isSafeExternalHttpsUrl('https://discord.com/api/webhooks/123/abc', ['discord.com', 'discordapp.com']), true);
    assert.equal(isSafeExternalHttpsUrl('http://hooks.slack.com/services/T1/B1/X1', ['hooks.slack.com']), false);
    assert.equal(isSafeExternalHttpsUrl('https://evil.example.com/hook', ['hooks.slack.com']), false);
    assert.equal(isSafeExternalHttpsUrl('https://127.0.0.1/hook'), false);
    assert.equal(isSafeExternalHttpsUrl('https://169.254.169.254/latest/meta-data'), false);
    assert.equal(isSafeExternalHttpsUrl('https://192.168.1.10/hook'), false);
    assert.equal(isSafeExternalHttpsUrl('https://10.0.0.5/hook'), false);
  });

  it('formats Slack, Discord, and Email payloads and dispatches via injected dependencies', async () => {
    const sample = {
      title: 'إشارة توافق BTC',
      symbol: 'BTC',
      side: 'LONG',
      confluenceScore: 42.5,
      message: 'تأكيد تجميع مؤسسي فوري.',
      price: 68500,
      stopLoss: 66000,
      tp1: 72000,
      tp2: 75000,
      isTest: true,
    };

    const slackBody = formatSlackPayload(sample);
    assert.ok(Array.isArray(slackBody.blocks));
    const discordBody = formatDiscordPayload(sample);
    assert.ok(Array.isArray(discordBody.embeds));
    const emailBody = formatEmailPayload(sample, 'bot@example.com', 'trader@example.com');
    assert.equal(emailBody.to, 'trader@example.com');
    assert.ok(emailBody.subject.includes('إشارة توافق BTC'));

    const env = {
      SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T0/B0/XYZ',
      DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/100/ABC',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '587',
      SMTP_USER: 'bot@example.com',
      SMTP_PASS: 'app-password',
      ALERT_EMAIL_TO: 'trader@example.com',
    };

    const readiness = getChannelReadiness(env);
    assert.equal(readiness.slack.configured, true);
    assert.equal(readiness.discord.configured, true);
    assert.equal(readiness.email.configured, true);
    assert.equal(readiness.telegram.configured, false);

    let fetchCalls = 0;
    let mailSent = 0;
    const results = await dispatchMultiChannelSignal({
      channels: ['slack', 'discord', 'email'],
      payload: sample,
      env,
      deps: {
        fetchFn: (async () => {
          fetchCalls++;
          return new Response('ok', { status: 200 });
        }) as typeof fetch,
        createSmtpTransport: () => ({
          sendMail: async () => {
            mailSent++;
            return { messageId: 'mock-id-1' };
          },
        }),
      },
    });

    assert.equal(fetchCalls, 2);
    assert.equal(mailSent, 1);
    assert.equal(results.every((r) => r.ok), true);
  });
});

describe('v2 — SQLite WAL Database & Migration', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crypto-sqlite-test-'));
  const dbPath = path.join(tmpDir, 'test_platform.db');

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('runs in WAL mode, persists CRUD records, and migrates localStorage transactionally', () => {
    const db = new TradingPlatformSqliteDb(dbPath);
    try {
      const stats0 = db.getStats();
      assert.equal(stats0.journalMode, 'WAL');

      const summary = db.migrateFromLocalStorage({
        settings: { spotOnlyMode: true, maxLeverage: 1 },
        favorites: ['btc', 'eth', 'sol'],
        paperBalance: 12500,
        initialCapital: 10000,
        positions: [
          { id: 'pos_1', symbol: 'BTC', side: 'long', status: 'OPEN', marketType: 'spot', leverage: 1, entryPrice: 65000 },
        ],
        journalEntries: [
          { id: 'j_1', symbol: 'ETH', date: '2026-12-25', note: 'تجميع سبوت نظيف' },
        ],
        backtestResults: [
          { id: 'bt_1', symbol: 'SOL', strategy: 'ConfluenceSpotStrategy', netReturnPct: 18.4 },
        ],
      });

      assert.equal(summary.importedPositions, 1);
      assert.equal(summary.importedJournalEntries, 1);
      assert.equal(summary.importedBacktests, 1);
      assert.ok(summary.importedSettings >= 4);

      assert.equal(db.getPositions('OPEN').length, 1);
      assert.equal(db.getJournalEntries().length, 1);
      assert.equal(db.getBacktestResults().length, 1);
      assert.deepEqual(db.getSetting('favorites', []), ['BTC', 'ETH', 'SOL']);

      db.saveSignalReceipt({
        id: 'rcpt_1',
        sentAt: new Date().toISOString(),
        title: 'اختبار',
        message: 'رسالة',
        results: [{ channel: 'slack', ok: true, statusCode: 200, messageAr: 'ok' }],
      });
      assert.equal(db.getSignalReceipts().length, 1);
    } finally {
      db.close();
    }
  });
});
