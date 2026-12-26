import React, { useState } from 'react';
import {
  Gauge,
  RefreshCw,
  AlertTriangle,
  ShieldAlert,
  Sliders,
  Upload,
  Check,
  Copy,
  Layers,
  TrendingUp,
  TrendingDown,
  Webhook,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  MasterConfluenceResult,
  MarketMetrics,
  parseConfluencePayload,
  buildSampleConfluenceJson,
} from '../utils/masterConfluenceEngine';
import { SparklineChart } from './common/SparklineChart';

interface MasterConfluencePanelProps {
  result: MasterConfluenceResult;
  isLoading: boolean;
  isCustomOverride: boolean;
  onRefreshLive: () => void;
  onUpdateMetrics: (nextMetrics: MarketMetrics, sourceLabelAr: string) => void;
  onResetToLive: () => void;
}

export const MasterConfluencePanel: React.FC<MasterConfluencePanelProps> = ({
  result,
  isLoading,
  isCustomOverride,
  onRefreshLive,
  onUpdateMetrics,
  onResetToLive,
}) => {
  const [showAllIndicators, setShowAllIndicators] = useState<boolean>(true);
  const [showDataConnector, setShowDataConnector] = useState<boolean>(false);
  const [showManualInputs, setShowManualInputs] = useState<boolean>(false);
  const [payloadInput, setPayloadInput] = useState<string>('');
  const [connectorFeedback, setConnectorFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [copiedWebhookSnippet, setCopiedWebhookSnippet] = useState<boolean>(false);

  const isBull = result.buyPowerPct >= 60;
  const isStrongBull = result.buyPowerPct >= 75;
  const isBear = result.buyPowerPct <= 40;
  const isStrongBear = result.buyPowerPct <= 25;

  const decisionBadgeClass = isStrongBull
    ? 'border-emerald-400/60 bg-emerald-950/50 text-emerald-300'
    : isBull
    ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-400'
    : isStrongBear
    ? 'border-rose-400/60 bg-rose-950/50 text-rose-300'
    : isBear
    ? 'border-rose-500/40 bg-rose-950/30 text-rose-400'
    : 'border-amber-500/40 bg-amber-950/25 text-amber-300';

  const handleApplyPayload = () => {
    setConnectorFeedback(null);
    try {
      const parsed = parseConfluencePayload(payloadInput, result.metrics);
      onUpdateMetrics(parsed, 'بيانات CSV / JSON مخصصة مستوردة');
      setConnectorFeedback({
        type: 'success',
        text: 'تم استيراد المؤشرات وتحديث درجة التوافق وقوة الشراء/البيع بنجاح.',
      });
    } catch (err: any) {
      setConnectorFeedback({
        type: 'error',
        text: err?.message || 'تعذر تحليل البيانات المدخلة.',
      });
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setPayloadInput(String(reader.result || ''));
      setConnectorFeedback(null);
    };
    reader.readAsText(file);
  };

  const handleCopyWebhookCurl = () => {
    const endpoint = `${window.location.origin}/api/confluence/webhook`;
    const sample = JSON.stringify(result.metrics);
    const snippet = `curl -X POST "${endpoint}" -H "Content-Type: application/json" -d '${sample}'`;
    navigator.clipboard.writeText(snippet);
    setCopiedWebhookSnippet(true);
    setTimeout(() => setCopiedWebhookSnippet(false), 2000);
  };

  const handleMetricFieldChange = (field: keyof MarketMetrics, rawVal: string) => {
    const num = Number(rawVal);
    if (!Number.isFinite(num)) return;
    onUpdateMetrics(
      {
        ...result.metrics,
        [field]: num,
      },
      'معايرة يدوية فورية (Manual Override)'
    );
  };

  const handleSimulateLeverageConflict = () => {
    onUpdateMetrics(
      {
        ...result.metrics,
        ifp_value: 0.94,
        ifp_sma90: 1.03,
        ifp_gap_change: -0.015,
        coinbase_premium: -0.045,
        spot_cvd_trend: -0.35,
        futures_cvd_trend: 0.72,
        elr_z_score: 1.45,
        funding_rate: 0.032,
      },
      'محاكاة تعارض خطير: رافعة مالية مرتفعة ضد IFP و Coinbase'
    );
  };

  const editableFields: { key: keyof MarketMetrics; label: string; step: string }[] = [
    { key: 'ifp_value', label: 'IFP Value', step: '0.005' },
    { key: 'ifp_sma90', label: 'IFP SMA90', step: '0.005' },
    { key: 'ifp_gap_change', label: 'IFP Gap Δ', step: '0.002' },
    { key: 'whale_ratio', label: 'Whale Ratio', step: '0.01' },
    { key: 'exchange_netflow_z', label: 'Netflow Z', step: '0.1' },
    { key: 'ssr_oscillator', label: 'SSR Osc', step: '0.1' },
    { key: 'mvrv_z', label: 'MVRV Z', step: '0.1' },
    { key: 'nupl', label: 'NUPL', step: '0.02' },
    { key: 'asopr', label: 'aSOPR', step: '0.005' },
    { key: 'sth_mvrv', label: 'STH-MVRV', step: '0.01' },
    { key: 'coinbase_premium', label: 'Coinbase Prem %', step: '0.01' },
    { key: 'etf_netflow_musd', label: 'ETF Flow ($M)', step: '10' },
    { key: 'puell_multiple', label: 'Puell Mult', step: '0.05' },
    { key: 'spot_cvd_trend', label: 'Spot CVD', step: '0.05' },
    { key: 'futures_cvd_trend', label: 'Futures CVD', step: '0.05' },
    { key: 'elr_z_score', label: 'ELR Z-Score', step: '0.1' },
    { key: 'funding_rate', label: 'Funding %', step: '0.002' },
    { key: 'liq_zone_bias', label: 'Liq Bias', step: '0.1' },
  ];

  return (
    <section
      id="master-confluence-section"
      data-testid="master-confluence-panel"
      className="card-glow rounded-2xl border border-emerald-500/35 bg-[#06120c] p-4 sm:p-5 space-y-4 shadow-xl"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/90">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400 mb-1">
            <span>محرك التوافق الشامل (14 مؤشر On-Chain ومشتقات)</span>
            <span aria-hidden="true">·</span>
            <span>4 قطاعات موزونة (100%)</span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-400 font-semibold">{result.sourceLabelAr}</span>
          </div>
          <h3 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
            <Gauge className="w-5 h-5 text-emerald-400 shrink-0" />
            <span>ملخص القوة الشرائية والبيعية المؤسسي (Master Confluence Engine)</span>
          </h3>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowManualInputs((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap ${
              showManualInputs
                ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-emerald-400/50 hover:text-white'
            }`}
          >
            <Sliders className="w-3.5 h-3.5 text-emerald-400" />
            <span>معايرة المؤشرات الـ 14</span>
          </button>

          <button
            type="button"
            onClick={() => setShowDataConnector((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap ${
              showDataConnector
                ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-sky-400/50 hover:text-white'
            }`}
          >
            <Webhook className="w-3.5 h-3.5 text-sky-400" />
            <span>API / Webhook / CSV</span>
          </button>

          {isCustomOverride ? (
            <button
              type="button"
              onClick={onResetToLive}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 border border-amber-400/50 text-amber-200 hover:bg-amber-500/30 text-xs font-bold transition-colors whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>العودة للبث الحي</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onRefreshLive}
              disabled={isLoading}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 border border-emerald-500/35 text-emerald-300 hover:bg-emerald-500/15 text-xs font-bold transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>تحديث البيانات الحية</span>
            </button>
          )}
        </div>
      </div>

      {/* v2 Data Integrity: Live Data Coverage Meter & Low-Coverage Auto-Trade Warning */}
      <div
        data-testid="confluence-live-coverage-banner"
        className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs ${
          result.isLowLiveCoverage
            ? 'border-amber-500/60 bg-amber-950/30 text-amber-100'
            : 'border-emerald-500/40 bg-emerald-950/20 text-emerald-100'
        }`}
      >
        <div className="space-y-0.5">
          <div className="font-bold flex items-center gap-2">
            <span>
              {result.isLowLiveCoverage ? '🟡' : '🟢'} نسبة التغطية الحية (Live Data Coverage):{' '}
              <span className="font-mono tabular-nums text-sm">{result.liveDataCoveragePct.toFixed(1)}%</span>
            </span>
            {result.manualDataCoveragePct > 0 && (
              <span className="text-sky-300 font-mono tabular-nums">
                · يدوي {result.manualDataCoveragePct.toFixed(1)}%
              </span>
            )}
          </div>
          <p className="text-[11px] opacity-90">
            {result.isLowLiveCoverage
              ? `تحذير: التغطية الحية أقل من 50% (تم استبعاد ${result.excludedIndicatorsCount} مؤشر تقديري/غير متاح وإعادة توزيع الأوزان على البيانات الحية فقط). البوت الآلي معلّق تلقائياً لحين رفع التغطية أو التأكيد اليدوي.`
              : `تم التحقق من ${result.liveIndicatorsCount} مؤشرات حية (${result.excludedIndicatorsCount} مستبعدة تلقائياً) — الأوزان معاد توزيعها بدقة على البيانات الموثوقة فقط.`}
          </p>
        </div>

        <div className="flex items-center gap-2 font-mono tabular-nums text-[11px] shrink-0">
          <span className="px-2 py-1 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
            🟢 حي: {result.liveIndicatorsCount}
          </span>
          <span className="px-2 py-1 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-300">
            🟡 احتياطي: {result.fallbackIndicatorsCount}
          </span>
          {result.manualIndicatorsCount > 0 && (
            <span className="px-2 py-1 rounded-md bg-sky-500/15 border border-sky-500/30 text-sky-300">
              🔵 يدوي: {result.manualIndicatorsCount}
            </span>
          )}
        </div>
      </div>

      {/* Dangerous Conflict Alerts Banner */}
      {result.conflictAlerts.length > 0 && (
        <div className="space-y-2" data-testid="confluence-conflict-alerts">
          {result.conflictAlerts.map((alert) => (
            <div
              key={alert.id}
              className={`rounded-xl border-2 p-3.5 flex items-start gap-3 ${
                alert.severity === 'CRITICAL'
                  ? 'border-rose-500/70 bg-rose-950/40 text-rose-100'
                  : 'border-amber-500/60 bg-amber-950/35 text-amber-100'
              }`}
            >
              <ShieldAlert
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  alert.severity === 'CRITICAL' ? 'text-rose-400' : 'text-amber-400'
                }`}
              />
              <div className="space-y-1 text-xs">
                <div className="font-black text-sm">{alert.titleAr}</div>
                <p className="leading-relaxed opacity-90">{alert.descriptionAr}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Main Gauge & Buy Power vs Sell Power Hero */}
      <div className="rounded-2xl border border-slate-800 bg-slate-950/90 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs text-slate-400">القرار النهائي لمحرك التوافق الشامل</div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <span
                data-testid="confluence-final-decision"
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl border text-sm sm:text-base font-black ${decisionBadgeClass}`}
              >
                {isBull ? (
                  <TrendingUp className="w-4 h-4 shrink-0" />
                ) : isBear ? (
                  <TrendingDown className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>{result.finalActionText}</span>
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-300">
                صافي الدرجة المرجحة: {result.netConfluenceScore >= 0 ? '+' : ''}
                {result.netConfluenceScore} / 100
              </span>
            </div>
          </div>

          <div className="flex items-center gap-5 font-mono tabular-nums">
            <div className="text-center">
              <div className="text-[11px] text-emerald-400 font-sans font-bold">نسبة قوة الشراء (Buy Power)</div>
              <div
                data-testid="confluence-buy-power"
                className="text-2xl sm:text-3xl font-black text-emerald-400"
              >
                {result.buyPowerPct.toFixed(1)}%
              </div>
            </div>
            <div className="h-9 w-px bg-slate-800" />
            <div className="text-center">
              <div className="text-[11px] text-rose-400 font-sans font-bold">نسبة قوة البيع (Sell Power)</div>
              <div
                data-testid="confluence-sell-power"
                className="text-2xl sm:text-3xl font-black text-rose-400"
              >
                {result.sellPowerPct.toFixed(1)}%
              </div>
            </div>
          </div>
        </div>

        {/* Dual Gauge Progress Bar */}
        <div className="space-y-1.5">
          <div className="h-4 w-full rounded-full overflow-hidden bg-slate-900 border border-slate-800 flex">
            <div
              className="h-full bg-gradient-to-l from-emerald-400 to-emerald-600 transition-all duration-500"
              style={{ width: `${Math.max(2, Math.min(98, result.buyPowerPct))}%` }}
            />
            <div
              className="h-full bg-gradient-to-r from-rose-500 to-rose-700 transition-all duration-500"
              style={{ width: `${Math.max(2, Math.min(98, result.sellPowerPct))}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums">
            <span>0% بيع قوي (≤25%)</span>
            <span>تخفيف (≤40%)</span>
            <span>حياد (40–60%)</span>
            <span>شراء (≥60%)</span>
            <span>100% شراء قوي (≥75%)</span>
          </div>
        </div>

        {/* Market Driver Callout */}
        <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-slate-200">
            <Layers className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>الجهة القائدة لحركة السوق حالياً:</span>
            <span className="font-bold text-emerald-300">{result.leadingSector.driverCohortAr}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className="font-mono tabular-nums text-slate-300">
              مساهمة موزونة {result.leadingSector.weightedContribution >= 0 ? '+' : ''}
              {result.leadingSector.weightedContribution} نقطة
            </span>
          </div>
          <span className="text-[11px] text-slate-400">{result.leadingSector.interpretationAr}</span>
        </div>
      </div>

      {/* Optional Data Connector Drawer (Webhook / CSV / JSON) */}
      {showDataConnector && (
        <div className="rounded-xl border border-sky-500/35 bg-slate-950/90 p-3.5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-sky-300">
                طبقة جلب البيانات (API / Webhook / CSV & JSON Import)
              </div>
              <p className="text-slate-400 mt-0.5">
                الصق ملف JSON أو CSV لحقول <code className="text-slate-200">MarketMetrics</code> أو ادفع البيانات تلقائياً عبر نقطة Webhook في السيرفر.
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setPayloadInput(buildSampleConfluenceJson(result.metrics))}
                className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 hover:border-sky-400 text-slate-200 font-semibold"
              >
                تحميل JSON الحالي للتعديل
              </button>
              <button
                type="button"
                onClick={handleCopyWebhookCurl}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-sky-500/40 hover:bg-sky-500/15 text-sky-300 font-semibold"
              >
                {copiedWebhookSnippet ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedWebhookSnippet ? 'تم نسخ أمر Webhook' : 'نسخ Webhook API (POST)'}</span>
              </button>
              <label className="cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-500/40 text-sky-200 font-semibold">
                <Upload className="w-3.5 h-3.5" />
                <span>رفع CSV/JSON</span>
                <input
                  type="file"
                  accept=".csv,.json,.txt"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          <textarea
            rows={4}
            dir="ltr"
            value={payloadInput}
            onChange={(e) => setPayloadInput(e.target.value)}
            placeholder='{"whale_ratio": 0.80, "mvrv_z": 1.2, "coinbase_premium": 0.06, "etf_netflow_musd": 280}'
            className="w-full rounded-lg bg-slate-900 border border-slate-800 p-2.5 font-mono text-[11px] text-slate-200 focus:outline-none focus:border-sky-500"
          />

          {connectorFeedback && (
            <div
              className={`p-2 rounded-lg border ${
                connectorFeedback.type === 'success'
                  ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300'
                  : 'bg-rose-950/50 border-rose-500/40 text-rose-300'
              }`}
            >
              {connectorFeedback.text}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleSimulateLeverageConflict}
              className="px-3 py-1.5 rounded-lg bg-rose-950/60 border border-rose-500/40 text-rose-200 hover:bg-rose-950 font-semibold"
            >
              اختبار سيناريو «تعارض الرافعة المالية»
            </button>
            <button
              type="button"
              onClick={handleApplyPayload}
              className="px-4 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold transition-colors"
            >
              تطبيق البيانات على المحرك الشامل
            </button>
          </div>
        </div>
      )}

      {/* Optional Manual Calibration Grid for All 18 Raw Fields */}
      {showManualInputs && (
        <div className="rounded-xl border border-emerald-500/30 bg-slate-950/90 p-3.5 space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-emerald-300">
              معايرة القيم الخام للمؤشرات (What-If / إدخال مباشر)
            </span>
            <button
              type="button"
              onClick={handleSimulateLeverageConflict}
              className="text-[11px] text-rose-300 hover:underline font-semibold"
            >
              محاكاة تعارض خطير (رافعة مقابل IFP)
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {editableFields.map((f) => (
              <label key={f.key} className="block space-y-1">
                <span className="text-[11px] text-slate-400 font-mono block truncate">
                  {f.label}
                </span>
                <input
                  type="number"
                  step={f.step}
                  value={result.metrics[f.key]}
                  onChange={(e) => handleMetricFieldChange(f.key, e.target.value)}
                  dir="ltr"
                  className="w-full rounded-lg bg-slate-900 border border-slate-800 px-2 py-1.5 font-mono text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </label>
            ))}
          </div>
        </div>
      )}

      {/* 4 Sector Breakdown Cards with 24H Sparklines */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {result.sectors.map((sec) => {
          const isPositive = sec.score >= 0;
          const isTrendUp24h = sec.delta24h >= 0;
          const barWidth = Math.min(100, Math.abs(sec.score));
          return (
            <div
              key={sec.id}
              data-testid={`sector-card-${sec.id}`}
              className={`rounded-xl border p-3.5 space-y-2.5 ${
                sec.isLeadingDriver
                  ? 'border-emerald-400/55 bg-emerald-950/15'
                  : 'border-slate-800 bg-slate-950/85'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[11px] text-slate-400">
                    الوزن: <span className="font-mono tabular-nums font-bold">{sec.weightPct}%</span>
                    {sec.isLeadingDriver && (
                      <span className="text-emerald-400 font-bold"> · القائد حالياً</span>
                    )}
                  </div>
                  <div className="text-xs font-bold text-white mt-0.5">{sec.titleAr}</div>
                </div>
                <span
                  className={`text-base font-black font-mono tabular-nums ${
                    isPositive ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {isPositive ? '+' : ''}
                  {sec.score.toFixed(1)}
                </span>
              </div>

              <div className="h-1.5 w-full rounded-full bg-slate-900 overflow-hidden">
                <div
                  className={`h-full rounded-full ${
                    isPositive ? 'bg-emerald-500' : 'bg-rose-500'
                  }`}
                  style={{ width: `${Math.max(4, barWidth)}%` }}
                />
              </div>

              {/* 24H Sector Score Sparkline */}
              <div
                data-testid={`sector-sparkline-${sec.id}`}
                className="flex items-center justify-between gap-2 rounded-lg bg-slate-900/75 border border-slate-800/80 px-2.5 py-1.5"
              >
                <div className="flex flex-col">
                  <span className="text-[10px] text-slate-400">اتجاه 24 ساعة</span>
                  <span
                    className={`text-[11px] font-mono tabular-nums font-bold ${
                      isTrendUp24h ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {sec.delta24h >= 0 ? '+' : ''}
                    {sec.delta24h.toFixed(1)}
                  </span>
                </div>
                <SparklineChart
                  data={sec.history24h}
                  width={126}
                  height={34}
                  isPositive={isTrendUp24h}
                  strokeWidth={1.8}
                  showGradient={true}
                  showDot={true}
                  showZeroLine={true}
                  interactive={true}
                  valueFormatter={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`}
                />
              </div>

              <p className="text-[11px] text-slate-300 leading-relaxed">{sec.interpretationAr}</p>
            </div>
          );
        })}
      </div>

      {/* Collapsible 14-Indicator Normalized Table */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/85 overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAllIndicators((v) => !v)}
          className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-bold text-slate-200 hover:bg-slate-900/70 transition-colors"
        >
          <span>تفصيل تطبيع المؤشرات الأربعة عشر (-100 بيع إلى +100 شراء)</span>
          {showAllIndicators ? (
            <ChevronUp className="w-4 h-4 text-slate-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400" />
          )}
        </button>

        {showAllIndicators && (
          <div className="overflow-x-auto border-t border-slate-800/80">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2 px-3 font-semibold">المؤشر والمصدر</th>
                  <th className="py-2 px-3 font-semibold text-center">الحالة</th>
                  <th className="py-2 px-3 font-semibold text-center">الوزن (الأصلي ← الفعّال)</th>
                  <th className="py-2 px-3 font-semibold">القراءة الخام</th>
                  <th className="py-2 px-3 font-semibold text-left">النتيجة المطبعة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {result.indicatorRows.map((row) => {
                  const pos = row.normalizedScore >= 0;
                  const statusBadge =
                    row.sourceStatus === 'live'
                      ? { label: '🟢 حي', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' }
                      : row.sourceStatus === 'manual'
                      ? { label: '🔵 يدوي', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35' }
                      : row.sourceStatus === 'fallback'
                      ? { label: '🟡 احتياطي', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' }
                      : { label: '⚪ غير متاح', cls: 'bg-slate-700/40 text-slate-300 border-slate-600' };
                  return (
                    <tr
                      key={row.key}
                      className={`hover:bg-slate-900/40 ${row.excludedFromScore ? 'opacity-65' : ''}`}
                    >
                      <td className="py-2 px-3">
                        <div className="font-medium text-slate-200">{row.labelAr}</div>
                        <div className="text-[10px] text-slate-400 mt-0.5">{row.sourceName}</div>
                      </td>
                      <td className="py-2 px-3 text-center whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-md border text-[10px] font-bold ${statusBadge.cls}`}
                        >
                          {statusBadge.label}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-center font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        <span>{row.weightPct}%</span>
                        <span className="mx-1 text-slate-600">←</span>
                        <strong
                          className={
                            row.excludedFromScore ? 'text-slate-500' : 'text-emerald-300'
                          }
                        >
                          {row.excludedFromScore ? '0% (مستبعد)' : `${row.effectiveWeightPct.toFixed(1)}%`}
                        </strong>
                      </td>
                      <td
                        dir="ltr"
                        className="py-2 px-3 font-mono tabular-nums text-slate-300 text-right"
                      >
                        {row.rawDisplay}
                      </td>
                      <td className="py-2 px-3 text-left font-mono tabular-nums font-bold">
                        {row.excludedFromScore ? (
                          <span className="text-slate-500 text-[11px]">مستبعد</span>
                        ) : (
                          <span className={pos ? 'text-emerald-400' : 'text-rose-400'}>
                            {pos ? '+' : ''}
                            {row.normalizedScore.toFixed(1)}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
};
