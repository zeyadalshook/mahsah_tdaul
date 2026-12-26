import React, { useState, useMemo, useEffect } from 'react';
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Play,
  Copy,
  Check,
  Bell,
  ArrowLeft,
  TrendingUp,
  TrendingDown,
  ShieldCheck,
  ShieldAlert,
  Layers,
  ExternalLink,
} from 'lucide-react';
import {
  CoinDetail,
  TechnicalAnalysisResult,
  FearAndGreedData,
  DerivativesData,
  OHLCV,
  SmartAlert,
} from '../types/crypto';
import {
  evaluateUnifiedDecisionPipeline,
  UnifiedPipelineStep,
} from '../utils/unifiedDecisionPipeline';
import { formatAdaptivePrice } from '../lib/brain/decisionEngine';
import { AutoTraderEngine } from '../lib/brain/autoTrader';
import { loadStoredAlerts, saveStoredAlerts } from '../services/alertManager';
import { IfpAnalysisResult } from '../utils/ifpEngine';
import { MarketRegimeResult } from '../../shared/regimeDetector';
import type { CvdSnapshot } from '../../server/services/cvdStreamService';
import { evaluateStatisticalSignalFilter, DEFAULT_SIMONS_MIN_SCORE } from '../../shared/statisticalSignalFilter';
import { evaluateProbabilitySizing } from '../../shared/probabilitySizing';
import type { CircuitBreakerState, ThreeTraderRulesConfig } from '../../shared/lossCapCircuitBreaker';

interface UnifiedDecisionPipelineCardProps {
  coin: CoinDetail;
  analysis: TechnicalAnalysisResult;
  klines: OHLCV[];
  fearGreed?: FearAndGreedData | null;
  derivatives?: DerivativesData | null;
  ifpAnalysis?: IfpAnalysisResult | null;
  marketRegime?: MarketRegimeResult | null;
  cvdSnapshot?: CvdSnapshot | null;
  onNavigateTool: (toolTabId: string) => void;
  onOpenAlertsModal?: () => void;
}

