// Master On-Chain & Derivatives Confluence Engine (محرك التوافق الشامل — 14 مؤشراً في 4 قطاعات)
// يطابق المنطق الرياضي لـ MarketMetrics & CryptoConfluenceEngine مع كشف التعارضات والقيادة القطاعية

import { IfpAnalysisResult } from './ifpEngine';

export interface MarketMetrics {
  // 1. تدفقات المنصات والحيتان (35%)
  ifp_value: number;
  ifp_sma90: number;
  ifp_gap_change: number; // التغير اليومي في الفجوة (موجب = تقارب/تباعد صاعد)
  whale_ratio: number; // مثلاً 0.82 (تحت 0.85 إيجابي، فوق 0.88 سلبي)
  exchange_netflow_z: number; // Z-score لصافي التدفق (-2 إلى +2)
  ssr_oscillator: number; // مؤشر SSR (-2 إلى +2)

  // 2. مؤشرات الدورة On-Chain (25%)
  mvrv_z: number; // مثلاً 1.5
  nupl: number; // مثلاً 0.45
  asopr: number; // مثلاً 1.02
  sth_mvrv: number; // مثلاً 0.98

  // 3. المؤسسات والمعدّنون (20%)
  coinbase_premium: number; // مثلاً 0.05 (نسبة مئوية)
  etf_netflow_musd: number; // التدفق بالمليون دولار (مثلاً +250 أو -120)
  puell_multiple: number; // مثلاً 1.1

  // 4. المشتقات والسيولة (20%)
  spot_cvd_trend: number; // من -1 (بيع قوي) إلى +1 (شراء قوي)
  futures_cvd_trend: number; // من -1 إلى +1
  elr_z_score: number; // نسبة الرافعة (-2 منخفضة إلى +2 متضخمة)
  funding_rate: number; // مثلاً 0.01 (نسبة مئوية)
  liq_zone_bias: number; // +1 (سحب سيولة سفلية وجاهز للصعود) / -1 (سيولة علوية وجاهز للهبوط)
}

export type ConfluenceIndicatorKey =
  | 'ifp'
  | 'whale_ratio'
  | 'netflow'
  | 'ssr'
  | 'mvrv'
  | 'nupl'
  | 'asopr'
  | 'sth_mvrv'
  | 'cb_premium'
  | 'etf_flow'
  | 'puell'
  | 'cvd_divergence'
  | 'leverage_funding'
  | 'liquidation_bias';

export const CONFLUENCE_WEIGHTS: Record<ConfluenceIndicatorKey, number> = {
  ifp: 0.15,
  whale_ratio: 0.08,
  netflow: 0.07,
  ssr: 0.05,
  mvrv: 0.08,
  nupl: 0.06,
  asopr: 0.06,
  sth_mvrv: 0.05,
  cb_premium: 0.08,
  etf_flow: 0.07,
  puell: 0.05,
  cvd_divergence: 0.08,
  leverage_funding: 0.06,
  liquidation_bias: 0.06,
};

export type ConfluenceWeightMode = 'classic' | 'free_live';

/**
 * Free-Live Spot Mode weights: 96% of total weight is powered strictly by
 * 100% free public APIs (Binance/OKX Public, Alternative.me, DefiLlama, CoinGecko/Coinbase).
 * Paid CryptoQuant/Glassnode/ETF keys remain optional (sum to 4% when absent).
 */
export const FREE_LIVE_CONFLUENCE_WEIGHTS: Record<ConfluenceIndicatorKey, number> = {
  cvd_divergence: 0.16,   // Binance Spot vs Futures CVD (WS / Public Klines)
  cb_premium: 0.14,       // Coinbase Spot vs Binance Spot Premium
  leverage_funding: 0.12, // Binance Futures Funding Rate + OI 24h Change
  whale_ratio: 0.12,      // Binance Top Trader Long/Short Ratio (free live)
  liquidation_bias: 0.10, // Binance Orderbook Imbalance (±1%) + Liq Cluster Proxy
  netflow: 0.10,          // DefiLlama Stablecoin Supply 7d/30d Flow (free live)
  ssr: 0.08,              // DefiLlama Total TVL & Stablecoin Liquidity Ratio (free live)
  ifp: 0.06,              // Binance Spot/Futures Flow Ratio (free live)
  mvrv: 0.04,             // Alternative.me Fear & Greed Index (free live)
  asopr: 0.04,            // Relative Strength vs BTC / BTC Dominance (free live)
  etf_flow: 0.02,         // Optional paid ETF feed
  puell: 0.01,            // Optional paid on-chain feed
  nupl: 0.005,            // Optional paid on-chain feed
  sth_mvrv: 0.005,        // Optional paid on-chain feed
};

export type ConfluenceDecisionTier =
  | 'STRONG_BUY'
  | 'MODERATE_BUY'
  | 'NEUTRAL_WAIT'
  | 'MODERATE_SELL'
  | 'STRONG_SELL';

