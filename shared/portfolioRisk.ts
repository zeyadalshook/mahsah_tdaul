// Shared Portfolio Risk Module: Volatility-Targeted Sizing (ATR) + Correlation Exposure Cap
// Used identically by AutoRiskManager UI, AutoTraderEngine, and unit tests.

export interface VolatilitySizingInput {
  equity: number;
  baseRiskPct: number;       // e.g. 1.0 (%)
  entryPrice: number;
  stopLossPrice: number;
  atrPct: number;            // current ATR as % of price (e.g. 2.5 means 2.5%)
  targetAtrPct?: number;     // baseline volatility target (default 2.5%)
  maxLeverage?: number;      // e.g. 1 for spot, 3 for futures
  regimeRiskMultiplier?: number; // 0.5 in HIGH_VOL_CRASH, 1.0 normal
}

export interface VolatilitySizingResult {
  units: number;
  notionalUsdt: number;
  baseRiskUsdt: number;
  adjustedRiskUsdt: number;
  effectiveRiskPct: number;
  effectiveLeverage: number;
  atrPct: number;
  targetAtrPct: number;
  volatilityScaleFactor: number;
  isCappedByLeverage: boolean;
  noteAr: string;
}

export interface OpenRiskPosition {
  symbol: string;
  riskPct: number;          // % of equity currently at risk (e.g. 1.0)
  notionalUsdt?: number;
  side?: 'long' | 'short';
}

export interface CorrelationPairDetail {
  symbolA: string;
  symbolB: string;
  correlation: number;
  isHighRiskCluster: boolean; // |corr| > threshold (0.80)
}

export interface CorrelationCapEvaluation {
  allowed: boolean;
  candidateSymbol: string;
  candidateRiskPct: number;
  maxAllowedCandidateRiskPct: number;
  clusterMembers: string[];
  clusterRiskBeforePct: number;
  clusterRiskAfterPct: number;
  maxClusterRiskPct: number;
  threshold: number;
  pairs: CorrelationPairDetail[];
  matrixSymbols: string[];
  matrix: number[][];
  reasonAr: string;
}

export const DEFAULT_CORRELATION_THRESHOLD = 0.8;
export const DEFAULT_MAX_CLUSTER_RISK_PCT = 3.0;

// Empirical crypto baseline correlation map used ONLY when live return series are unavailable
const EMPIRICAL_CRYPTO_CORR: Record<string, Record<string, number>> = {
  BTC: { ETH: 0.87, SOL: 0.83, BNB: 0.82, AVAX: 0.81, LINK: 0.78, XRP: 0.72, ADA: 0.76, LTC: 0.81 },
  ETH: { BTC: 0.87, SOL: 0.85, BNB: 0.81, AVAX: 0.84, LINK: 0.82, XRP: 0.70, ADA: 0.79, LTC: 0.78 },
  SOL: { BTC: 0.83, ETH: 0.85, BNB: 0.77, AVAX: 0.86, LINK: 0.79, XRP: 0.65, ADA: 0.74, LTC: 0.69 },
  BNB: { BTC: 0.82, ETH: 0.81, SOL: 0.77, AVAX: 0.75, LINK: 0.72, XRP: 0.68, ADA: 0.71, LTC: 0.73 },
  AVAX: { BTC: 0.81, ETH: 0.84, SOL: 0.86, BNB: 0.75, LINK: 0.81, XRP: 0.64, ADA: 0.76, LTC: 0.67 },
  LINK: { BTC: 0.78, ETH: 0.82, SOL: 0.79, BNB: 0.72, AVAX: 0.81, XRP: 0.62, ADA: 0.75, LTC: 0.68 },
  XRP: { BTC: 0.72, ETH: 0.70, SOL: 0.65, BNB: 0.68, AVAX: 0.64, LINK: 0.62, ADA: 0.74, LTC: 0.71 },
  ADA: { BTC: 0.76, ETH: 0.79, SOL: 0.74, BNB: 0.71, AVAX: 0.76, LINK: 0.75, XRP: 0.74, LTC: 0.70 },
  LTC: { BTC: 0.81, ETH: 0.78, SOL: 0.69, BNB: 0.73, AVAX: 0.67, LINK: 0.68, XRP: 0.71, ADA: 0.70 },
};

function round(val: number, digits = 2): number {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function normalizeAssetSymbol(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\/USDT$/, '')
    .replace(/USDT$/, '');
}

/**
 * Computes Pearson correlation coefficient between two equal-length return arrays.
 */
export function computePearsonCorrelation(seriesA: number[], seriesB: number[]): number {
  const n = Math.min(seriesA.length, seriesB.length);
  if (n < 3) return 0;
  const a = seriesA.slice(-n);
  const b = seriesB.slice(-n);
  const meanA = a.reduce((s, x) => s + x, 0) / n;
  const meanB = b.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const denom = Math.sqrt(denA * denB);
  if (denom <= 0) return 0;
  return round(clamp(num / denom, -1, 1), 3);
}

