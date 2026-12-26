// Auto Random Historical Replay Engine (محرك الإعادة التاريخية العشوائية التلقائية)
// Deterministically selects 20 random historical windows (14–30 days each) across market regimes,
// executes Spot-Only 1x confluence + Regime Detector + ATR sizing rules with strict OHLC worst-case
// ordering (SL before TP on same-candle collision), fees, and slippage, and emits a Survival Report.

import { detectMarketRegime, MarketRegimeType } from '../../shared/regimeDetector';
import { simulateSpotOnlyStrategy } from '../../shared/spotQuantStrategy';
import { createSeededRng, WfCandle } from './walkForwardService';

export interface RandomReplayOptions {
  symbol?: string;
  timeframe?: string;
  periodsCount?: number; // default 20
  minDays?: number; // default 14
  maxDays?: number; // default 30
  seed?: number; // default 2026
  feePctPerSide?: number; // default 0.1
  slippagePct?: number; // default 0.05
  initialCapitalUsdt?: number; // default 10000
  dataSource?: 'live' | 'fallback';
  horizonPreset?: 'short' | 'swing';
  antiBlowoffGuard?: boolean;
  antiBlowoffMaxAtrAboveEma20?: number;
}

export const REPLAY_HORIZON_PRESETS = {
  short: { id: 'short' as const, minDays: 14, maxDays: 30, labelAr: 'قصير 14–30 يوماً' },
  swing: { id: 'swing' as const, minDays: 45, maxDays: 90, labelAr: 'سوينغ 45–90 يوماً' },
};

export function resolveReplayHorizon(options: {
  horizonPreset?: string;
  minDays?: number;
  maxDays?: number;
}): { preset: 'short' | 'swing' | 'custom'; minDays: number; maxDays: number } {
  const preset = String(options.horizonPreset || '').toLowerCase();
  if (preset === 'swing') {
    return { preset: 'swing', minDays: 45, maxDays: 90 };
  }
  if (preset === 'short') {
    return { preset: 'short', minDays: 14, maxDays: 30 };
  }
  if (options.minDays != null || options.maxDays != null) {
    const minDays = Math.max(5, Math.min(60, Math.floor(options.minDays ?? 14)));
    const maxDays = Math.max(minDays, Math.min(90, Math.floor(options.maxDays ?? 30)));
    return { preset: 'custom', minDays, maxDays };
  }
  return { preset: 'short', minDays: 14, maxDays: 30 };
}

export interface ReplayPeriodResult {
  periodIndex: number;
  startBar: number;
  endBar: number;
  startDate: string;
  endDate: string;
  durationDays: number;
  barsCount: number;
  regime: MarketRegimeType;
  regimeLabelAr: string;
  tradesCount: number;
  winningTrades: number;
  losingTrades: number;
  returnPct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  blockedByRegime: boolean;
  survived: boolean;
}

export interface RegimeSurvivalSummary {
  regime: MarketRegimeType;
  labelAr: string;
  periodsCount: number;
  winPeriodsCount: number;
  winRatePct: number;
  avgReturnPct: number;
  profitFactor: number;
  worstDrawdownPct: number;
}

export interface RandomReplaySurvivalReport {
  id: string;
  symbol: string;
  timeframe: string;
  seed: number;
  periodsCount: number;
  minDays: number;
  maxDays: number;
  horizonPreset: 'short' | 'swing' | 'custom';
  feePctPerSide: number;
  slippagePct: number;
  winPeriodsCount: number;
  winPeriodsPct: number;
  avgReturnPct: number;
  medianReturnPct: number;
  overallProfitFactor: number;
  worstDrawdownPct: number;
  totalTrades: number;
  verdict: 'PASS' | 'FAIL';
  verdictLabelAr: string;
  verdictReasonsAr: string[];
  perRegime: RegimeSurvivalSummary[];
  periods: ReplayPeriodResult[];
  dataSource: 'live' | 'fallback';
  evaluatedAt: string;
}

