// IFP (Indicator of Flow Patterns) Mathematical Engine & Confirmation Filter
// يقيس تدفقات البيتكوين بين المنصات الفورية (Spot) ومنصات المشتقات (Derivatives)
// ويُستخدم حصراً كـ فلتر تأكيدي (Confirmation Filter) مع إشارات السعر والسيولة.

export interface IfpRawInputRecord {
  /** ISO date string 'YYYY-MM-DD' or Unix seconds */
  date: string | number;
  /** BTC volume flowing into Derivatives exchanges */
  derivativesInflow?: number;
  /** BTC volume flowing out of Derivatives exchanges */
  derivativesOutflow?: number;
  /** BTC volume flowing into/from Spot exchanges (optional) */
  spotFlow?: number;
  /** Spot exchange BTC reserve or baseline liquidity (optional) */
  spotReserve?: number;
  /** Pre-computed Spot/Derivatives Flow Ratio or CryptoQuant IFP value if provided directly */
  spotDerivativesRatio?: number;
  /** Optional BTC price for reference */
  btcPrice?: number;
}

export interface IfpSeriesPoint {
  time: string; // 'YYYY-MM-DD' required by lightweight-charts
  timestamp: number;
  derivativesInflow: number;
  derivativesOutflow: number;
  spotFlow: number;
  ifp: number;
  sma90: number | null;
  spread: number | null; // IFP - IFP_SMA_90
  spreadChange: number | null; // spread[t] - spread[t-1]
  spreadRoC3d: number | null; // (spread[t] - spread[t-3]) / 3
  spreadPct: number | null; // (spread / |sma90|) * 100
  btcPrice?: number;
}

export type IfpSignalType =
  | 'BULLISH'
  | 'BEARISH'
  | 'REVERSAL_ALERT_BULLISH'
  | 'REVERSAL_ALERT_BEARISH'
  | 'CROSSOVER_BULLISH'
  | 'CROSSUNDER_BEARISH'
  | 'NEUTRAL';

export type IfpGapState = 'WIDENING_UP' | 'WIDENING_DOWN' | 'CONVERGING' | 'FLAT' | 'INSUFFICIENT_DATA';

export interface IfpEventMarker {
  time: string;
  type: 'CROSSOVER_BULLISH' | 'CROSSUNDER_BEARISH' | 'CONVERGENCE_ALERT';
  labelAr: string;
  ifp: number;
  sma90: number;
  spread: number;
}

export interface IfpAnalysisResult {
  series: IfpSeriesPoint[];
  smaPeriod: number;
  validSmaCount: number;
  latest: IfpSeriesPoint | null;
  previous: IfpSeriesPoint | null;
  signal: IfpSignalType;
  signalLabelAr: string;
  signalDescriptionAr: string;
  gapState: IfpGapState;
  gapStateLabelAr: string;
  isDiverging: boolean;
  isConverging: boolean;
  crossoverDetected: 'BULLISH' | 'BEARISH' | null;
  recentEvents: IfpEventMarker[];
  sourceName: string;
}

export type IfpConfirmationStatus =
  | 'CONFIRMED'
  | 'CONTRADICTED'
  | 'REVERSAL_WARNING'
  | 'NEUTRAL';

export interface IfpConfirmationResult {
  status: IfpConfirmationStatus;
  statusLabelAr: string;
  confidenceAdjustment: number; // -12 to +10
  allowsHighConviction: boolean;
  summaryAr: string;
  signalType: IfpSignalType;
  ifpValue: number | null;
  sma90Value: number | null;
  spreadValue: number | null;
}

function toIsoDate(dateInput: string | number): { dateStr: string; ts: number } {
  if (typeof dateInput === 'number') {
    const ms = dateInput > 1e12 ? dateInput : dateInput * 1000;
    const d = new Date(ms);
    const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate()
    ).padStart(2, '0')}`;
    return { dateStr, ts: Math.floor(d.getTime() / 1000) };
  }

  const trimmed = String(dateInput || '').trim();
  // Support YYYY-MM-DD or YYYY/MM/DD or ISO string
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed);
    const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate()
    ).padStart(2, '0')}`;
    return { dateStr, ts: Math.floor(d.getTime() / 1000) };
  }

  const fallback = new Date();
  const dateStr = `${fallback.getUTCFullYear()}-${String(fallback.getUTCMonth() + 1).padStart(2, '0')}-${String(
    fallback.getUTCDate()
  ).padStart(2, '0')}`;
  return { dateStr, ts: Math.floor(fallback.getTime() / 1000) };
}