export function getPairCorrelation(
  symbolA: string,
  symbolB: string,
  returnSeries?: Record<string, number[]>,
  explicitMatrix?: Record<string, Record<string, number>>
): number {
  const a = normalizeAssetSymbol(symbolA);
  const b = normalizeAssetSymbol(symbolB);
  if (a === b) return 1.0;

  if (explicitMatrix) {
    const direct = explicitMatrix[a]?.[b] ?? explicitMatrix[b]?.[a];
    if (typeof direct === 'number' && Number.isFinite(direct)) {
      return round(clamp(direct, -1, 1), 3);
    }
  }

  if (returnSeries?.[a] && returnSeries?.[b] && returnSeries[a].length >= 5 && returnSeries[b].length >= 5) {
    return computePearsonCorrelation(returnSeries[a], returnSeries[b]);
  }

  const empirical = EMPIRICAL_CRYPTO_CORR[a]?.[b] ?? EMPIRICAL_CRYPTO_CORR[b]?.[a];
  if (typeof empirical === 'number') return empirical;

  // Conservative default moderate correlation for unknown alt pairs
  return 0.55;
}

/**
 * Volatility-Targeted Position Sizing:
 * Scales notional inversely with ATR% so when volatility doubles, position size drops
 * automatically to preserve constant dollar risk.
 */
export function calculateAtrVolatilitySizedPosition(
  input: VolatilitySizingInput
): VolatilitySizingResult {
  const equity = Math.max(0, Number(input.equity) || 0);
  const baseRiskPct = clamp(Number(input.baseRiskPct) || 1.0, 0.1, 10.0);
  const entryPrice = Math.max(0, Number(input.entryPrice) || 0);
  const stopLossPrice = Math.max(0, Number(input.stopLossPrice) || 0);
  const atrPct = Math.max(0.05, Number(input.atrPct) || 2.5);
  const targetAtrPct = Math.max(0.1, Number(input.targetAtrPct) || 2.5);
  const maxLeverage = Math.max(1, Number(input.maxLeverage) || 1);
  const regimeMult = clamp(Number(input.regimeRiskMultiplier ?? 1.0), 0.1, 1.0);

  if (equity <= 0 || entryPrice <= 0) {
    return {
      units: 0,
      notionalUsdt: 0,
      baseRiskUsdt: 0,
      adjustedRiskUsdt: 0,
      effectiveRiskPct: 0,
      effectiveLeverage: 1,
      atrPct: round(atrPct, 2),
      targetAtrPct: round(targetAtrPct, 2),
      volatilityScaleFactor: 1,
      isCappedByLeverage: false,
      noteAr: 'بيانات رأس المال أو السعر غير صالحة.',
    };
  }

  const baseRiskUsdt = equity * (baseRiskPct / 100);
  const targetDollarRisk = baseRiskUsdt * regimeMult;

  // Volatility scale inversely proportional to ATR% (doubling ATR halves position size)
  const rawVolScale = targetAtrPct / atrPct;
  const volatilityScaleFactor = clamp(rawVolScale, 0.2, 1.5);

  const rawStopDist = Math.abs(entryPrice - stopLossPrice);
  const atrDollar = entryPrice * (atrPct / 100);
  // Effective volatility-aware stop distance: never tighter than current 1×ATR so high ATR scales units down
  const effectiveStopDist = Math.max(rawStopDist, atrDollar);

  // Ensure doubling ATR% halves position size whether sizing is driven by ATR% or a fixed stop distance
  const volTargetNotional = targetDollarRisk / (atrPct / 100);
  const stopBasedBaseNotional =
    rawStopDist > 0 ? (targetDollarRisk / rawStopDist) * entryPrice : volTargetNotional;
  const volScaledNotional = stopBasedBaseNotional * Math.min(1, volatilityScaleFactor);

  let notional = Math.min(volTargetNotional, volScaledNotional);
  let isCappedByLeverage = false;
  const maxNotional = equity * maxLeverage;
  if (notional > maxNotional) {
    notional = maxNotional;
    isCappedByLeverage = true;
  }

  const units = entryPrice > 0 ? notional / entryPrice : 0;
  const actualRiskUsdt = Math.min(
    targetDollarRisk,
    units * (effectiveStopDist > 0 ? effectiveStopDist : atrDollar)
  );
  const effectiveRiskPct = equity > 0 ? (actualRiskUsdt / equity) * 100 : 0;
  const effectiveLeverage = equity > 0 ? notional / equity : 1;

  const noteAr =
    atrPct > targetAtrPct * 1.15
      ? `تم تقليص حجم الصفقة تلقائياً (${round(volatilityScaleFactor * 100, 0)}% من الحجم القياسي) لأن ATR% (${round(atrPct, 2)}%) أعلى من المستهدف (${round(targetAtrPct, 2)}%).`
      : regimeMult < 1
      ? `تم تقليص المخاطرة للنصف (${round(regimeMult * 100, 0)}%) بسبب نظام السوق عالي التقلب.`
      : `التقلب ضمن النطاق الطبيعي (ATR ${round(atrPct, 2)}%) — مخاطرة الدولار محفوظة عند $${round(actualRiskUsdt, 2)}.`;

  return {
    units: round(units, 6),
    notionalUsdt: round(notional, 2),
    baseRiskUsdt: round(baseRiskUsdt, 2),
    adjustedRiskUsdt: round(actualRiskUsdt, 2),
    effectiveRiskPct: round(effectiveRiskPct, 2),
    effectiveLeverage: round(effectiveLeverage, 2),
    atrPct: round(atrPct, 2),
    targetAtrPct: round(targetAtrPct, 2),
    volatilityScaleFactor: round(volatilityScaleFactor, 3),
    isCappedByLeverage,
    noteAr,
  };
}

