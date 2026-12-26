import {
  PAPER_DAY_MS,
  PAPER_STOP,
  type PaperAccount,
  type PaperPosition,
  type Selection,
} from '../../shared/paperAccount';
import type { Bar } from '../../shared/spotReplay';
import type { Market } from './market';
import { clamp, adaptiveEntryCap } from './v10';
import { adaptiveFloorHit, MAX_PARTICIPATION, rankWeight, turnover, V9 } from './v9';

export interface V11Rules {
  targetVol: number;        // Annualized target portfolio volatility (e.g. 0.10, 0.16, 0.22)
  maxExposure: number;      // Total portfolio open exposure cap (e.g. 0.30, 0.55, 0.75)
  dailyBudget: number;      // Max new buys per UTC day (e.g. 0.12, 0.20, 0.30)
  maxRangeExposure: number; // Sleeve B (RANGING_CHOP) inventory cap (e.g. 0.10, 0.18, 0.25)
  enableRangeSleeve: boolean;
  enableBearTighten: boolean;
  enableVolTargetHrp: boolean;
  expansion: number;
  capNumerator: number;
  minEntryCap: number;
  maxEntryCap: number;
  rangeTakeProfitPct: number;
  rangeMaxHoldDays: number;
  rangeAtrStopMult: number;
}

export const V11_CONSERVATIVE: V11Rules = {
  targetVol: 0.10,
  maxExposure: 0.30,
  dailyBudget: 0.12,
  maxRangeExposure: 0.10,
  enableRangeSleeve: true,
  enableBearTighten: true,
  enableVolTargetHrp: true,
  expansion: 2.0,
  capNumerator: 0.42,
  minEntryCap: 0.06,
  maxEntryCap: 0.18,
  rangeTakeProfitPct: 0.035,
  rangeMaxHoldDays: 5,
  rangeAtrStopMult: 1.8,
};

export const V11_BALANCED: V11Rules = {
  targetVol: 0.16,
  maxExposure: 0.55,
  dailyBudget: 0.20,
  maxRangeExposure: 0.18,
  enableRangeSleeve: true,
  enableBearTighten: true,
  enableVolTargetHrp: true,
  expansion: 3.2,
  capNumerator: 0.70,
  minEntryCap: 0.10,
  maxEntryCap: 0.28,
  rangeTakeProfitPct: 0.035,
  rangeMaxHoldDays: 5,
  rangeAtrStopMult: 1.8,
};

export const V11_ACTIVE: V11Rules = {
  targetVol: 0.22,
  maxExposure: 0.75,
  dailyBudget: 0.30,
  maxRangeExposure: 0.25,
  enableRangeSleeve: true,
  enableBearTighten: true,
  enableVolTargetHrp: true,
  expansion: 4.5,
  capNumerator: 0.98,
  minEntryCap: 0.14,
  maxEntryCap: 0.35,
  rangeTakeProfitPct: 0.035,
  rangeMaxHoldDays: 5,
  rangeAtrStopMult: 1.8,
};

export const V11: V11Rules = V11_BALANCED;

export const V11_TIERS = {
  conservative: V11_CONSERVATIVE,
  balanced: V11_BALANCED,
  active: V11_ACTIVE,
} as const;

// Strictly causal Wilder-style 2-period RSI on closed daily bars.
export function computeRsi2(bars: readonly Bar[]): number {
  if (bars.length < 4) return 50;
  let gains = 0;
  let losses = 0;
  const recent = bars.slice(-3);
  for (let i = 1; i < recent.length; i++) {
    const diff = recent[i].close - recent[i - 1].close;
    if (diff > 0) gains += diff;
    else losses += -diff;
  }
  if (gains + losses === 0) return 50;
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

export function computeSmaAndZScore(bars: readonly Bar[], lookback = 20): { sma: number; zScore: number } {
  const slice = bars.slice(-lookback);
  if (slice.length < 5) {
    const c = bars.at(-1)?.close ?? 0;
    return { sma: c, zScore: 0 };
  }
  const sma = slice.reduce((s, b) => s + b.close, 0) / slice.length;
  const variance = slice.reduce((s, b) => s + (b.close - sma) ** 2, 0) / slice.length;
  const sd = Math.sqrt(variance);
  const close = slice[slice.length - 1].close;
  return { sma, zScore: sd > 1e-12 ? (close - sma) / sd : 0 };
}

// Annualized 20-day closed-bar log-return volatility.
export function annualizedVolatility(bars: readonly Bar[], lookback = 20): number {
  const slice = bars.slice(-(lookback + 1));
  if (slice.length < 5) return 0.6;
  const rets: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    rets.push(Math.log(slice[i].close / slice[i - 1].close));
  }
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, rets.length - 1);
  return Math.sqrt(Math.max(variance, 1e-10) * 365.25);
}

