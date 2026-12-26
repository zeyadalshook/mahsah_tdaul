import React,{useState} from 'react';
import {ArrowDownToLine,Waypoints} from 'lucide-react';
import {BalanceChart} from './BalanceChart';
import {saveCsv} from './trialExport';
import {Activity,Table,names,button,card,inactive,toggle,signed,pct,color} from './ReportParts';
import reports from './v6Results.json';

type Report=typeof reports[number];
const labels:Record<string,string>={...names,timing:'V3 مع التأكيد'};
const scenarios:Record<string,string>={
  core:'الأساسية',cost:'تكلفة مضاعفة',alternate:'الثانية',third:'الثالثة',
  recent:'2026 • الأساسية',recentAlternate:'2026 • الثانية',recentThird:'2026 • الثالثة',
};
const engines=['fixed','v1','v2','v3','v4','v5','v6'];
const diagnostics=['timing','participation','daily'];
const modes={v1:'صعود واسع • V1 مقيّد',v3:'سوق مختلط • V3',defense:'دفاع • وقف الشراء'};

function download(){
  saveCsv('v6-comparison.csv',[
    'scenario,from_utc,through_utc,cost_bps_per_side,engine,net_usdt,return_pct,max_drawdown_pct,sharpe,closed,open,win_pct,costs_usdt,exposure_pct,delayed_entries,expired,v6_minus_engine_low_pp,v6_minus_engine_high_pp',
    ...reports.flatMap(r=>r.results.map(x=>[r.scenario,r.start,r.end,r.bps,x.id,x.net,x.total,x.maxDrawdown,x.sharpe,
      x.closed,x.open,x.winPct,x.costs,x.exposure,x.delayed,x.expired,x.range.low,x.range.high].join(','))),
  ]);
}

function Routes({r}:{r:Report}) {
  const total=Object.values(r.routes).reduce((n,x)=>n+x.days,0);
  const colors={v1:'bg-teal-300',v3:'bg-sky-300',defense:'bg-slate-500'};
  const ids=['v1','v3','defense'] as const;
  return <div className={card}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">اختيارات V6 اليومية</h3>
      <span className="text-xs text-slate-400">{r.switches} تبديلًا</span>
    </div>
    <div className="flex my-4 h-2 rounded-full overflow-hidden">
      {ids.map(id=><div key={id} className={colors[id]} style={{width:100*r.routes[id].days/total+'%'}}/>)}
    </div>
    {ids.map(id=>{
      const row=r.routes[id];
      return <div key={id} className="py-2.5 border-b border-slate-800 text-xs space-y-1.5">
        <div className="flex justify-between gap-2"><strong><i className={'inline-block size-2 rounded-full ml-2 '+colors[id]}/>{modes[id]}</strong><span>{row.days} يومًا</span></div>
        {id!=='defense' && <div className="flex justify-between gap-2 text-slate-400">
          <span>{row.buys} دخولًا • {row.closed} إغلاقًا</span>
          <bdi dir="ltr" className={color(row.pnl)}>{signed(row.pnl)} USDT</bdi>
        </div>}
      </div>;
    })}
    <p className="text-xs text-slate-400 leading-6 mt-3">يتوقف الشراء عند هبوط أو تقلب حاد لأربع عملات فأكثر. وفي بقية الأيام يختار المحرك V1 إذا صعدت خمس عملات على الأقل، وV3 خلاف ذلك. يُنسب الربح لمسار الدخول.</p>
  </div>;
}

