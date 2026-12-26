import React,{useState} from 'react';
import {ArrowDownToLine} from 'lucide-react';
import {saveCsv} from './trialExport';
import { fillRows as v9Fills } from './v9Csv';
import { fillRows as v8Fills } from './v8Csv';
import { fillRows } from './v7Csv';
import type ninth from './v9Results.json';
import type eighth from './v8Results.json';
import type seventh from './v7Results.json';
import type fifth from './v5Results.json';
import type sixth from './v6Results.json';

type Report = typeof fifth[number] | typeof sixth[number] | typeof seventh[number] | typeof eighth[number] | typeof ninth[number];
type Row = Report['results'][number];
export const names: Record<string, string> = {
  fixed: 'الاختراق الثابت', v1: 'V1', v2: 'V2', v3: 'V3', v4: 'V4', v5: 'V5', v6: 'V6', v7: 'V7', v8: 'V8', v9: 'V9',
  blend: 'الاتجاه مع المزج', protect: 'الاتجاه مع حماية الربح',
  breakout: 'تصفية الاختراق', trend: 'تتبّع الاتجاه', cap: 'حد التركز', edge: 'العائد والمخاطر',
  participation: 'V1 مقيّد مع التأكيد', daily: 'التبديل دون تأكيد',
  exit: 'المخرج المتكيّف', budgets: 'ميزانيات الخطط', timing: 'تأكيد الأربع ساعات',
};
const plans={trend:'تتبّع الاتجاه',breakout:'الاختراق',reversion:'الارتداد'};
export const card='min-w-0 bg-slate-950/80 border border-slate-800 rounded-2xl p-4 sm:p-5';
export const button='flex items-center gap-2 text-xs font-bold px-3 py-2.5 cursor-pointer rounded-lg ';
export const inactive='bg-slate-800 hover:bg-slate-700';
export const toggle=(active:boolean)=>button+(active?'bg-teal-300 text-slate-950':inactive);
export const fmt=(v:number)=>v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
export const signed=(v:number)=>(v>0?'+':'')+fmt(v);
export const pct=(v:number)=>fmt(v)+'%';
export const color=(v:number)=>v<0?'text-rose-300':v>0?'text-teal-200':'text-slate-300';

function exportTrades(r:Report){
  if ('depth' in r) return saveCsv('v9-'+r.scenario+'-fills.csv', v9Fills([r]));
  if ('version' in r) return saveCsv('v8-'+r.scenario+'-fills.csv', v8Fills([r]));
  if (!('cashControl' in r) && !('routes' in r)) return saveCsv('v7-'+r.scenario+'-fills.csv', fillRows([r]));
  if ('routes' in r) return saveCsv('v6-'+r.scenario+'-fills.csv',[
    'timestamp_utc,symbol,plan,action,price,quantity,fee_usdt,net_pnl_usdt,entry_day,entry_route,rising,stressed,prior_close',
    ...r.fills.map(f=>[f.at,f.symbol,f.plan,f.action,f.price,f.quantity,f.fee,f.pnl,f.day,f.route,f.rising,f.stressed,f.reference].join(',')),
  ]);
  saveCsv('v5-'+r.scenario+'-fills.csv',[
    'timestamp_utc,symbol,plan,action,price,quantity,fee_usdt,net_pnl_usdt,triggered_trail,prior_close,plan_scale',
    ...r.fills.map(f=>[f.at,f.symbol,f.plan,f.action,f.price,f.quantity,f.fee,f.pnl,f.trailing,f.reference,f.scale].join(',')),
  ]);
}

export function Table({rows,highlight,base,focus='v5',labelsById=names}:{rows:Row[];highlight:string;base?:Row;focus?:string;labelsById?:Record<string,string>}) {
  const labels=['العائد','أقصى تراجع','شارب','إغلاقات','نسبة الفوز','متوسط الاستثمار',base?'فرق صافي USDT':focus==='v9'?'رسوم USDT':'تكلفة USDT'];
  return <table className="block md:table w-full text-right text-xs sm:text-sm">
    <thead className="hidden md:table-header-group text-xs text-slate-400"><tr>
      {['المحرك',...labels].map(h=><th key={h} className="pb-3 pl-2">{h}</th>)}
    </tr></thead>
    <tbody className="block md:table-row-group">{rows.map(x=>
      <tr key={x.id} className={'grid grid-cols-3 md:table-row gap-2 py-3 border-t border-slate-800 '+
        (x.id===focus?'text-teal-200 font-bold':x.id===highlight?'text-amber-200':'')}>
        <td className="col-span-3 md:py-3 md:pl-3 font-bold">{labelsById[x.id]}</td>
        {[pct(x.total),pct(x.maxDrawdown),fmt(x.sharpe),x.closed,pct(x.winPct),pct(x.exposure),base?signed(x.net-base.net):fmt(x.costs)].map((v,i)=>
          <td className="md:pl-2" key={i}><span className="block md:hidden text-[10px] font-normal text-slate-400">{labels[i]}</span>
            <bdi dir="ltr" className={base && i===6?color(x.net-base.net):''}>{v}</bdi></td>)}
      </tr>)}</tbody>
  </table>;
}

