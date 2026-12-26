import React, { useEffect, useState } from 'react';
import { ArrowDownToLine, ShieldCheck } from 'lucide-react';
import { HeadToHead, Concentration } from './HeadToHead';
import { ScenarioTable } from './ScenarioTable';
import { Activity, Table, names, button, card, inactive, toggle, signed, fmt, pct } from './ReportParts';
import { saveCsv } from './trialExport';
import { comparisonRows, fillRows } from './v9Csv';
import type v9Data from './v9Results.json';
import v9DataUrl from './v9Results.json?url';

type Reports = typeof v9Data;
type Report = Reports[number];
type Row = Report['results'][number];
const labels: Record<string, string> = {
  ...names, noExpansion: 'دون توسيع الحجم', noRanking: 'دون ترتيب', noTrendFilter: 'دون شرط الاستمرار',
  fixedFloor: 'حماية الثلث الثابتة',
};
const scenarios: Record<string, string> = {
  core: 'الأساسية', cost: 'تكلفة مضاعفة', impact: 'انزلاق سعري', thin: 'سيولة 1%',
  alternate: 'الثانية', third: 'الثالثة', fourth: 'الرابعة', fifth: 'الخامسة', sixth: 'السادسة الجديدة',
  recent: '2026 • الأساسية', recentAlternate: '2026 • الثانية', recentThird: '2026 • الثالثة',
  recentFourth: '2026 • الرابعة', recentFifth: '2026 • الخامسة', recentSixth: '2026 • السادسة',
};
const engines = ['fixed', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9'];
const controls = ['v8', 'noExpansion', 'noRanking', 'noTrendFilter', 'fixedFloor', 'v9'];

function Diagnostics({ row }: { row: Row }) {
  const items = [
    ['متوسط الاستثمار', pct(row.exposure)],
    ['رفع الترتيب حجمها / خفّضه', row.promoted + ' / ' + row.reducedByRank],
    ['إشارات اتجاه استبعدها شرط الاستمرار', row.trendFiltered],
    ['صافي خطة الاتجاه', signed(row.plans.trend.pnl) + ' USDT'],
    ['عمليات خروج بحماية الربح', row.protectedExits],
    ['مشتريات قيّدتها السيولة', row.liquidityLimited],
    ['الانزلاق ضمن أسعار التنفيذ', fmt(row.slippage) + ' USDT'],
  ];
  return <div className={card}>
    <h3 className="font-bold text-cyan-200">قرارات V9 وتكلفة التنفيذ</h3>
    <dl className="mt-2 text-xs">
      {items.map(([key, value]) => <div key={key} className="flex justify-between flex-wrap gap-2 py-2.5 border-b border-slate-800">
        <dt className="text-slate-300">{key}</dt><dd dir="ltr" className="font-mono font-bold">{value}</dd>
      </div>)}
    </dl>
    <p className="mt-3 text-xs text-slate-400 leading-5">تُطبّق معاملات الترتيب قبل سقف 3% لكل طلب و5% لليوم و15% للتعرّض عند القرار.</p>
  </div>;
}

function Execution({ reports, target }: { reports: Reports; target: string }) {
  const cases = reports.filter(r => ['core','cost','impact','thin'].includes(r.scenario));
  const headers = ['الاختبار', 'عائد V9', 'عائد ' + labels[target], 'تراجع V9', 'رسوم V9', 'انزلاق V9', 'صافي V9'];
  return <div className="space-y-3 text-xs leading-6">
    <h3 className="font-bold text-sm">أثر التنفيذ على المجموعة الأساسية في 2022–2025</h3>
    <p>نكرر الأسعار نفسها ونغيّر الرسوم أو السيولة لكل المحركات، بما فيها المحرك المرجعي. الرسوم والانزلاق والصافي بوحدة USDT. يدخل الانزلاق في سعر الشراء والبيع ويغيّر القرارات اللاحقة.</p>
    <div className="overflow-x-auto">
      <table className="w-full text-right whitespace-nowrap">
        <thead className="text-slate-400"><tr>{headers.map(h => <th key={h} className="pb-2 pl-3">{h}</th>)}</tr></thead>
        <tbody>{cases.map(r => {
          const current = byId(r, 'v9');
          const values = [pct(current.total), pct(byId(r, target).total), pct(current.maxDrawdown),
            fmt(current.costs), fmt(current.slippage), signed(current.net)];
          return <tr key={r.scenario} className="border-t border-slate-800">
            <th className="py-2 pl-3">{scenarios[r.scenario]}</th>
            {values.map((v, i) => <td key={i} className="pl-3"><bdi dir="ltr">{v}</bdi></td>)}
          </tr>;
        })}</tbody>
      </table>
    </div>
    <p className="text-slate-400">يفترض اختبار الانزلاق سيولة تساوي حجم آخر يوم مغلق مضروبًا في سعر إغلاقه، ويستخدم اختبار السيولة المحدودة 1% منها. يتراوح الانزلاق المفترض لكل جهة بين 0.05% و1%. لا تتوفر بيانات دفتر الأوامر في هذه المحاكاة.</p>
  </div>;
}

function byId(r: Report, id: string) {
  return r.results.find(x => x.id === id)!;
}

export function V9Panel({ initialReports }: { initialReports?: Reports } = {}) {
  const [reports, setReports] = useState<Reports | null>(initialReports ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scenario, choose] = useState('core');
  const [target, compare] = useState('v8');
  const [tab, show] = useState(0);

  useEffect(() => {
    if (reports) return;
    let cancelled = false;
    fetch(v9DataUrl)
      .then(res => { if (!res.ok) throw Error(`HTTP ${res.status}`); return res.json(); })
      .then((json: Reports) => { if (!cancelled) setReports(json); })
      .catch(() => { if (!cancelled) setLoadError('تعذّر تحميل بيانات تقرير الإصدار التاسع.'); });
    return () => { cancelled = true; };
  }, [reports]);

  if (loadError) return <p className="text-rose-300 text-sm">{loadError}</p>;
  if (!reports) return <p className="text-slate-400 text-sm">جارٍ تحميل نتائج الإصدار التاسع…</p>;
  const r = reports.find(x => x.scenario === scenario)!;
  const row = (id: string) => byId(r, id);
  const v9 = row('v9');
  return (
    <section dir="rtl" className="space-y-4 text-slate-200 text-sm tabular-nums">
      <header className="flex gap-3 items-center justify-between flex-wrap">
        <div>
          <div className="text-cyan-200 text-xs font-bold flex items-center gap-2">
            <ShieldCheck size={17} />مختبر التداول الورقي • V9
          </div>
          <h2 className="text-2xl sm:text-3xl font-bold mt-2">ترتيب الفرص وتوزيع رأس المال</h2>
        </div>
        <button className={button + inactive} onClick={() => saveCsv('v9-comparison.csv', comparisonRows(reports))}>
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
      {r.depth != null && <p className="text-amber-200 text-xs leading-6">تشمل الأسعار انزلاقًا افتراضيًا فوق الرسوم. السيولة المفترضة <bdi>{pct(r.depth * 100)}</bdi> من قيمة التداول التقديرية لآخر يوم مغلق.</p>}
      <HeadToHead r={r} current={v9} other={row(target)} compare={compare} labels={labels}>
        <Diagnostics row={v9} />
      </HeadToHead>
      <div className="flex flex-wrap gap-2">
        {['المحركات العشرة', 'أثر كل قاعدة', 'تكاليف التنفيذ', 'سجل V9', 'تركيز الأرباح', 'مقارنة السيناريوهات'].map((label, i) => (
          <button key={i} aria-pressed={tab === i} className={toggle(tab === i)} onClick={() => show(i)}>{label}</button>
        ))}
      </div>
      <div className={card}>
        {tab === 0 && <Table rows={engines.map(row)} highlight={target} focus="v9" />}
        {tab === 1 && <>
          <p className="text-xs leading-6 text-slate-300 mb-4">
            تحذف كل نسخة تجريبية تغييرًا واحدًا من V9 مع إبقاء السقوف. يطرح العمود الأخير صافي V9 من صافي كل نسخة.
            تعني القيمة الموجبة أن النسخة حققت ربحًا أكبر أو خسارة أقل.
          </p>
          <Table rows={controls.map(row)} base={v9} highlight="v8" focus="v9" labelsById={labels} />
          <p className="text-xs leading-6 text-slate-400 mt-3">بعد ارتفاع مرصود 15% يحمي V9 ربع الربح السعري في الاتجاه القوي ونصفه عند الضعف، ولا يُخفض حدًا مفعّلًا. قد يؤدي التغير المفاجئ إلى سعر بيع أدنى من الحد.</p>
        </>}
        {tab === 2 && <Execution reports={reports} target={target} />}
        {tab === 3 && <Activity r={r} key={scenario} engine={v9} />}
        {tab === 4 && <Concentration r={r} key={scenario} />}
        {tab === 5 && <ScenarioTable reports={reports} currentId="v9" target={target} scenarios={scenarios} labels={labels}
          download={() => saveCsv('v9-all-fills.csv', fillRows(reports))} />}
      </div>
      <footer className="text-xs leading-6 text-slate-400">
        محاكاة تاريخية دون أوامر حقيقية. شارب سنوي محسوب من عوائد الإغلاق اليومية. قُيّمت المراكز المفتوحة بسعر السوق دون تصفية.
        تضم المجموعة السادسة سبع عملات جديدة في فترات متداخلة مع المجموعات الأخرى. لا تضمن النتائج أرباحًا مستقبلية.
      </footer>
    </section>
  );
}
