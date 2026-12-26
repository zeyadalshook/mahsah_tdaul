import { OHLCV } from '../types/crypto';
import { analyzeSmartMoneyConcepts } from './smcScanner';

export type SpotRadarPhase =
  | 'INSTITUTIONAL_BUYING'
  | 'ACCUMULATION_START'
  | 'OVERBOUGHT_DISTRIBUTION';

export interface SpotVolumeProfile {
  val: number; // Value Area Low
  poc: number; // Point of Control
  vah: number; // Value Area High
}

export interface SpotLiquiditySweep {
  sslSwept: boolean; // Sell-Side Liquidity swept (bullish reversal signal)
  bslSwept: boolean; // Buy-Side Liquidity swept (bearish distribution warning)
  sslLevel: number;
  bslLevel: number;
  summaryAr: string;
}

export interface SpotSmtDivergence {
  state: 'BULLISH_SMT' | 'BEARISH_SMT' | 'NEUTRAL';
  coinReturnPct: number;
  btcReturnPct: number;
  relativeStrengthPct: number;
  labelAr: string;
}

export interface SpotRadarCoinReport {
  symbol: string;
  pair: string; // e.g., BTC-USDT
  exchangeSource: string; // 'Binance Spot' | 'OKX Spot'
  currentPrice: number;
  change24hPct: number;
  phase: SpotRadarPhase;
  phaseLabelAr: string;
  score: number; // 0 to 100 institutional accumulation score
  smcStructure: string;
  smcStructureLabelAr: string;
  currentZone: 'discount' | 'equilibrium' | 'premium';
  rangePositionPct: number;
  volumeProfile: SpotVolumeProfile;
  smtDivergence: SpotSmtDivergence;
  liquiditySweep: SpotLiquiditySweep;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLossPrice: number;
  tp1Price: number;
  tp2Price: number;
  riskRewardRatio: number;
  derivativesWarningAr: string | null;
  rationaleAr: string;
  updatedAt: string;
}

function roundPrice(p: number): number {
  if (!Number.isFinite(p) || p <= 0) return 0;
  if (p >= 1000) return Math.round(p * 100) / 100;
  if (p >= 10) return Math.round(p * 1000) / 1000;
  if (p >= 1) return Math.round(p * 10000) / 10000;
  return Math.round(p * 1000000) / 1000000;
}

/**
 * Computes approximate Volume Profile (VAL / POC / VAH covering ~70% of volume) from Spot OHLCV candles.
 */
export function computeVolumeProfile(klines: OHLCV[], binsCount = 24): SpotVolumeProfile {
  const sample = klines.slice(-60);
  if (sample.length === 0) {
    return { val: 0, poc: 0, vah: 0 };
  }

  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of sample) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
  }

  const span = Math.max(maxP - minP, minP * 0.0001 || 1);
  const step = span / binsCount;
  const bins = new Array<number>(binsCount).fill(0);
  let totalVol = 0;

  for (const c of sample) {
    const vol = Math.max(0, c.volume || 0);
    if (vol === 0) continue;
    const typical = (c.high + c.low + c.close) / 3;
    const idx = Math.max(0, Math.min(binsCount - 1, Math.floor((typical - minP) / step)));
    bins[idx] += vol;
    totalVol += vol;
  }

  if (totalVol <= 0) {
    const mid = minP + span / 2;
    return {
      val: roundPrice(minP + span * 0.25),
      poc: roundPrice(mid),
      vah: roundPrice(minP + span * 0.75),
    };
  }

  let pocIdx = 0;
  for (let i = 1; i < binsCount; i++) {
    if (bins[i] > bins[pocIdx]) pocIdx = i;
  }

  // Expand around POC until 70% of total volume is captured
  let coveredVol = bins[pocIdx];
  let lowIdx = pocIdx;
  let highIdx = pocIdx;
  const targetVol = totalVol * 0.7;

  while (coveredVol < targetVol && (lowIdx > 0 || highIdx < binsCount - 1)) {
    const nextLowVol = lowIdx > 0 ? bins[lowIdx - 1] : -1;
    const nextHighVol = highIdx < binsCount - 1 ? bins[highIdx + 1] : -1;
    if (nextHighVol >= nextLowVol && highIdx < binsCount - 1) {
      highIdx++;
      coveredVol += bins[highIdx];
    } else if (lowIdx > 0) {
      lowIdx--;
      coveredVol += bins[lowIdx];
    } else {
      break;
    }
  }

  return {
    val: roundPrice(minP + lowIdx * step),
    poc: roundPrice(minP + (pocIdx + 0.5) * step),
    vah: roundPrice(minP + (highIdx + 1) * step),
  };
}

