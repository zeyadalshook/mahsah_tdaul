import { writeFileSync } from 'node:fs';
import { PAPER_BUDGET, PAPER_COST, PAPER_DAY_MS as day, PAPER_SYMBOLS, REPLAY_SYMBOLS, type Outcome, type PaperEvent } from '../shared/paperAccount';
import { V4 } from '../server/paper/v4';
import { V5 } from '../server/paper/v5';
import type { Policy } from '../server/paper/portfolio';
import { end } from './paperHistory';
import { halfSizeControl, tracker } from './paperMetrics';
import { endExclusive } from './validationData';
import { readV5Data } from './v5Data';

const history = readV5Data();
const round = (n:number) => Number(n.toFixed(2));
const date = (at:number) => new Date(at).toISOString().slice(0,10);
const cases = ['core','cost','alternate','recent','recentAlternate'] as const;
function evaluate(scenario: typeof cases[number]) {
  const recent=scenario==='recent' || scenario==='recentAlternate';
  const symbols=scenario==='alternate'||scenario==='recentAlternate' ? REPLAY_SYMBOLS : PAPER_SYMBOLS;
  const cost=scenario==='cost' ? PAPER_COST*2 : PAPER_COST;
  const begin=recent ? end : Date.UTC(2022,0,1);
  const until=recent ? endExclusive : end;
  const evidence: Outcome[] = [];
  const record = (e:PaperEvent) => { if(e.outcome) evidence.push(e.outcome); };
  const warmup = tracker(symbols,{cost,adaptive:true},record);
  const base = {cost,evidence,sizingMode:'v3'} as const;
  const variants:Record<string,Policy>={
    fixed:{cost}, v1:{adaptive:true,cost}, v2:{cost,evidence}, v3:base, v4:{...base,v4:V4}, v5:{...base,v5:V5},
    exit:{...base,v5:{exit:true}}, budgets:{...base,v5:{budgets:true}}, timing:{...base,v5:{timing:true}},
  };
  const fills:{at:string;action:string;symbol:string;plan:string;price:number;quantity:number;fee:number;
    pnl:number|null;trailing:boolean;reference:number|null;scale:number|null}[]=[];
  const dates = ['start'];
  const control = halfSizeControl();
  const trials=Object.entries(variants).map(([id,policy])=>{
    const curve=[PAPER_BUDGET];
    let netSettled=0,entries=0,trails=0,delayed=0,expired=0,cancelled=0,limited=0;
    const t=tracker(symbols,policy,e=>{
      if (id==='v1') record(e);
      if (e.action!=='BUY' && e.action!=='SELL' && e.action!=='PARTIAL') return;
      if (e.action==='BUY') {
        entries++;
        if (e.at%day!==0) delayed++;
      }
      if (e.trailing) trails++;
      netSettled+=e.pnl??0;
      if (id==='v5') fills.push({at:new Date(e.at).toISOString(),action:e.action,symbol:e.symbol!,plan:e.plan!,
        price:e.price!,quantity:e.quantity!,fee:e.costUsdt!,pnl:e.pnl??null,trailing:!!e.trailing,
        reference:e.allocation?.timing?.reference??null,scale:e.allocation?.planScale??null});
    }, id==='v3' ? control.mark : undefined);
    return {
      tick(...args:Parameters<typeof t.tick>) {
        t.tick(...args);
        if (policy.v5) {
          const s=t.timingSummary();
          expired+=s.expired;
          cancelled+=s.cancelled;
          limited+=s.limited;
        }
        if (dates.length>curve.length) curve.push(round(t.equity()));
      },
      report() {
        const {months,annual,...stats}=t.report();
        const net=t.equity()-PAPER_BUDGET;
        if (entries!==stats.open+stats.closed || (!stats.open && Math.abs(netSettled-net)>1e-6) ||
            curve.length!==dates.length || curve.at(-1)!==round(t.equity())) throw Error('Reconciliation failed '+id);
        return {id,...stats,net:round(net),curve,delayed,trails,expired,cancelled,limited};
      }
    };
  });
  for(const {open,close,start,warming,intermediate} of history(symbols,recent)) {
    if (warming) {warmup.tick(open,close,start); continue;}
    if (start+day===until || new Date(start+day).getUTCDate()===1) dates.push(date(start));
    // V1 is the only writer to evidence. Consumers ignore settlements since quarter start.
    for(const trial of trials) trial.tick(open,close,start,intermediate);
  }
  const results=trials.map(t=>t.report());
  if (dates.length!==(recent?13:49)) throw Error('Missing monthly marks');
  const cashControl=control.report((until-begin)/day);
  console.log(scenario, cashControl);
  console.table(results.map(({curve,plans,...r})=>r));
  return {scenario, symbols,bps:Math.round(cost*10000),start:date(begin),end:date(until-day),dates,results,fills,cashControl};
}
const output=cases.map(evaluate);
writeFileSync('src/components/live/v5Results.json',JSON.stringify(output,null,2)+'\n');