/**
 * Evaluates Correlation Exposure Cap:
 * Any open positions correlated > 0.80 with the candidate asset are treated as a SINGLE
 * risk cluster whose combined risk % cannot exceed `maxClusterRiskPct` (default 3%).
 */
export function evaluateCorrelationExposureCap(params: {
  openPositions: OpenRiskPosition[];
  candidateSymbol: string;
  candidateRiskPct: number;
  maxClusterRiskPct?: number;
  threshold?: number;
  returnSeries?: Record<string, number[]>;
  explicitMatrix?: Record<string, Record<string, number>>;
}): CorrelationCapEvaluation {
  const threshold = params.threshold ?? DEFAULT_CORRELATION_THRESHOLD;
  const maxClusterRiskPct = params.maxClusterRiskPct ?? DEFAULT_MAX_CLUSTER_RISK_PCT;
  const candidate = normalizeAssetSymbol(params.candidateSymbol);
  const candidateRisk = Math.max(0, Number(params.candidateRiskPct) || 0);

  const openNorm = (params.openPositions || []).map((p) => ({
    symbol: normalizeAssetSymbol(p.symbol),
    riskPct: Math.max(0, Number(p.riskPct) || 0),
  }));

  const uniqueSymbols = Array.from(
    new Set([...openNorm.map((p) => p.symbol), candidate])
  );

  // Build full correlation matrix
  const matrix: number[][] = uniqueSymbols.map((symA) =>
    uniqueSymbols.map((symB) =>
      getPairCorrelation(symA, symB, params.returnSeries, params.explicitMatrix)
    )
  );

  const pairs: CorrelationPairDetail[] = [];
  const correlatedOpen: Array<{ symbol: string; riskPct: number; corr: number }> = [];

  for (const pos of openNorm) {
    const corr = getPairCorrelation(candidate, pos.symbol, params.returnSeries, params.explicitMatrix);
    const isHigh = pos.symbol !== candidate && Math.abs(corr) > threshold;
    pairs.push({
      symbolA: candidate,
      symbolB: pos.symbol,
      correlation: corr,
      isHighRiskCluster: isHigh,
    });
    if (isHigh || pos.symbol === candidate) {
      correlatedOpen.push({ symbol: pos.symbol, riskPct: pos.riskPct, corr });
    }
  }

  const clusterMembers = Array.from(new Set([...correlatedOpen.map((c) => c.symbol), candidate]));
  const clusterRiskBeforePct = round(
    correlatedOpen.reduce((sum, item) => sum + item.riskPct, 0),
    2
  );
  const clusterRiskAfterPct = round(clusterRiskBeforePct + candidateRisk, 2);
  const remainingHeadroom = round(Math.max(0, maxClusterRiskPct - clusterRiskBeforePct), 2);
  const allowed = clusterRiskAfterPct <= maxClusterRiskPct + 1e-6;

  const reasonAr = allowed
    ? correlatedOpen.length > 0
      ? `مسموح: المجموعة المرتبطة (${clusterMembers.join(' + ')}) ستستهلك ${clusterRiskAfterPct}% من سقف ${maxClusterRiskPct}%.`
      : `مسموح: لا توجد أصول مفتوحة ذات ارتباط > ${threshold.toFixed(2)} مع ${candidate}.`
    : `تم حجب الدخول: ${candidate} شديد الارتباط (> ${threshold.toFixed(2)}) مع (${correlatedOpen
        .map((c) => `${c.symbol}: ${c.corr}`)
        .join('، ')}). إجمالي مخاطرة المجموعة (${clusterRiskAfterPct}%) يتجاوز السقف (${maxClusterRiskPct}%).`;

  return {
    allowed,
    candidateSymbol: candidate,
    candidateRiskPct: round(candidateRisk, 2),
    maxAllowedCandidateRiskPct: remainingHeadroom,
    clusterMembers,
    clusterRiskBeforePct,
    clusterRiskAfterPct,
    maxClusterRiskPct: round(maxClusterRiskPct, 2),
    threshold,
    pairs,
    matrixSymbols: uniqueSymbols,
    matrix,
    reasonAr,
  };
}
