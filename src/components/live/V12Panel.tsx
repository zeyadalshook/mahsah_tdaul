import React, { useEffect, useState } from 'react';
import { ArrowDownToLine, ShieldCheck, Trophy } from 'lucide-react';
import { saveCsv } from './trialExport';
import v12Url from '../../../reports/v12/v12-results.json?url';

const LiveCharts = React.lazy(() => import('../v11/LiveCharts').then(m => ({ default: m.WeeklyHistogramChart })));

interface WeeklyMetrics {
  weeks: number;
  medianWeeklyPct: number;
  meanWeeklyPct: number;
  winWeeksPct: number;
  bestWeekPct: number;
  worstWeekPct: number;
  p5WeeklyPct: number;
  p95WeeklyPct: number;
  sortino: number;
}

interface V12Row {
  id: string;
  net?: number;
  total: number;
  cagr: number;
  maxDrawdown: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  closed: number;
  winPct: number;
  profitFactor: number | null;
  exposure: number;
  missedMaker?: number;
  loco?: number;
  weekly: WeeklyMetrics;
  weeklySeries?: number[];
  dsr: { deflatedSharpeProb: number };
  monteCarlo: { var99WeeklyPct: number; cvar99WeeklyPct: number; p95MaxDrawdownPct: number };
  v12BalMinusEngine95?: { low: number; high: number };
}

interface V12Dataset {
  generatedAt: string;
  baskets4h: {
    scenario: string;
    symbols: string[];
    costBps: number;
    depth: number | null;
    maker: boolean;
    cscv: { combinations: number; pbo: number };
    results: V12Row[];
  }[];
  walkForward: Record<string, { window: string; engines: Record<string, { returnPct: number; maxDdPct: number }> }[]>;
  longHistory: {
    scenario: string;
    years: number;
    costBps: number;
    depth: number | null;
    cscv: { pbo: number };
    results: V12Row[];
  }[];
}

const labels: Record<string, string> = {
  v9: 'V9 الرسمي',
  v10_bal: 'V10 المتوازن (30%)',
  v11_bal_no_range: 'V11 المتوازن (دون RSI2)',
  v12_cons: 'V12 المحافظ (Vol 24%)',
  v12_bal: 'V12 المتوازن الهجين (Vol 36%)',
  v12_bal_no_leader: 'V12 المتوازن (دون تركيز القادة)',
  v12_bal_no_hrp: 'V12 المتوازن (دون HRP/Vol)',
  v12_act: 'V12 النشط الهجين (Vol 48%)',
};

const scenarioLabels: Record<string, string> = {
  core_2022_2025: 'الأساسية 7 • 2022–2025 (15bps)',
  core_cost30: 'الأساسية 7 • 30bps',
  core_cost50: 'الأساسية 7 • 50bps',
  core_impact_1x: 'الأساسية 7 • انزلاق 1x',
  core_thin_1pct: 'الأساسية 7 • سيولة 1%',
  core_maker_6bps: 'الأساسية 7 • Maker 6bps',
  core_2026: '2026 • الأساسية 7',
  top10_liquid_2022_2025: 'Top-10 Liquid • 2022–2025',
  top10_liquid_cost30: 'Top-10 Liquid • 30bps',
  top10_liquid_impact_1x: 'Top-10 Liquid • انزلاق 1x',
  top10_liquid_maker_6bps: 'Top-10 Liquid • Maker 6bps',
  top10_liquid_2026: '2026 • Top-10 Liquid',
  bitstamp_btc_14_6y: 'Bitstamp BTC (14.65 سنة)',
  coinbase_trio_10y: 'Coinbase Trio (10.07 سنوات)',
  coinbase_trio_10y_slippage: 'Coinbase Trio + انزلاق 1x',
  cb_bs_xrp_9_7y: 'CB Trio + BS XRP (9.70 سنوات)',
  binance_6coin_8_2y: 'Binance 6-Coin (8.17 سنوات)',
};

const fmtSigned = (n: number, s = '') => `${n >= 0 ? '+' : ''}${n.toFixed(2)}${s}`;

