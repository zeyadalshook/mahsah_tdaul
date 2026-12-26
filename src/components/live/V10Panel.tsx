import React, { useEffect, useState } from 'react';
import { ArrowDownToLine, ShieldCheck, AlertTriangle } from 'lucide-react';
import { saveCsv } from './trialExport';
import tiersUrl from '../../../reports/v10/v10-tiers-4h-and-long.json?url';
import holdoutUrl from '../../../reports/v10/holdout-basket7-results.json?url';

interface Basket4hRow {
  id: string;
  net: number;
  total: number;
  cagr: number;
  maxDrawdown: number;
  sharpe: number;
  calmar: number;
  closed: number;
  winPct: number;
  profitFactor: number | null;
  costs: number;
  slippage: number;
  exposure: number;
  locks: number;
  topCoin: string;
  loco: number;
  annual: Record<string, number>;
  v10BalMinusEngine95?: { low: number; high: number };
  v10BalMinus95?: { low: number; high: number };
  v9Minus95?: { low: number; high: number };
}

interface TiersDataset {
  generatedAt: string;
  baskets4h: {
    scenario: string;
    symbols: string[];
    costBps: number;
    depth: number | null;
    results: Basket4hRow[];
  }[];
  longHistory: {
    scenario: string;
    years: number;
    costBps: number;
    depth: number | null;
    results: {
      id: string;
      total: number;
      cagr: number;
      maxDrawdown: number;
      sharpe: number;
      calmar: number;
      closed: number;
      winPct: number;
      profitFactor: number | null;
      exposure: number;
    }[];
  }[];
}

interface HoldoutDataset {
  generatedAt: string;
  fetchedAt: string;
  symbols: string[];
  substitutions: { dropped: string; reason: string; replacedWith: string }[];
  scenarios: {
    scenario: string;
    costBps: number;
    depth: number | null;
    results: Basket4hRow[];
  }[];
}

const engineLabels: Record<string, string> = {
  fixed: 'الاختراق الثابت (fixed)',
  v1: 'المتكيّف الأول (V1)',
  v3: 'المتكيّف الثالث (V3)',
  v6: 'المتكيّف السادس (V6)',
  v8: 'المتكيّف الثامن (V8)',
  v9: 'V9 الرسمي',
  v9_fixed: 'V9 بحماية الثلث',
  v10_cons: 'V10 المحافظ (15%)',
  v10_bal: 'V10 المتوازن (30%)',
  v10_act: 'V10 النشط (45%)',
};

const basketLabels: Record<string, string> = {
  core_2022_2025: 'الأساسية 2022–2025 (15bps)',
  core_cost30: 'الأساسية 30bps',
  core_cost50: 'الأساسية 50bps',
  core_impact_1x: 'الأساسية + انزلاق 1x',
  core_thin_1pct: 'الأساسية + سيولة 1%',
  alternate_2022_2025: 'الثانية 2022–2025',
  third_2022_2025: 'الثالثة 2022–2025',
  fourth_2022_2025: 'الرابعة 2022–2025',
  fifth_2022_2025: 'الخامسة 2022–2025',
  sixth_2022_2025: 'السادسة 2022–2025',
  core_2026: '2026 • الأساسية',
  alternate_2026: '2026 • الثانية',
  third_2026: '2026 • الثالثة',
  fourth_2026: '2026 • الرابعة',
  fifth_2026: '2026 • الخامسة',
  sixth_2026: '2026 • السادسة',
};

const holdoutLabels: Record<string, string> = {
  holdout7_2022_2025: 'السلة 7 • 2022–2025 (15bps)',
  holdout7_2022_2025_30bps: 'السلة 7 • 30bps',
  holdout7_2022_2025_50bps: 'السلة 7 • 50bps',
  holdout7_2022_2025_impact_1x: 'السلة 7 • انزلاق 1x',
  holdout7_2022_2025_thin_1pct: 'السلة 7 • سيولة ضحلة 1%',
  holdout7_2026: 'السلة 7 • عام 2026 (15bps)',
};

const longLabels: Record<string, string> = {
  bitstamp_btc_14_6y: 'Bitstamp BTC (14.65 سنة)',
  coinbase_trio_10y: 'Coinbase Trio BTC+ETH+LTC (10.07 سنوات)',
  coinbase_trio_10y_slippage: 'Coinbase Trio + انزلاق 1x (10.07 سنوات)',
  cb_bs_xrp_9_7y: 'Coinbase Trio + Bitstamp XRP (9.70 سنوات)',
  binance_6coin_8_2y: 'Binance 6-Coin (8.17 سنوات)',
};

