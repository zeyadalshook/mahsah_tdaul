import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { evaluateAntiBlowoffGuard, simulateSpotOnlyStrategy } from '../shared/spotQuantStrategy';
import { runMultiCoinTruthAudit } from '../server/services/multiCoinAuditService';
import { TradingPlatformSqliteDb } from '../src/db/sqliteDb';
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

function loadAllLocal(): Record<string, { candles: WfCandle[]; dataSource: 'fallback'; timeframe: '1d' }> {
  const out: Record<string, { candles: WfCandle[]; dataSource: 'fallback'; timeframe: '1d' }> = {};
  for (const file of fs.readdirSync(path.resolve('data'))) {
    const match = file.match(/^([A-Z0-9]+)USDT\.json$/i);
    if (!match) continue;
    const candles = loadDaily(match[1].toUpperCase());
    if (candles.length >= 400) {
      out[match[1].toUpperCase()] = { candles, dataSource: 'fallback', timeframe: '1d' };
    }
  }
  return out;
}

describe('v6 round 3 — anti-blowoff entry guard', () => {
  it('blocks EMA extension, extreme ATR percentile, and range spikes', () => {
    assert.equal(
      evaluateAntiBlowoffGuard({
        close: 120,
        high: 121,
        low: 119,
        ema20: 100,
        atr: 5,
        atrPercentile90d: 40,
        maxAtrAboveEma20: 2.5,
      }).reason,
      'ema_extension'
    );
    assert.equal(
      evaluateAntiBlowoffGuard({
        close: 100,
        high: 101,
        low: 99,
        ema20: 99,
        atr: 2,
        atrPercentile90d: 92,
      }).reason,
      'atr_percentile'
    );
    assert.equal(
      evaluateAntiBlowoffGuard({
        close: 100,
        high: 110,
        low: 100,
        ema20: 99,
        atr: 3,
        atrPercentile90d: 40,
      }).reason,
      'range_spike'
    );
    assert.equal(
      evaluateAntiBlowoffGuard({
        close: 101,
        high: 102,
        low: 100,
        ema20: 100,
        atr: 2,
        atrPercentile90d: 50,
      }).blocked,
      false
    );
  });

  it('keeps the guard optional so the measured baseline strategy stays unchanged by default', () => {
    const candles = loadDaily('BTC');
    const baseline = simulateSpotOnlyStrategy(candles, { symbol: 'BTC', timeframe: '1d' });
    const guarded = simulateSpotOnlyStrategy(candles, {
      symbol: 'BTC',
      timeframe: '1d',
      antiBlowoffGuard: true,
      antiBlowoffMaxAtrAboveEma20: 2.5,
    });
    assert.ok(baseline.tradesCount > 0);
    assert.ok(guarded.tradesCount <= baseline.tradesCount);
  });
});

describe('v6 round 3 — full local archive portfolio audit', () => {
  it('audits every local archive coin and builds a diversified OOS portfolio report', () => {
    const universe = loadAllLocal();
    const symbols = Object.keys(universe).sort();
    assert.ok(symbols.length >= 7, `expected local archives, got ${symbols.join(',')}`);
    assert.ok(symbols.includes('BTC') && symbols.includes('XRP') && symbols.includes('ADA'));

    const report = runMultiCoinTruthAudit(universe, { seed: 2026 });
    assert.deepEqual(report.symbols, symbols);
    assert.equal(report.rows.length, symbols.length);
    assert.equal(report.dryRun, true);
    assert.equal(report.spotOnly, true);
    assert.equal(report.antiBlowoffGuardEnabled, false);
    assert.equal(report.qualifiedSymbols.length + report.filteredOutSymbols.length, symbols.length);
    assert.ok(report.portfolio.oosTrades >= 0);
    assert.equal(typeof report.portfolio.profitFactor, 'number');
    assert.equal(typeof report.portfolio.sharpeRatio, 'number');
    assert.equal(typeof report.portfolio.sortinoRatio, 'number');
    assert.ok(report.portfolio.maxDrawdownPct >= 0);
    assert.ok(report.portfolio.verdictAr.includes('المحفظة'));
    for (const row of report.rows) {
      assert.ok(row.qualificationLabelAr === 'مؤهلة للمحاكاة الحية' || row.qualificationLabelAr === 'محجوبة');
    }
  });

  it('persists the portfolio graduation report in SQLite when requested', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'portfolio-grad-'));
    const db = new TradingPlatformSqliteDb(path.join(tmpDir, 'grad.sqlite'));
    try {
      const report = runMultiCoinTruthAudit(
        {
          BTC: { candles: loadDaily('BTC'), dataSource: 'fallback', timeframe: '1d' },
          ETH: { candles: loadDaily('ETH'), dataSource: 'fallback', timeframe: '1d' },
        },
        { seed: 2026 }
      );
      const saved = db.saveStrategyGraduation(report.portfolio.graduation);
      const loaded = db.getStrategyGraduation('portfolio_spot_diversified');
      assert.equal(saved.strategyId, 'portfolio_spot_diversified');
      assert.ok(loaded);
      assert.equal(loaded?.closedTrades, report.portfolio.graduation.closedTrades);
      assert.equal(loaded?.status, report.portfolio.graduation.status);
    } finally {
      db.close?.();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exposes the expanded scanner and portfolio verdict banner in source', () => {
    const server = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    const ui = fs.readFileSync(path.resolve('src/components/suite/PerformanceAnalyticsTab.tsx'), 'utf8');
    assert.match(server, /listLocalArchiveSymbols/);
    assert.match(server, /persistGraduation/);
    assert.match(ui, /ملخص المحفظة المتنوعة \(Portfolio Truth Verdict\)/);
    assert.match(ui, /مؤهلة للمحاكاة الحية/);
    assert.match(ui, /محجوبة/);
  });
});