function round(val: number, digits = 2): number {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

function barsPerDay(timeframe: string): number {
  const tf = (timeframe || '4h').toLowerCase();
  if (tf === '15m') return 96;
  if (tf === '1h') return 24;
  if (tf === '4h') return 6;
  if (tf === '1w') return 1 / 7;
  return 1; // 1d
}

function formatDate(raw: number | string | undefined): string {
  if (raw === undefined || raw === null) return '-';
  if (typeof raw === 'string') return raw.slice(0, 10);
  const ms = raw > 1e12 ? raw : raw * 1000;
  const d = new Date(ms);
  return isNaN(d.getTime()) ? String(raw) : d.toISOString().slice(0, 10);
}

const REGIME_LABELS: Record<MarketRegimeType, string> = {
  TRENDING_BULL: 'اتجاه صاعد',
  TRENDING_BEAR: 'اتجاه هابط',
  RANGING_CHOP: 'نطاق عرضي',
  HIGH_VOL_CRASH: 'تقلب عالٍ / انهيار',
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function simulateSingleReplayPeriod(
  fullCandles: WfCandle[],
  startBar: number,
  endBar: number,
  options: {
    symbol: string;
    timeframe: string;
    feePctPerSide: number;
    slippagePct: number;
    initialCapitalUsdt: number;
    antiBlowoffGuard?: boolean;
    antiBlowoffMaxAtrAboveEma20?: number;
  }
): {
  regime: MarketRegimeType;
  regimeLabelAr: string;
  tradesCount: number;
  winningTrades: number;
  losingTrades: number;
  returnPct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  grossWin: number;
  grossLoss: number;
  blockedByRegime: boolean;
} {
  const warmupStart = Math.max(0, startBar - 90);
  const sliceWithWarmup = fullCandles.slice(warmupStart, endBar);
  const activeOffset = startBar - warmupStart;
  const regimeWindow = fullCandles.slice(Math.max(0, startBar - 90), endBar);
  const regimeInfo = detectMarketRegime(regimeWindow, {
    symbol: options.symbol,
    timeframe: options.timeframe,
  });

  const sim = simulateSpotOnlyStrategy(sliceWithWarmup, {
    symbol: options.symbol,
    timeframe: options.timeframe,
    feePctPerSide: options.feePctPerSide,
    slippagePct: options.slippagePct,
    initialCapitalUsdt: options.initialCapitalUsdt,
    activeStartIndex: activeOffset,
    antiBlowoffGuard: options.antiBlowoffGuard,
    antiBlowoffMaxAtrAboveEma20: options.antiBlowoffMaxAtrAboveEma20,
  });

  const blockedByRegime =
    sim.tradesCount === 0 &&
    (regimeInfo.regime === 'RANGING_CHOP' ||
      regimeInfo.regime === 'TRENDING_BEAR' ||
      regimeInfo.regime === 'HIGH_VOL_CRASH');

  return {
    regime: regimeInfo.regime,
    regimeLabelAr: REGIME_LABELS[regimeInfo.regime],
    tradesCount: sim.tradesCount,
    winningTrades: sim.winningTrades,
    losingTrades: sim.losingTrades,
    returnPct: sim.totalReturnPct,
    profitFactor: sim.profitFactor,
    maxDrawdownPct: sim.maxDrawdownPct,
    grossWin: sim.grossWin,
    grossLoss: sim.grossLoss,
    blockedByRegime,
  };
}

export function runRandomHistoricalReplay(
  candles: WfCandle[],
  options: RandomReplayOptions = {}
): RandomReplaySurvivalReport {
  const symbol = (options.symbol || 'BTC').toUpperCase();
  const timeframe = options.timeframe || '4h';
  const periodsCount = Math.max(5, Math.min(40, Math.floor(options.periodsCount ?? 20)));
  const horizon = resolveReplayHorizon(options);
  const minDays = horizon.minDays;
  const maxDays = horizon.maxDays;
  const seed = Number.isFinite(Number(options.seed)) ? Math.floor(Number(options.seed)) : 2026;
  const feePctPerSide = Math.max(0.02, Math.min(0.5, options.feePctPerSide ?? 0.1));
  const slippagePct = Math.max(0, Math.min(0.5, options.slippagePct ?? 0.05));
  const initialCapitalUsdt = Math.max(500, Number(options.initialCapitalUsdt) || 10000);
  const dataSource = options.dataSource || 'live';

  const clean = (candles || []).filter(
    (c) => Number.isFinite(c.close) && c.close > 0 && Number.isFinite(c.high) && Number.isFinite(c.low)
  );
  const rng = createSeededRng(seed);
  const bpd = barsPerDay(timeframe);

  const periods: ReplayPeriodResult[] = [];
  const regimeBuckets: Record<
    MarketRegimeType,
    {
      periods: ReplayPeriodResult[];
      grossWin: number;
      grossLoss: number;
    }
  > = {
    TRENDING_BULL: { periods: [], grossWin: 0, grossLoss: 0 },
    TRENDING_BEAR: { periods: [], grossWin: 0, grossLoss: 0 },
    RANGING_CHOP: { periods: [], grossWin: 0, grossLoss: 0 },
    HIGH_VOL_CRASH: { periods: [], grossWin: 0, grossLoss: 0 },
  };

  let totalGrossWin = 0;
  let totalGrossLoss = 0;
  let totalTrades = 0;

  if (clean.length >= 40) {
    // Generate candidate pool so we can balance across regimes when available
    const candidateCount = Math.min(120, Math.max(periodsCount * 3, 40));
    const candidates: Array<{ startBar: number; endBar: number; durationDays: number; regime: MarketRegimeType }> = [];

    for (let c = 0; c < candidateCount; c++) {
      const durDays = minDays + Math.floor(rng() * (maxDays - minDays + 1));
      const rawBars = Math.max(20, Math.round(durDays * bpd));
      const windowBars = Math.min(rawBars, Math.max(20, Math.floor(clean.length * 0.45)));
      const maxStart = Math.max(0, clean.length - windowBars);
      const startBar = maxStart > 0 ? Math.floor(rng() * (maxStart + 1)) : 0;
      const endBar = Math.min(clean.length, startBar + windowBars);
      const reg = detectMarketRegime(clean.slice(Math.max(0, startBar - 60), endBar), {
        symbol,
        timeframe,
      }).regime;
      candidates.push({ startBar, endBar, durationDays: durDays, regime: reg });
    }

    // Stratified selection across the 4 regimes first, then fill remainder deterministically
    const picked: typeof candidates = [];
    const usedIdx = new Set<number>();
    const regimeOrder: MarketRegimeType[] = [
      'TRENDING_BULL',
      'TRENDING_BEAR',
      'RANGING_CHOP',
      'HIGH_VOL_CRASH',
    ];
    let roundRobin = 0;
    while (picked.length < periodsCount && usedIdx.size < candidates.length) {
      const targetRegime = regimeOrder[roundRobin % regimeOrder.length];
      roundRobin++;
      const foundIdx = candidates.findIndex(
        (cand, idx) => !usedIdx.has(idx) && cand.regime === targetRegime
      );
      if (foundIdx >= 0) {
        usedIdx.add(foundIdx);
        picked.push(candidates[foundIdx]);
      } else if (roundRobin > periodsCount * 4) {
        // Fill remaining from any unused candidate
        const nextUnused = candidates.findIndex((_, idx) => !usedIdx.has(idx));
        if (nextUnused < 0) break;
        usedIdx.add(nextUnused);
        picked.push(candidates[nextUnused]);
      }
    }

    picked.forEach((cand, idx) => {
      const sim = simulateSingleReplayPeriod(clean, cand.startBar, cand.endBar, {
        symbol,
        timeframe,
        feePctPerSide,
        slippagePct,
        initialCapitalUsdt,
        antiBlowoffGuard: options.antiBlowoffGuard,
        antiBlowoffMaxAtrAboveEma20: options.antiBlowoffMaxAtrAboveEma20,
      });

      const periodResult: ReplayPeriodResult = {
        periodIndex: idx + 1,
        startBar: cand.startBar,
        endBar: cand.endBar,
        startDate: formatDate(clean[cand.startBar]?.time),
        endDate: formatDate(clean[Math.min(clean.length - 1, cand.endBar - 1)]?.time),
        durationDays: cand.durationDays,
        barsCount: cand.endBar - cand.startBar,
        regime: sim.regime,
        regimeLabelAr: sim.regimeLabelAr,
        tradesCount: sim.tradesCount,
        winningTrades: sim.winningTrades,
        losingTrades: sim.losingTrades,
        returnPct: sim.returnPct,
        profitFactor: sim.profitFactor,
        maxDrawdownPct: sim.maxDrawdownPct,
        blockedByRegime: sim.blockedByRegime,
        survived: sim.returnPct >= -5 && sim.maxDrawdownPct <= 12,
      };
      periods.push(periodResult);

      totalGrossWin += sim.grossWin;
      totalGrossLoss += sim.grossLoss;
      totalTrades += sim.tradesCount;
      regimeBuckets[sim.regime].periods.push(periodResult);
      regimeBuckets[sim.regime].grossWin += sim.grossWin;
      regimeBuckets[sim.regime].grossLoss += sim.grossLoss;
    });
  }

  const returns = periods.map((p) => p.returnPct);
  const winPeriodsCount = periods.filter((p) => p.returnPct >= 0).length;
  const winPeriodsPct = periods.length > 0 ? round((winPeriodsCount / periods.length) * 100, 1) : 0;
  const avgReturnPct =
    returns.length > 0 ? round(returns.reduce((a, b) => a + b, 0) / returns.length, 2) : 0;
  const medianReturnPct = round(median(returns), 2);
  const overallProfitFactor =
    totalGrossLoss > 0 ? round(totalGrossWin / totalGrossLoss, 2) : totalGrossWin > 0 ? 3.0 : 0;
  const worstDrawdownPct =
    periods.length > 0 ? round(Math.max(...periods.map((p) => p.maxDrawdownPct)), 2) : 0;

  const perRegime: RegimeSurvivalSummary[] = (
    ['TRENDING_BULL', 'TRENDING_BEAR', 'RANGING_CHOP', 'HIGH_VOL_CRASH'] as MarketRegimeType[]
  ).map((reg) => {
    const bucket = regimeBuckets[reg];
    const cnt = bucket.periods.length;
    const wins = bucket.periods.filter((p) => p.returnPct >= 0).length;
    const avg = cnt > 0 ? bucket.periods.reduce((s, p) => s + p.returnPct, 0) / cnt : 0;
    const pf =
      bucket.grossLoss > 0
        ? bucket.grossWin / bucket.grossLoss
        : bucket.grossWin > 0
        ? 3.0
        : 0;
    const worstDd = cnt > 0 ? Math.max(...bucket.periods.map((p) => p.maxDrawdownPct)) : 0;
    return {
      regime: reg,
      labelAr: REGIME_LABELS[reg],
      periodsCount: cnt,
      winPeriodsCount: wins,
      winRatePct: cnt > 0 ? round((wins / cnt) * 100, 1) : 0,
      avgReturnPct: round(avg, 2),
      profitFactor: round(pf, 2),
      worstDrawdownPct: round(worstDd, 2),
    };
  });

  // Strict Survival Readiness Gate (PASS / FAIL)
  const verdictReasonsAr: string[] = [];
  const passWinRate = winPeriodsPct >= 50;
  const passDd = worstDrawdownPct <= 15;
  const passAvg = avgReturnPct >= 0;
  const passPf = overallProfitFactor >= 1.0 || (totalTrades === 0 && avgReturnPct >= 0);

  if (!passWinRate) {
    verdictReasonsAr.push(`نسبة الفترات الرابحة/الناجية (${winPeriodsPct}%) أقل من 50%.`);
  }
  if (!passDd) {
    verdictReasonsAr.push(`أسوأ تراجع (${worstDrawdownPct}%) تجاوز حد النجاة (15%).`);
  }
  if (!passAvg) {
    verdictReasonsAr.push(`متوسط عائد الفترات (${avgReturnPct}%) سالب بعد الرسوم والانزلاق.`);
  }
  if (!passPf) {
    verdictReasonsAr.push(`معامل الربح الإجمالي (${overallProfitFactor}) أقل من 1.00.`);
  }
  if (periods.length < 5) {
    verdictReasonsAr.push('عدد الفترات المفحوصة غير كافٍ (البيانات التاريخية قصيرة).');
  }

  const verdict: 'PASS' | 'FAIL' =
    periods.length >= 5 && passWinRate && passDd && passPf && passAvg ? 'PASS' : 'FAIL';

  if (verdict === 'PASS') {
    verdictReasonsAr.push(
      `نجحت الاستراتيجية في اختبار النجاة عبر ${periods.length} فترة عشوائية: ${winPeriodsPct}% فترات موجبة أو متعادلة، PF = ${overallProfitFactor}، وأسوأ تراجع ${worstDrawdownPct}%.`
    );
  }

  return {
    id: `replay_${symbol}_${seed}_${Date.now()}`,
    symbol,
    timeframe,
    seed,
    periodsCount: periods.length,
    minDays,
    maxDays,
    horizonPreset: horizon.preset,
    feePctPerSide,
    slippagePct,
    winPeriodsCount,
    winPeriodsPct,
    avgReturnPct,
    medianReturnPct,
    overallProfitFactor,
    worstDrawdownPct,
    totalTrades,
    verdict,
    verdictLabelAr:
      verdict === 'PASS'
        ? 'PASS — جاهزة للانتقال للتقييم الورقي المستمر (DRY_RUN)'
        : 'FAIL — تحتاج تحسيناً إضافياً قبل أي ترقية',
    verdictReasonsAr,
    perRegime,
    periods,
    dataSource,
    evaluatedAt: new Date().toISOString(),
  };
}
