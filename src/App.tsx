import React, { useState, useEffect, useCallback, useMemo, lazy, Suspense } from 'react';
import {
  TrendingUp,
  RefreshCw,
  ShieldAlert,
  Printer,
  HelpCircle,
  Clock,
  Sparkles,
  Info,
  ExternalLink,
  Calculator,
  ArrowRightLeft,
  Bell,
  X,
} from 'lucide-react';
import { Header } from './components/Header';
import { HeroCoinCard } from './components/HeroCoinCard';
import { QuickStatsRibbon } from './components/QuickStatsRibbon';
import { CryptoDataGrid } from './components/CryptoDataGrid';
import { CandlestickChart } from './components/CandlestickChart';
import { VolumeAndMomentum } from './components/VolumeAndMomentum';
import { CommunityAndConsensus } from './components/CommunityAndConsensus';
import { SummaryCard } from './components/SummaryCard';
import { AiAnalysisCard } from './components/AiAnalysisCard';
import { MultiTimeframeCard } from './components/MultiTimeframeCard';
import { DerivativesCard } from './components/DerivativesCard';
import { NewsAndSentiment } from './components/NewsAndSentiment';
import { FearAndGreedPanel } from './components/FearAndGreedPanel';
import { CorrelationHeatmap } from './components/CorrelationHeatmap';
import { SignalScoreCard } from './components/SignalScoreCard';
import { ExecutionQualityCard } from './components/ExecutionQualityCard';
import { getSampleOrCalculatedEvidence } from './lib/stats/sampleEvidence';
import { FundamentalBadge } from './components/fundamentals/FundamentalBadge';
import { FavoritesWatchlistBar } from './components/FavoritesWatchlistBar';
import { SmcOrderBlockCard } from './components/SmcOrderBlockCard';
import { UnifiedDecisionPipelineCard } from './components/UnifiedDecisionPipelineCard';
import { LiveVirtualAutoTraderCard } from './components/LiveVirtualAutoTraderCard';
import { IfpFlowPanel } from './components/IfpFlowPanel';
import { MasterConfluencePanel } from './components/MasterConfluencePanel';
import { SmartSuiteHub } from './components/SmartSuiteHub';

// Lazy-loaded heavy modals & secondary views (Code-Splitting)
const RiskCalculatorModal = lazy(() => import('./components/RiskCalculatorModal').then((m) => ({ default: m.RiskCalculatorModal })));
const ScreenerModal = lazy(() => import('./components/ScreenerModal').then((m) => ({ default: m.ScreenerModal })));
const PortfolioTracker = lazy(() => import('./components/PortfolioTracker').then((m) => ({ default: m.PortfolioTracker })));
const SmartAlertsModal = lazy(() => import('./components/SmartAlertsModal').then((m) => ({ default: m.SmartAlertsModal })));
const BacktestingModal = lazy(() => import('./components/BacktestingModal').then((m) => ({ default: m.BacktestingModal })));
const LegalDisclaimerModal = lazy(() => import('./components/LegalDisclaimerModal').then((m) => ({ default: m.LegalDisclaimerModal })));
const UsdtCalculatorModal = lazy(() => import('./components/UsdtCalculatorModal').then((m) => ({ default: m.UsdtCalculatorModal })));
const ComprehensiveReportModal = lazy(() => import('./components/ComprehensiveReportModal').then((m) => ({ default: m.ComprehensiveReportModal })));
const ErrorLogModal = lazy(() => import('./components/ErrorLogModal').then((m) => ({ default: m.ErrorLogModal })));
const TradingJournalModal = lazy(() => import('./components/TradingJournalModal').then((m) => ({ default: m.TradingJournalModal })));
const PaperTradingModal = lazy(() => import('./components/PaperTradingModal').then((m) => ({ default: m.PaperTradingModal })));
const ChartVisionModal = lazy(() => import('./components/ChartVisionModal').then((m) => ({ default: m.ChartVisionModal })));
const DerivativesLiquidityModal = lazy(() => import('./components/DerivativesLiquidityModal').then((m) => ({ default: m.DerivativesLiquidityModal })));
const MarketOverviewModal = lazy(() => import('./components/MarketOverviewModal').then((m) => ({ default: m.MarketOverviewModal })));
const WhaleCalendarModal = lazy(() => import('./components/WhaleCalendarModal').then((m) => ({ default: m.WhaleCalendarModal })));
const ShareAnalysisCardModal = lazy(() => import('./components/ShareAnalysisCardModal').then((m) => ({ default: m.ShareAnalysisCardModal })));
const ExecutionLiquidityModal = lazy(() => import('./components/ExecutionLiquidityModal').then((m) => ({ default: m.ExecutionLiquidityModal })));
const EvidenceGatekeeperModal = lazy(() => import('./components/evidence/EvidenceGatekeeperModal').then((m) => ({ default: m.EvidenceGatekeeperModal })));
const OneClickAnalysisModal = lazy(() => import('./components/pipeline/OneClickAnalysisModal').then((m) => ({ default: m.OneClickAnalysisModal })));
const LiveExecutionDashboard = lazy(() => import('./components/live/LiveExecutionDashboard').then((m) => ({ default: m.LiveExecutionDashboard })));
const FundamentalScreenerModal = lazy(() => import('./components/fundamentals/FundamentalScreenerModal').then((m) => ({ default: m.FundamentalScreenerModal })));
const BrainCommandCenter = lazy(() => import('./components/brain/BrainCommandCenter').then((m) => ({ default: m.BrainCommandCenter })));
const FavoritesWatchlistModal = lazy(() => import('./components/FavoritesWatchlistModal').then((m) => ({ default: m.FavoritesWatchlistModal })));
const SmartDcaSimulatorModal = lazy(() => import('./components/SmartDcaSimulatorModal').then((m) => ({ default: m.SmartDcaSimulatorModal })));
const StressTestSimulatorModal = lazy(() => import('./components/StressTestSimulatorModal').then((m) => ({ default: m.StressTestSimulatorModal })));
const CommandPaletteModal = lazy(() => import('./components/CommandPaletteModal').then((m) => ({ default: m.CommandPaletteModal })));
const TradingAgentsModal = lazy(() => import('./components/TradingAgentsModal').then((m) => ({ default: m.TradingAgentsModal })));
const JaneStreetSkillsModal = lazy(() => import('./components/JaneStreetSkillsModal').then((m) => ({ default: m.JaneStreetSkillsModal })));
import { CcxtExchangeSelector, CcxtExchangeChoice } from './components/CcxtExchangeSelector';
import { FooterStatusRibbon } from './components/FooterStatusRibbon';
import { evaluatePriceAlerts, playAlertSound } from './services/alertManager';
import { errorLogger } from './services/errorLogger';
import { CoinDetail, FearAndGreedData, DerivativesData, OHLCV, TechnicalAnalysisResult } from './types/crypto';
import { runCompleteTechnicalAnalysis } from './utils/technicalIndicators';
import { computeSignalScore, SignalWeightsConfig, DEFAULT_SIGNAL_WEIGHTS } from './utils/signalScore';
import { Currency } from './utils/formatters';
import { analyzeIfpSignal, IfpAnalysisResult, IfpRawInputRecord } from './utils/ifpEngine';
import { AutoTraderEngine, ConfluenceGateContext } from './lib/brain/autoTrader';
import { addBrainAlert } from './lib/brain/brainStorage';
import { playSmartAlertSound } from './utils/soundAlertEngine';
import {
  DEFAULT_MARKET_METRICS,
  MarketMetrics,
  SectorHistory24hMap,
  ConfluenceWeightMode,
  evaluateMasterConfluence,
  syncMetricsWithIfpAnalysis,
} from './utils/masterConfluenceEngine';
import type { MarketRegimeResult } from '../shared/regimeDetector';
import type { CvdSnapshot } from '../server/services/cvdStreamService';

