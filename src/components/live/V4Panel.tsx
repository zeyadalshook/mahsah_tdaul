import {BalanceChart} from './BalanceChart';
import React, {useState} from 'react';
import {ArrowDownToLine, ChartNoAxesCombined} from 'lucide-react';
import reports from './v4Results.json';
import {saveCsv} from './trialExport';

type Report = typeof reports[number];
const titles: Record<string,string> = {
  core:'الاختبار الأساسي', cost:'مضاعفة التكلفة', alternate:'سبع عملات أخرى',
  daily:'2026 • رصد يومي', fourHour:'2026 • كل 4 ساعات',
};
const names: Record<string,string> = {
  fixed:'الاختراق الثابت', v3:'المتكيّف V3', v4:'الإصدار الكامل V4',
  weekly:'التأكيد الأسبوعي', momentum:'ترتيب الزخم', partial:'بيع الثلث', trailing:'الوقف المتحرك',
};
const descriptions:Record<string,string> = {
  fixed:'يدخل عند اختراق أعلى سعر لعشرين يومًا ويخرج عند كسر أدنى عشرة أيام أو بلوغ الوقف.',
  v3:'يوزّع رأس المال حسب أداء الخطة وحجم التداول والتقلب والارتباط.',
  weekly:'يخفض حجم الدخول إلى النصف عندما يقع آخر إغلاق أسبوعي دون متوسط الأسابيع الثمانية السابقة.',
  momentum:'يقارن عوائد 20 و60 يومًا، فيزيد وزن أقوى عملتين بزخم موجب ويخفض وزن الأضعف.',
  partial:'يبيع ثلث الكمية مرة واحدة عند أول رصد لارتفاع السعر 10% أو أكثر من الدخول.',
  trailing:'بعد ارتفاع 10% يغلق المركز عند تراجع السعر 6% عن أعلى سعر مرصود.',
  v4:'يجمع التأكيد الأسبوعي وترتيب الزخم وبيع الثلث والوقف المتحرك مع قواعد V3.',
};
const box = 'min-w-0 rounded-2xl border border-slate-800 bg-slate-950/80 p-4 sm:p-5';
const button = 'text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2.5 flex items-center gap-2 cursor-pointer';
const fmt = (n:number) => n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const pct = (n:number) => fmt(n)+'%';
const signed = (n:number) => (n>0?'+':'')+fmt(n);
const metrics = ['العائد','أقصى تراجع','شارب','الصفقات المغلقة','نسبة الفوز','متوسط الاستثمار','تكلفة USDT'];
const palette = ['#c4b5fd','#67e8f9','#fbbf24'];

function summaryCsv(report:Report) {
  saveCsv('v4-'+report.scenario+'.csv',[
    'start_utc,end_utc,bps_per_side,scenario,variant,net_usdt,return_pct,max_drawdown_pct,sharpe,closed,open,win_pct,mean_exposure_pct,costs_usdt,partial_sales,trailing_exits',
    ...report.results.map(x=>[report.start,report.end,report.bps,report.scenario,x.id,x.net,x.total,x.maxDrawdown,
      x.sharpe,x.closed,x.open,x.winPct,x.exposure,x.costs,x.partials,x.trails].join(',')),
  ]);
}
function fillsCsv(report:Report) {
  saveCsv('v4-fills-'+report.scenario+'.csv',[
    'timestamp_utc,symbol,plan,action,price,quantity,fee_usdt,leg_pnl_usdt,full_trade_pnl_usdt,trailing_stop',
    ...report.fills.map(f=>[f.at,f.symbol,f.plan,f.action,f.price,f.quantity,f.fee,f.pnl,f.tradePnl,f.trailing].join(',')),
  ]);
}

