import React, { useState } from 'react';
import { ArrowDownToLine, ShieldCheck } from 'lucide-react';
import { HeadToHead, Concentration } from './HeadToHead';
import { saveCsv } from './trialExport';
import { comparisonRows, fillRows } from './v7Csv';
import { Activity, Table, names, button, card, inactive, toggle, fmt, signed, pct, color } from './ReportParts';
import reports from './v7Results.json';

type Report = typeof reports[number];
type Row = Report['results'][number];

const scenarios: Record<string, string> = {
  core: 'الأساسية',
  cost: 'تكلفة مضاعفة',
  alternate: 'الثانية',
  third: 'الثالثة',
  fourth: 'الرابعة الجديدة',
  recent: '2026 • الأساسية',
  recentAlternate: '2026 • الثانية',
  recentThird: '2026 • الثالثة',
  recentFourth: '2026 • الرابعة',
};
const engines = ['fixed', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'];
const rules = ['v6', 'breakout', 'trend', 'cap', 'edge', 'v7'];

function ScenarioTable({ target }: { target: string }) {
  const rows = reports.map(r => ({
    scenario: r.scenario,
    current: r.results.find(x => x.id === 'v7')!,
    reference: r.results.find(x => x.id === target)!,
  }));
  const higher = rows.filter(x => x.current.total > x.reference.total).length;
  const lower = rows.filter(x => x.current.maxDrawdown < x.reference.maxDrawdown).length;
  const uncertain = rows.filter(({ reference: { range } }) => range.low <= 0 && range.high >= 0).length;
  const headers = ['السيناريو', 'عائد V7', 'عائد ' + names[target], 'فرق العائد', 'نطاق الفرق 95%', 'تراجع V7', 'تراجع ' + names[target]];
  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-bold text-sm">V7 مقابل {names[target]} عبر جميع السيناريوهات</h3>
        <button className={button + inactive} onClick={() => saveCsv('v7-all-fills.csv', fillRows(reports))}>
          <ArrowDownToLine size={16} />تنزيل جميع تنفيذات V7 CSV
        </button>
      </div>
      <p aria-live="polite" className="leading-6">
        حقق V7 عائدًا أعلى في {higher} من {rows.length} وتراجعًا أقل في {lower} من {rows.length}.
        شمل نطاق فرق العائد الصفر في {uncertain} من {rows.length}.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-right whitespace-nowrap">
          <thead className="text-slate-400"><tr>{headers.map(h => <th key={h} className="pb-2 pl-3">{h}</th>)}</tr></thead>
          <tbody>{rows.map(({ scenario, current, reference }) => {
            const delta = current.total - reference.total;
            const { low, high } = reference.range;
            return (
              <tr key={scenario} className="border-t border-slate-800">
                <th scope="row" className="py-3 pl-3">{scenarios[scenario]}</th>
                <td className="pl-3"><bdi dir="ltr">{pct(current.total)}</bdi></td>
                <td className="pl-3"><bdi dir="ltr">{pct(reference.total)}</bdi></td>
                <td className={'pl-3 ' + color(delta)}><bdi dir="ltr">{signed(delta)}</bdi></td>
                <td className="pl-3"><bdi dir="ltr">[{signed(low)}, {signed(high)}]</bdi></td>
                <td className={'pl-3 ' + color(reference.maxDrawdown - current.maxDrawdown)}><bdi dir="ltr">{pct(current.maxDrawdown)}</bdi></td>
                <td><bdi dir="ltr">{pct(reference.maxDrawdown)}</bdi></td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      <p className="text-slate-400 leading-6">
        الفروق بالنقاط المئوية. تغطي الصفوف الخمسة الأولى 2022–2025، والبقية من 1 يناير حتى 25 ديسمبر 2026.
        تتداخل الفترات وتستخدم تجربة التكلفة المضاعفة أسعار المجموعة الأساسية نفسها، لذلك لا تمثل الأعداد احتمالًا للربح.
      </p>
    </div>
  );
}

function DiagnosticsSummary({ v6, v7 }: { v6: Row; v7: Row }) {
  const items = [
    {
      label: 'فشل الاختراق (أول 3 إغلاقات)',
      v7: v7.failurePct != null ? `${v7.failed}/${v7.examined} (${pct(v7.failurePct)})` : '—',
      v6: v6.failurePct != null ? `${v6.failed}/${v6.examined} (${pct(v6.failurePct)})` : '—',
      note: `استُبعدت ${v7.weakBreakout} إشارة اختراق ضعيفة`,
    },
    {
      label: 'صافي خطة تتبّع الاتجاه',
      v7: `${signed(v7.plans.trend.pnl)} USDT`,
      v6: `${signed(v6.plans.trend.pnl)} USDT`,
      note: `استُبعدت ${v7.weakTrend} إشارة اتجاه ضعيفة أو ممتدة`,
    },
    {
      label: 'مساهمة أكبر 5 أرباح',
      v7: v7.share != null ? pct(v7.share) : '—',
      v6: v6.share != null ? pct(v6.share) : '—',
      note: `خُفّضت ${v7.capped} عملية شراء لحد التركز 1.5%`,
    },
    {
      label: 'صافي بقية الصفقات (دون أكبر 5)',
      v7: `${signed(v7.rest)} USDT`,
      v6: `${signed(v6.rest)} USDT`,
      note: `أُجّل ${v7.delayed} شراءً وانتهت ${v7.expired} فرصة`,
    },
  ];
  return (
    <div className={card + ' space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">تشخيص قواعد V7 مقابل V6</h3>
        <span className="text-xs text-slate-400">{v7.closed} إغلاقًا</span>
      </div>
      {items.map(item => (
        <div key={item.label} className="py-2 border-b border-slate-800 last:border-b-0 text-xs space-y-1">
          <div className="flex flex-wrap justify-between gap-2">
            <strong>{item.label}</strong>
            <span className="text-slate-400">V6: <bdi dir="ltr">{item.v6}</bdi></span>
          </div>
          <div className="flex flex-wrap justify-between gap-2">
            <span className="text-slate-400">{item.note}</span>
            <bdi dir="ltr" className="text-teal-200 font-mono font-bold">{item.v7}</bdi>
          </div>
        </div>
      ))}
    </div>
  );
}

function RuleDetails({ rows }: { rows: Row[] }) {
  const headers = ['الاختبار', 'فشل الاختراق', 'مستبعدة (اختراق/اتجاه)', 'خفض التركز', 'صافي الاتجاه', 'أكبر 5 %', 'بقية الصفقات'];
  return (
    <div className="overflow-x-auto mt-5">
      <table className="w-full text-right text-xs">
        <thead className="text-slate-400 border-b border-slate-800">
          <tr>{headers.map(h => <th key={h} className="pb-2 pl-3 whitespace-nowrap">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map(x => (
            <tr key={x.id} className={'border-t border-slate-800/70 ' + (x.id === 'v7' ? 'text-teal-200 font-bold' : '')}>
              <td className="py-2.5 pl-3 font-bold whitespace-nowrap">{names[x.id]}</td>
              <td className="py-2.5 pl-3 whitespace-nowrap">
                <bdi dir="ltr">{x.failurePct != null ? `${x.failed}/${x.examined} (${fmt(x.failurePct)}%)` : '—'}</bdi>
              </td>
              <td className="py-2.5 pl-3 whitespace-nowrap"><bdi dir="ltr">{x.weakBreakout} / {x.weakTrend}</bdi></td>
              <td className="py-2.5 pl-3">{x.capped}</td>
              <td className="py-2.5 pl-3 whitespace-nowrap"><bdi dir="ltr" className={color(x.plans.trend.pnl)}>{signed(x.plans.trend.pnl)}</bdi></td>
              <td className="py-2.5 pl-3 whitespace-nowrap"><bdi dir="ltr">{x.share != null ? pct(x.share) : '—'}</bdi></td>
              <td className="py-2.5 pl-3 whitespace-nowrap"><bdi dir="ltr" className={color(x.rest)}>{signed(x.rest)}</bdi></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function V7Panel() {
  const [scenario, choose] = useState('core');
  const [target, compare] = useState('v6');
  const [tab, show] = useState(0);
  const r = reports.find(x => x.scenario === scenario)!;
  const row = (id: string) => r.results.find(x => x.id === id)!;
  const v7 = row('v7');
  const v6 = row('v6');
  const other = row(target);

  return (
    <section dir="rtl" className="space-y-4 text-slate-200 text-sm tabular-nums">
      <header className="flex gap-3 items-center justify-between flex-wrap">
        <div>
          <div className="text-orange-300 text-xs font-bold flex items-center gap-2">
            <ShieldCheck size={17} />مختبر التداول الورقي • V7
          </div>
          <h2 className="text-2xl sm:text-3xl font-bold mt-2">أداء مرشحات الدخول وتوزيع المخاطر</h2>
        </div>
        <button className={button + inactive} onClick={() => saveCsv('v7-comparison.csv', comparisonRows(reports))}>
          <ArrowDownToLine size={16} />تنزيل المقارنات الـ{reports.reduce((n, x) => n + x.results.length, 0)} CSV
        </button>
      </header>
      <div className="flex flex-wrap gap-2">
        {Object.keys(scenarios).map(id => (
          <button key={id} aria-pressed={id === scenario} className={toggle(id === scenario)} onClick={() => choose(id)}>
            {scenarios[id]}
          </button>
        ))}
      </div>
      <HeadToHead r={r} current={v7} other={other} compare={compare} labels={names}>
        <DiagnosticsSummary v6={v6} v7={v7} />
      </HeadToHead>
      <div className="flex flex-wrap gap-2">
        {['المحركات الثمانية', 'أثر كل قاعدة', 'سجل V7', 'تركيز الأرباح', 'مقارنة السيناريوهات'].map((label, i) => (
          <button key={i} aria-pressed={tab === i} className={toggle(tab === i)} onClick={() => show(i)}>{label}</button>
        ))}
      </div>
      <div className={card}>
        {tab === 0 && <Table rows={engines.map(row)} highlight={target} focus="v7" />}
        {tab === 1 && (
          <>
            <p className="text-xs text-slate-300 leading-6 mb-4">
              نضيف كل قاعدة من قواعد V7 منفردة فوق V6، ثم نجمع القواعد الأربع. يحسب العمود الأخير فرق صافي الربح عن V6.
              تشترك جميع التجارب في مسار V6 اليومي وتأكيد الأربع ساعات وحد الـ5% اليومي.
            </p>
            <Table rows={rules.map(row)} highlight={target} base={v6} focus="v7" labelsById={names} />
            <RuleDetails rows={rules.map(row)} />
          </>
        )}
        {tab === 2 && <Activity r={r} key={scenario} engine={v7} />}
        {tab === 3 && <Concentration r={r} key={scenario} />}
        {tab === 4 && <ScenarioTable target={target} />}
      </div>
      <footer className="text-xs leading-6 text-slate-400">
        محاكاة تاريخية دون أوامر حقيقية. شارب محسوب من عوائد الإغلاق اليومية على أساس سنوي. قُيّمت المراكز المفتوحة بسعر السوق دون رسوم تصفية.
        تضم المجموعة الرابعة سبع عملات جديدة على الفترات نفسها المتداخلة مع المجموعات السابقة، ولا تضمن النتائج أرباحًا مستقبلية.
      </footer>
    </section>
  );
}
