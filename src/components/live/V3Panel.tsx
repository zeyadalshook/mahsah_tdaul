import React, {useState} from 'react';
import {ArrowDownToLine, FlaskConical, Scale} from 'lucide-react';
import reports from './v3Results.json';
import {saveCsv} from './trialExport';

type Report = typeof reports[number];
const engines = ['v3','neutral','v2','adaptive','fixed'] as const;
type Engine = typeof engines[number];
const metrics = ['العائد','أقصى تراجع','صافي USDT','إغلاقات','متوسط الاستثمار','التكلفة USDT'];
const names = {fixed:'الاختراق الثابت',adaptive:'المتكيّف V1',v2:'المتكيّف V2',v3:'المتكيّف V3',neutral:'وزن ثابت 75%'};
const fmt = (n:number) => n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const signed = (n:number) => (n>0?'+':'') + fmt(n);
const pct = (n:number) => fmt(n)+'%';
const box = 'bg-slate-950/70 rounded-2xl border border-slate-800 p-4 sm:p-5 min-w-0';
const tab = 'text-xs font-bold py-2.5 px-3 rounded-lg transition cursor-pointer ';
const control = (current:boolean) => tab+(current?'bg-cyan-300 text-slate-950':'bg-slate-800 text-slate-200 hover:bg-slate-700');

function download(r:Report) {
  saveCsv('v3-'+r.period+'-'+r.bps+'bps-'+r.symbols.length+'assets.csv',[
    'utc,fixed_usdt,v1_usdt,v2_usdt,v3_usdt,neutral_usdt',
    ...r.curve.map(p=>[p.date,p.fixed,p.adaptive,p.v2,p.v3,p.neutral].join(',')),
  ]);
}

function Curve({r,reference}:{r:Report;reference:Engine}) {
  const last = r.curve.length-1;
  const [idx,setIdx] = useState(last);
  const point = r.curve[idx];
  const values = r.curve.flatMap(p=>[p.v3,p[reference]]);
  const unit = r.period === 'validation' ? 2 : 250;
  const min = Math.floor(Math.min(...values)/unit)*unit-unit;
  const max = Math.ceil(Math.max(...values)/unit)*unit+unit;
  const x = (i:number) => i*960/last;
  const y = (v:number) => 10+180*(max-v)/(max-min);
  const label = idx ? point.date : 'البداية';
  const color = '#67e8f9';
  return <div className="mt-4">
    <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs items-center">
      <bdi className="font-mono font-bold">{label}</bdi>
      <span className="text-cyan-200">━ <bdi>V3</bdi>　<bdi>{fmt(point.v3)}</bdi></span>
      <span className="text-amber-200">┄ {names[reference]}　<bdi>{fmt(point[reference])}</bdi></span>
    </div>
    <div dir="ltr" className="grid grid-cols-[auto_1fr] gap-3 mt-3">
      <div className="flex h-48 flex-col justify-between font-mono text-[11px] text-slate-400">{[max,(max+min)/2,min].map(n=><span key={n}>{fmt(n)}</span>)}</div>
      <div className="min-w-0">
        <svg role="img" aria-label="تغير الرصيد عبر الفترة المحددة" viewBox="0 0 960 200" preserveAspectRatio="none"
          className="h-48 w-full cursor-crosshair" onPointerMove={e=>{
            const b = e.currentTarget.getBoundingClientRect();
            setIdx(Math.max(0,Math.min(last,Math.round(last*(e.clientX-b.left)/b.width))));
          }}>
          {[10,55,100,145,190].map(v=><path key={v} d={'M0 '+v+'H960'} stroke="#243246"/>)}
          <path d={'M0 '+y(10000)+'H960'} stroke="#64748b" strokeDasharray="5 6"/>
          {(['v3',reference] as const).map((k,i)=><polyline key={k} fill="none" strokeWidth={i?2:2.5} strokeLinejoin="round"
            vectorEffect="non-scaling-stroke" strokeDasharray={i?'7 4':'none'} stroke={i?'#fde68a':color}
            points={r.curve.map((row,j)=>x(j)+','+y(row[k])).join(' ')}/>)}
          <line x1={x(idx)} x2={x(idx)} y1={0} y2={200} stroke="#e2e8f0" opacity="0.6" vectorEffect="non-scaling-stroke"/>
        </svg>
        <input type="range" aria-label="تاريخ الرصيد" aria-valuetext={label} min={0} max={last} value={idx}
          onChange={e=>setIdx(+e.target.value)} className="w-full accent-cyan-300 cursor-pointer mt-2"/>
        <div className="text-[11px] text-slate-400 flex justify-between"><span>{r.first}</span><span>{r.last}</span></div>
      </div>
    </div>
  </div>;
}