/**
 * Detects Smart Money Technique (SMT) Divergence vs BTC Spot over recent lookback window.
 */
export function computeSmtDivergence(
  symbol: string,
  coinKlines: OHLCV[],
  btcKlines: OHLCV[],
  lookback = 14
): SpotSmtDivergence {
  const cSlice = coinKlines.slice(-lookback);
  const bSlice = btcKlines.slice(-lookback);
  if (cSlice.length < 4 || bSlice.length < 4) {
    return {
      state: 'NEUTRAL',
      coinReturnPct: 0,
      btcReturnPct: 0,
      relativeStrengthPct: 0,
      labelAr: 'بيانات غير كافية للمقارنة مع BTC Spot',
    };
  }

  const coinReturnPct =
    ((cSlice[cSlice.length - 1].close - cSlice[0].close) / Math.max(0.000001, cSlice[0].close)) * 100;
  const btcReturnPct =
    ((bSlice[bSlice.length - 1].close - bSlice[0].close) / Math.max(0.000001, bSlice[0].close)) * 100;
  const rel = coinReturnPct - btcReturnPct;

  if (symbol.toUpperCase() === 'BTC') {
    return {
      state: 'NEUTRAL',
      coinReturnPct: Math.round(coinReturnPct * 100) / 100,
      btcReturnPct: Math.round(btcReturnPct * 100) / 100,
      relativeStrengthPct: 0,
      labelAr: 'العملة المرجعية (BTC Spot Benchmark)',
    };
  }

  const coinMid = Math.floor(cSlice.length / 2);
  const btcMid = Math.floor(bSlice.length / 2);
  const coinLow1 = Math.min(...cSlice.slice(0, coinMid).map((c) => c.low));
  const coinLow2 = Math.min(...cSlice.slice(coinMid).map((c) => c.low));
  const btcLow1 = Math.min(...bSlice.slice(0, btcMid).map((c) => c.low));
  const btcLow2 = Math.min(...bSlice.slice(btcMid).map((c) => c.low));

  const coinHigh1 = Math.max(...cSlice.slice(0, coinMid).map((c) => c.high));
  const coinHigh2 = Math.max(...cSlice.slice(coinMid).map((c) => c.high));
  const btcHigh1 = Math.max(...bSlice.slice(0, btcMid).map((c) => c.high));
  const btcHigh2 = Math.max(...bSlice.slice(btcMid).map((c) => c.high));

  if ((btcLow2 < btcLow1 && coinLow2 >= coinLow1) || rel >= 2.5) {
    return {
      state: 'BULLISH_SMT',
      coinReturnPct: Math.round(coinReturnPct * 100) / 100,
      btcReturnPct: Math.round(btcReturnPct * 100) / 100,
      relativeStrengthPct: Math.round(rel * 100) / 100,
      labelAr: `تباعد SMT إيجابي (قوة نسبية ${rel >= 0 ? '+' : ''}${rel.toFixed(1)}% مقابل BTC)`,
    };
  }

  if ((btcHigh2 > btcHigh1 && coinHigh2 <= coinHigh1) || rel <= -3.0) {
    return {
      state: 'BEARISH_SMT',
      coinReturnPct: Math.round(coinReturnPct * 100) / 100,
      btcReturnPct: Math.round(btcReturnPct * 100) / 100,
      relativeStrengthPct: Math.round(rel * 100) / 100,
      labelAr: `تباعد SMT سلبي (ضعف نسبي ${rel.toFixed(1)}% مقابل BTC)`,
    };
  }

  return {
    state: 'NEUTRAL',
    coinReturnPct: Math.round(coinReturnPct * 100) / 100,
    btcReturnPct: Math.round(btcReturnPct * 100) / 100,
    relativeStrengthPct: Math.round(rel * 100) / 100,
    labelAr: `متزامن مع BTC (${rel >= 0 ? '+' : ''}${rel.toFixed(1)}%)`,
  };
}

/**
 * Detects SSL (Sell-Side Liquidity) & BSL (Buy-Side Liquidity) sweeps on recent Spot candles.
 */
