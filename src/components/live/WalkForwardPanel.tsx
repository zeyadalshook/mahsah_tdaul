import React, {useState} from 'react';
import {ArrowDownToLine, ChartNoAxesCombined} from 'lucide-react';
import reports from './walkForward.json';

const engines = ['fixed','adaptive','v2'] as const;
const names = {fixed:'الاختراق الثابت',adaptive:'المتكيّف الأول',v2:'المتكيّف الثاني'};
const colors = {fixed:'#7dd3fc',adaptive:'#34d399',v2:'#fbbf24'};
const removed: Record<string,string> = {evidence:'تقييم الصفقات السابقة',volume:'شروط الحجم والسيولة',sizing:'تخفيض التقلب والارتباط',cooldown:'مهلة إعادة الدخول'};
const fmt = (x:number) => x.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const pct = (x:number) => fmt(x)+'%';
const box = 'rounded-2xl border border-slate-800 bg-slate-950/70 p-4 sm:p-5 min-w-0';
type Report = typeof reports[number];

function exportQuarters(r:Report) {
  const csv = ['quarter,training_exits,fixed_pct,adaptive_v1_pct,adaptive_v2_pct',
    ...r.folds.map(f=>[f.quarter,f.training,f.fixed,f.adaptive,f.v2].join(','))].join('\r\n');
  const link = document.createElement('a');
  link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  link.download='quarters-'+r.symbols.length+'assets-'+r.bps+'bps.csv';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

function EquityChart({r}:{r:Report}) {
  const [index,setIndex]=useState(48);
  const values=engines.flatMap(k=>r[k].months);
  const min=Math.floor(Math.min(...values)/500)*500;
  const max=Math.ceil(Math.max(...values)/500)*500;
  const y=(v:number)=>8+200*(max-v)/(max-min);
  const label=index===0?'بداية 2022':new Date(Date.UTC(2022,index,0)).toLocaleDateString('ar-EG-u-nu-latn',
    {month:'long',year:'numeric',timeZone:'UTC'});
  return <section className={box}>
    <div className="flex flex-wrap justify-between gap-2 mb-4">
      <h3 className="font-bold">الرصيد الشهري بالـ USDT</h3>
      <div className="flex flex-wrap gap-3 text-xs">
        <strong>{label}</strong>
        {engines.map((k,i)=><span key={k} style={{color:colors[k]}}>{['┄','━','┈'][i]} {names[k]} <bdi>{fmt(r[k].months[index])}</bdi></span>)}
      </div>
    </div>
    <div dir="ltr" className="grid grid-cols-[auto_1fr] gap-3 text-slate-400 text-xs">
      <div className="flex flex-col justify-between h-52 font-mono">{[max,(max+min)/2,min].map(v=><span key={v}>{v.toLocaleString('en-US')}</span>)}</div>
      <div className="min-w-0">
        <svg viewBox="0 0 960 216" className="w-full h-52 cursor-crosshair" preserveAspectRatio="none" role="img"
          aria-label="الأرصدة التراكمية للمحافظ الثلاث"
          onPointerMove={event=>{const b=event.currentTarget.getBoundingClientRect();setIndex(Math.min(48,Math.max(0,Math.round(48*(event.clientX-b.left)/b.width))));}}>
          {[8,58,108,158,208].map(v=><path key={v} d={'M0 '+v+'H960'} stroke="#203046" vectorEffect="non-scaling-stroke"/>)}
          <path d={'M0 '+y(10000)+'H960'} stroke="#64748b" strokeDasharray="4 4"/>
          {engines.map((k,i)=><polyline key={k} points={r[k].months.map((v,j)=>j*20+','+y(v)).join(' ')}
            fill="none" stroke={colors[k]} strokeDasharray={['9 4','none','3 3'][i]} strokeLinejoin="round" strokeWidth="2.6" vectorEffect="non-scaling-stroke"/>)}
          <line x1={20*index} x2={20*index} y1="0" y2="216" stroke="#cbd5e1" opacity="0.7" vectorEffect="non-scaling-stroke"/>
        </svg>
        <div className="flex">{[2022,2023,2024,2025].map(year=><span key={year} className="flex-1 text-center">{year}</span>)}</div>
        <input type="range" aria-label="شهر الرصيد" aria-valuetext={label} min={0} max={48} value={index} onChange={e=>setIndex(+e.target.value)} className="w-full mt-3 accent-emerald-300 cursor-pointer"/>
      </div>
    </div>
  </section>;
}

export function WalkForwardPanel() {
  const [scenario,select]=useState(0);
  const [tab,show]=useState(0);
  const r=reports[scenario];
  return <section dir="rtl" className="space-y-5 text-slate-200 text-sm tabular-nums">
    <header className="flex flex-wrap justify-between items-center gap-3">
      <div>
        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300"><ChartNoAxesCombined size={18}/>اختبار زمني • 16 ربعًا • 2022–2025</div>
        <h2 className="text-2xl sm:text-3xl font-bold mt-2">مقارنة محركات التداول الورقي</h2>
      </div>
      <button onClick={()=>exportQuarters(r)} className="flex gap-2 px-3 py-2.5 bg-slate-800 rounded-lg hover:bg-slate-700 text-xs"><ArrowDownToLine size={16}/>تنزيل الأرباع CSV</button>
    </header>
    <div className="flex flex-wrap gap-2 text-xs font-bold">
      {['الاختبار الأساسي','مضاعفة التكلفة','استبعاد SOL'].map((name,i)=><button key={name} aria-pressed={i===scenario}
        className={'px-3 py-2.5 rounded-lg '+(i===scenario?'bg-emerald-300 text-slate-950':'bg-slate-800 hover:bg-slate-700')} onClick={()=>select(i)}>{name}</button>)}
    </div>
    <p className="text-xs text-slate-300 leading-6">بدأت كل محفظة برصيد <bdi>10,000 USDT</bdi> على {r.symbols.length} عملات. تكلفة كل جهة <bdi dir="ltr">{pct(r.bps/100)}</bdi>. يعتمد تقييم كل ربع على الصفقات المغلقة في الأشهر الـ12 السابقة، بدءًا من 2021.</p>
    <div aria-live="polite" className="grid md:grid-cols-3 gap-3">
      {engines.map(k=><div key={k} className={box}>
        <div className="flex justify-between gap-2 items-center"><strong>{names[k]}</strong><span className="text-xs text-slate-400">{r[k].closed} صفقة</span></div>
        <div className="text-right text-3xl font-bold font-mono mt-3" dir="ltr" style={{color:colors[k]}}>{pct(r[k].total)}</div>
        <div className="flex justify-between gap-2 pt-2 text-xs text-slate-300"><span>أقصى تراجع <bdi dir="ltr">{pct(r[k].maxDrawdown)}</bdi></span><span>شارب {fmt(r[k].sharpe)}</span></div>
      </div>)}
    </div>
    <EquityChart r={r}/>
    <section className={box}>
      <div className="flex flex-wrap gap-2 mb-4">{['التكاليف والمخاطر','الأرباع','أثر كل قاعدة'].map((s,i)=>
        <button key={s} onClick={()=>show(i)} aria-pressed={i===tab} className={'text-xs py-2 px-2 border-b-2 '+(tab===i?'text-emerald-300 border-emerald-300':'text-slate-400 border-transparent')}>{s}</button>)}</div>
      {tab===0 && <table className="w-full text-right text-xs sm:text-sm">
        <thead><tr><th className="pb-2">المقياس</th>{engines.map(k=><th key={k} style={{color:colors[k]}}>{names[k]}</th>)}</tr></thead>
        <tbody>{([
          ['الربح الصافي بالـ USDT', (k)=>fmt(r[k].months[48]-10000)],
          ['تكاليف التداول بالـ USDT', (k)=>fmt(r[k].costs)],
          ['متوسط رأس المال المستثمر',(k)=>pct(r[k].exposure)],
          ['الصفقات الرابحة',(k)=>pct(r[k].winPct)],
          ['مرات تفعيل قفل الخسارة',(k)=>String(r[k].locks)],
        ] as [string,(k:typeof engines[number])=>string][]).map(([name,value])=>
          <tr key={name} className="border-t border-slate-800"><td className="py-3 pl-2">{name}</td>{engines.map(k=><td key={k} dir="ltr">{value(k)}</td>)}</tr>)}</tbody>
      </table>}
      {tab===1 && <>
        <p className="text-xs text-slate-300 mb-3">تفوق الإصدار الثاني على الثابت في {r.folds.filter(f=>f.v2>f.fixed).length} من 16 ربعًا. عمود العينة يحصي صفقات الإصدار الأول المغلقة خلال سنة التقييم لكل الخطط مجتمعة.</p>
        <table className="w-full text-right text-xs sm:text-sm">
          <thead><tr>{['الربع','العينة','الثابت','الأول','الثاني'].map(h=><th key={h}>{h}</th>)}</tr></thead>
          <tbody>{r.folds.map(f=><tr key={f.quarter} className="border-t border-slate-800">
            <td dir="ltr" className="py-2">{f.quarter}</td><td>{f.training}</td>
            {engines.map(k=><td key={k} dir="ltr" className={f[k]<0?'text-rose-300':'text-emerald-300'}>{pct(f[k])}</td>)}
          </tr>)}</tbody>
        </table>
      </>}
      {tab===2 && <>
        <p className="mb-3 leading-6 text-xs text-amber-200">اختبارات تشخيصية أجريت بعد الاطلاع على النتائج. يعطّل كل صف مجموعة قواعد واحدة من الإصدار الثاني. هذه النتائج لا تثبت أن حذفها سيحسن الأداء المستقبلي.</p>
        <table className="w-full text-right text-xs sm:text-sm">
          <thead><tr>{['القاعدة المعطلة','العائد','التراجع','شارب'].map(h=><th key={h}>{h}</th>)}</tr></thead>
          <tbody>{[{...r.v2,omitted:'none'},...r.diagnostics].map(row=>
            <tr className="border-t border-slate-800" key={row.omitted}><td className="py-3 pl-2">{removed[row.omitted]??'جميع القواعد فعّالة'}</td>
              <td dir="ltr">{pct(row.total)}</td><td dir="ltr">{pct(row.maxDrawdown)}</td><td>{fmt(row.sharpe)}</td></tr>)}</tbody>
        </table>
        <h3 className="mt-4 font-bold">أسباب تجاوز إشارات الدخول في الإصدار الثاني</h3>
        {Object.entries(r.skips).map(([label,count])=><div key={label} className="flex gap-2 justify-between text-xs py-2 text-slate-300"><span>{label}</span><span>{count}</span></div>)}
      </>}
    </section>
    <p className="text-xs text-slate-400 leading-6">يتبع الثابت اختراق النطاق، ويختار الأول خطة حسب السوق. يضيف الثاني تقييم الصفقات السابقة وحجم التداول ومهلة إعادة الدخول ويخفّض حجم المراكز مع التقلب أو الارتباط. يقيس الاختبار المحفظة عند الافتتاح والإغلاق فقط، ويفترض استمرار تأكيد المشغّل. فُحصت هذه السنوات في تجارب سابقة، والنتائج لا تضمن الربح.</p>
  </section>;
}
