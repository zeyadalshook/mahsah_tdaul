import React, { useState, useMemo, useEffect } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Check,
  RotateCcw,
  AlertTriangle,
  Info,
  TrendingUp,
  Percent,
  Gauge,
  Calculator,
} from 'lucide-react';
import { formatAdaptivePrice } from '../lib/brain/decisionEngine';
import {
  calculateAtrVolatilitySizedPosition,
  evaluateCorrelationExposureCap,
  DEFAULT_MAX_CLUSTER_RISK_PCT,
  OpenRiskPosition,
} from '../../shared/portfolioRisk';
import type { CircuitBreakerState, ThreeTraderRulesConfig } from '../../shared/lossCapCircuitBreaker';

interface AutoRiskManagerProps {
  equity: number;
  riskPerTradePct: number;
  maxLeverage: number;
  currentSymbol?: string;
  currentPrice?: number;
  atrPct?: number;
  regimeRiskMultiplier?: number;
  openPositions?: OpenRiskPosition[];
  correlationSeries?: Record<string, number[]>;
  correlationSource?: 'live' | 'fallback';
  onSaveRiskSettings: (riskPct: number, maxLeverage: number) => void;
  onClose?: () => void;
  isCompact?: boolean;
  spotOnlyMode?: boolean;
}

const RISK_PRESETS = [
  { label: '0.5% (حذر جداً)', value: 0.5 },
  { label: '1.0% (موصى به)', value: 1.0 },
  { label: '1.5% (متوازن)', value: 1.5 },
  { label: '2.0% (نشط)', value: 2.0 },
  { label: '3.0% (هجومي)', value: 3.0 },
];

const LEVERAGE_PRESETS = [
  { label: '1x (سبوت)', value: 1 },
  { label: '2x', value: 2 },
  { label: '3x (موصى به)', value: 3 },
  { label: '5x (قياسي)', value: 5 },
  { label: '10x', value: 10 },
  { label: '20x (أقصى حد)', value: 20 },
];

