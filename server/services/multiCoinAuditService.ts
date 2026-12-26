// Multi-coin truth-test scanner for every local Spot archive.
// Runs Random Replay (short + swing), Walk-Forward, and a diversified OOS portfolio.
// Does not place orders and stays DRY_RUN / Spot-Only 1x.

import { evaluateStrategyGraduation, type GraduationTradeRecord, type StrategyGraduationReport } from '../../src/db/sqliteDb';
import {
  runRandomHistoricalReplay,
  type RandomReplaySurvivalReport,
} from './randomReplayEngine';
import { runWalkForwardAnalysis, type WalkForwardFullReport, type WfCandle } from './walkForwardService';
import {
  collectWalkForwardOosTrades,
  simulateDiversifiedSpotPortfolio,
  type DiversifiedPortfolioReport,
} from './spotPortfolioService';

export interface MultiCoinAuditRow {
  symbol: string;
  dataSource: 'live' | 'fallback';
  timeframe: string;
  qualified: boolean;
  qualificationLabelAr: string;
  shortReplay: Pick<
    RandomReplaySurvivalReport,
    'verdict' | 'avgReturnPct' | 'overallProfitFactor' | 'worstDrawdownPct' | 'totalTrades' | 'winPeriodsPct' | 'minDays' | 'maxDays'
  >;
  swingReplay: Pick<
    RandomReplaySurvivalReport,
    'verdict' | 'avgReturnPct' | 'overallProfitFactor' | 'worstDrawdownPct' | 'totalTrades' | 'winPeriodsPct' | 'minDays' | 'maxDays'
  >;
  walkForward: Pick<
    WalkForwardFullReport,
    | 'walkForwardEfficiencyPct'
    | 'avgOutOfSampleReturnPct'
    | 'combinedOosReturnPct'
    | 'combinedOosMaxDrawdownPct'
    | 'combinedOosTradesCount'
    | 'isOverfitted'
  > & {
    monteCarloLossProbPct: number;
    oosProfitFactor: number;
  };
  graduation: Pick<StrategyGraduationReport, 'eligible' | 'status' | 'statusLabelAr' | 'closedTrades' | 'profitFactor' | 'maxDrawdownPct'>;
  maxDrawdownPct: number;
  verdictAr: string;
}

export interface MultiCoinAuditReport {
  symbols: string[];
  seed: number;
  feePctPerSide: number;
  slippagePct: number;
  rows: MultiCoinAuditRow[];
  qualifiedSymbols: string[];
  filteredOutSymbols: string[];
  portfolio: DiversifiedPortfolioReport & {
    graduation: StrategyGraduationReport;
    verdictAr: string;
  };
  antiBlowoffGuardEnabled: boolean;
  evaluatedAt: string;
  dryRun: true;
  spotOnly: true;
}

function profitFactorFromReturns(returnsPct: number[]): number {
  let win = 0;
  let loss = 0;
  for (const r of returnsPct) {
    if (r > 0) win += r;
    else loss += Math.abs(r);
  }
  if (loss > 0) return Math.round((win / loss) * 100) / 100;
  return win > 0 ? 3 : 0;
}

function graduationFromTrades(strategyId: string, trades: Array<{ pnlUsdt: number }>): StrategyGraduationReport {
  const records: GraduationTradeRecord[] = trades.map((t) => ({
    realizedPnlUsdt: t.pnlUsdt,
    feeUsdt: 0,
    signalPrice: 1,
    fillPrice: 1,
    entryPrice: 1,
  }));
  return evaluateStrategyGraduation(strategyId, records, { initialCapitalUsdt: 10000 });
}

function graduationFromOosReturns(symbol: string, tradeReturnsPct: number[]): StrategyGraduationReport {
  let equity = 10000;
  const trades = tradeReturnsPct.map((retPct) => {
    const pnl = equity * (retPct / 100);
    equity += pnl;
    return { pnlUsdt: pnl };
  });
  return graduationFromTrades(`audit_${symbol}`, trades);
}

function isQualified(row: Omit<MultiCoinAuditRow, 'verdictAr' | 'qualified' | 'qualificationLabelAr'>): boolean {
  return (
    row.walkForward.walkForwardEfficiencyPct >= 50 &&
    !row.walkForward.isOverfitted &&
    row.walkForward.oosProfitFactor >= 1 &&
    row.walkForward.combinedOosReturnPct >= 0
  );
}

