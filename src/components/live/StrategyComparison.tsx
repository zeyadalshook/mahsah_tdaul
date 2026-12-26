import React, { useState } from 'react';
import { ChartNoAxesCombined, ArrowDownToLine } from 'lucide-react';
import scenarios from './strategyComparison.json';

const choices = ['الفترة الكاملة','من بداية 2022','مضاعفة التكلفة','من دون SOL'];
const plans = {trend:'تتبّع الاتجاه',breakout:'الاختراق',reversion:'الارتداد إلى المتوسط'};
const number = (n:number) => n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const signed = (v:number) => (v > 0 ? '+' : '') + number(v);
const monthName = (year:number, index:number) => index === 0 ? 'بداية ' + year :
  new Date(Date.UTC(year,index-1,1)).toLocaleDateString('ar-EG-u-nu-latn',{month:'long',year:'numeric',timeZone:'UTC'});

function download(period:typeof scenarios[number]) {
  const rows = period.fixed.months.map((v,i) => [
    i === 0 ? 'initial' : new Date(Date.UTC(period.year,i,0)).toISOString().slice(0,10),v,period.adaptive.months[i],
  ].join(','));
  const csv = ['utc,fixed_usdt,adaptive_usdt',...rows].join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  link.download = 'comparison-'+period.year+'-'+period.symbols.length+'assets-'+period.bps+'bps.csv';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

export function StrategyComparison() {
  const [choice,choose] = useState(0);
  const [cursor,track] = useState<number|null>(null);
  const period = scenarios[choice];
  const { fixed:f, adaptive:a, year } = period;
  const all = [...f.months,...a.months];
  const low = Math.floor(Math.min(...all)/1000)*1000;
  const high = Math.ceil(Math.max(...all)/1000)*1000;
  const n = f.months.length-1;
  const index = cursor ?? n;
  const x = (i:number) => 1000*i/n;
  const y = (value:number) => 8+200*(high-value)/(high-low);
  const points = (values:number[]) => values.map((v,i)=>x(i)+','+y(v)).join(' ');
  const years = Object.keys(f.annual) as (keyof typeof f.annual)[];
  const stats = [
    ['العائد التراكمي',signed(f.total)+'%',signed(a.total)+'%'],
    ['أقصى تراجع',number(f.maxDrawdown)+'%',number(a.maxDrawdown)+'%'],
    ['نسبة شارب السنوية',number(f.sharpe),number(a.sharpe)],
    ['الصفقات المغلقة',f.closed,a.closed],
    ['نسبة الفوز',number(f.winPct)+'%',number(a.winPct)+'%'],
    ['تكاليف التداول',number(f.costs),number(a.costs)],
    ['متوسط رأس المال المستثمر',number(f.exposure)+'%',number(a.exposure)+'%'],
  ];
  const card = 'rounded-2xl border border-slate-800 bg-slate-950/70 p-4 sm:p-6 min-w-0';
  return <section dir="rtl" className="space-y-5 text-slate-200 text-sm">
    <div className="flex flex-wrap justify-between items-center gap-4">
      <div>
        <div className="flex items-center gap-2 text-xs font-bold text-emerald-300"><ChartNoAxesCombined size={17}/>اختبار تاريخي • تداول فوري</div>
        <h2 className="mt-2 text-2xl sm:text-3xl font-bold">الاختراق الثابت أم الاختيار المتكيّف؟</h2>
      </div>
      <button onClick={()=>download(period)} className="inline-flex items-center gap-2 rounded-lg px-3 py-2 bg-slate-800 hover:bg-slate-700 text-xs">
        <ArrowDownToLine size={15}/>تنزيل الأرصدة الشهرية CSV
      </button>
    </div>
    <div className="grid grid-cols-2 sm:flex gap-2">
      {choices.map((label,i)=><button key={label} aria-pressed={choice===i} onClick={()=>{choose(i); track(null);}}
        className={'px-3 py-2.5 rounded-lg text-xs font-bold '+(choice===i?'text-slate-950 bg-emerald-300':'bg-slate-800 hover:bg-slate-700')}>{label}</button>)}
    </div>
    <p className="text-slate-300 text-xs leading-6">من يناير {year} إلى ديسمبر 2025　•　{period.symbols.length} عملات　•　10,000 USDT لكل محفظة　•　تكلفة {(period.bps/100).toFixed(2)}% لكل جهة</p>
    <div className="grid gap-3 grid-cols-2 md:grid-cols-3" aria-live="polite">
      {[
        ['عائد المحرك الحالي',signed(f.total)+'%','text-sky-300'],
        ['عائد المحرك المتكيّف',signed(a.total)+'%','text-emerald-300'],
        ['فرق العائد بالنقاط المئوية',signed(a.total-f.total),a.total>=f.total?'text-emerald-300':'text-amber-300'],
      ].map(([title,value,color],i)=><div key={title} className={card+(i===2?' col-span-2 md:col-span-1':'')}>
        <div className="text-xs text-slate-300">{title}</div>
        <div className={'font-mono font-bold text-right text-xl sm:text-3xl mt-2 '+color} dir="ltr">{value}</div>
      </div>)}
    </div>
    <div className={card}>
      <div className="flex flex-wrap justify-between items-center gap-3">
        <h3 className="text-base font-semibold">قيمة المحفظة <span className="text-slate-400 text-xs">USDT</span></h3>
        <div className="flex gap-3 flex-wrap tabular-nums text-xs">
          <strong>{monthName(year,index)}</strong>
          <span className="text-sky-300">┄ الحالي　{number(f.months[index])}</span>
          <span className="text-emerald-300">━ المتكيّف　{number(a.months[index])}</span>
        </div>
      </div>
      <div dir="ltr" className="mt-5 grid grid-cols-[auto_1fr] gap-3 text-slate-400 font-mono text-[11px]">
        <div className="flex flex-col justify-between h-52 sm:h-64">{[high,(high+low)/2,low].map(v=><span key={v}>{v.toLocaleString('en-US')}</span>)}</div>
        <div className="min-w-0">
          <svg viewBox="0 0 1000 216" preserveAspectRatio="none" role="img" aria-label="قيمتا المحفظتين في آخر كل شهر"
            onPointerMove={e=>{const b=e.currentTarget.getBoundingClientRect();track(Math.min(n,Math.max(0,Math.round(n*(e.clientX-b.left)/b.width))));}}
            className="w-full h-52 sm:h-64 cursor-crosshair">
            {[8,58,108,158,208].map(v=><path d={'M0 '+v+'H1000'} key={v} stroke="#243246" vectorEffect="non-scaling-stroke"/>)}
            <polyline points={points(f.months)} fill="none" stroke="#7dd3fc" strokeDasharray="6 4" strokeWidth="2.4" vectorEffect="non-scaling-stroke"/>
            <polyline points={points(a.months)} fill="none" stroke="#34d399" strokeWidth="2.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
            <line x1={x(index)} x2={x(index)} y1="0" y2="216" stroke="#e2e8f0" opacity="0.6" vectorEffect="non-scaling-stroke"/>
          </svg>
          <div className="flex justify-between">{years.map(v=><span className="flex-1 text-center" key={v}>{v}</span>)}</div>
          <input type="range" aria-label="شهر المقارنة" aria-valuetext={monthName(year,index)} min={0} max={n} value={index} onChange={e=>track(+e.target.value)}
            className="w-full accent-emerald-300 mt-3 cursor-pointer"/>
        </div>
      </div>
    </div>
    <div className="grid lg:grid-cols-2 gap-4">
      {['المقاييس بعد التكاليف','العائد حسب السنة'].map((heading,k)=><div key={heading} className={card}>
        <h3 className="text-base font-semibold mb-3">{heading}</h3>
        <table className="w-full text-xs sm:text-sm tabular-nums text-right">
          <thead><tr><th className="pb-2 text-slate-400">{k?'السنة':'المقياس'}</th><th className="text-sky-300">الحالي</th><th className="text-emerald-300">المتكيّف</th></tr></thead>
          <tbody>{(k ? years.map(yr=>[yr,signed(f.annual[yr]!)+'%',signed(a.annual[yr]!)+'%']) : stats)
            .map(([label,first,second])=><tr key={label} className="border-t border-slate-800">
              <td className="py-3 pl-1">{label}</td><td dir="ltr">{first}</td><td dir="ltr">{second}</td>
            </tr>)}</tbody>
        </table>
        {k===1 && <p className="text-xs leading-6 text-slate-400 mt-3">تفوق المتكيّف في {years.filter(yr=>a.annual[yr]!>f.annual[yr]!).length} من {years.length} سنوات. الرصيد ينتقل من سنة إلى التالية.</p>}
      </div>)}
    </div>
    <div className={card}>
      <h3 className="text-base font-semibold">صافي الصفقات المغلقة حسب خطة الدخول في المحرك المتكيّف</h3>
      <div className="grid sm:grid-cols-3 gap-3 mt-4">{(Object.keys(plans) as (keyof typeof plans)[]).map(key=>{
        const s = a.plans[key];
        return <div key={key} className="border-r-2 border-slate-600 pr-3">
          <div>{plans[key]} <span className="text-slate-400 text-xs">• {s.closed} صفقة</span></div>
          <div dir="ltr" className={'font-mono text-right mt-1 '+(s.pnl>=0?'text-emerald-300':'text-amber-300')}>{signed(s.pnl)} USDT</div>
        </div>;
      })}</div>
    </div>
    <div className="text-xs leading-6 text-slate-400 space-y-1">
      <p>يتبع الحالي اختراق 20 يومًا. يختار المتكيّف لكل عملة بين تتبّع الاتجاه والاختراق والارتداد والانتظار، وفق 100 شمعة مغلقة. يبدأ الدخول بـ20% من حصة العملة، مع وقف محاكى 5% وحدّ خسارة يومي 2% وأسبوعي 5% لمنع الدخول.</p>
      <p>استخدم الاختبار الافتتاح والإغلاق اليوميين فقط. يعرض الرسم أرصدة نهاية الشهر. يقيس أقصى تراجع عند كل رصد، ويحسب شارب من العوائد اليومية بمعدل خالٍ من المخاطر يساوي صفرًا. نتائج تاريخية متداخلة لا تضمن عائدًا مستقبليًا.</p>
    </div>
  </section>;
}