function Breakdown({r}:{r:Report}) {
  const {regimes:g} = r;
  const n = r.days*r.symbols.length;
  const rows = [
    ['تقلب حاد',g.HIGH_VOL_CRASH,'#fbbf24'], ['اتجاه هابط',g.TRENDING_BEAR,'#fb7185'],
    ['عرضي أو انتقالي',g.RANGING_CHOP,'#94a3b8'], ['اتجاه صاعد',g.TRENDING_BULL,'#34d399'],
  ] as const;
  return <div className={box}>
    <h3 className="font-bold">حالات السوق عند تقييم الدخول</h3>
    <p className="text-slate-400 text-xs leading-6 mt-2">{n.toLocaleString('en-US')} قراءة، واحدة لكل عملة في اليوم. يمنع الهبوط أو التقلب الحاد دخول مراكز جديدة في <bdi dir="ltr">{pct(100*(g.TRENDING_BEAR+g.HIGH_VOL_CRASH)/n)}</bdi> من القراءات.</p>
    <div className="flex h-3 rounded-full overflow-hidden my-4">{rows.map(([name,num,color])=>
      <div key={name} style={{background:color,width:100*num/n+'%'}}/>)}</div>
    {rows.map(([name,num,color])=><div key={name} className="flex items-center justify-between gap-2 text-xs py-1.5">
      <span className="flex gap-2 items-center"><span className="h-2 w-2 rounded-full" style={{background:color}}/>{name}</span>
      <bdi dir="ltr">{num.toLocaleString('en-US')}　{pct(100*num/n)}</bdi>
    </div>)}
    <p className="mt-4 pt-3 border-t border-slate-800 text-xs text-slate-300 leading-6">سجل التهيئة عند البداية يضم {r.warmupExits} صفقة مغلقة عبر جميع الخطط. متوسط وزن صفقات <bdi>V3</bdi> المنفذة {r.meanWeightPct==null?'—':pct(r.meanWeightPct)}. عدد الأيام التي خُفّض فيها الحجم بسبب السقف اليومي <bdi>{r.cappedDays}</bdi>.</p>
  </div>;
}

