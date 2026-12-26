// Diversified Spot-Only portfolio simulator over Walk-Forward OOS trades.
// Shared equity, 1x notional, correlation-cap, 0.1% fees already embedded in trade returns.

import { evaluateCorrelationExposureCap } from '../../shared/portfolioRisk';
import { computeQuantStatsMetrics } from './quantEcosystemService';
import { simulateSpotOnlyStrategy } from '../../shared/spotQuantStrategy';
import type { WalkForwardFullReport, WfCandle } from './walkForwardService';

export interface PortfolioOosTrade {
  symbol: string;
  entryTime: number;
  exitTime: number;
  returnPct: number;
  pnlUsdt: number;
}

export interface DiversifiedPortfolioReport {
  includedSymbols: string[];
  filteredOutSymbols: string[];
  oosTrades: number;
  skippedByCorrelationCap: number;
  profitFactor: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxDrawdownPct: number;
  totalReturnPct: number;
  walkForwardEfficiencyPct: number;
  equityCurve: Array<{ time: number; equity: number }>;
  trades: PortfolioOosTrade[];
}

function candleTime(c: WfCandle): number {
  if (typeof c.time === 'number') return c.time > 1e12 ? Math.floor(c.time / 1000) : c.time;
  const parsed = Date.parse(String(c.time));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

function sliceByDate(candles: WfCandle[], start: string, end: string): WfCandle[] {
  return candles.filter((c) => {
    const t = candleTime(c);
    const d = new Date(t * 1000).toISOString().slice(0, 10);
    return d >= start && d <= end;
  });
}

function returnsBefore(candles: WfCandle[], entryTime: number, lookback = 60): number[] {
  const closes = candles.filter((c) => candleTime(c) <= entryTime).map((c) => c.close);
  const slice = closes.slice(-(lookback + 1));
  const out: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    if (slice[i - 1] > 0) out.push(((slice[i] - slice[i - 1]) / slice[i - 1]) * 100);
  }
  return out;
}

export function collectWalkForwardOosTrades(
  symbol: string,
  candles: WfCandle[],
  wf: WalkForwardFullReport
): PortfolioOosTrade[] {
  const trades: PortfolioOosTrade[] = [];
  for (const window of wf.windows) {
    const slice = sliceByDate(candles, window.outOfSampleStart, window.outOfSampleEnd);
    if (slice.length < 10) continue;
    const sim = simulateSpotOnlyStrategy(slice, {
      symbol,
      timeframe: wf.timeframe || '1d',
      feePctPerSide: wf.feePctPerSide ?? 0.1,
      slippagePct: 0.05,
      initialCapitalUsdt: 10000,
      params: {
        fastEma: window.bestParams.fastEma,
        slowEma: window.bestParams.slowEma,
        rsiMin: 42,
        rsiMax: window.bestParams.rsiMax,
      },
    });
    for (const trade of sim.trades) {
      const entry = slice[trade.entryIndex];
      const exit = slice[trade.exitIndex];
      if (!entry || !exit) continue;
      trades.push({
        symbol,
        entryTime: candleTime(entry),
        exitTime: candleTime(exit),
        returnPct: trade.returnPct,
        pnlUsdt: trade.pnlUsdt,
      });
    }
  }
  return trades.sort((a, b) => a.entryTime - b.entryTime || a.exitTime - b.exitTime);
}

export function simulateDiversifiedSpotPortfolio(
  candlesBySymbol: Record<string, WfCandle[]>,
  trades: PortfolioOosTrade[],
  options: { initialCapitalUsdt?: number; riskPctPerTrade?: number } = {}
): DiversifiedPortfolioReport {
  const initial = options.initialCapitalUsdt ?? 10000;
  const riskPct = options.riskPctPerTrade ?? 1;
  let equity = initial;
  let peak = equity;
  let maxDd = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let skipped = 0;
  const accepted: PortfolioOosTrade[] = [];
  const curve: Array<{ time: number; equity: number }> = [{ time: trades[0]?.entryTime ?? 0, equity }];
  const open: PortfolioOosTrade[] = [];

  const closeExpired = (now: number) => {
    for (let i = open.length - 1; i >= 0; i--) {
      if (open[i].exitTime <= now) {
        const trade = open[i];
        const pnl = equity * (trade.returnPct / 100);
        equity += pnl;
        if (pnl > 0) grossWin += pnl;
        else grossLoss += Math.abs(pnl);
        if (equity > peak) peak = equity;
        const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
        if (dd > maxDd) maxDd = dd;
        accepted.push({ ...trade, pnlUsdt: pnl });
        curve.push({ time: trade.exitTime, equity: Math.round(equity * 100) / 100 });
        open.splice(i, 1);
      }
    }
  };

  for (const trade of trades) {
    closeExpired(trade.entryTime);
    const returnSeries: Record<string, number[]> = {};
    for (const sym of new Set([...open.map((t) => t.symbol), trade.symbol])) {
      returnSeries[sym] = returnsBefore(candlesBySymbol[sym] || [], trade.entryTime);
    }
    const cap = evaluateCorrelationExposureCap({
      openPositions: open.map((t) => ({ symbol: t.symbol, riskPct })),
      candidateSymbol: trade.symbol,
      candidateRiskPct: riskPct,
      returnSeries,
    });
    if (!cap.allowed) {
      skipped++;
      continue;
    }
    // Spot 1x: do not open if already in the same coin.
    if (open.some((t) => t.symbol === trade.symbol)) {
      skipped++;
      continue;
    }
    open.push(trade);
  }
  closeExpired(Number.POSITIVE_INFINITY);

  const returns = accepted.map((t) => t.returnPct);
  const stats = computeQuantStatsMetrics(returns, { periodsPerYear: 52 });
  const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 3 : 0;

  return {
    includedSymbols: [...new Set(trades.map((t) => t.symbol))],
    filteredOutSymbols: [],
    oosTrades: accepted.length,
    skippedByCorrelationCap: skipped,
    profitFactor: Math.round(pf * 100) / 100,
    sharpeRatio: stats.sharpeRatio,
    sortinoRatio: stats.sortinoRatio,
    maxDrawdownPct: Math.round(maxDd * 100) / 100,
    totalReturnPct: Math.round(((equity - initial) / initial) * 10000) / 100,
    walkForwardEfficiencyPct: 0,
    equityCurve: curve,
    trades: accepted,
  };
}