export function detectLiquiditySweeps(klines: OHLCV[]): SpotLiquiditySweep {
  const sample = klines.slice(-30);
  if (sample.length < 10) {
    return {
      sslSwept: false,
      bslSwept: false,
      sslLevel: 0,
      bslLevel: 0,
      summaryAr: 'بانتظار تشكل مستويات سيولة كافية',
    };
  }

  const refWindow = sample.slice(0, sample.length - 5);
  const recentWindow = sample.slice(-5);
  const sslLevel = Math.min(...refWindow.map((c) => c.low));
  const bslLevel = Math.max(...refWindow.map((c) => c.high));

  const sslSwept = recentWindow.some((c) => c.low < sslLevel && c.close > sslLevel);
  const bslSwept = recentWindow.some((c) => c.high > bslLevel && c.close < bslLevel);

  let summaryAr = 'لا يوجد سحب سيولة حاد خلال آخر 5 شموع';
  if (sslSwept && !bslSwept) {
    summaryAr = `تم سحب سيولة القيعان (SSL Sweep) قرب $${roundPrice(sslLevel)} والارتداد أعلى منها`;
  } else if (bslSwept && !sslSwept) {
    summaryAr = `تم سحب سيولة القمم (BSL Sweep) قرب $${roundPrice(bslLevel)} مع رفض سعري علوي`;
  } else if (sslSwept && bslSwept) {
    summaryAr = 'سحب سيولة مزدوج (SSL + BSL) — تذبذب عالٍ';
  }

  return {
    sslSwept,
    bslSwept,
    sslLevel: roundPrice(sslLevel),
    bslLevel: roundPrice(bslLevel),
    summaryAr,
  };
}

/**
 * Builds the Spot Institutional Smart Money Radar report for a live Spot pair.
 */
