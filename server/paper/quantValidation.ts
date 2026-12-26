import { PAPER_DAY_MS as day } from '../../shared/paperAccount';

export interface WeeklyReturnStats {
  weeks: number;
  medianWeeklyPct: number;
  meanWeeklyPct: number;
  winWeeksPct: number;
  bestWeekPct: number;
  worstWeekPct: number;
  p5WeeklyPct: number;
  p95WeeklyPct: number;
  sortino: number;
  weeklyReturns: number[];
}

export interface MonteCarloReport {
  paths: number;
  medianTotalPct: number;
  p5TotalPct: number;
  p95TotalPct: number;
  p95MaxDrawdownPct: number;
  var99WeeklyPct: number;
  cvar99WeeklyPct: number;
  probNegativeTotal: number;
}

export interface CscvPboReport {
  slices: number;
  combinations: number;
  pbo: number;
  medianLogit: number;
  oosDegradationRate: number;
}

export interface DeflatedSharpeReport {
  observedSharpe: number;
  expectedMaxSharpe: number;
  deflatedSharpeProb: number;
  skewness: number;
  kurtosis: number;
  trials: number;
  observations: number;
}

const round = (n: number, d = 4) => Number(n.toFixed(d));

export function percentile(sortedAsc: readonly number[], p: number): number {
  if (!sortedAsc.length) return 0;
  const idx = Math.max(0, Math.min(sortedAsc.length - 1, (sortedAsc.length - 1) * p));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

// Compute ISO UTC week key (Monday-anchored) for a timestamp.
export function utcWeekBucket(atMs: number): number {
  // 1970-01-01 was Thursday (+3 days from Monday)
  return Math.floor((atMs + 3 * day) / (7 * day));
}

// Aggregates daily equity points into strictly non-overlapping UTC weekly returns.
export function computeWeeklyStats(points: readonly { at: number; equity: number }[]): WeeklyReturnStats {
  if (points.length < 2) {
    return {
      weeks: 0, medianWeeklyPct: 0, meanWeeklyPct: 0, winWeeksPct: 0,
      bestWeekPct: 0, worstWeekPct: 0, p5WeeklyPct: 0, p95WeeklyPct: 0, sortino: 0, weeklyReturns: [],
    };
  }
  const byWeek = new Map<number, { first: number; last: number }>();
  for (const pt of points) {
    const bucket = utcWeekBucket(pt.at);
    const cur = byWeek.get(bucket);
    if (!cur) byWeek.set(bucket, { first: pt.equity, last: pt.equity });
    else cur.last = pt.equity;
  }
  const ordered = [...byWeek.entries()].sort((a, b) => a[0] - b[0]);
  const weeklyReturns: number[] = [];
  for (let i = 1; i < ordered.length; i++) {
    const prevEnd = ordered[i - 1][1].last;
    const curEnd = ordered[i][1].last;
    if (prevEnd > 0) weeklyReturns.push((curEnd / prevEnd - 1) * 100);
  }
  if (!weeklyReturns.length) {
    return {
      weeks: 0, medianWeeklyPct: 0, meanWeeklyPct: 0, winWeeksPct: 0,
      bestWeekPct: 0, worstWeekPct: 0, p5WeeklyPct: 0, p95WeeklyPct: 0, sortino: 0, weeklyReturns: [],
    };
  }
  const sorted = [...weeklyReturns].sort((a, b) => a - b);
  const mean = weeklyReturns.reduce((s, r) => s + r, 0) / weeklyReturns.length;
  const wins = weeklyReturns.filter(r => r > 0).length;
  const downsideSq = weeklyReturns.reduce((s, r) => s + (r < 0 ? r * r : 0), 0) / weeklyReturns.length;
  const downsideDev = Math.sqrt(downsideSq);
  const sortino = downsideDev > 0 ? (mean / downsideDev) * Math.sqrt(52) : 0;

  return {
    weeks: weeklyReturns.length,
    medianWeeklyPct: round(percentile(sorted, 0.5), 3),
    meanWeeklyPct: round(mean, 3),
    winWeeksPct: round((100 * wins) / weeklyReturns.length, 2),
    bestWeekPct: round(sorted[sorted.length - 1], 3),
    worstWeekPct: round(sorted[0], 3),
    p5WeeklyPct: round(percentile(sorted, 0.05), 3),
    p95WeeklyPct: round(percentile(sorted, 0.95), 3),
    sortino: round(sortino, 2),
    weeklyReturns: weeklyReturns.map(r => round(r, 4)),
  };
}

// Standard normal CDF (Abramowitz & Stegun 7.1.26, error < 1.5e-7).
export function normalCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-z * z);
  return 0.5 * (1 + sign * y);
}

