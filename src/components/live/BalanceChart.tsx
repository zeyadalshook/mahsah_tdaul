import React, {useState} from 'react';

const box = 'min-w-0 rounded-2xl border border-slate-800 bg-slate-950/80 p-4 sm:p-5';
const fmt = (n:number) => n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});

export function BalanceChart({r,shown,names,palette}:{
  r:{dates:string[];start:string;end:string};
  shown:{id:string;curve:number[]}[];
  names:Record<string,string>;
  palette:string[];
}) {
  const last=r.dates.length-1;
  const [idx,move]=useState(last);
  const values=shown.flatMap(item=>item.curve);
  const unit=last>12 ? 250 : 50;
  const min=Math.floor(Math.min(...values)/unit)*unit;
  const max=Math.max(min+unit,Math.ceil(Math.max(...values)/unit)*unit);
  const x=(i:number)=>i*960/last;
  const y=(v:number)=>8+(max-v)*184/(max-min);
  const label=idx ? r.dates[idx] : 'البداية';
  return <div className={box}>
    <div className="flex gap-3 flex-wrap justify-between">
      <h3 className="font-bold">الرصيد الشهري بالـ USDT</h3>
      <bdi className="text-slate-400 font-mono">{label}</bdi>
    </div>
    <div className="text-xs flex gap-3 flex-wrap mt-3">
      {shown.map((s,i)=><span key={s.id} style={{color:palette[i]}}>{['━','┄','┈'][i]} {names[s.id]}　<bdi>{fmt(s.curve[idx])}</bdi></span>)}
    </div>
    <div dir="ltr" className="grid grid-cols-[auto_1fr] mt-4 gap-2 sm:gap-4">
      <div className="font-mono text-[11px] text-slate-400 h-48 flex flex-col justify-between">
        {[max,(max+min)/2,min].map(v=><span key={v}>{v.toLocaleString('en-US')}</span>)}
      </div>
      <div className="min-w-0">
        <svg role="img" aria-label="الأرصدة عبر الزمن" viewBox="0 0 960 200" preserveAspectRatio="none"
          className="h-48 w-full cursor-crosshair" onPointerMove={e=>{
            const bounds=e.currentTarget.getBoundingClientRect();
            move(Math.max(0,Math.min(last,Math.round(last*(e.clientX-bounds.left)/bounds.width))));
          }}>
          {[8,54,100,146,192].map(v=><path key={v} d={'M0 '+v+'H960'} stroke="#233148"/>)}
          <path d={'M0 '+y(10000)+'H960'} stroke="#64748b" strokeDasharray="4 5"/>
          {shown.map((s,i)=><polyline key={s.id} fill="none" strokeWidth={i===0?2.8:2} stroke={palette[i]}
            strokeDasharray={['none','8 4','3 4'][i]} vectorEffect="non-scaling-stroke" strokeLinejoin="round"
            points={s.curve.map((v,j)=>x(j)+','+y(v)).join(' ')}/>)}
          <line x1={x(idx)} x2={x(idx)} y1="0" y2="200" vectorEffect="non-scaling-stroke" stroke="#cbd5e1" opacity=".7"/>
        </svg>
        <input aria-label="تاريخ الرصيد" aria-valuetext={label} type="range" min="0" max={last} value={idx} onChange={e=>move(+e.target.value)}
          className="accent-slate-300 mt-3 w-full cursor-pointer"/>
        <div className="flex justify-between text-[11px] text-slate-400"><span>{r.start}</span><span>{r.end}</span></div>
      </div>
    </div>
    <p className="text-slate-400 mt-3 text-xs leading-6">يبدأ كل حساب برصيد <bdi>10,000 USDT</bdi>. التراجع محسوب من جميع أسعار الرصد. تنتهي السلسلة عند آخر يوم في الاختبار.</p>
  </div>;
}
