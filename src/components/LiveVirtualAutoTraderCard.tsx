import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Play,
  Pause,
  Power,
  Wallet,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  TrendingUp,
  TrendingDown,
  Activity,
  SlidersHorizontal,
  CheckCircle2,
  XCircle,
  Clock,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  HelpCircle,
  ArrowUpRight,
  Layers,
  Target,
} from 'lucide-react';
import {
  AutoTraderEngine,
  AutoTraderState,
  BrainPosition,
  ConfluenceGateContext,
} from '../lib/brain/autoTrader';
import { BrainDecision, CoinAnalysisInput } from '../lib/brain/decisionTypes';
import { evaluateCoinDecision, formatAdaptivePrice } from '../lib/brain/decisionEngine';
import { CoinDetail, DerivativesData, FearAndGreedData, TechnicalAnalysisResult } from '../types/crypto';
import { AutoRiskManager } from './AutoRiskManager';

interface LiveVirtualAutoTraderCardProps {
  currentSymbol: string;
  coinDetail: CoinDetail | null;
  analysis: TechnicalAnalysisResult | null;
  derivatives: DerivativesData | null;
  fearGreed: FearAndGreedData;
  favorites: string[];
  confluenceContext?: ConfluenceGateContext | null;
  onSelectSymbol: (sym: string) => void;
  onOpenBrainCommandCenter: () => void;
  onOpenPaperTradingModal: () => void;
}

const LEADING_COINS = ['BTC', 'ETH', 'SOL', 'PYTH', 'BNB', 'XRP', 'AVAX', 'LINK', 'SUI', 'NEAR'];
const CAPITAL_PRESETS = [1000, 5000, 10000, 25000, 50000];
const RISK_PRESETS = [0.5, 1.0, 1.5, 2.0, 3.0];

