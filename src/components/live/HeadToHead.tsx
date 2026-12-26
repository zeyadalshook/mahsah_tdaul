import React, { useState } from 'react';
import { BalanceChart } from './BalanceChart';
import { button, card, inactive, signed, pct, color } from './ReportParts';
import type sixth from './v6Results.json';
import type ninth from './v9Results.json';
import type eighth from './v8Results.json';
import type seventh from './v7Results.json';

type Report = typeof sixth[number] | typeof seventh[number] | typeof eighth[number] | typeof ninth[number];
type Row = Report['results'][number];

export function Concentration({ r }: { r: Report }) {
  const [count, select] = useState(5);
  const closed = r.fills.filter(x => x.action === 'SELL').sort((a, b) => b.pnl! - a.pnl!);
  const sum = (fills: Report['fills']) => fills.reduce((net, x) => net + (x.pnl ?? 0), 0);
  const top = closed.slice(0, count);
  const rest = closed.slice(count);
  const symbols = r.symbols
    .map(s => ({ symbol: s, net: sum(closed.filter(f => f.symbol === s)) }))
    .sort((a, b) => b.net - a.net);
  const peak = Math.max(1, ...symbols.map(x => Math.abs(x.net)));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-between gap-2 items-center">
        <h3 className="font-bold">ما مدى اعتماد النتيجة على أكبر الصفقات الرابحة؟</h3>
        <label className="flex gap-2 items-center text-xs">عدد الصفقات
          <select className={button + inactive} value={count} onChange={e => select(Number(e.target.value))}>
            {[1, 3, 5, 10].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-3 text-xs">
          <div className="flex gap-2 flex-wrap justify-between">
            <strong>أفضل {count} من {closed.length}</strong>
            <bdi dir="ltr" className={color(sum(top))}>{signed(sum(top))} USDT</bdi>
          </div>
          {top.map(f => (
            <div key={f.symbol + f.at} className="flex flex-wrap gap-2 justify-between text-slate-300">
              <span>{f.symbol.replace('USDT', '')}</span>
              <bdi dir="ltr">{f.day} → {f.at.slice(0, 10)}</bdi>
              <bdi dir="ltr">{signed(f.pnl!)}</bdi>
            </div>
          ))}
          <div className="border-t border-slate-800 pt-3 flex flex-wrap justify-between gap-2">
            <strong>بقية الصفقات ({rest.length})</strong>
            <bdi dir="ltr" className={color(sum(rest))}>{signed(sum(rest))} USDT</bdi>
          </div>
        </div>
        <div className="space-y-3 text-xs">
          <h4 className="font-bold">صافي كل عملة بالـ USDT</h4>
          {symbols.map(x => (
            <div key={x.symbol} className="flex items-center gap-3">
              <span className="w-12">{x.symbol.replace('USDT', '')}</span>
              <div className="flex-1 bg-slate-800 h-1.5 rounded-full">
                <div
                  style={{ width: (100 * Math.abs(x.net)) / peak + '%' }}
                  className={'h-full rounded-full ' + (x.net >= 0 ? 'bg-teal-300' : 'bg-rose-300')}
                />
              </div>
              <bdi dir="ltr" className={'w-20 font-mono ' + color(x.net)}>{signed(x.net)}</bdi>
            </div>
          ))}
        </div>
      </div>
      <p className="text-xs leading-6 text-slate-400">
        يعرض صافي الصفقات المغلقة بعد التكاليف حسب تاريخ الدخول والخروج. نفصل أكبر النتائج حسابيًا دون إعادة تشغيل المحرك أو افتراض أنه كان سيتجنب هذه الصفقات.
      </p>
    </div>
  );
}

export function HeadToHead({
  r, current, other, compare, labels, children,
}: {
  r: Report;
  current: Row;
  other: Row;
  compare: (id: string) => void;
  labels: Record<string, string>;
  children: React.ReactNode;
}) {
  const target = other.id;
  const options = r.results.map(x => x.id).filter(id => id !== current.id);
  const { low, high } = other.range;
  const containsZero = low <= 0 && high >= 0;
  const metrics = [
    ['العائد التراكمي', pct(current.total), pct(other.total), current.total - other.total],
    ['أقصى تراجع', pct(current.maxDrawdown), pct(other.maxDrawdown), current.maxDrawdown - other.maxDrawdown],
    ['صافي الربح بالـ USDT', signed(current.net), signed(other.net), current.net - other.net],
  ] as const;
  return (
    <>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-300">
        <bdi dir="ltr">{r.start} → {r.end}</bdi>
        <span>تكلفة كل جهة <bdi dir="ltr">{pct(r.bps / 100)}</bdi></span>
        <span>رصد كل أربع ساعات والإغلاق اليومي</span>
        <bdi dir="ltr">{r.symbols.map(s => s.replace('USDT', '')).join(' · ')}</bdi>
      </div>
      <div className="flex flex-wrap gap-2 justify-between items-center">
        <label className="font-semibold flex flex-wrap items-center gap-2">قارن {labels[current.id]} مع
          <select aria-label="المحرك المرجعي" className={button + inactive + ' text-amber-200'} value={target} onChange={e => compare(e.target.value)}>
            {options.map(id => <option key={id} value={id}>{labels[id]}</option>)}
          </select>
        </label>
        <span className="text-slate-400 text-xs">الأرقام الكبيرة تخص {labels[current.id]}. يُحسب الفرق بطرح قيمة المرجع منها.</span>
      </div>
      <div className="grid sm:grid-cols-3 gap-3" aria-live="polite">
        {metrics.map(([name, value, ref, delta], i) => (
          <div key={name} className={card}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <strong>{name}</strong>
              <span className="text-xs text-amber-200">{labels[target]}　<bdi dir="ltr">{ref}</bdi></span>
            </div>
            <div className="flex gap-2 justify-between flex-wrap items-baseline mt-3">
              <bdi dir="ltr" className="text-2xl font-bold font-mono">{value}</bdi>
              <span className={'text-xs ' + color(i === 1 ? -delta : delta)}>
                <bdi dir="ltr">{signed(delta)}</bdi> {i === 2 ? 'USDT' : 'نقطة مئوية'}
              </span>
            </div>
          </div>
        ))}
      </div>
      <div className="grid lg:grid-cols-[1.85fr_1fr] gap-4">
        <BalanceChart r={r} key={r.scenario} shown={[current, other]} names={labels} palette={['#5eead4', '#fbbf24']} />
        {children}
      </div>
      <details className="bg-slate-900 px-4 py-3 rounded-xl text-xs leading-6 text-slate-300">
        <summary className="cursor-pointer">
          نطاق فرق العائد عن {labels[target]} في 95% من العينات المعاد سحبها من <bdi dir="ltr">{signed(low)}</bdi> إلى <bdi dir="ltr">{signed(high)}</bdi> نقطة مئوية
          {containsZero && <span className="text-amber-200"> • يشمل الصفر</span>}
        </summary>
        <p className="mt-2">
          أعدنا سحب فترات من 28 يومًا ألفي مرة، واستخدمنا نفس الأيام للطرفين لحساب العائد المركب. يوضح النطاق الأوسط حساسية الفرق لتكرار الفترات. لا يُثبت التفوق المستقبلي ولا يعالج تحيز اختيار العملات وتعدد التجارب.
        </p>
      </details>
    </>
  );
}