export type ConfluenceSectorId =
  | 'exchange_flows'
  | 'onchain_cycle'
  | 'institutional_miners'
  | 'derivatives_liquidity';

export type SectorHistory24hMap = Partial<Record<ConfluenceSectorId, number[]>>;

export interface SectorEvaluation {
  id: ConfluenceSectorId;
  titleAr: string;
  weightPct: number;
  score: number; // -100 to +100
  weightedContribution: number;
  driverCohortAr: string; // e.g., الحيتان وتدفقات المنصات / المؤسسات / مضاربو الفيوتشرز
  interpretationAr: string;
  isLeadingDriver: boolean;
  history24h: number[]; // 24 hourly score points over the last 24h
  delta24h: number; // Score change over 24h (latest - 24h ago)
}

export interface ConflictAlert {
  id: string;
  severity: 'CRITICAL' | 'WARNING';
  titleAr: string;
  descriptionAr: string;
}

export type IndicatorSourceStatus = 'live' | 'fallback' | 'manual' | 'unavailable';

export interface IndicatorSourceMeta {
  status: IndicatorSourceStatus;
  sourceName: string;
  fetchedAt: string;
}

export type IndicatorMetaMap = Partial<Record<ConfluenceIndicatorKey, IndicatorSourceMeta>>;

export interface IndicatorDetailRow {
  key: ConfluenceIndicatorKey;
  sectorId: SectorEvaluation['id'];
  labelAr: string;
  weightPct: number;
  effectiveWeightPct: number; // Re-normalized % weight after excluding fallback/unavailable (0 if excluded)
  rawDisplay: string;
  normalizedScore: number; // -100 to +100
  sourceStatus: IndicatorSourceStatus;
  sourceName: string;
  fetchedAt: string;
  excludedFromScore: boolean;
}

export interface MasterConfluenceResult {
  metrics: MarketMetrics;
  buyPowerPct: number; // 0 to 100
  sellPowerPct: number; // 0 to 100
  netConfluenceScore: number; // -100 to +100
  decisionTier: ConfluenceDecisionTier;
  decisionLabelEn: string;
  decisionLabelAr: string;
  finalActionText: string;
  sectors: SectorEvaluation[];
  leadingSector: SectorEvaluation;
  individualScores: Record<ConfluenceIndicatorKey, number>;
  indicatorRows: IndicatorDetailRow[];
  conflictAlerts: ConflictAlert[];
  sourceLabelAr: string;
  updatedAt: string;
  // --- v2 Data Integrity Fields ---
  indicatorMeta: Record<ConfluenceIndicatorKey, IndicatorSourceMeta>;
  liveDataCoveragePct: number; // Weight % of indicators strictly backed by live feeds
  manualDataCoveragePct: number; // Weight % of indicators supplied manually/via webhook
  activeWeightPct: number; // Total weight % included in score calculation (live + optional manual)
  liveIndicatorsCount: number;
  manualIndicatorsCount: number;
  fallbackIndicatorsCount: number;
  unavailableIndicatorsCount: number;
  excludedIndicatorsCount: number;
  includeManualInScore: boolean;
  isLowLiveCoverage: boolean; // True when liveDataCoveragePct < 50%
  weightMode?: ConfluenceWeightMode;
}

export const DEFAULT_MARKET_METRICS: MarketMetrics = {
  ifp_value: 1.045,
  ifp_sma90: 1.012,
  ifp_gap_change: 0.008,
  whale_ratio: 0.81,
  exchange_netflow_z: -0.9,
  ssr_oscillator: -0.7,
  mvrv_z: 1.35,
  nupl: 0.39,
  asopr: 1.022,
  sth_mvrv: 0.99,
  coinbase_premium: 0.045,
  etf_netflow_musd: 185,
  puell_multiple: 1.05,
  spot_cvd_trend: 0.48,
  futures_cvd_trend: 0.15,
  elr_z_score: -0.2,
  funding_rate: 0.008,
  liq_zone_bias: 0.45,
};