export const UnifiedDecisionPipelineCard: React.FC<UnifiedDecisionPipelineCardProps> = ({
  coin,
  analysis,
  klines,
  fearGreed,
  derivatives,
  ifpAnalysis,
  marketRegime,
  cvdSnapshot,
  onNavigateTool,
  onOpenAlertsModal,
}) => {
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [copiedTicket, setCopiedTicket] = useState<boolean>(false);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'success' | 'info' | 'warning';
    textAr: string;
  } | null>(null);

  const traderEngine = useMemo(() => AutoTraderEngine.getInstance(), []);
  const traderState = traderEngine.getState();
  const killSwitchActive = Boolean(traderState.killSwitchTriggered || traderState.isHalted);

  const result = useMemo(() => {
    return evaluateUnifiedDecisionPipeline({
      coin,
      analysis,
      klines,
      fearGreed,
      derivatives,
      killSwitchActive,
      ifpAnalysis,
    });
  }, [coin, analysis, klines, fearGreed, derivatives, killSwitchActive, ifpAnalysis]);

  const activeStep: UnifiedPipelineStep | undefined = useMemo(() => {
    if (!selectedStepId) return undefined;
    return result.steps.find((s) => s.id === selectedStepId);
  }, [result.steps, selectedStepId]);

  // v6 Three-Trader Rules Layer (live deterministic evaluation + SQLite Circuit Breaker status)
  const [cbStatus, setCbStatus] = useState<{
    config: ThreeTraderRulesConfig;
    circuitBreaker: CircuitBreakerState;
  } | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/rules/three-traders/status?equity=${encodeURIComponent(String(traderState.equity || 10000))}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data?.config && data?.circuitBreaker) {
          setCbStatus({ config: data.config, circuitBreaker: data.circuitBreaker });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [coin.symbol, traderState.equity]);

  const threeTraderPreview = useMemo(() => {
    const dir = result.tradeTicket?.direction === 'SHORT' ? 'ENTER_SHORT' : 'ENTER_LONG';
    const minSimons = cbStatus?.config.simonsMinConfidenceScore ?? DEFAULT_SIMONS_MIN_SCORE;
    const simons = evaluateStatisticalSignalFilter({
      candles: (klines || []).map((k) => ({
        open: k.open,
        high: k.high,
        low: k.low,
        close: k.close,
        volume: k.volume,
      })),
      direction: dir,
      minConfidenceScore: minSimons,
    });
    const dalio = evaluateProbabilitySizing({
      direction: dir,
      regime: marketRegime?.regime ?? null,
      atrPercentile90d: marketRegime?.atrPercentile90d,
      statConfidenceScore: simons.statConfidenceScore,
      rewardToRisk: result.tradeTicket?.riskRewardRatio || 2.0,
      baseRiskPct: traderState.settings.riskPerTradePct || 1.0,
      maxKellyFraction: cbStatus?.config.maxKellyFraction ?? 0.25,
    });
    return { simons, dalio };
  }, [klines, result.tradeTicket, marketRegime, cbStatus, traderState.settings.riskPerTradePct]);

  const handleCopyTradeTicket = () => {
    if (!result.tradeTicket) return;
    const t = result.tradeTicket;
    const text = [
      `📊 قرار المسار الموحد — ${result.symbol}/USDT`,
      `• النتيجة النهائية: ادخل — ${t.directionAr}`,
      `• سعر الدخول: $${formatAdaptivePrice(t.entryPrice)}`,
      `• الهدف الأول (TP1): $${formatAdaptivePrice(t.takeProfit1)} (+${t.target1DistancePct}%)`,
      `• الهدف الثاني (TP2): $${formatAdaptivePrice(t.takeProfit2)} (+${t.target2DistancePct}%)`,
      `• وقف الخسارة (SL): $${formatAdaptivePrice(t.stopLoss)} (-${t.stopDistancePct}%)`,
      `• العائد إلى المخاطرة الصافي: 1:${t.riskRewardRatio} | صافي القيمة المتوقعة (Jane Street EV): +${t.netExpectedValueR}R`,
      `• تداول ورقي محاكى 100%`,
    ].join('\n');

    navigator.clipboard.writeText(text);
    setCopiedTicket(true);
    setActionFeedback({
      type: 'info',
      textAr: 'تم نسخ تفاصيل الصفقة (نوع الصفقة، سعر الدخول، الهدف، ووقف الخسارة) إلى الحافظة.',
    });
    setTimeout(() => setCopiedTicket(false), 2200);
  };

  const handleExecutePaperTrade = () => {
    if (result.finalDecision !== 'ENTER' || !result.tradeTicket) return;
    const t = result.tradeTicket;

    const prevOpenCount = traderEngine.getState().openPositions.length;
    const wasAutopilot = traderEngine.getState().settings.autopilotEnabled;
    if (!wasAutopilot) {
      traderEngine.updateSettings({ autopilotEnabled: true });
    }

    traderEngine.processDecisionsCycle([
      {
        coin: result.symbol,
        timestamp: Date.now(),
        type: t.direction === 'LONG' ? 'ENTER_LONG' : 'ENTER_SHORT',
        confidence: result.overallConfidencePct,
        confluenceCount: t.direction === 'LONG' ? result.bullishVotes : result.bearishVotes,
        confluenceGroups: result.steps
          .filter((s) => s.vote === t.direction)
          .map((s) => s.titleAr),
        indicatorGroups: [],
        currentPrice: t.entryPrice,
        entryPrice: t.entryPrice,
        stopLossPrice: t.stopLoss,
        takeProfit1Price: t.takeProfit1,
        takeProfit2Price: t.takeProfit2,
        riskRewardRatio: t.riskRewardRatio,
        reasoningAr: `[المسار التسلسلي الموحد] ${result.finalDecisionTitleAr} — ${result.finalDecisionSubtitleAr}`,
        factors: {
          signalScore: result.agentsResult.debate.netEdgeScore,
          mtfAlignmentPct: result.overallConfidencePct,
          fundamentalScore: 80,
          fearGreedValue: fearGreed?.value ?? 50,
          fundingRatePct: (derivatives?.fundingRate ?? 0.0001) * 100,
          regime: analysis.trend === 'صاعد' ? 'bull' : analysis.trend === 'هابط' ? 'bear' : 'chop',
          atrUsd: analysis.atr14 || t.entryPrice * 0.02,
          distToSupportPct: Math.abs(analysis.distanceToS1Percent || 2),
          distToResistancePct: Math.abs(analysis.distanceToR1Percent || 2),
        },
        isActionable: true,
      },
    ]);

    if (!wasAutopilot) {
      traderEngine.updateSettings({ autopilotEnabled: false });
    }

    const afterCount = traderEngine.getState().openPositions.length;
    if (afterCount > prevOpenCount) {
      setActionFeedback({
        type: 'success',
        textAr: `تم فتح صفقة ${t.directionAr} ورقية محاكاة بنجاح على ${result.symbol} بسعر دخول $${formatAdaptivePrice(t.entryPrice)}، هدف $${formatAdaptivePrice(t.takeProfit1)}، ووقف خسارة $${formatAdaptivePrice(t.stopLoss)}.`,
      });
    } else {
      setActionFeedback({
        type: 'warning',
        textAr: `يوجد مركز ورقي مفتوح مسبقاً على ${result.symbol} في المحفظة الآلية أو أن حواجز المخاطر منعت التكرار.`,
      });
    }
  };

  const handleCreateQuickAlert = () => {
    const existing = loadStoredAlerts();
    const newAlerts: SmartAlert[] = [];

    if (result.finalDecision === 'ENTER' && result.tradeTicket) {
      const t = result.tradeTicket;
      const isLong = t.direction === 'LONG';
      newAlerts.push(
        {
          id: `unified_tp_${result.symbol}_${Date.now()}`,
          symbol: result.symbol,
          type: isLong ? 'price_above' : 'price_below',
          targetValue: Number(t.takeProfit1.toPrecision(6)),
          active: true,
          triggered: false,
          message: `بلوغ الهدف الأول (TP1) لصفقة ${t.directionAr} على ${result.symbol} عند $${formatAdaptivePrice(t.takeProfit1)}`,
          channels: { inApp: true },
        },
        {
          id: `unified_sl_${result.symbol}_${Date.now() + 1}`,
          symbol: result.symbol,
          type: isLong ? 'price_below' : 'price_above',
          targetValue: Number(t.stopLoss.toPrecision(6)),
          active: true,
          triggered: false,
          message: `تنبيه وقف الخسارة (SL) لصفقة ${t.directionAr} على ${result.symbol} عند $${formatAdaptivePrice(t.stopLoss)}`,
          channels: { inApp: true },
        }
      );
      saveStoredAlerts([...newAlerts, ...existing]);
      setActionFeedback({
        type: 'success',
        textAr: `تم ضبط تنبيهين سعريين تلقائياً لـ ${result.symbol}: عند الهدف الأول ($${formatAdaptivePrice(t.takeProfit1)}) وعند وقف الخسارة ($${formatAdaptivePrice(t.stopLoss)}).`,
      });
    } else {
      const watchAlert: SmartAlert = {
        id: `unified_watch_${result.symbol}_${Date.now()}`,
        symbol: result.symbol,
        type: result.watchTriggerCondition,
        targetValue: Number(result.watchTriggerPrice.toPrecision(6)),
        active: true,
        triggered: false,
        message: `وصول ${result.symbol} لمستوى المراقبة المفصلي ($${formatAdaptivePrice(result.watchTriggerPrice)}) لإعادة تقييم الدخول`,
        channels: { inApp: true },
      };
      saveStoredAlerts([watchAlert, ...existing]);
      setActionFeedback({
        type: 'info',
        textAr: `تم ضبط تنبيه مراقبة لـ ${result.symbol} عند المستوى $${formatAdaptivePrice(result.watchTriggerPrice)} لإشعارك فور تغير الشرط السعري.`,
      });
    }
  };

  const isEnter = result.finalDecision === 'ENTER';
  const ticket = result.tradeTicket;
  const isLong = ticket?.direction === 'LONG';

  return (
    <section
      data-testid="unified-decision-pipeline-card"
      className="rounded-2xl border border-emerald-500/35 bg-[#06120b] p-4 sm:p-5 shadow-xl space-y-4"
    >
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/90 pb-3.5">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400 mb-1">
            <span>ربط الأدوات المتسلسل</span>
            <span aria-hidden="true">·</span>
            <span>5 محطات فحص متتابعة</span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-400 font-semibold">محاكاة ورقية 100%</span>
          </div>
          <h3 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
            <Layers className="w-5 h-5 text-emerald-400 shrink-0" />
            <span>مسار القرار التسلسلي الموحد — {result.symbol}/USDT</span>
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono tabular-nums text-slate-300">
          {marketRegime && (
            <span
              data-testid="pipeline-regime-badge"
              className={`px-2 py-0.5 rounded-md border font-sans text-[11px] font-bold ${
                marketRegime.regime === 'TRENDING_BULL'
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : marketRegime.regime === 'TRENDING_BEAR'
                  ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                  : marketRegime.regime === 'HIGH_VOL_CRASH'
                  ? 'bg-red-600/25 border-red-500/60 text-red-200'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
              }`}
            >
              {marketRegime.shortLabelAr} · ADX {marketRegime.adx14}
            </span>
          )}
          <span>شراء: {result.bullishVotes}/4</span>
          <span aria-hidden="true">·</span>
          <span>بيع: {result.bearishVotes}/4</span>
          <span aria-hidden="true">·</span>
          <span>حياد: {result.neutralVotes}/4</span>
          <span aria-hidden="true">·</span>
          <span className={result.hasRiskVeto ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
            {result.hasRiskVeto ? 'بوابة المخاطر: فيتو' : 'بوابة المخاطر: آمن'}
          </span>
        </div>
      </div>

      {/* Market Regime Warning + Live Spot vs Futures CVD Strip */}
      {(marketRegime?.regime === 'HIGH_VOL_CRASH' || marketRegime?.regime === 'RANGING_CHOP' || cvdSnapshot) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
          {marketRegime && (marketRegime.regime === 'HIGH_VOL_CRASH' || marketRegime.regime === 'RANGING_CHOP') && (
            <div
              className={`rounded-xl border px-3 py-2 flex items-center gap-2 ${
                marketRegime.regime === 'HIGH_VOL_CRASH'
                  ? 'bg-red-950/50 border-red-500/50 text-red-200'
                  : 'bg-amber-950/35 border-amber-500/40 text-amber-200'
              }`}
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="leading-snug">{marketRegime.descriptionAr}</span>
            </div>
          )}
          {cvdSnapshot && (
            <div
              data-testid="pipeline-cvd-strip"
              className={`rounded-xl border px-3 py-2 flex flex-wrap items-center justify-between gap-2 ${
                cvdSnapshot.signal === 'LEVERAGE_TRAP'
                  ? 'bg-rose-950/40 border-rose-500/50 text-rose-200'
                  : cvdSnapshot.signal === 'SPOT_BACKED_BULL'
                  ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-200'
                  : 'bg-slate-900/75 border-slate-800 text-slate-300'
              }`}
            >
              <span className="font-bold">
                {cvdSnapshot.isLive ? '🟢 Live' : '🟡 Fallback'} CVD: {cvdSnapshot.labelAr}
              </span>
              <span className="font-mono text-[11px] tabular-nums">
                Spot {cvdSnapshot.spotCvdUsd >= 0 ? '+' : ''}${Math.round(cvdSnapshot.spotCvdUsd).toLocaleString()} · Fut{' '}
                {cvdSnapshot.futuresCvdUsd >= 0 ? '+' : ''}${Math.round(cvdSnapshot.futuresCvdUsd).toLocaleString()}
              </span>
            </div>
          )}
        </div>
      )}

      {/* 5-Step Sequential Chain */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        {result.steps.map((step) => {
          const isSelected = selectedStepId === step.id;
          const badgeColor = step.isRiskVeto
            ? 'text-rose-400 border-rose-500/40 bg-rose-950/25'
            : step.vote === 'LONG'
            ? 'text-emerald-400 border-emerald-500/35 bg-emerald-950/20'
            : step.vote === 'SHORT'
            ? 'text-rose-400 border-rose-500/35 bg-rose-950/20'
            : 'text-amber-300 border-slate-700 bg-slate-900/70';

          return (
            <div
              key={step.id}
              onClick={() => setSelectedStepId(isSelected ? null : step.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedStepId(isSelected ? null : step.id);
                }
              }}
              className={`rounded-xl border p-3 transition-all cursor-pointer flex flex-col justify-between gap-2.5 ${badgeColor} ${
                isSelected ? 'ring-2 ring-emerald-400/70' : 'hover:border-emerald-400/50'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-1 text-[11px] text-slate-400 mb-1">
                  <span>المرحلة 0{step.stepNumber}</span>
                  <span className="font-mono tabular-nums font-bold">{step.voteLabelAr}</span>
                </div>
                <div className="text-xs font-bold text-white leading-snug">{step.titleAr}</div>
                <div className="text-[11px] text-slate-400 mt-0.5 line-clamp-1">{step.subtitleAr}</div>
              </div>

              <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-300 font-mono tabular-nums truncate">
                  {step.keyMetricValue}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNavigateTool(step.toolTabId);
                  }}
                  className="text-emerald-400 hover:text-emerald-300 font-semibold inline-flex items-center gap-0.5 whitespace-nowrap shrink-0"
                  title={step.toolButtonLabelAr}
                >
                  <span>الأداة</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Optional Expanded Step Drill-Down */}
      {activeStep && (
        <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="space-y-1">
            <div className="font-bold text-emerald-300">
              تفاصيل {activeStep.titleAr} (ثقة {activeStep.confidencePct}%):
            </div>
            <p className="text-slate-200 leading-relaxed">{activeStep.summaryAr}</p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTool(activeStep.toolTabId)}
            className="px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 hover:bg-emerald-500/30 text-emerald-200 font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <span>{activeStep.toolButtonLabelAr}</span>
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* FINAL EXECUTIVE VERDICT BOX: ادخل (ENTER) vs لا تدخل (DO NOT ENTER) */}
      {isEnter && ticket ? (
        <div
          data-testid="unified-verdict-enter"
          className={`rounded-2xl border-2 p-4 sm:p-5 space-y-4 ${
            isLong
              ? 'border-emerald-500/60 bg-gradient-to-r from-emerald-950/45 via-slate-900/95 to-slate-950'
              : 'border-rose-500/60 bg-gradient-to-r from-rose-950/45 via-slate-900/95 to-slate-950'
          }`}
        >
          {/* Verdict Banner + Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div
                className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 border ${
                  isLong
                    ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                    : 'bg-rose-500/20 border-rose-400/50 text-rose-300'
                }`}
              >
                {isLong ? <TrendingUp className="w-6 h-6" /> : <TrendingDown className="w-6 h-6" />}
              </div>
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-300">
                  <span className="font-bold">النتيجة النهائية الحاسمة:</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">درجة التوافق {result.overallConfidencePct}%</span>
                </div>
                <h4
                  className={`text-xl sm:text-2xl font-black tracking-tight mt-0.5 ${
                    isLong ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {result.finalDecisionTitleAr}
                </h4>
                <p className="text-xs text-slate-300 mt-1">{result.finalDecisionSubtitleAr}</p>
              </div>
            </div>

            {/* 3 One-Click Action Buttons */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={handleExecutePaperTrade}
                className={`flex items-center gap-1.5 px-4 py-2.5 rounded-xl font-black text-xs transition-all shadow-lg whitespace-nowrap shrink-0 ${
                  isLong
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                    : 'bg-rose-500 hover:bg-rose-400 text-white'
                }`}
              >
                <Play className="w-4 h-4 fill-current" />
                <span>تنفيذ صفقة ورقية الآن</span>
              </button>

              <button
                type="button"
                onClick={handleCopyTradeTicket}
                className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 hover:border-emerald-400/60 text-slate-100 text-xs font-bold transition-colors whitespace-nowrap shrink-0"
              >
                {copiedTicket ? (
                  <Check className="w-4 h-4 text-emerald-400" />
                ) : (
                  <Copy className="w-4 h-4 text-emerald-400" />
                )}
                <span>{copiedTicket ? 'تم نسخ الصفقة!' : 'نسخ تفاصيل الصفقة'}</span>
              </button>

              <button
                type="button"
                onClick={handleCreateQuickAlert}
                className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-900 border border-amber-500/40 hover:border-amber-400 text-amber-300 text-xs font-bold transition-colors whitespace-nowrap shrink-0"
              >
                <Bell className="w-4 h-4 text-amber-400" />
                <span>ضبط تنبيه للهدف والوقف</span>
              </button>

              <button
                type="button"
                onClick={() => onNavigateTool('jane-street')}
                className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-900 border border-emerald-500/40 hover:border-emerald-400 text-emerald-300 text-xs font-bold transition-colors whitespace-nowrap shrink-0"
              >
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <span>المدرب السقراطي (Jane Street EV)</span>
              </button>
            </div>
          </div>

          {/* Complete Trade Ticket Grid: نوع الصفقة | سعر الدخول | الهدف | وقف الخسارة */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 pt-2 border-t border-slate-800/80 font-mono tabular-nums">
            {/* 1. Direction */}
            <div className="p-3 rounded-xl bg-slate-950/90 border border-slate-800">
              <div className="text-[11px] text-slate-400 font-sans">نوع الصفقة</div>
              <div
                className={`text-sm sm:text-base font-black mt-1 font-sans ${
                  isLong ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {ticket.directionAr}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5 font-sans">
                مخاطرة كيلي: {ticket.recommendedRiskPct}% · E[R]: +{ticket.netExpectedValueR}R
              </div>
            </div>

            {/* 2. Entry Price */}
            <div className="p-3 rounded-xl bg-slate-950/90 border border-slate-800">
              <div className="text-[11px] text-slate-400 font-sans">سعر الدخول (Entry)</div>
              <div className="text-sm sm:text-base font-black text-white mt-1">
                ${formatAdaptivePrice(ticket.entryPrice)}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5 font-sans">السعر الفوري المباشر</div>
            </div>

            {/* 3. Target 1 (TP1) */}
            <div className="p-3 rounded-xl bg-slate-950/90 border border-emerald-500/35">
              <div className="text-[11px] text-emerald-300 font-sans">الهدف الأول (TP1)</div>
              <div className="text-sm sm:text-base font-black text-emerald-400 mt-1">
                ${formatAdaptivePrice(ticket.takeProfit1)}
              </div>
              <div className="text-[11px] text-emerald-300/80 mt-0.5">
                +{ticket.target1DistancePct}% (جني 50%)
              </div>
            </div>

            {/* 4. Target 2 (TP2) */}
            <div className="p-3 rounded-xl bg-slate-950/90 border border-emerald-500/35">
              <div className="text-[11px] text-emerald-300 font-sans">الهدف النهائي (TP2)</div>
              <div className="text-sm sm:text-base font-black text-emerald-400 mt-1">
                ${formatAdaptivePrice(ticket.takeProfit2)}
              </div>
              <div className="text-[11px] text-emerald-300/80 mt-0.5">
                +{ticket.target2DistancePct}% (Capped R:R 1:{ticket.riskRewardRatio})
              </div>
            </div>

            {/* 5. Stop Loss (SL) */}
            <div className="p-3 rounded-xl bg-slate-950/90 border border-rose-500/40 col-span-2 sm:col-span-1">
              <div className="text-[11px] text-rose-300 font-sans">وقف الخسارة (Stop Loss)</div>
              <div className="text-sm sm:text-base font-black text-rose-400 mt-1">
                ${formatAdaptivePrice(ticket.stopLoss)}
              </div>
              <div className="text-[11px] text-rose-300/80 mt-0.5">
                -{ticket.stopDistancePct}% (شامل 0.25% رسوم)
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* DO NOT ENTER BOX (لا تدخل) */
        <div
          data-testid="unified-verdict-do-not-enter"
          className="rounded-2xl border-2 border-amber-500/50 bg-gradient-to-r from-amber-950/35 via-slate-900/95 to-slate-950 p-4 sm:p-5 space-y-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-xl bg-amber-500/20 border border-amber-400/50 text-amber-300 flex items-center justify-center shrink-0">
                <XCircle className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-300">
                  <span className="font-bold">النتيجة النهائية الحاسمة:</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-300 font-semibold">حماية رأس المال أولاً</span>
                </div>
                <h4 className="text-xl sm:text-2xl font-black text-amber-400 tracking-tight mt-0.5">
                  {result.finalDecisionTitleAr}
                </h4>
                <p className="text-xs text-slate-300 mt-1">{result.finalDecisionSubtitleAr}</p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={handleCreateQuickAlert}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500/20 border border-amber-400/50 hover:bg-amber-500/30 text-amber-200 text-xs font-bold transition-colors whitespace-nowrap shrink-0"
              >
                <Bell className="w-4 h-4 text-amber-300" />
                <span>
                  تنبيه عند وصول السعر لـ ${formatAdaptivePrice(result.watchTriggerPrice)}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigateTool('jane-street')}
                className="px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/40 hover:border-emerald-400 text-emerald-300 text-xs font-bold transition-colors whitespace-nowrap shrink-0"
              >
                فتح المدرب السقراطي وتدقيق Jane Street
              </button>

              {onOpenAlertsModal && (
                <button
                  type="button"
                  onClick={onOpenAlertsModal}
                  className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 hover:border-slate-500 text-slate-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                >
                  إدارة التنبيهات
                </button>
              )}
            </div>
          </div>

          {/* Reasons Why Entry is Blocked */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-2 border-t border-slate-800/80 text-xs">
            <div className="p-3 rounded-xl bg-slate-950/85 border border-slate-800 space-y-1.5">
              <div className="font-bold text-rose-300 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                <span>أسباب قرار «لا تدخل» الآن:</span>
              </div>
              <ul className="space-y-1 text-slate-300 list-disc list-inside">
                {result.doNotEnterReasonsAr.map((reason, idx) => (
                  <li key={idx} className="leading-relaxed">
                    {reason}
                  </li>
                ))}
              </ul>
            </div>

            <div className="p-3 rounded-xl bg-slate-950/85 border border-slate-800 space-y-1.5">
              <div className="font-bold text-emerald-300 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>الشرط السعري المطلوب للتحول إلى «ادخل»:</span>
              </div>
              <p className="text-slate-300 leading-relaxed">{result.reEntryWatchTriggerAr}</p>
            </div>
          </div>
        </div>
      )}

      {/* v6 Three-Trader Rules Layer Compact Card */}
      <div
        data-testid="three-trader-rules-card"
        className="rounded-xl border border-indigo-500/30 bg-slate-950/90 p-3 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 font-bold text-indigo-300">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>طبقات القواعد الثلاث (v6 — بوابات حماية متسلسلة)</span>
          </div>
          <span
            className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
              cbStatus?.circuitBreaker.isPaused
                ? 'bg-rose-500/20 border-rose-500/50 text-rose-200'
                : threeTraderPreview.simons.allowed && threeTraderPreview.dalio.allowed
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
            }`}
          >
            {cbStatus?.circuitBreaker.isPaused
              ? cbStatus.circuitBreaker.status === 'TRADING_PAUSED_WEEKLY_CAP'
                ? 'متوقف (سقف أسبوعي)'
                : 'متوقف (سقف يومي)'
              : threeTraderPreview.simons.allowed && threeTraderPreview.dalio.allowed
              ? 'اجتياز الطبقات'
              : 'حجب / تقليص وقائي'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
          <div className="rounded-lg bg-slate-900/80 border border-slate-800 p-2">
            <div className="flex items-center justify-between text-slate-400">
              <span>1) القاطع الصارم (Hard SL & Caps)</span>
              <span className={`font-mono font-bold ${cbStatus?.circuitBreaker.isPaused ? 'text-rose-400' : 'text-emerald-400'}`}>
                {cbStatus?.circuitBreaker.isPaused ? 'PAUSED' : 'ACTIVE'}
              </span>
            </div>
            <div className="font-mono tabular-nums text-slate-200 mt-1">
              يومي: {(cbStatus?.circuitBreaker.dailyPnlPct ?? 0).toFixed(2)}% / -{(cbStatus?.config.dailyLossCapPct ?? 2).toFixed(1)}% · أسبوعي: {(cbStatus?.circuitBreaker.weeklyPnlPct ?? 0).toFixed(2)}% / -{(cbStatus?.config.weeklyLossCapPct ?? 5).toFixed(1)}%
            </div>
          </div>

          <div className="rounded-lg bg-slate-900/80 border border-slate-800 p-2">
            <div className="flex items-center justify-between text-slate-400">
              <span>2) فلتر سايمونز الإحصائي</span>
              <span className={`font-mono font-bold ${threeTraderPreview.simons.allowed ? 'text-emerald-400' : 'text-amber-400'}`}>
                {threeTraderPreview.simons.statConfidenceScore}/100
              </span>
            </div>
            <div className="font-mono tabular-nums text-slate-300 mt-1">
              العتبة ≥ {threeTraderPreview.simons.minConfidenceScore} · Z={threeTraderPreview.simons.breakdown.returnZScore} · ER={threeTraderPreview.simons.breakdown.efficiencyRatio} · Edge={threeTraderPreview.simons.breakdown.patternEdgeWinRatePct}%
            </div>
          </div>

          <div className="rounded-lg bg-slate-900/80 border border-slate-800 p-2">
            <div className="flex items-center justify-between text-slate-400">
              <span>3) تحجيم داليو (4 سيناريوهات)</span>
              <span className={`font-mono font-bold ${threeTraderPreview.dalio.allowed ? 'text-emerald-400' : 'text-rose-400'}`}>
                EV {threeTraderPreview.dalio.expectedValueR >= 0 ? '+' : ''}{threeTraderPreview.dalio.expectedValueR.toFixed(2)}R
              </span>
            </div>
            <div className="font-mono tabular-nums text-slate-300 mt-1">
              حجم {(threeTraderPreview.dalio.allocationMultiplier * 100).toFixed(0)}% · صاعد {(threeTraderPreview.dalio.probabilities.bull * 100).toFixed(0)}% · هابط {(threeTraderPreview.dalio.probabilities.bear * 100).toFixed(0)}% · عرضي {(threeTraderPreview.dalio.probabilities.ranging * 100).toFixed(0)}% · تقلب {(threeTraderPreview.dalio.probabilities.volatile * 100).toFixed(0)}%
            </div>
          </div>
        </div>
      </div>

      {/* IFP Confirmation Filter Strip (BTC Spot vs Derivatives Flow Confirmation) */}
      {result.ifpConfirmation && result.ifpConfirmation.ifpValue !== null && (
        <div
          data-testid="ifp-confirmation-strip"
          className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
            result.ifpConfirmation.status === 'CONFIRMED'
              ? 'border-blue-500/40 bg-blue-950/25 text-blue-100'
              : result.ifpConfirmation.status === 'CONTRADICTED'
              ? 'border-rose-500/40 bg-rose-950/25 text-rose-100'
              : result.ifpConfirmation.status === 'REVERSAL_WARNING'
              ? 'border-amber-500/40 bg-amber-950/25 text-amber-100'
              : 'border-slate-800 bg-slate-950/80 text-slate-300'
          }`}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-blue-300">فلتر تدفق البيتكوين IFP:</span>
            <span className="font-bold">{result.ifpConfirmation.statusLabelAr}</span>
            <span aria-hidden="true" className="text-slate-500">·</span>
            <span className="font-mono tabular-nums text-slate-300">
              IFP {result.ifpConfirmation.ifpValue.toFixed(3)} / SMA90{' '}
              {result.ifpConfirmation.sma90Value !== null
                ? result.ifpConfirmation.sma90Value.toFixed(3)
                : '—'}
              {result.ifpConfirmation.spreadValue !== null
                ? ` (${result.ifpConfirmation.spreadValue >= 0 ? '+' : ''}${result.ifpConfirmation.spreadValue.toFixed(3)})`
                : ''}
            </span>
          </div>
          <a
            href="#ifp-flow-section"
            className="text-blue-300 hover:text-blue-200 font-semibold whitespace-nowrap shrink-0 underline underline-offset-4"
          >
            عرض شارت IFP الكامل ↓
          </a>
        </div>
      )}

      {/* Instant Action Feedback Banner */}
      {actionFeedback && (
        <div
          className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            actionFeedback.type === 'success'
              ? 'bg-emerald-950/70 border-emerald-500/50 text-emerald-200'
              : actionFeedback.type === 'warning'
              ? 'bg-amber-950/70 border-amber-500/50 text-amber-200'
              : 'bg-slate-900 border-slate-700 text-slate-200'
          }`}
        >
          <span>{actionFeedback.textAr}</span>
          <button
            type="button"
            onClick={() => setActionFeedback(null)}
            className="text-slate-400 hover:text-white text-[11px]"
          >
            إغلاق
          </button>
        </div>
      )}
    </section>
  );
};