export function Activity({r,engine}:{r:Report;engine:Row}){
  const [route,filter]=useState('');
  const [symbol,change]=useState('');
  const [page,go]=useState(0);
  const rows=r.fills.filter(f=>(!symbol||symbol===f.symbol)&&(!route||('route' in f&&f.route===route))).reverse();
  const size=8, pages=Math.max(1,Math.ceil(rows.length/size));
  return <div className="space-y-4">
    <div className="grid sm:grid-cols-3 gap-3">
      {(['breakout','trend','reversion'] as const).map(p=>
        <div key={p} className="bg-slate-900 rounded-xl p-3">
          <div className="flex justify-between gap-2 text-xs"><b>{plans[p]}</b><span>{engine.plans[p].closed} إغلاقًا</span></div>
          <p dir="ltr" className={'text-right mt-2 font-mono font-bold '+color(engine.plans[p].pnl)}>{signed(engine.plans[p].pnl)} USDT</p>
        </div>)}
    </div>
    <div className="flex gap-2 justify-between items-center flex-wrap">
      <select aria-label="العملة" className={button+inactive} value={symbol} onChange={e=>{change(e.target.value);go(0);}}>
        <option value="">كل العملات</option>{r.symbols.map(s=><option key={s}>{s}</option>)}
      </select>
      {!('cashControl' in r) && <select aria-label="مسار الدخول" className={button+inactive} value={route} onChange={e=>{filter(e.target.value);go(0);}}>
        <option value="">كل المسارات</option><option value="v1">V1 مقيّد</option><option value="v3">V3</option>
      </select>}
      <button className={button+inactive} onClick={()=>exportTrades(r)}><ArrowDownToLine size={15}/>تنزيل كل التنفيذات CSV</button>
    </div>
    <p className="text-xs text-slate-400">{rows.length} تنفيذًا بالتوقيت العالمي. يظهر صافي الصفقة عند الإغلاق بعد تكاليف الشراء والبيع.</p>
    <div>{rows.slice(page*size,(page+1)*size).map(f=>
      <div className="grid grid-cols-2 sm:grid-cols-5 py-3 gap-2 text-xs border-t border-slate-800" key={f.at+f.symbol+f.action}>
        <bdi dir="ltr" className="text-slate-400 text-right">{f.at.slice(0,16).replace('T',' ')}</bdi>
        <strong>{f.symbol}</strong><span>{plans[f.plan as keyof typeof plans]}{'route' in f && <bdi className="text-slate-400"> • {f.route.toUpperCase()}</bdi>}</span>
        <span>{f.action==='BUY'?'شراء':'trailing' in f && f.trailing?'وقف متحرك':'بيع'} <bdi>{'quote' in f ? Number(f.price.toPrecision(9)) : f.price}</bdi></span>
        {'gapBps' in f && f.gapBps != null && <span className="text-slate-400">فرق الشراء <bdi dir="ltr">{signed(f.gapBps)}</bdi> نقطة أساس</span>}
        {f.pnl!=null && <bdi dir="ltr" className={'text-right '+color(f.pnl)}>{signed(f.pnl)} USDT</bdi>}
        {'priority' in f && f.priority!=null && <p className="col-span-full text-cyan-200">درجة الفرصة <bdi dir="ltr">{f.priority.toFixed(3)}</bdi> • معامل الترتيب <bdi>{f.rankWeight?.toFixed(2)}</bdi>
          {f.sizeLimited && ' • حد الشراء'}{f.liquidityLimited && ' • حد السيولة'}</p>}
        {'slippage' in f && f.slippage > 0 && <p className="col-span-full text-amber-200">سعر الرصد <bdi>{f.quote}</bdi> • الانزلاق <bdi dir="ltr">{f.slippage.toFixed(4)} USDT</bdi></p>}
        {'stopPrice' in f && f.stopPrice != null && <p className="col-span-full text-fuchsia-200">قمة الرصد <bdi>{f.highWater}</bdi> • حد الحماية <bdi>{f.stopPrice.toPrecision(7)}</bdi></p>}
      </div>)}</div>
    <div className="flex items-center justify-between text-xs">
      <button disabled={!page} className={button+inactive+' disabled:opacity-40'} onClick={()=>go(page-1)}>السابق</button>
      {page+1} من {pages}
      <button disabled={page>=pages-1} className={button+inactive+' disabled:opacity-40'} onClick={()=>go(page+1)}>التالي</button>
    </div>
  </div>;
}
