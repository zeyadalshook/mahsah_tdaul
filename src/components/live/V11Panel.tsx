import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowDownToLine, Layers, ShieldCheck } from 'lucide-react';
import { saveCsv } from './trialExport';
import v11Url from '../../../reports/v11/v11-results.json?url';
import holdout8Url from '../../../reports/v11/holdout-basket8-results.json?url';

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

interface MonteCarloMetrics {
  paths: number;
  medianTotalPct: number;
  p5TotalPct: number;
  p95TotalPct: number;
  p95MaxDrawdownPct: number;
  var99WeeklyPct: number;
  cvar99WeeklyPct: number;
  probNegativeTotal: number;
}

interface DsrMetrics {
  observedSharpe: number;
  expectedMaxSharpe: number;
  deflatedSharpeProb: number;
  skewness: number;
  kurtosis: number;
}

interface CscvMetrics {
  slices: number;
  combinations: number;
  pbo: number;
  medianLogit: number;
  oosDegradationRate: number;
}

interface V11Row {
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
  costs?: number;
  slippage?: number;
  exposure: number;
  locks?: number;
  topCoin?: string;
  loco?: number;
  weekly: WeeklyMetrics;
  dsr: DsrMetrics;
  monteCarlo: MonteCarloMetrics;
  byRegime?: Record<string, { trades: number; pnl: number }>;
  bySleeve?: Record<string, { trades: number; pnl: number }>;
  v11BalMinusEngine95?: { low: number; high: number };
  v11BalMinus95?: { low: number; high: number };
}

interface V11Dataset {
  generatedAt: string;
  baskets4h: {
    scenario: string;
    symbols: string[];
    costBps: number;
    depth: number | null;
    cscv: CscvMetrics;
    results: V11Row[];
  }[];
  longHistory: {
    scenario: string;
    years: number;
    costBps: number;
    depth: number | null;
    cscv: CscvMetrics;
    results: V11Row[];
  }[];
}

interface Holdout8Dataset {
  generatedAt: string;
  fetchedAt: string;
  symbols: string[];
  substitutions: { dropped: string; reason: string; replacedWith: string }[];
  scenarios: {
    scenario: string;
    costBps: number;
    depth: number | null;
    cscv: CscvMetrics;
    results: V11Row[];
  }[];
}

const labels: Record<string, string> = {
  fixed: 'الاختراق الثابت (fixed)',
  v8: 'V8',
  v9: 'V9 الرسمي',
  v10_bal: 'V10 المتوازن (30%)',
  v11_cons: 'V11 المحافظ (Vol 10%)',
  v11_bal: 'V11 المتوازن (Vol 16%)',
  v11_bal_no_range: 'V11 المتوازن (دون الكم العرضي)',
  v11_act: 'V11 النشط (Vol 22%)',
};

const scenarioLabels: Record<string, string> = {
  core_2022_2025: 'الأساسية 7 • 2022–2025 (15bps)',
  core_cost30: 'الأساسية 7 • 30bps',
  core_cost50: 'الأساسية 7 • 50bps',
  core_impact_1x: 'الأساسية 7 • انزلاق 1x',
  core_thin_1pct: 'الأساسية 7 • سيولة 1%',
  core_2026: '2026 • الأساسية 7',
  top10_liquid_2022_2025: 'العشر الكبار Top-10 • 2022–2025',
  top10_liquid_cost30: 'العشر الكبار Top-10 • 30bps',
  top10_liquid_impact_1x: 'العشر الكبار Top-10 • انزلاق 1x',
  top10_liquid_2026: '2026 • العشر الكبار Top-10',
  holdout8_2022_2025: 'السلة 8 المعزولة • 2022–2025 (15bps)',
  holdout8_2022_2025_30bps: 'السلة 8 • 30bps',
  holdout8_2022_2025_50bps: 'السلة 8 • 50bps',
  holdout8_2022_2025_impact_1x: 'السلة 8 • انزلاق 1x',
  holdout8_2022_2025_thin_1pct: 'السلة 8 • سيولة ضحلة 1%',
  holdout8_2026: 'السلة 8 • عام 2026',
  bitstamp_btc_14_6y: 'Bitstamp BTC (14.65 سنة)',
  coinbase_trio_10y: 'Coinbase Trio (10.07 سنوات)',
  coinbase_trio_10y_slippage: 'Coinbase Trio + انزلاق 1x (10.07 سنوات)',
  cb_bs_xrp_9_7y: 'CB Trio + BS XRP (9.70 سنوات)',
  binance_6coin_8_2y: 'Binance 6-Coin (8.17 سنوات)',
};

