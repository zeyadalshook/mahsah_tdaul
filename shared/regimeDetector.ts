// Shared Market Regime Detector (كاشف نظام السوق)
// Classifies market state using ADX(14), ATR Percentile (90d), and EMA 20/50/200 alignment.
// Used identically by Express server (/api/regime/:symbol), AutoTraderEngine, and React UI.

export type MarketRegimeType =
  | 'TRENDING_BULL'
  | 'TRENDING_BEAR'
  | 'RANGING_CHOP'
  | 'HIGH_VOL_CRASH';

export interface RegimeCandle {
  time?: number | string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface MarketRegimeResult {
  symbol: string;
  timeframe: string;
  regime: MarketRegimeType;
  labelAr: string;
  shortLabelAr: string;
  descriptionAr: string;
  badgeColor: 'emerald' | 'rose' | 'amber' | 'red';
  adx14: number;
  plusDi14: number;
  minusDi14: number;
  atr14: number;
  atrPct: number;
  atrPercentile90d: number;
  candleRangeRatio: number;
  ema20: number;
  ema50: number;
  ema200: number;
  emaAlignment: 'BULLISH' | 'BEARISH' | 'MIXED';
  allowTrendAutoEntry: boolean;
  riskMultiplier: number; // 1.0 normal, 0.5 in HIGH_VOL_CRASH, 0.0 trend block in RANGING_CHOP
  confidencePct: number;
  dataSource: 'live' | 'fallback';
  evaluatedAt: string;
}

export interface RegimeGateEvaluation {
  allowed: boolean;
  riskMultiplier: number;
  reasonAr: string;
  regime: MarketRegimeType;
}

function round(val: number, digits = 2): number {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

export function computeEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

export function computeWilderAtrSeries(candles: RegimeCandle[], period = 14): number[] {
  if (candles.length === 0) return [];
  const trs: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (i === 0) {
      trs.push(Math.max(0, c.high - c.low));
    } else {
      const prevClose = candles[i - 1].close;
      trs.push(
        Math.max(
          c.high - c.low,
          Math.abs(c.high - prevClose),
          Math.abs(c.low - prevClose)
        )
      );
    }
  }

  const out: number[] = new Array(candles.length).fill(0);
  if (candles.length < period) {
    let sum = 0;
    for (let i = 0; i < candles.length; i++) {
      sum += trs[i];
      out[i] = sum / (i + 1);
    }
    return out;
  }

  let initial = 0;
  for (let i = 0; i < period; i++) initial += trs[i];
  out[period - 1] = initial / period;
  for (let i = 0; i < period - 1; i++) out[i] = out[period - 1];

  for (let i = period; i < candles.length; i++) {
    out[i] = (out[i - 1] * (period - 1) + trs[i]) / period;
  }
  return out;
}

export function computeAdx14(candles: RegimeCandle[], period = 14): {
  adx: number;
  plusDi: number;
  minusDi: number;
} {
  if (candles.length < period + 2) {
    return { adx: 15, plusDi: 20, minusDi: 20 };
  }

  const trList: number[] = [];
  const plusDmList: number[] = [];
  const minusDmList: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    trList.push(tr);
    plusDmList.push(plusDm);
    minusDmList.push(minusDm);
  }

  let smoothTr = 0;
  let smoothPlus = 0;
  let smoothMinus = 0;
  for (let i = 0; i < period; i++) {
    smoothTr += trList[i];
    smoothPlus += plusDmList[i];
    smoothMinus += minusDmList[i];
  }

  const dxValues: number[] = [];
  let lastPlusDi = 0;
  let lastMinusDi = 0;

  for (let i = period; i < trList.length; i++) {
    if (i > period) {
      smoothTr = smoothTr - smoothTr / period + trList[i];
      smoothPlus = smoothPlus - smoothPlus / period + plusDmList[i];
      smoothMinus = smoothMinus - smoothMinus / period + minusDmList[i];
    }
    const plusDi = smoothTr > 0 ? (smoothPlus / smoothTr) * 100 : 0;
    const minusDi = smoothTr > 0 ? (smoothMinus / smoothTr) * 100 : 0;
    const diSum = plusDi + minusDi;
    const dx = diSum > 0 ? (Math.abs(plusDi - minusDi) / diSum) * 100 : 0;
    dxValues.push(dx);
    lastPlusDi = plusDi;
    lastMinusDi = minusDi;
  }