// Pairwise 30-day closed-bar return correlation.
export function pairwiseCorrelation(left: readonly Bar[], right: readonly Bar[]): number {
  const l = left.slice(-31);
  const r = right.slice(-31);
  const n = Math.min(l.length, r.length);
  if (n < 10) return 0;
  const x: number[] = [];
  const y: number[] = [];
  for (let i = 1; i < n; i++) {
    x.push(Math.log(l[i].close / l[i - 1].close));
    y.push(Math.log(r[i].close / r[i - 1].close));
  }
  const mx = x.reduce((s, v) => s + v, 0) / x.length;
  const my = y.reduce((s, v) => s + v, 0) / y.length;
  let xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < x.length; i++) {
    const dx = x[i] - mx;
    const dy = y[i] - my;
    xy += dx * dy;
    xx += dx * dx;
    yy += dy * dy;
  }
  if (xx <= 1e-18 || yy <= 1e-18) return 0;
  return clamp(xy / Math.sqrt(xx * yy), -1, 1);
}

// Sleeve B entry check: strictly gated to calm RANGING_CHOP markets with no structural collapse.
export function v11RangeEntryTrigger(bars: readonly Bar[], selection: Selection, rules: V11Rules): boolean {
  if (!rules.enableRangeSleeve) return false;
  if (selection.regime !== 'RANGING_CHOP') return false;
  if (selection.adx >= 20 || selection.atrRank >= 85) return false;
  if (bars.length < 60) return false;

  const close = bars[bars.length - 1].close;
  const min60 = Math.min(...bars.slice(-60).map(b => b.close));
  if (close < min60 * 0.80) return false;

  const volumes = bars.slice(-21).map(b => b.volume ?? 0);
  const lastVol = volumes.pop() ?? 0;
  if (lastVol <= 0 || volumes.some(v => v <= 0)) return false;
  volumes.sort((a, b) => a - b);
  const medVol = (volumes[9] + volumes[10]) / 2;
  if (medVol <= 0 || lastVol / medVol < 0.85) return false;

  const rsi2 = computeRsi2(bars);
  const { zScore } = computeSmaAndZScore(bars, 20);
  return rsi2 <= 15 || zScore <= -1.75;
}

// Sleeve B disciplined exit: tight ATR stop, SMA20 or +3.5% quick harvest, or 5-day time stop.
export function v11RangeExitReason(
  position: PaperPosition,
  price: number,
  bars: readonly Bar[],
  selection: Selection | undefined,
  now: number,
  rules: V11Rules,
): string | null {
  if (position.sleeve !== 'range_reversion') return null;
  const atrPct = selection?.atrPct ?? 3;
  const stopPct = Math.min(PAPER_STOP, (rules.rangeAtrStopMult * atrPct) / 100);
  if (price <= position.entry * (1 - stopPct)) {
    return 'وقف كمّ V11 العرضي (ATR)';
  }
  const { sma } = computeSmaAndZScore(bars, 20);
  if (price >= position.entry * (1 + rules.rangeTakeProfitPct) || (sma > position.entry && price >= sma)) {
    return 'جني ربح كمّ V11 العرضي (متوسط 20 / هدف 3.5%)';
  }
  if (now - position.openedAt >= rules.rangeMaxHoldDays * PAPER_DAY_MS) {
    return 'انتهاء المهلة الزمنية لكمّ V11 العرضي (5 أيام)';
  }
  return null;
}

// Sleeve C Bear Defense tightening: fixed 1/3 floor normally, tightened to 50% lock under defense/stress.
export function v11FloorHit(
  position: PaperPosition,
  price: number,
  signal: Selection | undefined,
  route: string | undefined,
  rules: V11Rules,
): boolean {
  if (position.sleeve === 'range_reversion') return false;
  const stressed =
    rules.enableBearTighten &&
    (route === 'defense' || signal?.regime === 'HIGH_VOL_CRASH' || signal?.regime === 'TRENDING_BEAR');
  // Under bear stress, force adaptive 50% profit protection; otherwise default to proven fixed one-third floor.
  return adaptiveFloorHit(position, price, signal, { ...V9, adaptive: stressed });
}

