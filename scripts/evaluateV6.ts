import {writeFileSync} from 'node:fs';
import {PAPER_BUDGET,PAPER_COST,PAPER_DAY_MS as day,PAPER_SYMBOLS,REPLAY_SYMBOLS,V6_REPLAY_SYMBOLS,
  type Outcome,type PaperEvent,type DailyRoute} from '../shared/paperAccount';
import {V4} from '../server/paper/v4';
import {V5} from '../server/paper/v5';
import {V6} from '../server/paper/v6';
import type {Policy} from '../server/paper/portfolio';
import {end} from './paperHistory';
import {endExclusive} from './validationData';
import {tracker} from './paperMetrics';
import {readV5Data} from './v5Data';
import {pairedRanges} from './pairedReturns';

const history=readV5Data(true);
const round=(n:number)=>Number(n.toFixed(2));
const date=(at:number)=>new Date(at).toISOString().slice(0,10);
const scenarios=['core','cost','alternate','recent','recentAlternate','third','recentThird'] as const;
function evaluate(scenario:typeof scenarios[number]) {
  const recent=scenario.startsWith('recent');
  const group=scenario.toLowerCase();
  const symbols=group.includes('third') ? V6_REPLAY_SYMBOLS : group.includes('alternate') ? REPLAY_SYMBOLS : PAPER_SYMBOLS;
  const begin=recent ? end : Date.UTC(2022,0,1);
  const until=recent ? endExclusive : end;
  const cost=scenario==='cost' ? PAPER_COST*2 : PAPER_COST;
  const evidence:Outcome[]=[];
  const record=(e:PaperEvent)=>{ if(e.outcome) evidence.push(e.outcome); };
  const warmup=tracker(symbols,{cost,adaptive:true},record);
  const base={cost,evidence,sizingMode:'v3'} as const;
  const variants:Record<string,Policy>={
    fixed:{cost},v1:{adaptive:true,cost},v2:{cost,evidence},v3:base,v4:{...base,v4:V4},v5:{...base,v5:V5},v6:{...base,v6:V6},
    timing:{...base,v5:{timing:true}},participation:{...base,v6:{...V6,routing:'alwaysV1'}},daily:{...base,v6:{...V6,timing:false}},
  };
  const dates=['start'];
  const summary=()=>({days:0,buys:0,closed:0,pnl:0});
  const routes={v1:summary(),v3:summary(),defense:summary()};
  let previous:DailyRoute['route']|undefined,switches=0;
  const fills:{at:string;symbol:string;action:string;plan:string;quantity:number;price:number;fee:number;pnl:number|null;
    day:string;route:string;rising:number;stressed:number;reference:number|null}[]=[];
  const daily:Record<string,number[]>={};
  const trials=Object.entries(variants).map(([id,policy])=>{
    const curve=[PAPER_BUDGET];
    daily[id]=[];
    let settled=0,entries=0,delayed=0,expired=0,prior=PAPER_BUDGET;
    const t=tracker(symbols,policy,e=>{
      if(id==='v1') record(e);
      if(e.action!=='BUY' && e.action!=='SELL' && e.action!=='PARTIAL') return;
      settled+=e.pnl??0;
      if(e.action==='BUY'){
        entries++;
        if(e.at%day!==0) delayed++;
      }
      if(id!=='v6') return;
      if(!e.entryRoute || e.entryRoute.route==='defense') throw Error('Missing or invalid entry route');
      const {day:decision,route,rising,stressed}=e.entryRoute;
      if(e.action==='BUY') routes[route].buys++;
      else { routes[route].closed++; routes[route].pnl+=e.pnl!; }
      fills.push({at:new Date(e.at).toISOString(),symbol:e.symbol!,action:e.action,plan:e.plan!,
        quantity:e.quantity!,price:e.price!,fee:e.costUsdt!,pnl:e.pnl??null,day:decision,route,rising,stressed,
        reference:e.allocation?.timing?.reference??null});
    });
    return {
      tick(...args:Parameters<typeof t.tick>){
        t.tick(...args);
        if(id==='v6') {
          const r=t.route()!;
          if(r.day!==date(args[2])) throw Error('Missing route');
          routes[r.route].days++;
          if(previous && previous!==r.route) switches++;
          previous=r.route;
        }
        expired+=t.timingSummary().expired;
        daily[id].push(Math.log(t.equity()/prior));
        prior=t.equity();
        if(curve.length<dates.length) curve.push(round(prior));
      },
      report(){
        const {annual,months,...stats}=t.report();
        const net=t.equity()-PAPER_BUDGET;
        if(entries!==stats.closed+stats.open || (!stats.open && Math.abs(net-settled)>1e-6) ||
          curve.length!==dates.length || curve.at(-1)!==round(t.equity()) || daily[id].length!==(until-begin)/day)
          throw Error('Reconciliation failure '+id);
        return {id,...stats,net:round(net),curve,delayed,expired};
      },
    };
  });
  for(const {open,close,start,warming,intermediate} of history(symbols,recent)) {
    if(warming){warmup.tick(open,close,start);continue;}
    if(start+day===until || new Date(start+day).getUTCDate()===1) dates.push(date(start));
    for(const trial of trials) trial.tick(open,close,start,intermediate);
  }
  if(dates.length!==(recent?13:49)) throw Error('Missing month');
  const ranges=pairedRanges(daily);
  const results=trials.map(t=>{const row=t.report();return {...row,range:ranges[row.id]};});
  for(const row of Object.values(routes)) row.pnl=round(row.pnl);
  console.log(scenario,routes,switches);
  console.table(results.map(({plans,curve,...r})=>r));
  return {scenario,symbols,start:date(begin),end:date(until-day),bps:Math.round(cost*10000),dates,results,routes,switches,fills};
}
writeFileSync('src/components/live/v6Results.json',JSON.stringify(scenarios.map(evaluate),null,2)+'\n');