  if (dxValues.length === 0) {
    return { adx: 15, plusDi: round(lastPlusDi), minusDi: round(lastMinusDi) };
  }

  let adx: number;
  if (dxValues.length < period) {
    adx = dxValues.reduce((a, b) => a + b, 0) / dxValues.length;
  } else {
    adx = dxValues.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < dxValues.length; i++) {
      adx = (adx * (period - 1) + dxValues[i]) / period;
    }
  }

  return {
    adx: round(Math.max(0, Math.min(100, adx))),
    plusDi: round(lastPlusDi),
    minusDi: round(lastMinusDi),
  };
}

function getWindowBarsFor90Days(timeframe: string): number {
  const tf = (timeframe || '4h').toLowerCase();
  if (tf === '15m') return 90 * 96;
  if (tf === '1h') return 90 * 24;
  if (tf === '4h') return 90 * 6; // 540 bars; clamped to available length
  if (tf === '1w') return 26;
  return 90; // 1d default
}

export function detectMarketRegime(
  candles: RegimeCandle[],
  options: {
    symbol?: string;
    timeframe?: string;
    dataSource?: 'live' | 'fallback';
  } = {}
): MarketRegimeResult {
  const symbol = (options.symbol || 'BTC').toUpperCase();
  const timeframe = options.timeframe || '4h';
  const dataSource = options.dataSource || 'live';
  const evaluatedAt = new Date().toISOString();

  if (!Array.isArray(candles) || candles.length < 25) {
    return {
      symbol,
      timeframe,
      regime: 'RANGING_CHOP',
      labelAr: 'نطاق عرضي متذبذب (بيانات محدودة)',
      shortLabelAr: 'عرضي / تذبذب',
      descriptionAr: 'عدد الشموع غير كافٍ لحساب نظام السوق بدقة — تم تفعيل وضع الحذر ومنع صفقات الاختراق التلقائية.',
      badgeColor: 'amber',
      adx14: 15,
      plusDi14: 15,
      minusDi14: 15,
      atr14: 0,
      atrPct: 0,
      atrPercentile90d: 50,
      candleRangeRatio: 1,
      ema20: candles?.[candles.length - 1]?.close ?? 0,
      ema50: candles?.[candles.length - 1]?.close ?? 0,
      ema200: candles?.[candles.length - 1]?.close ?? 0,
      emaAlignment: 'MIXED',
      allowTrendAutoEntry: false,
      riskMultiplier: 0.5,
      confidencePct: 40,
      dataSource: 'fallback',
      evaluatedAt,
    };
  }

  const closes = candles.map((c) => c.close);
  const lastClose = closes[closes.length - 1];
  const ema20Arr = computeEmaSeries(closes, 20);
  const ema50Arr = computeEmaSeries(closes, 50);
  const ema200Arr = computeEmaSeries(closes, Math.min(200, Math.max(50, closes.length)));
  const ema20 = ema20Arr[ema20Arr.length - 1];
  const ema50 = ema50Arr[ema50Arr.length - 1];
  const ema200 = ema200Arr[ema200Arr.length - 1];

  const atrSeries = computeWilderAtrSeries(candles, 14);
  const atr14 = atrSeries[atrSeries.length - 1] || 0;
  const atrPct = lastClose > 0 ? (atr14 / lastClose) * 100 : 0;

  // ATR % percentile over 90-day lookback window (or full available candles)
  const atrPctSeries = atrSeries.map((a, idx) =>
    candles[idx].close > 0 ? (a / candles[idx].close) * 100 : 0
  );
  const lookbackCount = Math.min(atrPctSeries.length, getWindowBarsFor90Days(timeframe));
  const recentAtrPcts = atrPctSeries.slice(-lookbackCount);
  const lessOrEqual = recentAtrPcts.filter((v) => v <= atrPct).length;
  const atrPercentile90d = recentAtrPcts.length > 0
    ? round((lessOrEqual / recentAtrPcts.length) * 100, 1)
    : 50;

  // Candle range expansion vs median recent range (last 30 candles)
  const rangeWindow = candles.slice(-Math.min(30, candles.length)).map((c) => Math.max(0, c.high - c.low));
  const sortedRanges = [...rangeWindow].sort((a, b) => a - b);
  const medianRange = sortedRanges[Math.floor(sortedRanges.length / 2)] || 1;
  const recent3AvgRange =
    rangeWindow.slice(-3).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(3, rangeWindow.length));
  const candleRangeRatio = medianRange > 0 ? round(recent3AvgRange / medianRange, 2) : 1;

  const { adx, plusDi, minusDi } = computeAdx14(candles, 14);

  const emaAlignment: 'BULLISH' | 'BEARISH' | 'MIXED' =
    ema20 > ema50 && ema50 >= ema200 && lastClose >= ema50
      ? 'BULLISH'
      : ema20 < ema50 && ema50 <= ema200 && lastClose <= ema50
      ? 'BEARISH'
      : 'MIXED';

  // Classification priority:
  // 1) HIGH_VOL_CRASH: ATR percentile >= 90% with sharp candle expansion
  if (atrPercentile90d >= 90 && (candleRangeRatio >= 1.35 || atrPct >= 4.0)) {
    return {
      symbol,
      timeframe,
      regime: 'HIGH_VOL_CRASH',
      labelAr: 'تقلب حاد / انهيار سعري (HIGH_VOL_CRASH)',
      shortLabelAr: 'تقلب حاد (×0.5 مخاطرة)',
      descriptionAr: `نسبة مئوية للـ ATR عند ${atrPercentile90d}% مع اتساع شموع ${candleRangeRatio}× عن المعتاد. تم تقليص المخاطرة تلقائياً إلى النصف لحماية رأس المال.`,
      badgeColor: 'red',
      adx14: adx,
      plusDi14: plusDi,
      minusDi14: minusDi,
      atr14: round(atr14, 6),
      atrPct: round(atrPct, 2),
      atrPercentile90d,
      candleRangeRatio,
      ema20: round(ema20, 6),
      ema50: round(ema50, 6),
      ema200: round(ema200, 6),
      emaAlignment,
      allowTrendAutoEntry: true,
      riskMultiplier: 0.5,
      confidencePct: Math.min(98, Math.round(70 + (atrPercentile90d - 90) * 2.5)),
      dataSource,
      evaluatedAt,
    };
  }

  // 2) TRENDING_BULL / TRENDING_BEAR: ADX >= 25 and clear EMA alignment
  if (adx >= 25 && emaAlignment === 'BULLISH') {
    return {
      symbol,
      timeframe,
      regime: 'TRENDING_BULL',
      labelAr: 'اتجاه صاعد واضح (TRENDING_BULL)',
      shortLabelAr: 'اتجاه صاعد',
      descriptionAr: `ADX(14) = ${adx} (≥ 25) مع محاذاة صاعدة كاملة للمتوسطات EMA 20 > 50 > 200. البيئة مناسبة لاستراتيجيات الاختراق والمتابعة.`,
      badgeColor: 'emerald',
      adx14: adx,
      plusDi14: plusDi,
      minusDi14: minusDi,
      atr14: round(atr14, 6),
      atrPct: round(atrPct, 2),
      atrPercentile90d,
      candleRangeRatio,
      ema20: round(ema20, 6),
      ema50: round(ema50, 6),
      ema200: round(ema200, 6),
      emaAlignment,
      allowTrendAutoEntry: true,
      riskMultiplier: 1.0,
      confidencePct: Math.min(96, Math.round(62 + (adx - 25) * 1.2)),
      dataSource,
      evaluatedAt,
    };
  }

  if (adx >= 25 && emaAlignment === 'BEARISH') {
    return {
      symbol,
      timeframe,
      regime: 'TRENDING_BEAR',
      labelAr: 'اتجاه هابط واضح (TRENDING_BEAR)',
      shortLabelAr: 'اتجاه هابط',
      descriptionAr: `ADX(14) = ${adx} (≥ 25) مع محاذاة هابطة للمتوسطات EMA 20 < 50 < 200. اتجاه هابط نشط يتطلب حذراً مع صفقات الشراء.`,
      badgeColor: 'rose',
      adx14: adx,
      plusDi14: plusDi,
      minusDi14: minusDi,
      atr14: round(atr14, 6),
      atrPct: round(atrPct, 2),
      atrPercentile90d,
      candleRangeRatio,
      ema20: round(ema20, 6),
      ema50: round(ema50, 6),
      ema200: round(ema200, 6),
      emaAlignment,
      allowTrendAutoEntry: true,
      riskMultiplier: 1.0,
      confidencePct: Math.min(96, Math.round(62 + (adx - 25) * 1.2)),
      dataSource,
      evaluatedAt,
    };
  }

  // 3) RANGING_CHOP: ADX < 20 or intertwined EMAs
  return {
    symbol,
    timeframe,
    regime: 'RANGING_CHOP',
    labelAr: 'سوق عرضي متذبذب (RANGING_CHOP)',
    shortLabelAr: 'عرضي — منع الترند',
    descriptionAr:
      adx < 20
        ? `ADX(14) = ${adx} (< 20) يشير لضعف الاتجاه وحركة عرضية. تم منع البوت الآلي من فتح صفقات الاختراق والترند تلقائياً.`
        : `تداخل في متوسطات EMA (${emaAlignment}) رغم ADX = ${adx}. تم تصنيف السوق كعرضي متذبذب لتجنب الإشارات الكاذبة.`,
    badgeColor: 'amber',
    adx14: adx,
    plusDi14: plusDi,
    minusDi14: minusDi,
    atr14: round(atr14, 6),
    atrPct: round(atrPct, 2),
    atrPercentile90d,
    candleRangeRatio,
    ema20: round(ema20, 6),
    ema50: round(ema50, 6),
    ema200: round(ema200, 6),
    emaAlignment,
    allowTrendAutoEntry: false,
    riskMultiplier: 1.0,
    confidencePct: adx < 20 ? Math.min(92, Math.round(65 + (20 - adx) * 1.5)) : 58,
    dataSource,
    evaluatedAt,
  };
}