// Correlation-aware HRP weights + Volatility Targeting across active candidates.
export function computeHrpMultipliers(
  candidates: readonly { symbol: string; bars: readonly Bar[] }[],
): Map<string, number> {
  const out = new Map<string, number>();
  if (candidates.length === 0) return out;
  if (candidates.length === 1) {
    out.set(candidates[0].symbol, 1);
    return out;
  }
  const rawWeights: number[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const vol = Math.max(0.20, annualizedVolatility(candidates[i].bars, 20));
    let corrPenalty = 1;
    for (let j = 0; j < candidates.length; j++) {
      if (i === j) continue;
      corrPenalty += Math.max(0, pairwiseCorrelation(candidates[i].bars, candidates[j].bars));
    }
    rawWeights.push(1 / (vol * vol * corrPenalty));
  }
  const avg = rawWeights.reduce((s, w) => s + w, 0) / rawWeights.length;
  for (let i = 0; i < candidates.length; i++) {
    out.set(candidates[i].symbol, clamp(rawWeights[i] / Math.max(avg, 1e-12), 0.5, 1.5));
  }
  return out;
}

export function sizeV11Opportunities(
  account: PaperAccount,
  market: Market,
  equity: number,
  rules: V11Rules,
  depth = 1,
): number {
  const requests = account.assets.filter(a => a.allocation?.fraction);
  const scores = requests.map(a => a.allocation!.priority ?? 0);
  const investedTotal = account.assets.reduce((n, a) => n + (a.position ? a.position.quantity * a.price! : 0), 0);
  const investedRange = account.assets.reduce(
    (n, a) => n + (a.position?.sleeve === 'range_reversion' ? a.position.quantity * a.price! : 0),
    0,
  );

  const totalRoom = Math.max(0, rules.maxExposure * equity - investedTotal);
  const rangeRoom = Math.max(0, rules.maxRangeExposure * equity - investedRange);
  const universeSize = account.assets.length;

  const hrpMap = rules.enableVolTargetHrp
    ? computeHrpMultipliers(requests.map(a => ({ symbol: a.symbol, bars: market[a.symbol]!.bars! })))
    : new Map<string, number>();

  let rangeRequested = 0;
  for (const a of requests) {
    const size = a.allocation!;
    const bars = market[a.symbol]!.bars!;
    const isRange = a.selection?.strategy === 'reversion';
    size.rankWeight = rankWeight(size.priority ?? 0, scores);

    const annVol = annualizedVolatility(bars, 20);
    const volScalar = rules.enableVolTargetHrp ? clamp(rules.targetVol / Math.max(annVol, 0.25), 0.35, 1.8) : 1.0;
    const hrpWeight = hrpMap.get(a.symbol) ?? 1.0;

    // Range sleeve uses controlled 0.65x base sizing so sideways harvesting stays smooth.
    const sleeveMult = isRange ? 0.65 : 1.0;
    const request = a.cash * size.fraction * size.rankWeight * rules.expansion * volScalar * hrpWeight * sleeveMult;
    const atrPct = a.selection?.atrPct ?? 4;
    const capPct = adaptiveEntryCap(universeSize, atrPct, rules);
    const limit = Math.min(capPct * equity, a.cash);
    const liquid = MAX_PARTICIPATION * turnover(bars) * depth;

    size.liquidityLimited = liquid < Math.min(limit, request);
    size.sizeLimited = limit < Math.min(liquid, request);
    size.fraction = Math.min(request, limit, liquid) / a.cash;

    if (!totalRoom || (isRange && !rangeRoom)) {
      size.rejection = 'exposure';
      size.fraction = 0;
    } else if (!size.fraction) {
      size.rejection = 'liquidity';
    } else if (isRange) {
      rangeRequested += a.cash * size.fraction;
    }
  }

  // Enforce Sleeve B dedicated inventory cap proportionally if exceeded.
  if (rangeRequested > rangeRoom && rangeRequested > 0) {
    const rangeScale = rangeRoom / rangeRequested;
    for (const a of requests) {
      if (a.selection?.strategy === 'reversion' && a.allocation?.fraction) {
        a.allocation.fraction *= rangeScale;
      }
    }
  }

  return totalRoom;
}