async function fetchJsonWithRetry(url: string, retries = 2, delayMs = 450): Promise<any | null> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Transient network error, retry after short delay
    }
    if (attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return null;
}

function buildFallbackCoinData(sym: string): { detail: CoinDetail; candles: OHLCV[] } {
  const basePrices: Record<string, number> = {
    BTC: 64250,
    ETH: 3420,
    SOL: 178.5,
    PYTH: 0.425,
    BNB: 595,
    XRP: 0.615,
    AVAX: 36.8,
    LINK: 17.9,
    SUI: 1.88,
    NEAR: 6.45,
  };
  const basePrice = basePrices[sym.toUpperCase()] || 10.0;
  const nowSec = Math.floor(Date.now() / 1000);
  const candles: OHLCV[] = Array.from({ length: 60 }, (_, idx) => {
    const wave = Math.sin(idx * 0.25) * 0.018 + (idx - 30) * 0.0008;
    const close = Number((basePrice * (1 + wave)).toFixed(6));
    const open = Number((close * (1 - 0.004 * Math.cos(idx))).toFixed(6));
    const high = Number((Math.max(open, close) * 1.012).toFixed(6));
    const low = Number((Math.min(open, close) * 0.988).toFixed(6));
    return {
      time: nowSec - (60 - idx) * 86400,
      open,
      high,
      low,
      close,
      volume: Math.round(1250000 * (1 + 0.3 * Math.abs(Math.sin(idx)))),
    };
  });
  const lastClose = candles[candles.length - 1].close;
  const detail: CoinDetail = {
    id: sym.toLowerCase(),
    symbol: sym.toUpperCase(),
    name: sym.toUpperCase(),
    image: '',
    current_price: lastClose,
    market_cap: lastClose * 150000000,
    market_cap_rank: sym === 'BTC' ? 1 : sym === 'ETH' ? 2 : sym === 'SOL' ? 5 : 40,
    fully_diluted_valuation: lastClose * 250000000,
    total_volume: lastClose * 18000000,
    high_24h: Number((lastClose * 1.032).toFixed(6)),
    low_24h: Number((lastClose * 0.968).toFixed(6)),
    price_change_24h: Number((lastClose * 0.021).toFixed(6)),
    price_change_percentage_24h: 2.1,
    price_change_percentage_7d: 5.4,
    price_change_percentage_30d: 11.2,
    price_change_percentage_1y: 42.5,
    circulating_supply: 150000000,
    total_supply: 250000000,
    max_supply: 250000000,
    ath: Number((lastClose * 1.45).toFixed(6)),
    ath_change_percentage: -31.0,
    ath_date: new Date(Date.now() - 90 * 86400000).toISOString(),
    atl: Number((lastClose * 0.35).toFixed(6)),
    atl_change_percentage: 185.0,
    atl_date: new Date(Date.now() - 365 * 86400000).toISOString(),
    last_updated: new Date().toISOString(),
    sentiment_votes_up_percentage: 76,
    sentiment_votes_down_percentage: 24,
  };
  return { detail, candles };
}

