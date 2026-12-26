// Layer 2: Multi-Scenario Probability-Weighted Sizing (Ray Dalio Principle)
// Distributes capital across 4 market scenarios (bull, bear, ranging, volatile)
// with probabilities summing strictly to 1.00, capped by Fractional Kelly and integrated
// with ATR volatility sizing + live correlation cap (always picks the smallest, safest size).

import { MarketRegimeType } from './regimeDetector';
import {
  calculateAtrVolatilitySizedPosition,
  evaluateCorrelationExposureCap,
  DEFAULT_MAX_CLUSTER_RISK_PCT,
  OpenRiskPosition,
} from './portfolioRisk';

export interface ScenarioProbabilities {
  bull: number;
  bear: number;
  ranging: number;
  volatile: number;
}

export interface ProbabilitySizingInput {
  direction: 'ENTER_LONG' | 'ENTER_SHORT' | 'LONG' | 'SHORT';
  regime?: MarketRegimeType | null;
  atrPercentile90d?: number;
  statConfidenceScore: number; // 0..100
  rewardToRisk?: number;       // default 2.0
  baseRiskPct?: number;        // default 1.0
  maxKellyFraction?: number;   // default 0.25 (quarter Kelly safety cap)
  // Optional full portfolio integration (ATR + Correlation Cap)
  equity?: number;
  entryPrice?: number;
  stopLossPrice?: number;
  atrPct?: number;
  maxLeverage?: number;
  openPositions?: OpenRiskPosition[];
  candidateSymbol?: string;
  maxClusterRiskPct?: number;
  returnSeries?: Record<string, number[]>;
}