function buildVerdictAr(row: Omit<MultiCoinAuditRow, 'verdictAr'>): string {
  const shortPass = row.shortReplay.verdict === 'PASS';
  const swingPass = row.swingReplay.verdict === 'PASS';
  const wfOk = row.walkForward.walkForwardEfficiencyPct >= 50 && !row.walkForward.isOverfitted;
  if (row.qualified && row.graduation.eligible) {
    return 'مؤهلة للمحاكاة الحية: اجتازت كفاءة Walk-Forward ومعامل ربح خارج العينة وبوابة الترقية.';
  }
  if (row.qualified) {
    return `مؤهلة للمحاكاة الحية حسب PF وWFE خارج العينة، لكن بوابة الترقية مقفولة (${row.graduation.closedTrades} صفقة OOS).`;
  }
  if (!shortPass && !swingPass && !wfOk) {
    return 'محجوبة: فشلت الإعادة العشوائية وWalk-Forward بعد الرسوم والانزلاق.';
  }
  return 'محجوبة: لم تستوفِ معامل الربح أو كفاءة Walk-Forward خارج العينة.';
}

function portfolioVerdictAr(portfolio: DiversifiedPortfolioReport, graduation: StrategyGraduationReport): string {
  if (portfolio.oosTrades >= 50 && portfolio.profitFactor >= 1.4 && portfolio.maxDrawdownPct <= 10 && graduation.eligible) {
    return 'المحفظة المتنوعة مؤهلة لبوابة الترقية وفق الصفقات خارج العينة.';
  }
  if (portfolio.oosTrades < 50) {
    return `المحفظة المتنوعة غير مكتملة للترقية: ${portfolio.oosTrades} صفقة خارج العينة فقط (المطلوب ≥ 50). PF=${portfolio.profitFactor} · DD=${portfolio.maxDrawdownPct}%.`;
  }
  return `المحفظة المتنوعة غير مؤهلة بعد: PF=${portfolio.profitFactor} · DD=${portfolio.maxDrawdownPct}% · صفقات=${portfolio.oosTrades}.`;
}

