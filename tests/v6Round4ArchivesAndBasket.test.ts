import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runMultiCoinTruthAudit } from '../server/services/multiCoinAuditService';
import { TradingPlatformSqliteDb } from '../src/db/sqliteDb';
import { AutoTraderEngine } from '../src/lib/brain/autoTrader';
import type { BrainDecision } from '../src/lib/brain/decisionTypes';
import type { WfCandle } from '../server/services/walkForwardService';

interface ArchiveCandle {
  time: number;
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function loadArchive(symbol: string): ArchiveCandle[] {
  return JSON.parse(fs.readFileSync(path.resolve(`data/${symbol}USDT.json`), 'utf8'));
}

function toWf(candles: ArchiveCandle[]): WfCandle[] {
  return candles.map((c) => ({
    time: c.time,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
  }));
}

function assertRealArchive(symbol: string, minBars: number) {
  const candles = loadArchive(symbol);
  assert.ok(candles.length >= minBars, `${symbol} bars ${candles.length}`);
  let prev = 0;
  const closes = new Set<number>();
  for (const c of candles) {
    assert.equal(typeof c.time, 'number');
    assert.ok(c.time > prev, `${symbol} timestamps must be strictly increasing`);
    assert.match(c.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(c.open > 0 && c.high > 0 && c.low > 0 && c.close > 0);
    assert.ok(c.high >= Math.max(c.open, c.close));
    assert.ok(c.low <= Math.min(c.open, c.close));
    assert.ok(c.volume >= 0);
    closes.add(c.close);
    prev = c.time;
  }
  assert.ok(closes.size > candles.length * 0.5, `${symbol} closes look synthetic or constant`);
  const spanDays = (candles[candles.length - 1].time - candles[0].time) / 86400;
  assert.ok(spanDays > 365, `${symbol} history is shorter than one year`);
}

describe('v6 round 4 — real LINK/AVAX/DOT archives', () => {
  it('stores non-synthetic multi-year daily candles with monotonic timestamps and valid OHLC', () => {
    assertRealArchive('LINK', 2000);
    assertRealArchive('AVAX', 1500);
    assertRealArchive('DOT', 1500);
    const link = loadArchive('LINK');
    const avax = loadArchive('AVAX');
    const dot = loadArchive('DOT');
    assert.ok(link[0].date <= '2018-02-01');
    assert.ok(avax[0].date <= '2020-10-01');
    assert.ok(dot[0].date <= '2020-09-01');
    // Cross-checked public prints: LINK 2024-12-04 close near 24, DOT 2021-05-10 close near 37.
    const linkDec = link.find((c) => c.date === '2024-12-04');
    const dotMay = dot.find((c) => c.date === '2021-05-10');
    assert.ok(linkDec && linkDec.close > 20 && linkDec.close < 30);
    assert.ok(dotMay && dotMay.close > 30 && dotMay.close < 45);
  });
});

describe('v6 round 4 — 10-coin portfolio scan and qualified basket', () => {
  it('scans all 10 local archives and reports portfolio graduation from measured OOS trades', () => {
    const symbols = ['ADA', 'AVAX', 'BNB', 'BTC', 'DOT', 'ETH', 'LINK', 'LTC', 'SOL', 'XRP'];
    const universe: Record<string, { candles: WfCandle[]; dataSource: 'fallback'; timeframe: '1d' }> = {};
    for (const symbol of symbols) {
      universe[symbol] = { candles: toWf(loadArchive(symbol)), dataSource: 'fallback', timeframe: '1d' };
    }
    const report = runMultiCoinTruthAudit(universe, { seed: 2026 });
    assert.deepEqual(report.symbols, symbols);
    assert.equal(report.rows.length, 10);
    assert.equal(report.qualifiedSymbols.length + report.filteredOutSymbols.length, 10);
    assert.ok(report.portfolio.oosTrades >= 0);
    assert.equal(report.portfolio.graduation.closedTrades, report.portfolio.oosTrades);
    assert.equal(typeof report.portfolio.profitFactor, 'number');
    assert.equal(report.dryRun, true);
    assert.equal(report.spotOnly, true);
  });

  it('persists the qualified basket in SQLite kv_settings and blocks filtered coins in AutoTrader', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qualified-basket-'));
    const db = new TradingPlatformSqliteDb(path.join(tmpDir, 'basket.sqlite'));
    const engine = AutoTraderEngine.getInstance();
    try {
      const payload = {
        enabled: true,
        symbols: ['BTC', 'ETH', 'LINK'],
        filteredOutSymbols: ['XRP', 'DOT'],
        updatedAt: new Date().toISOString(),
        dryRun: true,
        spotOnly: true,
      };
      db.setSetting('qualified_spot_basket', payload);
      const loaded = db.getSetting<typeof payload | null>('qualified_spot_basket', null);
      assert.deepEqual(loaded?.symbols, ['BTC', 'ETH', 'LINK']);
      assert.equal(loaded?.enabled, true);

      engine.setQualifiedBasket(true, loaded?.symbols || []);
      const blocked = engine.evaluateConfluenceGate(
        {
          coin: 'XRP',
          timestamp: Date.now(),
          type: 'ENTER_LONG',
          confidence: 80,
          confluenceCount: 4,
          confluenceGroups: ['Trend'],
          indicatorGroups: [],
          currentPrice: 1,
          entryPrice: 1,
          stopLossPrice: 0.97,
          takeProfit1Price: 1.04,
          takeProfit2Price: 1.06,
          riskRewardRatio: 2,
          reasoningAr: 'اختبار السلة',
          factors: {
            signalScore: 70,
            mtfAlignmentPct: 80,
            fundamentalScore: 70,
            fearGreedValue: 50,
            fundingRatePct: 0.01,
            regime: 'bull',
            atrUsd: 0.02,
            distToSupportPct: 1,
            distToResistancePct: 2,
          },
          isActionable: true,
        } as BrainDecision,
        { netConfluenceScore: 40 }
      );
      assert.equal(blocked.allowed, false);
      assert.match(blocked.reasonAr, /محجوبة/);

      const allowed = engine.evaluateConfluenceGate(
        {
          coin: 'BTC',
          timestamp: Date.now(),
          type: 'ENTER_LONG',
          confidence: 80,
          confluenceCount: 4,
          confluenceGroups: ['Trend'],
          indicatorGroups: [],
          currentPrice: 100,
          entryPrice: 100,
          stopLossPrice: 97,
          takeProfit1Price: 104,
          takeProfit2Price: 106,
          riskRewardRatio: 2,
          reasoningAr: 'اختبار السلة',
          factors: {
            signalScore: 70,
            mtfAlignmentPct: 80,
            fundamentalScore: 70,
            fearGreedValue: 50,
            fundingRatePct: 0.01,
            regime: 'bull',
            atrUsd: 2,
            distToSupportPct: 1,
            distToResistancePct: 2,
          },
          isActionable: true,
        } as BrainDecision,
        { netConfluenceScore: 40, enforceRegimeGate: false }
      );
      assert.equal(allowed.allowed, true);
    } finally {
      engine.setQualifiedBasket(false, []);
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exposes qualified-basket routes and the Arabic apply button', () => {
    const server = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    const ui = fs.readFileSync(path.resolve('src/components/suite/PerformanceAnalyticsTab.tsx'), 'utf8');
    assert.match(server, /\/api\/portfolio\/qualified-basket/);
    assert.match(server, /qualified_spot_basket/);
    assert.match(ui, /تفعيل السلة المؤهّلة للمحاكاة الحية/);
    assert.match(ui, /apply-qualified-basket/);
  });
});
