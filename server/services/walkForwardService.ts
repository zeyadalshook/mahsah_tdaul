// Walk-Forward Out-of-Sample & Seeded Monte Carlo Simulation Service
// Prevents overfitting by optimizing strictly on In-Sample windows and testing on unseen OOS windows.

export interface WfCandle {
  time: number | string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface WalkForwardWindowResult {
  windowIndex: number;
  inSampleBars: number;
  outOfSampleBars: number;
  inSampleStart: string;
  inSampleEnd: string;
  outOfSampleStart: string;
  outOfSampleEnd: string;
  bestParams: {
    fastEma: number;
    slowEma: number;
    rsiMax: number;
  };
  isReturnPct: number;
  oosReturnPct: number;
  isTrades: number;
  oosTrades: number;
  isSharpe: number;
  oosSharpe: number;
  oosMaxDrawdownPct: number;
  windowEfficiencyPct: number;
}

export interface MonteCarloBin {
  label: string;
  minPct: number;
  maxPct: number;
  count: number;
  pctOfRuns: number;
}

export interface MonteCarloSummary {
  iterations: number;
  seed: number;
  tradesCount: number;
  medianFinalReturnPct: number;
  p5FinalReturnPct: number;
  p95FinalReturnPct: number;
  meanMaxDrawdownPct: number;
  p95MaxDrawdownPct: number; // Worst realistic drawdown at 95% confidence
  worstMaxDrawdownPct: number;
  probabilityOfLossPct: number; // % of runs ending with total return < 0
  returnHistogram: MonteCarloBin[];
  drawdownHistogram: MonteCarloBin[];
}

export interface WalkForwardFullReport {
  symbol: string;
  timeframe: string;
  windowsCount: number;
  totalBars: number;
  feePctPerSide: number;
  windows: WalkForwardWindowResult[];
  avgInSampleReturnPct: number;
  avgOutOfSampleReturnPct: number;
  walkForwardEfficiencyPct: number; // WFE %
  isOverfitted: boolean;
  overfittingReasonAr: string;
  combinedOosTradesCount: number;
  combinedOosReturnPct: number;
  combinedOosMaxDrawdownPct: number;
  tradeReturnsPct: number[];
  monteCarlo: MonteCarloSummary;
  dataSource: 'live' | 'fallback';
  evaluatedAt: string;
}

function round(val: number, digits = 2): number {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

/** Deterministic PRNG (Mulberry32) so Monte Carlo results are 100% reproducible with a fixed seed */
export function createSeededRng(seed = 42): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function computeEma(closes: number[], period: number): number[] {
  if (closes.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [closes[0]];
  for (let i = 1; i < closes.length; i++) {
    out.push(closes[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function computeRsi(closes: number[], period = 14): number[] {
  const out = new Array(closes.length).fill(50);
  if (closes.length < period + 1) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function simulateWindowStrategy(
  candles: WfCandle[],
  params: { fastEma: number; slowEma: number; rsiMax: number },
  feePctPerSide: number
): {
  totalReturnPct: number;
  maxDrawdownPct: number;
  sharpe: number;
  tradeReturnsPct: number[];
} {
  if (candles.length < params.slowEma + 5) {
    return { totalReturnPct: 0, maxDrawdownPct: 0, sharpe: 0, tradeReturnsPct: [] };
  }

  const closes = candles.map((c) => c.close);
  const fast = computeEma(closes, params.fastEma);
  const slow = computeEma(closes, params.slowEma);
  const rsi = computeRsi(closes, 14);
  const roundTripFee = (feePctPerSide * 2) / 100;

  let inPos = false;
  let entryPrice = 0;
  let equity = 100;
  let peak = 100;
  let maxDd = 0;
  const tradeReturnsPct: number[] = [];

  for (let i = params.slowEma; i < candles.length - 1; i++) {
    const nextOpen = candles[i + 1].open || candles[i].close;
    const crossUp = fast[i] > slow[i] && fast[i - 1] <= slow[i - 1];
    const crossDown = fast[i] < slow[i] || rsi[i] >= 78;

    if (!inPos && crossUp && rsi[i] <= params.rsiMax) {
      inPos = true;
      entryPrice = nextOpen;
    } else if (inPos && crossDown) {
      const rawRet = entryPrice > 0 ? (nextOpen - entryPrice) / entryPrice : 0;
      const netRet = rawRet - roundTripFee;
      tradeReturnsPct.push(round(netRet * 100, 3));
      equity *= 1 + netRet;
      if (equity > peak) peak = equity;
      const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
      inPos = false;
    }
  }

  if (inPos && entryPrice > 0) {
    const lastClose = candles[candles.length - 1].close;
    const netRet = (lastClose - entryPrice) / entryPrice - roundTripFee;
    tradeReturnsPct.push(round(netRet * 100, 3));
    equity *= 1 + netRet;
    if (equity > peak) peak = equity;
    const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  }

  let sharpe = 0;
  if (tradeReturnsPct.length >= 2) {
    const mean = tradeReturnsPct.reduce((s, r) => s + r, 0) / tradeReturnsPct.length;
    const variance =
      tradeReturnsPct.reduce((s, r) => s + Math.pow(r - mean, 2), 0) / (tradeReturnsPct.length - 1);
    const std = Math.sqrt(variance);
    sharpe = std > 0 ? round((mean / std) * Math.sqrt(tradeReturnsPct.length), 2) : 0;
  }

  return {
    totalReturnPct: round(equity - 100, 2),
    maxDrawdownPct: round(maxDd, 2),
    sharpe,
    tradeReturnsPct,
  };
}

function buildHistogram(values: number[], binsCount = 10): MonteCarloBin[] {
  if (values.length === 0) return [];
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(0.01, maxVal - minVal);
  const step = span / binsCount;
  const counts = new Array(binsCount).fill(0);
  for (const v of values) {
    const idx = Math.min(binsCount - 1, Math.max(0, Math.floor((v - minVal) / step)));
    counts[idx]++;
  }
  return counts.map((c, i) => {
    const lo = minVal + i * step;
    const hi = lo + step;
    return {
      label: `${round(lo, 1)}%`,
      minPct: round(lo, 2),
      maxPct: round(hi, 2),
      count: c,
      pctOfRuns: round((c / values.length) * 100, 1),
    };
  });
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.floor((p / 100) * (sortedAsc.length - 1)))
  );
  return sortedAsc[idx];
}

/**
 * Runs a deterministic seeded Monte Carlo reshuffling simulation (default 1,000 iterations)
 * on a series of trade percentage returns.
 */
export function runMonteCarloSimulation(
  tradeReturnsPct: number[],
  options: { iterations?: number; seed?: number } = {}
): MonteCarloSummary {
  const iterations = Math.max(100, Math.min(5000, Math.floor(options.iterations ?? 1000)));
  const seed = options.seed ?? 42;
  const cleanReturns = tradeReturnsPct.filter((v) => Number.isFinite(v));

  if (cleanReturns.length === 0) {
    return {
      iterations,
      seed,
      tradesCount: 0,
      medianFinalReturnPct: 0,
      p5FinalReturnPct: 0,
      p95FinalReturnPct: 0,
      meanMaxDrawdownPct: 0,
      p95MaxDrawdownPct: 0,
      worstMaxDrawdownPct: 0,
      probabilityOfLossPct: 0,
      returnHistogram: [],
      drawdownHistogram: [],
    };
  }

  const rng = createSeededRng(seed);
  const finalReturns: number[] = [];
  const maxDrawdowns: number[] = [];
  let losingRuns = 0;

  for (let run = 0; run < iterations; run++) {
    // Fisher-Yates shuffle
    const seq = cleanReturns.slice();
    for (let i = seq.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = seq[i];
      seq[i] = seq[j];
      seq[j] = tmp;
    }

    let eq = 100;
    let peak = 100;
    let maxDd = 0;
    for (const rPct of seq) {
      eq *= Math.max(0.05, 1 + rPct / 100);
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
    }
    const totalRet = eq - 100;
    if (totalRet < 0) losingRuns++;
    finalReturns.push(totalRet);
    maxDrawdowns.push(maxDd);
  }

  const sortedRet = [...finalReturns].sort((a, b) => a - b);
  const sortedDd = [...maxDrawdowns].sort((a, b) => a - b);
  const meanMaxDd = maxDrawdowns.reduce((s, d) => s + d, 0) / maxDrawdowns.length;

  return {
    iterations,
    seed,
    tradesCount: cleanReturns.length,
    medianFinalReturnPct: round(percentile(sortedRet, 50), 2),
    p5FinalReturnPct: round(percentile(sortedRet, 5), 2),
    p95FinalReturnPct: round(percentile(sortedRet, 95), 2),
    meanMaxDrawdownPct: round(meanMaxDd, 2),
    p95MaxDrawdownPct: round(percentile(sortedDd, 95), 2),
    worstMaxDrawdownPct: round(sortedDd[sortedDd.length - 1] ?? 0, 2),
    probabilityOfLossPct: round((losingRuns / iterations) * 100, 1),
    returnHistogram: buildHistogram(finalReturns, 10),
    drawdownHistogram: buildHistogram(maxDrawdowns, 10),
  };
}

function formatCandleDate(t: number | string): string {
  if (typeof t === 'string') return t.slice(0, 10);
  const ms = t > 1e12 ? t : t * 1000;
  const d = new Date(ms);
  return isNaN(d.getTime()) ? String(t) : d.toISOString().slice(0, 10);
}

const PARAM_GRID: Array<{ fastEma: number; slowEma: number; rsiMax: number }> = [
  { fastEma: 8, slowEma: 21, rsiMax: 65 },
  { fastEma: 10, slowEma: 26, rsiMax: 68 },
  { fastEma: 12, slowEma: 34, rsiMax: 70 },
  { fastEma: 14, slowEma: 40, rsiMax: 62 },
  { fastEma: 20, slowEma: 50, rsiMax: 68 },
];

export function runWalkForwardAnalysis(
  candles: WfCandle[],
  options: {
    symbol?: string;
    timeframe?: string;
    windowsCount?: number;
    feePctPerSide?: number;
    monteCarloIterations?: number;
    seed?: number;
    dataSource?: 'live' | 'fallback';
  } = {}
): WalkForwardFullReport {
  const symbol = (options.symbol || 'BTC').toUpperCase();
  const timeframe = options.timeframe || '4h';
  const windowsCount = Math.max(4, Math.min(6, Math.floor(options.windowsCount ?? 5)));
  const feePctPerSide = Math.max(0.02, Math.min(0.5, options.feePctPerSide ?? 0.1));
  const dataSource = options.dataSource || 'live';

  const clean = (candles || []).filter(
    (c) => Number.isFinite(c.close) && c.close > 0 && Number.isFinite(c.open)
  );

  // Rolling segments: each window takes an IS slice followed strictly by an unseen OOS slice
  const minRequired = 120;
  const totalBars = clean.length;
  const effectiveWindows = totalBars >= minRequired ? windowsCount : Math.max(1, Math.min(windowsCount, 4));
  const oosSize = Math.max(15, Math.floor((totalBars * 0.45) / effectiveWindows));
  const isSize = Math.max(45, Math.floor(oosSize * 2.0));

  const windows: WalkForwardWindowResult[] = [];
  const allOosTradeReturns: number[] = [];

  for (let w = 0; w < effectiveWindows; w++) {
    const oosEnd = totalBars - (effectiveWindows - 1 - w) * oosSize;
    const oosStart = Math.max(0, oosEnd - oosSize);
    const isStart = Math.max(0, oosStart - isSize);
    const isSlice = clean.slice(isStart, oosStart);
    const oosSlice = clean.slice(oosStart, oosEnd);

    if (isSlice.length < 30 || oosSlice.length < 10) continue;

    // 1. Optimize strictly on In-Sample
    let bestParams = PARAM_GRID[0];
    let bestScore = -Infinity;
    let bestIsStats = simulateWindowStrategy(isSlice, bestParams, feePctPerSide);

    for (const candidate of PARAM_GRID) {
      const stats = simulateWindowStrategy(isSlice, candidate, feePctPerSide);
      // Balanced objective: return minus drawdown penalty
      const score = stats.totalReturnPct - stats.maxDrawdownPct * 0.4;
      if (score > bestScore) {
        bestScore = score;
        bestParams = candidate;
        bestIsStats = stats;
      }
    }

    // 2. Evaluate strictly untouched on Out-of-Sample
    const oosStats = simulateWindowStrategy(oosSlice, bestParams, feePctPerSide);
    allOosTradeReturns.push(...oosStats.tradeReturnsPct);

    // Annualize-equivalent ratio per bar for fair IS vs OOS WFE
    const isPerBar = isSlice.length > 0 ? bestIsStats.totalReturnPct / isSlice.length : 0;
    const oosPerBar = oosSlice.length > 0 ? oosStats.totalReturnPct / oosSlice.length : 0;
    const rawEff =
      Math.abs(isPerBar) > 1e-6
        ? (oosPerBar / Math.max(0.0001, Math.abs(isPerBar))) * 100
        : oosStats.totalReturnPct > 0
        ? 100
        : 0;
    const windowEfficiencyPct = round(Math.max(-200, Math.min(250, rawEff)), 1);

    windows.push({
      windowIndex: w + 1,
      inSampleBars: isSlice.length,
      outOfSampleBars: oosSlice.length,
      inSampleStart: formatCandleDate(isSlice[0].time),
      inSampleEnd: formatCandleDate(isSlice[isSlice.length - 1].time),
      outOfSampleStart: formatCandleDate(oosSlice[0].time),
      outOfSampleEnd: formatCandleDate(oosSlice[oosSlice.length - 1].time),
      bestParams,
      isReturnPct: bestIsStats.totalReturnPct,
      oosReturnPct: oosStats.totalReturnPct,
      isTrades: bestIsStats.tradeReturnsPct.length,
      oosTrades: oosStats.tradeReturnsPct.length,
      isSharpe: bestIsStats.sharpe,
      oosSharpe: oosStats.sharpe,
      oosMaxDrawdownPct: oosStats.maxDrawdownPct,
      windowEfficiencyPct,
    });
  }

  const avgIs =
    windows.length > 0
      ? round(windows.reduce((s, w) => s + w.isReturnPct, 0) / windows.length, 2)
      : 0;
  const avgOos =
    windows.length > 0
      ? round(windows.reduce((s, w) => s + w.oosReturnPct, 0) / windows.length, 2)
      : 0;

  // Overall Walk-Forward Efficiency % (normalized per bar)
  const totalIsBars = windows.reduce((s, w) => s + w.inSampleBars, 0);
  const totalOosBars = windows.reduce((s, w) => s + w.outOfSampleBars, 0);
  const totalIsRet = windows.reduce((s, w) => s + w.isReturnPct, 0);
  const totalOosRet = windows.reduce((s, w) => s + w.oosReturnPct, 0);
  const isRate = totalIsBars > 0 ? totalIsRet / totalIsBars : 0;
  const oosRate = totalOosBars > 0 ? totalOosRet / totalOosBars : 0;

  const wfePct =
    isRate > 0.00001
      ? round(Math.max(-200, Math.min(250, (oosRate / isRate) * 100)), 1)
      : oosRate > 0
      ? 100
      : 0;

  // Compounded combined OOS equity curve
  let eq = 100;
  let peak = 100;
  let maxDd = 0;
  for (const r of allOosTradeReturns) {
    eq *= Math.max(0.05, 1 + r / 100);
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
  }

  const isOverfitted = wfePct < 50 || (avgIs > 0 && avgOos < 0);
  const overfittingReasonAr = isOverfitted
    ? `تم رصد احتمال Overfitting: كفاءة Out-of-Sample (${wfePct}%) أقل من 50%${
        avgIs > 0 && avgOos < 0 ? ' مع تحوّل العائد إلى سالب خارج عينة التدريب' : ''
      }.`
    : `الأداء متماسك خارج عينة التدريب (WFE = ${wfePct}% ≥ 50%) — مؤشر منخفض على الإفراط في التخصيص (Overfitting).`;

  const monteCarlo = runMonteCarloSimulation(allOosTradeReturns, {
    iterations: options.monteCarloIterations ?? 1000,
    seed: options.seed ?? 42,
  });

  return {
    symbol,
    timeframe,
    windowsCount: windows.length,
    totalBars,
    feePctPerSide,
    windows,
    avgInSampleReturnPct: avgIs,
    avgOutOfSampleReturnPct: avgOos,
    walkForwardEfficiencyPct: wfePct,
    isOverfitted,
    overfittingReasonAr,
    combinedOosTradesCount: allOosTradeReturns.length,
    combinedOosReturnPct: round(eq - 100, 2),
    combinedOosMaxDrawdownPct: round(maxDd, 2),
    tradeReturnsPct: allOosTradeReturns,
    monteCarlo,
    dataSource,
    evaluatedAt: new Date().toISOString(),
  };
}
