import React, { useState } from 'react';
import { ArrowDownToLine, Waypoints } from 'lucide-react';
import { HeadToHead, Concentration } from './HeadToHead';
import { saveCsv } from './trialExport';
import { Activity, Table, names, button, card, inactive, toggle, signed, pct, color } from './ReportParts';
import reports from './v6Results.json';

type Report = typeof reports[number];
const labels: Record<string, string> = { ...names, timing: 'V3 مع التأكيد' };
const scenarios: Record<string, string> = {
  core: 'الأساسية', cost: 'تكلفة مضاعفة', alternate: 'الثانية', third: 'الثالثة',
  recent: '2026 • الأساسية', recentAlternate: '2026 • الثانية', recentThird: '2026 • الثالثة',
};
const engines = ['fixed', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6'];
const diagnostics = ['timing', 'participation', 'daily'];
const modes = { v1: 'صعود واسع • V1 مقيّد', v3: 'سوق مختلط • V3', defense: 'دفاع • وقف الشراء' };

function download() {
  saveCsv('v6-comparison.csv', [
    'scenario,from_utc,through_utc,cost_bps_per_side,engine,net_usdt,return_pct,max_drawdown_pct,sharpe,closed,open,win_pct,costs_usdt,exposure_pct,delayed_entries,expired,v6_minus_engine_low_pp,v6_minus_engine_high_pp',
    ...reports.flatMap(r => r.results.map(x => [
      r.scenario, r.start, r.end, r.bps, x.id, x.net, x.total, x.maxDrawdown, x.sharpe,
      x.closed, x.open, x.winPct, x.costs, x.exposure, x.delayed, x.expired, x.range.low, x.range.high,
    ].join(','))),
  ]);
}

function Routes({ r }: { r: Report }) {
  const total = Object.values(r.routes).reduce((n, x) => n + x.days, 0);
  const colors = { v1: 'bg-teal-300', v3: 'bg-sky-300', defense: 'bg-slate-500' };
  const ids = ['v1', 'v3', 'defense'] as const;
  return (
    <div className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">اختيارات V6 اليومية</h3>
        <span className="text-xs text-slate-400">{r.switches} تبديلًا</span>
      </div>
      <div className="flex my-4 h-2 rounded-full overflow-hidden">
        {ids.map(id => <div key={id} className={colors[id]} style={{ width: (100 * r.routes[id].days) / total + '%' }} />)}
      </div>
      {ids.map(id => {
        const row = r.routes[id];
        return (
          <div key={id} className="py-2.5 border-b border-slate-800 text-xs space-y-1.5">
            <div className="flex justify-between gap-2">
              <strong><i className={'inline-block size-2 rounded-full ml-2 ' + colors[id]} />{modes[id]}</strong>
              <span>{row.days} يومًا</span>
            </div>
            {id !== 'defense' && (
              <div className="flex justify-between gap-2 text-slate-400">
                <span>{row.buys} دخولًا • {row.closed} إغلاقًا</span>
                <bdi dir="ltr" className={color(row.pnl)}>{signed(row.pnl)} USDT</bdi>
              </div>
            )}
          </div>
        );
      })}
      <p className="text-xs text-slate-400 leading-6 mt-3">
        يتوقف الشراء عند هبوط أو تقلب حاد لأربع عملات فأكثر. وفي بقية الأيام يختار المحرك V1 إذا صعدت خمس عملات على الأقل، وV3 خلاف ذلك. يُنسب الربح لمسار الدخول.
      </p>
    </div>
  );
}

export function V6Panel() {
  const [scenario, choose] = useState('core');
  const [target, compare] = useState('v3');
  const [tab, show] = useState(0);
  const r = reports.find(x => x.scenario === scenario)!;
  const row = (id: string) => r.results.find(x => x.id === id)!;
  const v6 = row('v6');
  const other = row(target);
  return (
    <section dir="rtl" className="space-y-4 text-slate-200 text-sm tabular-nums">
      <header className="flex gap-3 items-center justify-between flex-wrap">
        <div>
          <div className="text-teal-300 text-xs font-bold flex items-center gap-2"><Waypoints size={17} />مختبر التداول الورقي • V6</div>
          <h2 className="text-2xl sm:text-3xl font-bold mt-2">أداء التبديل حسب حالة السوق</h2>
        </div>
        <button className={button + inactive} onClick={download}><ArrowDownToLine size={16} />تنزيل المقارنات الـ70 CSV</button>
      </header>
      <div className="flex flex-wrap gap-2">
        {Object.keys(scenarios).map(id => (
          <button key={id} aria-pressed={id === scenario} className={toggle(id === scenario)} onClick={() => choose(id)}>
            {scenarios[id]}
          </button>
        ))}
      </div>
      <HeadToHead r={r} current={v6} other={other} compare={compare} labels={labels}>
        <Routes r={r} />
      </HeadToHead>
      <div className="flex flex-wrap gap-2">
        {['المحركات السبعة', 'أثر التبديل والتوقيت', 'سجل V6', 'تركيز الأرباح'].map((label, i) => (
          <button key={i} aria-pressed={tab === i} className={toggle(tab === i)} onClick={() => show(i)}>{label}</button>
        ))}
      </div>
      <div className={card}>
        {tab === 0 && <Table rows={engines.map(row)} highlight={target} focus="v6" />}
        {tab === 1 && (
          <>
            <p className="text-xs text-slate-300 leading-6 mb-4">
              نقارن كل مسار مع التأكيد عند تشغيله منفردًا، ثم نختبر التبديل مع تأكيد الأربع ساعات وبدونه. يحسب العمود الأخير الفرق عن V3 الأصلي. أُجّل {v6.delayed} شراءً في V6 وانتهت {v6.expired} فرصة دون تأكيد.
            </p>
            <Table rows={['v3', ...diagnostics, 'v6'].map(row)} highlight={target} base={row('v3')} focus="v6" labelsById={labels} />
          </>
        )}
        {tab === 3 && <Concentration r={r} key={scenario} />}
        {tab === 2 && <Activity r={r} key={scenario} engine={v6} />}
      </div>
      <footer className="text-xs leading-6 text-slate-400">
        محاكاة تاريخية دون أوامر حقيقية. شارب محسوب من عوائد الإغلاق اليومية على أساس سنوي. قُيّمت المراكز المفتوحة بسعر السوق دون رسوم تصفية. المجموعة الثالثة تضم عملات جديدة للتجربة في فترات سبق فحصها. لا تضمن النتائج أرباحًا مستقبلية.
      </footer>
    </section>
  );
}
