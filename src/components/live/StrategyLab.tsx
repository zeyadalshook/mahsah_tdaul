import React, { useState } from 'react';
import results from './research.json';

const labels: Record<string,string> = {
  hold: 'شراء واحتفاظ', trend: 'متوسط 100 يوم', breakout: 'اختراق 20 يومًا',
  consensus: 'اختراق مع الاتجاه', limited: 'اختراق بحجم 20%',
};

export function StrategyLab() {
  const [selection, select] = useState('limited');
  const row = results.find(r => r.rule === selection)!;
  return <section dir="rtl" className="space-y-5 text-sm text-slate-200">
    <h3 className="font-bold text-lg">اختبار التداول الفوري • 2021–2025</h3>
    <p>سبع عملات بحصص أولية متساوية دون رافعة. اختر استراتيجية لعرض نتائجها السنوية وحساسيتها للتكاليف.</p>
    <div className="overflow-x-auto">
      <table className="w-full text-right whitespace-nowrap text-xs">
        <thead><tr>{['الاستراتيجية','العائد الكلي','النمو السنوي المركب','أقصى تراجع','الصفقات','نسبة الفوز'].map(h =>
          <th className="p-3 text-slate-400" key={h}>{h}</th>)}</tr></thead>
        <tbody>{results.map(r => <tr key={r.rule} className={selection === r.rule ? 'bg-sky-950' : 'border-t border-slate-800'}>
          <td><button className="p-3 underline text-sky-300" aria-pressed={r.rule === selection}
            onClick={() => select(r.rule)}>{labels[r.rule]}</button></td>
          {[r.total,r.annual,r.drawdown,r.trades,r.win].map((v,i) =>
            <td key={i} dir="ltr" className={'p-3 tabular-nums '+(i===2?'text-rose-300':'')}>{v}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <h4 className="font-bold">{labels[row.rule]} • العائد حسب السنة</h4>
    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2" dir="ltr">
      {row.years.map((v,i) => <div key={i} className="rounded-xl bg-slate-900 p-3 text-center">
        <div className="text-xs text-slate-400">{2021+i}</div>
        <strong className={v.startsWith('-')?'text-rose-300':'text-emerald-300'}>{v}</strong>
      </div>)}
    </div>
    <ul className="space-y-2">
      <li>العائد الكلي بمضاعفة التكلفة إلى 0.30% لكل جهة هو <bdi dir="ltr">{row.stressed}</bdi></li>
      <li>العائد الكلي بالبدء من 2022 هو <bdi dir="ltr">{row.from2022}</bdi></li>
      <li>أدنى عائد عند حذف عملة واحدة كان <bdi dir="ltr">{row.without}</bdi> عند حذف {row.omitted}</li>
    </ul>
    <p className="text-slate-400 leading-6">الدخول بعد إغلاق فوق أعلى سعر في 20 يومًا والخروج تحت أدنى سعر في 10 أيام، والتنفيذ عند الافتتاح التالي. نسخة الاتجاه تضيف شرط الإغلاق فوق متوسط 100 يوم. الحجم المحدود يستخدم 20% من رصيد حصة العملة عند الدخول. تكلفة كل جهة 0.15%. التراجع محسوب عند الإغلاق اليومي فقط. النتائج استكشافية ولا تضمن أرباحًا مستقبلية.</p>
  </section>;
}