// Inverse normal approximation (Acklam rational approximation) for expected max Sharpe.
function normalInv(p: number): number {
  const clamped = Math.max(1e-9, Math.min(1 - 1e-9, p));
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  if (clamped < pLow) {
    const q = Math.sqrt(-2 * Math.log(clamped));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (clamped <= pHigh) {
    const q = clamped - 0.5;
    const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const q = Math.sqrt(-2 * Math.log(1 - clamped));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

// Bailey & Lopez de Prado (2014) Deflated Sharpe Ratio (DSR).
export function computeDeflatedSharpe(dailyReturns: readonly number[], trials: number, annualFactor = 365.25): DeflatedSharpeReport {
  const n = dailyReturns.length;
  if (n < 30) {
    return { observedSharpe: 0, expectedMaxSharpe: 0, deflatedSharpeProb: 0, skewness: 0, kurtosis: 3, trials, observations: n };
  }
  const mean = dailyReturns.reduce((s, r) => s + r, 0) / n;
  const variance = dailyReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(Math.max(variance, 1e-18));
  const srNonAnn = mean / sd;
  const srAnn = srNonAnn * Math.sqrt(annualFactor);

  const m3 = dailyReturns.reduce((s, r) => s + ((r - mean) / sd) ** 3, 0) / n;
  const m4 = dailyReturns.reduce((s, r) => s + ((r - mean) / sd) ** 4, 0) / n;

  const eulerGamma = 0.5772156649;
  const effTrials = Math.max(1, trials);
  const srStarNonAnn = effTrials <= 1
    ? 0
    : ((1 - eulerGamma) * normalInv(1 - 1 / effTrials) + eulerGamma * normalInv(1 - 1 / (effTrials * Math.E))) / Math.sqrt(n);

  const denomVar = Math.max(1e-12, 1 - m3 * srNonAnn + ((m4 - 1) / 4) * srNonAnn * srNonAnn);
  const z = ((srNonAnn - srStarNonAnn) * Math.sqrt(n - 1)) / Math.sqrt(denomVar);
  const prob = normalCdf(z);

  return {
    observedSharpe: round(srAnn, 3),
    expectedMaxSharpe: round(srStarNonAnn * Math.sqrt(annualFactor), 3),
    deflatedSharpeProb: round(prob, 4),
    skewness: round(m3, 3),
    kurtosis: round(m4, 3),
    trials: effTrials,
    observations: n,
  };
}

function sharpeOf(returns: readonly number[]): number {
  if (returns.length < 5) return 0;
  const mean = returns.reduce((s, r) => s + r, 0) / returns.length;
  const v = returns.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, returns.length - 1);
  return v > 1e-18 ? mean / Math.sqrt(v) : 0;
}

function combinationsOf(n: number, k: number): number[][] {
  const out: number[][] = [];
  const cur: number[] = [];
  function bt(start: number) {
    if (cur.length === k) { out.push(cur.slice()); return; }
    for (let i = start; i <= n - (k - cur.length); i++) {
      cur.push(i);
      bt(i + 1);
      cur.pop();
    }
  }
  bt(0);
  return out;
}

// Bailey et al. (2014) Combinatorial Symmetric Cross-Validation (CSCV) Probability of Backtest Overfitting (PBO).
// matrix: array of M candidate strategy daily return series, all of equal length T.
export function computeCscvPbo(matrix: readonly (readonly number[])[], slices = 8): CscvPboReport {
  const m = matrix.length;
  if (m < 2 || slices < 4 || slices % 2 !== 0) {
    return { slices, combinations: 0, pbo: 1, medianLogit: 0, oosDegradationRate: 1 };
  }
  const t = Math.min(...matrix.map(r => r.length));
  const blockLen = Math.floor(t / slices);
  if (blockLen < 10) {
    return { slices, combinations: 0, pbo: 1, medianLogit: 0, oosDegradationRate: 1 };
  }

  const combos = combinationsOf(slices, slices / 2);
  const logits: number[] = [];
  let overfitCount = 0;
  let oosNegativeCount = 0;

  for (const isIdx of combos) {
    const isSet = new Set(isIdx);
    const oosIdx: number[] = [];
    for (let s = 0; s < slices; s++) if (!isSet.has(s)) oosIdx.push(s);

    const isScores: number[] = [];
    const oosScores: number[] = [];
    for (let strat = 0; strat < m; strat++) {
      const row = matrix[strat];
      const isData: number[] = [];
      const oosData: number[] = [];
      for (const b of isIdx) {
        const start = b * blockLen;
        for (let k = 0; k < blockLen; k++) isData.push(row[start + k]);
      }
      for (const b of oosIdx) {
        const start = b * blockLen;
        for (let k = 0; k < blockLen; k++) oosData.push(row[start + k]);
      }
      isScores.push(sharpeOf(isData));
      oosScores.push(sharpeOf(oosData));
    }

    // Identify IS winner
    let bestStrat = 0;
    for (let s = 1; s < m; s++) if (isScores[s] > isScores[bestStrat]) bestStrat = s;

    const winnerOos = oosScores[bestStrat];
    if (winnerOos <= 0) oosNegativeCount++;

    // Relative rank of IS winner among OOS scores (1..m)
    let rank = 1;
    for (let s = 0; s < m; s++) {
      if (s !== bestStrat && oosScores[s] < winnerOos) rank++;
    }
    const wBar = Math.max(1 / (m + 1), Math.min(m / (m + 1), rank / (m + 1)));
    const logit = Math.log(wBar / (1 - wBar));
    logits.push(logit);
    if (logit <= 0) overfitCount++;
  }

  logits.sort((a, b) => a - b);
  return {
    slices,
    combinations: combos.length,
    pbo: round(overfitCount / combos.length, 4),
    medianLogit: round(percentile(logits, 0.5), 4),
    oosDegradationRate: round(oosNegativeCount / combos.length, 4),
  };
}

// Deterministic mulberry32 PRNG for reproducible 10,000-path Monte Carlo weekly resampling.
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function runMonteCarloWeekly(weeklyReturnsPct: readonly number[], paths = 10_000, seed = 20261227): MonteCarloReport {
  const n = weeklyReturnsPct.length;
  if (n < 4) {
    return {
      paths: 0, medianTotalPct: 0, p5TotalPct: 0, p95TotalPct: 0,
      p95MaxDrawdownPct: 0, var99WeeklyPct: 0, cvar99WeeklyPct: 0, probNegativeTotal: 0,
    };
  }
  const rng = mulberry32(seed);
  const totals: number[] = [];
  const maxDds: number[] = [];
  let negCount = 0;

  for (let p = 0; p < paths; p++) {
    let eq = 1;
    let peak = 1;
    let dd = 0;
    for (let i = 0; i < n; i++) {
      const r = weeklyReturnsPct[Math.floor(rng() * n)] / 100;
      eq *= Math.max(0.01, 1 + r);
      if (eq > peak) peak = eq;
      const curDd = (1 - eq / peak) * 100;
      if (curDd > dd) dd = curDd;
    }
    const totPct = (eq - 1) * 100;
    if (totPct < 0) negCount++;
    totals.push(totPct);
    maxDds.push(dd);
  }
  totals.sort((a, b) => a - b);
  maxDds.sort((a, b) => a - b);

  const sortedWeeks = [...weeklyReturnsPct].sort((a, b) => a - b);
  const tailCount = Math.max(1, Math.floor(sortedWeeks.length * 0.01));
  const var99 = sortedWeeks[tailCount - 1];
  const cvar99 = sortedWeeks.slice(0, tailCount).reduce((s, r) => s + r, 0) / tailCount;

  return {
    paths,
    medianTotalPct: round(percentile(totals, 0.5), 2),
    p5TotalPct: round(percentile(totals, 0.05), 2),
    p95TotalPct: round(percentile(totals, 0.95), 2),
    p95MaxDrawdownPct: round(percentile(maxDds, 0.95), 2),
    var99WeeklyPct: round(var99, 3),
    cvar99WeeklyPct: round(cvar99, 3),
    probNegativeTotal: round(negCount / paths, 4),
  };
}
