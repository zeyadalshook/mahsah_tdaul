// Layer 1: Pure Statistical Signal Filter (Jim Simons Principle)
// 100% deterministic numeric evaluation from OHLCV price & volume series only.
// No macro narratives, no discretionary overrides, no external API calls.

export const DEFAULT_SIMONS_MIN_SCORE = 65;

export interface StatCandleInput {
  open?: number;
  high?: number;
  low?: number;
  close: number;
  volume?: number;
}

export interface StatisticalSignalFilterInput {
  candles: StatCandleInput[];
  direction: 'ENTER_LONG' | 'ENTER_SHORT' | 'LONG' | 'SHORT';
  minConfidenceScore?: number;
  lookback?: number;
}

export interface StatisticalSignalBreakdown {
  sampleSize: number;
  returnZScore: number;
  lag1Autocorr: number;
  lag3Autocorr: number;
  volumeZScore: number;
  efficiencyRatio: number;
  entropyNormalized: number;
  signalToNoiseRatio: number;
  patternEdgeWinRatePct: number;
  patternSampleSize: number;
  componentScores: {
    returnZScorePts: number;   // 0..20
    autocorrPts: number;       // 0..20
    volumeZScorePts: number;   // 0..20
    snrEfficiencyPts: number;  // 0..20
    patternEdgePts: number;    // 0..20
  };
}

export interface StatisticalSignalFilterResult {
  allowed: boolean;
  direction: 'LONG' | 'SHORT';
  statConfidenceScore: number; // Strictly 0..100
  minConfidenceScore: number;
  breakdown: StatisticalSignalBreakdown;
  reasonAr: string;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function round(val: number, decimals = 3): number {
  const f = Math.pow(10, decimals);
  return Math.round((Number.isFinite(val) ? val : 0) * f) / f;
}

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < arr.length; i++) sum += arr[i];
  return sum / arr.length;
}

function stdDev(arr: number[], avg?: number): number {
  if (arr.length < 2) return 0;
  const m = avg !== undefined ? avg : mean(arr);
  let sumSq = 0;
  for (let i = 0; i < arr.length; i++) {
    const d = arr[i] - m;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / arr.length);
}

function lagAutocorrelation(series: number[], lag: number): number {
  if (series.length <= lag + 2) return 0;
  const n = series.length - lag;
  const a = series.slice(0, n);
  const b = series.slice(lag, lag + n);
  const meanA = mean(a);
  const meanB = mean(b);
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
  const den = Math.sqrt(denA * denB);
  if (den <= 1e-12) return 0;
  return clamp(num / den, -1, 1);
}

/**
 * Normalized Shannon entropy of signed return buckets (0 = ordered, 1 = pure random noise).
 */
function computeNormalizedReturnEntropy(returns: number[]): number {
  if (returns.length < 6) return 1;
  let up = 0;
  let down = 0;
  let flat = 0;
  const eps = 1e-5;
  for (const r of returns) {
    if (r > eps) up++;
    else if (r < -eps) down++;
    else flat++;
  }
  const total = returns.length;
  const probs = [up / total, down / total, flat / total].filter((p) => p > 0);
  if (probs.length <= 1) return 0;
  let h = 0;
  for (const p of probs) h -= p * Math.log2(p);
  return clamp(h / Math.log2(3), 0, 1);
}

/**
 * Evaluates a trade candidate using strictly quantitative statistical properties
 * of the candle & volume series. Returns deterministic score in [0, 100].
 */