/**
 * Pure gating helper invoked by AutoTraderEngine before executing automated entries.
 */
export function evaluateRegimeGate(
  regimeResult: Pick<MarketRegimeResult, 'regime' | 'adx14' | 'atrPercentile90d' | 'labelAr'> | null | undefined,
  decisionType: 'ENTER_LONG' | 'ENTER_SHORT' | 'EXIT' | 'STAY_OUT' | 'HOLD'
): RegimeGateEvaluation {
  if (!regimeResult || (decisionType !== 'ENTER_LONG' && decisionType !== 'ENTER_SHORT')) {
    return {
      allowed: true,
      riskMultiplier: 1.0,
      reasonAr: 'لا يوجد قيد نظام سوق على هذا القرار.',
      regime: regimeResult?.regime ?? 'TRENDING_BULL',
    };
  }

  if (regimeResult.regime === 'RANGING_CHOP') {
    return {
      allowed: false,
      riskMultiplier: 0,
      regime: 'RANGING_CHOP',
      reasonAr: `حجب تلقائي بسبب نظام السوق (RANGING_CHOP · ADX=${regimeResult.adx14}): ممنوع فتح صفقات اختراق/ترند أثناء التذبذب العرضي.`,
    };
  }

  if (regimeResult.regime === 'TRENDING_BEAR' && decisionType === 'ENTER_LONG') {
    return {
      allowed: false,
      riskMultiplier: 0,
      regime: 'TRENDING_BEAR',
      reasonAr: `حجب شراء Spot-Only أثناء TRENDING_BEAR (ADX=${regimeResult.adx14}): المنصة لا تفتح Long عكس اتجاه هابط واضح.`,
    };
  }

  if (regimeResult.regime === 'HIGH_VOL_CRASH') {
    return {
      allowed: true,
      riskMultiplier: 0.5,
      regime: 'HIGH_VOL_CRASH',
      reasonAr: `تحذير تقلب حاد (HIGH_VOL_CRASH · ATR% Rank ${regimeResult.atrPercentile90d}%): تم تقليص حجم المخاطرة تلقائياً للنصف (50%).`,
    };
  }

  return {
    allowed: true,
    riskMultiplier: 1.0,
    regime: regimeResult.regime,
    reasonAr: `نظام السوق يدعم التنفيذ (${regimeResult.labelAr}).`,
  };
}