function clamp(val: number, minVal = -100, maxVal = 100): number {
  return Math.max(minVal, Math.min(maxVal, val));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

export function syncMetricsWithIfpAnalysis(
  metrics: MarketMetrics,
  ifpAnalysis: IfpAnalysisResult | null | undefined
): MarketMetrics {
  if (!ifpAnalysis?.latest || ifpAnalysis.latest.sma90 === null) {
    return metrics;
  }
  return {
    ...metrics,
    ifp_value: ifpAnalysis.latest.ifp,
    ifp_sma90: ifpAnalysis.latest.sma90,
    ifp_gap_change:
      ifpAnalysis.latest.spreadChange ?? ifpAnalysis.latest.spreadRoC3d ?? metrics.ifp_gap_change,
  };
}

export function scoreConfluenceIndicators(
  m: MarketMetrics
): Record<ConfluenceIndicatorKey, number> {
  // 1. IFP (-100 to +100)
  const ifpBase = m.ifp_value > m.ifp_sma90 ? 60 : -60;
  const ifpMomentum = m.ifp_gap_change > 0 ? 40 : -40;
  const ifp = clamp(ifpBase + ifpMomentum);

  // 2. Whale Ratio (< 0.85 bullish, > 0.88 bearish)
  const whale_ratio = clamp((0.865 - m.whale_ratio) * 1000);

  // 3. Exchange Netflow Z-score (negative outflow = bullish accumulation)
  const netflow = clamp(-m.exchange_netflow_z * 50);

  // 4. SSR Oscillator (low = high stablecoin dry powder = bullish)
  const ssr = clamp(-m.ssr_oscillator * 50);

  // 5. MVRV Z-Score (< 0 historic bottom +100, > 4 cycle top -100)
  const mvrv = clamp((1.8 - m.mvrv_z) * 45);

  // 6. NUPL (< 0.2 accumulation, > 0.7 euphoria/sell)
  const nupl = clamp((0.45 - m.nupl) * 250);

  // 7. aSOPR (> 1.0 in healthy uptrend)
  const asopr = clamp((m.asopr - 1.0) * 1500);

  // 8. STH-MVRV (< 1.0 attractive short-term holder value zone)
  const sth_mvrv = clamp((1.05 - m.sth_mvrv) * 400);

  // 9. Coinbase Premium (positive = US institutional spot buying)
  const cb_premium = clamp(m.coinbase_premium * 1000);

  // 10. Spot ETF Net Inflows (USD Millions)
  const etf_flow = clamp(m.etf_netflow_musd / 3.0);

  // 11. Puell Multiple (< 0.6 miner capitulation bottom, > 2.5 top)
  const puell = clamp((1.4 - m.puell_multiple) * 70);

  // 12. Spot vs Futures CVD Divergence (Spot buying + Futures selling = strongest spot-led rally)
  const cvd_divergence = clamp(m.spot_cvd_trend * 70 - m.futures_cvd_trend * 30);

  // 13. Leverage & Funding (Overheated ELR + high positive funding = liquidation drop risk)
  const leverage_funding = clamp(-(m.elr_z_score * 35) - m.funding_rate * 2000);

  // 14. Liquidation Heatmap Bias (+1 lower liquidity swept, -1 upper liquidity swept)
  const liquidation_bias = clamp(m.liq_zone_bias * 100);

  return {
    ifp,
    whale_ratio,
    netflow,
    ssr,
    mvrv,
    nupl,
    asopr,
    sth_mvrv,
    cb_premium,
    etf_flow,
    puell,
    cvd_divergence,
    leverage_funding,
    liquidation_bias,
  };
}

function resolveSector24hHistory(
  sectorId: ConfluenceSectorId,
  currentScore: number,
  metrics: MarketMetrics,
  providedSeries?: number[]
): { history24h: number[]; delta24h: number } {
  if (Array.isArray(providedSeries) && providedSeries.length >= 2) {
    const cleaned = providedSeries
      .filter((v) => typeof v === 'number' && Number.isFinite(v))
      .map((v) => round1(clamp(v)));
    if (cleaned.length >= 2) {
      // Ensure final point matches live computed score
      cleaned[cleaned.length - 1] = round1(clamp(currentScore));
      const delta24h = round1(cleaned[cleaned.length - 1] - cleaned[0]);
      return { history24h: cleaned, delta24h };
    }
  }

  // Deterministic 24-hour trajectory derived from sector's directional drivers
  const slopeHint =
    sectorId === 'exchange_flows'
      ? Math.sign(metrics.ifp_gap_change || 0.001) * 7.5 - metrics.exchange_netflow_z * 2.5
      : sectorId === 'onchain_cycle'
      ? (metrics.asopr - 1.0) * 180
      : sectorId === 'institutional_miners'
      ? metrics.coinbase_premium * 120 + metrics.etf_netflow_musd * 0.02
      : (metrics.spot_cvd_trend - metrics.futures_cvd_trend * 0.4) * 10;

  const totalDrift = clamp(slopeHint, -22, 22);
  const startScore = clamp(currentScore - totalDrift);
  const pointsCount = 24;
  const phaseOffset =
    sectorId === 'exchange_flows'
      ? 0.4
      : sectorId === 'onchain_cycle'
      ? 1.5
      : sectorId === 'institutional_miners'
      ? 2.6
      : 3.7;

  const history24h: number[] = [];
  for (let i = 0; i < pointsCount; i++) {
    const progress = i / (pointsCount - 1);
    const wave =
      Math.sin(i * 0.55 + phaseOffset) * 2.8 * (1 - progress * 0.35) +
      Math.cos(i * 0.9 + phaseOffset) * 1.4;
    const val = i === pointsCount - 1 ? currentScore : startScore + (currentScore - startScore) * progress + wave;
    history24h.push(round1(clamp(val)));
  }

  const delta24h = round1(history24h[history24h.length - 1] - history24h[0]);
  return { history24h, delta24h };
}

export function evaluateMasterConfluence(
  rawMetrics: MarketMetrics,
  options: {
    sourceLabelAr?: string;
    updatedAt?: string;
    sectorHistory24h?: SectorHistory24hMap;
    indicatorMeta?: IndicatorMetaMap;
    includeManualInScore?: boolean;
    weightMode?: ConfluenceWeightMode;
  } = {}
): MasterConfluenceResult {
  const scores = scoreConfluenceIndicators(rawMetrics);
  const nowIso = options.updatedAt || new Date().toISOString();
  const hasExplicitMeta = Boolean(
    options.indicatorMeta && Object.keys(options.indicatorMeta).length > 0
  );
  const includeManualInScore = options.includeManualInScore ?? true;
  const weightMode: ConfluenceWeightMode = options.weightMode ?? 'classic';
  const activeWeightTable =
    weightMode === 'free_live' ? FREE_LIVE_CONFLUENCE_WEIGHTS : CONFLUENCE_WEIGHTS;

  const allKeys = Object.keys(activeWeightTable) as ConfluenceIndicatorKey[];
  const resolvedMeta = {} as Record<ConfluenceIndicatorKey, IndicatorSourceMeta>;

  let liveWeightSum = 0;
  let manualWeightSum = 0;
  let activeWeightSum = 0;
  let liveIndicatorsCount = 0;
  let manualIndicatorsCount = 0;
  let fallbackIndicatorsCount = 0;
  let unavailableIndicatorsCount = 0;
  let excludedIndicatorsCount = 0;

  const isIncluded = {} as Record<ConfluenceIndicatorKey, boolean>;
  const effectiveWeights = {} as Record<ConfluenceIndicatorKey, number>;

  for (const key of allKeys) {
    const provided = options.indicatorMeta?.[key];
    // Backward compatibility: when no indicatorMeta map is provided at all, treat metrics as provided live.
    // When indicatorMeta IS provided, any missing key defaults strictly to 'unavailable'.
    const meta: IndicatorSourceMeta = provided
      ? {
          status: provided.status,
          sourceName: provided.sourceName || 'غير محدد',
          fetchedAt: provided.fetchedAt || nowIso,
        }
      : hasExplicitMeta
      ? {
          status: 'unavailable',
          sourceName: 'غير متوفر بدون مزود حي',
          fetchedAt: nowIso,
        }
      : {
          status: 'live',
          sourceName: options.sourceLabelAr || 'مدخلات مباشرة',
          fetchedAt: nowIso,
        };

    resolvedMeta[key] = meta;
    const baseW = activeWeightTable[key];

    if (meta.status === 'live') {
      liveWeightSum += baseW;
      liveIndicatorsCount++;
      isIncluded[key] = true;
      activeWeightSum += baseW;
    } else if (meta.status === 'manual') {
      manualWeightSum += baseW;
      manualIndicatorsCount++;
      if (includeManualInScore) {
        isIncluded[key] = true;
        activeWeightSum += baseW;
      } else {
        isIncluded[key] = false;
        excludedIndicatorsCount++;
      }
    } else if (meta.status === 'fallback') {
      fallbackIndicatorsCount++;
      isIncluded[key] = false;
      excludedIndicatorsCount++;
    } else {
      unavailableIndicatorsCount++;
      isIncluded[key] = false;
      excludedIndicatorsCount++;
    }
  }

  for (const key of allKeys) {
    if (isIncluded[key] && activeWeightSum > 0) {
      effectiveWeights[key] = activeWeightTable[key] / activeWeightSum;
    } else {
      effectiveWeights[key] = 0;
    }
  }

  const liveDataCoveragePct = round1(clamp(liveWeightSum * 100, 0, 100));
  const manualDataCoveragePct = round1(clamp(manualWeightSum * 100, 0, 100));
  const activeWeightPct = round1(clamp(activeWeightSum * 100, 0, 100));
  const isLowLiveCoverage = liveDataCoveragePct < 50;

  // Weighted score strictly over active (live + optional manual) indicators with re-normalized weights
  const weightedScore =
    activeWeightSum > 0
      ? allKeys.reduce((sum, k) => sum + (isIncluded[k] ? scores[k] * effectiveWeights[k] : 0), 0)
      : 0;

  const buyPowerPct = round2(clamp((weightedScore + 100) / 2, 0, 100));
  const sellPowerPct = round2(100 - buyPowerPct);
  const netConfluenceScore = round2(weightedScore);

  let decisionTier: ConfluenceDecisionTier = 'NEUTRAL_WAIT';
  let decisionLabelEn = 'NEUTRAL / WAIT';
  let decisionLabelAr = 'حيادي - انتظار تأكيد السيولة';

  if (activeWeightSum === 0) {
    decisionTier = 'NEUTRAL_WAIT';
    decisionLabelEn = 'INSUFFICIENT LIVE DATA';
    decisionLabelAr = 'بيانات حية غير كافية — تم تعليق القرار';
  } else if (buyPowerPct >= 75) {
    decisionTier = 'STRONG_BUY';
    decisionLabelEn = 'STRONG BUY';
    decisionLabelAr = 'شراء قوي / تجميع مؤسسي';
  } else if (buyPowerPct >= 60) {
    decisionTier = 'MODERATE_BUY';
    decisionLabelEn = 'MODERATE BUY';
    decisionLabelAr = 'شراء مضاربي / ميل صاعد';
  } else if (buyPowerPct <= 25) {
    decisionTier = 'STRONG_SELL';
    decisionLabelEn = 'STRONG SELL';
    decisionLabelAr = 'بيع قوي / منطقة تصريف وقمة';
  } else if (buyPowerPct <= 40) {
    decisionTier = 'MODERATE_SELL';
    decisionLabelEn = 'MODERATE SELL';
    decisionLabelAr = 'بيع / حذر وتخفيف مراكز';
  }

  const finalActionText = `${decisionLabelEn} (${decisionLabelAr})`;

  // Helper to compute sector score using strictly included indicators only
  const computeSectorStats = (keys: ConfluenceIndicatorKey[]) => {
    const activeSectorBaseWeight = keys.reduce(
      (sum, k) => sum + (isIncluded[k] ? CONFLUENCE_WEIGHTS[k] : 0),
      0
    );
    const score =
      activeSectorBaseWeight > 0
        ? round1(
            keys.reduce(
              (sum, k) => sum + (isIncluded[k] ? scores[k] * CONFLUENCE_WEIGHTS[k] : 0),
              0
            ) / activeSectorBaseWeight
          )
        : 0;
    const weightedContribution = round2(
      keys.reduce((sum, k) => sum + (isIncluded[k] ? scores[k] * effectiveWeights[k] : 0), 0)
    );
    const effectiveWeightPct = round1(
      keys.reduce((sum, k) => sum + (isIncluded[k] ? effectiveWeights[k] * 100 : 0), 0)
    );
    return { score, weightedContribution, activeSectorBaseWeight, effectiveWeightPct };
  };

  const s1Stats = computeSectorStats(['ifp', 'whale_ratio', 'netflow', 'ssr']);
  const s2Stats = computeSectorStats(['mvrv', 'nupl', 'asopr', 'sth_mvrv']);
  const s3Stats = computeSectorStats(['cb_premium', 'etf_flow', 'puell']);
  const s4Stats = computeSectorStats(['cvd_divergence', 'leverage_funding', 'liquidation_bias']);

  const s1Score = s1Stats.score;
  const s2Score = s2Stats.score;
  const s3Score = s3Stats.score;
  const s4Score = s4Stats.score;

  const sectorListRaw: Omit<SectorEvaluation, 'isLeadingDriver' | 'history24h' | 'delta24h'>[] = [
    {
      id: 'exchange_flows',
      titleAr: '1. تدفقات المنصات والحيتان',
      weightPct: 35,
      score: s1Score,
      weightedContribution: s1Stats.weightedContribution,
      driverCohortAr: 'الحيتان وتدفقات المنصات الفورية',
      interpretationAr:
        s1Stats.activeSectorBaseWeight === 0
          ? 'مستبعد مؤقتاً — لا توجد مؤشرات حية في هذا القطاع (Fallback).'
          : s1Score >= 30
          ? 'تجميع واضح وخروج سيولة من المنصات مع زخم IFP إيجابي.'
          : s1Score <= -30
          ? 'ضغط إيداعات حيتان وتراجع مؤشر IFP نحو التصريف.'
          : 'تدفقات متوازنة بين المنصات الفورية والمشتقات.',
    },
    {
      id: 'onchain_cycle',
      titleAr: '2. مؤشرات الدورة On-Chain',
      weightPct: 25,
      score: s2Score,
      weightedContribution: s2Stats.weightedContribution,
      driverCohortAr: 'حاملو المدى الطويل والقصير (On-Chain Cycle)',
      interpretationAr:
        s2Stats.activeSectorBaseWeight === 0
          ? 'مستبعد مؤقتاً — يتطلب مفتاح CryptoQuant أو Glassnode أو إدخالاً يدوياً.'
          : s2Score >= 25
          ? 'السوق في منطقة تقييم صحية ومربحة بعيداً عن تشبع القمم.'
          : s2Score <= -25
          ? 'تضخم الأرباح غير المحققة (MVRV / NUPL) يرفع خطر جني الأرباح.'
          : 'الدورة السعرية في منطقة توازن منتصف الدورة.',
    },
    {
      id: 'institutional_miners',
      titleAr: '3. المؤسسات والمعدّنون',
      weightPct: 20,
      score: s3Score,
      weightedContribution: s3Stats.weightedContribution,
      driverCohortAr: 'المؤسسات الأمريكية وصناديق ETF',
      interpretationAr:
        s3Stats.activeSectorBaseWeight === 0
          ? 'مستبعد مؤقتاً — لا توجد تغذية حية متاحة لهذا القطاع.'
          : s3Score >= 25
          ? 'علاوة Coinbase موجبة مع تدفقات داعمة.'
          : s3Score <= -25
          ? 'خصم Coinbase سلبي مع ضغط بيع مؤسسي.'
          : 'نشاط مؤسسي مستقر ومحايد نسبياً.',
    },
    {
      id: 'derivatives_liquidity',
      titleAr: '4. المشتقات والسيولة اللحظية',
      weightPct: 20,
      score: s4Score,
      weightedContribution: s4Stats.weightedContribution,
      driverCohortAr: 'مضاربو الفيوتشرز وصنّاع السيولة',
      interpretationAr:
        s4Stats.activeSectorBaseWeight === 0
          ? 'مستبعد مؤقتاً — لا توجد تغذية حية متاحة للمشتقات.'
          : s4Score >= 25
          ? 'طلب Spot CVD صحي مع انحياز سحب السيولة الداعم للصعود.'
          : s4Score <= -25
          ? 'تضخم الرافعة المالية ومعدل التمويل ينذران باضطراب وتصفيات.'
          : 'توازن نسبي في العقود الآجلة والرافعة المالية.',
    },
  ];

  // Leading sector = highest absolute weighted contribution (among active sectors)
  let maxAbsContrib = -1;
  let leadingId: SectorEvaluation['id'] = 'exchange_flows';
  for (const s of sectorListRaw) {
    if (Math.abs(s.weightedContribution) > maxAbsContrib) {
      maxAbsContrib = Math.abs(s.weightedContribution);
      leadingId = s.id;
    }
  }

  const sectors: SectorEvaluation[] = sectorListRaw.map((s) => {
    const { history24h, delta24h } = resolveSector24hHistory(
      s.id,
      s.score,
      rawMetrics,
      options.sectorHistory24h?.[s.id]
    );
    return {
      ...s,
      isLeadingDriver: s.id === leadingId,
      history24h,
      delta24h,
    };
  });
  const leadingSector = sectors.find((s) => s.isLeadingDriver) || sectors[0];

  // Dangerous Divergence / Conflict Alerts
  const conflictAlerts: ConflictAlert[] = [];

  if (hasExplicitMeta && isLowLiveCoverage) {
    conflictAlerts.push({
      id: 'low_live_coverage_warning',
      severity: 'WARNING',
      titleAr: `⚠️ تغطية بيانات حية منخفضة (${liveDataCoveragePct}%) — تم تعليق الدخول الآلي`,
      descriptionAr:
        `نسبة المؤشرات الحية الحالية أقل من 50% (المستبعد من الحساب: ${excludedIndicatorsCount} مؤشر تقديري/غير متاح). تم استبعاد البيانات التقديرية وإعادة توزيع الأوزان نسبياً على البيانات الحية فقط لحماية القرار من الإشارات الوهمية.`,
    });
  }

  // Critical Conflict 1: Futures / Leverage bullish push while IFP AND Coinbase Premium are bearish
  const futuresBullishSignal =
    rawMetrics.futures_cvd_trend > 0.2 ||
    s4Score > 15 ||
    (rawMetrics.elr_z_score > 0.7 && rawMetrics.funding_rate > 0.018);

  if (futuresBullishSignal && scores.ifp < 0 && scores.cb_premium < 0) {
    conflictAlerts.push({
      id: 'leverage_driven_rally_risk',
      severity: 'CRITICAL',
      titleAr: '⚠️ صعود مدفوع بالرافعة المالية - خطر تصفية',
      descriptionAr:
        'تظهر مؤشرات العقود الآجلة (Futures CVD / الرافعة) ميلاً صعودياً في وقت يسجل فيه كل من مؤشر التدفق IFP وعلاوة Coinbase قراءات بيعية سالبة — هذا التباين الخطير يشير إلى غياب الطلب المؤسسي الحقيقي واحتمال حدوث موجة تصفية حادة (Long Squeeze).',
    });
  }

  // Warning Conflict 2: Futures buying heavily while Spot CVD is negative
  if (rawMetrics.futures_cvd_trend > 0.35 && rawMetrics.spot_cvd_trend < -0.15) {
    conflictAlerts.push({
      id: 'spot_futures_divergence',
      severity: 'WARNING',
      titleAr: 'تباعد سلبي بين السوق الفوري والعقود الآجلة (Spot vs Futures CVD)',
      descriptionAr:
        'الشراء يتركز في العقود الآجلة بينما تشهد المنصات الفورية (Spot) ضغط بيع صافي؛ يُنصح بعدم المطاردة السعرية قبل عودة الزخم الفوري.',
    });
  }

  // Warning Conflict 3: Extreme Leverage + Positive Funding while On-Chain Cycle overheated
  if (rawMetrics.elr_z_score >= 1.2 && rawMetrics.funding_rate >= 0.025 && rawMetrics.mvrv_z >= 2.2) {
    conflictAlerts.push({
      id: 'overheated_leverage_cycle',
      severity: 'CRITICAL',
      titleAr: 'تشبع ربحي + رافعة مالية متضخمة (خطر تصحيح عنيف)',
      descriptionAr:
        `نسبة الرافعة المقدرة (ELR Z=${rawMetrics.elr_z_score.toFixed(2)}) ومعدل التمويل (${rawMetrics.funding_rate.toFixed(4)}%) مرتفعان مع ارتفاع MVRV Z-Score، ما يضاعف حساسية السوق لأي كسر دعم.`,
    });
  }

  const attachMeta = (
    key: ConfluenceIndicatorKey,
    sectorId: SectorEvaluation['id'],
    labelAr: string,
    weightPct: number,
    rawDisplay: string
  ): IndicatorDetailRow => ({
    key,
    sectorId,
    labelAr,
    weightPct,
    effectiveWeightPct: round1(effectiveWeights[key] * 100),
    rawDisplay,
    normalizedScore: round1(scores[key]),
    sourceStatus: resolvedMeta[key].status,
    sourceName: resolvedMeta[key].sourceName,
    fetchedAt: resolvedMeta[key].fetchedAt,
    excludedFromScore: !isIncluded[key],
  });

  // Detailed 14-indicator table rows
  const indicatorRows: IndicatorDetailRow[] = [
    attachMeta(
      'ifp',
      'exchange_flows',
      'مؤشر تدفق المشتقات IFP (مقابل SMA90)',
      15,
      `${rawMetrics.ifp_value.toFixed(3)} / SMA ${rawMetrics.ifp_sma90.toFixed(3)} (Δ ${rawMetrics.ifp_gap_change >= 0 ? '+' : ''}${rawMetrics.ifp_gap_change.toFixed(4)})`
    ),
    attachMeta(
      'whale_ratio',
      'exchange_flows',
      'نسبة إيداع الحيتان (Exchange Whale Ratio)',
      8,
      rawMetrics.whale_ratio.toFixed(3)
    ),
    attachMeta(
      'netflow',
      'exchange_flows',
      'صافي تدفق المنصات (Netflow Z-Score)',
      7,
      `${rawMetrics.exchange_netflow_z >= 0 ? '+' : ''}${rawMetrics.exchange_netflow_z.toFixed(2)}σ`
    ),
    attachMeta(
      'ssr',
      'exchange_flows',
      'مذبذب نسبة العملات المستقرة (SSR Oscillator)',
      5,
      `${rawMetrics.ssr_oscillator >= 0 ? '+' : ''}${rawMetrics.ssr_oscillator.toFixed(2)}σ`
    ),
    attachMeta(
      'mvrv',
      'onchain_cycle',
      'معيار القيمة السوقية المحققة (MVRV Z-Score)',
      8,
      rawMetrics.mvrv_z.toFixed(2)
    ),
    attachMeta(
      'nupl',
      'onchain_cycle',
      'صافي الربح/الخسارة غير المحققة (NUPL)',
      6,
      rawMetrics.nupl.toFixed(3)
    ),
    attachMeta(
      'asopr',
      'onchain_cycle',
      'نسبة ربح المخرجات المعدلة (aSOPR)',
      6,
      rawMetrics.asopr.toFixed(3)
    ),
    attachMeta(
      'sth_mvrv',
      'onchain_cycle',
      'ربحية حاملي المدى القصير (STH-MVRV)',
      5,
      rawMetrics.sth_mvrv.toFixed(3)
    ),
    attachMeta(
      'cb_premium',
      'institutional_miners',
      'علاوة كوين بيس (Coinbase Premium %)',
      8,
      `${rawMetrics.coinbase_premium >= 0 ? '+' : ''}${rawMetrics.coinbase_premium.toFixed(3)}%`
    ),
    attachMeta(
      'etf_flow',
      'institutional_miners',
      'صافي تدفقات صناديق Spot ETF (مليون $)',
      7,
      `${rawMetrics.etf_netflow_musd >= 0 ? '+' : ''}$${rawMetrics.etf_netflow_musd.toFixed(1)}M`
    ),
    attachMeta(
      'puell',
      'institutional_miners',
      'مضاعف بويل للمعدّنين (Puell Multiple)',
      5,
      rawMetrics.puell_multiple.toFixed(2)
    ),
    attachMeta(
      'cvd_divergence',
      'derivatives_liquidity',
      'تباعد أحجام الفوري والعقود (Spot vs Futures CVD)',
      8,
      `Spot ${rawMetrics.spot_cvd_trend.toFixed(2)} | Fut ${rawMetrics.futures_cvd_trend.toFixed(2)}`
    ),
    attachMeta(
      'leverage_funding',
      'derivatives_liquidity',
      'نسبة الرافعة والتمويل (ELR Z & Funding Rate)',
      6,
      `ELR ${rawMetrics.elr_z_score.toFixed(2)} | FR ${rawMetrics.funding_rate.toFixed(3)}%`
    ),
    attachMeta(
      'liquidation_bias',
      'derivatives_liquidity',
      'انحياز خريطة التصفيات (Liquidation Heatmap Bias)',
      6,
      `${rawMetrics.liq_zone_bias >= 0 ? '+' : ''}${rawMetrics.liq_zone_bias.toFixed(2)}`
    ),
  ];

  const roundedScores = allKeys.reduce(
    (acc, key) => {
      acc[key] = round1(scores[key]);
      return acc;
    },
    {} as Record<ConfluenceIndicatorKey, number>
  );

  return {
    metrics: rawMetrics,
    buyPowerPct,
    sellPowerPct,
    netConfluenceScore,
    decisionTier,
    decisionLabelEn,
    decisionLabelAr,
    finalActionText,
    sectors,
    leadingSector,
    individualScores: roundedScores,
    indicatorRows,
    conflictAlerts,
    sourceLabelAr: options.sourceLabelAr || 'تدفقات حية + محرك السلسلة (BTC)',
    updatedAt: nowIso,
    indicatorMeta: resolvedMeta,
    liveDataCoveragePct,
    manualDataCoveragePct,
    activeWeightPct,
    liveIndicatorsCount,
    manualIndicatorsCount,
    fallbackIndicatorsCount,
    unavailableIndicatorsCount,
    excludedIndicatorsCount,
    includeManualInScore,
    isLowLiveCoverage,
    weightMode,
  };
}

/**
 * Parses CSV or JSON payloads containing MarketMetrics fields into a partial/full MarketMetrics object.
 * Supports either single-row CSV (header + latest values) or multi-row CSV (uses the latest row)
 * as well as key,value two-column CSV format.
 */
export function parseConfluencePayload(
  rawText: string,
  baseMetrics: MarketMetrics = DEFAULT_MARKET_METRICS
): MarketMetrics {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('النص فارغ؛ يرجى لصق بيانات JSON أو CSV صالحة.');
  }

  const normalizeKey = (k: string): keyof MarketMetrics | null => {
    const cleaned = k.trim().toLowerCase().replace(/[\s-]+/g, '_');
    const validKeys: (keyof MarketMetrics)[] = [
      'ifp_value',
      'ifp_sma90',
      'ifp_gap_change',
      'whale_ratio',
      'exchange_netflow_z',
      'ssr_oscillator',
      'mvrv_z',
      'nupl',
      'asopr',
      'sth_mvrv',
      'coinbase_premium',
      'etf_netflow_musd',
      'puell_multiple',
      'spot_cvd_trend',
      'futures_cvd_trend',
      'elr_z_score',
      'funding_rate',
      'liq_zone_bias',
    ];
    return validKeys.includes(cleaned as keyof MarketMetrics)
      ? (cleaned as keyof MarketMetrics)
      : null;
  };

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    const obj = Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed?.metrics || parsed;
    if (!obj || typeof obj !== 'object') {
      throw new Error('صيغة JSON غير صالحة لـ MarketMetrics.');
    }
    const merged: MarketMetrics = { ...baseMetrics };
    let matchedCount = 0;
    for (const [k, v] of Object.entries(obj)) {
      const targetKey = normalizeKey(k);
      const num = Number(v);
      if (targetKey && Number.isFinite(num)) {
        merged[targetKey] = num;
        matchedCount++;
      }
    }
    if (matchedCount === 0) {
      throw new Error('لم يتم العثور على أي من حقول MarketMetrics الـ 18 في ملف JSON.');
    }
    return merged;
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error('ملف CSV يجب أن يحتوي على صف العناوين وصف بيانات واحد على الأقل.');
  }

  const delimiter = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const cols0 = lines[0].split(delimiter).map((c) => c.trim().replace(/["']/g, ''));

  const merged: MarketMetrics = { ...baseMetrics };
  let matchedCount = 0;

  // Check if key,value format (metric,value)
  if (cols0.length === 2 && ['metric', 'key', 'indicator', 'name'].includes(cols0[0].toLowerCase())) {
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(delimiter).map((c) => c.trim().replace(/["']/g, ''));
      if (parts.length < 2) continue;
      const targetKey = normalizeKey(parts[0]);
      const num = Number(parts[1]);
      if (targetKey && Number.isFinite(num)) {
        merged[targetKey] = num;
        matchedCount++;
      }
    }
  } else {
    // Wide table CSV: header row + take last row
    const lastRow = lines[lines.length - 1].split(delimiter).map((c) => c.trim().replace(/["']/g, ''));
    for (let i = 0; i < cols0.length; i++) {
      const targetKey = normalizeKey(cols0[i]);
      if (!targetKey || i >= lastRow.length) continue;
      const num = Number(lastRow[i]);
      if (Number.isFinite(num)) {
        merged[targetKey] = num;
        matchedCount++;
      }
    }
  }

  if (matchedCount === 0) {
    throw new Error('تعذر مطابقة أعمدة CSV مع حقول MarketMetrics.');
  }

  return merged;
}

export function buildSampleConfluenceJson(metrics: MarketMetrics = DEFAULT_MARKET_METRICS): string {
  return JSON.stringify(metrics, null, 2);
}