export function analyzeSpotInstitutionalCoin(params: {
  symbol: string;
  exchangeSource: string;
  klines: OHLCV[];
  btcKlines: OHLCV[];
  fundingRate?: number | null;
  elrZScore?: number | null;
}): SpotRadarCoinReport {
  const { symbol, exchangeSource, klines, btcKlines, fundingRate, elrZScore } = params;
  const cleanSym = symbol.toUpperCase();
  const last = klines[klines.length - 1];
  const prev = klines.length >= 2 ? klines[klines.length - 2] : last;
  const currentPrice = last?.close || 0;
  const change24hPct =
    prev && prev.close > 0
      ? Math.round(((currentPrice - prev.close) / prev.close) * 10000) / 100
      : 0;

  const smc = analyzeSmartMoneyConcepts(klines, currentPrice);
  const volumeProfile = computeVolumeProfile(klines);
  const smtDivergence = computeSmtDivergence(cleanSym, klines, btcKlines);
  const liquiditySweep = detectLiquiditySweeps(klines);

  // Score accumulation vs distribution (0–100)
  let score = 50;
  const structureType = smc.latestStructure?.type || 'CHOCH_BEARISH';

  if (structureType === 'BOS_BULLISH') score += 20;
  else if (structureType === 'CHOCH_BULLISH') score += 14;
  else if (structureType === 'BOS_BEARISH') score -= 14;

  if (smc.currentZone === 'discount') score += 14;
  else if (smc.currentZone === 'premium') score -= 16;

  if (volumeProfile.poc > 0) {
    if (currentPrice <= volumeProfile.val * 1.01) score += 10;
    else if (currentPrice >= volumeProfile.vah * 0.99) score -= 14;
    else if (currentPrice > volumeProfile.poc) score += 4;
  }

  if (smtDivergence.state === 'BULLISH_SMT') score += 12;
  else if (smtDivergence.state === 'BEARISH_SMT') score -= 10;

  if (liquiditySweep.sslSwept) score += 12;
  if (liquiditySweep.bslSwept) score -= 15;

  score = Math.max(0, Math.min(100, Math.round(score)));

  // Classify strictly into the 3 requested phases
  let phase: SpotRadarPhase = 'ACCUMULATION_START';
  let phaseLabelAr = 'بداية تجميع';
  let rationaleAr = 'السعر داخل نطاق تجميع مبكر قرب مناطق القيمة العادلة (VAL/POC).';

  const isOverbought =
    (smc.currentZone === 'premium' && smc.rangePositionPct >= 70) ||
    (volumeProfile.vah > 0 && currentPrice >= volumeProfile.vah && liquiditySweep.bslSwept) ||
    score <= 38;

  const isInstitutionalBuying =
    !isOverbought &&
    score >= 66 &&
    (structureType === 'BOS_BULLISH' ||
      structureType === 'CHOCH_BULLISH' ||
      liquiditySweep.sslSwept ||
      smtDivergence.state === 'BULLISH_SMT');

  if (isOverbought) {
    phase = 'OVERBOUGHT_DISTRIBUTION';
    phaseLabelAr = 'ذروة شراء وقريبة من التوزيع';
    rationaleAr = liquiditySweep.bslSwept
      ? 'السعر في منطقة مرتفعة (Premium) مع سحب سيولة قمم BSL — الحذر من التصريف أو جني الأرباح.'
      : `السعر يتداول عند ${smc.rangePositionPct}% من النطاق قرب VAH ($${volumeProfile.vah}) — يفضَّل انتظار إعادة اختبار VAL/POC.`;
  } else if (isInstitutionalBuying) {
    phase = 'INSTITUTIONAL_BUYING';
    phaseLabelAr = 'شراء مؤسسي جاري';
    rationaleAr = [
      smc.latestStructure?.labelAr,
      liquiditySweep.sslSwept ? 'تأكيد سحب سيولة القيعان (SSL Sweep)' : null,
      smtDivergence.state === 'BULLISH_SMT' ? smtDivergence.labelAr : null,
    ]
      .filter(Boolean)
      .join(' • ');
  }

  // Spot Entry Zone, Stop Loss, TP1, TP2 & R:R (Strictly Spot Long Only!)
  const nearestDemand = smc.orderBlocks.find((o) => o.type === 'demand' && o.midPrice <= currentPrice * 1.01);
  let entryLow = nearestDemand?.bottomPrice || (volumeProfile.val > 0 ? volumeProfile.val : currentPrice * 0.96);
  let entryHigh = nearestDemand?.topPrice || (volumeProfile.poc > 0 ? Math.min(currentPrice, volumeProfile.poc) : currentPrice);
  if (entryLow > entryHigh) {
    const tmp = entryLow;
    entryLow = entryHigh;
    entryHigh = tmp;
  }
  if (phase === 'INSTITUTIONAL_BUYING') {
    entryLow = Math.min(currentPrice * 0.985, Math.max(entryLow, currentPrice * 0.94));
    entryHigh = currentPrice;
  } else if (phase === 'OVERBOUGHT_DISTRIBUTION') {
    // Wait for pullback toward VAL/POC
    entryLow = volumeProfile.val > 0 ? volumeProfile.val : currentPrice * 0.9;
    entryHigh = volumeProfile.poc > 0 ? volumeProfile.poc : currentPrice * 0.94;
  }

  const midEntry = (entryLow + entryHigh) / 2;
  const rawStop = Math.min(
    entryLow * 0.975,
    liquiditySweep.sslLevel > 0 && liquiditySweep.sslLevel < midEntry
      ? liquiditySweep.sslLevel * 0.988
      : entryLow * 0.96
  );
  const stopLossPrice = roundPrice(Math.max(midEntry * 0.85, rawStop));
  const risk = Math.max(midEntry - stopLossPrice, midEntry * 0.015);
  const tp1Price = roundPrice(Math.max(midEntry + risk * 1.8, volumeProfile.vah || midEntry + risk * 1.8));
  const tp2Price = roundPrice(Math.max(tp1Price + risk * 1.2, smc.swingHigh || midEntry + risk * 3.0));
  const riskRewardRatio = Math.round(((tp2Price - midEntry) / risk) * 100) / 100;

  // Derivatives data acts strictly as a WARNING filter only in Spot mode
  let derivativesWarningAr: string | null = null;
  if (
    (typeof fundingRate === 'number' && fundingRate >= 0.025) ||
    (typeof elrZScore === 'number' && elrZScore >= 1.2)
  ) {
    derivativesWarningAr = `تحذير مشتقات (فلتر فقط): ارتفاع تمويل/رافعة السوق (${typeof fundingRate === 'number' ? `FR ${fundingRate.toFixed(3)}%` : ''}${typeof elrZScore === 'number' ? ` · ELR Z ${elrZScore.toFixed(2)}` : ''}) قد يسبب ذبذبة مؤقتة قبل مواصلة السبوت.`;
  }

  return {
    symbol: cleanSym,
    pair: `${cleanSym}-USDT`,
    exchangeSource,
    currentPrice: roundPrice(currentPrice),
    change24hPct,
    phase,
    phaseLabelAr,
    score,
    smcStructure: structureType,
    smcStructureLabelAr: smc.latestStructure?.labelAr || 'نطاق متوازن',
    currentZone: smc.currentZone,
    rangePositionPct: smc.rangePositionPct,
    volumeProfile,
    smtDivergence,
    liquiditySweep,
    entryZoneLow: roundPrice(entryLow),
    entryZoneHigh: roundPrice(entryHigh),
    stopLossPrice,
    tp1Price,
    tp2Price,
    riskRewardRatio,
    derivativesWarningAr,
    rationaleAr,
    updatedAt: new Date().toISOString(),
  };
}