function Concentration({r}:{r:Report}){
  const [count,select]=useState(5);
  const closed=r.fills.filter(x=>x.action==='SELL').sort((a,b)=>b.pnl!-a.pnl!);
  const sum=(fills:Report['fills'])=>fills.reduce((net,x)=>net+(x.pnl??0),0);
  const top=closed.slice(0,count);
  const rest=closed.slice(count);
  const symbols=r.symbols.map(s=>({symbol:s,net:sum(closed.filter(f=>f.symbol===s))})).sort((a,b)=>b.net-a.net);
  const peak=Math.max(1,...symbols.map(x=>Math.abs(x.net)));
  return <div className="space-y-4">
    <div className="flex flex-wrap justify-between gap-2 items-center">
      <h3 className="font-bold">ما مدى اعتماد النتيجة على أكبر الصفقات الرابحة؟</h3>
      <label className="flex gap-2 items-center text-xs">عدد الصفقات
        <select className={button+inactive} value={count} onChange={e=>select(Number(e.target.value))}>
          {[1,3,5,10].map(n=><option key={n} value={n}>{n}</option>)}
        </select>
      </label>
    </div>
    <div className="grid gap-5 sm:grid-cols-2">
      <div className="space-y-3 text-xs">
        <div className="flex gap-2 flex-wrap justify-between"><strong>أفضل {count} من {closed.length}</strong>
          <bdi dir="ltr" className={color(sum(top))}>{signed(sum(top))} USDT</bdi></div>
        {top.map(f=><div key={f.symbol+f.at} className="flex flex-wrap gap-2 justify-between text-slate-300">
          <span>{f.symbol.replace('USDT','')}</span>
          <bdi dir="ltr">{f.day} → {f.at.slice(0,10)}</bdi><bdi dir="ltr">{signed(f.pnl!)}</bdi>
        </div>)}
        <div className="border-t border-slate-800 pt-3 flex flex-wrap justify-between gap-2">
          <strong>بقية الصفقات ({rest.length})</strong><bdi dir="ltr" className={color(sum(rest))}>{signed(sum(rest))} USDT</bdi>
        </div>
      </div>
      <div className="space-y-3 text-xs">
        <h4 className="font-bold">صافي كل عملة بالـ USDT</h4>
        {symbols.map(x=><div key={x.symbol} className="flex items-center gap-3">
          <span className="w-12">{x.symbol.replace('USDT','')}</span>
          <div className="flex-1 bg-slate-800 h-1.5 rounded-full">
            <div style={{width:100*Math.abs(x.net)/peak+'%'}} className={'h-full rounded-full '+(x.net>=0?'bg-teal-300':'bg-rose-300')}/>
          </div>
          <bdi dir="ltr" className={'w-20 font-mono '+color(x.net)}>{signed(x.net)}</bdi>
        </div>)}
      </div>
    </div>
    <p className="text-xs leading-6 text-slate-400">تحليل إضافي بعد التجربة. يعرض صافي الصفقات المغلقة بعد التكاليف حسب تاريخ الدخول والخروج. نفصل أكبر النتائج حسابيًا دون إعادة تشغيل المحرك أو افتراض أنه كان سيتجنب هذه الصفقات.</p>
  </div>;
}