const fmtSigned = (n: number, suffix = '') => `${n >= 0 ? '+' : ''}${n.toFixed(2)}${suffix}`;

export function V11Panel() {
  const [v11, setV11] = useState<V11Dataset | null>(null);
  const [holdout8, setHoldout8] = useState<Holdout8Dataset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'baskets' | 'long' | 'holdout'>('baskets');
  const [selBasket, setSelBasket] = useState('core_2022_2025');
  const [selHoldout, setSelHoldout] = useState('holdout8_2022_2025');

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch(v11Url).then(r => { if (!r.ok) throw Error(`HTTP ${r.status}`); return r.json(); }),
      fetch(holdout8Url).then(r => { if (!r.ok) throw Error(`HTTP ${r.status}`); return r.json(); }),
    ])
      .then(([d1, d2]: [V11Dataset, Holdout8Dataset]) => {
        if (!cancelled) { setV11(d1); setHoldout8(d2); }
      })
      .catch(() => {
        if (!cancelled) setError('تعذّر تحميل بيانات تقرير V11 All-Weather والسلة الثامنة المعزولة.');
      });
    return () => { cancelled = true; };
  }, []);

  if (error) return <section dir="rtl" className="p-4 text-rose-300 text-sm">{error}</section>;
  if (!v11 || !holdout8) return <section dir="rtl" className="p-4 text-slate-300 text-sm">جاري تحميل بيانات V11 All-Weather وCSCV/Monte Carlo…</section>;

  const basket = v11.baskets4h.find(b => b.scenario === selBasket) ?? v11.baskets4h[0];
  const h8 = holdout8.scenarios.find(s => s.scenario === selHoldout) ?? holdout8.scenarios[0];
  const v11BalRow = basket.results.find(r => r.id === 'v11_bal');

  const downloadCsv = (name: string, rows: V11Row[]) => {
    saveCsv(name, [
      'engine,total_pct,cagr_pct,max_dd_pct,sharpe,sortino,pf,exposure_pct,loco_usdt,wk_median_pct,wk_mean_pct,win_weeks_pct,worst_week_pct,dsr_prob,mc_var99_wk_pct',
      ...rows.map(r =>
        [
          r.id, r.total, r.cagr, r.maxDrawdown, r.sharpe, r.sortino, r.profitFactor ?? '',
          r.exposure, r.loco ?? '', r.weekly.medianWeeklyPct, r.weekly.meanWeeklyPct,
          r.weekly.winWeeksPct, r.weekly.worstWeekPct, r.dsr.deflatedSharpeProb, r.monteCarlo.var99WeeklyPct,
        ].join(','),
      ),
    ]);
  };

  return (
    <section dir="rtl" className="space-y-6 text-slate-200 text-sm">
      <header className="rounded-2xl border border-indigo-800/70 bg-slate-950/90 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-indigo-300">
              <ShieldCheck size={16} /> V11 All-Weather • متعدد الأكمام + Vol-Targeting + HRP + CSCV/PBO + Monte Carlo
            </div>
            <h1 className="text-xl sm:text-2xl font-bold mt-1 text-white">
              تقييم V11 All-Weather والعائد الأسبوعي + السلة الثامنة المعزولة (Holdout 8)
            </h1>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <a href="/hub" className="rounded-lg bg-indigo-500 hover:bg-indigo-400 px-3 py-2 font-bold text-slate-950">مركز القيادة المبسّط</a>
            <a href="/paper" className="rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2 font-bold text-emerald-300">الرصد الورقي الحي</a>
          </div>
        </div>
        <p className="text-xs leading-6 text-slate-300">
          يجمع <strong>V11 All-Weather</strong> ثلاثة أكمام متكاملة: (A) اتجاه واختراق `V10`، (B) ارتداد عرضي منضبط في `RANGING_CHOP` (هدف `+3.5%` أو `SMA20` ووقف زمني 5 أيام)، و(C) تشديد حماية الأرباح في الانهيارات، مع استهداف تقلب ديناميكي (`10% / 16% / 22%`) وتوزيع مخاطر هرمي (`HRP`). جميع الأرقام مقاسة بتكلفة حقيقية و0% فائدة نقدية.
        </p>
        <div className="flex flex-wrap gap-2 pt-1 text-xs">
          {[
            { id: 'baskets', label: 'العملات الكبرى وTop-10 (4h + أسبوعي + PBO)' },
            { id: 'long', label: 'التاريخ الطويل (8.17–14.65 سنة)' },
            { id: 'holdout', label: 'السلة الثامنة المعزولة (Single-Shot Holdout 8)' },
          ].map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id as any)}
              className={`rounded-lg px-3.5 py-2 font-bold cursor-pointer transition ${
                tab === t.id ? 'bg-indigo-400 text-slate-950' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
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
                التكلفة <bdi dir="ltr">{basket.costBps} bps</bdi> • احتمال الإفراط في الملاءمة (CSCV PBO):{' '}
                <strong className={basket.cscv.pbo <= 0.15 ? 'text-emerald-300' : 'text-amber-300'} dir="ltr">
                  {(basket.cscv.pbo * 100).toFixed(1)}%
                </strong>{' '}
                ({basket.cscv.combinations} توليفة)
              </p>
            </div>
            <button
              onClick={() => downloadCsv(`v11-${basket.scenario}.csv`, basket.results)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2 text-xs font-bold cursor-pointer"
            >
              <ArrowDownToLine size={14} /> تنزيل CSV
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5 text-xs">
            {v11.baskets4h.map(b => (
              <button
                key={b.scenario}
                onClick={() => setSelBasket(b.scenario)}
                className={`rounded-lg px-2.5 py-1.5 cursor-pointer ${
                  b.scenario === basket.scenario
                    ? 'bg-indigo-400 text-slate-950 font-bold'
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
                  <th className="p-2.5">متوسط/وسيط أسبوعي</th>
                  <th className="p-2.5">أسابيع رابحة / أسوأ أسبوع</th>
                  <th className="p-2.5">MC 99% VaR / DSR</th>
                  <th className="p-2.5">LOCO</th>
                </tr>
              </thead>
              <tbody>
                {basket.results.map(r => (
                  <tr
                    key={r.id}
                    className={`border-t border-slate-800 ${r.id === 'v11_bal' ? 'bg-indigo-950/35 font-semibold' : ''}`}
                  >
                    <th className="p-2.5">{labels[r.id] ?? r.id}</th>
                    <td className={`p-2.5 font-mono ${r.total >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">{fmtSigned(r.total, '%')}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{fmtSigned(r.cagr, '%')}</td>
                    <td className="p-2.5 font-mono text-rose-200" dir="ltr">{r.maxDrawdown.toFixed(2)}%</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.sharpe.toFixed(2)} / {r.sortino.toFixed(2)}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.profitFactor?.toFixed(2) ?? '—'}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.exposure.toFixed(2)}%</td>
                    <td className="p-2.5 font-mono text-sky-300" dir="ltr">
                      {fmtSigned(r.weekly.meanWeeklyPct, '%')} / {fmtSigned(r.weekly.medianWeeklyPct, '%')}
                    </td>
                    <td className="p-2.5 font-mono" dir="ltr">
                      {r.weekly.winWeeksPct.toFixed(1)}% / <span className="text-rose-300">{r.weekly.worstWeekPct.toFixed(2)}%</span>
                    </td>
                    <td className="p-2.5 font-mono text-slate-300" dir="ltr">
                      {r.monteCarlo.var99WeeklyPct.toFixed(2)}% / {(r.dsr.deflatedSharpeProb * 100).toFixed(0)}%
                    </td>
                    <td className={`p-2.5 font-mono ${(r.loco ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">
                      {r.loco != null ? fmtSigned(r.loco) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {v11BalRow?.bySleeve && (
            <div className="grid sm:grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5 space-y-1.5">
                <div className="font-bold text-indigo-300 flex items-center gap-1.5">
                  <Layers size={14} /> توزيع الأرباح حسب الكمّ (V11_BALANCED)
                </div>
                {Object.entries(v11BalRow.bySleeve).map(([k, v]) => (
                  <div key={k} className="flex justify-between border-t border-slate-800 pt-1.5">
                    <span>{k === 'trend_breakout' ? 'كمّ الاتجاه والاختراق (Sleeve A)' : 'كمّ السوق العرضي (Sleeve B)'}</span>
                    <span className="font-mono" dir="ltr">{v.trades} صفقات • {fmtSigned(v.pnl, ' USDT')}</span>
                  </div>
                ))}
              </div>
              {v11BalRow.byRegime && (
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5 space-y-1.5">
                  <div className="font-bold text-emerald-300">توزيع الصفقات حسب نظام السوق (V11_BALANCED)</div>
                  {Object.entries(v11BalRow.byRegime).map(([k, v]) => (
                    <div key={k} className="flex justify-between border-t border-slate-800 pt-1.5">
                      <span dir="ltr">{k}</span>
                      <span className="font-mono" dir="ltr">{v.trades} صفقات • {fmtSigned(v.pnl, ' USDT')}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'long' && (
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-950/75 p-4 sm:p-5">
          <h2 className="font-bold text-base text-white">التاريخ الطويل الحقيقي (8.17–14.65 سنة) + العائد الأسبوعي وMonte Carlo</h2>
          {v11.longHistory.map(lh => (
            <div key={lh.scenario} className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
              <div className="flex flex-wrap justify-between gap-2 text-xs">
                <strong className="text-sm text-indigo-300">{scenarioLabels[lh.scenario] ?? lh.scenario}</strong>
                <span className="text-slate-400" dir="ltr">{lh.years}y • PBO {(lh.cscv.pbo * 100).toFixed(1)}%</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs whitespace-nowrap tabular-nums">
                  <thead className="text-slate-400">
                    <tr>
                      <th className="py-2 pl-3">المحرك</th>
                      <th className="py-2 pl-3">الإجمالي</th>
                      <th className="py-2 pl-3">CAGR</th>
                      <th className="py-2 pl-3">أقصى DD</th>
                      <th className="py-2 pl-3">Sharpe / Calmar</th>
                      <th className="py-2 pl-3">متوسط أسبوعي</th>
                      <th className="py-2 pl-3">أسابيع رابحة</th>
                      <th className="py-2 pl-3">MC 99% VaR / P95 DD</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lh.results.map(r => (
                      <tr key={r.id} className={`border-t border-slate-800 ${r.id === 'v11_bal' ? 'bg-indigo-950/25 font-semibold' : ''}`}>
                        <th className="py-2 pl-3">{labels[r.id] ?? r.id}</th>
                        <td className="py-2 pl-3 font-mono text-emerald-300" dir="ltr">{fmtSigned(r.total, '%')}</td>
                        <td className="py-2 pl-3 font-mono" dir="ltr">{fmtSigned(r.cagr, '%')}</td>
                        <td className="py-2 pl-3 font-mono text-rose-200" dir="ltr">{r.maxDrawdown.toFixed(2)}%</td>
                        <td className="py-2 pl-3 font-mono" dir="ltr">{r.sharpe.toFixed(2)} / {r.calmar.toFixed(2)}</td>
                        <td className="py-2 pl-3 font-mono text-sky-300" dir="ltr">{fmtSigned(r.weekly.meanWeeklyPct, '%')}</td>
                        <td className="py-2 pl-3 font-mono" dir="ltr">{r.weekly.winWeeksPct.toFixed(1)}%</td>
                        <td className="py-2 pl-3 font-mono" dir="ltr">{r.monteCarlo.var99WeeklyPct.toFixed(2)}% / {r.monteCarlo.p95MaxDrawdownPct.toFixed(1)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'holdout' && (
        <div className="space-y-4 rounded-2xl border border-amber-800/60 bg-slate-950/80 p-4 sm:p-5">
          <div className="rounded-xl border border-amber-600/40 bg-amber-950/40 p-3.5 text-xs leading-6 text-amber-100 flex gap-2.5">
            <AlertTriangle size={18} className="text-amber-400 shrink-0 mt-0.5" />
            <div>
              <strong>السلة الثامنة المعزولة لمرة واحدة (Single-Shot Holdout 8):</strong> العملات السبع ({holdout8.symbols.join(', ')}) ثُبّتت مسبقاً في <code>V11_PROTOCOL_AR.md</code> بـ <strong>0 استبدالات</strong> و<strong>0 تقاطع</strong> مع الـ 49 عملة في السلال 1–7، وعُرضت نتائجها حرفياً دون أي تعديل بعد الرؤية.
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5 text-xs">
              {holdout8.scenarios.map(s => (
                <button
                  key={s.scenario}
                  onClick={() => setSelHoldout(s.scenario)}
                  className={`rounded-lg px-2.5 py-1.5 cursor-pointer ${
                    s.scenario === h8.scenario
                      ? 'bg-emerald-400 text-slate-950 font-bold'
                      : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
                  }`}
                >
                  {scenarioLabels[s.scenario] ?? s.scenario}
                </button>
              ))}
            </div>
            <button
              onClick={() => downloadCsv(`v11-${h8.scenario}.csv`, h8.results)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2 text-xs font-bold cursor-pointer"
            >
              <ArrowDownToLine size={14} /> تنزيل CSV
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs whitespace-nowrap tabular-nums">
              <thead className="bg-slate-900 text-slate-300">
                <tr>
                  <th className="p-2.5">المحرك</th>
                  <th className="p-2.5">الإجمالي</th>
                  <th className="p-2.5">أقصى DD</th>
                  <th className="p-2.5">Sharpe</th>
                  <th className="p-2.5">PF</th>
                  <th className="p-2.5">التعرض</th>
                  <th className="p-2.5">متوسط أسبوعي</th>
                  <th className="p-2.5">أسابيع رابحة</th>
                  <th className="p-2.5">LOCO</th>
                  <th className="p-2.5">فرق V11_BAL (95% CI)</th>
                </tr>
              </thead>
              <tbody>
                {h8.results.map(r => (
                  <tr key={r.id} className={`border-t border-slate-800 ${r.id === 'v11_bal' || r.id === 'v9' ? 'bg-slate-900/70 font-semibold' : ''}`}>
                    <th className="p-2.5">{labels[r.id] ?? r.id}</th>
                    <td className={`p-2.5 font-mono ${r.total >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">{fmtSigned(r.total, '%')}</td>
                    <td className="p-2.5 font-mono text-rose-200" dir="ltr">{r.maxDrawdown.toFixed(2)}%</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.sharpe.toFixed(2)}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.profitFactor?.toFixed(2) ?? '—'}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.exposure.toFixed(2)}%</td>
                    <td className="p-2.5 font-mono" dir="ltr">{fmtSigned(r.weekly.meanWeeklyPct, '%')}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.weekly.winWeeksPct.toFixed(1)}%</td>
                    <td className={`p-2.5 font-mono ${(r.loco ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">
                      {r.loco != null ? fmtSigned(r.loco) : '—'}
                    </td>
                    <td className="p-2.5 font-mono text-slate-400" dir="ltr">
                      {r.id === 'v11_bal'
                        ? 'المرجع'
                        : r.v11BalMinus95
                          ? `[${r.v11BalMinus95.low.toFixed(2)}%, ${r.v11BalMinus95.high.toFixed(2)}%]`
                          : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
