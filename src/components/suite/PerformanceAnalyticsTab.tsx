import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { BarChart3, TrendingUp, ShieldCheck, Layers, Lock, Unlock, Play, RefreshCw, AlertTriangle } from 'lucide-react';
import { AutoTraderEngine, AutoTraderState } from '../../lib/brain/autoTrader';
import {
  computePerformanceAnalytics,
  EquityCurvePoint,
} from '../../utils/performanceAnalyticsEngine';
import type { StrategyGraduationReport } from '../../db/sqliteDb';
import type { WalkForwardFullReport } from '../../../server/services/walkForwardService';
import type { RandomReplaySurvivalReport } from '../../../server/services/randomReplayEngine';
import type { MultiCoinAuditReport } from '../../../server/services/multiCoinAuditService';

interface PerformanceAnalyticsTabProps {
  traderState: AutoTraderState;
  currentSymbol?: string;
}

export const PerformanceAnalyticsTab: React.FC<PerformanceAnalyticsTabProps> = ({
  traderState,
  currentSymbol = 'BTC',
}) => {
  const hasRealClosedTrades = traderState.closedPositions.length > 0;
  const [dataSourceMode, setDataSourceMode] = useState<'auto' | 'benchmark'>('auto');
  const [hoveredPoint, setHoveredPoint] = useState<EquityCurvePoint | null>(null);

  // v4 Graduation Gate state (SQLite-backed)
  const [graduation, setGraduation] = useState<StrategyGraduationReport | null>(null);
  const [isLoadingGrad, setIsLoadingGrad] = useState<boolean>(false);

  // v4 Walk-Forward + Monte Carlo state
  const [wfReport, setWfReport] = useState<WalkForwardFullReport | null>(null);
  const [isRunningWf, setIsRunningWf] = useState<boolean>(false);
  const [wfError, setWfError] = useState<string | null>(null);
  const [wfWindows, setWfWindows] = useState<number>(5);

  // v5 Auto Random Historical Replay state
  const [replayReport, setReplayReport] = useState<RandomReplaySurvivalReport | null>(null);
  const [isRunningReplay, setIsRunningReplay] = useState<boolean>(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [replaySeed, setReplaySeed] = useState<number>(2026);
  const [replayHorizon, setReplayHorizon] = useState<'short' | 'swing'>('short');
  const [auditReport, setAuditReport] = useState<MultiCoinAuditReport | null>(null);
  const [isRunningAudit, setIsRunningAudit] = useState<boolean>(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [savedBasket, setSavedBasket] = useState<{ enabled: boolean; symbols: string[]; updatedAt?: string | null } | null>(null);
  const [isApplyingBasket, setIsApplyingBasket] = useState<boolean>(false);
  const [basketMessage, setBasketMessage] = useState<string | null>(null);

  const handleRunRandomReplay = useCallback(async () => {
    setIsRunningReplay(true);
    setReplayError(null);
    try {
      const res = await fetch('/api/backtest/random-replay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: currentSymbol || 'BTC',
          timeframe: '4h',
          periodsCount: 20,
          horizonPreset: replayHorizon,
          seed: replaySeed,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'فشل تشغيل الإعادة العشوائية.');
      setReplayReport(data);
    } catch (err: any) {
      setReplayError(err?.message || 'تعذر تشغيل الإعادة التاريخية العشوائية.');
    } finally {
      setIsRunningReplay(false);
    }
  }, [currentSymbol, replaySeed, replayHorizon]);

  const handleRunMultiCoinAudit = useCallback(async () => {
    setIsRunningAudit(true);
    setAuditError(null);
    try {
      const res = await fetch('/api/backtest/multi-coin-audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seed: replaySeed, persistGraduation: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'فشل ماسح اختبار الحقيقة متعدد العملات.');
      setAuditReport(data);
    } catch (err: any) {
      setAuditError(err?.message || 'تعذر تشغيل ماسح BTC / ETH / SOL.');
    } finally {
      setIsRunningAudit(false);
    }
  }, [replaySeed]);

  useEffect(() => {
    fetch('/api/portfolio/qualified-basket')
      .then((res) => (res.ok ? res.json() : null))
      .then((basket) => {
        if (basket) setSavedBasket(basket);
      })
      .catch(() => {});
  }, []);

  const handleApplyQualifiedBasket = useCallback(async () => {
    setIsApplyingBasket(true);
    setBasketMessage(null);
    try {
      const res = await fetch('/api/portfolio/qualified-basket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seed: replaySeed }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'تعذر تفعيل السلة المؤهلة.');
      setSavedBasket(data);
      AutoTraderEngine.getInstance().setQualifiedBasket(Boolean(data.enabled), Array.isArray(data.symbols) ? data.symbols : []);
      setBasketMessage(`تم تفعيل السلة المؤهلة: ${(data.symbols || []).join('، ') || 'لا يوجد'}`);
    } catch (err: any) {
      setBasketMessage(err?.message || 'تعذر حفظ السلة المؤهلة.');
    } finally {
      setIsApplyingBasket(false);
    }
  }, [replaySeed]);

  const handleExportReplayCsv = useCallback(() => {
    if (!replayReport) return;
    const header = 'period,start_date,end_date,days,regime,trades,return_pct,profit_factor,max_dd_pct,survived';
    const rows = replayReport.periods.map(
      (p) =>
        `${p.periodIndex},${p.startDate},${p.endDate},${p.durationDays},${p.regime},${p.tradesCount},${p.returnPct},${p.profitFactor},${p.maxDrawdownPct},${p.survived}`
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `random_replay_${replayReport.symbol}_${replayReport.seed}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [replayReport]);

  const evaluateGraduation = useCallback(async () => {
    setIsLoadingGrad(true);
    try {
      const payloadTrades = traderState.closedPositions.map((p) => ({
        realizedPnlUsdt: p.realizedPnlUsdt,
        feeUsdt: p.feeUsdt ?? 0,
        signalPrice: p.entryPrice,
        fillPrice: p.entryPrice,
        entryPrice: p.entryPrice,
      }));
      const res = await fetch('/api/graduation/evaluate/default', {
        method: payloadTrades.length > 0 ? 'POST' : 'GET',
        headers: payloadTrades.length > 0 ? { 'Content-Type': 'application/json' } : undefined,
        body:
          payloadTrades.length > 0
            ? JSON.stringify({
                trades: payloadTrades,
                initialCapitalUsdt: traderState.initialVirtualCapitalUsdt || 10000,
              })
            : undefined,
      });
      if (res.ok) {
        setGraduation(await res.json());
      }
    } catch {
      // graceful offline handling
    } finally {
      setIsLoadingGrad(false);
    }
  }, [traderState.closedPositions, traderState.initialVirtualCapitalUsdt]);

  useEffect(() => {
    evaluateGraduation();
  }, [evaluateGraduation]);

  const handleRunWalkForward = useCallback(async () => {
    setIsRunningWf(true);
    setWfError(null);
    try {
      const res = await fetch('/api/backtest/walk-forward', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: currentSymbol || 'BTC',
          timeframe: '4h',
          windowsCount: wfWindows,
          iterations: 1000,
          seed: 42,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || 'تعذر تشغيل اختبار Walk-Forward.');
      }
      setWfReport(json);
    } catch (err: any) {
      setWfError(err?.message || 'تعذر الاتصال بمحرك Walk-Forward.');
    } finally {
      setIsRunningWf(false);
    }
  }, [currentSymbol, wfWindows]);

  const bundle = useMemo(() => {
    return computePerformanceAnalytics(
      traderState.closedPositions,
      traderState.initialVirtualCapitalUsdt || 10000,
      {
        openPositions: traderState.openPositions,
        forceBenchmark: dataSourceMode === 'benchmark' || !hasRealClosedTrades,
        minConfluenceLongScore: traderState.settings.minConfluenceLongScore ?? 15,
        maxConfluenceShortScore: traderState.settings.maxConfluenceShortScore ?? -15,
      }
    );
  }, [
    traderState.closedPositions,
    traderState.openPositions,
    traderState.initialVirtualCapitalUsdt,
    traderState.settings.minConfluenceLongScore,
    traderState.settings.maxConfluenceShortScore,
    dataSourceMode,
    hasRealClosedTrades,
  ]);

  const { summary, equityCurve, strategyComparison } = bundle;

  // Build SVG path math for Equity Curve & Drawdown
  const chartGeometry = useMemo(() => {
    const w = 640;
    const eqH = 155;
    const ddH = 65;
    const padX = 20;
    const padY = 14;

    const eqVals = equityCurve.map((p) => p.equityUsdt);
    const minEq = Math.min(...eqVals, summary.initialCapitalUsdt * 0.98);
    const maxEq = Math.max(...eqVals, summary.initialCapitalUsdt * 1.02);
    const eqSpan = Math.max(maxEq - minEq, 1);

    const maxDdAbs = Math.max(
      ...equityCurve.map((p) => Math.abs(p.drawdownPct)),
      2
    );

    const n = Math.max(1, equityCurve.length - 1);
    const points = equityCurve.map((pt, i) => {
      const x = padX + (i / n) * (w - padX * 2);
      const yEq = padY + (1 - (pt.equityUsdt - minEq) / eqSpan) * (eqH - padY * 2);
      const yDd = 8 + (Math.abs(pt.drawdownPct) / maxDdAbs) * (ddH - 18);
      return { pt, x, yEq, yDd };
    });

    const eqPolyline = points.map((p) => `${p.x.toFixed(1)},${p.yEq.toFixed(1)}`).join(' ');
    const eqArea =
      points.length > 1
        ? `M ${points[0].x.toFixed(1)},${eqH - padY} ` +
          points.map((p) => `L ${p.x.toFixed(1)},${p.yEq.toFixed(1)}`).join(' ') +
          ` L ${points[points.length - 1].x.toFixed(1)},${eqH - padY} Z`
        : '';

    const ddArea =
      points.length > 1
        ? `M ${points[0].x.toFixed(1)},8 ` +
          points.map((p) => `L ${p.x.toFixed(1)},${p.yDd.toFixed(1)}`).join(' ') +
          ` L ${points[points.length - 1].x.toFixed(1)},8 Z`
        : '';

    const baselineY =
      padY + (1 - (summary.initialCapitalUsdt - minEq) / eqSpan) * (eqH - padY * 2);

    return { w, eqH, ddH, points, eqPolyline, eqArea, ddArea, baselineY };
  }, [equityCurve, summary.initialCapitalUsdt]);

  const bestStrategy = useMemo(() => {
    return strategyComparison.reduce((best, cur) =>
      cur.netReturnPct > best.netReturnPct ? cur : best
    );
  }, [strategyComparison]);

  return (
    <div className="space-y-4" dir="rtl">
      {/* Header & Source Mode Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
          <BarChart3 className="w-4 h-4 text-emerald-400" />
          <span className="font-bold text-slate-100">
            تحليلات الأداء ومنحنى رأس المال ومقارنة الاستراتيجيات
          </span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="text-slate-400">
            {summary.isBenchmarkReplay
              ? 'وضع المحاكاة الاسترشادية (18 صفقة مرجعية لحين إغلاق صفقات حية)'
              : `تحليل حي لـ ${summary.totalTrades} صفقة مغلقة فعلية`}
          </span>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-950 border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => setDataSourceMode('auto')}
            className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              dataSourceMode === 'auto'
                ? 'bg-slate-800 text-slate-100 font-bold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            صفقاتي الحية ({traderState.closedPositions.length})
          </button>
          <button
            type="button"
            onClick={() => setDataSourceMode('benchmark')}
            className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              dataSourceMode === 'benchmark'
                ? 'bg-slate-800 text-slate-100 font-bold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            محاكاة المقارنة المرجعية
          </button>
        </div>
      </div>

      {/* 6 Tabular KPI Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 font-mono tabular-nums text-xs">
        <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
          <div className="font-sans text-[11px] text-slate-400">صافي العائد</div>
          <div
            className={`text-base font-bold mt-1 ${
              summary.netPnlUsdt >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {summary.netReturnPct >= 0 ? '+' : ''}
            {summary.netReturnPct.toFixed(2)}%
          </div>
          <div className="text-[10px] text-slate-500">
            {summary.netPnlUsdt >= 0 ? '+' : ''}${summary.netPnlUsdt.toFixed(2)}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
          <div className="font-sans text-[11px] text-slate-400">أقصى تراجع (Max DD)</div>
          <div className="text-base font-bold text-rose-400 mt-1">
            -{summary.maxDrawdownPct.toFixed(2)}%
          </div>
          <div className="text-[10px] text-slate-500">-${summary.maxDrawdownUsdt.toFixed(0)}</div>
        </div>

        <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
          <div className="font-sans text-[11px] text-slate-400">نسبة النجاح (Win Rate)</div>
          <div className="text-base font-bold text-slate-100 mt-1">
            {summary.winRatePct.toFixed(1)}%
          </div>
          <div className="text-[10px] text-slate-500">
            {summary.winningTrades} ربح / {summary.losingTrades} خسارة
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
          <div className="font-sans text-[11px] text-slate-400">معامل الربح (Profit Factor)</div>
          <div
            className={`text-base font-bold mt-1 ${
              summary.profitFactor >= 1.5
                ? 'text-emerald-400'
                : summary.profitFactor >= 1
                ? 'text-sky-300'
                : 'text-rose-400'
            }`}
          >
            {summary.profitFactor.toFixed(2)}
          </div>
          <div className="text-[10px] text-slate-500">Sharpe~ {summary.sharpeProxy.toFixed(2)}</div>
        </div>

        <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
          <div className="font-sans text-[11px] text-slate-400">القيمة المتوقعة (Expectancy)</div>
          <div
            className={`text-base font-bold mt-1 ${
              summary.expectancyR >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {summary.expectancyR >= 0 ? '+' : ''}
            {summary.expectancyR.toFixed(2)}R
          </div>
          <div className="text-[10px] text-slate-500">
            متوسط ربح +{summary.avgWinR}R / خسارة {summary.avgLossR}R
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
          <div className="font-sans text-[11px] text-slate-400">أفضل / أسوأ صفقة</div>
          <div className="text-base font-bold text-slate-100 mt-1">
            <span className="text-emerald-400">+{summary.bestTradeR.toFixed(1)}R</span>
            <span className="text-slate-600 mx-1">/</span>
            <span className="text-rose-400">{summary.worstTradeR.toFixed(1)}R</span>
          </div>
          <div className="text-[10px] text-slate-500">رسوم: ${summary.totalFeesUsdt.toFixed(2)}</div>
        </div>
      </div>

      {/* Interactive Equity Curve + Underwater Drawdown Chart */}
      <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 font-bold text-slate-100">
            <TrendingUp className="w-4 h-4 text-emerald-400" />
            <span>منحنى رأس المال (Equity Curve) ومنحنى التراجع (Drawdown)</span>
          </div>
          <div className="font-mono tabular-nums text-[11px] text-slate-300">
            {hoveredPoint ? (
              <span>
                {hoveredPoint.label} · الرصيد ${hoveredPoint.equityUsdt.toLocaleString()} · التراجع{' '}
                <span className="text-rose-400">{hoveredPoint.drawdownPct.toFixed(2)}%</span>
                {hoveredPoint.tradePnlUsdt !== 0 && (
                  <>
                    {' '}
                    · الصفقة{' '}
                    <span
                      className={
                        hoveredPoint.tradePnlUsdt >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }
                    >
                      {hoveredPoint.tradePnlUsdt >= 0 ? '+' : ''}${hoveredPoint.tradePnlUsdt.toFixed(2)}
                    </span>
                  </>
                )}
              </span>
            ) : (
              <span className="font-sans text-slate-400">
                مرّر المؤشر على نقاط المنحنى لاستعراض الرصيد والتراجع عند كل صفقة
              </span>
            )}
          </div>
        </div>

        {/* Equity SVG */}
        <svg viewBox={`0 0 ${chartGeometry.w} ${chartGeometry.eqH}`} className="w-full h-40 select-none">
          <defs>
            <linearGradient id="eqFillGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={summary.netPnlUsdt >= 0 ? '#10b981' : '#f43f5e'} stopOpacity="0.28" />
              <stop offset="100%" stopColor={summary.netPnlUsdt >= 0 ? '#10b981' : '#f43f5e'} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          <line
            x1={20}
            x2={chartGeometry.w - 20}
            y1={chartGeometry.baselineY}
            y2={chartGeometry.baselineY}
            stroke="#334155"
            strokeDasharray="4 4"
            strokeWidth="1"
          />
          {chartGeometry.eqArea && <path d={chartGeometry.eqArea} fill="url(#eqFillGrad)" />}
          <polyline
            fill="none"
            stroke={summary.netPnlUsdt >= 0 ? '#10b981' : '#f43f5e'}
            strokeWidth="2.2"
            points={chartGeometry.eqPolyline}
          />

          {chartGeometry.points.map((p) => {
            const isActive = hoveredPoint?.index === p.pt.index;
            return (
              <g
                key={p.pt.index}
                onMouseEnter={() => setHoveredPoint(p.pt)}
                onMouseLeave={() => setHoveredPoint(null)}
                className="cursor-pointer"
              >
                <circle
                  cx={p.x}
                  cy={p.yEq}
                  r={isActive ? 5 : 3}
                  fill={p.pt.tradePnlUsdt >= 0 ? '#10b981' : '#fb7185'}
                  stroke="#020617"
                  strokeWidth="1.5"
                />
                <rect x={p.x - 10} y={0} width={20} height={chartGeometry.eqH} fill="transparent" />
              </g>
            );
          })}
        </svg>

        {/* Underwater Drawdown SVG */}
        <div className="pt-2 border-t border-slate-800/80">
          <div className="text-[11px] text-slate-400 mb-1 flex items-center justify-between">
            <span>منحنى التراجع أسفل القمة (Underwater Drawdown %)</span>
            <span className="font-mono tabular-nums text-rose-400">
              الأقصى: -{summary.maxDrawdownPct.toFixed(2)}%
            </span>
          </div>
          <svg viewBox={`0 0 ${chartGeometry.w} ${chartGeometry.ddH}`} className="w-full h-16 select-none">
            <line x1={20} x2={chartGeometry.w - 20} y1={8} y2={8} stroke="#334155" strokeWidth="1" />
            {chartGeometry.ddArea && (
              <path d={chartGeometry.ddArea} fill="#f43f5e" fillOpacity="0.25" stroke="#fb7185" strokeWidth="1.5" />
            )}
          </svg>
        </div>
      </div>

      {/* 3-Way Strategy Comparison Matrix */}
      <div className="rounded-xl bg-slate-950/70 border border-slate-800 overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 font-bold text-slate-100">
            <Layers className="w-4 h-4 text-sky-400" />
            <span>مقارنة أداء الاستراتيجيات الثلاث على نفس سجل الإشارات</span>
          </div>
          <span className="text-emerald-400 font-semibold flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>الأعلى عائداً: {bestStrategy.nameAr} ({bestStrategy.netReturnPct >= 0 ? '+' : ''}{bestStrategy.netReturnPct.toFixed(2)}%)</span>
          </span>
        </div>

        <table className="w-full text-right text-xs">
          <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800">
            <tr>
              <th className="py-2.5 px-3 font-medium">الاستراتيجية</th>
              <th className="py-2.5 px-3 font-medium">عدد الصفقات</th>
              <th className="py-2.5 px-3 font-medium">نسبة النجاح</th>
              <th className="py-2.5 px-3 font-medium">صافي العائد</th>
              <th className="py-2.5 px-3 font-medium">أقصى تراجع</th>
              <th className="py-2.5 px-3 font-medium">معامل الربح</th>
              <th className="py-2.5 px-3 font-medium">القيمة المتوقعة</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
            {strategyComparison.map((row) => {
              const isBest = row.id === bestStrategy.id;
              return (
                <tr key={row.id} className={isBest ? 'bg-emerald-950/20' : 'hover:bg-slate-900/40'}>
                  <td className="py-3 px-3 font-sans">
                    <div className="font-bold text-slate-100 flex items-center gap-2">
                      <span>{row.nameAr}</span>
                      {isBest && <span className="text-[11px] text-emerald-400 font-semibold">· الأفضل أداءً</span>}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{row.subtitleAr}</div>
                  </td>
                  <td className="py-3 px-3 text-slate-200">{row.tradesCount}</td>
                  <td className="py-3 px-3 text-slate-100 font-semibold">{row.winRatePct.toFixed(1)}%</td>
                  <td
                    className={`py-3 px-3 font-bold ${
                      row.netReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {row.netReturnPct >= 0 ? '+' : ''}
                    {row.netReturnPct.toFixed(2)}%{' '}
                    <span className="text-[10px] text-slate-400 font-normal">
                      ({row.netPnlUsdt >= 0 ? '+' : ''}${row.netPnlUsdt.toFixed(0)})
                    </span>
                  </td>
                  <td className="py-3 px-3 text-rose-400">-{row.maxDrawdownPct.toFixed(2)}%</td>
                  <td className="py-3 px-3 text-sky-300 font-semibold">{row.profitFactor.toFixed(2)}</td>
                  <td
                    className={`py-3 px-3 font-bold ${
                      row.expectancyR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {row.expectancyR >= 0 ? '+' : ''}
                    {row.expectancyR.toFixed(2)}R
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Multi-coin truth-test scanner */}
      <div
        data-testid="multi-coin-audit-card"
        className="p-4 rounded-xl bg-slate-950/90 border border-slate-800 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-bold text-slate-100">
              ماسح اختبار الحقيقة متعدد العملات (كل أرشيف السبوت المحلي)
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              يفحص كل عملات الأرشيف المحلي، ثم يبني محفظة سبوت متنوعة خارج العينة مع سقف الارتباط وتحجيم ATR وعمولة 0.1% والانزلاق.
            </p>
          </div>
          <button
            type="button"
            onClick={handleRunMultiCoinAudit}
            disabled={isRunningAudit}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
          >
            {isRunningAudit ? 'جارٍ الفحص...' : 'تشغيل فحص كل العملات والمحفظة'}
          </button>
        </div>
        {auditError && (
          <div className="p-2 rounded bg-rose-950/35 border border-rose-500/40 text-xs text-rose-200">{auditError}</div>
        )}
        {auditReport && (
          <>
          <div
            data-testid="portfolio-truth-verdict"
            className="p-3 rounded-lg bg-slate-900 border border-slate-800 space-y-2"
          >
            <div className="text-xs font-bold text-slate-100">ملخص المحفظة المتنوعة (Portfolio Truth Verdict)</div>
            <p className="text-[11px] text-slate-300 leading-relaxed">{auditReport.portfolio.verdictAr}</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
              <div>صفقات OOS: <span className="text-slate-100">{auditReport.portfolio.oosTrades}</span></div>
              <div>PF: <span className="text-sky-300">{auditReport.portfolio.profitFactor}</span></div>
              <div>Sharpe/Sortino: <span className="text-slate-100">{auditReport.portfolio.sharpeRatio} / {auditReport.portfolio.sortinoRatio}</span></div>
              <div>DD: <span className="text-rose-300">-{auditReport.portfolio.maxDrawdownPct}%</span></div>
              <div>WFE: <span className="text-slate-100">{auditReport.portfolio.walkForwardEfficiencyPct}%</span></div>
              <div>عائد: <span className={auditReport.portfolio.totalReturnPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{auditReport.portfolio.totalReturnPct}%</span></div>
              <div>الترقية: <span className="text-amber-200">{auditReport.portfolio.graduation.eligible ? 'مؤهلة' : 'مقفولة'}</span></div>
              <div>تخطي ارتباط: <span className="text-slate-100">{auditReport.portfolio.skippedByCorrelationCap}</span></div>
            </div>
            <div className="text-[11px] text-slate-300">
              مؤهلة للمحاكاة الحية: <span className="text-emerald-300">{auditReport.qualifiedSymbols.join('، ') || 'لا يوجد'}</span>
              {' · '}
              محجوبة: <span className="text-rose-300">{auditReport.filteredOutSymbols.join('، ') || 'لا يوجد'}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                data-testid="apply-qualified-basket"
                onClick={handleApplyQualifiedBasket}
                disabled={isApplyingBasket || auditReport.qualifiedSymbols.length === 0}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
              >
                {isApplyingBasket ? 'جارٍ التفعيل...' : 'تفعيل السلة المؤهّلة للمحاكاة الحية (Apply Qualified Basket)'}
              </button>
              {savedBasket?.enabled && (
                <span className="px-2 py-1 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-[11px]">
                  السلة النشطة: {(savedBasket.symbols || []).join('، ') || 'فارغة'} · DRY_RUN=true
                </span>
              )}
            </div>
            {basketMessage && <div className="text-[11px] text-emerald-200">{basketMessage}</div>}
          </div>
          <div className="overflow-x-auto border border-slate-800 rounded-lg">
            <table className="w-full text-[11px] text-right">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="py-1.5 px-2">العملة</th>
                  <th className="py-1.5 px-2">الأهلية</th>
                  <th className="py-1.5 px-2">إعادة قصيرة</th>
                  <th className="py-1.5 px-2">إعادة سوينغ</th>
                  <th className="py-1.5 px-2">Walk-Forward</th>
                  <th className="py-1.5 px-2">أقصى DD</th>
                  <th className="py-1.5 px-2">بوابة الترقية</th>
                  <th className="py-1.5 px-2">الحكم</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {auditReport.rows.map((row) => (
                  <tr key={row.symbol}>
                    <td className="py-1.5 px-2 font-mono font-bold text-slate-100">{row.symbol}</td>
                    <td className={`py-1.5 px-2 ${row.qualified ? 'text-emerald-300' : 'text-rose-300'}`}>{row.qualificationLabelAr}</td>
                    <td className="py-1.5 px-2 font-mono">
                      <span className={row.shortReplay.verdict === 'PASS' ? 'text-emerald-300' : 'text-rose-300'}>
                        {row.shortReplay.verdict}
                      </span>
                      {' · PF '}
                      {row.shortReplay.overallProfitFactor}
                    </td>
                    <td className="py-1.5 px-2 font-mono">
                      <span className={row.swingReplay.verdict === 'PASS' ? 'text-emerald-300' : 'text-rose-300'}>
                        {row.swingReplay.verdict}
                      </span>
                      {' · PF '}
                      {row.swingReplay.overallProfitFactor}
                    </td>
                    <td className="py-1.5 px-2 font-mono text-sky-300">
                      WFE {row.walkForward.walkForwardEfficiencyPct}% · OOS {row.walkForward.combinedOosReturnPct}%
                    </td>
                    <td className="py-1.5 px-2 font-mono text-rose-300">-{row.maxDrawdownPct}%</td>
                    <td className="py-1.5 px-2 text-amber-200">{row.graduation.eligible ? 'مؤهلة' : 'مقفولة'}</td>
                    <td className="py-1.5 px-2 text-slate-300 leading-relaxed">{row.verdictAr}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>

      {/* v4 SECTION A: Paper-to-Live Graduation Gate (SQLite strategy_graduations) */}
      <div
        data-testid="graduation-gate-card"
        className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {graduation?.eligible ? (
              <Unlock className="w-4 h-4 text-emerald-400" />
            ) : (
              <Lock className="w-4 h-4 text-amber-400" />
            )}
            <span className="text-sm font-bold text-slate-100">
              بوابة الترقية من الورقي للحي (Paper-to-Live Graduation Gate)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`px-2.5 py-0.5 rounded-md border text-xs font-bold ${
                graduation?.eligible
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
              }`}
            >
              {graduation?.eligible ? 'مؤهلة للترقية' : 'مقفولة — قيد الاختبار'}
            </span>
            <button
              type="button"
              onClick={evaluateGraduation}
              disabled={isLoadingGrad}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${isLoadingGrad ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
          </div>
        </div>

        {graduation && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs font-mono tabular-nums">
              {graduation.checks.map((c) => (
                <div
                  key={c.id}
                  className={`p-2.5 rounded-lg border ${
                    c.passed
                      ? 'bg-emerald-950/25 border-emerald-500/35'
                      : 'bg-slate-900/90 border-slate-800'
                  }`}
                >
                  <div className="font-sans text-[10px] text-slate-400 leading-snug">{c.labelAr}</div>
                  <div
                    className={`text-sm font-bold mt-1 ${
                      c.passed ? 'text-emerald-400' : 'text-amber-300'
                    }`}
                  >
                    {c.actualText}
                  </div>
                  <div className="font-sans text-[10px] text-slate-500 mt-0.5">
                    الشرط: {c.requiredText} {c.passed ? '✓' : '✗'}
                  </div>
                </div>
              ))}
              <div className="p-2.5 rounded-lg border bg-slate-900/90 border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">انحراف الانزلاق (Slippage Drift)</div>
                <div className="text-sm font-bold text-sky-300 mt-1">
                  {graduation.executionSlippageDriftPct.toFixed(3)}%
                </div>
                <div className="font-sans text-[10px] text-slate-500 mt-0.5">الإشارة مقابل التنفيذ</div>
              </div>
            </div>

            {graduation.missingConditionsAr.length > 0 && (
              <div className="p-2.5 rounded-lg bg-amber-950/25 border border-amber-500/30 text-[11px] text-amber-200 space-y-1">
                <div className="font-bold">الشروط المتبقية لفتح بوابة الترقية:</div>
                <ul className="list-disc list-inside space-y-0.5 text-amber-100/90">
                  {graduation.missingConditionsAr.map((m, idx) => (
                    <li key={idx}>{m}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>

      {/* v4 SECTION B: Walk-Forward Out-of-Sample & Monte Carlo (1,000 runs) */}
      <div
        data-testid="walk-forward-card"
        className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-sky-400" />
              <span>اختبار Walk-Forward خارج العينة + محاكاة Monte Carlo (1,000 تكرار)</span>
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              يقسم البيانات التاريخية لـ {currentSymbol} إلى نوافذ تدريب واختبار متتابعة لكشف الـ Overfitting وحساب التراجع المحتمل عند 95%.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={wfWindows}
              onChange={(e) => setWfWindows(Number(e.target.value))}
              className="px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200"
            >
              <option value={4}>4 نوافذ</option>
              <option value={5}>5 نوافذ</option>
              <option value={6}>6 نوافذ</option>
            </select>
            <button
              type="button"
              onClick={handleRunWalkForward}
              disabled={isRunningWf}
              className="px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{isRunningWf ? 'جاري الاختبار...' : 'تشغيل Walk-Forward + Monte Carlo'}</span>
            </button>
          </div>
        </div>

        {wfError && (
          <div className="p-2.5 rounded-lg bg-rose-950/35 border border-rose-500/40 text-xs text-rose-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{wfError}</span>
          </div>
        )}

        {wfReport && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 font-mono tabular-nums text-xs">
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">كفاءة WFE</div>
                <div
                  className={`text-sm font-black mt-1 ${
                    wfReport.isOverfitted ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {wfReport.walkForwardEfficiencyPct}%
                </div>
                <div className="font-sans text-[10px] text-slate-500">
                  {wfReport.dataSource === 'live' ? '🟢 بيانات حية' : '🟡 احتياطي'}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">متوسط عائد OOS</div>
                <div
                  className={`text-sm font-bold mt-1 ${
                    wfReport.avgOutOfSampleReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {wfReport.avgOutOfSampleReturnPct >= 0 ? '+' : ''}
                  {wfReport.avgOutOfSampleReturnPct}%
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">أسوأ تراجع 95% (MC)</div>
                <div className="text-sm font-bold text-rose-400 mt-1">
                  -{wfReport.monteCarlo.p95MaxDrawdownPct}%
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">احتمال الخسارة الكلية</div>
                <div className="text-sm font-bold text-amber-300 mt-1">
                  {wfReport.monteCarlo.probabilityOfLossPct}%
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">حالة النموذج</div>
                <div
                  className={`font-sans text-xs font-bold mt-1 ${
                    wfReport.isOverfitted ? 'text-rose-300' : 'text-emerald-300'
                  }`}
                >
                  {wfReport.isOverfitted ? 'خطر Overfitting' : 'متماسك OOS'}
                </div>
              </div>
            </div>

            <p className="text-xs text-slate-300">{wfReport.overfittingReasonAr}</p>

            {/* Monte Carlo Return Distribution SVG Histogram */}
            {wfReport.monteCarlo.returnHistogram.length > 0 && (
              <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 space-y-2">
                <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-400">
                  <span>توزيع نتائج Monte Carlo ({wfReport.monteCarlo.iterations} تكرار · seed={wfReport.monteCarlo.seed})</span>
                  <span className="font-mono tabular-nums">
                    الوسيط: {wfReport.monteCarlo.medianFinalReturnPct}% · P5: {wfReport.monteCarlo.p5FinalReturnPct}% · P95: {wfReport.monteCarlo.p95FinalReturnPct}%
                  </span>
                </div>
                <div className="flex items-end gap-1 h-24 pt-2">
                  {(() => {
                    const bins = wfReport.monteCarlo.returnHistogram;
                    const maxCount = Math.max(1, ...bins.map((b) => b.count));
                    return bins.map((b, i) => {
                      const heightPct = Math.max(4, Math.round((b.count / maxCount) * 100));
                      const isNeg = b.maxPct < 0;
                      return (
                        <div key={i} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                          <div
                            title={`${b.minPct}% إلى ${b.maxPct}%: ${b.count} تكرار (${b.pctOfRuns}%)`}
                            style={{ height: `${heightPct}%` }}
                            className={`w-full rounded-t transition-all ${
                              isNeg ? 'bg-rose-500/70' : 'bg-emerald-500/75'
                            }`}
                          />
                          <span className="text-[9px] font-mono text-slate-500 truncate w-full text-center">
                            {b.label}
                          </span>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            )}

            {/* Sequential Windows Table */}
            <div className="overflow-x-auto border border-slate-800 rounded-lg">
              <table className="w-full text-[11px] text-right font-mono tabular-nums">
                <thead className="bg-slate-900 text-slate-400 font-sans">
                  <tr>
                    <th className="py-2 px-2.5">النافذة</th>
                    <th className="py-2 px-2.5">المعاملات (IS)</th>
                    <th className="py-2 px-2.5 text-center">عائد IS</th>
                    <th className="py-2 px-2.5 text-center">عائد OOS</th>
                    <th className="py-2 px-2.5 text-center">صفقات OOS</th>
                    <th className="py-2 px-2.5 text-left">تراجع OOS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {wfReport.windows.map((w) => (
                    <tr key={w.windowIndex}>
                      <td className="py-1.5 px-2.5 text-slate-200">#{w.windowIndex}</td>
                      <td className="py-1.5 px-2.5 text-slate-400">
                        EMA {w.bestParams.fastEma}/{w.bestParams.slowEma} · RSI≤{w.bestParams.rsiMax}
                      </td>
                      <td className={`py-1.5 px-2.5 text-center ${w.isReturnPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                        {w.isReturnPct >= 0 ? '+' : ''}{w.isReturnPct}%
                      </td>
                      <td className={`py-1.5 px-2.5 text-center font-bold ${w.oosReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {w.oosReturnPct >= 0 ? '+' : ''}{w.oosReturnPct}%
                      </td>
                      <td className="py-1.5 px-2.5 text-center text-slate-300">{w.oosTrades}</td>
                      <td className="py-1.5 px-2.5 text-left text-rose-400">-{w.oosMaxDrawdownPct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* v5 Auto Random Historical Replay Engine (20 Periods + Survival Report) */}
      <div
        data-testid="random-replay-card"
        className="p-4 rounded-xl bg-slate-950/90 border border-slate-800 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-bold text-white">
              الإعادة التاريخية العشوائية التلقائية (Random Replay — 20 فترة + تقرير النجاة)
            </h4>
            <p className="text-[11px] text-slate-400">
              يختار 20 فترة عشوائية من الأرشيف التاريخي اليومي. الأفق القصير 14–30 يوماً، وأفق السوينغ 45–90 يوماً الأنسب لاستراتيجيات الاتجاه اليومية. كل أفق يُبلَّغ PASS/FAIL بشكل مستقل.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={replayHorizon}
              onChange={(e) => setReplayHorizon(e.target.value === 'swing' ? 'swing' : 'short')}
              className="px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[11px] text-slate-200"
              title="أفق الإعادة العشوائية"
            >
              <option value="short">قصير 14–30 يوماً</option>
              <option value="swing">سوينغ 45–90 يوماً</option>
            </select>
            <input
              type="number"
              value={replaySeed}
              onChange={(e) => setReplaySeed(Number(e.target.value) || 2026)}
              className="w-20 px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[11px] font-mono text-slate-200"
              title="Seed حتمي"
            />
            <button
              type="button"
              onClick={handleRunRandomReplay}
              disabled={isRunningReplay}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold cursor-pointer flex items-center gap-1"
            >
              <Play className="w-3 h-3" />
              <span>{isRunningReplay ? 'جارٍ التشغيل...' : 'تشغيل 20 فترة عشوائية'}</span>
            </button>
            {replayReport && (
              <button
                type="button"
                onClick={handleExportReplayCsv}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] cursor-pointer"
              >
                CSV
              </button>
            )}
          </div>
        </div>

        {replayError && (
          <div className="p-2 rounded bg-rose-950/35 border border-rose-500/40 text-xs text-rose-200">
            {replayError}
          </div>
        )}

        {replayReport && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-900 border border-slate-800">
              <span
                className={`px-2.5 py-0.5 rounded font-bold text-xs border ${
                  replayReport.verdict === 'PASS'
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                    : 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                }`}
              >
                {replayReport.verdictLabelAr}
              </span>
              <span className="text-[10px] font-mono text-slate-400">
                {replayReport.dataSource === 'live' ? '🟢 بيانات حية' : '🟡 احتياطي'} · {replayReport.horizonPreset === 'swing' ? 'سوينغ 45–90ي' : 'قصير 14–30ي'} · seed={replayReport.seed}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-xs tabular-nums">
              <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">الفترات الرابحة</div>
                <div className="text-emerald-300 font-bold">{replayReport.winPeriodsPct}%</div>
              </div>
              <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">متوسط العائد</div>
                <div className={replayReport.avgReturnPct >= 0 ? 'text-emerald-300 font-bold' : 'text-rose-300 font-bold'}>
                  {replayReport.avgReturnPct}%
                </div>
              </div>
              <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">الوسيط</div>
                <div className="text-slate-100 font-bold">{replayReport.medianReturnPct}%</div>
              </div>
              <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">Profit Factor</div>
                <div className="text-sky-300 font-bold">{replayReport.overallProfitFactor}</div>
              </div>
              <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                <div className="font-sans text-[10px] text-slate-400">أسوأ تراجع</div>
                <div className="text-rose-400 font-bold">-{replayReport.worstDrawdownPct}%</div>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-800 rounded-lg max-h-56 overflow-y-auto">
              <table className="w-full text-[11px] text-right font-mono tabular-nums">
                <thead className="bg-slate-900 text-slate-400 font-sans sticky top-0">
                  <tr>
                    <th className="py-1.5 px-2">#</th>
                    <th className="py-1.5 px-2">الفترة</th>
                    <th className="py-1.5 px-2">النظام</th>
                    <th className="py-1.5 px-2 text-center">الصفقات</th>
                    <th className="py-1.5 px-2 text-center">العائد</th>
                    <th className="py-1.5 px-2 text-center">PF</th>
                    <th className="py-1.5 px-2 text-left">أقصى DD</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {replayReport.periods.map((p) => (
                    <tr key={p.periodIndex}>
                      <td className="py-1 px-2 text-slate-400">{p.periodIndex}</td>
                      <td className="py-1 px-2 text-slate-300">{p.startDate} ← {p.endDate}</td>
                      <td className="py-1 px-2 font-sans text-slate-300">{p.regimeLabelAr}</td>
                      <td className="py-1 px-2 text-center text-slate-300">{p.tradesCount}</td>
                      <td className={`py-1 px-2 text-center font-bold ${p.returnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {p.returnPct >= 0 ? '+' : ''}{p.returnPct}%
                      </td>
                      <td className="py-1 px-2 text-center text-sky-300">{p.profitFactor}</td>
                      <td className="py-1 px-2 text-left text-rose-400">-{p.maxDrawdownPct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