const fmtSigned = (n: number, suffix = '') => `${n >= 0 ? '+' : ''}${n.toFixed(2)}${suffix}`;

export function V10Panel() {
  const [tiers, setTiers] = useState<TiersDataset | null>(null);
  const [holdout, setHoldout] = useState<HoldoutDataset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<'baskets' | 'long' | 'holdout'>('baskets');
  const [selectedBasket, setSelectedBasket] = useState('core_2022_2025');
  const [selectedHoldout, setSelectedHoldout] = useState('holdout7_2022_2025');

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch(tiersUrl).then(r => { if (!r.ok) throw Error(`HTTP ${r.status}`); return r.json(); }),
      fetch(holdoutUrl).then(r => { if (!r.ok) throw Error(`HTTP ${r.status}`); return r.json(); }),
    ])
      .then(([tData, hData]: [TiersDataset, HoldoutDataset]) => {
        if (!cancelled) {
          setTiers(tData);
          setHoldout(hData);
        }
      })
      .catch(() => {
        if (!cancelled) setError('تعذّر تحميل بيانات تقرير V10 واختبار السلة السابعة المعزولة.');
      });
    return () => { cancelled = true; };
  }, []);

  if (error) return <section dir="rtl" className="p-4 text-rose-300 text-sm">{error}</section>;
  if (!tiers || !holdout) return <section dir="rtl" className="p-4 text-slate-300 text-sm">جاري تحميل نتائج V10 والسلة السابعة المعزولة…</section>;

  const activeBasket = tiers.baskets4h.find(b => b.scenario === selectedBasket) ?? tiers.baskets4h[0];
  const activeHoldout = holdout.scenarios.find(s => s.scenario === selectedHoldout) ?? holdout.scenarios[0];

  const downloadRowsCsv = (filename: string, rows: Basket4hRow[]) => {
    saveCsv(filename, [
      'engine,total_pct,cagr_pct,max_dd_pct,sharpe,calmar,profit_factor,closed,exposure_pct,loco_usdt',
      ...rows.map(r =>
        [r.id, r.total, r.cagr, r.maxDrawdown, r.sharpe, r.calmar, r.profitFactor ?? '', r.closed, r.exposure, r.loco].join(','),
      ),
    ]);
  };

  return (
    <section dir="rtl" className="space-y-6 text-slate-200 text-sm">
      <header className="rounded-2xl border border-emerald-900/70 bg-slate-950/90 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
              <ShieldCheck size={16} /> بحث وقياس ورقي فقط • DRY_RUN=true • دون تعديل محركات V1–V9
            </div>
            <h1 className="text-xl sm:text-2xl font-bold mt-1 text-white">
              تقييم الإصدار العاشر (V10) + اختبار السلة السابعة المعزولة (Single-Shot Holdout)
            </h1>
          </div>
          <a href="/paper" className="rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2 text-xs font-bold text-emerald-300">
            العودة إلى الرصد الورقي الحي /paper
          </a>
        </div>
        <p className="text-xs leading-6 text-slate-300">
          يعتمد <strong>V10 النظيف</strong> توليفة <code>adaptiveCap + fixedFloor</code> (سقف دخول متكيّف مع حجم السلة وتقلب العملة + حماية الثلث الثابتة) مع استبعاد حد السيولة الدولاري الجامد <code>$25M</code> الذي أثبتت تجارب العزل فشله.
          أُجري اختبار خارج العينة لمرة واحدة على <strong>7 عملات جديدة كلياً</strong> (<code>{holdout.symbols.join(', ')}</code>) دون أي تعديل لاحق للمعاملات.
        </p>

        <div className="flex flex-wrap gap-2 pt-1 text-xs">
          {[
            { id: 'baskets', label: 'المستويات الثلاثة (4h • 6 مجموعات)' },
            { id: 'long', label: 'التاريخ الطويل الحقيقي (8.17–14.65 سنة)' },
            { id: 'holdout', label: 'السلة السابعة المعزولة (Single-Shot Holdout)' },
          ].map(t => (
            <button
              key={t.id}
              onClick={() => setSection(t.id as any)}
              className={`rounded-lg px-3.5 py-2 font-bold cursor-pointer transition ${
                section === t.id
                  ? 'bg-emerald-500 text-slate-950'
                  : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      {section === 'baskets' && (
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-950/75 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-bold text-base text-white">المجموعات الست الرسمية على محرك observe() بتأكيد 4h</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                السلة: <bdi dir="ltr">{activeBasket.symbols.join(', ')}</bdi> • التكلفة <bdi dir="ltr">{activeBasket.costBps} bps</bdi>
                {activeBasket.depth != null && <> • عمق السيولة <bdi dir="ltr">{activeBasket.depth}</bdi></>}
              </p>
            </div>
            <button
              onClick={() => downloadRowsCsv(`v10-${activeBasket.scenario}.csv`, activeBasket.results)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2 text-xs font-bold cursor-pointer"
            >
              <ArrowDownToLine size={14} /> تنزيل CSV
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5 text-xs">
            {tiers.baskets4h.map(b => (
              <button
                key={b.scenario}
                onClick={() => setSelectedBasket(b.scenario)}
                className={`rounded-lg px-2.5 py-1.5 cursor-pointer ${
                  b.scenario === activeBasket.scenario
                    ? 'bg-amber-400 text-slate-950 font-bold'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
                }`}
              >
                {basketLabels[b.scenario] ?? b.scenario}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs whitespace-nowrap tabular-nums">
              <thead className="bg-slate-900 text-slate-300">
                <tr>
                  <th className="p-2.5">المحرك</th>
                  <th className="p-2.5">العائد</th>
                  <th className="p-2.5">CAGR</th>
                  <th className="p-2.5">أقصى تراجع</th>
                  <th className="p-2.5">Sharpe</th>
                  <th className="p-2.5">Calmar</th>
                  <th className="p-2.5">PF</th>
                  <th className="p-2.5">صفقات</th>
                  <th className="p-2.5">التعرض</th>
                  <th className="p-2.5">LOCO (USDT)</th>
                  <th className="p-2.5">فرق V10_BAL (95% CI)</th>
                </tr>
              </thead>
              <tbody>
                {activeBasket.results.map(r => (
                  <tr
                    key={r.id}
                    className={`border-t border-slate-800 ${r.id === 'v10_bal' ? 'bg-amber-950/30 font-semibold' : ''}`}
                  >
                    <th className="p-2.5">{engineLabels[r.id] ?? r.id}</th>
                    <td className={`p-2.5 font-mono ${r.total >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">{fmtSigned(r.total, '%')}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{fmtSigned(r.cagr, '%')}</td>
                    <td className="p-2.5 font-mono text-rose-200" dir="ltr">{r.maxDrawdown.toFixed(2)}%</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.sharpe.toFixed(2)}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.calmar.toFixed(2)}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.profitFactor?.toFixed(3) ?? '—'}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.closed}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.exposure.toFixed(2)}%</td>
                    <td className={`p-2.5 font-mono ${r.loco >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">{fmtSigned(r.loco)}</td>
                    <td className="p-2.5 font-mono text-slate-400" dir="ltr">
                      {r.id === 'v10_bal'
                        ? 'المرجع'
                        : r.v10BalMinusEngine95
                          ? `[${r.v10BalMinusEngine95.low.toFixed(2)}%, ${r.v10BalMinusEngine95.high.toFixed(2)}%]`
                          : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === 'long' && (
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-950/75 p-4 sm:p-5">
          <div>
            <h2 className="font-bold text-base text-white">التاريخ الطويل الحقيقي (8.17 إلى 14.65 سنة — 2012 إلى 2026)</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              بيانات تاريخية حقيقية يومية (Bitstamp BTC، Coinbase Trio، Bitstamp XRP، وBinance 6-coin) بتكلفة 15 bps واختبار انزلاق 1x.
            </p>
          </div>
          <div className="grid gap-4">
            {tiers.longHistory.map(lh => (
              <div key={lh.scenario} className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                <div className="flex flex-wrap justify-between gap-2">
                  <strong className="text-sm text-emerald-300">{longLabels[lh.scenario] ?? lh.scenario}</strong>
                  <span className="text-xs text-slate-400" dir="ltr">
                    {lh.years}y • {lh.costBps} bps{lh.depth ? ` • impact ${lh.depth}x` : ''}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs whitespace-nowrap tabular-nums">
                    <thead className="text-slate-400">
                      <tr>
                        <th className="py-2 pl-3">المستوى</th>
                        <th className="py-2 pl-3">العائد الإجمالي</th>
                        <th className="py-2 pl-3">CAGR</th>
                        <th className="py-2 pl-3">أقصى تراجع</th>
                        <th className="py-2 pl-3">Sharpe</th>
                        <th className="py-2 pl-3">Calmar</th>
                        <th className="py-2 pl-3">PF</th>
                        <th className="py-2 pl-3">التعرض</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lh.results.map(r => (
                        <tr key={r.id} className={`border-t border-slate-800 ${r.id === 'v10_bal' ? 'bg-amber-950/25 font-semibold' : ''}`}>
                          <th className="py-2 pl-3">{engineLabels[r.id] ?? r.id}</th>
                          <td className="py-2 pl-3 font-mono text-emerald-300" dir="ltr">{fmtSigned(r.total, '%')}</td>
                          <td className="py-2 pl-3 font-mono" dir="ltr">{fmtSigned(r.cagr, '%')}</td>
                          <td className="py-2 pl-3 font-mono text-rose-200" dir="ltr">{r.maxDrawdown.toFixed(2)}%</td>
                          <td className="py-2 pl-3 font-mono" dir="ltr">{r.sharpe.toFixed(2)}</td>
                          <td className="py-2 pl-3 font-mono" dir="ltr">{r.calmar.toFixed(2)}</td>
                          <td className="py-2 pl-3 font-mono" dir="ltr">{r.profitFactor?.toFixed(3) ?? '—'}</td>
                          <td className="py-2 pl-3 font-mono" dir="ltr">{r.exposure.toFixed(2)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {section === 'holdout' && (
        <div className="space-y-4 rounded-2xl border border-amber-800/60 bg-slate-950/80 p-4 sm:p-5">
          <div className="rounded-xl border border-amber-600/40 bg-amber-950/40 p-3.5 text-xs leading-6 text-amber-100 flex gap-2.5">
            <AlertTriangle size={18} className="text-amber-400 shrink-0 mt-0.5" />
            <div>
              <strong>إفصاح النزاهة العلمية (Single-Shot Holdout):</strong> العملات السبع ({holdout.symbols.join(', ')}) ثُبّتت مسبقاً قبل جلب البيانات بـ <strong>0 استبدالات</strong> و<strong>0 تقاطع</strong> مع الـ 42 عملة السابقة.
              أثبت الاختبار تعميماً إيجابياً وحماية قوية ضد الانهيارات مقارنة بـ <code>fixed</code> (−3.10%)، <strong>لكنه أثبت أيضاً أن العائد على العملات المتوسطة ضئيل (0.6%–1.5% سنوياً) ويتلاشى مع السيولة الضحلة</strong>؛ لذا يجب حصر التشغيل الحي في العملات السبع الكبرى فقط.
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5 text-xs">
              {holdout.scenarios.map(s => (
                <button
                  key={s.scenario}
                  onClick={() => setSelectedHoldout(s.scenario)}
                  className={`rounded-lg px-2.5 py-1.5 cursor-pointer ${
                    s.scenario === activeHoldout.scenario
                      ? 'bg-emerald-400 text-slate-950 font-bold'
                      : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
                  }`}
                >
                  {holdoutLabels[s.scenario] ?? s.scenario}
                </button>
              ))}
            </div>
            <button
              onClick={() => downloadRowsCsv(`v10-${activeHoldout.scenario}.csv`, activeHoldout.results)}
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
                  <th className="p-2.5">العائد</th>
                  <th className="p-2.5">CAGR</th>
                  <th className="p-2.5">أقصى تراجع</th>
                  <th className="p-2.5">Sharpe</th>
                  <th className="p-2.5">PF</th>
                  <th className="p-2.5">صفقات</th>
                  <th className="p-2.5">التعرض</th>
                  <th className="p-2.5">LOCO (USDT)</th>
                  <th className="p-2.5">فرق V10_BAL (95% CI)</th>
                </tr>
              </thead>
              <tbody>
                {activeHoldout.results.map(r => (
                  <tr
                    key={r.id}
                    className={`border-t border-slate-800 ${r.id === 'v9' || r.id === 'v10_bal' ? 'bg-slate-900/70 font-semibold' : ''}`}
                  >
                    <th className="p-2.5">{engineLabels[r.id] ?? r.id}</th>
                    <td className={`p-2.5 font-mono ${r.total >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">{fmtSigned(r.total, '%')}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{fmtSigned(r.cagr, '%')}</td>
                    <td className="p-2.5 font-mono text-rose-200" dir="ltr">{r.maxDrawdown.toFixed(2)}%</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.sharpe.toFixed(2)}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.profitFactor?.toFixed(3) ?? '—'}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.closed}</td>
                    <td className="p-2.5 font-mono" dir="ltr">{r.exposure.toFixed(2)}%</td>
                    <td className={`p-2.5 font-mono ${r.loco >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">{fmtSigned(r.loco)}</td>
                    <td className="p-2.5 font-mono text-slate-400" dir="ltr">
                      {r.id === 'v10_bal'
                        ? 'المرجع'
                        : r.v10BalMinus95
                          ? `[${r.v10BalMinus95.low.toFixed(2)}%, ${r.v10BalMinus95.high.toFixed(2)}%]`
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