export const LiveVirtualAutoTraderCard: React.FC<LiveVirtualAutoTraderCardProps> = ({
  currentSymbol,
  coinDetail,
  analysis,
  derivatives,
  fearGreed,
  favorites,
  confluenceContext,
  onSelectSymbol,
  onOpenBrainCommandCenter,
  onOpenPaperTradingModal,
}) => {
  const trader = useMemo(() => AutoTraderEngine.getInstance(), []);
  const [traderState, setTraderState] = useState<AutoTraderState>(() => trader.getState());
  const [customCapitalInput, setCustomCapitalInput] = useState<string>(() =>
    String(Math.round(trader.getState().initialVirtualCapitalUsdt || trader.getState().equity || 10000))
  );
  const [showCapitalEditor, setShowCapitalEditor] = useState<boolean>(false);
  const [showAutoRiskManager, setShowAutoRiskManager] = useState<boolean>(false);
  const [showHowItWorks, setShowHowItWorks] = useState<boolean>(false);
  const [showAllScannedCoins, setShowAllScannedCoins] = useState<boolean>(false);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [scanCountdown, setScanCountdown] = useState<number>(15);
  const [currentlyScanningCoin, setCurrentlyScanningCoin] = useState<string | null>(null);
  const [scannedInputs, setScannedInputs] = useState<Record<string, CoinAnalysisInput>>({});
  const [statusFeedback, setStatusFeedback] = useState<{ text: string; type: 'success' | 'info' | 'warning' } | null>(
    null
  );

  // Merge user favorites + leading coins (deduplicated, preserving favorites first)
  const trackedCoins = useMemo(() => {
    const merged: string[] = [];
    const seen = new Set<string>();
    const favList = Array.isArray(favorites) ? favorites : [];
    for (const sym of [...favList, currentSymbol, ...LEADING_COINS]) {
      const clean = (sym || '').trim().toUpperCase();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        merged.push(clean);
      }
    }
    return merged.slice(0, 14);
  }, [favorites, currentSymbol]);

  // Subscribe to AutoTraderEngine updates
  useEffect(() => {
    const unsubscribe = trader.subscribe(() => {
      setTraderState(trader.getState());
    });
    return unsubscribe;
  }, [trader]);

  const showTempBanner = useCallback((text: string, type: 'success' | 'info' | 'warning' = 'info') => {
    setStatusFeedback({ text, type });
    setTimeout(() => {
      setStatusFeedback((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  // Multi-coin live scanner: fetches live market inputs for all favorites + leaders
  const runLiveMultiCoinScan = useCallback(async () => {
    setIsScanning(true);
    const currentState = trader.getState();
    const openPosSymbols = new Set(currentState.openPositions.map((p) => p.symbol));
    let liveFeed: Record<string, any> = {};

    try {
      const resp = await fetch('/api/brain/market-inputs');
      if (resp.ok) {
        liveFeed = await resp.json();
      }
    } catch {
      // Resilient fallback: continue with current coinDetail and cached inputs
    }

    const nextInputs: Record<string, CoinAnalysisInput> = {};

    for (const sym of trackedCoins) {
      setCurrentlyScanningCoin(sym);
      const liveItem = liveFeed[sym];
      const hasPos = openPosSymbols.has(sym);
      const openPos = currentState.openPositions.find((p) => p.symbol === sym);
      const isDashboardCoin = Boolean(coinDetail && coinDetail.symbol.toUpperCase() === sym);

      let price = liveItem?.currentPrice || 0;
      if (isDashboardCoin && coinDetail && coinDetail.current_price > 0) {
        price = coinDetail.current_price;
      }

      if (!price || price <= 0 || liveItem?.isDataUnavailable) {
        nextInputs[sym] = {
          symbol: sym,
          currentPrice: 0,
          signalScore: 0,
          mtfAlignmentPct: 0,
          fundamentalScore: 0,
          fearGreedValue: fearGreed.value || 50,
          fundingRatePct: 0,
          openInterestChange24hPct: 0,
          volatilityAtr: 0,
          volatilityAtrPct: 0,
          regime: 'chop',
          nearestSupportPrice: 0,
          nearestResistancePrice: 0,
          hasOpenPosition: hasPos,
          openPositionSide: openPos?.side,
          openPositionEntryPrice: openPos?.entryPrice,
          openPositionSlPrice: openPos?.stopLossPrice,
          openPositionPnlR: openPos?.unrealizedPnlR,
          killSwitchActive: currentState.killSwitchTriggered,
          riskGuardHalted: currentState.isHalted,
          isDataUnavailable: true,
        };
        continue;
      }

      const atr =
        isDashboardCoin && analysis?.atr14 && analysis.atr14 > 0
          ? analysis.atr14
          : liveItem?.volatilityAtr || price * 0.028;
      const atrPct = (atr / price) * 100;
      const supp =
        isDashboardCoin && analysis?.pivots?.s1 && analysis.pivots.s1 > 0
          ? analysis.pivots.s1
          : liveItem?.nearestSupportPrice || price * 0.972;
      const resis =
        isDashboardCoin && analysis?.pivots?.r1 && analysis.pivots.r1 > 0
          ? analysis.pivots.r1
          : liveItem?.nearestResistancePrice || price * 1.032;

      nextInputs[sym] = {
        symbol: sym,
        currentPrice: price,
        signalScore: liveItem?.signalScore ?? 18,
        mtfAlignmentPct: liveItem?.mtfAlignmentPct ?? 65,
        fundamentalScore:
          liveItem?.fundamentalScore ?? (sym === 'BTC' ? 95 : sym === 'ETH' ? 90 : sym === 'SOL' ? 86 : 76),
        fearGreedValue: fearGreed.value || liveItem?.fearGreedValue || 50,
        fundingRatePct:
          isDashboardCoin && derivatives?.fundingRate !== undefined
            ? derivatives.fundingRate * 100
            : liveItem?.fundingRatePct ?? 0.01,
        openInterestChange24hPct: liveItem?.openInterestChange24hPct ?? 2.4,
        volatilityAtr: atr,
        volatilityAtrPct: atrPct,
        regime: liveItem?.regime || 'trending_up',
        nearestSupportPrice: supp,
        nearestResistancePrice: resis,
        hasOpenPosition: hasPos,
        openPositionSide: openPos?.side,
        openPositionEntryPrice: openPos?.entryPrice,
        openPositionSlPrice: openPos?.stopLossPrice,
        openPositionPnlR: openPos?.unrealizedPnlR,
        killSwitchActive: currentState.killSwitchTriggered,
        riskGuardHalted: currentState.isHalted,
        bidAskSpreadPct: liveItem?.bidAskSpreadPct ?? 0.03,
        newsSentimentScore: liveItem?.newsSentimentScore,
        hasSevereNegativeNews: liveItem?.hasSevereNegativeNews,
        newsHeadlineAr: liveItem?.newsHeadlineAr,
        isDataUnavailable: false,
      };
    }

    setCurrentlyScanningCoin(null);
    setScannedInputs(nextInputs);
    setIsScanning(false);
    setScanCountdown(15);
  }, [trackedCoins, coinDetail, analysis, derivatives, fearGreed.value, trader]);

  // Initial scan on mount and when tracked coins or active coin price changes
  useEffect(() => {
    runLiveMultiCoinScan();
  }, [runLiveMultiCoinScan]);

  // Compute decisions for all scanned coins
  const decisions: BrainDecision[] = useMemo(() => {
    return Object.values(scannedInputs).map((input) =>
      evaluateCoinDecision(input, {
        minConfidence: traderState.settings.minConfidence,
      })
    );
  }, [scannedInputs, traderState.settings.minConfidence]);

  // Execute decision cycle (manages Breakeven/Trailing SL/TP1/TP2/TP3 AND opens new trades passing Confluence Gate)
  useEffect(() => {
    if (decisions.length > 0) {
      trader.processDecisionsCycle(decisions, confluenceContext);
    }
  }, [decisions, trader, confluenceContext]);

  // Continuous 15-second live loop
  useEffect(() => {
    const interval = setInterval(() => {
      setScanCountdown((prev) => {
        if (prev <= 1) {
          runLiveMultiCoinScan();
          return 15;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [runLiveMultiCoinScan]);

  // Handlers for Virtual Capital, Risk %, Autopilot, and Kill Switch
  const handleApplyVirtualCapital = (amountUsdt: number, resetHistory: boolean = false) => {
    if (isNaN(amountUsdt) || amountUsdt < 50) {
      showTempBanner('يرجى إدخال مبلغ افتراضي صالح لا يقل عن $50 USDT.', 'warning');
      return;
    }
    trader.setVirtualCapital(amountUsdt, resetHistory);
    setCustomCapitalInput(String(Math.round(amountUsdt)));
    showTempBanner(
      resetHistory
        ? `تمت إعادة ضبط المحفظة الافتراضية وتصفير السجل بمبلغ $${amountUsdt.toLocaleString()} USDT.`
        : `تم ضبط المبلغ الافتراضي للمحفظة على $${amountUsdt.toLocaleString()} USDT بنجاح.`,
      'success'
    );
  };

  const handleSelectRiskPct = (pct: number) => {
    trader.updateSettings({ riskPerTradePct: pct });
    const riskDollars = ((traderState.equity * pct) / 100).toFixed(2);
    showTempBanner(`تم ضبط المخاطرة لكل صفقة على ${pct}% ($${riskDollars} USDT من الرصيد الحالي).`, 'info');
  };

  const handleSaveRiskSettings = (riskPct: number, maxLev: number) => {
    trader.updateRiskSettings(riskPct, maxLev);
    showTempBanner(
      `تم تحديث معايير AutoRiskManager: نسبة المخاطرة ${riskPct}% · الرافعة المالية القصوى ${maxLev}x بنجاح.`,
      'success'
    );
  };

  const handleToggleLiveAutopilot = () => {
    if (traderState.isHalted || traderState.killSwitchTriggered) {
      trader.resetHalt();
    }
    const nextState = !traderState.settings.autopilotEnabled;
    trader.toggleAutopilot(nextState);
    if (nextState) {
      runLiveMultiCoinScan();
      showTempBanner(
        `انطلق البوت لايف! يفحص الآن ${trackedCoins.length} عملة (المفضلة والقيادية) ويتداول آلياً بمبلغ $${traderState.equity.toLocaleString()} USDT.`,
        'success'
      );
    } else {
      showTempBanner('تم إيقاف فتح الصفقات الآلية الجديدة؛ المراكز المفتوحة مستمرة تحت حماية الهدف والوقف.', 'info');
    }
  };

  const handleKillSwitch = () => {
    const livePrices: Record<string, number> = {};
    for (const [sym, data] of Object.entries(scannedInputs)) {
      if (data.currentPrice > 0) livePrices[sym] = data.currentPrice;
    }
    const openCount = traderState.openPositions.length;
    trader.triggerKillSwitchHalt(
      'تم تفعيل زر الإيقاف الطارئ (Kill Switch) من لوحة التداول الحي وتصفية كافة المراكز المفتوحة.',
      livePrices
    );
    showTempBanner(`تم إيقاف البوت فوراً وتصفية ${openCount} صفقة مفتوحة بسعر السوق الحي.`, 'warning');
  };

  const handleManualClosePosition = (pos: BrainPosition) => {
    trader.closePositionManually(pos.id);
    showTempBanner(`تم إغلاق صفقة ${pos.symbol} يدوياً بسعر السوق الحي ($${formatAdaptivePrice(pos.currentPrice)}).`, 'info');
  };

  const handleInstantExecuteCoin = (d: BrainDecision) => {
    const res = trader.executeDecisionNow(d, confluenceContext);
    showTempBanner(res.messageAr, res.opened ? 'success' : 'warning');
  };

  // Metrics Calculation
  const totalUnrealizedPnlUsdt = useMemo(
    () => traderState.openPositions.reduce((sum, p) => sum + (p.unrealizedPnlUsdt || 0), 0),
    [traderState.openPositions]
  );
  const liveTotalEquity = traderState.equity + totalUnrealizedPnlUsdt;
  const initialCap = traderState.initialVirtualCapitalUsdt || 10000;
  const totalReturnUsdt = liveTotalEquity - initialCap;
  const totalReturnPct = initialCap > 0 ? (totalReturnUsdt / initialCap) * 100 : 0;
  const riskDollarsPerTrade = (traderState.equity * traderState.settings.riskPerTradePct) / 100;

  const actionableDecisions = useMemo(
    () => decisions.filter((d) => d.type === 'ENTER_LONG' || d.type === 'ENTER_SHORT'),
    [decisions]
  );
  const displayedDecisions = showAllScannedCoins ? decisions : decisions.slice(0, 6);

  return (
    <section
      className="rounded-2xl bg-slate-900/95 border border-slate-800 shadow-xl overflow-hidden transition-all"
      dir="rtl"
    >
      {/* Top Control Header */}
      <div className="p-4 sm:p-5 border-b border-slate-800 bg-slate-950/70 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div
            className={`w-11 h-11 rounded-xl flex items-center justify-center border transition-colors ${
              traderState.settings.autopilotEnabled && !traderState.isHalted
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                : traderState.isHalted
                ? 'bg-rose-500/15 border-rose-500/40 text-rose-400'
                : 'bg-slate-800/80 border-slate-700 text-slate-300'
            }`}
          >
            <Activity className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base sm:text-lg font-bold text-slate-100">
                محرك التداول الحي الآلي بمال افتراضي (Live Virtual Auto-Trader)
              </h2>
              <span className="text-xs text-slate-400">
                · {traderState.settings.autopilotEnabled && !traderState.isHalted ? 'نشط لايف (يتداول آلياً)' : traderState.isHalted ? 'متوقف بحماية المخاطر' : 'وضع المراقبة (جاهز للانطلاق)'}
                {' '}· أموال افتراضية 100%
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              يمسح {trackedCoins.length} عملة (المفضلة والقيادية) كل 15 ثانية · يفتح الصفقات تلقائياً عند إشارة «ادخل» ويغلقها عند الهدف أو الوقف
            </p>
          </div>
        </div>

        {/* Primary Action Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleToggleLiveAutopilot}
            className={`px-4 py-2.5 rounded-xl font-bold text-xs flex items-center gap-2 transition-all whitespace-nowrap shrink-0 cursor-pointer ${
              traderState.settings.autopilotEnabled && !traderState.isHalted
                ? 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40'
                : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-600/25'
            }`}
          >
            {traderState.settings.autopilotEnabled && !traderState.isHalted ? (
              <>
                <Pause className="w-4 h-4" />
                <span>إيقاف التداول الآلي مؤقتاً</span>
              </>
            ) : (
              <>
                <Play className="w-4 h-4 fill-current" />
                <span>انطلق لايف الآن (تشغيل التداول الآلي)</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => runLiveMultiCoinScan()}
            disabled={isScanning}
            className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${isScanning ? 'animate-spin' : ''}`} />
            <span>{isScanning ? `جاري فحص ${currentlyScanningCoin || '...'} ` : `فحص الآن (${scanCountdown}ث)`}</span>
          </button>

          {(traderState.openPositions.length > 0 || traderState.settings.autopilotEnabled) && (
            <button
              type="button"
              onClick={handleKillSwitch}
              className="px-3.5 py-2.5 rounded-xl bg-rose-600/20 hover:bg-rose-600 hover:text-white text-rose-300 border border-rose-500/40 text-xs font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="إيقاف طارئ وتصفية كافة الصفقات المفتوحة بسعر السوق"
            >
              <Power className="w-3.5 h-3.5" />
              <span>إيقاف طارئ وتصفية ({traderState.openPositions.length})</span>
            </button>
          )}

          {/* Primary v2 Mode Toggle: Spot-Only (1x) vs Derivatives */}
          <button
            type="button"
            data-testid="spot-only-mode-toggle"
            onClick={() => {
              const next = !traderState.settings.spotOnlyMode;
              trader.setSpotOnlyMode(next);
              showTempBanner(
                next
                  ? 'تم تفعيل وضع السبوت فقط (Spot-Only): رافعة 1x مقفلة، منع Short والتصفية ورسوم التمويل.'
                  : 'تم تفعيل وضع المشتقات (Derivatives): رافعة مالية مفعّلة ضمن حدود إدارة المخاطر.',
                'info'
              );
            }}
            className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              traderState.settings.spotOnlyMode
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/60'
                : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>
              {traderState.settings.spotOnlyMode ? 'وضع السبوت فقط (1x)' : 'وضع المشتقات'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowAutoRiskManager((prev) => !prev)}
            className={`px-3 py-2.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              showAutoRiskManager
                ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
            }`}
            title="فتح لوحة تحكم AutoRiskManager لضبط نسبة المخاطرة والرافعة المالية"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
            <span>
              AutoRiskManager ({traderState.settings.riskPerTradePct}% ·{' '}
              {traderState.settings.spotOnlyMode ? '1x Spot' : `${traderState.settings.maxLeverage ?? 3}x`})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowHowItWorks((prev) => !prev)}
            className="px-3 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-xs flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <HelpCircle className="w-3.5 h-3.5 text-sky-400" />
            <span>كيف أخرج لايف؟</span>
          </button>
        </div>
      </div>

      {/* Low Live Data Coverage Guard Banner */}
      {confluenceContext &&
        typeof confluenceContext.liveDataCoveragePct === 'number' &&
        confluenceContext.liveDataCoveragePct < 50 && (
          <div className="px-4 py-2.5 bg-amber-950/50 border-b border-amber-500/35 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2">
            <span>
              ⚠️ نسبة التغطية الحية الحالية ({confluenceContext.liveDataCoveragePct.toFixed(1)}%) أقل من 50% —{' '}
              {traderState.settings.allowLowCoverageAutoTrade
                ? 'تم تفعيل التأكيد اليدوي للسماح بفتح الصفقات الآلية رغم انخفاض التغطية.'
                : 'تم تعليق فتح صفقات البوت الآلي تلقائياً حمايةً من الإشارات غير الحية.'}
            </span>
            <button
              type="button"
              onClick={() =>
                trader.updateSettings({
                  allowLowCoverageAutoTrade: !traderState.settings.allowLowCoverageAutoTrade,
                })
              }
              className="px-2.5 py-1 rounded-md border border-amber-400/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 font-bold whitespace-nowrap cursor-pointer"
            >
              {traderState.settings.allowLowCoverageAutoTrade
                ? 'إعادة التعليق التلقائي'
                : 'تأكيد يدوي: السماح مؤقتاً'}
            </button>
          </div>
        )}

      {/* Status Toast Banner */}
      {statusFeedback && (
        <div
          className={`px-4 py-2.5 text-xs font-medium flex items-center justify-between border-b ${
            statusFeedback.type === 'success'
              ? 'bg-emerald-950/60 text-emerald-200 border-emerald-500/30'
              : statusFeedback.type === 'warning'
              ? 'bg-amber-950/60 text-amber-200 border-amber-500/30'
              : 'bg-sky-950/60 text-sky-200 border-sky-500/30'
          }`}
        >
          <span>{statusFeedback.text}</span>
          <button
            type="button"
            onClick={() => setStatusFeedback(null)}
            className="text-slate-400 hover:text-white text-xs px-2"
          >
            إغلاق
          </button>
        </div>
      )}

      {/* How It Works 3-Step Guide (Collapsible) */}
      {showHowItWorks && (
        <div className="p-4 bg-slate-950/90 border-b border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-emerald-400">
              دليل التشغيل السريع: كيف تجعل الأداة تتداول وتحلل لايف بمبلغ افتراضي؟
            </h3>
            <button
              type="button"
              onClick={() => setShowHowItWorks(false)}
              className="text-xs text-slate-400 hover:text-white"
            >
              إخفاء الدليل
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
              <div className="font-bold text-slate-100 mb-1">01. حدد المبلغ الافتراضي ونسبة المخاطرة</div>
              <p className="text-slate-400 leading-relaxed">
                اضغط على زر «تعديل المبلغ الافتراضي» أدناه لاختيار رأس مال محفظتك الافتراضية (مثلاً $1,000 أو $10,000 أو أي مبلغ مخصص) ونسبة المخاطرة لكل صفقة (مثلاً 1%).
              </p>
            </div>
            <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
              <div className="font-bold text-slate-100 mb-1">02. اضغط «انطلق لايف الآن»</div>
              <p className="text-slate-400 leading-relaxed">
                يقوم المحرك بمسح عملاتك المفضلة والعملات القيادية كل 15 ثانية بأسعار السوق الحقيقية، ويمرر كل عملة عبر المسار الموحد وبوابة القيمة المتوقعة (EV Gate).
              </p>
            </div>
            <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800">
              <div className="font-bold text-slate-100 mb-1">03. دخول وإغلاق آلي عند الهدف أو الوقف</div>
              <p className="text-slate-400 leading-relaxed">
                أي عملة تعطي قرار «ادخل» تُفتح صفقتها آلياً، ويتحرك الوقف للتعادل عند +1R، ويُجنى 50% عند الهدف الأول TP1 وتُغلق بالكامل عند TP2 أو وقف الخسارة SL.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Body */}
      <div className="p-4 sm:p-5 space-y-5">
        {/* Row 1: 4 Key Portfolio & Risk Metrics + Virtual Capital Quick Editor Toggle */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Metric 1: Virtual Portfolio Balance */}
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400 flex items-center gap-1.5">
                <Wallet className="w-3.5 h-3.5 text-emerald-400" />
                <span>رصيد المحفظة الافتراضية الحي</span>
              </span>
              <button
                type="button"
                onClick={() => setShowCapitalEditor((prev) => !prev)}
                className="text-[11px] text-emerald-400 hover:text-emerald-300 font-semibold underline cursor-pointer"
              >
                {showCapitalEditor ? 'إغلاق التعديل' : 'تعديل المبلغ $'}
              </button>
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2">
              <span className="text-xl font-bold font-mono tabular-nums text-slate-100">
                ${liveTotalEquity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              <span
                className={`text-xs font-mono tabular-nums font-semibold ${
                  totalReturnUsdt >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {totalReturnUsdt >= 0 ? '+' : ''}
                {totalReturnUsdt.toFixed(2)}$ ({totalReturnPct >= 0 ? '+' : ''}
                {totalReturnPct.toFixed(2)}%)
              </span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1 font-mono tabular-nums">
              رأس المال الابتدائي: ${initialCap.toLocaleString()} USDT
            </div>
          </div>

          {/* Metric 2: Automatic Position Sizing & AutoRiskManager */}
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400 flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
                <span>إدارة المخاطر (AutoRiskManager)</span>
              </span>
              <button
                type="button"
                onClick={() => setShowAutoRiskManager((prev) => !prev)}
                className="text-[11px] text-sky-400 hover:text-sky-300 font-semibold underline cursor-pointer"
              >
                {showAutoRiskManager ? 'إخفاء اللوحة' : 'لوحة التحكم ⚙️'}
              </button>
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-lg font-bold font-mono tabular-nums text-slate-100">
                ${riskDollarsPerTrade.toFixed(2)} USDT
              </span>
              <span className="text-xs font-mono tabular-nums text-emerald-400 font-bold">
                رافعة {traderState.settings.maxLeverage ?? 3}x
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-400 mt-1.5">
              <span>المخاطرة: {traderState.settings.riskPerTradePct}% للصفقة</span>
              <span className="font-mono text-slate-400">
                سقف: ${(traderState.equity * (traderState.settings.maxLeverage ?? 3)).toLocaleString()}
              </span>
            </div>
          </div>

          {/* Metric 3: Open Virtual Positions & Unrealized PnL */}
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-emerald-400" />
                <span>المراكز الحية المفتوحة الآن</span>
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-300 font-bold">
                {traderState.openPositions.length} صفقات
              </span>
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span
                className={`text-lg font-bold font-mono tabular-nums ${
                  totalUnrealizedPnlUsdt > 0
                    ? 'text-emerald-400'
                    : totalUnrealizedPnlUsdt < 0
                    ? 'text-rose-400'
                    : 'text-slate-200'
                }`}
              >
                {totalUnrealizedPnlUsdt >= 0 ? '+' : ''}${totalUnrealizedPnlUsdt.toFixed(2)} USDT
              </span>
              <span className="text-[11px] text-slate-400">ربح/خسارة عائمة</span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1 font-mono tabular-nums">
              المغلق اليوم: {traderState.dailyRealizedPnlUsdt >= 0 ? '+' : ''}$
              {traderState.dailyRealizedPnlUsdt.toFixed(2)} USDT · إجمالي السجل: {traderState.closedPositions.length}
            </div>
          </div>

          {/* Metric 4: Multi-Coin Scanner & Risk Guard Status */}
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span>الرادار الحي وحارس المخاطر</span>
              </span>
              <span className="text-xs font-mono tabular-nums text-emerald-400">
                {actionableDecisions.length} إشارة «ادخل»
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between">
              <span className="text-sm font-bold text-slate-200">
                {traderState.isHalted ? 'حظر دخول مؤقت (HALT)' : 'حماية الوقف والأهداف مفعلة'}
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                خسارة اليوم: {traderState.dailyLossConsumedPct.toFixed(1)}% / {traderState.settings.maxDailyLossPct}%
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-400 mt-1">
              <button
                type="button"
                onClick={onOpenBrainCommandCenter}
                className="text-emerald-400 hover:underline font-medium cursor-pointer"
              >
                غرفة قيادة العقل المدبر ←
              </button>
              <button
                type="button"
                onClick={onOpenPaperTradingModal}
                className="text-sky-400 hover:underline font-medium cursor-pointer"
              >
                سجل المحفظة الورقية ←
              </button>
            </div>
          </div>
        </div>

        {/* Collapsible AutoRiskManager Panel */}
        {showAutoRiskManager && (
          <AutoRiskManager
            equity={traderState.equity}
            riskPerTradePct={traderState.settings.riskPerTradePct}
            maxLeverage={traderState.settings.spotOnlyMode ? 1 : traderState.settings.maxLeverage ?? 3}
            spotOnlyMode={traderState.settings.spotOnlyMode}
            currentSymbol={currentSymbol}
            currentPrice={coinDetail?.current_price || 180}
            atrPct={
              confluenceContext?.marketRegime?.atrPct && confluenceContext.marketRegime.atrPct > 0
                ? confluenceContext.marketRegime.atrPct
                : undefined
            }
            regimeRiskMultiplier={
              confluenceContext?.marketRegime?.regime === 'HIGH_VOL_CRASH' ? 0.5 : 1.0
            }
            openPositions={traderState.openPositions.map((p) => ({
              symbol: p.symbol,
              riskPct:
                traderState.equity > 0
                  ? (p.riskAmountUsdt / traderState.equity) * 100
                  : traderState.settings.riskPerTradePct,
            }))}
            correlationSeries={confluenceContext?.correlationSeries}
            correlationSource={confluenceContext?.correlationDataSource ?? 'fallback'}
            onSaveRiskSettings={handleSaveRiskSettings}
            onClose={() => setShowAutoRiskManager(false)}
          />
        )}

        {/* Collapsible Virtual Capital Configurator */}
        {showCapitalEditor && (
          <div className="p-4 rounded-xl bg-slate-950 border border-emerald-500/30 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-slate-100">
                  تحديد رأس المال الافتراضي للمحفظة (Virtual Capital Configuration)
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  اختر مبلغاً جاهزاً أو أدخل أي مبلغ مخصص ليقوم البوت بحساب حجم الصفقات والتداول به بشكل حي.
                </p>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {CAPITAL_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleApplyVirtualCapital(preset, false)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-mono tabular-nums font-bold transition-colors cursor-pointer ${
                      Math.round(traderState.initialVirtualCapitalUsdt) === preset
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
                    }`}
                  >
                    ${preset.toLocaleString()}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/80">
              <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                <span className="text-xs text-slate-400 whitespace-nowrap">مبلغ مخصص (USDT):</span>
                <input
                  type="number"
                  min={50}
                  step={100}
                  value={customCapitalInput}
                  onChange={(e) => setCustomCapitalInput(e.target.value)}
                  className="w-full max-w-[180px] px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 font-mono tabular-nums text-xs focus:outline-none focus:border-emerald-500"
                  placeholder="مثلاً 5000"
                />
              </div>

              <button
                type="button"
                onClick={() => handleApplyVirtualCapital( parseFloat(customCapitalInput), false)}
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs transition-colors cursor-pointer"
              >
                اعتماد المبلغ الافتراضي
              </button>

              <button
                type="button"
                onClick={() => handleApplyVirtualCapital(parseFloat(customCapitalInput) || 10000, true)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-950/60 text-slate-300 hover:text-rose-300 border border-slate-700 text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>تصفير الصفقات وإعادة البدء بهذا المبلغ</span>
              </button>
            </div>
          </div>
        )}

        {/* Active Open Virtual Positions Table (Auto TP1 / TP2 / SL / Breakeven) */}
        <div className="rounded-xl bg-slate-950/70 border border-slate-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Target className="w-4 h-4 text-emerald-400" />
              <h3 className="text-xs sm:text-sm font-bold text-slate-100">
                الصفقات الافتراضية المفتوحة الآن ({traderState.openPositions.length}) — إدارة آلية للأهداف والوقف
              </h3>
            </div>
            <span className="text-[11px] text-slate-400">
              تأمين الوقف عند الدخول (+1R) · جني 50% عند الهدف الأول (TP1) · إغلاق كامل عند الهدف الثاني (TP2) أو الوقف (SL)
            </span>
          </div>

          {traderState.openPositions.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3">العملة والاتجاه</th>
                    <th className="py-2.5 px-3">الكمية والقيمة</th>
                    <th className="py-2.5 px-3">سعر الدخول</th>
                    <th className="py-2.5 px-3">السعر الحي</th>
                    <th className="py-2.5 px-3">وقف الخسارة (SL)</th>
                    <th className="py-2.5 px-3">الأهداف (TP1 / TP2)</th>
                    <th className="py-2.5 px-3">الربح/الخسارة الصافية</th>
                    <th className="py-2.5 px-3 text-center">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
                  {traderState.openPositions.map((pos) => {
                    const isPositive = pos.unrealizedPnlUsdt >= 0;
                    const notionalUsdt = pos.quantity * pos.currentPrice;
                    return (
                      <tr key={pos.id} className="hover:bg-slate-900/40 transition-colors">
                        <td className="py-2.5 px-3 font-sans">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onSelectSymbol(pos.symbol)}
                              className="font-bold text-slate-100 hover:text-emerald-400 cursor-pointer"
                            >
                              {pos.symbol}/USDT
                            </button>
                            <span
                              className={`text-[11px] font-bold ${
                                pos.side === 'long' ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {pos.side === 'long' ? 'شراء Long' : 'بيع Short'}
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-300">
                          <div>{pos.quantity}</div>
                          <div className="text-[10px] text-slate-400">
                            ${notionalUsdt.toFixed(2)}{' '}
                            <span className="text-emerald-400 font-semibold font-sans">
                              ({pos.leverage ? `${pos.leverage}x` : `${traderState.settings.maxLeverage ?? 3}x`})
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-300">${formatAdaptivePrice(pos.entryPrice)}</td>
                        <td className="py-2.5 px-3 text-slate-100 font-bold">
                          ${formatAdaptivePrice(pos.currentPrice)}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="text-rose-400 font-bold">${formatAdaptivePrice(pos.stopLossPrice)}</span>
                          {pos.trailingActive ? (
                            <span className="block font-sans text-[10px] text-sky-400">
                              وقف متحرك نشط ({pos.trailingCallbackPct ?? traderState.settings.trailingCallbackPct}%)
                            </span>
                          ) : pos.isBreakevenMoved ? (
                            <span className="block font-sans text-[10px] text-sky-400">مؤمّن عند التعادل (+1R)</span>
                          ) : null}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-emerald-400">
                            TP1: ${formatAdaptivePrice(pos.takeProfit1Price)}{' '}
                            {pos.isTp1Hit ? '(محقق ✓)' : ''}
                          </div>
                          <div className="text-emerald-300 text-[11px]">
                            TP2: ${formatAdaptivePrice(pos.takeProfit2Price)}{' '}
                            {pos.isTp2Hit ? '(محقق ✓)' : ''}
                          </div>
                          {pos.takeProfit3Price && (
                            <div className="text-sky-300 text-[10px]">
                              TP3: ${formatAdaptivePrice(pos.takeProfit3Price)}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className={`font-bold ${isPositive ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {isPositive ? '+' : ''}${pos.unrealizedPnlUsdt.toFixed(2)} USDT
                          </div>
                          <div className="text-[10px] text-slate-400">
                            ({isPositive ? '+' : ''}
                            {pos.unrealizedPnlR.toFixed(2)}R · مخاطرة ${pos.riskAmountUsdt})
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-center font-sans">
                          <button
                            type="button"
                            onClick={() => handleManualClosePosition(pos)}
                            className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/30 text-[11px] font-bold transition-colors cursor-pointer"
                          >
                            إغلاق فوري
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-4 text-center text-xs text-slate-400 flex flex-col sm:flex-row items-center justify-between gap-3">
              <span>
                لا توجد مراكز افتراضية مفتوحة حالياً.{' '}
                {traderState.settings.autopilotEnabled
                  ? 'البوت يمسح العملات المفضلة والقيادية وسيفتح الصفقة تلقائياً فور ظهور إشارة «ادخل».'
                  : 'اضغط على «انطلق لايف الآن» بالأعلى ليبدأ البوت بفتح وإدارة الصفقات تلقائياً.'}
              </span>
              {actionableDecisions.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleInstantExecuteCoin(actionableDecisions[0])}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs whitespace-nowrap shrink-0 cursor-pointer"
                >
                  فتح صفقة {actionableDecisions[0].coin} المتاحة الآن ←
                </button>
              )}
            </div>
          )}
        </div>

        {/* Live Scanned Coins Radar (Favorites + Leading Coins) */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-bold text-slate-200">
                نتائج المسح الحي لقائمة المفضلة والعملات القيادية ({decisions.length} عملة)
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-400">
                انقر على أي عملة لعرض تحليلها الكامل أو تنفيذ صفقتها الافتراضية
              </span>
            </div>
            {decisions.length > 6 && (
              <button
                type="button"
                onClick={() => setShowAllScannedCoins((prev) => !prev)}
                className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1 font-medium cursor-pointer"
              >
                <span>{showAllScannedCoins ? 'عرض عدد أقل' : `عرض كل العملات (${decisions.length})`}</span>
                {showAllScannedCoins ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {displayedDecisions.map((d) => {
              const isEnterLong = d.type === 'ENTER_LONG';
              const isEnterShort = d.type === 'ENTER_SHORT';
              const isEnter = isEnterLong || isEnterShort;
              const isSelected = d.coin === currentSymbol;
              const isFav = favorites.includes(d.coin);
              const hasOpen = traderState.openPositions.some((p) => p.symbol === d.coin);

              return (
                <div
                  key={d.coin}
                  className={`p-3 rounded-xl border transition-all flex flex-col justify-between gap-2 ${
                    isSelected
                      ? 'bg-slate-900 border-emerald-500/50'
                      : isEnter
                      ? 'bg-emerald-950/20 border-emerald-500/30'
                      : 'bg-slate-950/60 border-slate-800/90 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectSymbol(d.coin)}
                        className="text-sm font-bold text-slate-100 hover:text-emerald-400 flex items-center gap-1 cursor-pointer"
                      >
                        <span>{d.coin}/USDT</span>
                        <ArrowUpRight className="w-3.5 h-3.5 text-slate-500" />
                      </button>
                      {isFav && <span className="text-[11px] text-amber-400">★ مفضلة</span>}
                      {hasOpen && <span className="text-[11px] text-sky-400 font-semibold">· صفقة مفتوحة</span>}
                    </div>

                    <span
                      className={`text-xs font-bold ${
                        isEnterLong
                          ? 'text-emerald-400'
                          : isEnterShort
                          ? 'text-rose-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {isEnterLong ? 'ادخل شراء 🟢' : isEnterShort ? 'ادخل بيع 🔴' : 'لا تدخل'}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-xs font-mono tabular-nums text-slate-300">
                    <span>السعر: ${d.currentPrice > 0 ? formatAdaptivePrice(d.currentPrice) : '—'}</span>
                    <span>الثقة: {d.confidence}%</span>
                  </div>

                  {isEnter ? (
                    <div className="pt-1.5 border-t border-slate-800/80 flex items-center justify-between gap-2 text-[11px]">
                      <div className="font-mono tabular-nums text-slate-300">
                        <span>دخول: ${formatAdaptivePrice(d.entryPrice || d.currentPrice)}</span>
                        <span className="mx-1 text-slate-600">·</span>
                        <span className="text-emerald-400">هدف: ${formatAdaptivePrice(d.takeProfit1Price || 0)}</span>
                        <span className="mx-1 text-slate-600">·</span>
                        <span className="text-rose-400">وقف: ${formatAdaptivePrice(d.stopLossPrice || 0)}</span>
                      </div>
                      {!hasOpen && (
                        <button
                          type="button"
                          onClick={() => handleInstantExecuteCoin(d)}
                          className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-sans font-bold text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          تنفيذ الآن
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-400 truncate" title={d.blockedReasonAr || d.reasoningAr}>
                      السبب: {d.blockedReasonAr || d.reasoningAr}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
};