export function evaluateStatisticalSignalFilter(
  input: StatisticalSignalFilterInput
): StatisticalSignalFilterResult {
  const dir: 'LONG' | 'SHORT' =
    input.direction === 'ENTER_SHORT' || input.direction === 'SHORT' ? 'SHORT' : 'LONG';
  const dirSign = dir === 'LONG' ? 1 : -1;
  const threshold = clamp(
    Math.round(input.minConfidenceScore ?? DEFAULT_SIMONS_MIN_SCORE),
    10,
    99
  );
  const lookback = Math.max(15, Math.min(200, Math.floor(input.lookback ?? 60)));

  const cleanCandles = (Array.isArray(input.candles) ? input.candles : [])
    .filter((c) => c && Number.isFinite(Number(c.close)) && Number(c.close) > 0)
    .slice(-(lookback + 1));

  if (cleanCandles.length < 10) {
    return {
      allowed: false,
      direction: dir,
      statConfidenceScore: 0,
      minConfidenceScore: threshold,
      breakdown: {
        sampleSize: cleanCandles.length,
        returnZScore: 0,
        lag1Autocorr: 0,
        lag3Autocorr: 0,
        volumeZScore: 0,
        efficiencyRatio: 0,
        entropyNormalized: 1,
        signalToNoiseRatio: 0,
        patternEdgeWinRatePct: 0,
        patternSampleSize: 0,
        componentScores: {
          returnZScorePts: 0,
          autocorrPts: 0,
          volumeZScorePts: 0,
          snrEfficiencyPts: 0,
          patternEdgePts: 0,
        },
      },
      reasonAr: `رفض فلتر سايمونز الإحصائي: عدد الشموع المتاح (${cleanCandles.length}) أقل من الحد الأدنى الإحصائي (10 شموع) — الدرجة 0/${threshold}.`,
    };
  }

  const closes = cleanCandles.map((c) => Number(c.close));
  const volumes = cleanCandles.map((c) => Math.max(0, Number(c.volume) || 0));

  const returns: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    returns.push((closes[i] - closes[i - 1]) / closes[i - 1]);
  }

  const histReturns = returns.slice(0, -1);
  const lastReturn = returns[returns.length - 1];
  const rMean = mean(histReturns);
  const rStd = stdDev(histReturns, rMean);
  const returnZScore = rStd > 1e-12 ? (lastReturn - rMean) / rStd : 0;

  // 1) Return Z-Score Component (0..20)
  // Rewards clean directional impulse (0.4 <= dirZ <= 2.8) or controlled mean-reversion extremes
  // Penalizes contradicting spikes or extreme blow-off exhaustion (|z| > 4.0)
  const dirZ = returnZScore * dirSign;
  let returnZScorePts = 6;
  if (dirZ >= 0.4 && dirZ <= 2.6) {
    returnZScorePts = 13 + Math.min(7, (dirZ - 0.4) * 3.5);
  } else if (dirZ > 2.6 && dirZ <= 4.0) {
    returnZScorePts = 17 - (dirZ - 2.6) * 4;
  } else if (dirZ < -1.5 && dirZ >= -3.2) {
    // Contrarian oversold/overbought statistical extreme
    returnZScorePts = 11;
  } else if (dirZ > 0) {
    returnZScorePts = 8 + dirZ * 10;
  } else {
    returnZScorePts = Math.max(0, 6 + dirZ * 2.5);
  }
  returnZScorePts = clamp(returnZScorePts, 0, 20);

  // 2) Short Autocorrelation Component (Lag-1 & Lag-3) (0..20)
  const lag1 = lagAutocorrelation(returns, 1);
  const lag3 = lagAutocorrelation(returns, 3);
  const combinedAuto = lag1 * 0.65 + lag3 * 0.35;
  let autocorrPts = 8;
  if (combinedAuto > 0.05 && dirZ >= 0) {
    // Trend persistence aligns with directional move
    autocorrPts = 10 + Math.min(10, combinedAuto * 22);
  } else if (combinedAuto < -0.05 && dirZ < -0.5) {
    // Mean-reversion regime aligns with contrarian entry
    autocorrPts = 10 + Math.min(10, Math.abs(combinedAuto) * 20);
  } else if (Math.abs(combinedAuto) < 0.05) {
    autocorrPts = 7;
  } else {
    autocorrPts = Math.max(1, 7 - Math.abs(combinedAuto) * 14);
  }
  autocorrPts = clamp(autocorrPts, 0, 20);

  // 3) Volume Z-Score Component (0..20)
  const histVols = volumes.slice(0, -1);
  const lastVol = volumes[volumes.length - 1];
  const hasVolumeData = histVols.some((v) => v > 0) && lastVol > 0;
  let volumeZScore = 0;
  let volumeZScorePts = 8;
  if (hasVolumeData) {
    const vMean = mean(histVols);
    const vStd = stdDev(histVols, vMean);
    volumeZScore = vStd > 1e-12 ? (lastVol - vMean) / vStd : 0;
    if (volumeZScore >= 0.5 && volumeZScore <= 3.5) {
      volumeZScorePts = 12 + Math.min(8, (volumeZScore - 0.5) * 4);
    } else if (volumeZScore > 3.5) {
      volumeZScorePts = 16; // climax liquidity confirmed but slightly cautious
    } else if (volumeZScore >= 0) {
      volumeZScorePts = 8 + volumeZScore * 8;
    } else {
      volumeZScorePts = Math.max(0, 8 + volumeZScore * 4.5);
    }
  }
  volumeZScorePts = clamp(volumeZScorePts, 0, 20);

  // 4) Signal-to-Noise / Kaufman Efficiency Ratio + Entropy (0..20)
  const erWindow = Math.min(20, closes.length - 1);
  const netMove = closes[closes.length - 1] - closes[closes.length - 1 - erWindow];
  let pathLength = 0;
  for (let i = closes.length - erWindow; i < closes.length; i++) {
    pathLength += Math.abs(closes[i] - closes[i - 1]);
  }
  const efficiencyRatio = pathLength > 1e-12 ? clamp(Math.abs(netMove) / pathLength, 0, 1) : 0;
  const directionalNetAlign = netMove * dirSign >= 0 ? 1 : 0.4;
  const entropyNormalized = computeNormalizedReturnEntropy(returns.slice(-erWindow));
  const snr =
    stdDev(returns.slice(-erWindow)) > 1e-12
      ? Math.abs(mean(returns.slice(-erWindow))) / stdDev(returns.slice(-erWindow))
      : 0;
  const rawSnrScore =
    (efficiencyRatio * 14 + (1 - entropyNormalized) * 6) * directionalNetAlign;
  const snrEfficiencyPts = clamp(rawSnrScore, 0, 20);

  // 5) Rolling Pattern Edge (hit rate of similar return/volume state inside candle window) (0..20)
  const medVol = hasVolumeData
    ? [...histVols].sort((a, b) => a - b)[Math.floor(histVols.length / 2)] || 0
    : 0;
  const lastDirPositive = lastReturn >= 0;
  const lastVolHigh = hasVolumeData ? lastVol >= medVol : true;

  let matchedSamples = 0;
  let matchedWins = 0;
  // Evaluate historical bar t predicting bar t+1
  for (let i = 1; i < returns.length - 1; i++) {
    const r = returns[i];
    const nextR = returns[i + 1];
    const volHigh = hasVolumeData ? volumes[i + 1] >= medVol : true;
    const sameSign = r >= 0 === lastDirPositive;
    if (sameSign && volHigh === lastVolHigh) {
      matchedSamples++;
      if (nextR * dirSign > 0) matchedWins++;
    }
  }
  // Fallback broader directional edge if strict match has < 3 samples
  if (matchedSamples < 3) {
    matchedSamples = 0;
    matchedWins = 0;
    for (let i = 0; i < returns.length - 1; i++) {
      if (returns[i] >= 0 === lastDirPositive) {
        matchedSamples++;
        if (returns[i + 1] * dirSign > 0) matchedWins++;
      }
    }
  }
  const patternEdgeWinRatePct =
    matchedSamples > 0 ? (matchedWins / matchedSamples) * 100 : 50;
  let patternEdgePts = 0;
  if (patternEdgeWinRatePct >= 50) {
    patternEdgePts = 10 + Math.min(10, ((patternEdgeWinRatePct - 50) / 30) * 10);
  } else {
    patternEdgePts = Math.max(0, (patternEdgeWinRatePct / 50) * 10);
  }
  patternEdgePts = clamp(patternEdgePts, 0, 20);

  const totalScore = Math.round(
    clamp(
      returnZScorePts + autocorrPts + volumeZScorePts + snrEfficiencyPts + patternEdgePts,
      0,
      100
    )
  );
  const allowed = totalScore >= threshold;

  const breakdown: StatisticalSignalBreakdown = {
    sampleSize: cleanCandles.length,
    returnZScore: round(returnZScore, 2),
    lag1Autocorr: round(lag1, 2),
    lag3Autocorr: round(lag3, 2),
    volumeZScore: round(volumeZScore, 2),
    efficiencyRatio: round(efficiencyRatio, 2),
    entropyNormalized: round(entropyNormalized, 2),
    signalToNoiseRatio: round(snr, 2),
    patternEdgeWinRatePct: round(patternEdgeWinRatePct, 1),
    patternSampleSize: matchedSamples,
    componentScores: {
      returnZScorePts: round(returnZScorePts, 1),
      autocorrPts: round(autocorrPts, 1),
      volumeZScorePts: round(volumeZScorePts, 1),
      snrEfficiencyPts: round(snrEfficiencyPts, 1),
      patternEdgePts: round(patternEdgePts, 1),
    },
  };

  const reasonAr = allowed
    ? `قبول فلتر سايمونز (${totalScore}/100 ≥ ${threshold}): Z=${breakdown.returnZScore} · VolZ=${breakdown.volumeZScore} · Lag1=${breakdown.lag1Autocorr} · ER=${breakdown.efficiencyRatio} · Edge=${breakdown.patternEdgeWinRatePct}% (${matchedSamples} عينة).`
    : `رفض فلتر سايمونز (${totalScore}/100 < ${threshold}): الإشارة ضعيفة إحصائياً (Z=${breakdown.returnZScore} · VolZ=${breakdown.volumeZScore} · Lag1=${breakdown.lag1Autocorr} · ER=${breakdown.efficiencyRatio} · Edge=${breakdown.patternEdgeWinRatePct}%).`;

  return {
    allowed,
    direction: dir,
    statConfidenceScore: totalScore,
    minConfidenceScore: threshold,
    breakdown,
    reasonAr,
  };
}
