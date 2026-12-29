import React, { useEffect, useRef, useState } from 'react';
import {
  AreaSeries,
  ColorType,
  createChart,
  HistogramSeries,
  LineSeries,
  type Time,
} from 'lightweight-charts';
import type { V12LiveMark } from '../../../shared/paperAccount';

const chartBase = {
  layout: {
    background: { type: ColorType.Solid, color: '#090e17' },
    textColor: '#94a3b8',
    fontSize: 11,
  },
  grid: {
    vertLines: { color: '#1e293b' },
    horzLines: { color: '#1e293b' },
  },
  rightPriceScale: { borderColor: '#1e293b' },
  timeScale: { borderColor: '#1e293b', timeVisible: false },
};

function toDayTime(ms: number): Time {
  return new Date(ms).toISOString().slice(0, 10) as Time;
}

// 1) Synchronized Multi-Engine Live Equity Curve + Underwater Drawdown Toggle
export function LiveEquityComparisonChart({ marks }: { marks: V12LiveMark[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<'equity' | 'drawdown'>('equity');

  useEffect(() => {
    const el = containerRef.current;
    if (!el || marks.length === 0) return;
    const chart = createChart(el, { ...chartBase, width: el.clientWidth, height: 240 });

    // Deduplicate sorted UTC days (lightweight-charts requires strictly ascending unique dates)
    const byDay = new Map<string, V12LiveMark>();
    for (const m of marks) byDay.set(new Date(m.at).toISOString().slice(0, 10), m);
    const ordered = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, m]) => m);

    if (mode === 'equity') {
      const specs: { key: keyof Pick<V12LiveMark, 'v9' | 'v10Bal' | 'v11Bal' | 'v12Bal'>; color: string; title: string }[] = [
        { key: 'v9', color: '#22d3ee', title: 'V9' },
        { key: 'v10Bal', color: '#fbbf24', title: 'V10 المتوازن' },
        { key: 'v11Bal', color: '#818cf8', title: 'V11 النظيف' },
        { key: 'v12Bal', color: '#34d399', title: 'V12 الهجين' },
      ];
      for (const s of specs) {
        const series = chart.addSeries(LineSeries, { color: s.color, lineWidth: 2, title: s.title });
        series.setData(ordered.map(m => ({ time: toDayTime(m.at), value: Number(m[s.key].toFixed(2)) })));
      }
    } else {
      let peak = ordered[0].v12Bal;
      const ddData = ordered.map(m => {
        if (m.v12Bal > peak) peak = m.v12Bal;
        const dd = peak > 0 ? -((1 - m.v12Bal / peak) * 100) : 0;
        return { time: toDayTime(m.at), value: Number(dd.toFixed(3)) };
      });
      const area = chart.addSeries(AreaSeries, {
        lineColor: '#fb7185',
        topColor: 'rgba(251, 113, 133, 0.05)',
        bottomColor: 'rgba(251, 113, 133, 0.35)',
        lineWidth: 2,
        title: 'تراجع V12 (%)',
      });
      area.setData(ddData);
    }

    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0) chart.applyOptions({ width: el.clientWidth });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [marks, mode]);

  if (!marks.length) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 text-xs text-slate-400">
        يظهر منحنى حقوق الملكية المتزامن (`V9` / `V10` / `V11` / `V12`) ومنحنى التراجع تلقائياً بعد تسجيل أول يوم رصد مكتمل.
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-[#090e17] p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <strong className="text-slate-200">
            {mode === 'equity' ? 'منحنى الأداء الحي المتزامن (USDT)' : 'منحنى التراجع المائي (Underwater Drawdown %)'}
          </strong>
          {mode === 'equity' && (
            <span className="flex flex-wrap gap-2.5 text-[11px]">
              <span className="text-cyan-300">● V9</span>
              <span className="text-amber-300">● V10 المتوازن</span>
              <span className="text-indigo-300">● V11 النظيف</span>
              <span className="text-emerald-300">● V12 الهجين</span>
            </span>
          )}
        </div>
        <div className="flex gap-1.5">
          <button
            onClick={() => setMode('equity')}
            className={`px-2.5 py-1 rounded-md font-bold cursor-pointer ${mode === 'equity' ? 'bg-emerald-400 text-slate-950' : 'bg-slate-800 text-slate-300'}`}
          >
            الأداء الحي
          </button>
          <button
            onClick={() => setMode('drawdown')}
            className={`px-2.5 py-1 rounded-md font-bold cursor-pointer ${mode === 'drawdown' ? 'bg-rose-500 text-white' : 'bg-slate-800 text-slate-300'}`}
          >
            التراجع DD%
          </button>
        </div>
      </div>
      <div ref={containerRef} className="w-full" />
    </div>
  );
}

// 2) Weekly Returns Histogram (%)
export function WeeklyHistogramChart({
  title,
  weeklyReturns,
  compareLabel,
}: {
  title: string;
  weeklyReturns: number[];
  compareLabel?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !weeklyReturns.length) return;
    const chart = createChart(el, { ...chartBase, width: el.clientWidth, height: 210 });
    const hist = chart.addSeries(HistogramSeries, { priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
    const baseUtc = Date.UTC(2022, 0, 3);
    hist.setData(
      weeklyReturns.map((val, idx) => ({
        time: toDayTime(baseUtc + idx * 7 * 86_400_000),
        value: val,
        color: val > 0 ? '#34d399' : val < 0 ? '#fb7185' : '#475569',
      })),
    );
    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0) chart.applyOptions({ width: el.clientWidth });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [weeklyReturns]);

  if (!weeklyReturns.length) return null;
  return (
    <div className="rounded-xl border border-slate-800 bg-[#090e17] p-3.5 space-y-2">
      <div className="flex flex-wrap justify-between gap-2 text-xs">
        <strong className="text-slate-200">{title}</strong>
        {compareLabel && <span className="text-amber-300 font-mono" dir="ltr">{compareLabel}</span>}
      </div>
      <div ref={containerRef} className="w-full" />
    </div>
  );
}

// 3) Paper vs Testnet Slippage Drift Bar Chart (bps)
export function DriftBarChart({
  records,
}: {
  records: { recordedAt: number; slippageBps: number; symbol: string }[];
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !records.length) return;
    const chart = createChart(el, { ...chartBase, width: el.clientWidth, height: 190 });
    const hist = chart.addSeries(HistogramSeries, { priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
    const ordered = [...records].reverse();
    const startSec = Math.floor(Date.UTC(2026, 0, 1) / 1000);
    hist.setData(
      ordered.map((r, idx) => ({
        time: (startSec + idx * 3600) as Time,
        value: r.slippageBps,
        color: Math.abs(r.slippageBps) > 25 ? '#fb7185' : r.slippageBps > 10 ? '#fbbf24' : '#38bdf8',
      })),
    );
    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0) chart.applyOptions({ width: el.clientWidth });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [records]);

  if (!records.length) return null;
  return (
    <div className="rounded-xl border border-slate-800 bg-[#090e17] p-3.5 space-y-2">
      <div className="flex justify-between text-xs">
        <strong className="text-sky-300">مخطط فجوة الانزلاق الفعلي (Paper vs Testnet Drift — bps)</strong>
        <span className="text-slate-400">أزرق ≤ 10 bps • أصفر ≤ 25 bps • أحمر &gt; 25 bps</span>
      </div>
      <div ref={containerRef} className="w-full" />
    </div>
  );
}