function roundTo(val: number, decimals = 4): number {
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

/**
 * Computes raw IFP (Indicator of Flow Patterns) value for a single observation.
 * Higher IFP reflects relatively heavier BTC inflow into Derivatives vs Spot / Outflow
 * (historically associated with risk-on positioning on derivatives venues).
 */
export function computeRawIfpValue(record: IfpRawInputRecord): number {
  if (
    typeof record.spotDerivativesRatio === 'number' &&
    Number.isFinite(record.spotDerivativesRatio) &&
    record.spotDerivativesRatio > 0
  ) {
    return record.spotDerivativesRatio;
  }

  const inflow = Math.max(0, Number(record.derivativesInflow ?? 0));
  const outflow = Math.max(0, Number(record.derivativesOutflow ?? 0));
  const spotFlow = Math.max(0, Number(record.spotFlow ?? 0));
  const spotReserve = Math.max(0, Number(record.spotReserve ?? 0));

  // If spotReserve or spotFlow is provided alongside derivatives inflow:
  // IFP ratio = (Derivatives Inflow / (Derivatives Outflow + Spot Baseline)) normalized around 1.0 baseline
  if (inflow > 0 && outflow > 0 && spotFlow > 0) {
    const netDerivRatio = inflow / Math.max(1e-6, outflow);
    const spotShare = inflow / Math.max(1e-6, inflow + spotFlow);
    return (netDerivRatio * 0.65 + spotShare * 1.35) / 1.3;
  }

  if (inflow > 0 && spotReserve > 0) {
    // Express derivatives inflow intensity relative to spot reserve (scaled x100)
    const reserveFactor = (inflow / Math.max(1e-6, spotReserve)) * 100;
    const outflowAdj = outflow > 0 ? Math.min(2.2, Math.max(0.4, inflow / outflow)) : 1;
    return reserveFactor * 0.5 + outflowAdj * 0.5;
  }

  if (inflow > 0 && outflow > 0) {
    // Standard flow balance ratio: Inflow / Outflow smoothed slightly around 1.0
    return inflow / Math.max(1e-6, outflow);
  }

  if (inflow > 0) {
    return inflow;
  }

  return 1.0;
}

/**
 * Normalizes and sorts raw records chronologically (deduplicating same dates).
 */
export function normalizeIfpRecords(records: IfpRawInputRecord[]): IfpRawInputRecord[] {
  const byDate = new Map<string, { record: IfpRawInputRecord; ts: number }>();

  for (const rec of records) {
    const { dateStr, ts } = toIsoDate(rec.date);
    byDate.set(dateStr, {
      record: {
        ...rec,
        date: dateStr,
      },
      ts,
    });
  }

  return Array.from(byDate.values())
    .sort((a, b) => a.ts - b.ts)
    .map((item) => item.record);
}

/**
 * Core Modular Function 1:
 * Calculates the IFP series, 90-day Simple Moving Average (IFP_SMA_90),
 * Spread/Gap (IFP - IFP_SMA_90), and Spread Rate of Change (Convergence/Divergence).
 */
export function calculateIfpSeries(
  rawRecords: IfpRawInputRecord[],
  options: { smaPeriod?: number; smoothEmaPeriod?: number } = {}
): IfpSeriesPoint[] {
  const smaPeriod = Math.max(2, options.smaPeriod ?? 90);
  const smoothPeriod = Math.max(1, options.smoothEmaPeriod ?? 3);
  const sorted = normalizeIfpRecords(rawRecords);

  if (sorted.length === 0) return [];

  const rawValues = sorted.map(computeRawIfpValue);

  // Light smoothing on raw daily ratio (if smoothPeriod > 1) to reduce single-day whale noise
  const ifpLine: number[] = [];
  if (smoothPeriod === 1) {
    for (const v of rawValues) ifpLine.push(v);
  } else {
    const alpha = 2 / (smoothPeriod + 1);
    let ema = rawValues[0];
    for (let i = 0; i < rawValues.length; i++) {
      ema = rawValues[i] * alpha + ema * (1 - alpha);
      ifpLine.push(ema);
    }
  }

  const series: IfpSeriesPoint[] = [];
  let rollingSum = 0;

  for (let i = 0; i < sorted.length; i++) {
    const rec = sorted[i];
    const { dateStr, ts } = toIsoDate(rec.date);
    const ifp = ifpLine[i];

    rollingSum += ifp;
    if (i >= smaPeriod) {
      rollingSum -= ifpLine[i - smaPeriod];
    }

    const sma90 = i >= smaPeriod - 1 ? rollingSum / smaPeriod : null;
    const spread = sma90 !== null ? ifp - sma90 : null;
    const prevPoint = i > 0 ? series[i - 1] : null;
    const prev3Point = i >= 3 ? series[i - 3] : null;

    const spreadChange =
      spread !== null && prevPoint?.spread !== null && prevPoint?.spread !== undefined
        ? spread - prevPoint.spread
        : null;

    const spreadRoC3d =
      spread !== null && prev3Point?.spread !== null && prev3Point?.spread !== undefined
        ? (spread - prev3Point.spread) / 3
        : spreadChange;

    const spreadPct =
      spread !== null && sma90 !== null && Math.abs(sma90) > 1e-9
        ? (spread / Math.abs(sma90)) * 100
        : null;

    series.push({
      time: dateStr,
      timestamp: ts,
      derivativesInflow: Number(rec.derivativesInflow ?? 0),
      derivativesOutflow: Number(rec.derivativesOutflow ?? 0),
      spotFlow: Number(rec.spotFlow ?? rec.spotReserve ?? 0),
      ifp: roundTo(ifp, 4),
      sma90: sma90 !== null ? roundTo(sma90, 4) : null,
      spread: spread !== null ? roundTo(spread, 4) : null,
      spreadChange: spreadChange !== null ? roundTo(spreadChange, 4) : null,
      spreadRoC3d: spreadRoC3d !== null ? roundTo(spreadRoC3d, 4) : null,
      spreadPct: spreadPct !== null ? roundTo(spreadPct, 2) : null,
      btcPrice: typeof rec.btcPrice === 'number' && Number.isFinite(rec.btcPrice) ? rec.btcPrice : undefined,
    });
  }

  return series;
}

/**
 * Core Modular Function 2:
 * Generates Signal Logic (Bullish Divergence, Bearish Divergence, Crossover/Crossunder,
 * and Sharp Convergence Trend Reversal Alert) from a computed IFP series.
 */
export function analyzeIfpSignal(
  rawOrComputed: IfpRawInputRecord[] | IfpSeriesPoint[],
  options: { smaPeriod?: number; sourceName?: string } = {}
): IfpAnalysisResult {
  const smaPeriod = Math.max(2, options.smaPeriod ?? 90);
  const sourceName = options.sourceName || 'On-Chain / Derivatives Flow Feed';

  const isAlreadySeries =
    rawOrComputed.length > 0 && 'ifp' in rawOrComputed[0] && 'sma90' in rawOrComputed[0];

  const series: IfpSeriesPoint[] = isAlreadySeries
    ? (rawOrComputed as IfpSeriesPoint[])
    : calculateIfpSeries(rawOrComputed as IfpRawInputRecord[], { smaPeriod });

  const validPoints = series.filter((p) => p.sma90 !== null && p.spread !== null);
  const latest = series.length > 0 ? series[series.length - 1] : null;
  const previous = series.length > 1 ? series[series.length - 2] : null;

  // Track notable crossover / convergence events across valid points
  const recentEvents: IfpEventMarker[] = [];
  for (let i = 1; i < series.length; i++) {
    const prev = series[i - 1];
    const curr = series[i];
    if (prev.sma90 === null || curr.sma90 === null || prev.spread === null || curr.spread === null) {
      continue;
    }

    if (prev.ifp <= prev.sma90 && curr.ifp > curr.sma90) {
      recentEvents.push({
        time: curr.time,
        type: 'CROSSOVER_BULLISH',
        labelAr: 'تقاطع صعودي (IFP اخترق SMA 90 لأعلى)',
        ifp: curr.ifp,
        sma90: curr.sma90,
        spread: curr.spread,
      });
    } else if (prev.ifp >= prev.sma90 && curr.ifp < curr.sma90) {
      recentEvents.push({
        time: curr.time,
        type: 'CROSSUNDER_BEARISH',
        labelAr: 'تقاطع هبوطي (IFP كسر SMA 90 لأسفل)',
        ifp: curr.ifp,
        sma90: curr.sma90,
        spread: curr.spread,
      });
    }
  }

  if (!latest || latest.sma90 === null || latest.spread === null || !previous || previous.sma90 === null || previous.spread === null) {
    return {
      series,
      smaPeriod,
      validSmaCount: validPoints.length,
      latest,
      previous,
      signal: 'NEUTRAL',
      signalLabelAr: 'بيانات غير كافية للمتوسط 90 يوماً',
      signalDescriptionAr: `يلزم توفر ${smaPeriod} يوماً على الأقل لحساب IFP_SMA_${smaPeriod} وتقييم الفجوة والتقاطعات بدقة.`,
      gapState: 'INSUFFICIENT_DATA',
      gapStateLabelAr: 'قيد التجميع',
      isDiverging: false,
      isConverging: false,
      crossoverDetected: null,
      recentEvents: recentEvents.slice(-5).reverse(),
      sourceName,
    };
  }

  const currSpread = latest.spread;
  const prevSpread = previous.spread;
  const roc = latest.spreadRoC3d ?? latest.spreadChange ?? 0;

  // 1. Check direct Crossover / Crossunder
  let crossoverDetected: 'BULLISH' | 'BEARISH' | null = null;
  if (previous.ifp <= previous.sma90 && latest.ifp > latest.sma90) {
    crossoverDetected = 'BULLISH';
  } else if (previous.ifp >= previous.sma90 && latest.ifp < latest.sma90) {
    crossoverDetected = 'BEARISH';
  }

  // 2. Check Sharp Convergence (rapid gap contraction toward zero over recent bars)
  const lookbackIdx = Math.max(0, series.length - 5);
  const lookbackPoint = series[lookbackIdx];
  const prevAbsSpread =
    lookbackPoint && lookbackPoint.spread !== null
      ? Math.abs(lookbackPoint.spread)
      : Math.abs(prevSpread);
  const currAbsSpread = Math.abs(currSpread);
  const contractionRatio =
    prevAbsSpread > 1e-6 ? (prevAbsSpread - currAbsSpread) / prevAbsSpread : 0;

  const isShrinkingConsistently =
    currAbsSpread < Math.abs(prevSpread) &&
    ((currSpread > 0 && roc < 0) || (currSpread < 0 && roc > 0));

  const isSharpConvergence =
    crossoverDetected === null &&
    isShrinkingConsistently &&
    (contractionRatio >= 0.28 || Math.abs(roc) >= Math.max(0.015, Math.abs(latest.sma90) * 0.018));

  // Determine gap state
  let gapState: IfpGapState = 'FLAT';
  let gapStateLabelAr = 'فجوة مستقرة';
  let isDiverging = false;
  let isConverging = false;

  if (currSpread > 0 && (latest.spreadChange ?? 0) > 0 && roc > 0) {
    gapState = 'WIDENING_UP';
    gapStateLabelAr = 'تباعد صعودي متسع (Divergence +)';
    isDiverging = true;
  } else if (currSpread < 0 && (latest.spreadChange ?? 0) < 0 && roc < 0) {
    gapState = 'WIDENING_DOWN';
    gapStateLabelAr = 'تباعد هبوطي متسع (Divergence -)';
    isDiverging = true;
  } else if (isShrinkingConsistently || isSharpConvergence) {
    gapState = 'CONVERGING';
    gapStateLabelAr = 'تقارب وانكماش الفجوة (Convergence)';
    isConverging = true;
  }

  // 3. Assign Signal Type & Arabic Explanation
  let signal: IfpSignalType = 'NEUTRAL';
  let signalLabelAr = 'منطقة محايدة / انتقالية';
  let signalDescriptionAr = 'الفجوة بين خط IFP ومتوسط 90 يوماً مستقرة نسبياً دون تسارع واضح.';

  if (crossoverDetected === 'BULLISH') {
    signal = 'CROSSOVER_BULLISH';
    signalLabelAr = 'تقاطع صعودي مؤكد (Golden Crossover)';
    signalDescriptionAr = `اخترق خط IFP (${latest.ifp}) متوسطه المتحرك 90 يوماً (${latest.sma90}) للأعلى، مما يعكس تحولاً إيجابياً في شهية تدفق البيتكوين نحو منصات المشتقات.`;
  } else if (crossoverDetected === 'BEARISH') {
    signal = 'CROSSUNDER_BEARISH';
    signalLabelAr = 'تقاطع هبوطي تحذيري (Bearish Crossunder)';
    signalDescriptionAr = `كسر خط IFP (${latest.ifp}) متوسطه المتحرك 90 يوماً (${latest.sma90}) للأسفل، مما ينبه إلى خروج السيولة من المشتقات وتراجع الزخم المضاربي.`;
  } else if (isSharpConvergence && currSpread > 0) {
    signal = 'REVERSAL_ALERT_BEARISH';
    signalLabelAr = 'تنبيه انعكاس محتمل لأسفل (تقارب حاد)';
    signalDescriptionAr = `تقارب حاد وانكماش في الفجوة الموجبة بنسبة ${(contractionRatio * 100).toFixed(1)}% مع هبوط خط IFP نحو متوسط 90 يوماً؛ يُنصح بالحذر من ضعف الزخم الصاعد.`;
    recentEvents.push({
      time: latest.time,
      type: 'CONVERGENCE_ALERT',
      labelAr: 'تقارب حاد فوق SMA 90 (إنذار انعكاس محتمل)',
      ifp: latest.ifp,
      sma90: latest.sma90,
      spread: currSpread,
    });
  } else if (isSharpConvergence && currSpread < 0) {
    signal = 'REVERSAL_ALERT_BULLISH';
    signalLabelAr = 'تنبيه انعكاس محتمل لأعلى (تقارب حاد)';
    signalDescriptionAr = `انكماش حاد في الفجوة السالبة بنسبة ${(contractionRatio * 100).toFixed(1)}% مع صعود خط IFP نحو متوسط 90 يوماً، ما قد يسبق تقاطعاً صعودياً.`;
    recentEvents.push({
      time: latest.time,
      type: 'CONVERGENCE_ALERT',
      labelAr: 'تقارب حاد أسفل SMA 90 (احتمال تحول صعودي)',
      ifp: latest.ifp,
      sma90: latest.sma90,
      spread: currSpread,
    });
  } else if (latest.ifp > latest.sma90 && gapState === 'WIDENING_UP') {
    signal = 'BULLISH';
    signalLabelAr = 'إشارة تأكيد صعودية (Bullish IFP)';
    signalDescriptionAr = `خط IFP (${latest.ifp}) يتمركز أعلى متوسط 90 يوماً (${latest.sma90}) مع اتساع الفجوة صعوداً (+${currSpread.toFixed(4)})، ما يؤكد تدفقاً صحياً للبيتكوين نحو المشتقات.`;
  } else if (latest.ifp < latest.sma90 && gapState === 'WIDENING_DOWN') {
    signal = 'BEARISH';
    signalLabelAr = 'تحذير هبوطي (Bearish IFP)';
    signalDescriptionAr = `خط IFP (${latest.ifp}) يتداول أسفل متوسط 90 يوماً (${latest.sma90}) مع اتساع الفجوة هبوطاً (${currSpread.toFixed(4)})، ما يشير إلى انحسار التدفقات المضاربية الحامية للاتجاه.`;
  } else if (latest.ifp > latest.sma90) {
    signal = 'BULLISH';
    signalLabelAr = 'ميل إيجابي أعلى SMA 90';
    signalDescriptionAr = `المؤشر (${latest.ifp}) لا يزال أعلى متوسط 90 يوماً (${latest.sma90}) بفجوة +${currSpread.toFixed(4)}، مع استقرار نسبي في وتيرة التدفقات.`;
  } else if (latest.ifp < latest.sma90) {
    signal = 'BEARISH';
    signalLabelAr = 'ميل سلبي أسفل SMA 90';
    signalDescriptionAr = `المؤشر (${latest.ifp}) لا يزال أدنى متوسط 90 يوماً (${latest.sma90}) بفجوة ${currSpread.toFixed(4)}، ما يدعو لرفع معايير الحذر قبل الشراء.`;
  }

  return {
    series,
    smaPeriod,
    validSmaCount: validPoints.length,
    latest,
    previous,
    signal,
    signalLabelAr,
    signalDescriptionAr,
    gapState,
    gapStateLabelAr,
    isDiverging,
    isConverging,
    crossoverDetected,
    recentEvents: recentEvents.slice(-6).reverse(),
    sourceName,
  };
}

/**
 * Confirmation Filter Adapter:
 * Integrates IFP strictly as a Confirmation Filter alongside Price Action / SMC / Technical setups.
 * Never acts as a standalone buy/sell signal generator.
 */
export function applyIfpConfirmationFilter(
  ifpAnalysis: IfpAnalysisResult | null | undefined,
  candidateDirection: 'LONG' | 'SHORT' | null
): IfpConfirmationResult {
  if (!ifpAnalysis || !ifpAnalysis.latest || ifpAnalysis.latest.sma90 === null) {
    return {
      status: 'NEUTRAL',
      statusLabelAr: 'فلتر IFP محايد (بيانات 90 يوم غير مكتملة)',
      confidenceAdjustment: 0,
      allowsHighConviction: true,
      summaryAr: 'لم يؤثر مؤشر IFP على القرار لعدم اكتمال نافذة 90 يوماً.',
      signalType: ifpAnalysis?.signal ?? 'NEUTRAL',
      ifpValue: ifpAnalysis?.latest?.ifp ?? null,
      sma90Value: ifpAnalysis?.latest?.sma90 ?? null,
      spreadValue: ifpAnalysis?.latest?.spread ?? null,
    };
  }

  const { signal, latest } = ifpAnalysis;
  const spreadStr =
    latest.spread !== null ? `${latest.spread >= 0 ? '+' : ''}${latest.spread.toFixed(4)}` : '—';

  if (candidateDirection === null) {
    return {
      status: 'NEUTRAL',
      statusLabelAr: 'فلتر IFP في وضع الرصد (بانتظار إشارة سعرية)',
      confidenceAdjustment: 0,
      allowsHighConviction: true,
      summaryAr: `IFP لا يُستخدم كإشارة دخول مستقلة؛ قراءته الحالية (${ifpAnalysis.signalLabelAr} · فجوة ${spreadStr}) جاهزة لتأكيد أي اختراق سعري أو منطقة سيولة قادمة.`,
      signalType: signal,
      ifpValue: latest.ifp,
      sma90Value: latest.sma90,
      spreadValue: latest.spread,
    };
  }

  const isLong = candidateDirection === 'LONG';
  const isBullishIfp = signal === 'BULLISH' || signal === 'CROSSOVER_BULLISH';
  const isBearishIfp = signal === 'BEARISH' || signal === 'CROSSUNDER_BEARISH';

  if (isLong && isBullishIfp) {
    return {
      status: 'CONFIRMED',
      statusLabelAr: 'فلتر IFP يؤكد الشراء ✓',
      confidenceAdjustment: signal === 'CROSSOVER_BULLISH' || ifpAnalysis.gapState === 'WIDENING_UP' ? 8 : 5,
      allowsHighConviction: true,
      summaryAr: `تأكيد تدفق السلسلة: IFP (${latest.ifp}) أعلى متوسط 90 يوماً (${latest.sma90}) بفجوة ${spreadStr}، ما يدعم صفقة الشراء المبنية على السعر والسيولة.`,
      signalType: signal,
      ifpValue: latest.ifp,
      sma90Value: latest.sma90,
      spreadValue: latest.spread,
    };
  }

  if (!isLong && isBearishIfp) {
    return {
      status: 'CONFIRMED',
      statusLabelAr: 'فلتر IFP يؤكد البيع ✓',
      confidenceAdjustment: signal === 'CROSSUNDER_BEARISH' || ifpAnalysis.gapState === 'WIDENING_DOWN' ? 8 : 5,
      allowsHighConviction: true,
      summaryAr: `تأكيد تدفق السلسلة: IFP (${latest.ifp}) أسفل متوسط 90 يوماً (${latest.sma90}) بفجوة ${spreadStr}، ما يعزز سيناريو البيع.`,
      signalType: signal,
      ifpValue: latest.ifp,
      sma90Value: latest.sma90,
      spreadValue: latest.spread,
    };
  }

  if (
    (isLong && signal === 'REVERSAL_ALERT_BEARISH') ||
    (!isLong && signal === 'REVERSAL_ALERT_BULLISH')
  ) {
    return {
      status: 'REVERSAL_WARNING',
      statusLabelAr: 'تحذير تقارب من فلتر IFP ⚠',
      confidenceAdjustment: -5,
      allowsHighConviction: false,
      summaryAr: `تنبيه انعكاس IFP: الفجوة تتقلص بسرعة (${spreadStr}) باتجاه التقاطع العكسي؛ يُفضل تقليص المخاطرة أو انتظار تأكيد سعري إضافي.`,
      signalType: signal,
      ifpValue: latest.ifp,
      sma90Value: latest.sma90,
      spreadValue: latest.spread,
    };
  }

  if (
    (isLong && signal === 'REVERSAL_ALERT_BULLISH') ||
    (!isLong && signal === 'REVERSAL_ALERT_BEARISH')
  ) {
    return {
      status: 'REVERSAL_WARNING',
      statusLabelAr: 'إرهاصات تحول مبكر في IFP',
      confidenceAdjustment: 1,
      allowsHighConviction: true,
      summaryAr: `يرصد IFP تقارباً حاداً قد يسبق تقاطعاً داعماً لصفقة ${isLong ? 'الشراء' : 'البيع'} (فجوة ${spreadStr})، لكنه لم يخترق SMA 90 بعد.`,
      signalType: signal,
      ifpValue: latest.ifp,
      sma90Value: latest.sma90,
      spreadValue: latest.spread,
    };
  }

  // Contradiction (e.g., LONG signal while IFP is Bearish below SMA90 or Crossunder)
  return {
    status: 'CONTRADICTED',
    statusLabelAr: 'تعارض من فلتر IFP ✕',
    confidenceAdjustment: -9,
    allowsHighConviction: false,
    summaryAr: `تحذير فلتر التدفق: إشارة ${isLong ? 'الشراء' : 'البيع'} الفنية تتعارض مع وضع IFP (${ifpAnalysis.signalLabelAr} · فجوة ${spreadStr})؛ يُوصى بالتريث أو تقليص حجم المركز.`,
    signalType: signal,
    ifpValue: latest.ifp,
    sma90Value: latest.sma90,
    spreadValue: latest.spread,
  };
}

/**
 * Flexible CSV / DataFrame Parser supporting CryptoQuant / Glassnode / Custom CSV exports.
 * Accepts header aliases such as:
 * - date / timestamp / time / datetime
 * - derivatives_inflow / derivativesInflow / inflow / exchange_inflow_derivatives
 * - derivatives_outflow / derivativesOutflow / outflow / exchange_outflow_derivatives
 * - spot_flow / spotFlow / spot_inflow / spot_reserve / spotReserve
 * - spot_derivatives_ratio / ifp / ratio
 * - price / btc_price / close
 */
export function parseIfpCsv(csvText: string): IfpRawInputRecord[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    throw new Error('ملف CSV يجب أن يحتوي على صف العناوين وصف بيانات واحد على الأقل.');
  }

  const delimiter = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const headers = lines[0]
    .split(delimiter)
    .map((h) => h.trim().toLowerCase().replace(/["']/g, '').replace(/\s+/g, '_'));

  const findCol = (aliases: string[]): number => {
    for (const alias of aliases) {
      const idx = headers.indexOf(alias);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const dateIdx = findCol(['date', 'timestamp', 'time', 'datetime', 'day']);
  const inflowIdx = findCol([
    'derivatives_inflow',
    'derivativesinflow',
    'deriv_inflow',
    'inflow',
    'exchange_inflow',
  ]);
  const outflowIdx = findCol([
    'derivatives_outflow',
    'derivativesoutflow',
    'deriv_outflow',
    'outflow',
    'exchange_outflow',
  ]);
  const spotFlowIdx = findCol(['spot_flow', 'spotflow', 'spot_inflow', 'spot_outflow']);
  const spotReserveIdx = findCol(['spot_reserve', 'spotreserve', 'reserve']);
  const ratioIdx = findCol([
    'spot_derivatives_ratio',
    'spotderivativesratio',
    'ifp',
    'ifp_value',
    'ratio',
  ]);
  const priceIdx = findCol(['btc_price', 'btcprice', 'price', 'close']);

  if (dateIdx === -1) {
    throw new Error('تعذر العثور على عمود التاريخ (date / timestamp) في ملف CSV.');
  }
  if (inflowIdx === -1 && ratioIdx === -1) {
    throw new Error(
      'يجب توفر عمود تدفق المشتقات (derivatives_inflow) أو عمود النسبة المباشرة (spot_derivatives_ratio / ifp).'
    );
  }

  const records: IfpRawInputRecord[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(delimiter).map((c) => c.trim().replace(/["']/g, ''));
    if (cols.length < 2) continue;

    const rawDate = cols[dateIdx];
    if (!rawDate) continue;

    const numOrUndefined = (idx: number): number | undefined => {
      if (idx === -1 || idx >= cols.length) return undefined;
      const n = Number(cols[idx]);
      return Number.isFinite(n) ? n : undefined;
    };

    const numericDate = Number(rawDate);
    const parsedDate: string | number =
      !Number.isNaN(numericDate) && rawDate.length >= 9 ? numericDate : rawDate;

    records.push({
      date: parsedDate,
      derivativesInflow: numOrUndefined(inflowIdx),
      derivativesOutflow: numOrUndefined(outflowIdx),
      spotFlow: numOrUndefined(spotFlowIdx),
      spotReserve: numOrUndefined(spotReserveIdx),
      spotDerivativesRatio: numOrUndefined(ratioIdx),
      btcPrice: numOrUndefined(priceIdx),
    });
  }

  if (records.length === 0) {
    throw new Error('لم يتم استخراج أي صفوف صالحة من ملف CSV.');
  }

  return normalizeIfpRecords(records);
}

/**
 * Generates a realistic 140-day sample CSV string so users can inspect or test custom CSV import immediately.
 */
export function buildSampleIfpCsv(days = 140): string {
  const header = 'date,derivatives_inflow,derivatives_outflow,spot_reserve,btc_price';
  const rows: string[] = [header];
  const now = Date.now();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now - i * 86400000);
    const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate()
    ).padStart(2, '0')}`;
    const phase = (days - i) / 14;
    const inflow = Math.round(14500 + Math.sin(phase) * 3200 + Math.cos(phase * 0.5) * 1400);
    const outflow = Math.round(13800 - Math.sin(phase * 0.8) * 1800);
    const spotReserve = Math.round(1850000 - (days - i) * 450);
    const price = Math.round(84000 + Math.sin(phase) * 5200 + (days - i) * 45);
    rows.push(`${dateStr},${inflow},${outflow},${spotReserve},${price}`);
  }
  return rows.join('\n');
}