export function V3Panel() {
  const [period,setPeriod] = useState('validation');
  const [scenario,select] = useState(0);
  const [reference,compare] = useState<Engine>('fixed');
  const r = reports.filter(item=>item.period===period)[scenario];
  const validation = period==='validation';
  const diff = r.v3.net-r.neutral.net;
  return <section dir="rtl" className="space-y-4 text-slate-200 tabular-nums text-sm">
    <header className="flex items-center justify-between flex-wrap gap-3">
      <div>
        <div className="flex items-center gap-2 text-cyan-300 text-xs font-bold"><FlaskConical size={17}/>مختبر التداول الورقي　/　V3</div>
        <h2 className="text-2xl sm:text-3xl font-bold mt-2">هل حسّن توزيع رأس المال الأداء؟</h2>
      </div>
      <button onClick={()=>download(r)} className={control(false)+' flex items-center gap-2'}><ArrowDownToLine size={16}/>تنزيل الأرصدة CSV</button>
    </header>
    <div className="flex justify-between flex-wrap gap-3">
      <div className="flex gap-2 flex-wrap">{['validation','development'].map((p,i)=>
        <button key={p} className={control(p===period)} aria-pressed={p===period} onClick={()=>setPeriod(p)}>{i?<>التطوير • <bdi dir="ltr">2022–2025</bdi></>:'التحقق اللاحق • 2026'}</button>)}</div>
      <div className="flex gap-2 flex-wrap">{['الاختبار الأساسي','مضاعفة التكلفة','استبعاد SOL'].map((s,i)=>
        <button key={s} aria-pressed={i===scenario} onClick={()=>select(i)} className={control(i===scenario)}>{s}</button>)}</div>
    </div>
    <div className="flex gap-x-4 gap-y-1 flex-wrap text-xs text-slate-300">
      <bdi dir="ltr">{r.first} → {r.last}</bdi><span>{r.days} يومًا</span><span>{r.symbols.length} عملات</span>
      <span>التكلفة لكل جهة <bdi dir="ltr">{pct(r.bps/100)}</bdi></span><span>رصيد البداية <bdi>10,000 USDT</bdi></span>
    </div>
    <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 text-amber-200 text-xs leading-6 px-4 py-2.5">
      {validation ? <>أغلق <bdi>V3</bdi> صفقة واحدة فقط خلال فترة التحقق. لا تكفي هذه العينة لإثبات تفوقه أو تقدير عائد سنوي.</>
      : 'سبق فحص هذه السنوات خلال تطوير القواعد. هذه مقارنة تاريخية استكشافية ولا تثبت الربحية المستقبلية.'}
    </div>
    <div className="grid lg:grid-cols-[1.75fr_1fr] gap-4">
      <div className={box}>
        <div className="flex gap-3 justify-between items-center flex-wrap">
          <h3 className="font-bold">رصيد {validation?'الإغلاق اليومي':'نهاية الشهر'} بالـ USDT</h3>
          <label className="text-xs flex gap-2 items-center">قارن مع
            <select value={reference} onChange={e=>compare(e.target.value as Engine)} className="rounded-lg bg-slate-800 px-2 py-2 text-amber-100">
              {engines.filter(k=>k!=='v3').map(k=><option key={k} value={k}>{names[k]}</option>)}
            </select>
          </label>
        </div>
        <Curve key={period} r={r} reference={reference}/>
      </div>
      <Breakdown r={r}/>
    </div>
    <section className={box}>
      <div className="flex gap-3 justify-between items-center flex-wrap">
        <h3 className="font-bold flex items-center gap-2"><Scale size={17} className="text-cyan-300"/>مقارنة العائد والمخاطر</h3>
        <p className="text-xs text-slate-300">فرق صافي <bdi>V3</bdi> عن تجربة الوزن الثابت　<bdi dir="ltr" className="text-cyan-200 font-bold">{signed(diff)} USDT</bdi></p>
      </div>
      <div className="overflow-x-auto mt-3">
        <table className="block sm:table w-full text-xs sm:text-sm text-right">
          <thead className="hidden sm:table-header-group text-slate-400 text-xs"><tr>{['المحرك',...metrics].map(h=><th key={h} className="pl-4 py-2">{h}</th>)}</tr></thead>
          <tbody className="block sm:table-row-group">{engines.map(k=><tr key={k} className={'grid grid-cols-3 gap-2 py-3 sm:table-row border-t border-slate-800 '+(k==='v3'?'text-cyan-200 font-bold':'')}>
            <td className="col-span-3 font-bold sm:font-normal sm:pl-4 sm:py-3">{names[k]}</td>
            {[pct(r[k].total),pct(r[k].maxDrawdown),signed(r[k].net),r[k].closed,pct(r[k].exposure),fmt(r[k].costs)].map((v,i)=>
              <td key={i} className="sm:pl-4"><span className="block sm:hidden text-[10px] font-normal text-slate-400 mb-1">{metrics[i]}</span><bdi dir="ltr">{v}</bdi></td>)}
          </tr>)}</tbody>
        </table>
      </div>
      <p className="text-xs text-slate-400 leading-6 mt-2">تستخدم التجربة الضابطة وزنًا ثابتًا قدره 75% مع بقية قواعد <bdi>V3</bdi> نفسها. يغيّر المحرك الوزن حسب صفقات سابقة مشابهة وحجم التداول. وزن الصفقة يحدد حجمها ولا يعبّر عن احتمال الربح.</p>
    </section>
    {validation && <div className={box}>
      <h3 className="font-bold mb-2">سجل تنفيذ الصفقات في <bdi>V3</bdi></h3>
      {r.validationFills.map(f=><div key={f.date+f.action} className="flex flex-wrap gap-x-5 gap-y-1 py-1 text-xs text-slate-300">
        <bdi>{f.date}</bdi><bdi>{f.symbol}</bdi><span>{f.action==='BUY'?'دخول':'خروج'} عند <bdi>{f.price}</bdi></span>
        {f.pnl!=null && <span className="text-cyan-200">الصافي <bdi dir="ltr">{signed(f.pnl)} USDT</bdi></span>}
      </div>)}
    </div>}
    <footer className="text-xs leading-6 text-slate-400">تبدأ كل فترة دون مراكز مفتوحة. تستخدم الإشارة الشموع السابقة ونرصد الأسعار عند الافتتاح والإغلاق فقط. قد يتجاوز التراجع الفعلي التراجع المحسوب. سقف مشتريات <bdi>V3</bdi> الجديدة 5% يوميًا. المصدر {validation?'شموع Binance اليومية العامة':'ملفات الأسعار في المشروع'}. لم تُرسل أوامر حقيقية.</footer>
  </section>;
}