function Fills({r}:{r:Report}) {
  const [symbol,select]=useState('');
  const [page,go]=useState(0);
  const rows=r.fills.filter(f=>!symbol||f.symbol===symbol).reverse();
  const size=8;
  const pages=Math.max(1,Math.ceil(rows.length/size));
  return <div className={box}>
    <div className="flex justify-between flex-wrap gap-3 items-center">
      <h3 className="font-bold">تنفيذات V4 <span className="font-normal text-slate-400">• {rows.length}</span></h3>
      <select className={button} aria-label="عملة التنفيذ" value={symbol} onChange={e=>{select(e.target.value);go(0);}}>
        <option value="">كل العملات</option>
        {r.symbols.map(s=><option key={s}>{s}</option>)}
      </select>
      <button className={button} onClick={()=>fillsCsv(r)}><ArrowDownToLine size={15}/>تنزيل كل التنفيذات CSV</button>
    </div>
    <p className="text-xs text-slate-400 my-3 leading-6">التواريخ بتوقيت UTC. يظهر صافي الصفقة عند البيع الأخير ويشمل عائد البيع الجزئي وجميع التكاليف.</p>
    {rows.slice(page*size,(page+1)*size).map(f=><div key={f.at+f.symbol+f.action}
      className="border-t border-slate-800 grid grid-cols-2 sm:grid-cols-5 py-3 gap-2 text-xs items-center">
      <bdi className="text-slate-400">{f.at.slice(0,19).replace('T',' ')}</bdi>
      <strong>{f.symbol}</strong>
      <span className={f.action==='BUY'?'text-cyan-300':f.action==='PARTIAL'?'text-amber-200':'text-violet-200'}>
        {f.action==='BUY'?'شراء':f.action==='PARTIAL'?'بيع الثلث':f.trailing?'وقف متحرك':'إغلاق'}</span>
      <span>السعر <bdi>{f.price}</bdi></span>
      {f.tradePnl!=null && <bdi dir="ltr" className={'text-right '+(f.tradePnl>=0?'text-emerald-300':'text-rose-300')}>{signed(f.tradePnl)} USDT</bdi>}
    </div>)}
    <div className="flex justify-between gap-2 items-center text-xs mt-3">
      <button disabled={!page} className={button+' disabled:opacity-40'} onClick={()=>go(page-1)}>السابق</button>
      <span>{page+1} من {pages}</span>
      <button disabled={page>=pages-1} className={button+' disabled:opacity-40'} onClick={()=>go(page+1)}>التالي</button>
    </div>
  </div>;
}