export function runMultiCoinTruthAudit(
  candlesBySymbol: Record<string, { candles: WfCandle[]; dataSource: 'live' | 'fallback'; timeframe: string }>,
  options: { seed?: number; feePctPerSide?: number; slippagePct?: number } = {}
): MultiCoinAuditReport {
  const seed = Number.isFinite(Number(options.seed)) ? Math.floor(Number(options.seed)) : 2026;
  const feePctPerSide = options.feePctPerSide ?? 0.1;
  const slippagePct = options.slippagePct ?? 0.05;
  const symbols = Object.keys(candlesBySymbol).sort();

  const wfBySymbol: Record<string, WalkForwardFullReport> = {};
  const rows: MultiCoinAuditRow[] = symbols.map((symbol) => {
    const loaded = candlesBySymbol[symbol];
    const candles = loaded?.candles || [];
    const dataSource = loaded?.dataSource || 'fallback';
    const timeframe = loaded?.timeframe || '1d';

    const shortReplayFull = runRandomHistoricalReplay(candles, {
      symbol,
      timeframe,
      horizonPreset: 'short',
      periodsCount: 20,
      seed,
      feePctPerSide,
      slippagePct,
      dataSource,
    });
    const swingReplayFull = runRandomHistoricalReplay(candles, {
      symbol,
      timeframe,
      horizonPreset: 'swing',
      periodsCount: 20,
      seed,
      feePctPerSide,
      slippagePct,
      dataSource,
    });
    const wf = runWalkForwardAnalysis(candles, {
      symbol,
      timeframe,
      windowsCount: 5,
      feePctPerSide,
      slippagePct,
      monteCarloIterations: 1000,
      seed: 42,
      dataSource,
    });
    wfBySymbol[symbol] = wf;
    const graduation = graduationFromOosReturns(symbol, wf.tradeReturnsPct);
    const oosProfitFactor = profitFactorFromReturns(wf.tradeReturnsPct);

    const base = {
      symbol,
      dataSource,
      timeframe,
      shortReplay: {
        verdict: shortReplayFull.verdict,
        avgReturnPct: shortReplayFull.avgReturnPct,
        overallProfitFactor: shortReplayFull.overallProfitFactor,
        worstDrawdownPct: shortReplayFull.worstDrawdownPct,
        totalTrades: shortReplayFull.totalTrades,
        winPeriodsPct: shortReplayFull.winPeriodsPct,
        minDays: shortReplayFull.minDays,
        maxDays: shortReplayFull.maxDays,
      },
      swingReplay: {
        verdict: swingReplayFull.verdict,
        avgReturnPct: swingReplayFull.avgReturnPct,
        overallProfitFactor: swingReplayFull.overallProfitFactor,
        worstDrawdownPct: swingReplayFull.worstDrawdownPct,
        totalTrades: swingReplayFull.totalTrades,
        winPeriodsPct: swingReplayFull.winPeriodsPct,
        minDays: swingReplayFull.minDays,
        maxDays: swingReplayFull.maxDays,
      },
      walkForward: {
        walkForwardEfficiencyPct: wf.walkForwardEfficiencyPct,
        avgOutOfSampleReturnPct: wf.avgOutOfSampleReturnPct,
        combinedOosReturnPct: wf.combinedOosReturnPct,
        combinedOosMaxDrawdownPct: wf.combinedOosMaxDrawdownPct,
        combinedOosTradesCount: wf.combinedOosTradesCount,
        isOverfitted: wf.isOverfitted,
        monteCarloLossProbPct: wf.monteCarlo.probabilityOfLossPct,
        oosProfitFactor,
      },
      graduation: {
        eligible: graduation.eligible,
        status: graduation.status,
        statusLabelAr: graduation.statusLabelAr,
        closedTrades: graduation.closedTrades,
        profitFactor: graduation.profitFactor,
        maxDrawdownPct: graduation.maxDrawdownPct,
      },
      maxDrawdownPct: Math.max(
        shortReplayFull.worstDrawdownPct,
        swingReplayFull.worstDrawdownPct,
        wf.combinedOosMaxDrawdownPct
      ),
    };
    const qualified = isQualified(base);
    const withQual = {
      ...base,
      qualified,
      qualificationLabelAr: qualified ? 'مؤهلة للمحاكاة الحية' : 'محجوبة',
    };
    return { ...withQual, verdictAr: buildVerdictAr(withQual) };
  });

  const qualifiedSymbols = rows.filter((r) => r.qualified).map((r) => r.symbol);
  const filteredOutSymbols = rows.filter((r) => !r.qualified).map((r) => r.symbol);
  const candleMap: Record<string, WfCandle[]> = {};
  const portfolioTrades = qualifiedSymbols.flatMap((symbol) => {
    candleMap[symbol] = candlesBySymbol[symbol]?.candles || [];
    return collectWalkForwardOosTrades(symbol, candleMap[symbol], wfBySymbol[symbol]);
  });
  const portfolioSim = simulateDiversifiedSpotPortfolio(candleMap, portfolioTrades);
  const wfeValues = qualifiedSymbols
    .map((symbol) => wfBySymbol[symbol]?.walkForwardEfficiencyPct)
    .filter((v) => Number.isFinite(v));
  portfolioSim.includedSymbols = qualifiedSymbols;
  portfolioSim.filteredOutSymbols = filteredOutSymbols;
  portfolioSim.walkForwardEfficiencyPct =
    wfeValues.length > 0 ? Math.round((wfeValues.reduce((s, v) => s + v, 0) / wfeValues.length) * 10) / 10 : 0;

  const portfolioGraduation = graduationFromTrades(
    'portfolio_spot_diversified',
    portfolioSim.trades.map((t) => ({ pnlUsdt: t.pnlUsdt }))
  );

  return {
    symbols,
    seed,
    feePctPerSide,
    slippagePct,
    rows,
    qualifiedSymbols,
    filteredOutSymbols,
    portfolio: {
      ...portfolioSim,
      graduation: portfolioGraduation,
      verdictAr: portfolioVerdictAr(portfolioSim, portfolioGraduation),
    },
    antiBlowoffGuardEnabled: false,
    evaluatedAt: new Date().toISOString(),
    dryRun: true,
    spotOnly: true,
  };
}
