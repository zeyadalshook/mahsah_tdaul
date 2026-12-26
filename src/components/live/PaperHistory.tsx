import React from 'react';
import type { PaperMark } from '../../../shared/paperAccount';

function download(rows: PaperMark[]) {
  const body = ['utc,equity_usdt,reference_usdt,cash_usdt',
    ...rows.map(r => [new Date(r.at).toISOString(), r.equity, r.reference, r.cash].join(','))];
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([body.join('\r\n')], {type:'text/csv;charset=utf-8'}));
  link.download = 'paper-hourly.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function PaperHistory({ rows }: { rows: PaperMark[] }) {
  if (!rows.length) return null;
  const first = rows[0].at;
  const last = rows.at(-1)!.at;
  const values = rows.flatMap(r => [r.equity, r.reference]);
  const min = Math.floor(Math.min(...values));
  const max = Math.max(min+1, Math.ceil(Math.max(...values)));
  const line = (key: 'equity' | 'reference') => rows.map((r,i) => {
    const gap = i === 0 || Math.floor(r.at/3600000) > Math.floor(rows[i-1].at/3600000)+1;
    return (gap?'M':'L') + ((r.at-first)/(last-first)*800).toFixed(2) + ' ' +
      (5 + 120*(max-r[key])/(max-min)).toFixed(2);
  }).join(' ');
  return <section className="rounded-xl border border-slate-800 p-4 space-y-3 text-xs">
    <div className="flex flex-wrap gap-3 items-center justify-between">
      <h3 className="font-semibold text-sm">أداء آخر 30 يومًا • آخر قراءة مكتملة في كل ساعة</h3>
      <button onClick={() => download(rows)} className="rounded-lg bg-slate-800 px-3 py-2 hover:bg-slate-700">تنزيل CSV</button>
    </div>
    {rows.length < 2 ? <p className="text-slate-400">يبدأ الرسم عند تسجيل قراءة في ساعة أخرى.</p> : <>
      <div className="flex gap-4"><span className="text-emerald-300">━ المحفظة</span>
        <span className="text-sky-300">┄ الاحتفاظ بنسبة أولية 20%</span></div>
      <div dir="ltr" className="grid grid-cols-[auto_1fr] gap-2 text-slate-400">
        <div className="flex flex-col justify-between font-mono"><span>{max}</span><span>{min}</span></div>
        <svg viewBox="0 0 800 130" preserveAspectRatio="none" className="w-full h-32 border-y border-slate-700"
          role="img" aria-label="مقارنة قيمة المحفظة بالاحتفاظ، بالدولار الرقمي">
          <path d={line('reference')} stroke="#7dd3fc" strokeDasharray="5 4" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none"/>
          <path d={line('equity')} stroke="#34d399" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none"/>
        </svg>
      </div>
      <div dir="ltr" className="flex justify-between text-slate-400">
        {[first,last].map(t => <span key={t}>{new Date(t).toISOString().slice(5,16).replace('T',' ')} UTC</span>)}
      </div>
    </>}
  </section>;
}