export interface ProbabilitySizingResult {
  allowed: boolean;
  probabilities: ScenarioProbabilities;
  probabilitySum: number; // Always strictly 1.00
  expectedValueR: number;
  downsideRiskProb: number;
  fractionalKellyPct: number;
  allocationMultiplier: number; // 0..1
  effectiveRiskPct: number;
  finalUnits?: number;
  finalNotionalUsdt?: number;
  safetyCappedBy: 'none' | 'ev_negative' | 'downside_dominance' | 'kelly' | 'atr_volatility' | 'correlation_cap';
  reasonAr: string;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function round(val: number, decimals = 4): number {
  const f = Math.pow(10, decimals);
  return Math.round((Number.isFinite(val) ? val : 0) * f) / f;
}

/**
 * Normalizes 4 raw weights so their rounded values sum strictly to 1.00.
 */
function normalizeFourProbabilities(raw: ScenarioProbabilities): ScenarioProbabilities {
  const b = Math.max(0, Number(raw.bull) || 0);
  const s = Math.max(0, Number(raw.bear) || 0);
  const r = Math.max(0, Number(raw.ranging) || 0);
  const v = Math.max(0, Number(raw.volatile) || 0);
  const sum = b + s + r + v;
  if (sum <= 0) {
    return { bull: 0.25, bear: 0.25, ranging: 0.25, volatile: 0.25 };
  }
  const nb = Math.round((b / sum) * 10000) / 10000;
  const ns = Math.round((s / sum) * 10000) / 10000;
  const nr = Math.round((r / sum) * 10000) / 10000;
  const nv = Math.round((v / sum) * 10000) / 10000;
  const roundedSum = nb + ns + nr + nv;
  const diff = Math.round((1 - roundedSum) * 10000) / 10000;

  // Adjust largest bucket to guarantee exact sum === 1.00
  const out: ScenarioProbabilities = { bull: nb, bear: ns, ranging: nr, volatile: nv };
  const keys: Array<keyof ScenarioProbabilities> = ['bull', 'bear', 'ranging', 'volatile'];
  let maxKey: keyof ScenarioProbabilities = 'bull';
  for (const k of keys) {
    if (out[k] > out[maxKey]) maxKey = k;
  }
  out[maxKey] = Math.round((out[maxKey] + diff) * 10000) / 10000;
  return out;
}

/**
 * Computes scenario probabilities from Market Regime, ATR Percentile, and Simons Stat Score.
 */
export function estimateScenarioProbabilities(
  regime: MarketRegimeType | null | undefined,
  atrPercentile90d: number | undefined,
  statConfidenceScore: number
): ScenarioProbabilities {
  const atrPctile = clamp(atrPercentile90d ?? 50, 0, 100);
  const statNorm = clamp((statConfidenceScore ?? 50) / 100, 0, 1);

  let raw: ScenarioProbabilities;
  switch (regime) {
    case 'TRENDING_BULL':
      raw = {
        bull: 0.42 + statNorm * 0.22,
        bear: 0.18 - statNorm * 0.08,
        ranging: 0.24 - statNorm * 0.08,
        volatile: 0.12 + (atrPctile / 100) * 0.12,
      };
      break;
    case 'TRENDING_BEAR':
      raw = {
        bull: 0.18 - statNorm * 0.08,
        bear: 0.42 + statNorm * 0.22,
        ranging: 0.24 - statNorm * 0.08,
        volatile: 0.12 + (atrPctile / 100) * 0.12,
      };
      break;
    case 'HIGH_VOL_CRASH':
      raw = {
        bull: 0.10,
        bear: 0.34,
        ranging: 0.12,
        volatile: 0.44 + (atrPctile >= 90 ? 0.12 : 0),
      };
      break;
    case 'RANGING_CHOP':
      raw = {
        bull: 0.19 + statNorm * 0.06,
        bear: 0.21 + (1 - statNorm) * 0.05,
        ranging: 0.46 - statNorm * 0.05,
        volatile: 0.14 + (atrPctile / 100) * 0.08,
      };
      break;
    default:
      raw = {
        bull: 0.22 + statNorm * 0.15,
        bear: 0.26 - statNorm * 0.08,
        ranging: 0.34 - statNorm * 0.04,
        volatile: 0.18 + (atrPctile / 100) * 0.08,
      };
      break;
  }

  // Extra volatility tilt when ATR percentile is elevated (> 75th)
  if (atrPctile > 75 && regime !== 'HIGH_VOL_CRASH') {
    const tilt = ((atrPctile - 75) / 25) * 0.12;
    raw.volatile += tilt;
    raw.ranging = Math.max(0.05, raw.ranging - tilt * 0.6);
  }

  return normalizeFourProbabilities(raw);
}

/**
 * Evaluates multi-scenario expected value and safe position allocation multiplier.
 * Strictly picks the smallest safe risk/size across Fractional Kelly, ATR sizing,
 * and Live Correlation Exposure Cap.
 */
export function evaluateProbabilitySizing(input: ProbabilitySizingInput): ProbabilitySizingResult {
  const isShort = input.direction === 'ENTER_SHORT' || input.direction === 'SHORT';
  const baseRiskPct = clamp(input.baseRiskPct ?? 1.0, 0.1, 10.0);
  const rr = clamp(input.rewardToRisk ?? 2.0, 0.5, 6.0);
  const maxKellyFrac = clamp(input.maxKellyFraction ?? 0.25, 0.05, 0.5);

  const probabilities = estimateScenarioProbabilities(
    input.regime,
    input.atrPercentile90d,
    input.statConfidenceScore
  );
  const probabilitySum = Math.round(
    (probabilities.bull + probabilities.bear + probabilities.ranging + probabilities.volatile) *
      10000
  ) / 10000;

  // Scenario payoff multiples in R
  const winProb = isShort ? probabilities.bear : probabilities.bull;
  const adverseTrendProb = isShort ? probabilities.bull : probabilities.bear;
  const rangingProb = probabilities.ranging;
  const volatileProb = probabilities.volatile;

  const expectedValueR = round(
    winProb * rr + rangingProb * -0.25 + adverseTrendProb * -1.0 + volatileProb * -0.75,
    3
  );
  const downsideRiskProb = round(adverseTrendProb + volatileProb, 4);

  // Full Kelly for simplified multi-outcome (p_win * rr - p_loss_equiv) / rr
  const lossEquivProb = clamp(1 - winProb, 0, 1);
  const rawKellyFraction = rr > 0 ? (winProb * rr - lossEquivProb) / rr : 0;
  const safeFractionalKelly = Math.max(0, rawKellyFraction * maxKellyFrac);
  const fractionalKellyPct = round(safeFractionalKelly * 100, 2);

  // Gate 1: Reject if Probability-Weighted Expected Value <= 0
  if (expectedValueR <= 0) {
    return {
      allowed: false,
      probabilities,
      probabilitySum,
      expectedValueR,
      downsideRiskProb,
      fractionalKellyPct: 0,
      allocationMultiplier: 0,
      effectiveRiskPct: 0,
      safetyCappedBy: 'ev_negative',
      reasonAr: `رفض تحجيم داليو: القيمة المتوقعة الموزونة بالاحتمالات سلبية/صفرية (${expectedValueR >= 0 ? '+' : ''}${expectedValueR.toFixed(2)}R ≤ 0). الاحتمالات: صاعد ${(probabilities.bull * 100).toFixed(0)}% · هابط ${(probabilities.bear * 100).toFixed(0)}% · عرضي ${(probabilities.ranging * 100).toFixed(0)}% · تقلب ${(probabilities.volatile * 100).toFixed(0)}%.`,
    };
  }

  // Gate 2: Reject if adverse/high-volatility scenarios overwhelm safety margin
  if (volatileProb >= 0.50 || downsideRiskProb >= 0.62) {
    return {
      allowed: false,
      probabilities,
      probabilitySum,
      expectedValueR,
      downsideRiskProb,
      fractionalKellyPct,
      allocationMultiplier: 0,
      effectiveRiskPct: 0,
      safetyCappedBy: 'downside_dominance',
      reasonAr: `رفض تحجيم داليو: وزن سيناريو الهبوط/التقلب العالي (${(downsideRiskProb * 100).toFixed(0)}%، تقلب ${(volatileProb * 100).toFixed(0)}%) يطغى على هامش الأمان.`,
    };
  }

  // Compute safe multiplier (scales down smoothly when downside or volatility is elevated)
  const evScale = clamp(expectedValueR / 0.85, 0.25, 1.0);
  const downsidePenalty = downsideRiskProb > 0.35 ? clamp(1 - (downsideRiskProb - 0.35) * 1.4, 0.3, 1.0) : 1.0;
  let multiplier = clamp(evScale * downsidePenalty, 0.2, 1.0);
  let safetyCappedBy: ProbabilitySizingResult['safetyCappedBy'] = 'none';

  // Apply Fractional Kelly cap against base risk
  let effectiveRiskPct = baseRiskPct * multiplier;
  if (fractionalKellyPct > 0 && fractionalKellyPct < effectiveRiskPct) {
    effectiveRiskPct = fractionalKellyPct;
    multiplier = clamp(effectiveRiskPct / baseRiskPct, 0.1, 1.0);
    safetyCappedBy = 'kelly';
  }

  let finalUnits: number | undefined;
  let finalNotionalUsdt: number | undefined;

  // Integrate with ATR volatility-targeted sizing (always take smallest safest size)
  if (
    input.equity &&
    input.equity > 0 &&
    input.entryPrice &&
    input.entryPrice > 0 &&
    input.stopLossPrice &&
    input.stopLossPrice > 0
  ) {
    const atrSized = calculateAtrVolatilitySizedPosition({
      equity: input.equity,
      baseRiskPct,
      entryPrice: input.entryPrice,
      stopLossPrice: input.stopLossPrice,
      atrPct: input.atrPct ?? 2.5,
      maxLeverage: input.maxLeverage ?? 1,
      regimeRiskMultiplier: multiplier,
    });
    const probNotionalFromRisk =
      Math.abs(input.entryPrice - input.stopLossPrice) > 0
        ? ((input.equity * (effectiveRiskPct / 100)) /
            Math.abs(input.entryPrice - input.stopLossPrice)) *
          input.entryPrice
        : atrSized.notionalUsdt;

    const maxLevNotional = input.equity * Math.max(1, input.maxLeverage ?? 1);
    const boundedProbNotional = Math.min(probNotionalFromRisk, maxLevNotional);

    if (atrSized.notionalUsdt < boundedProbNotional) {
      finalNotionalUsdt = atrSized.notionalUsdt;
      finalUnits = atrSized.units;
      effectiveRiskPct = Math.min(effectiveRiskPct, atrSized.effectiveRiskPct);
      safetyCappedBy = 'atr_volatility';
    } else {
      finalNotionalUsdt = round(boundedProbNotional, 2);
      finalUnits = round(boundedProbNotional / input.entryPrice, 6);
    }
  }

  // Integrate with Live Correlation Exposure Cap
  if (input.candidateSymbol && Array.isArray(input.openPositions) && input.openPositions.length > 0) {
    const corrEval = evaluateCorrelationExposureCap({
      openPositions: input.openPositions,
      candidateSymbol: input.candidateSymbol,
      candidateRiskPct: effectiveRiskPct,
      maxClusterRiskPct: input.maxClusterRiskPct ?? DEFAULT_MAX_CLUSTER_RISK_PCT,
      returnSeries: input.returnSeries,
    });
    if (!corrEval.allowed) {
      return {
        allowed: false,
        probabilities,
        probabilitySum,
        expectedValueR,
        downsideRiskProb,
        fractionalKellyPct,
        allocationMultiplier: 0,
        effectiveRiskPct: 0,
        finalUnits: 0,
        finalNotionalUsdt: 0,
        safetyCappedBy: 'correlation_cap',
        reasonAr: `رفض تحجيم داليو (سقف الارتباط): ${corrEval.reasonAr}`,
      };
    }
  }

  multiplier = round(multiplier, 3);
  effectiveRiskPct = round(effectiveRiskPct, 2);

  const reasonAr = `قبول تحجيم داليو: EV=+${expectedValueR.toFixed(2)}R · معامل الحجم ${(multiplier * 100).toFixed(0)}% (مخاطرة فعّالة ${effectiveRiskPct}% · سقف Kelly ${fractionalKellyPct}%). الاحتمالات: صاعد ${(probabilities.bull * 100).toFixed(0)}% · هابط ${(probabilities.bear * 100).toFixed(0)}% · عرضي ${(probabilities.ranging * 100).toFixed(0)}% · تقلب ${(probabilities.volatile * 100).toFixed(0)}%.`;

  return {
    allowed: true,
    probabilities,
    probabilitySum,
    expectedValueR,
    downsideRiskProb,
    fractionalKellyPct,
    allocationMultiplier: multiplier,
    effectiveRiskPct,
    finalUnits,
    finalNotionalUsdt,
    safetyCappedBy,
    reasonAr,
  };
}