export default function App() {
  const getInitialSymbol = () => {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const coinParam = urlParams.get('coin');
      if (coinParam) return coinParam.toUpperCase();

      const pathParts = window.location.pathname.split('/');
      if (pathParts[1] === 'coin' && pathParts[2]) {
        return pathParts[2].toUpperCase();
      }
    } catch {
      // ignore
    }
    return 'PYTH';
  };

  const [symbol, setSymbol] = useState<string>(getInitialSymbol);
  const [currency, setCurrency] = useState<Currency>('USDT');
  const [timeframe, setTimeframe] = useState<'4h' | '1d' | '1w'>('1d');
  const [activeTab, setActiveTab] = useState<string>('dashboard');
  const [viewMode, setViewMode] = useState<'pro' | 'simple'>('pro');

  // Core Data States
  const [coinDetail, setCoinDetail] = useState<CoinDetail | null>(null);
  const [derivatives, setDerivatives] = useState<DerivativesData | null>(null);
  const [klines, setKlines] = useState<OHLCV[]>([]);
  const [fearGreed, setFearGreed] = useState<FearAndGreedData>({
    value: 62,
    classification: 'Greed',
    classification_ar: 'طمع',
    timestamp: String(Date.now()),
  });

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastUpdated, setLastUpdated] = useState<string>(new Date().toLocaleTimeString('ar-EG'));
  const [nextRefreshSeconds, setNextRefreshSeconds] = useState<number>(60);
  const [ifpAnalysis, setIfpAnalysis] = useState<IfpAnalysisResult | null>(null);
  const [isLoadingIfp, setIsLoadingIfp] = useState<boolean>(false);
  const [confluenceMetrics, setConfluenceMetrics] = useState<MarketMetrics>(DEFAULT_MARKET_METRICS);
  const [sectorHistory24h, setSectorHistory24h] = useState<SectorHistory24hMap | undefined>(undefined);
  const [confluenceIndicatorMeta, setConfluenceIndicatorMeta] = useState<Record<string, { status: 'live' | 'fallback' | 'manual' | 'unavailable'; sourceName: string; fetchedAt: string }> | undefined>(undefined);
  const [confluenceSourceLabel, setConfluenceSourceLabel] = useState<string>('مزامنة حية مع التدفقات والمشتقات');
  const [confluenceUpdatedAt, setConfluenceUpdatedAt] = useState<string>(new Date().toISOString());
  const [isLoadingConfluence, setIsLoadingConfluence] = useState<boolean>(false);
  const [isCustomConfluenceOverride, setIsCustomConfluenceOverride] = useState<boolean>(false);
  const [scannerCoinScores, setScannerCoinScores] = useState<
    Record<string, { score: number; hasCriticalConflict?: boolean; tier?: string }>
  >({});
  const [selectedExchange, setSelectedExchange] = useState<CcxtExchangeChoice>('okx');
  const [marketRegime, setMarketRegime] = useState<MarketRegimeResult | null>(null);
  const [cvdSnapshot, setCvdSnapshot] = useState<CvdSnapshot | null>(null);
  const [confluenceWeightMode, setConfluenceWeightMode] = useState<ConfluenceWeightMode>('free_live');
  const [correlationSeries, setCorrelationSeries] = useState<Record<string, number[]> | undefined>(undefined);
  const [correlationDataSource, setCorrelationDataSource] = useState<'live' | 'fallback'>('fallback');

  // Modals Visibility
  const [isDisclaimerOpen, setIsDisclaimerOpen] = useState<boolean>(false);
  const [isUsdtCalcOpen, setIsUsdtCalcOpen] = useState<boolean>(false);
  const [isCalculatorOpen, setIsCalculatorOpen] = useState<boolean>(false);
  const [isScreenerOpen, setIsScreenerOpen] = useState<boolean>(false);
  const [isPortfolioOpen, setIsPortfolioOpen] = useState<boolean>(false);
  const [isAlertsOpen, setIsAlertsOpen] = useState<boolean>(false);
  const [isBacktestOpen, setIsBacktestOpen] = useState<boolean>(false);
  const [isErrorLogOpen, setIsErrorLogOpen] = useState<boolean>(false);
  const [isReportModalOpen, setIsReportModalOpen] = useState<boolean>(false);
  const [isJournalOpen, setIsJournalOpen] = useState<boolean>(false);
  const [isPaperTradingOpen, setIsPaperTradingOpen] = useState<boolean>(false);
  const [isChartVisionOpen, setIsChartVisionOpen] = useState<boolean>(false);
  const [isDerivativesProOpen, setIsDerivativesProOpen] = useState<boolean>(false);
  const [isHeatmapOpen, setIsHeatmapOpen] = useState<boolean>(false);
  const [isWhaleCalendarOpen, setIsWhaleCalendarOpen] = useState<boolean>(false);
  const [isShareCardOpen, setIsShareCardOpen] = useState<boolean>(false);
  const [isExecutionModalOpen, setIsExecutionModalOpen] = useState<boolean>(false);
  const [isEvidenceGateOpen, setIsEvidenceGateOpen] = useState<boolean>(false);
  const [isOneClickAnalysisOpen, setIsOneClickAnalysisOpen] = useState<boolean>(false);
  const [isLiveExecutionOpen, setIsLiveExecutionOpen] = useState<boolean>(false);
  const [isFundamentalsOpen, setIsFundamentalsOpen] = useState<boolean>(false);
  const [isWatchlistModalOpen, setIsWatchlistModalOpen] = useState<boolean>(false);
  const [isSmartDcaOpen, setIsSmartDcaOpen] = useState<boolean>(false);
  const [isStressTestOpen, setIsStressTestOpen] = useState<boolean>(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState<boolean>(false);
  const [isTradingAgentsOpen, setIsTradingAgentsOpen] = useState<boolean>(false);
  const [isJaneStreetOpen, setIsJaneStreetOpen] = useState<boolean>(false);
  const [activeTriggerToast, setActiveTriggerToast] = useState<{
    symbol: string;
    message: string;
    targetValue?: number;
    livePrice: number;
    channels?: any;
  } | null>(null);
  const [errorLogDefaultTab, setErrorLogDefaultTab] = useState<'sources' | 'logs' | 'sentry'>('sources');

  const handleOpenErrorModal = (tab: 'sources' | 'logs' | 'sentry' = 'sources') => {
    setErrorLogDefaultTab(tab);
    setIsErrorLogOpen(true);
  };

  // Global Ctrl+K / Cmd+K Command Palette Shortcut
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  // Global AutoTrader Event Subscription: instant Web Audio + Visual Toast + Server Signal Dispatch
  useEffect(() => {
    const engine = AutoTraderEngine.getInstance();
    return engine.subscribeEvents((ev) => {
      const cfg = engine.getState().settings;
      const soundKind =
        ev.kind === 'trade_entry'
          ? 'trade_entry'
          : ev.kind === 'profit_tp'
          ? 'profit_tp'
          : ev.kind === 'trailing_sl'
          ? 'trailing_sl'
          : 'warning_veto';
      playSmartAlertSound(soundKind, cfg.soundAlertsEnabled);

      setActiveTriggerToast({
        symbol: ev.coin,
        message: `${ev.titleAr} — ${ev.messageAr}`,
        livePrice: ev.price || 0,
      });

      if (cfg.telegramDispatchEnabled || cfg.webhookDispatchEnabled) {
        fetch('/api/signals/dispatch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: ev.coin,
            eventType: ev.kind.toUpperCase(),
            titleAr: ev.titleAr,
            messageAr: ev.messageAr,
            channels: {
              telegram: cfg.telegramDispatchEnabled,
              webhook: cfg.webhookDispatchEnabled,
            },
          }),
        }).catch(() => {});
      }
    });
  }, []);

  const handleWhaleSpikeAlert = useCallback(
    (payload: { symbol: string; side: 'buy' | 'sell'; notionalUsd: number; price: number }) => {
      const engine = AutoTraderEngine.getInstance();
      const cfg = engine.getState().settings;
      playSmartAlertSound('whale_alert', cfg.soundAlertsEnabled);

      const dirLabel = payload.side === 'buy' ? 'شراء حوت ضخم' : 'بيع حوت ضخم';
      const msg = `تم رصد ${dirLabel} على ${payload.symbol} بقيمة $${payload.notionalUsd.toLocaleString()} عند سعر $${payload.price}`;
      addBrainAlert({
        coin: payload.symbol,
        type: 'WHALE_ALERT',
        titleAr: `رادار الحيتان (${payload.symbol}): ${dirLabel}`,
        messageAr: msg,
        severity: payload.side === 'buy' ? 'success' : 'warning',
      });
      setActiveTriggerToast({
        symbol: payload.symbol,
        message: msg,
        livePrice: payload.price,
      });

      if (cfg.telegramDispatchEnabled || cfg.webhookDispatchEnabled) {
        fetch('/api/signals/dispatch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: payload.symbol,
            eventType: 'WHALE_ALERT',
            titleAr: `رادار الحيتان: ${dirLabel} على ${payload.symbol}`,
            messageAr: msg,
            channels: {
              telegram: cfg.telegramDispatchEnabled,
              webhook: cfg.webhookDispatchEnabled,
            },
          }),
        }).catch(() => {});
      }
    },
    []
  );

  // Favorites
  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('crypto_user_favorites');
      return saved ? JSON.parse(saved) : ['BTC', 'ETH', 'SOL', 'PYTH'];
    } catch {
      return ['BTC', 'ETH', 'SOL', 'PYTH'];
    }
  });

  const isFavorite = favorites.includes(symbol);

  const handleToggleFavorite = () => {
    const updated = isFavorite ? favorites.filter((s) => s !== symbol) : [...favorites, symbol];
    setFavorites(updated);
    localStorage.setItem('crypto_user_favorites', JSON.stringify(updated));
  };

  const handleToggleFavoriteSymbol = (targetSym: string) => {
    const cleaned = targetSym.toUpperCase();
    const exists = favorites.includes(cleaned);
    const updated = exists ? favorites.filter((s) => s !== cleaned) : [...favorites, cleaned];
    setFavorites(updated);
    localStorage.setItem('crypto_user_favorites', JSON.stringify(updated));
  };

  // Check first time legal disclaimer acknowledgement
  useEffect(() => {
    const acknowledged = localStorage.getItem('legal_disclaimer_accepted');
    if (!acknowledged) {
      setIsDisclaimerOpen(true);
    }
  }, []);

  const handleAcceptDisclaimer = () => {
    localStorage.setItem('legal_disclaimer_accepted', 'true');
    setIsDisclaimerOpen(false);
  };

  const handleSelectSymbol = (newSymbol: string) => {
    const cleaned = newSymbol.toUpperCase();
    setSymbol(cleaned);
    try {
      const newUrl = `${window.location.pathname}?coin=${cleaned}`;
      window.history.pushState({ path: newUrl }, '', newUrl);
    } catch {
      // ignore
    }
  };

  // Fetch all Coin & Market Data with resilient retry & fallback
  const loadCoinData = useCallback(async (isSilent = false) => {
    if (!isSilent) setIsLoading(true);
    setIsRefreshing(true);

    try {
      const [detailData, klinesData, fgData] = await Promise.all([
        fetchJsonWithRetry(`/api/crypto/${symbol}`, 2, 450),
        fetchJsonWithRetry(`/api/klines/${symbol}?interval=${timeframe}`, 2, 450),
        fetchJsonWithRetry('/api/fear-greed', 1, 400),
      ]);

      if (detailData?.detail) {
        setCoinDetail(detailData.detail);
        if (detailData.detail.current_price) {
          evaluatePriceAlerts({ [symbol]: detailData.detail.current_price }, (alert, price) => {
            playAlertSound();
            setActiveTriggerToast({
              symbol: alert.symbol,
              message: alert.message,
              targetValue: alert.targetValue,
              livePrice: price,
              channels: alert.channels,
            });
          });
        }
      } else {
        setCoinDetail((prev) => {
          if (prev && prev.symbol.toUpperCase() === symbol.toUpperCase()) return prev;
          return buildFallbackCoinData(symbol).detail;
        });
      }

      if (detailData?.derivatives) {
        setDerivatives(detailData.derivatives);
      }

      if (klinesData?.candles && Array.isArray(klinesData.candles) && klinesData.candles.length > 0) {
        setKlines(klinesData.candles);
      } else {
        setKlines((prev) => (prev && prev.length > 0 ? prev : buildFallbackCoinData(symbol).candles));
      }

      if (fgData?.value !== undefined) {
        setFearGreed(fgData);
      }

      setLastUpdated(new Date().toLocaleTimeString('ar-EG'));
      setNextRefreshSeconds(60);
    } catch (err: any) {
      console.warn('Transient issue loading coin data:', err);
      errorLogger.logWarning(
        `تحديث بيانات ${symbol}`,
        `تذبذب مؤقت أثناء جلب بيانات العملة (${symbol})؛ تم تفعيل البيانات الاحتياطية المرنة.`
      );
      setCoinDetail((prev) => prev || buildFallbackCoinData(symbol).detail);
      setKlines((prev) => (prev && prev.length > 0 ? prev : buildFallbackCoinData(symbol).candles));
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [symbol, timeframe]);

  useEffect(() => {
    loadCoinData();
  }, [loadCoinData]);

  // Load BTC Spot/Derivatives IFP Flow Data (Confirmation Filter + Chart)
  const loadIfpFlowData = useCallback(async () => {
    setIsLoadingIfp(true);
    try {
      const data = await fetchJsonWithRetry('/api/onchain/ifp?days=210', 1, 400);
      if (data?.records && Array.isArray(data.records) && data.records.length > 0) {
        const computed = analyzeIfpSignal(data.records, {
          smaPeriod: 90,
          sourceName: data.sourceLabelAr || data.source || 'Binance Spot/Futures Live Feed',
        });
        setIfpAnalysis(computed);
      }
    } catch (err) {
      console.warn('Failed to fetch IFP flow data:', err);
    } finally {
      setIsLoadingIfp(false);
    }
  }, []);

  useEffect(() => {
    loadIfpFlowData();
  }, [loadIfpFlowData]);

  const handleImportIfpRecords = useCallback(
    (records: IfpRawInputRecord[], sourceName: string) => {
      const computed = analyzeIfpSignal(records, {
        smaPeriod: 90,
        sourceName,
      });
      setIfpAnalysis(computed);
    },
    []
  );

  // Load Master 14-Indicator Confluence Metrics (API / Webhook)
  const loadConfluenceMetrics = useCallback(async () => {
    setIsLoadingConfluence(true);
    try {
      const data = await fetchJsonWithRetry('/api/confluence/metrics', 1, 400);
      if (data?.metrics) {
        setConfluenceMetrics((prev) => ({ ...prev, ...data.metrics }));
        setSectorHistory24h(data.sectorHistory24h || undefined);
        setConfluenceIndicatorMeta(data.indicatorMeta || undefined);
        setConfluenceWeightMode(data.weightMode === 'classic' ? 'classic' : 'free_live');
        setConfluenceSourceLabel(data.sourceLabelAr || 'مزامنة حية (API / Webhook)');
        setConfluenceUpdatedAt(data.updatedAt || new Date().toISOString());
        setIsCustomConfluenceOverride(false);
      }
    } catch (err) {
      console.warn('Failed to fetch master confluence metrics:', err);
    } finally {
      setIsLoadingConfluence(false);
    }
  }, []);

  useEffect(() => {
    loadConfluenceMetrics();
  }, [loadConfluenceMetrics]);

  const handleUpdateConfluenceMetrics = useCallback(
    (nextMetrics: MarketMetrics, sourceLabelAr: string) => {
      const nowIso = new Date().toISOString();
      setConfluenceMetrics(nextMetrics);
      setConfluenceSourceLabel(sourceLabelAr);
      setConfluenceUpdatedAt(nowIso);
      setIsCustomConfluenceOverride(true);
      setConfluenceIndicatorMeta({
        ifp: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        whale_ratio: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        netflow: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        ssr: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        mvrv: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        nupl: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        asopr: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        sth_mvrv: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        cb_premium: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        etf_flow: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        puell: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        cvd_divergence: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        leverage_funding: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
        liquidation_bias: { status: 'manual', sourceName: sourceLabelAr, fetchedAt: nowIso },
      });
    },
    []
  );

  const handleResetConfluenceToLive = useCallback(async () => {
    try {
      await fetch('/api/confluence/webhook', { method: 'DELETE' });
    } catch {
      // ignore
    }
    setIsCustomConfluenceOverride(false);
    loadConfluenceMetrics();
  }, [loadConfluenceMetrics]);

  // Fetch Market Regime Detector state for the active symbol & timeframe
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const data = await fetchJsonWithRetry(
        `/api/regime/${encodeURIComponent(symbol)}?timeframe=${encodeURIComponent(timeframe)}`,
        1,
        400
      );
      if (!cancelled && data && data.regime) {
        setMarketRegime(data as MarketRegimeResult);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol, timeframe]);

  // Connect live Spot vs Futures CVD stream via SSE (with REST fallback)
  useEffect(() => {
    let cancelled = false;
    let es: EventSource | null = null;
    const cleanSym = encodeURIComponent(symbol);

    const loadSnapshotFallback = async () => {
      const snap = await fetchJsonWithRetry(`/api/orderflow/cvd/${cleanSym}`, 0, 300);
      if (!cancelled && snap && typeof snap.spotCvdUsd === 'number') {
        setCvdSnapshot(snap as CvdSnapshot);
      }
    };

    loadSnapshotFallback();

    if (typeof EventSource !== 'undefined') {
      try {
        es = new EventSource(`/api/orderflow/cvd/${cleanSym}/stream`);
        es.onmessage = (event) => {
          if (cancelled) return;
          try {
            const parsed = JSON.parse(event.data);
            if (parsed && typeof parsed.spotCvdUsd === 'number') {
              setCvdSnapshot(parsed as CvdSnapshot);
            }
          } catch {
            // ignore malformed SSE chunk
          }
        };
        es.onerror = () => {
          // Allow EventSource auto-retry; keep latest snapshot visible
        };
      } catch {
        // Fallback REST snapshot already loaded
      }
    }

    return () => {
      cancelled = true;
      if (es) {
        es.close();
      }
    };
  }, [symbol]);

  const masterConfluenceResult = useMemo(() => {
    const baseMetrics = isCustomConfluenceOverride
      ? confluenceMetrics
      : syncMetricsWithIfpAnalysis(confluenceMetrics, ifpAnalysis);
    const hasCvdTrades =
      !!cvdSnapshot &&
      (cvdSnapshot.spotTradesCount > 0 || cvdSnapshot.futuresTradesCount > 0);
    const effectiveMetrics =
      !isCustomConfluenceOverride && hasCvdTrades && cvdSnapshot
        ? {
            ...baseMetrics,
            spot_cvd_trend: cvdSnapshot.spotCvdTrend,
            futures_cvd_trend: cvdSnapshot.futuresCvdTrend,
          }
        : baseMetrics;
    const effectiveIndicatorMeta =
      !isCustomConfluenceOverride && cvdSnapshot
        ? {
            ...(confluenceIndicatorMeta || {}),
            cvd_divergence: {
              status: cvdSnapshot.isLive ? 'live' : 'fallback',
              sourceName: 'Binance Spot/Futures WS CVD',
              fetchedAt: cvdSnapshot.updatedAt,
            },
          }
        : confluenceIndicatorMeta;
    return evaluateMasterConfluence(effectiveMetrics, {
      sourceLabelAr: confluenceSourceLabel,
      updatedAt: confluenceUpdatedAt,
      sectorHistory24h: isCustomConfluenceOverride ? undefined : sectorHistory24h,
      indicatorMeta: effectiveIndicatorMeta as any,
      weightMode: confluenceWeightMode,
    });
  }, [
    confluenceMetrics,
    ifpAnalysis,
    isCustomConfluenceOverride,
    confluenceSourceLabel,
    confluenceUpdatedAt,
    sectorHistory24h,
    confluenceIndicatorMeta,
    cvdSnapshot,
    confluenceWeightMode,
  ]);

  // Fetch live Pearson correlation series (last 60 daily closes) for active & favorite coins
  useEffect(() => {
    let cancelled = false;
    const syms = Array.from(new Set([symbol, ...favorites, 'BTC', 'ETH', 'SOL', 'BNB'])).slice(0, 8);
    (async () => {
      const data = await fetchJsonWithRetry(
        `/api/portfolio/correlation-series?symbols=${encodeURIComponent(syms.join(','))}&timeframe=1d&limit=60`,
        0,
        350
      );
      if (!cancelled && data?.series) {
        setCorrelationSeries(data.series);
        setCorrelationDataSource(data.overallSource === 'live' ? 'live' : 'fallback');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol, favorites]);

  // Auto-refresh countdown every 60 seconds
  useEffect(() => {
    const timer = setInterval(() => {
      setNextRefreshSeconds((prev) => {
        if (prev <= 1) {
          loadCoinData(true);
          return 60;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [loadCoinData]);

  // Signal Score Weights Configuration
  const [signalWeights, setSignalWeights] = useState<SignalWeightsConfig>(() => {
    try {
      const saved = localStorage.getItem('signal_score_weights');
      return saved ? JSON.parse(saved) : DEFAULT_SIGNAL_WEIGHTS;
    } catch {
      return DEFAULT_SIGNAL_WEIGHTS;
    }
  });

  const handleSaveSignalWeights = (newWeights: SignalWeightsConfig) => {
    setSignalWeights(newWeights);
    try {
      localStorage.setItem('signal_score_weights', JSON.stringify(newWeights));
    } catch {
      // ignore
    }
  };

  // Run Technical Analysis
  const analysisResult = useMemo<TechnicalAnalysisResult | null>(() => {
    if (!coinDetail || !klines || klines.length === 0) return null;

    try {
      return runCompleteTechnicalAnalysis(
        klines,
        coinDetail.current_price,
        coinDetail.sentiment_votes_up_percentage || 80,
        coinDetail.price_change_percentage_7d || 0,
        coinDetail.price_change_percentage_1y || 0
      );
    } catch (err) {
      console.error('Technical analysis calculation failed:', err);
      return null;
    }
  }, [coinDetail, klines]);

  // Compute Aggregated Signal Score
  const signalScoreResult = useMemo(() => {
    if (!analysisResult || !klines || klines.length === 0) return null;
    try {
      return computeSignalScore(klines, analysisResult, fearGreed, signalWeights);
    } catch (err) {
      console.error('Signal Score calculation failed:', err);
      return null;
    }
  }, [analysisResult, klines, fearGreed, signalWeights]);

  const [isRefreshingFearGreed, setIsRefreshingFearGreed] = useState<boolean>(false);

  const handleRefreshFearGreed = async () => {
    setIsRefreshingFearGreed(true);
    try {
      const data = await fetchJsonWithRetry('/api/fear-greed', 1, 400);
      if (data && data.value !== undefined) {
        setFearGreed(data);
      }
    } catch (err) {
      console.warn('Failed to refresh fear & greed:', err);
    } finally {
      setIsRefreshingFearGreed(false);
    }
  };

  const handleTabChange = (tab: string) => {
    setActiveTab(tab);
    if (tab === 'fear-greed') {
      const el = document.getElementById('fear-greed-section');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
    if (tab === 'correlation') {
      const el = document.getElementById('correlation-section');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
    if (tab === 'journal') setIsJournalOpen(true);
    if (tab === 'paper-trading') setIsPaperTradingOpen(true);
    if (tab === 'chart-vision') setIsChartVisionOpen(true);
    if (tab === 'derivatives-pro') setIsDerivativesProOpen(true);
    if (tab === 'heatmap') setIsHeatmapOpen(true);
    if (tab === 'whales-calendar') setIsWhaleCalendarOpen(true);
    if (tab === 'share-card') setIsShareCardOpen(true);
    if (tab === 'usdt-calc') setIsUsdtCalcOpen(true);
    if (tab === 'calculator') setIsCalculatorOpen(true);
    if (tab === 'screener') setIsScreenerOpen(true);
    if (tab === 'portfolio') setIsPortfolioOpen(true);
    if (tab === 'alerts') setIsAlertsOpen(true);
    if (tab === 'backtest') setIsBacktestOpen(true);
    if (tab === 'pdf-report') setIsReportModalOpen(true);
    if (tab === 'execution-liquidity') setIsExecutionModalOpen(true);
    if (tab === 'evidence-gate') setIsEvidenceGateOpen(true);
    if (tab === 'one-click-analysis') setIsOneClickAnalysisOpen(true);
    if (tab === 'live-execution') setIsLiveExecutionOpen(true);
    if (tab === 'fundamentals') setIsFundamentalsOpen(true);
    if (tab === 'smart-dca') setIsSmartDcaOpen(true);
    if (tab === 'stress-test') setIsStressTestOpen(true);
    if (tab === 'trading-agents') setIsTradingAgentsOpen(true);
    if (tab === 'jane-street') setIsJaneStreetOpen(true);
    if (tab === 'watchlist') setIsWatchlistModalOpen(true);
    if (tab === 'error-log') handleOpenErrorModal('sources');
  };

  const currentEvidence = useMemo(() => {
    return getSampleOrCalculatedEvidence(symbol);
  }, [symbol]);

  const handlePrint = () => {
    setIsReportModalOpen(true);
  };

  return (
    <div className="min-h-screen bg-[#050b08] text-slate-100 flex flex-col font-sans selection:bg-emerald-500/30 selection:text-emerald-200">
      <Header
        currentSymbol={symbol}
        onSelectSymbol={handleSelectSymbol}
        currency={currency}
        onChangeCurrency={setCurrency}
        lastUpdated={lastUpdated}
        onRefresh={() => loadCoinData(false)}
        isRefreshing={isRefreshing}
        activeTab={activeTab}
        onChangeTab={handleTabChange}
        onOpenDisclaimer={() => setIsDisclaimerOpen(true)}
        viewMode={viewMode}
        onToggleViewMode={() => setViewMode(viewMode === 'pro' ? 'simple' : 'pro')}
        favoritesCount={favorites.length}
        onOpenWatchlist={() => setIsWatchlistModalOpen(true)}
        onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
      />

      {/* شريط الوصول السريع إلى مركز القيادة المبسّط (4 شاشات • V11 All-Weather) */}
      <div dir="rtl" className="border-b border-emerald-900/40 bg-slate-950/85 px-4 py-2 text-xs">
        <div className="mx-auto max-w-7xl flex flex-wrap items-center justify-between gap-2">
          <span className="text-slate-300">
            <strong className="text-emerald-300">جديد:</strong> الواجهة المبسّطة (4 شاشات) ومحرك <strong>V11 All-Weather</strong>
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <a href="/hub" className="rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold px-3 py-1 transition">
              مركز القيادة المبسّط (/hub)
            </a>
            <a href="/v11" className="rounded-lg bg-indigo-500/20 border border-indigo-500/40 hover:bg-indigo-500/30 text-indigo-200 font-bold px-3 py-1 transition">
              تقرير V11 + Holdout 8
            </a>
            <a href="/paper" className="rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold px-3 py-1 transition">
              الورقي الحي (/paper)
            </a>
          </div>
        </div>
      </div>

      {/* إشعار منبثق فوري عند تفعيل أي تنبيه سعري */}
      {activeTriggerToast && (
        <div className="fixed top-20 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-50 p-4 rounded-2xl bg-[#091f13] border-2 border-emerald-400 shadow-[0_0_30px_rgba(16,185,129,0.45)] text-white flex items-start gap-3">
          <div className="p-2 rounded-xl bg-emerald-500/25 text-emerald-300 border border-emerald-400/50 shadow-[0_0_12px_rgba(16,185,129,0.3)] flex-shrink-0">
            <Bell className="w-5 h-5 animate-bounce" />
          </div>
          <div className="flex-1">
            <div className="flex items-center justify-between">
              <span className="font-black text-emerald-300 text-sm">
                🔔 تم تفعيل التنبيه السعري لـ {activeTriggerToast.symbol}!
              </span>
              <button
                onClick={() => setActiveTriggerToast(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                title="إغلاق التنبيه"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-200 mt-1 font-medium">{activeTriggerToast.message}</p>
            <div className="flex items-center gap-2 mt-2 text-[11px] text-emerald-400 font-mono flex-wrap">
              <span>السعر اللحظي: ${activeTriggerToast.livePrice.toLocaleString()}</span>
              {activeTriggerToast.channels?.sms && (
                <span className="px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30">
                  تم إرسال SMS 📱
                </span>
              )}
              {activeTriggerToast.channels?.email && (
                <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  تم إرسال بريد ✉️
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-[1720px] w-full mx-auto px-4 py-4 sm:py-6">
        {/* شريط قائمة المفضلات مع الرسوم البيانية المصغرة (24H Sparklines) */}
        <div className="mb-4 sm:mb-5">
          <FavoritesWatchlistBar
            favorites={favorites}
            currentSymbol={symbol}
            onSelectSymbol={handleSelectSymbol}
            onToggleFavorite={handleToggleFavoriteSymbol}
            onOpenFullWatchlist={() => setIsWatchlistModalOpen(true)}
          />
        </div>
        {activeTab === 'brain' ? (
          <Suspense
            fallback={
              <div className="p-10 text-center text-xs text-slate-400">
                جارٍ تحميل غرفة قيادة العقل المدبر...
              </div>
            }
          >
            <BrainCommandCenter
              currentSymbol={symbol}
              coinDetail={coinDetail}
              derivatives={derivatives}
              fearGreed={fearGreed}
              favorites={favorites}
              onSelectSymbol={handleSelectSymbol}
              onOpenPaperModal={() => setIsPaperTradingOpen(true)}
            />
          </Suspense>
        ) : isLoading && !coinDetail ? (
          <div className="space-y-4 animate-pulse">
            <div className="h-24 bg-slate-900/60 rounded-2xl border border-slate-800" />
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-24 bg-slate-900/60 rounded-xl border border-slate-800" />
              ))}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 h-[550px] bg-slate-900/60 rounded-2xl border border-slate-800" />
              <div className="lg:col-span-5 h-[550px] bg-slate-900/60 rounded-2xl border border-slate-800" />
            </div>
          </div>
        ) : coinDetail && analysisResult ? (
          <div className="space-y-4 sm:space-y-6">
            {/* أ) بطاقة العملة (Hero Coin Card) */}
            <HeroCoinCard
              coin={coinDetail}
              analysis={analysisResult}
              isFavorite={isFavorite}
              onToggleFavorite={handleToggleFavorite}
              currency={currency}
              onOpenUsdtCalc={() => setIsUsdtCalcOpen(true)}
              onOpenPdfReport={handlePrint}
              onOpenShareCard={() => setIsShareCardOpen(true)}
              onOpenAlerts={() => setIsAlertsOpen(true)}
              onOpenTradingAgents={() => setIsTradingAgentsOpen(true)}
            />

            {/* ب) المسار التسلسلي الموحد لربط جميع الأدوات والنتيجة النهائية (ادخل / لا تدخل) */}
            <UnifiedDecisionPipelineCard
              coin={coinDetail}
              analysis={analysisResult}
              klines={klines}
              fearGreed={fearGreed}
              derivatives={derivatives}
              ifpAnalysis={ifpAnalysis}
              marketRegime={marketRegime}
              cvdSnapshot={cvdSnapshot}
              onNavigateTool={handleTabChange}
              onOpenAlertsModal={() => setIsAlertsOpen(true)}
            />

            {/* ب+) شريط اختيار منصة CCXT الموحّد (OKX / Binance / Bybit) ومقارنة السبريد */}
            <CcxtExchangeSelector
              selectedExchange={selectedExchange}
              symbol={symbol}
              spotOnlyMode={true}
              onSelectExchange={setSelectedExchange}
            />

            {/* ج) محرك التداول الحي الآلي بمال افتراضي مخصص (Live Virtual Auto-Trader) */}
            <LiveVirtualAutoTraderCard
              currentSymbol={symbol}
              coinDetail={coinDetail}
              analysis={analysisResult}
              derivatives={derivatives}
              fearGreed={fearGreed}
              favorites={favorites}
              confluenceContext={{
                netConfluenceScore: masterConfluenceResult.netConfluenceScore,
                liveDataCoveragePct: masterConfluenceResult.liveDataCoveragePct,
                decisionTier: masterConfluenceResult.decisionTier,
                hasCriticalLeverageConflict: masterConfluenceResult.conflictAlerts.some(
                  (c) => c.severity === 'CRITICAL'
                ),
                conflictTitleAr: masterConfluenceResult.conflictAlerts.find(
                  (c) => c.severity === 'CRITICAL'
                )?.titleAr,
                perCoinScores: scannerCoinScores,
                marketRegime,
                correlationSeries,
                correlationDataSource,
                enforceRegimeGate: true,
                enforceCorrelationCap: true,
              } as ConfluenceGateContext}
              onSelectSymbol={handleSelectSymbol}
              onOpenBrainCommandCenter={() => handleTabChange('brain')}
              onOpenPaperTradingModal={() => setIsPaperTradingOpen(true)}
            />

            {/* د) حزمة التداول الذكي والسيولة المؤسسية (8 تبويبات سريعة مدمجة) */}
            <SmartSuiteHub
              currentSymbol={symbol}
              currentPrice={coinDetail.current_price}
              favorites={favorites}
              confluenceResult={masterConfluenceResult}
              selectedExchange={selectedExchange}
              marketRegime={marketRegime}
              onSelectSymbol={handleSelectSymbol}
              onScannerScoresUpdated={setScannerCoinScores}
              onWhaleSpikeAlert={handleWhaleSpikeAlert}
              onBackupRestored={(restoredFavs) => {
                if (Array.isArray(restoredFavs) && restoredFavs.length > 0) {
                  setFavorites(restoredFavs);
                }
              }}
            />

            {/* هـ) محرك التوافق الشامل (14 مؤشر On-Chain ومشتقات في 4 قطاعات موزونة) */}
            <MasterConfluencePanel
              result={masterConfluenceResult}
              isLoading={isLoadingConfluence}
              isCustomOverride={isCustomConfluenceOverride}
              onRefreshLive={loadConfluenceMetrics}
              onUpdateMetrics={handleUpdateConfluenceMetrics}
              onResetToLive={handleResetConfluenceToLive}
            />

            {/* بطاقة ملخص الإشارات المئوي (Signal Score Engine) */}
            {signalScoreResult && (
              <SignalScoreCard
                scoreResult={signalScoreResult}
                symbol={symbol}
                weights={signalWeights}
                onSaveWeights={handleSaveSignalWeights}
                onOpenBacktest={() => setIsBacktestOpen(true)}
              />
            )}

            {/* بطاقة جودة التنفيذ والسيولة (Execution & Liquidity Quality) */}
            <ExecutionQualityCard
              symbol={symbol}
              currentPrice={coinDetail.current_price}
              currency={currency}
              onOpenDetailedModal={() => setIsExecutionModalOpen(true)}
              onOpenChecklistWithGate={() => setIsJournalOpen(true)}
            />

            {/* شارة جودة الأساسيات المعزولة (منفصلة تماماً ولا تؤثر في أي حساب) */}
            <div className="flex items-center justify-between px-1 py-0.5 text-xs">
              <FundamentalBadge
                status={symbol === 'BTC' ? 'out_of_scope' : 'not_evaluated'}
              />
              <button
                type="button"
                onClick={() => setIsFundamentalsOpen(true)}
                className="text-[11px] text-emerald-400 hover:text-emerald-300 hover:underline flex items-center gap-1 font-semibold"
              >
                <span>فتح وحدة تقييم الأساسيات (Fundamental Screener)</span>
                <span>←</span>
              </button>
            </div>

            {/* ب) شريط الإحصائيات السريعة (4 بطاقات) */}
            <QuickStatsRibbon
              coin={coinDetail}
              analysis={analysisResult}
              currency={currency}
            />

            {/* شريط حساب أسعار USDT اللحظي والتفاعلي */}
            <div className="card-glow rounded-xl p-3 sm:p-3.5 bg-gradient-to-r from-emerald-950/30 via-slate-900/70 to-slate-950 border border-emerald-500/30 flex flex-wrap items-center justify-between gap-3 text-xs shadow-md">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                  <ArrowRightLeft className="w-4 h-4" />
                </div>
                <div>
                  <div className="font-bold text-white flex items-center gap-2 flex-wrap">
                    <span>حساب السعر بـ USDT:</span>
                    <span className="font-mono text-emerald-300 font-black text-sm">
                      1 {coinDetail.symbol} = {coinDetail.current_price < 1 ? coinDetail.current_price.toFixed(6) : coinDetail.current_price.toFixed(2)} USDT
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700 text-slate-300 font-mono">
                      زوج Binance: {coinDetail.symbol}USDT
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    التحويل الفوري لأي كمية وحساب العوائد والأهداف بالتيثر (USDT)
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="hidden md:flex items-center gap-2 text-[11px] text-slate-300 bg-slate-950/80 px-3 py-1.5 rounded-lg border border-slate-800 font-mono">
                  <span>100 {coinDetail.symbol} = {(100 * coinDetail.current_price).toFixed(2)} USDT</span>
                  <span className="text-slate-600">|</span>
                  <span>100 USDT = {(100 / (coinDetail.current_price || 1)).toFixed(1)} {coinDetail.symbol}</span>
                </div>

                <button
                  onClick={() => setIsUsdtCalcOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30 font-bold transition-all shadow-[0_0_12px_rgba(16,185,129,0.2)]"
                >
                  <Calculator className="w-3.5 h-3.5 text-emerald-400" />
                  <span>فتح حاسبة أسعار USDT</span>
                </button>
              </div>
            </div>

            {/* Professional Grid: 2 Columns */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
              {/* Right Column (lg:col-span-5) */}
              <div className="lg:col-span-5 flex flex-col gap-4 sm:gap-6 order-1 lg:order-2">
                <CryptoDataGrid
                  coin={coinDetail}
                  fearGreed={fearGreed}
                  analysis={analysisResult}
                  currency={currency}
                />

                <div id="fear-greed-section">
                  <FearAndGreedPanel
                    data={fearGreed}
                    onRefresh={handleRefreshFearGreed}
                    isRefreshing={isRefreshingFearGreed}
                  />
                </div>

                <CommunityAndConsensus
                  coin={coinDetail}
                  analysis={analysisResult}
                />

                <SummaryCard analysis={analysisResult} />

                <AiAnalysisCard
                  coin={coinDetail}
                  analysis={analysisResult}
                  fearGreed={fearGreed}
                />
              </div>

              {/* Left Column (lg:col-span-7) */}
              <div className="lg:col-span-7 flex flex-col gap-4 sm:gap-6 order-2 lg:order-1">
                <CandlestickChart
                  klines={klines}
                  currentPrice={coinDetail.current_price}
                  analysis={analysisResult}
                  symbol={symbol}
                  currency={currency}
                  timeframe={timeframe}
                  onChangeTimeframe={setTimeframe}
                  marketRegime={marketRegime}
                />

                <SmcOrderBlockCard
                  symbol={symbol}
                  klines={klines}
                  currentPrice={coinDetail.current_price}
                  currency={currency}
                  onOpenDcaSimulator={() => setIsSmartDcaOpen(true)}
                  onOpenStressTest={() => setIsStressTestOpen(true)}
                />

                <VolumeAndMomentum analysis={analysisResult} />

                <MultiTimeframeCard
                  currentTrend={analysisResult.trend}
                  currentRsi={analysisResult.rsi14}
                />

                {derivatives && (
                  <DerivativesCard derivatives={derivatives} symbol={symbol} />
                )}

                <IfpFlowPanel
                  ifpAnalysis={ifpAnalysis}
                  isLoading={isLoadingIfp}
                  onRefreshLive={loadIfpFlowData}
                  onImportCustomRecords={handleImportIfpRecords}
                  activeDirectionHint={
                    analysisResult.recommendation.includes('شراء')
                      ? 'LONG'
                      : analysisResult.recommendation.includes('بيع')
                      ? 'SHORT'
                      : null
                  }
                  symbol={symbol}
                />

                <div id="correlation-section">
                  <CorrelationHeatmap currentSymbol={symbol} />
                </div>

                <NewsAndSentiment symbol={symbol} />
              </div>
            </div>
          </div>
        ) : (
          <div className="p-12 text-center text-slate-400">
            تعذر تحميل بيانات العملة، يرجى المحاولة مع رمز آخر مثل BTC أو ETH.
          </div>
        )}
      </main>

      <FooterStatusRibbon onOpenErrorModal={handleOpenErrorModal} />

      <footer className="border-t border-emerald-950/80 bg-[#040806] py-5 px-4 text-xs text-slate-400">
        <div className="max-w-[1720px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-amber-400" />
            <span className="font-semibold text-slate-300">
              للتثقيف فقط، وليست توصية شراء أو بيع. التداول ينطوي على مخاطر خسارة رأس المال.
            </span>
          </div>

          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex items-center gap-1.5 text-slate-400">
              <Clock className="w-3.5 h-3.5 text-emerald-400" />
              <span>آخر تحديث: {lastUpdated}</span>
              <span className="text-[11px] text-slate-500 font-mono">
                (تحديث تلقائي خلال {nextRefreshSeconds} ثانية)
              </span>
            </div>

            <button
              onClick={() => loadCoinData(false)}
              disabled={isRefreshing}
              className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-900 border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10 transition-colors font-medium text-xs disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>تحديث يدوي</span>
            </button>

            <button
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 hover:text-white transition-colors text-xs"
              title="طباعة / تصدير تقرير PDF"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>تصدير PDF</span>
            </button>
          </div>
        </div>
      </footer>

      {/* Feature Modals (Code-Split via React.lazy + Suspense) */}
      <Suspense fallback={null}>
      {isDisclaimerOpen && (
        <LegalDisclaimerModal
          isOpen={isDisclaimerOpen}
          onClose={() => setIsDisclaimerOpen(false)}
          onAccept={handleAcceptDisclaimer}
        />
      )}

      {isUsdtCalcOpen && coinDetail && (
        <UsdtCalculatorModal
          isOpen={isUsdtCalcOpen}
          onClose={() => setIsUsdtCalcOpen(false)}
          coin={coinDetail}
          analysis={analysisResult}
        />
      )}

      {isCalculatorOpen && coinDetail && analysisResult && (
        <RiskCalculatorModal
          isOpen={isCalculatorOpen}
          onClose={() => setIsCalculatorOpen(false)}
          coin={coinDetail}
          analysis={analysisResult}
          currency={currency}
        />
      )}

      {isScreenerOpen && (
        <ScreenerModal
          isOpen={isScreenerOpen}
          onClose={() => setIsScreenerOpen(false)}
          onSelectCoin={handleSelectSymbol}
          currency={currency}
        />
      )}

      {isPortfolioOpen && (
        <PortfolioTracker
          isOpen={isPortfolioOpen}
          onClose={() => setIsPortfolioOpen(false)}
          currentSymbol={symbol}
          currentPrice={coinDetail?.current_price || 0}
          currency={currency}
        />
      )}

      {isAlertsOpen && (
        <SmartAlertsModal
          isOpen={isAlertsOpen}
          onClose={() => setIsAlertsOpen(false)}
          currentSymbol={symbol}
          currentPrice={coinDetail?.current_price || 0}
        />
      )}

      {isBacktestOpen && (
        <BacktestingModal
          isOpen={isBacktestOpen}
          onClose={() => setIsBacktestOpen(false)}
          klines={klines}
          symbol={symbol}
        />
      )}

      {isErrorLogOpen && (
        <ErrorLogModal
          isOpen={isErrorLogOpen}
          onClose={() => setIsErrorLogOpen(false)}
          defaultTab={errorLogDefaultTab}
        />
      )}

      {isReportModalOpen && coinDetail && analysisResult && (
        <ComprehensiveReportModal
          isOpen={isReportModalOpen}
          onClose={() => setIsReportModalOpen(false)}
          coin={coinDetail}
          analysis={analysisResult}
          klines={klines}
          fearGreed={fearGreed}
          derivatives={derivatives}
          currency={currency}
          timeframe={timeframe}
        />
      )}

      {/* Trading Journal Modal */}
      {isJournalOpen && (
        <TradingJournalModal
          isOpen={isJournalOpen}
          onClose={() => setIsJournalOpen(false)}
          currentSymbol={symbol}
          currentPrice={coinDetail?.current_price || 1}
          currency={currency}
        />
      )}

      {/* Paper Trading Simulation Modal */}
      {isPaperTradingOpen && (
        <PaperTradingModal
          isOpen={isPaperTradingOpen}
          onClose={() => setIsPaperTradingOpen(false)}
          currentSymbol={symbol}
          currentPrice={coinDetail?.current_price || 1}
          currency={currency}
        />
      )}

      {/* AI Chart Vision Scanner Modal */}
      {isChartVisionOpen && (
        <ChartVisionModal
          isOpen={isChartVisionOpen}
          onClose={() => setIsChartVisionOpen(false)}
          currentSymbol={symbol}
        />
      )}

      {/* Pro Derivatives & Liquidity Depth Modal */}
      {isDerivativesProOpen && (
        <DerivativesLiquidityModal
          isOpen={isDerivativesProOpen}
          onClose={() => setIsDerivativesProOpen(false)}
          symbol={symbol}
          currentPrice={coinDetail?.current_price || 1}
        />
      )}

      {/* Market Heatmap & Sectors Overview Modal */}
      {isHeatmapOpen && (
        <MarketOverviewModal
          isOpen={isHeatmapOpen}
          onClose={() => setIsHeatmapOpen(false)}
          onSelectCoin={handleSelectSymbol}
          currency={currency}
        />
      )}

      {/* Whale Alerts & Crypto Events Calendar Modal */}
      {isWhaleCalendarOpen && (
        <WhaleCalendarModal
          isOpen={isWhaleCalendarOpen}
          onClose={() => setIsWhaleCalendarOpen(false)}
          currentSymbol={symbol}
        />
      )}

      {/* Social Media Shareable Analysis Card Modal */}
      {isShareCardOpen && coinDetail && analysisResult && (
        <ShareAnalysisCardModal
          isOpen={isShareCardOpen}
          onClose={() => setIsShareCardOpen(false)}
          coin={coinDetail}
          analysis={analysisResult}
          fearGreed={fearGreed}
          currency={currency}
        />
      )}

      {/* Execution & Liquidity Terminal Modal */}
      {isExecutionModalOpen && (
        <ExecutionLiquidityModal
          isOpen={isExecutionModalOpen}
          onClose={() => setIsExecutionModalOpen(false)}
          symbol={symbol}
          currentPrice={coinDetail?.current_price || 1}
          klines={klines}
          currency={currency}
        />
      )}

      {/* Statistical Evidence & Strategy Gatekeeper Modal */}
      {isEvidenceGateOpen && (
        <EvidenceGatekeeperModal
          isOpen={isEvidenceGateOpen}
          onClose={() => setIsEvidenceGateOpen(false)}
          evidence={currentEvidence}
        />
      )}

      {/* One-Click Full Analysis Pipeline Modal */}
      {isOneClickAnalysisOpen && (
        <OneClickAnalysisModal
          isOpen={isOneClickAnalysisOpen}
          onClose={() => setIsOneClickAnalysisOpen(false)}
          symbol={symbol}
          klines={klines}
          onOpenGateModal={() => setIsEvidenceGateOpen(true)}
        />
      )}

      {/* Automated Execution Engine & Risk Dashboard Modal */}
      {isLiveExecutionOpen && (
        <LiveExecutionDashboard
          isOpen={isLiveExecutionOpen}
          onClose={() => setIsLiveExecutionOpen(false)}
        />
      )}

      {/* Isolated Fundamental Screener Modal */}
      {isFundamentalsOpen && (
        <FundamentalScreenerModal
          isOpen={isFundamentalsOpen}
          onClose={() => setIsFundamentalsOpen(false)}
          currentSymbol={symbol}
        />
      )}

      {/* Favorites Watchlist Modal (Full Overview with 24H Sparklines) */}
      {isWatchlistModalOpen && (
        <FavoritesWatchlistModal
          isOpen={isWatchlistModalOpen}
          onClose={() => setIsWatchlistModalOpen(false)}
          favorites={favorites}
          currentSymbol={symbol}
          onSelectSymbol={handleSelectSymbol}
          onToggleFavorite={handleToggleFavoriteSymbol}
          currency={currency}
        />
      )}

      {/* Smart RSI-Weighted DCA Simulator Modal */}
      {isSmartDcaOpen && (
        <SmartDcaSimulatorModal
          isOpen={isSmartDcaOpen}
          onClose={() => setIsSmartDcaOpen(false)}
          symbol={symbol}
          klines={klines}
          currentPrice={coinDetail?.current_price || 0}
          currency={currency}
        />
      )}

      {/* Portfolio & Position Stress Test Simulator Modal */}
      {isStressTestOpen && (
        <StressTestSimulatorModal
          isOpen={isStressTestOpen}
          onClose={() => setIsStressTestOpen(false)}
          currentSymbol={symbol}
          currentPrice={coinDetail?.current_price || 0}
        />
      )}

      {/* Global Command Palette Modal (Ctrl+K) */}
      {isCommandPaletteOpen && (
        <CommandPaletteModal
          isOpen={isCommandPaletteOpen}
          onClose={() => setIsCommandPaletteOpen(false)}
          onSelectCoin={handleSelectSymbol}
          onNavigateTool={handleTabChange}
        />
      )}

      {/* TauricResearch / TradingAgents Multi-Agent Trading Firm Modal */}
      {isTradingAgentsOpen && coinDetail && analysisResult && (
        <TradingAgentsModal
          isOpen={isTradingAgentsOpen}
          onClose={() => setIsTradingAgentsOpen(false)}
          coin={coinDetail}
          analysis={analysisResult}
          fearGreed={fearGreed as any}
          derivatives={derivatives}
        />
      )}

      {/* Jane Street Agent Skills & Socratic Pre-Trade Tutor Modal */}
      {isJaneStreetOpen && coinDetail && analysisResult && (
        <JaneStreetSkillsModal
          isOpen={isJaneStreetOpen}
          onClose={() => setIsJaneStreetOpen(false)}
          coin={coinDetail}
          analysis={analysisResult}
          klines={klines}
          fearGreed={fearGreed}
          derivatives={derivatives}
        />
      )}
      </Suspense>
    </div>
  );
}