export const AutoRiskManager: React.FC<AutoRiskManagerProps> = ({
  equity,
  riskPerTradePct,
  maxLeverage,
  currentSymbol = 'SOL',
  currentPrice = 180,
  atrPct = 2.8,
  regimeRiskMultiplier = 1.0,
  openPositions = [],
  correlationSeries,
  correlationSource = 'fallback',
  onSaveRiskSettings,
  onClose,
  isCompact = false,
  spotOnlyMode = false,
}) => {
  const [selectedRiskPct, setSelectedRiskPct] = useState<number>(riskPerTradePct);
  const [selectedLeverage, setSelectedLeverage] = useState<number>(spotOnlyMode ? 1 : maxLeverage || 3);
  const effectiveLeverageSetting = spotOnlyMode ? 1 : selectedLeverage;
  const [simulatedSlDistancePct, setSimulatedSlDistancePct] = useState<number>(2.5);
  const [saveToast, setSaveToast] = useState<boolean>(false);

  // v6 Three-Trader Rules SQLite Config & Circuit Breaker State
  const [rulesCfg, setRulesCfg] = useState<ThreeTraderRulesConfig>({
    simonsMinConfidenceScore: 65,
    dailyLossCapPct: 2.0,
    weeklyLossCapPct: 5.0,
    maxKellyFraction: 0.25,
  });
  const [cbState, setCbState] = useState<CircuitBreakerState | null>(null);
  const [rulesMsg, setRulesMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [resetReason, setResetReason] = useState<string>('');
  const [resetConfirmed, setResetConfirmed] = useState<boolean>(false);
  const [rulesBusy, setRulesBusy] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    fetch(`/api/rules/three-traders/status?equity=${encodeURIComponent(String(equity || 10000))}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (data.config) setRulesCfg(data.config);
        if (data.circuitBreaker) setCbState(data.circuitBreaker);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [equity]);

  const handleSaveRulesConfig = async () => {
    setRulesBusy(true);
    setRulesMsg(null);
    try {
      const res = await fetch('/api/rules/three-traders/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rulesCfg),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setRulesMsg({ type: 'err', text: data?.error || 'تعذر حفظ إعدادات الطبقات الثلاث.' });
      } else {
        setRulesCfg(data.config);
        setRulesMsg({ type: 'ok', text: 'تم حفظ عتبات القواعد الثلاث في SQLite بنجاح.' });
      }
    } catch {
      setRulesMsg({ type: 'err', text: 'تعذر الاتصال بالخادم لحفظ الإعدادات.' });
    } finally {
      setRulesBusy(false);
    }
  };

  const handleManualResetPause = async () => {
    setRulesBusy(true);
    setRulesMsg(null);
    try {
      const res = await fetch('/api/rules/three-traders/reset-pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirmed: resetConfirmed,
          reason: resetReason,
          equityUsdt: equity,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setRulesMsg({ type: 'err', text: data?.messageAr || 'يرجى تأكيد الاستئناف وكتابة السبب.' });
      } else {
        setCbState(data.circuitBreaker);
        setResetReason('');
        setResetConfirmed(false);
        setRulesMsg({ type: 'ok', text: data.messageAr });
      }
    } catch {
      setRulesMsg({ type: 'err', text: 'تعذر الاتصال بالخادم لاستئناف التداول.' });
    } finally {
      setRulesBusy(false);
    }
  };

  // Derived Calculations
  const cleanEquity = Math.max(10, equity || 10000);
  const riskDollarsPerTrade = (cleanEquity * selectedRiskPct) / 100;
  const maxNotionalCapUsdt = cleanEquity * effectiveLeverageSetting;
  const marginRequirementPct = effectiveLeverageSetting > 0 ? (100 / effectiveLeverageSetting).toFixed(1) : '100.0';

  // v4 ATR Volatility-Targeted Sizing + Correlation Exposure Cap (> 0.80)
  const atrSizing = useMemo(() => {
    const p = Math.max(0.0001, currentPrice || 100);
    const slPrice = p * (1 - simulatedSlDistancePct / 100);
    return calculateAtrVolatilitySizedPosition({
      equity: cleanEquity,
      baseRiskPct: selectedRiskPct,
      entryPrice: p,
      stopLossPrice: slPrice,
      atrPct: Math.max(0.1, atrPct || 2.5),
      targetAtrPct: 2.5,
      maxLeverage: effectiveLeverageSetting,
      regimeRiskMultiplier,
    });
  }, [cleanEquity, selectedRiskPct, currentPrice, simulatedSlDistancePct, atrPct, effectiveLeverageSetting, regimeRiskMultiplier]);

  const correlationEval = useMemo(() => {
    const activeList: OpenRiskPosition[] =
      openPositions && openPositions.length > 0
        ? openPositions
        : [
            { symbol: 'BTC', riskPct: 1.0 },
            { symbol: 'ETH', riskPct: 1.0 },
          ];
    return evaluateCorrelationExposureCap({
      openPositions: activeList,
      candidateSymbol: currentSymbol,
      candidateRiskPct: selectedRiskPct * Math.max(0.5, regimeRiskMultiplier),
      maxClusterRiskPct: DEFAULT_MAX_CLUSTER_RISK_PCT,
      returnSeries: correlationSeries,
    });
  }, [openPositions, currentSymbol, selectedRiskPct, regimeRiskMultiplier, correlationSeries]);

  // Live Position Sizing Simulation for current coin
  const simulation = useMemo(() => {
    const p = Math.max(0.0001, currentPrice || 100);
    const slDistUsdt = p * (simulatedSlDistancePct / 100);
    let targetUnits = slDistUsdt > 0 ? riskDollarsPerTrade / slDistUsdt : 0;
    let notional = targetUnits * p;
    let isCapped = false;

    if (notional > maxNotionalCapUsdt) {
      targetUnits = maxNotionalCapUsdt / p;
      notional = maxNotionalCapUsdt;
      isCapped = true;
    }

    const actualRiskUsdt = targetUnits * slDistUsdt;
    const effectiveLeverage = cleanEquity > 0 ? Number((notional / cleanEquity).toFixed(2)) : 1;
    const requiredMarginUsdt = notional / effectiveLeverageSetting;

    return {
      units: Number(targetUnits.toFixed(4)),
      notionalUsdt: Number(notional.toFixed(2)),
      actualRiskUsdt: Number(actualRiskUsdt.toFixed(2)),
      effectiveLeverage,
      requiredMarginUsdt: Number(requiredMarginUsdt.toFixed(2)),
      isCapped,
    };
  }, [currentPrice, simulatedSlDistancePct, riskDollarsPerTrade, maxNotionalCapUsdt, cleanEquity, effectiveLeverageSetting]);

  const handleSave = () => {
    onSaveRiskSettings(selectedRiskPct, spotOnlyMode ? 1 : selectedLeverage);
    setSaveToast(true);
    setTimeout(() => setSaveToast(false), 3000);
  };

  const handleResetToDefaults = () => {
    setSelectedRiskPct(1.0);
    setSelectedLeverage(spotOnlyMode ? 1 : 3);
    onSaveRiskSettings(1.0, spotOnlyMode ? 1 : 3);
    setSaveToast(true);
    setTimeout(() => setSaveToast(false), 3000);
  };

  return (
    <div
      className={`rounded-2xl bg-slate-900 border border-slate-800 transition-all text-slate-100 ${
        isCompact ? 'p-4' : 'p-4 sm:p-5'
      }`}
      dir="rtl"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between pb-3.5 mb-4 border-b border-slate-800/80 gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-sky-500/10 border border-sky-500/30 flex items-center justify-center text-sky-400">
            <SlidersHorizontal className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm sm:text-base font-bold text-slate-100">
                لوحة تحكم إدارة المخاطر الآلية (AutoRiskManager)
              </h3>
              <span className="text-[11px] px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/30 font-medium">
                حماية حتمية 100%
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              تحديد نسبة المخاطرة وسقف الرافعة المالية لحساب كمية كل صفقة وحماية رأس المال الافتراضي
            </p>
          </div>
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-xs text-slate-400 hover:text-slate-200 transition-colors px-2 py-1"
          >
            إغلاق
          </button>
        )}
      </div>

      {/* Main Grid: Risk % (Left) & Leverage (Right) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* SECTION 1: نسبة المخاطرة المئوية لكل صفقة */}
        <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                <Percent className="w-3.5 h-3.5 text-sky-400" />
                <span>نسبة المخاطرة لكل صفقة (Risk % Per Trade)</span>
              </label>
              <span className="text-sm font-mono tabular-nums font-bold text-sky-400">
                {selectedRiskPct.toFixed(1)}%
              </span>
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed mb-3">
              أقصى خسارة مالية مسموح بها إذا ضربت الصفقة وقف الخسارة قبل جني الربح.
            </p>

            {/* Range Slider & Manual Input */}
            <div className="space-y-2 mb-3">
              <input
                type="range"
                min="0.1"
                max="5.0"
                step="0.1"
                value={selectedRiskPct}
                onChange={(e) => setSelectedRiskPct(parseFloat(e.target.value) || 1.0)}
                className="w-full accent-sky-500 bg-slate-800 h-1.5 rounded-lg cursor-pointer"
              />
              <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                <span>0.1% (أدنى مخاطرة)</span>
                <span>2.5%</span>
                <span>5.0% (أقصى مخاطرة)</span>
              </div>
            </div>

            {/* Presets Buttons */}
            <div className="flex flex-wrap items-center gap-1.5">
              {RISK_PRESETS.map((preset) => {
                const isActive = Math.abs(selectedRiskPct - preset.value) < 0.05;
                return (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => setSelectedRiskPct(preset.value)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-sky-500 text-slate-950 font-bold shadow-sm'
                        : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Real-time Calculation Badge */}
          <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs font-mono tabular-nums">
            <span className="text-slate-400 font-sans">المخاطرة النقدية بالصفقة:</span>
            <span className="font-bold text-slate-100">
              ${riskDollarsPerTrade.toFixed(2)} USDT{' '}
              <span className="text-[10px] text-slate-500 font-normal">
                (من رصيد ${cleanEquity.toLocaleString()})
              </span>
            </span>
          </div>
        </div>

        {/* SECTION 2: حجم الرافعة المالية الأقصى المسموح به */}
        <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                <Gauge className="w-3.5 h-3.5 text-emerald-400" />
                <span>الرافعة المالية القصوى (Max Leverage Allowed)</span>
              </label>
              <span className="text-sm font-mono tabular-nums font-bold text-emerald-400">
                {effectiveLeverageSetting}x {spotOnlyMode ? '(مقفلة — Spot Only)' : ''}
              </span>
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed mb-3">
              {spotOnlyMode
                ? 'وضع السبوت فقط نشط: الرافعة مقفلة تلقائياً عند 1x مع منع البيع على المكشوف (Short) والتصفية ورسوم التمويل.'
                : 'السقف الإجمالي لحجم المركز بالنسبة لرأس المال الافتراضي (سقف القيمة التعاقدية).'}
            </p>

            {/* Range Slider & Manual Input */}
            <div className="space-y-2 mb-3">
              <input
                type="range"
                min="1"
                max="20"
                step="1"
                disabled={spotOnlyMode}
                value={effectiveLeverageSetting}
                onChange={(e) => setSelectedLeverage(spotOnlyMode ? 1 : parseInt(e.target.value) || 1)}
                className="w-full accent-emerald-500 bg-slate-800 h-1.5 rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              />
              <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                <span>1x (Spot)</span>
                <span>5x (معتدل)</span>
                <span>10x</span>
                <span>20x (Futures)</span>
              </div>
            </div>

            {/* Presets Buttons */}
            <div className="flex flex-wrap items-center gap-1.5">
              {LEVERAGE_PRESETS.map((preset) => {
                const isActive = effectiveLeverageSetting === preset.value;
                const locked = spotOnlyMode && preset.value > 1;
                return (
                  <button
                    key={preset.value}
                    type="button"
                    disabled={locked}
                    onClick={() => setSelectedLeverage(spotOnlyMode ? 1 : preset.value)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-emerald-500 text-slate-950 font-bold shadow-sm'
                        : locked
                        ? 'bg-slate-900/40 text-slate-600 border border-slate-800 cursor-not-allowed'
                        : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800 cursor-pointer'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Real-time Calculation Badge */}
          <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs font-mono tabular-nums">
            <span className="text-slate-400 font-sans">سقف قيمة الصفقة (Notional Cap):</span>
            <span className="font-bold text-slate-100">
              ${maxNotionalCapUsdt.toLocaleString()} USDT{' '}
              <span className="text-[10px] text-slate-500 font-normal">
                (هامش مطلوب: {marginRequirementPct}%)
              </span>
            </span>
          </div>
        </div>
      </div>

      {/* Warning Notice if Leverage > 10x */}
      {selectedLeverage > 10 && (
        <div className="mt-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            <strong>تنبيه الرافعة العالية ({selectedLeverage}x):</strong> التداول برافعة تزيد عن 10x يجعل مسافة التصفية قريبة جداً ويزيد مخاطر الانزلاق السعري عند تذبذب السوق.
          </span>
        </div>
      )}

      {/* SECTION 3: Live Position Sizing Preview for Current Coin */}
      <div className="mt-4 p-3.5 rounded-xl bg-slate-950/90 border border-slate-800 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Calculator className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-bold text-slate-200">
              معاينة حساب الحجم والرافعة اللحظية لـ {currentSymbol} بسعر ${formatAdaptivePrice(currentPrice)}
            </span>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-400 text-[11px]">بُعد الوقف الافتراضي:</span>
            {[1.5, 2.5, 4.0].map((slPct) => (
              <button
                key={slPct}
                type="button"
                onClick={() => setSimulatedSlDistancePct(slPct)}
                className={`px-2 py-0.5 rounded text-[11px] font-mono tabular-nums transition-colors cursor-pointer ${
                  simulatedSlDistancePct === slPct
                    ? 'bg-slate-700 text-slate-100 font-bold'
                    : 'bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800'
                }`}
              >
                {slPct}%
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono tabular-nums text-xs">
          <div className="p-2 rounded-lg bg-slate-900/80 border border-slate-800/80">
            <span className="text-[10px] text-slate-400 font-sans block">حجم العقد المحسوب:</span>
            <span className="font-bold text-slate-100 text-sm">{simulation.units} {currentSymbol}</span>
          </div>

          <div className="p-2 rounded-lg bg-slate-900/80 border border-slate-800/80">
            <span className="text-[10px] text-slate-400 font-sans block">القيمة الإجمالية (Notional):</span>
            <span className="font-bold text-slate-100 text-sm">${simulation.notionalUsdt.toLocaleString()}</span>
          </div>

          <div className="p-2 rounded-lg bg-slate-900/80 border border-slate-800/80">
            <span className="text-[10px] text-slate-400 font-sans block">الرافعة الفعلية للصفقة:</span>
            <span className="font-bold text-emerald-400 text-sm">
              {simulation.effectiveLeverage}x{' '}
              <span className="text-[10px] text-slate-400 font-normal">/ {selectedLeverage}x سقف</span>
            </span>
          </div>

          <div className="p-2 rounded-lg bg-slate-900/80 border border-slate-800/80">
            <span className="text-[10px] text-slate-400 font-sans block">الهامش المحجوز المطلوب:</span>
            <span className="font-bold text-sky-400 text-sm">${simulation.requiredMarginUsdt.toLocaleString()}</span>
          </div>
        </div>

        {simulation.isCapped && (
          <div className="text-[11px] text-amber-400 flex items-center gap-1.5 pt-1">
            <Info className="w-3.5 h-3.5 shrink-0" />
            <span>
              تم تقليص حجم الصفقة تلقائياً للالتزام بالرافعة المالية القصوى ({effectiveLeverageSetting}x) لحماية المحفظة.
            </span>
          </div>
        )}
      </div>

      {/* SECTION 4: v4 مخاطر الارتباط الفعلي للمحفظة وتقليص الحجم بالتقلب (ATR Sizing + Correlation Cap > 0.80) */}
      <div
        data-testid="portfolio-correlation-risk-panel"
        className="mt-4 p-3.5 rounded-xl bg-slate-950/90 border border-slate-800 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-sky-400" />
            <span className="text-xs font-bold text-slate-100">
              مخاطر الارتباط الفعلي للمحفظة والتحجيم بالتقلب (ATR + Correlation Cap)
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span
              data-testid="correlation-source-badge"
              className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                correlationSource === 'live' && correlationSeries && Object.keys(correlationSeries).length >= 2
                  ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
              }`}
            >
              {correlationSource === 'live' && correlationSeries && Object.keys(correlationSeries).length >= 2
                ? '🟢 Live Pearson (60 شمعة)'
                : '🟡 Empirical Fallback'}
            </span>
            <span
              className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${
                correlationEval.allowed
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
              }`}
            >
              {correlationEval.allowed ? 'ضمن سقف المجموعة (≤ 3%)' : 'تم حجب تكديس المخاطر'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-lg bg-slate-900/80 border border-slate-800 space-y-1.5">
            <div className="font-bold text-slate-200">تحجيم الصفقة حسب التقلب (ATR% Targeting)</div>
            <div className="font-mono tabular-nums flex flex-wrap gap-3 text-[11px] text-slate-300">
              <span>ATR% الحالي: <strong className="text-amber-300">{atrSizing.atrPct}%</strong></span>
              <span>معامل التحجيم: <strong className="text-sky-300">{(atrSizing.volatilityScaleFactor * 100).toFixed(0)}%</strong></span>
              <span>القيمة الموزّنة: <strong className="text-emerald-300">${atrSizing.notionalUsdt.toLocaleString()}</strong></span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">{atrSizing.noteAr}</p>
          </div>

          <div className="p-3 rounded-lg bg-slate-900/80 border border-slate-800 space-y-1.5">
            <div className="font-bold text-slate-200 flex items-center justify-between">
              <span>سقف الارتباط (&gt; {correlationEval.threshold.toFixed(2)})</span>
              <span className="font-mono text-[11px] tabular-nums text-slate-300">
                {correlationEval.clusterRiskAfterPct}% / {correlationEval.maxClusterRiskPct}%
              </span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">{correlationEval.reasonAr}</p>
            <div className="flex flex-wrap gap-1.5 pt-1 font-mono text-[10px]">
              {correlationEval.pairs.map((pair) => (
                <span
                  key={`${pair.symbolA}_${pair.symbolB}`}
                  className={`px-2 py-0.5 rounded border ${
                    pair.isHighRiskCluster
                      ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                      : 'bg-slate-800 border-slate-700 text-slate-300'
                  }`}
                >
                  {pair.symbolA}/{pair.symbolB}: {pair.correlation.toFixed(2)}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 5: v6 طبقات القواعد الثلاث وإعدادات القاطع الصارم (SQLite) */}
      <div
        data-testid="three-trader-settings-panel"
        className="mt-4 p-3.5 rounded-xl bg-slate-950/90 border border-indigo-500/35 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-indigo-400" />
            <span className="text-xs font-bold text-slate-100">
              إعدادات طبقات القواعد الثلاث والقاطع الصارم (محفوظة في SQLite)
            </span>
          </div>
          <span
            className={`px-2 py-0.5 rounded-md border text-[10px] font-bold font-mono ${
              cbState?.isPaused
                ? 'bg-rose-500/20 border-rose-500/50 text-rose-200'
                : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
            }`}
          >
            {cbState?.status || 'ACTIVE'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400">حد فلتر سايمونز (0–100)</span>
            <input
              type="number"
              min={10}
              max={95}
              value={rulesCfg.simonsMinConfidenceScore}
              onChange={(e) =>
                setRulesCfg((prev) => ({
                  ...prev,
                  simonsMinConfidenceScore: Math.max(10, Math.min(95, Number(e.target.value) || 65)),
                }))
              }
              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-slate-100 font-mono text-xs"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400">سقف الخسارة اليومي (%)</span>
            <input
              type="number"
              min={0.5}
              max={5.0}
              step={0.5}
              value={rulesCfg.dailyLossCapPct}
              onChange={(e) =>
                setRulesCfg((prev) => ({
                  ...prev,
                  dailyLossCapPct: Math.max(0.5, Math.min(5.0, Number(e.target.value) || 2.0)),
                }))
              }
              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-slate-100 font-mono text-xs"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-[11px] text-slate-400">سقف الخسارة الأسبوعي (%)</span>
            <input
              type="number"
              min={1.0}
              max={10.0}
              step={0.5}
              value={rulesCfg.weeklyLossCapPct}
              onChange={(e) =>
                setRulesCfg((prev) => ({
                  ...prev,
                  weeklyLossCapPct: Math.max(1.0, Math.min(10.0, Number(e.target.value) || 5.0)),
                }))
              }
              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-slate-100 font-mono text-xs"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="font-mono tabular-nums text-slate-400">
            يومي: {(cbState?.dailyPnlPct ?? 0).toFixed(2)}% · أسبوعي: {(cbState?.weeklyPnlPct ?? 0).toFixed(2)}% · UTC: {cbState?.utcDayKey || '—'}
          </span>
          <button
            type="button"
            disabled={rulesBusy}
            onClick={handleSaveRulesConfig}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
          >
            حفظ عتبات القواعد الثلاث
          </button>
        </div>

        {cbState?.isPaused && (
          <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-500/45 space-y-2 text-xs">
            <p className="text-rose-200 font-semibold leading-relaxed">
              {cbState.pausedReasonAr}
            </p>
            <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
              <input
                type="text"
                placeholder="سبب الاستئناف اليدوي (يُوثَّق في SQLite)..."
                value={resetReason}
                onChange={(e) => setResetReason(e.target.value)}
                className="flex-1 rounded-lg bg-slate-950 border border-rose-500/40 px-2.5 py-1.5 text-slate-100 text-xs"
              />
              <label className="flex items-center gap-1.5 text-[11px] text-rose-200 whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={resetConfirmed}
                  onChange={(e) => setResetConfirmed(e.target.checked)}
                />
                <span>تأكيد صريح</span>
              </label>
              <button
                type="button"
                disabled={rulesBusy || !resetConfirmed || resetReason.trim().length < 5}
                onClick={handleManualResetPause}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs cursor-pointer disabled:opacity-40"
              >
                استئناف يدوي
              </button>
            </div>
          </div>
        )}

        {rulesMsg && (
          <div
            className={`text-[11px] font-semibold ${
              rulesMsg.type === 'ok' ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {rulesMsg.text}
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="mt-4 pt-3.5 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleSave}
            className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs flex items-center gap-1.5 transition-colors shadow-md shadow-sky-600/20 cursor-pointer"
          >
            <Check className="w-4 h-4" />
            <span>حفظ وتطبيق إعدادات المخاطر والرافعة</span>
          </button>

          <button
            type="button"
            onClick={handleResetToDefaults}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
            <span>استعادة الإعدادات الموصى بها (1% · 3x)</span>
          </button>
        </div>

        {saveToast && (
          <span className="text-xs text-emerald-400 flex items-center gap-1 font-semibold animate-in fade-in">
            <Check className="w-4 h-4" /> تم حفظ معايير المخاطر والرافعة بنجاح!
          </span>
        )}

        <span className="text-[11px] text-slate-400 font-mono">
          🔒 تُطبّق المعايير فورياً على كافة صفقات البوت الآلي الورقي
        </span>
      </div>
    </div>
  );
};
