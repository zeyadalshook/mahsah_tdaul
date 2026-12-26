import React, { useEffect, useState } from 'react';
import { ArrowDownToLine, ShieldCheck } from 'lucide-react';
import { HeadToHead, Concentration } from './HeadToHead';
import { ScenarioTable } from './ScenarioTable';
import { Activity, Table, names, button, card, inactive, toggle, signed, pct } from './ReportParts';
import { saveCsv } from './trialExport';
import { comparisonRows, fillRows } from './v8Csv';
import type v8Data from './v8Results.json';
import v8DataUrl from './v8Results.json?url';

type Reports = typeof v8Data;
type Row = Reports[number]['results'][number];
const labels = { ...names, trend: 'V6 مع الاتجاه' };
const scenarios: Record<string, string> = {
  core: 'الأساسية', cost: 'تكلفة مضاعفة', alternate: 'الثانية', third: 'الثالثة',
  fourth: 'الرابعة', fifth: 'الخامسة الجديدة', recent: '2026 • الأساسية',
  recentAlternate: '2026 • الثانية', recentThird: '2026 • الثالثة',
  recentFourth: '2026 • الرابعة', recentFifth: '2026 • الخامسة',
};
const engines = ['fixed', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8'];
const controls = ['v6', 'trend', 'blend', 'protect', 'v8'];

function Diagnostics({ row }: { row: Row }) {
  const items = [
    ['مشتريات خُفّض حجمها بالمزج', row.reduced],
    ['عمليات خروج بحماية الربح', row.protectedExits],
    ['صافي هذه الصفقات', signed(row.protectedPnl) + ' USDT'],
    ['فرق الشراء عن الإشارة بالنقاط الأساسية', row.avgGapBps == null ? '—' : signed(row.avgGapBps)],
    ['حصة أكبر 5 أرباح', row.share == null ? '—' : pct(row.share)],
    ['صافي بقية الصفقات', signed(row.rest) + ' USDT'],
  ];
  return <div className={card}>
    <h3 className="font-bold text-fuchsia-200">كيف أدار V8 الصفقات؟</h3>
    <dl className="mt-2 text-xs">
      {items.map(([key, value]) => <div key={key} className="flex justify-between flex-wrap gap-2 py-2.5 border-b border-slate-800">
        <dt className="text-slate-300">{key}</dt><dd dir="ltr" className="font-mono font-bold">{value}</dd>
      </div>)}
    </dl>
    <p className="mt-3 text-xs text-slate-400 leading-5">
      فرق الشراء هو متوسط تغيّر السعر منذ إغلاق الإشارة، ويشمل انتظار التأكيد. كل 100 نقطة أساس تساوي 1%.
    </p>
  </div>;
}

export function V8Panel({ initialReports }: { initialReports?: Reports } = {}) {
  const [reports, setReports] = useState<Reports | null>(initialReports ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scenario, choose] = useState('core');
  const [target, compare] = useState('v7');
  const [tab, show] = useState(0);

  useEffect(() => {
    if (reports) return;
    let cancelled = false;
    fetch(v8DataUrl)
      .then(res => { if (!res.ok) throw Error(`HTTP ${res.status}`); return res.json(); })
      .then((json: Reports) => { if (!cancelled) setReports(json); })
      .catch(() => { if (!cancelled) setLoadError('تعذّر تحميل بيانات تقرير الإصدار الثامن.'); });
    return () => { cancelled = true; };
  }, [reports]);

  if (loadError) return <p className="text-rose-300 text-sm">{loadError}</p>;
  if (!reports) return <p className="text-slate-400 text-sm">جارٍ تحميل نتائج الإصدار الثامن…</p>;
  const r = reports.find(x => x.scenario === scenario)!;
  const row = (id: string) => r.results.find(x => x.id === id)!;
  const v8 = row('v8');
  const trend = row('trend');
  return (
    <section dir="rtl" className="space-y-4 text-slate-200 text-sm tabular-nums">
      <header className="flex gap-3 items-center justify-between flex-wrap">
        <div>
          <div className="text-fuchsia-200 text-xs font-bold flex items-center gap-2">
            <ShieldCheck size={17} />مختبر التداول الورقي • V8
          </div>
          <h2 className="text-2xl sm:text-3xl font-bold mt-2">حجم الشراء وحماية الأرباح</h2>
        </div>
        <button className={button + inactive} onClick={() => saveCsv('v8-comparison.csv', comparisonRows(reports))}>
          <ArrowDownToLine size={16} />تنزيل المقارنات الـ{reports.reduce((n, x) => n + x.results.length, 0)} CSV
        </button>
      </header>
      <div className="flex flex-wrap gap-2">
        {reports.map(({ scenario: id }) => (
          <button key={id} aria-pressed={id === scenario} className={toggle(id === scenario)} onClick={() => choose(id)}>
            {scenarios[id]}
          </button>
        ))}
      </div>
      <HeadToHead r={r} current={v8} other={row(target)} compare={compare} labels={labels}>
        <Diagnostics row={v8} />
      </HeadToHead>
      <div className="flex flex-wrap gap-2">
        {['المحركات التسعة', 'أثر كل قاعدة', 'سجل V8', 'تركيز الأرباح', 'مقارنة السيناريوهات'].map((label, i) => (
          <button key={i} aria-pressed={tab === i} className={toggle(tab === i)} onClick={() => show(i)}>{label}</button>
        ))}
      </div>
      <div className={card}>
        {tab === 0 && <Table rows={engines.map(row)} highlight={target} focus="v8" />}
        {tab === 1 && <>
          <p className="text-xs leading-6 text-slate-300 mb-4">
            المرجع في هذا الجدول هو V6 مع قاعدة الاتجاه من V7. يختبر المزج زيادة حجم الشراء تدريجيًا مع اتساع الصعود.
            تضع الحماية حدّ خروج عند ثلث المسافة من الدخول إلى القمة بعد صعود 15% في الاتجاه والاختراق.
            يجمع V8 القاعدتين. يعرض العمود الأخير فرق الصافي عن المرجع.
          </p>
          <Table rows={controls.map(row)} base={trend} highlight="trend" focus="v8" labelsById={labels} />
          <p className="text-xs leading-6 text-slate-400 mt-3">
            لقياس أثر الحماية مع ثبات المزج، قارن V8 مع «الاتجاه مع المزج». قد تحدث فجوة ويتجاوز سعر البيع حدّ الخروج.
          </p>
        </>}
        {tab === 2 && <Activity r={r} key={scenario} engine={v8} />}
        {tab === 3 && <Concentration r={r} key={scenario} />}
        {tab === 4 && <ScenarioTable reports={reports} currentId="v8" target={target} scenarios={scenarios} labels={labels}
          download={() => saveCsv('v8-all-fills.csv', fillRows(reports))} />}
      </div>
      <footer className="text-xs leading-6 text-slate-400">
        محاكاة تاريخية دون أوامر حقيقية. شارب سنوي محسوب من عوائد الإغلاق اليومية. قُيّمت المراكز المفتوحة بسعر السوق دون تكلفة تصفية.
        تضيف المجموعة الخامسة سبع عملات في الفترات نفسها. لا تضمن النتائج أرباحًا مستقبلية.
      </footer>
    </section>
  );
}
