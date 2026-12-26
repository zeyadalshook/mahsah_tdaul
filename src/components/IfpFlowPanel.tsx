import React, { useEffect, useRef, useState } from 'react';
import {
  createChart,
  IChartApi,
  ColorType,
  LineStyle,
  LineSeries,
  HistogramSeries,
} from 'lightweight-charts';
import {
  Activity,
  RefreshCw,
  Upload,
  FileSpreadsheet,
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  CheckCircle2,
  ArrowLeftRight,
} from 'lucide-react';
import {
  IfpAnalysisResult,
  IfpRawInputRecord,
  analyzeIfpSignal,
  parseIfpCsv,
  buildSampleIfpCsv,
  applyIfpConfirmationFilter,
} from '../utils/ifpEngine';

interface IfpFlowPanelProps {
  ifpAnalysis: IfpAnalysisResult | null;
  isLoading: boolean;
  onRefreshLive: () => void;
  onImportCustomRecords: (records: IfpRawInputRecord[], sourceName: string) => void;
  activeDirectionHint?: 'LONG' | 'SHORT' | null;
  symbol?: string;
}

export const IfpFlowPanel: React.FC<IfpFlowPanelProps> = ({
  ifpAnalysis,
  isLoading,
  onRefreshLive,
  onImportCustomRecords,
  activeDirectionHint = null,
  symbol = 'BTC',
}) => {
  const ifpChartRef = useRef<HTMLDivElement>(null);
  const spreadChartRef = useRef<HTMLDivElement>(null);
  const ifpChartApiRef = useRef<IChartApi | null>(null);
  const spreadChartApiRef = useRef<IChartApi | null>(null);

  const [showImporter, setShowImporter] = useState<boolean>(false);
  const [csvInput, setCsvInput] = useState<string>('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [candidateFilterView, setCandidateFilterView] = useState<'LONG' | 'SHORT'>(
    activeDirectionHint === 'SHORT' ? 'SHORT' : 'LONG'
  );

  // Sync candidate filter toggle when external direction hint changes
  useEffect(() => {
    if (activeDirectionHint === 'LONG' || activeDirectionHint === 'SHORT') {
      setCandidateFilterView(activeDirectionHint);
    }
  }, [activeDirectionHint]);

  // Render Lightweight Charts (IFP Solid Blue + SMA90 Dashed Blue + Spread Histogram)
  useEffect(() => {
    if (!ifpChartRef.current || !ifpAnalysis || ifpAnalysis.series.length === 0) return;

    if (ifpChartApiRef.current) {
      ifpChartApiRef.current.remove();
      ifpChartApiRef.current = null;
    }
    if (spreadChartApiRef.current) {
      spreadChartApiRef.current.remove();
      spreadChartApiRef.current = null;
    }

    const chart = createChart(ifpChartRef.current, {
      width: ifpChartRef.current.clientWidth,
      height: 270,
      layout: {
        background: { type: ColorType.Solid, color: '#050b08' },
        textColor: '#94a3b8',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(59, 130, 246, 0.06)' },
        horzLines: { color: 'rgba(59, 130, 246, 0.06)' },
      },
      crosshair: {
        vertLine: { color: '#3b82f6', width: 1, style: LineStyle.Dotted },
        horzLine: { color: '#3b82f6', width: 1, style: LineStyle.Dotted },
      },
      timeScale: {
        borderColor: 'rgba(59, 130, 246, 0.2)',
        timeVisible: false,
      },
      rightPriceScale: {
        borderColor: 'rgba(59, 130, 246, 0.2)',
        scaleMargins: { top: 0.12, bottom: 0.12 },
      },
    });
    ifpChartApiRef.current = chart;

    // 1. IFP Line — Solid Blue (#2563eb)
    const ifpSeries = chart.addSeries(LineSeries, {
      color: '#2563eb',
      lineWidth: 2,
      lineStyle: LineStyle.Solid,
      title: 'IFP',
      lastValueVisible: true,
      priceLineVisible: true,
    });

    // 2. 90-Day SMA (IFP_SMA_90) — Dashed Blue (#60a5fa)
    const sma90Series = chart.addSeries(LineSeries, {
      color: '#60a5fa',
      lineWidth: 2,
      lineStyle: LineStyle.Dashed,
      title: 'SMA 90',
      lastValueVisible: true,
      priceLineVisible: false,
    });

    const ifpData = ifpAnalysis.series.map((pt) => ({
      time: pt.time as any,
      value: pt.ifp,
    }));

    const smaData = ifpAnalysis.series
      .filter((pt) => pt.sma90 !== null)
      .map((pt) => ({
        time: pt.time as any,
        value: pt.sma90 as number,
      }));

    ifpSeries.setData(ifpData);
    if (smaData.length > 0) {
      sma90Series.setData(smaData);
    }
    chart.timeScale().fitContent();

    // 3. Spread / Gap Sub-Chart (IFP - IFP_SMA_90)
    if (spreadChartRef.current) {
      const spreadChart = createChart(spreadChartRef.current, {
        width: spreadChartRef.current.clientWidth,
        height: 110,
        layout: {
          background: { type: ColorType.Solid, color: '#030806' },
          textColor: '#94a3b8',
          fontSize: 10,
        },
        grid: {
          vertLines: { color: 'rgba(59, 130, 246, 0.04)' },
          horzLines: { color: 'rgba(59, 130, 246, 0.06)' },
        },
        timeScale: {
          borderColor: 'rgba(59, 130, 246, 0.15)',
          timeVisible: false,
        },
        rightPriceScale: {
          borderColor: 'rgba(59, 130, 246, 0.15)',
          scaleMargins: { top: 0.15, bottom: 0.15 },
        },
      });
      spreadChartApiRef.current = spreadChart;

      const spreadHistogram = spreadChart.addSeries(HistogramSeries, {
        title: 'Spread (IFP - SMA90)',
      });
      spreadHistogram.createPriceLine({
        price: 0,
        color: '#64748b',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: false,
        title: '0',
      });

      const spreadData = ifpAnalysis.series
        .filter((pt) => pt.spread !== null)
        .map((pt) => ({
          time: pt.time as any,
          value: pt.spread as number,
          color:
            (pt.spread as number) >= 0
              ? 'rgba(37, 99, 235, 0.65)'
              : 'rgba(244, 63, 94, 0.6)',
        }));

      if (spreadData.length > 0) {
        spreadHistogram.setData(spreadData);
        spreadChart.timeScale().fitContent();
      }
    }

    const handleResize = () => {
      if (ifpChartRef.current && ifpChartApiRef.current) {
        ifpChartApiRef.current.applyOptions({
          width: ifpChartRef.current.clientWidth,
        });
      }
      if (spreadChartRef.current && spreadChartApiRef.current) {
        spreadChartApiRef.current.applyOptions({
          width: spreadChartRef.current.clientWidth,
        });
      }
    };

    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      if (ifpChartApiRef.current) {
        ifpChartApiRef.current.remove();
        ifpChartApiRef.current = null;
      }
      if (spreadChartApiRef.current) {
        spreadChartApiRef.current.remove();
        spreadChartApiRef.current = null;
      }
    };
  }, [ifpAnalysis]);

  const handleParseAndApplyCsv = () => {
    setImportError(null);
    setImportSuccess(null);
    try {
      const trimmed = csvInput.trim();
      if (!trimmed) {
        setImportError('يرجى لصق بيانات CSV أو JSON أو رفع ملف أولاً.');
        return;
      }

      let records: IfpRawInputRecord[] = [];
      let label = 'ملف CSV / On-Chain مستورد';

      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        const parsedJson = JSON.parse(trimmed);
        const arr = Array.isArray(parsedJson)
          ? parsedJson
          : Array.isArray(parsedJson?.data)
          ? parsedJson.data
          : Array.isArray(parsedJson?.records)
          ? parsedJson.records
          : [];
        if (arr.length === 0) {
          throw new Error('صيغة JSON غير صالحة أو المصفوفة فارغة.');
        }
        records = arr.map((r: any) => ({
          date: r.date ?? r.timestamp ?? r.time ?? r.day,
          derivativesInflow: r.derivativesInflow ?? r.derivatives_inflow ?? r.inflow,
          derivativesOutflow: r.derivativesOutflow ?? r.derivatives_outflow ?? r.outflow,
          spotFlow: r.spotFlow ?? r.spot_flow,
          spotReserve: r.spotReserve ?? r.spot_reserve,
          spotDerivativesRatio: r.spotDerivativesRatio ?? r.spot_derivatives_ratio ?? r.ifp,
          btcPrice: r.btcPrice ?? r.btc_price ?? r.price,
        }));
        label = 'JSON DataFrame مستورد (CryptoQuant / Glassnode)';
      } else {
        records = parseIfpCsv(trimmed);
        label = 'CSV On-Chain مستورد';
      }

      // Validate locally via analyzeIfpSignal before notifying parent
      analyzeIfpSignal(records, { sourceName: label });
      onImportCustomRecords(records, label);
      setImportSuccess(`تم تحميل وتحليل ${records.length} يوماً من البيانات بنجاح.`);
    } catch (err: any) {
      setImportError(err?.message || 'تعذر قراءة الملف؛ يرجى التحقق من الأعمدة.');
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      setCsvInput(text);
      setImportError(null);
    };
    reader.readAsText(file);
  };

  const handleLoadSampleCsv = () => {
    const sample = buildSampleIfpCsv(150);
    setCsvInput(sample);
    setImportError(null);
    setImportSuccess(null);
  };

  const latest = ifpAnalysis?.latest ?? null;
  const confirmationPreview = ifpAnalysis
    ? applyIfpConfirmationFilter(ifpAnalysis, candidateFilterView)
    : null;

  const signalColorClass =
    ifpAnalysis?.signal === 'BULLISH' || ifpAnalysis?.signal === 'CROSSOVER_BULLISH'
      ? 'text-emerald-400 border-emerald-500/35 bg-emerald-950/20'
      : ifpAnalysis?.signal === 'BEARISH' || ifpAnalysis?.signal === 'CROSSUNDER_BEARISH'
      ? 'text-rose-400 border-rose-500/35 bg-rose-950/20'
      : ifpAnalysis?.signal === 'REVERSAL_ALERT_BULLISH' ||
        ifpAnalysis?.signal === 'REVERSAL_ALERT_BEARISH'
      ? 'text-amber-300 border-amber-500/40 bg-amber-950/20'
      : 'text-slate-300 border-slate-700 bg-slate-900/70';

  return (
    <section
      id="ifp-flow-section"
      data-testid="ifp-flow-panel"
      className="card-glow rounded-2xl border border-blue-500/30 bg-[#061018] p-4 sm:p-5 space-y-4 shadow-xl"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/90">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400 mb-1">
            <span>تدفقات السلسلة والمشتقات (BTC)</span>
            <span aria-hidden="true">·</span>
            <span>فلتر تأكيدي مع السعر والسيولة</span>
            {ifpAnalysis?.sourceName && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-blue-300">{ifpAnalysis.sourceName}</span>
              </>
            )}
          </div>
          <h3 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
            <Activity className="w-5 h-5 text-blue-400 shrink-0" />
            <span>مؤشر أنماط تدفق البيتكوين (IFP — Indicator of Flow Patterns)</span>
          </h3>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowImporter((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap ${
              showImporter
                ? 'bg-blue-500/20 border-blue-400 text-blue-200'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-blue-400/50 hover:text-white'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-blue-400" />
            <span>استيراد CSV / CryptoQuant</span>
          </button>

          <button
            type="button"
            onClick={onRefreshLive}
            disabled={isLoading}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 border border-blue-500/35 text-blue-300 hover:bg-blue-500/15 text-xs font-bold transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>تحديث التدفق الحي</span>
          </button>
        </div>
      </div>

      {/* Optional CSV / JSON Importer Drawer */}
      {showImporter && (
        <div className="rounded-xl border border-blue-500/30 bg-slate-950/85 p-3.5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-blue-300">
                محول بيانات السلسلة المرن (CryptoQuant / Glassnode CSV / JSON DataFrame)
              </div>
              <p className="text-slate-400 mt-0.5">
                يدعم الأعمدة: <code className="text-slate-200">date</code>،{' '}
                <code className="text-slate-200">derivatives_inflow</code>،{' '}
                <code className="text-slate-200">derivatives_outflow</code> أو{' '}
                <code className="text-slate-200">spot_reserve</code> أو{' '}
                <code className="text-slate-200">spot_derivatives_ratio</code>.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleLoadSampleCsv}
                className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 hover:border-blue-400 text-slate-300 font-semibold"
              >
                تعبئة قالب CSV تجريبي (150 يوم)
              </button>
              <label className="cursor-pointer px-2.5 py-1 rounded-lg bg-blue-500/20 border border-blue-500/40 hover:bg-blue-500/30 text-blue-200 font-semibold inline-flex items-center gap-1">
                <Upload className="w-3.5 h-3.5" />
                <span>رفع ملف CSV/JSON</span>
                <input
                  type="file"
                  accept=".csv,.txt,.json"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          <textarea
            rows={4}
            value={csvInput}
            onChange={(e) => setCsvInput(e.target.value)}
            placeholder="date,derivatives_inflow,derivatives_outflow,spot_reserve&#10;2026-01-01,15200,14100,1850000"
            dir="ltr"
            className="w-full rounded-lg bg-slate-900 border border-slate-800 p-2.5 font-mono text-[11px] text-slate-200 focus:outline-none focus:border-blue-500"
          />

          {importError && (
            <div className="p-2 rounded-lg bg-rose-950/50 border border-rose-500/40 text-rose-300">
              {importError}
            </div>
          )}
          {importSuccess && (
            <div className="p-2 rounded-lg bg-emerald-950/50 border border-emerald-500/40 text-emerald-300">
              {importSuccess}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleParseAndApplyCsv}
              className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold transition-colors"
            >
              حساب IFP وتطبيق على الرسم البياني
            </button>
          </div>
        </div>
      )}

      {/* 4 Core KPI Metric Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono tabular-nums">
        <div className="rounded-xl border border-blue-500/35 bg-slate-950/85 p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400 font-sans">
            <span className="inline-block w-3 h-0.5 bg-blue-600" />
            <span>قيمة المؤشر (IFP Line)</span>
          </div>
          <div className="text-lg font-black text-blue-400 mt-1">
            {latest ? latest.ifp.toFixed(4) : '—'}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 font-sans">
            تدفق المشتقات: {latest ? latest.derivativesInflow.toLocaleString() : '—'} BTC
          </div>
        </div>

        <div className="rounded-xl border border-sky-500/30 bg-slate-950/85 p-3">
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400 font-sans">
            <span className="inline-block w-3 h-0.5 border-b-2 border-dashed border-blue-400" />
            <span>المتوسط المتحرك (IFP SMA 90)</span>
          </div>
          <div className="text-lg font-black text-sky-300 mt-1">
            {latest?.sma90 !== null && latest?.sma90 !== undefined ? latest.sma90.toFixed(4) : '—'}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 font-sans">
            نقاط صالحة: {ifpAnalysis?.validSmaCount ?? 0} يوم
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-950/85 p-3">
          <div className="text-[11px] text-slate-400 font-sans">الفجوة ومعدل التغير (Spread & RoC)</div>
          <div
            className={`text-lg font-black mt-1 ${
              (latest?.spread ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {latest?.spread !== null && latest?.spread !== undefined
              ? `${latest.spread >= 0 ? '+' : ''}${latest.spread.toFixed(4)}`
              : '—'}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 font-sans">
            {ifpAnalysis?.gapStateLabelAr || '—'} · Δ{' '}
            {latest?.spreadRoC3d !== null && latest?.spreadRoC3d !== undefined
              ? `${latest.spreadRoC3d >= 0 ? '+' : ''}${latest.spreadRoC3d.toFixed(4)}`
              : '—'}
          </div>
        </div>

        <div className={`rounded-xl border p-3 ${signalColorClass}`}>
          <div className="text-[11px] text-slate-300 font-sans">قراءة الإشارة وتدفق السلسلة</div>
          <div className="text-sm font-black mt-1 font-sans leading-snug flex items-center gap-1.5">
            {ifpAnalysis?.signal === 'BULLISH' || ifpAnalysis?.signal === 'CROSSOVER_BULLISH' ? (
              <TrendingUp className="w-4 h-4 shrink-0" />
            ) : ifpAnalysis?.signal === 'BEARISH' ||
              ifpAnalysis?.signal === 'CROSSUNDER_BEARISH' ? (
              <TrendingDown className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{ifpAnalysis?.signalLabelAr || 'جاري الحساب...'}</span>
          </div>
          <div className="text-[11px] opacity-80 mt-0.5 font-sans">
            {latest?.time ? `آخر قراءة: ${latest.time}` : '—'}
          </div>
        </div>
      </div>

      {/* Chart Legend & Main IFP Visualization */}
      <div className="rounded-xl border border-slate-800 bg-[#050b08] p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-4 flex-wrap">
            <span className="inline-flex items-center gap-2 text-slate-200 font-semibold">
              <span className="inline-block w-5 h-0.5 bg-[#2563eb]" />
              <span>خط مؤشر التدفق (IFP) — أزرق متصل</span>
            </span>
            <span className="inline-flex items-center gap-2 text-slate-300 font-semibold">
              <span className="inline-block w-5 h-0 border-t-2 border-dashed border-[#60a5fa]" />
              <span>المتوسط المتحرك 90 يوماً (SMA 90) — أزرق متقطع</span>
            </span>
          </div>
          <span className="text-[11px] text-slate-400 font-mono tabular-nums">
            {ifpAnalysis?.series.length ?? 0} يوم
          </span>
        </div>

        <div ref={ifpChartRef} className="w-full" />

        <div className="pt-2 border-t border-slate-900">
          <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
            <span>فجوة التباعد / التقارب (Spread = IFP - IFP_SMA_90)</span>
            <span className="font-mono tabular-nums">
              {latest?.spreadPct !== null && latest?.spreadPct !== undefined
                ? `${latest.spreadPct >= 0 ? '+' : ''}${latest.spreadPct}% عن المتوسط`
                : ''}
            </span>
          </div>
          <div ref={spreadChartRef} className="w-full" />
        </div>
      </div>

      {/* Confirmation Filter Analysis + Recent Crossover/Convergence Events */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 text-xs">
        {/* Confirmation Filter Role */}
        <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-slate-950/85 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-white flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0" />
              <span>تطبيق IFP كـ فلتر تأكيدي مع إشارات {symbol} (Confirmation Filter)</span>
            </div>

            <div className="flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setCandidateFilterView('LONG')}
                className={`px-2.5 py-1 rounded font-bold transition-colors ${
                  candidateFilterView === 'LONG'
                    ? 'bg-emerald-500 text-slate-950'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                اختبار فلتر الشراء (LONG)
              </button>
              <button
                type="button"
                onClick={() => setCandidateFilterView('SHORT')}
                className={`px-2.5 py-1 rounded font-bold transition-colors ${
                  candidateFilterView === 'SHORT'
                    ? 'bg-rose-500 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                اختبار فلتر البيع (SHORT)
              </button>
            </div>
          </div>

          <p className="text-slate-300 leading-relaxed">
            {ifpAnalysis?.signalDescriptionAr || 'جاري تحليل أنماط تدفق البيتكوين...'}
          </p>

          {confirmationPreview && (
            <div
              className={`rounded-lg border p-2.5 flex items-start justify-between gap-2 ${
                confirmationPreview.status === 'CONFIRMED'
                  ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-200'
                  : confirmationPreview.status === 'CONTRADICTED'
                  ? 'border-rose-500/40 bg-rose-950/25 text-rose-200'
                  : 'border-amber-500/40 bg-amber-950/25 text-amber-200'
              }`}
            >
              <div>
                <div className="font-bold">{confirmationPreview.statusLabelAr}</div>
                <p className="text-[11px] opacity-90 mt-0.5 leading-relaxed">
                  {confirmationPreview.summaryAr}
                </p>
              </div>
              <span className="font-mono tabular-nums font-bold whitespace-nowrap shrink-0">
                تأثير الثقة: {confirmationPreview.confidenceAdjustment >= 0 ? '+' : ''}
                {confirmationPreview.confidenceAdjustment}%
              </span>
            </div>
          )}
        </div>

        {/* Recent Crossovers & Sharp Convergence Alerts */}
        <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-slate-950/85 p-3.5 space-y-2">
          <div className="font-bold text-white flex items-center gap-1.5">
            <ArrowLeftRight className="w-4 h-4 text-blue-400 shrink-0" />
            <span>سجل التقاطعات وتنبيهات التقارب الحاد</span>
          </div>
          {ifpAnalysis && ifpAnalysis.recentEvents.length > 0 ? (
            <div className="space-y-1.5">
              {ifpAnalysis.recentEvents.slice(0, 4).map((ev, idx) => (
                <div
                  key={`${ev.time}-${idx}`}
                  className="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-900/90 border border-slate-800/80"
                >
                  <div>
                    <div
                      className={`font-bold text-[11px] ${
                        ev.type === 'CROSSOVER_BULLISH'
                          ? 'text-emerald-400'
                          : ev.type === 'CROSSUNDER_BEARISH'
                          ? 'text-rose-400'
                          : 'text-amber-300'
                      }`}
                    >
                      {ev.labelAr}
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono tabular-nums">
                      IFP {ev.ifp.toFixed(3)} · SMA90 {ev.sma90.toFixed(3)}
                    </div>
                  </div>
                  <span className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
                    {ev.time}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-3 rounded-lg bg-slate-900/60 border border-slate-800 text-slate-400">
              لم تُرصد تقاطعات أو انكماشات حادة مفاجئة في الفترة القريبة.
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