export function V4Panel() {
  const [scenario,choose]=useState(0);
  const [focus,select]=useState('v4');
  const [ledger,showLedger]=useState(false);
  const r=reports[scenario];
  const get=(id:string)=>r.results.find(item=>item.id===id)!;
  const v4=get('v4'), v3=get('v3'), fixed=get('fixed');
  const chosen=get(focus);
  const comparison=[chosen,v3,fixed];
  const delta=chosen.net-v3.net;
  const denser=r.scenario==='fourHour';
  return <section dir="rtl" className="space-y-4 text-sm text-slate-200 tabular-nums">
    <header className="flex flex-wrap justify-between items-center gap-3">
      <div>
        <div className="flex items-center gap-2 text-xs font-bold text-violet-300"><ChartNoAxesCombined size={18}/>مختبر التداول الورقي • V4</div>
        <h2 className="text-2xl sm:text-3xl font-bold mt-2">أثر حجم الدخول وتوقيت الخروج</h2>
      </div>
      <button className={button} onClick={()=>summaryCsv(r)}><ArrowDownToLine size={15}/>تنزيل المقارنة CSV</button>
    </header>
    <div className="flex gap-2 flex-wrap">
      {reports.map((s,i)=><button key={s.scenario} aria-pressed={i===scenario}
        className={button+(i===scenario?' bg-violet-300! text-slate-950':'')}
        onClick={()=>choose(i)}>{titles[s.scenario]}</button>)}
    </div>
    <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-300">
      <bdi dir="ltr">{r.start} → {r.end}</bdi>
      <span>التكلفة لكل جهة <bdi dir="ltr">{pct(r.bps/100)}</bdi></span>
      <span>{denser?'رصد الافتتاح وإغلاقات الأربع ساعات':'رصد الافتتاح والإغلاق اليومي'}</span>
      <bdi dir="ltr">{r.symbols.map(s=>s.replace('USDT','')).join(' · ')}</bdi>
    </div>
    <div className="grid sm:grid-cols-3 gap-3">
      {[v4,v3,fixed].map((s,i)=><div key={s.id} className={box}>
        <div className="flex gap-2 justify-between items-center">
          <strong>{names[s.id]}</strong>
          <span className="text-xs text-slate-400">{s.closed} صفقة مغلقة</span>
        </div>
        <div className="flex items-end gap-2 justify-between flex-wrap mt-3" style={{color:palette[i]}}>
          <bdi className="font-mono text-2xl font-bold" dir="ltr">{pct(s.total)}</bdi>
          <bdi dir="ltr" className="text-xs">{signed(s.net)} USDT</bdi>
        </div>
        <div className="text-xs text-slate-300 mt-2">أقصى تراجع <bdi dir="ltr">{pct(s.maxDrawdown)}</bdi>　•　شارب <bdi dir="ltr">{fmt(s.sharpe)}</bdi></div>
      </div>)}
    </div>
    <div className="grid lg:grid-cols-[1.9fr_1fr] gap-4">
      <BalanceChart palette={palette} names={names} key={r.scenario} r={r} shown={comparison}/>
      <div className={box+' space-y-3'}>
        <label className="block font-bold" htmlFor="v4-rule">قارن إضافة مع V3 والثابت</label>
        <select className={button+' w-full'} id="v4-rule" value={focus} onChange={e=>select(e.target.value)}>
          {['v4','weekly','momentum','partial','trailing'].map(id=><option key={id} value={id}>{names[id]}</option>)}
        </select>
        <p className="text-slate-300 text-xs leading-6">{descriptions[focus]}</p>
        <div className="border-y border-slate-800 py-3">
          <div className="text-xs text-slate-400">فرق الصافي عن V3</div>
          <bdi className={'text-xl font-bold font-mono '+(delta<0?'text-rose-300':'text-emerald-300')} dir="ltr">{signed(delta)} USDT</bdi>
        </div>
        <div className="text-xs flex flex-wrap justify-between gap-2">
          <span>بيع جزئي　{chosen.partials}</span><span>خروج بوقف متحرك　{chosen.trails}</span>
        </div>
        <p className="text-slate-400 text-xs leading-6">تعرض البطاقات أعلى الصفحة المحركات الثلاثة دائمًا. يبدّل الاختيار السلسلة البنفسجية في الرسم.</p>
      </div>
    </div>
    <div className="flex gap-2">
      {['نتائج كل قاعدة','سجل تنفيذ V4'].map((label,i)=><button key={i} aria-pressed={ledger===!!i}
        className={button+(ledger===!!i?' bg-violet-300! text-slate-950':'')} onClick={()=>showLedger(!!i)}>{label}</button>)}
    </div>
    {ledger ? <Fills r={r} key={r.scenario}/> : <div className={box}>
      <p className="text-xs text-slate-300 leading-6 mb-3">تقيس الصفوف الأربعة الوسطى أثر كل إضافة منفردة فوق V3. البيع الجزئي يخفض الكمية، ولا يزيد عدد الصفقات المغلقة.</p>
      <table className="block md:table w-full text-xs sm:text-sm text-right">
        <thead className="hidden md:table-header-group text-xs text-slate-400"><tr>
          {['التجربة',...metrics].map(h=><th className="pb-3 pl-2" key={h}>{h}</th>)}
        </tr></thead>
        <tbody className="block md:table-row-group">{r.results.map(s=>
          <tr key={s.id} className={'grid grid-cols-3 gap-2 py-3 md:table-row border-t border-slate-800 '+(s.id===focus?'text-violet-200 font-bold':'')}>
            <td className="col-span-3 md:py-3 md:pl-2 font-semibold">{names[s.id]}</td>
            {[pct(s.total),pct(s.maxDrawdown),fmt(s.sharpe),s.closed,pct(s.winPct),pct(s.exposure),fmt(s.costs)].map((value,i)=>
              <td key={i} className="md:pl-2"><span className="block md:hidden text-[10px] font-normal text-slate-400">{metrics[i]}</span><bdi dir="ltr">{value}</bdi></td>)}
          </tr>)}</tbody>
      </table>
    </div>}
    <aside className="rounded-xl border border-amber-400/20 px-4 py-3 bg-amber-300/5 text-xs leading-6 text-slate-300">
      <strong className="text-amber-200">فحص إضافي بعد ظهور النتائج • نصف رأس المال نقدًا</strong>
      <p>عند محاكاة نصف كل تنفيذ في <bdi>V3</bdi> وإبقاء النصف الآخر من الرصيد الابتدائي نقدًا دون إعادة موازنة، بلغ العائد <bdi dir="ltr">{pct(r.cashControl.total)}</bdi> والتراجع الأقصى <bdi dir="ltr">{pct(r.cashControl.maxDrawdown)}</bdi>.
      بلغ متوسط رأس المال المستثمر <bdi dir="ltr">{pct(r.cashControl.exposure)}</bdi> مقابل <bdi dir="ltr">{pct(v4.exposure)}</bdi> في <bdi>V4</bdi>. هذه مقارنة استكشافية ولا تتطابق المخاطر بالضرورة.</p>
    </aside>
    <p className="text-xs text-slate-400 leading-6">هذه محاكاة تاريخية. تتداخل فترات الاختبار، وقد تأثرت النتائج باختيار العملات وتوقيت رصد الأسعار. يبقى المحرك الأساسي على الاختراق الثابت. لا توجد أوامر حقيقية أو ضمانات للعائد.</p>
  </section>;
}
