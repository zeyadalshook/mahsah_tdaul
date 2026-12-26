import React, { useState, useMemo } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  SlidersHorizontal,
  TrendingUp,
  Target,
  Check,
  RotateCcw,
} from 'lucide-react';
import { AutoTraderState } from '../../lib/brain/autoTrader';
import { BrainAutopilotSettings } from '../../lib/brain/brainStorage';
import { MasterConfluenceResult } from '../../utils/masterConfluenceEngine';
import { formatAdaptivePrice } from '../../lib/brain/decisionEngine';

interface ConfluenceGateOrdersTabProps {
  traderState: AutoTraderState;
  confluenceResult: MasterConfluenceResult;
  currentSymbol: string;
  currentPrice: number;
  onUpdateSettings: (partial: Partial<BrainAutopilotSettings>) => void;
}

export const ConfluenceGateOrdersTab: React.FC<ConfluenceGateOrdersTabProps> = ({
  traderState,
  confluenceResult,
  currentSymbol,
  currentPrice,
  onUpdateSettings,
}) => {
  const s = traderState.settings;
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const flashNotice = (msg: string) => {
    setSavedNotice(msg);
    setTimeout(() => {
      setSavedNotice((prev) => (prev === msg ? null : prev));
    }, 3000);
  };

  // Auto-balancing 3-tier TP splits so tp1 + tp2 + tp3 always equals 100%
  const handleTierSplitChange = (tier: 'tp1' | 'tp2', rawVal: number) => {
    const val = Math.max(10, Math.min(75, Math.round(rawVal)));
    if (tier === 'tp1') {
      const remaining = 100 - val;
      const nextTp2 = Math.min(Math.max(10, s.tp2ClosePct || 35), remaining - 10);
      const nextTp3 = Math.max(10, 100 - val - nextTp2);
      onUpdateSettings({
        tp1ClosePct: val,
        tp2ClosePct: nextTp2,
        tp3ClosePct: nextTp3,
      });
    } else {
      const tp1 = s.tp1ClosePct || 40;
      const maxTp2 = Math.max(10, 100 - tp1 - 10);
      const nextTp2 = Math.min(val, maxTp2);
      const nextTp3 = Math.max(10, 100 - tp1 - nextTp2);
      onUpdateSettings({
        tp2ClosePct: nextTp2,
        tp3ClosePct: nextTp3,
      });
    }
    flashNotice('تم تحديث توزيع الأهداف المجزأة تلقائياً (المجموع 100%).');
  };

  // Live Gate Diagnostic against current Master Confluence score
  const hasCriticalConflict = confluenceResult.conflictAlerts.some(
    (c) => c.severity === 'CRITICAL'
  );
  const longGateAllowed =
    !s.confluenceGateEnabled ||
    (confluenceResult.netConfluenceScore >= (s.minConfluenceLongScore ?? 15) &&
      !(s.vetoOnLeverageConflict && hasCriticalConflict));
  const shortGateAllowed =
    !s.confluenceGateEnabled ||
    confluenceResult.netConfluenceScore <= (s.maxConfluenceShortScore ?? -15);

  // Live Price-Level Preview for Smart Orders on current coin
  const smartPreview = useMemo(() => {
    const p = Math.max(0.0001, currentPrice || 100);
    const slDist = p * 0.025; // Illustrative 2.5% stop distance (1R)
    const sl = p - slDist;
    const breakevenTrigger = p + slDist * (s.moveSlToBreakevenAtR || 1.0);
    const trailingActivate = p + slDist * (s.trailingActivationR || 1.0);
    const trailingStopAtTrigger = trailingActivate * (1 - (s.trailingCallbackPct || 1.2) / 100);
    const tp1 = p + slDist * 1.5;
    const tp2 = p + slDist * 2.5;
    const tp3 = p + slDist * (s.tp3RMultiple || 3.5);
    return { sl, breakevenTrigger, trailingActivate, trailingStopAtTrigger, tp1, tp2, tp3 };
  }, [currentPrice, s.moveSlToBreakevenAtR, s.trailingActivationR, s.trailingCallbackPct, s.tp3RMultiple]);

  const handleResetSmartDefaults = () => {
    onUpdateSettings({
      confluenceGateEnabled: true,
      minConfluenceLongScore: 15,
      maxConfluenceShortScore: -15,
      vetoOnLeverageConflict: true,
      trailingStopEnabled: true,
      trailingActivationR: 1.0,
      trailingCallbackPct: 1.2,
      multiTierTpEnabled: true,
      tp1ClosePct: 40,
      tp2ClosePct: 35,
      tp3ClosePct: 25,
      tp3RMultiple: 3.5,
    });
    flashNotice('تمت استعادة الإعدادات القياسية الموصى بها لبوابة التوافق والأوامر الذكية.');
  };

  return (
    <div className="space-y-5" dir="rtl">
      {/* Top Status Strip (Zero-Pill, clean inline metadata) */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
          <span className="font-bold text-slate-100">الحالة اللحظية لبوابة التوافق:</span>
          <span className="font-mono tabular-nums text-sky-400 font-bold">
            {confluenceResult.netConfluenceScore >= 0 ? '+' : ''}
            {confluenceResult.netConfluenceScore.toFixed(1)} نقطة
          </span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className={longGateAllowed ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
            الشراء الآلي: {longGateAllowed ? 'مسموح' : 'محجوب بالبوابة'}
          </span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className={shortGateAllowed ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
            البيع الآلي: {shortGateAllowed ? 'مسموح' : 'محجوب بالبوابة'}
          </span>
        </div>

        <div className="flex items-center gap-3">
          {savedNotice && (
            <span className="text-xs text-emerald-400 flex items-center gap-1 font-medium">
              <Check className="w-3.5 h-3.5" />
              <span>{savedNotice}</span>
            </span>
          )}
          <button
            type="button"
            onClick={handleResetSmartDefaults}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
            <span>استعادة الافتراضي</span>
          </button>
        </div>
      </div>

      {/* Main 2-Column Configuration Split */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Column 1: Master Confluence Entry Gate */}
        <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                {s.confluenceGateEnabled ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                )}
                <span>بوابة دخول التوافق الشامل (Confluence Gate)</span>
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                تمنع البوت الآلي من فتح صفقات عكس اتجاه السيولة المؤسسية والـ On-Chain أو أثناء تضخم الرافعة المالية.
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                onUpdateSettings({ confluenceGateEnabled: !s.confluenceGateEnabled });
                flashNotice(!s.confluenceGateEnabled ? 'تم تفعيل بوابة التوافق الشامل كفلتر دخول.' : 'تم تعطيل بوابة التوافق الشامل.');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                s.confluenceGateEnabled
                  ? 'bg-emerald-600/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-600/30'
                  : 'bg-slate-800 text-slate-400 border-slate-700 hover:text-slate-200'
              }`}
            >
              {s.confluenceGateEnabled ? 'مفعّلة' : 'معطّلة'}
            </button>
          </div>

          <div className={`space-y-4 transition-opacity ${s.confluenceGateEnabled ? 'opacity-100' : 'opacity-50'}`}>
            {/* Min Long Score Slider */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="min-long-score" className="text-slate-300 font-medium">
                  الحد الأدنى لنقاط التوافق لصفقات الشراء (Long)
                </label>
                <span className="font-mono tabular-nums font-bold text-emerald-400">
                  ≥ +{s.minConfluenceLongScore ?? 15} نقطة
                </span>
              </div>
              <input
                id="min-long-score"
                type="range"
                min={-10}
                max={60}
                step={5}
                value={s.minConfluenceLongScore ?? 15}
                onChange={(e) => {
                  onUpdateSettings({ minConfluenceLongScore: Number(e.target.value) });
                  flashNotice('تم حفظ عتبة الدخول للشراء.');
                }}
                className="w-full accent-emerald-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
              />
              <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500">
                <span>-10 (مرن)</span>
                <span>+15 (متوازن)</span>
                <span>+40 (شراء قوي فقط)</span>
                <span>+60 (صارم)</span>
              </div>
            </div>

            {/* Max Short Score Slider */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="max-short-score" className="text-slate-300 font-medium">
                  الحد الأقصى لنقاط التوافق لصفقات البيع (Short)
                </label>
                <span className="font-mono tabular-nums font-bold text-rose-400">
                  ≤ {s.maxConfluenceShortScore ?? -15} نقطة
                </span>
              </div>
              <input
                id="max-short-score"
                type="range"
                min={-60}
                max={10}
                step={5}
                value={s.maxConfluenceShortScore ?? -15}
                onChange={(e) => {
                  onUpdateSettings({ maxConfluenceShortScore: Number(e.target.value) });
                  flashNotice('تم حفظ عتبة الدخول للبيع.');
                }}
                className="w-full accent-rose-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
              />
              <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500">
                <span>-60 (صارم)</span>
                <span>-40 (بيع قوي)</span>
                <span>-15 (متوازن)</span>
                <span>+10 (مرن)</span>
              </div>
            </div>

            {/* Critical Leverage Veto Toggle */}
            <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-slate-200">
                  فيتو تلقائي عند تضارب الرافعة المالية (Leverage Veto)
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  يحجب الشراء الآلي فوراً عند ظهور تحذير «صعود مدفوع بالرافعة المالية — خطر تصفية».
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onUpdateSettings({ vetoOnLeverageConflict: !s.vetoOnLeverageConflict });
                  flashNotice('تم تحديث قاعدة فيتو تضارب الرافعة.');
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  s.vetoOnLeverageConflict
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {s.vetoOnLeverageConflict ? 'حماية مفعّلة' : 'غير مفعّل'}
              </button>
            </div>
          </div>
        </div>

        {/* Column 2: Smart Orders (Trailing Stop + 3-Tier Partial TP) */}
        <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-sky-400 shrink-0" />
                <span>الأوامر الذكية (الوقف المتحرك + جني الأرباح المجزأ)</span>
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                تتحرك أوامر الحماية تلقائياً في اتجاه الربح فقط مع تقسيم الجني على 3 أهداف متتالية.
              </p>
            </div>
          </div>

          {/* Trailing Stop Section */}
          <div className="space-y-3 pb-3 border-b border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
                <TrendingUp className="w-3.5 h-3.5 text-sky-400" />
                <span>الوقف المتحرك الديناميكي (Trailing Stop-Loss)</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  onUpdateSettings({ trailingStopEnabled: !s.trailingStopEnabled });
                  flashNotice(!s.trailingStopEnabled ? 'تم تفعيل الوقف المتحرك.' : 'تم إيقاف الوقف المتحرك.');
                }}
                className={`px-3 py-1 rounded-lg text-xs font-bold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  s.trailingStopEnabled
                    ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {s.trailingStopEnabled ? 'نشط' : 'متوقف'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">بدء التتبع عند ربح:</span>
                  <span className="font-mono tabular-nums font-bold text-sky-300">
                    +{(s.trailingActivationR ?? 1.0).toFixed(1)}R
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2.5}
                  step={0.1}
                  value={s.trailingActivationR ?? 1.0}
                  onChange={(e) => onUpdateSettings({ trailingActivationR: Number(e.target.value) })}
                  className="w-full accent-sky-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">مسافة التتبع خلف القمة:</span>
                  <span className="font-mono tabular-nums font-bold text-sky-300">
                    {(s.trailingCallbackPct ?? 1.2).toFixed(1)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={4.0}
                  step={0.2}
                  value={s.trailingCallbackPct ?? 1.2}
                  onChange={(e) => onUpdateSettings({ trailingCallbackPct: Number(e.target.value) })}
                  className="w-full accent-sky-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                />
              </div>
            </div>
          </div>

          {/* 3-Tier Partial Take Profit */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
                <Target className="w-3.5 h-3.5 text-emerald-400" />
                <span>جني الأرباح المجزأ ثلاثي المراحل (TP1 / TP2 / TP3)</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  onUpdateSettings({ multiTierTpEnabled: !s.multiTierTpEnabled });
                  flashNotice(!s.multiTierTpEnabled ? 'تم تفعيل جني الأرباح الثلاثي TP1/TP2/TP3.' : 'تم التحويل إلى هدفين تقليديين TP1/TP2.');
                }}
                className={`px-3 py-1 rounded-lg text-xs font-bold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  s.multiTierTpEnabled
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {s.multiTierTpEnabled ? '3 أهداف (مجزأ)' : 'هدفان (50/50)'}
              </button>
            </div>

            {s.multiTierTpEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-400">نسبة TP1 (1.5R)</span>
                    <span className="font-mono tabular-nums font-bold text-emerald-400">{s.tp1ClosePct ?? 40}%</span>
                  </div>
                  <input
                    type="range"
                    min={15}
                    max={70}
                    step={5}
                    value={s.tp1ClosePct ?? 40}
                    onChange={(e) => handleTierSplitChange('tp1', Number(e.target.value))}
                    className="w-full accent-emerald-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-400">نسبة TP2 (2.5R)</span>
                    <span className="font-mono tabular-nums font-bold text-emerald-300">{s.tp2ClosePct ?? 35}%</span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={65}
                    step={5}
                    value={s.tp2ClosePct ?? 35}
                    onChange={(e) => handleTierSplitChange('tp2', Number(e.target.value))}
                    className="w-full accent-emerald-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-400">المتبقي TP3 ({(s.tp3RMultiple ?? 3.5).toFixed(1)}R)</span>
                    <span className="font-mono tabular-nums font-bold text-sky-300">{s.tp3ClosePct ?? 25}%</span>
                  </div>
                  <input
                    type="range"
                    min={3.0}
                    max={6.0}
                    step={0.5}
                    value={s.tp3RMultiple ?? 3.5}
                    onChange={(e) => onUpdateSettings({ tp3RMultiple: Number(e.target.value) })}
                    className="w-full accent-sky-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Live Execution Ladder Preview for Active Coin */}
      <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800/80 text-xs">
          <span className="font-bold text-slate-200">
            معاينة سلم التنفيذ الذكي لعملة {currentSymbol}/USDT (صفقة شراء افتراضية بسعر ${formatAdaptivePrice(currentPrice)})
          </span>
          <span className="text-slate-400 font-mono tabular-nums">
            مسافة الوقف المرجعية: 2.5% (1R)
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 font-mono tabular-nums text-xs">
          <div className="space-y-0.5">
            <div className="text-[11px] font-sans text-slate-400">وقف الخسارة الابتدائي</div>
            <div className="text-sm font-bold text-rose-400">${formatAdaptivePrice(smartPreview.sl)}</div>
            <div className="text-[10px] font-sans text-slate-500">-1.0R حماية</div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] font-sans text-slate-400">تأمين التعادل (+{s.moveSlToBreakevenAtR}R)</div>
            <div className="text-sm font-bold text-sky-300">${formatAdaptivePrice(smartPreview.breakevenTrigger)}</div>
            <div className="text-[10px] font-sans text-slate-500">نقل SL للدخول</div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] font-sans text-slate-400">تفعيل الوقف المتحرك</div>
            <div className="text-sm font-bold text-sky-400">${formatAdaptivePrice(smartPreview.trailingActivate)}</div>
            <div className="text-[10px] font-sans text-slate-500">
              SL مبدئي ${formatAdaptivePrice(smartPreview.trailingStopAtTrigger)}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] font-sans text-slate-400">TP1 ({s.multiTierTpEnabled ? `${s.tp1ClosePct ?? 40}%` : '50%'})</div>
            <div className="text-sm font-bold text-emerald-400">${formatAdaptivePrice(smartPreview.tp1)}</div>
            <div className="text-[10px] font-sans text-slate-500">+1.5R جني أول</div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] font-sans text-slate-400">TP2 ({s.multiTierTpEnabled ? `${s.tp2ClosePct ?? 35}%` : '50%'})</div>
            <div className="text-sm font-bold text-emerald-300">${formatAdaptivePrice(smartPreview.tp2)}</div>
            <div className="text-[10px] font-sans text-slate-500">+2.5R جني ثانٍ</div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] font-sans text-slate-400">TP3 ({s.multiTierTpEnabled ? `${s.tp3ClosePct ?? 25}%` : 'معطّل'})</div>
            <div className="text-sm font-bold text-emerald-200">${formatAdaptivePrice(smartPreview.tp3)}</div>
            <div className="text-[10px] font-sans text-slate-500">+{(s.tp3RMultiple ?? 3.5).toFixed(1)}R موجة ممتدة</div>
          </div>
        </div>
      </div>
    </div>
  );
};