export function V6Panel(){
  const [scenario,choose]=useState('core');
  const [target,compare]=useState('v3');
  const [tab,show]=useState(0);
  const r=reports.find(x=>x.scenario===scenario)!;
  const row=(id:string)=>r.results.find(x=>x.id===id)!;
  const v6=row('v6'),other=row(target);
  const {low,high}=other.range;
  const containsZero=low<=0 && high>=0;
  const metrics=[
    ['العائد التراكمي',pct(v6.total),pct(other.total),v6.total-other.total],
    ['أقصى تراجع',pct(v6.maxDrawdown),pct(other.maxDrawdown),v6.maxDrawdown-other.maxDrawdown],
    ['صافي الربح بالـ USDT',signed(v6.net),signed(other.net),v6.net-other.net],
  ] as const;
  return <section dir="rtl" className="space-y-4 text-slate-200 text-sm tabular-nums">
    <header className="flex gap-3 items-center justify-between flex-wrap">
      <div>
        <div className="text-teal-300 text-xs font-bold flex items-center gap-2"><Waypoints size={17}/>مختبر التداول الورقي • V6</div>
        <h2 className="text-2xl sm:text-3xl font-bold mt-2">أداء التبديل حسب حالة السوق</h2>
      </div>
      <button className={button+inactive} onClick={download}><ArrowDownToLine size={16}/>تنزيل المقارنات الـ70 CSV</button>
    </header>
    <div className="flex flex-wrap gap-2">
      {Object.keys(scenarios).map(id=><button key={id} aria-pressed={id===scenario} className={toggle(id===scenario)}
        onClick={()=>choose(id)}>{scenarios[id]}</button>)}
    </div>
    <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-300">
      <bdi dir="ltr">{r.start} → {r.end}</bdi>
      <span>تكلفة كل جهة <bdi dir="ltr">{pct(r.bps/100)}</bdi></span>
      <span>رصد كل أربع ساعات والإغلاق اليومي</span>
      <bdi dir="ltr">{r.symbols.map(s=>s.replace('USDT','')).join(' · ')}</bdi>
    </div>
    <div className="flex flex-wrap gap-2 justify-between items-center">
      <label className="font-semibold flex flex-wrap items-center gap-2">قارن V6 مع
        <select aria-label="المحرك المرجعي" className={button+inactive+' text-amber-200'} value={target} onChange={e=>compare(e.target.value)}>
          {[...engines.slice(0,-1),...diagnostics].map(id=><option key={id} value={id}>{labels[id]}</option>)}
        </select>
      </label>
      <span className="text-slate-400 text-xs">الأرقام الكبيرة تخص V6. يُحسب الفرق بطرح قيمة المرجع منها.</span>
    </div>
    <div className="grid sm:grid-cols-3 gap-3" aria-live="polite">
      {metrics.map(([name,value,ref,delta],i)=><div key={name} className={card}>
        <div className="flex items-center justify-between gap-2 flex-wrap"><strong>{name}</strong>
          <span className="text-xs text-amber-200">{labels[target]}　<bdi dir="ltr">{ref}</bdi></span></div>
        <div className="flex gap-2 justify-between flex-wrap items-baseline mt-3">
          <bdi dir="ltr" className="text-2xl font-bold font-mono">{value}</bdi>
          <span className={'text-xs '+color(i===1?-delta:delta)}><bdi dir="ltr">{signed(delta)}</bdi> {i===2?'USDT':'نقطة مئوية'}</span>
        </div>
      </div>)}
    </div>
    <div className="grid lg:grid-cols-[1.85fr_1fr] gap-4">
      <BalanceChart r={r} key={r.scenario} shown={[v6,other]} names={labels} palette={['#5eead4','#fbbf24']}/>
      <Routes r={r}/>
    </div>
    <details className="bg-slate-900 px-4 py-3 rounded-xl text-xs leading-6 text-slate-300">
      <summary className="cursor-pointer">نطاق فرق العائد عن {labels[target]} في 95% من العينات المعاد سحبها من <bdi dir="ltr">{signed(low)}</bdi> إلى <bdi dir="ltr">{signed(high)}</bdi> نقطة مئوية
        {containsZero && <span className="text-amber-200"> • يشمل الصفر</span>}</summary>
      <p className="mt-2">أعدنا سحب فترات من 28 يومًا ألفي مرة، واستخدمنا نفس الأيام للطرفين لحساب العائد المركب. يوضح النطاق الأوسط حساسية الفرق لتكرار الفترات. لا يُثبت التفوق المستقبلي ولا يعالج تحيز اختيار العملات وتعدد التجارب.</p>
    </details>
    <div className="flex flex-wrap gap-2">
      {['المحركات السبعة','أثر التبديل والتوقيت','سجل V6','تركيز الأرباح'].map((label,i)=>
        <button key={i} aria-pressed={tab===i} className={toggle(tab===i)} onClick={()=>show(i)}>{label}</button>)}
    </div>
    <div className={card}>
      {tab===0 && <Table rows={engines.map(row)} highlight={target} focus="v6"/>}
      {tab===1 && <>
        <p className="text-xs text-slate-300 leading-6 mb-4">نقارن كل مسار مع التأكيد عند تشغيله منفردًا، ثم نختبر التبديل مع تأكيد الأربع ساعات وبدونه. يحسب العمود الأخير الفرق عن V3 الأصلي. أُجّل {v6.delayed} شراءً في V6 وانتهت {v6.expired} فرصة دون تأكيد.</p>
        <Table rows={['v3',...diagnostics,'v6'].map(row)} highlight={target} base={row('v3')} focus="v6" labelsById={labels}/>
      </>}
      {tab===3 && <Concentration r={r} key={scenario}/>}
      {tab===2 && <Activity r={r} key={scenario} engine={v6}/>}
    </div>
    <footer className="text-xs leading-6 text-slate-400">محاكاة تاريخية دون أوامر حقيقية. شارب محسوب من عوائد الإغلاق اليومية على أساس سنوي. قُيّمت المراكز المفتوحة بسعر السوق دون رسوم تصفية. المجموعة الثالثة تضم عملات جديدة للتجربة في فترات سبق فحصها. لا تضمن النتائج أرباحًا مستقبلية.</footer>
  </section>;
}
