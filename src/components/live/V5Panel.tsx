import React,{useState} from 'react';
import {ArrowDownToLine,FlaskConical} from 'lucide-react';
import {BalanceChart} from './BalanceChart';
import {saveCsv} from './trialExport';
import reports from './v5Results.json';

import {Activity,Table,names,button,card,inactive,toggle,fmt,signed,pct,color} from './ReportParts';

const scenarios:Record<string,string> = {
  core:'السنوات الأربع',cost:'تكلفة مضاعفة',alternate:'عملات أخرى',
  recent:'2026 • الأساسية',recentAlternate:'2026 • الأخرى',
};
function exportAll(){
  saveCsv('v5-comparison.csv',[
    'scenario,from_utc,through_utc,cost_bps_per_side,engine,net_usdt,return_pct,max_drawdown_pct,sharpe,closed,open,win_pct,costs_usdt,exposure_pct,delayed_entries,expired,cancelled,limited_by_plan,trailing_exits',
    ...reports.flatMap(r=>r.results.map(x=>[r.scenario,r.start,r.end,r.bps,x.id,x.net,x.total,x.maxDrawdown,
      x.sharpe,x.closed,x.open,x.winPct,x.costs,x.exposure,x.delayed,x.expired,x.cancelled,x.limited,x.trails].join(','))),
  ]);
}
export function V5Panel(){
  const [scenario,choose]=useState(0);
  const [target,compare]=useState('v4');
  const [tab,setTab]=useState(0);
  const r=reports[scenario];
  const row=(id:string)=>r.results.find(s=>s.id===id)!;
  const v5=row('v5'), other=row(target), v3=row('v3');
  const engines=['fixed','v1','v2','v3','v4','v5'];
  const differences=[
    {label:'العائد التراكمي',value:pct(v5.total),delta:v5.total-other.total,unit:'نقطة مئوية'},
    {label:'أقصى تراجع',value:pct(v5.maxDrawdown),delta:v5.maxDrawdown-other.maxDrawdown,unit:'نقطة مئوية'},
    {label:'الصافي بالـ USDT',value:signed(v5.net),delta:v5.net-other.net,unit:'USDT'},
  ];
  return <section dir="rtl" className="space-y-4 text-slate-200 text-sm tabular-nums">
    <header className="flex gap-3 items-center justify-between flex-wrap">
      <div>
        <div className="text-teal-300 text-xs font-bold flex items-center gap-2"><FlaskConical size={17}/>مختبر التداول الورقي • V5</div>
        <h2 className="text-2xl sm:text-3xl font-bold mt-2">مقارنة محركات التداول الستة</h2>
      </div>
      <button className={button+inactive} onClick={exportAll}><ArrowDownToLine size={16}/>تنزيل المقارنات الـ45 CSV</button>
    </header>
    <div className="flex flex-wrap gap-2">
      {reports.map((s,i)=><button key={s.scenario} aria-pressed={i===scenario} className={toggle(i===scenario)}
        onClick={()=>choose(i)}>{scenarios[s.scenario]}</button>)}
    </div>
    <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-300">
      <bdi dir="ltr">{r.start} → {r.end}</bdi>
      <span>التكلفة لكل جهة <bdi dir="ltr">{pct(r.bps/100)}</bdi></span>
      <span>رصد كل أربع ساعات وعند الإغلاق اليومي</span>
      <bdi dir="ltr">{r.symbols.map(s=>s.replace('USDT','')).join(' · ')}</bdi>
    </div>
    <div className="flex flex-wrap gap-3 items-center justify-between">
      <label className="font-semibold flex flex-wrap items-center gap-3">قارن V5 مع
        <select aria-label="المحرك المرجعي" className={button+inactive+' text-amber-200'} value={target} onChange={e=>compare(e.target.value)}>
          {engines.slice(0,-1).map(id=><option key={id} value={id}>{names[id]}</option>)}
        </select>
      </label>
      <span className="text-slate-400 text-xs">الأرقام الكبيرة تخص V5، وتحتها الفرق عن المرجع المحدد.</span>
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" aria-live="polite">
      {differences.map((item,i)=><div className={card} key={item.label}>
        <div className="flex justify-between items-center gap-2 flex-wrap"><strong>{item.label}</strong>
          <span className="text-xs text-slate-400">{names[target]}　<bdi dir="ltr">{[pct(other.total),pct(other.maxDrawdown),signed(other.net)][i]}</bdi></span></div>
        <div className="flex flex-wrap items-baseline gap-2 justify-between mt-3">
          <bdi dir="ltr" className="font-mono text-2xl font-bold">{item.value}</bdi>
          <span className={'text-xs '+color(i===1?-item.delta:item.delta)}><bdi dir="ltr">{signed(item.delta)}</bdi> {item.unit}</span>
        </div>
      </div>)}
    </div>
    <div className="grid lg:grid-cols-[1.85fr_1fr] gap-4">
      <BalanceChart r={r} key={r.scenario} shown={[v5,other]} names={names} palette={['#5eead4','#fbbf24']}/>
      <div className={card}>
        <h3 className="font-bold">قرارات الإصدار الخامس</h3>
        <div className="space-y-3 text-xs my-4">
          {([['صفقات مغلقة',v5.closed],['دخول مؤجل بعد منتصف الليل',v5.delayed],['فرص انتهت دون تأكيد',v5.expired],
            ['طلبات قيّدتها ميزانية الخطة',v5.limited],['خروج بوقف متحرك',v5.trails]] as const).map(([label,n])=>
            <div key={label} className="flex justify-between items-center border-b border-slate-800 pb-2 gap-2">
              <span className="text-slate-300">{label}</span><b className="text-teal-200 text-sm">{n}</b>
            </div>)}
        </div>
        <p className="text-xs text-slate-400 leading-6">تُستخدم الإشارة اليومية حتى نهاية اليوم. ينتظر الدخول شمعة صاعدة مكتملة لأربع ساعات وسعرًا ضمن 2% من إغلاق اليوم السابق. يتغيّر الوقف حسب الاتجاه بعد صعود 12%.</p>
      </div>
    </div>
    <div className="flex flex-wrap gap-2">
      {['المحركات الستة','أثر الإضافات','سجل V5'].map((name,i)=>
        <button key={i} className={toggle(tab===i)} aria-pressed={tab===i} onClick={()=>setTab(i)}>{name}</button>)}
    </div>
    <div className={card}>
      {tab===0 && <Table rows={engines.map(row)} highlight={target}/>}
      {tab===1 && <>
        <p className="text-xs text-slate-300 leading-6 mb-4">نضيف كل قاعدة بمفردها إلى V3 ثم نجمع القواعد الثلاث في V5. الفرق المالي عن V3 بعد التكاليف. تتفاعل القواعد، لذلك لا تُجمع الفروق.</p>
        <Table rows={['v3','exit','budgets','timing','v5'].map(row)} highlight="v3" base={v3}/>
        <div className="bg-slate-900 rounded-xl mt-4 p-4 leading-6 text-xs text-slate-300">
          <h3 className="text-sm text-slate-100 font-bold mb-2">ماذا لو خفّضنا حجم صفقات V3 إلى النصف؟</h3>
          <p>في فحص إضافي بعد التجربة احتفظنا بنصف رأس المال نقدًا ونفّذنا نصف كمية كل صفقة من V3 في توقيتها نفسه.</p>
          <div className="flex gap-x-6 gap-y-1 flex-wrap mt-2 text-amber-200">
            <span>العائد <bdi dir="ltr">{pct(r.cashControl.total)}</bdi></span>
            <span>أقصى تراجع <bdi dir="ltr">{pct(r.cashControl.maxDrawdown)}</bdi></span>
            <span>متوسط الاستثمار <bdi dir="ltr">{pct(r.cashControl.exposure)}</bdi></span>
          </div>
        </div>
      </>}
      {tab===2 && <Activity r={r} key={r.scenario} engine={v5}/>}
    </div>
    <footer className="text-xs text-slate-400 leading-6">محاكاة تاريخية دون أوامر حقيقية. أُعيد حساب كل المحركات بتواتر الرصد نفسه، فتختلف الأرقام عن تقارير الرصد اليومي السابقة. شارب محسوب من العوائد اليومية ومحوّل إلى أساس سنوي. سُعّرت المراكز المفتوحة في النهاية بسعر السوق دون تصفية. تتداخل الفترات وتتأثر النتائج باختيار العملات، ولا تضمن عائدًا مستقبليًا.</footer>
  </section>;
}
