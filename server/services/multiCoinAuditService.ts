// Multi-coin truth-test scanner for BTC / ETH / SOL.
// Runs Random Replay (short + swing), Walk-Forward, and a non-persistent Graduation
// evaluation from Walk-Forward OOS trades. Does not place orders and stays DRY_RUN.

import { evaluateStrategyGraduation, type GraduationTradeRecord, type StrategyGraduationReport } from '../../src/db/sqliteDb';
import {
  runRandomHistoricalReplay,
  type RandomReplaySurvivalReport,
} from './randomReplayEngine';
import { runWalkForwardAnalysis, type WalkForwardFullReport, type WfCandle } from './walkForwardService';

export const MULTI_COIN_AUDIT_SYMBOLS = ['BTC', 'ETH', 'SOL'] as const;
export type MultiCoinAuditSymbol = (typeof MULTI_COIN_AUDIT_SYMBOLS)[number];

export interface MultiCoinAuditRow {
  symbol: MultiCoinAuditSymbol;
  dataSource: 'live' | 'fallback';
  timeframe: string;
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
  };
  graduation: Pick<StrategyGraduationReport, 'eligible' | 'status' | 'statusLabelAr' | 'closedTrades' | 'profitFactor' | 'maxDrawdownPct'>;
  maxDrawdownPct: number;
  verdictAr: string;
}

export interface MultiCoinAuditReport {
  symbols: MultiCoinAuditSymbol[];
  seed: number;
  feePctPerSide: number;
  slippagePct: number;
  rows: MultiCoinAuditRow[];
  evaluatedAt: string;
  dryRun: true;
  spotOnly: true;
}

function graduationFromOosReturns(symbol: string, tradeReturnsPct: number[]): StrategyGraduationReport {
  let equity = 10000;
  const trades: GraduationTradeRecord[] = tradeReturnsPct.map((retPct) => {
    const pnl = equity * (retPct / 100);
    equity += pnl;
    return {
      realizedPnlUsdt: pnl,
      feeUsdt: 0,
      signalPrice: 1,
      fillPrice: 1,
      entryPrice: 1,
    };
  });
  return evaluateStrategyGraduation(`audit_${symbol}`, trades, { initialCapitalUsdt: 10000 });
}

function buildVerdictAr(row: Omit<MultiCoinAuditRow, 'verdictAr'>): string {
  const shortPass = row.shortReplay.verdict === 'PASS';
  const swingPass = row.swingReplay.verdict === 'PASS';
  const wfOk = row.walkForward.walkForwardEfficiencyPct >= 50 && !row.walkForward.isOverfitted;
  if (shortPass && swingPass && wfOk && row.graduation.eligible) {
    return 'جاهز للمراقبة الورقية: نجحت الإعادة القصيرة والسوينغ وWalk-Forward وبوابة الترقية.';
  }
  if ((shortPass || swingPass) && wfOk) {
    return `غير مكتمل للترقية: ${shortPass ? 'الإعادة القصيرة ناجحة' : 'الإعادة القصيرة فاشلة'} · ${
      swingPass ? 'السوينغ ناجح' : 'السوينغ فاشل'
    } · Walk-Forward متماسك، لكن بوابة الترقية ما زالت مقفولة (${row.graduation.closedTrades} صفقة OOS).`;
  }
  if (!shortPass && !swingPass) {
    return 'غير جاهز: فشلت الإعادة العشوائية على الأفق القصير والسوينغ بعد الرسوم والانزلاق.';
  }
  return 'غير جاهز: أحد اختبارات الحقيقة لم يستوفِ شروط النجاة أو Walk-Forward.';
}

export function runMultiCoinTruthAudit(
  candlesBySymbol: Record<string, { candles: WfCandle[]; dataSource: 'live' | 'fallback'; timeframe: string }>,
  options: { seed?: number; feePctPerSide?: number; slippagePct?: number } = {}
): MultiCoinAuditReport {
  const seed = Number.isFinite(Number(options.seed)) ? Math.floor(Number(options.seed)) : 2026;
  const feePctPerSide = options.feePctPerSide ?? 0.1;
  const slippagePct = options.slippagePct ?? 0.05;

  const rows: MultiCoinAuditRow[] = MULTI_COIN_AUDIT_SYMBOLS.map((symbol) => {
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
    const graduation = graduationFromOosReturns(symbol, wf.tradeReturnsPct);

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

    return { ...base, verdictAr: buildVerdictAr(base) };
  });

  return {
    symbols: [...MULTI_COIN_AUDIT_SYMBOLS],
    seed,
    feePctPerSide,
    slippagePct,
    rows,
    evaluatedAt: new Date().toISOString(),
    dryRun: true,
    spotOnly: true,
  };
}