export function V12Panel() {
  const [data, setData] = useState<V12Dataset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'baskets' | 'wf' | 'long'>('baskets');
  const [sel, setSel] = useState('core_2022_2025');

  useEffect(() => {
    let cancelled = false;
    fetch(v12Url)
      .then(r => { if (!r.ok) throw Error(`HTTP ${r.status}`); return r.json(); })
      .then((json: V12Dataset) => { if (!cancelled) setData(json); })
      .catch(() => { if (!cancelled) setError('تعذّر تحميل بيانات تقرير V12 Hybrid Champion.'); });
    return () => { cancelled = true; };
  }, []);

  if (error) return <section dir="rtl" className="p-4 text-rose-300 text-sm">{error}</section>;
  if (!data) return <section dir="rtl" className="p-4 text-slate-300 text-sm">جاري تحميل نتائج V12 Hybrid Champion…</section>;

  const basket = data.baskets4h.find(b => b.scenario === sel) ?? data.baskets4h[0];
  const v12BalRow = basket.results.find(r => r.id === 'v12_bal');
  const v10BalRow = basket.results.find(r => r.id === 'v10_bal');

  const downloadCsv = (rows: V12Row[]) => {
    saveCsv(`v12-${basket.scenario}.csv`, [
      'engine,total_pct,cagr_pct,max_dd_pct,sharpe,sortino,calmar,pf,exposure_pct,loco_usdt,wk_mean_pct,win_weeks_pct,worst_wk_pct,dsr,mc_var99',
      ...rows.map(r =>
        [
          r.id, r.total, r.cagr, r.maxDrawdown, r.sharpe, r.sortino, r.calmar,
          r.profitFactor ?? '', r.exposure, r.loco ?? '', r.weekly.meanWeeklyPct,
          r.weekly.winWeeksPct, r.weekly.worstWeekPct, r.dsr.deflatedSharpeProb, r.monteCarlo.var99WeeklyPct,
        ].join(','),
      ),
    ]);
  };

  return (
    <section dir="rtl" className="space-y-6 text-slate-200 text-sm">
      <header className="rounded-2xl border border-emerald-800/70 bg-slate-950/90 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
              <Trophy size={16} /> V12 Hybrid Champion • Crypto Vol-Targeting + HRP + Leader Concentration + Maker Simulation
            </div>
            <h1 className="text-xl sm:text-2xl font-bold mt-1 text-white">
              تقييم المحرك الهجين V12 (مقابل V9 وV10_BALANCED وV11 النظيف)
            </h1>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <a href="/hub" className="rounded-lg bg-emerald-400 hover:bg-emerald-300 px-3 py-2 font-bold text-slate-950">مركز القيادة</a>
            <a href="/paper" className="rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2 font-bold text-slate-200">الورقي الحي</a>
          </div>
        </div>
        <p className="text-xs leading-6 text-slate-300">
          يجمع <strong>V12</strong> نواة إشارات <code>V10</code> المثبتة (بعد إسقاط <code>RSI2/Z20</code> الفاشل)، معايرة تقلب مخصّصة للكريبتو (<code>24% / 36% / 48%</code>)، توزيع مخاطر <code>HRP</code>، تركيز القادة في <code>Top-10 Liquid</code>، وتشديد حماية الأرباح في الانهيارات — مع اختبار <code>Maker 6 bps</code> الواقعي و<code>Walk-Forward</code> و<code>CSCV/PBO</code>.
        </p>
        <div className="flex flex-wrap gap-2 pt-1 text-xs">
          {[
            { id: 'baskets', label: 'المجموعات الكبرى + Maker/Taker (4h)' },
            { id: 'wf', label: 'Walk-Forward Rolling OOS (2024–2025)' },
            { id: 'long', label: 'التاريخ الطويل (8.17–14.65 سنة)' },
          ].map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id as any)}
              className={`rounded-lg px-3.5 py-2 font-bold cursor-pointer ${
                tab === t.id ? 'bg-emerald-400 text-slate-950' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      {tab === 'baskets' && (
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-950/75 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-bold text-base text-white">{scenarioLabels[basket.scenario] ?? basket.scenario}</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                التكلفة <bdi dir="ltr">{basket.costBps} bps</bdi> • CSCV PBO:{' '}
                <strong className={basket.cscv.pbo <= 0.2 ? 'text-emerald-300' : 'text-amber-300'} dir="ltr">
                  {(basket.cscv.pbo * 100).toFixed(1)}%
                </strong>
                {basket.maker && ' • وضع Maker السلبي (يلغي الدخول عند قفز السعر > 2%)'}
              </p>
            </div>
            <button
              onClick={() => downloadCsv(basket.results)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2 text-xs font-bold cursor-pointer"
            >
              <ArrowDownToLine size={14} /> تنزيل CSV
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5 text-xs">
            {data.baskets4h.map(b => (
              <button
                key={b.scenario}
                onClick={() => setSel(b.scenario)}
                className={`rounded-lg px-2.5 py-1.5 cursor-pointer ${
                  b.scenario === basket.scenario
                    ? 'bg-emerald-400 text-slate-950 font-bold'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
                }`}
              >
                {scenarioLabels[b.scenario] ?? b.scenario}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs whitespace-nowrap tabular-nums">
              <thead className="bg-slate-900 text-slate-300">
                <tr>
                  <th className="p-2.5">المحرك</th>
                  <th className="p-2.5">الإجمالي</th>
                  <th className="p-2.5">CAGR</th>
                  <th className="p-2.5">أقصى DD</th>
                  <th className="p-2.5">Sharpe / Sortino</th>
                  <th className="p-2.5">PF</th>
                  <th className="p-2.5">التعرض</th>
                  <th className="p-2.5">متوسط أسبوعي / أسابيع رابحة</th>
                  <th className="p-2.5">أسوأ أسبوع / VaR99</th>
                  <th className="p-2.5">DSR</th>
                  <th className="p-2.5">LOCO</th>
                </tr>
              </thead>
              <tbody>
                {basket.results.map(r => (
                  <tr
                    key={r.id}
                    className={`border-t border-slate-800 ${r.id === 'v12_bal' || r.id === 'v10_bal' ? 'bg-emerald-950/25 font-semibold' : ''}`}
                  >
                    <th className="p-2.5">{labels[r.id] ?? r.id}</th>
                    <td className={`p-2.5 font-mono ${r.total >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">{fmtSigned(r.total, '%')}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{fmtSigned(r.cagr, '%')}</td>
                    <td className="p-2.5 font-mono text-rose-200" dir="ltr">{r.maxDrawdown.toFixed(2)}%</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.sharpe.toFixed(2)} / {r.sortino.toFixed(2)}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.profitFactor?.toFixed(2) ?? '—'}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.exposure.toFixed(2)}%</td>
                    <td className="p-2.5 font-mono text-sky-300" dir="ltr">
                      {fmtSigned(r.weekly.meanWeeklyPct, '%')} / {r.weekly.winWeeksPct.toFixed(1)}%
                    </td>
                    <td className="p-2.5 font-mono text-rose-300" dir="ltr">
                      {r.weekly.worstWeekPct.toFixed(2)}% / {r.monteCarlo.var99WeeklyPct.toFixed(2)}%
                    </td>
                    <td className="p-2.5 font-mono" dir="ltr">{(r.dsr.deflatedSharpeProb * 100).toFixed(0)}%</td>
                    <td className={`p-2.5 font-mono ${(r.loco ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">
                      {r.loco != null ? fmtSigned(r.loco) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {v12BalRow?.weeklySeries && (
            <React.Suspense fallback={<p className="text-xs text-slate-400">تحميل الرسم البياني الأسبوعي…</p>}>
              <LiveCharts
                title={`توزيع العوائد الأسبوعية — ${labels.v12_bal} (${v12BalRow.weekly.weeks} أسبوعاً)`}
                weeklyReturns={v12BalRow.weeklySeries}
                compareLabel={v10BalRow ? `V10 المتوازن: ${fmtSigned(v10BalRow.total, '%')}` : undefined}
              />
            </React.Suspense>
          )}
        </div>
      )}

      {tab === 'wf' && (
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-950/75 p-4 sm:p-5">
          <h2 className="font-bold text-base text-white flex items-center gap-2">
            <ShieldCheck size={16} className="text-emerald-300" /> اختبار Walk-Forward Rolling OOS (نوافذ 6 أشهر متتابعة 2024–2025)
          </h2>
          {Object.entries(data.walkForward).map(([key, wins]) => (
            <div key={key} className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
              <strong className="text-sm text-emerald-300">{scenarioLabels[key] ?? key}</strong>
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs whitespace-nowrap tabular-nums">
                  <thead className="text-slate-400">
                    <tr>
                      <th className="py-2 pl-3">النافذة الزمنية</th>
                      {['v9', 'v10_bal', 'v11_bal_no_range', 'v12_cons', 'v12_bal', 'v12_act'].map(id => (
                        <th key={id} className="py-2 pl-3">{labels[id] ?? id}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {wins.map(w => (
                      <tr key={w.window} className="border-t border-slate-800">
                        <th className="py-2 pl-3 font-mono" dir="ltr">{w.window}</th>
                        {['v9', 'v10_bal', 'v11_bal_no_range', 'v12_cons', 'v12_bal', 'v12_act'].map(id => {
                          const m = w.engines[id];
                          return (
                            <td key={id} className={`py-2 pl-3 font-mono ${m.returnPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">
                              {fmtSigned(m.returnPct, '%')} <span className="text-slate-400">(DD {m.maxDdPct}%)</span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'long' && (
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-950/75 p-4 sm:p-5">
          <h2 className="font-bold text-base text-white">التاريخ الطويل الحقيقي (8.17 إلى 14.65 سنة — 2012 إلى 2026)</h2>
          {data.longHistory.map(lh => (
            <div key={lh.scenario} className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
              <div className="flex justify-between text-xs">
                <strong className="text-sm text-emerald-300">{scenarioLabels[lh.scenario] ?? lh.scenario}</strong>
                <span className="text-slate-400" dir="ltr">{lh.years}y • PBO {(lh.cscv.pbo * 100).toFixed(1)}%</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs whitespace-nowrap tabular-nums">
                  <thead className="text-slate-400">
                    <tr>
                      <th className="py-2 pl-3">المستوى</th>
                      <th className="py-2 pl-3">الإجمالي</th>
                      <th className="py-2 pl-3">CAGR</th>
                      <th className="py-2 pl-3">أقصى DD</th>
                      <th className="py-2 pl-3">Sharpe / Calmar</th>
                      <th className="py-2 pl-3">PF</th>
                      <th className="py-2 pl-3">متوسط أسبوعي</th>
                      <th className="py-2 pl-3">MC 99% VaR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lh.results.map(r => (
                      <tr key={r.id} className={`border-t border-slate-800 ${r.id === 'v12_bal' ? 'bg-emerald-950/25 font-semibold' : ''}`}>
                        <th className="py-2 pl-3">{labels[r.id] ?? r.id}</th>
                        <td className="py-2 pl-3 font-mono text-emerald-300" dir="ltr">{fmtSigned(r.total, '%')}</td>
                        <td className="py-2 pl-3 font-mono" dir="ltr">{fmtSigned(r.cagr, '%')}</td>
                        <td className="py-2 pl-3 font-mono text-rose-200" dir="ltr">{r.maxDrawdown.toFixed(2)}%</td>
                        <td className="py-2 pl-3 font-mono" dir="ltr">{r.sharpe.toFixed(2)} / {r.calmar.toFixed(2)}</td>
                        <td className="py-2 pl-3 font-mono" dir="ltr">{r.profitFactor?.toFixed(2) ?? '—'}</td>
                        <td className="py-2 pl-3 font-mono text-sky-300" dir="ltr">{fmtSigned(r.weekly.meanWeeklyPct, '%')}</td>
                        <td className="py-2 pl-3 font-mono text-rose-300" dir="ltr">{r.monteCarlo.var99WeeklyPct.toFixed(2)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
