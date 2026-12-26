import { writeFileSync } from 'node:fs';
import { PAPER_BUDGET, PAPER_COST, PAPER_DAY_MS as day, PAPER_SYMBOLS, REPLAY_SYMBOLS, type Outcome, type PaperEvent, type PaperSymbol } from '../shared/paperAccount';
import { V4, type V4Rules } from '../server/paper/v4';
import { end, replayRange } from './paperHistory';
import { endExclusive } from './validationData';
import { readV4Data } from './v4Data';
import { halfSizeControl, tracker } from './paperMetrics';

const source = readV4Data();
const round = (n:number) => Number(n.toFixed(2));
const date = (at:number) => new Date(at).toISOString().slice(0,10);
const variants = ['fixed','v3','weekly','momentum','partial','trailing','v4'] as const;
type Variant = typeof variants[number];
const rules: Record<Variant, V4Rules|undefined> = {
  fixed:undefined, v3:undefined, weekly:{weekly:true}, momentum:{momentum:true},
  partial:{partial:true}, trailing:{trailing:true}, v4:V4,
};
type Fill = {
  at:string; symbol:string; plan:string; action:string; price:number; quantity:number; fee:number;
  pnl:number|null; tradePnl:number|null; trailing:boolean;
};

function run(scenario:'core'|'cost'|'alternate'|'daily'|'fourHour') {
  const current = scenario==='daily' || scenario==='fourHour';
  const symbols:readonly PaperSymbol[] = scenario==='alternate' ? REPLAY_SYMBOLS : PAPER_SYMBOLS;
  const cost = scenario==='cost' ? 2*PAPER_COST : PAPER_COST;
  const begin = current ? end : Date.UTC(2022,0,1);
  const until = current ? endExclusive : end;
  const history = replayRange(Date.UTC(current?2025:2021,0,1),until,symbols,source.bars);
  const evidence: Outcome[] = [];
  const record = (e:PaperEvent) => { if(e.outcome) evidence.push(e.outcome); };
  const warmup = tracker(symbols,{cost,adaptive:true},record);
  const v1 = tracker(symbols,{cost,adaptive:true},record);
  const fills:Fill[] = [];

  const control = halfSizeControl();
  function startTrial(id:Variant) {
    let partials=0, trails=0, entries=0, realized=0;
    const curve = [PAPER_BUDGET];
    const policy = id==='fixed' ? {cost} : {cost,evidence,sizingMode:'v3' as const,v4:rules[id]};
    const trial = tracker(symbols,policy,e=>{
      if (e.action!=='BUY' && e.action!=='SELL' && e.action!=='PARTIAL') return;
      if (e.action==='BUY') entries++;
      if (e.action==='PARTIAL') partials++;
      if (e.trailing) trails++;
      realized += e.pnl ?? 0;
      if (id==='v4') fills.push({
        at:new Date(e.at).toISOString(),symbol:e.symbol!,plan:e.plan!,action:e.action,price:e.price!,
        quantity:e.quantity!,fee:e.costUsdt!,pnl:e.pnl??null,tradePnl:e.tradePnl??null,trailing:!!e.trailing,
      });
    },id==='v3' ? control.mark : undefined);
    return {id,trial,curve,report(){
      const {months,annual,plans,...stats} = trial.report();
      const net=trial.equity()-PAPER_BUDGET;
      if (stats.closed+stats.open!==entries || (!stats.open && Math.abs(net-realized)>1e-6))
        throw Error('Settlement mismatch for '+id);
      return {id,...stats,partials,trails,curve,net:round(net),realized:round(realized)};
    }};
  }
  const tests=variants.map(startTrial);
  const dates=['start'];
  for (const {open,close,start} of history) {
    if (start<begin) {
      warmup.tick(open,close,start);
      continue;
    }
    const extra = scenario==='fourHour' ? source.extraCloses(open,start) : [];
    // All policies receive the same timestamps. Evidence is filtered to
    // settlements before the current quarter, including in the denser replay.
    v1.tick(open,close,start,extra);
    const sample = start+day===until || new Date(start+day).getUTCDate()===1;
    if (sample) dates.push(date(start));
    for (const test of tests) {
      test.trial.tick(open,close,start,extra);
      if (sample) test.curve.push(round(test.trial.equity()));
    }
  }
  const results = tests.map(t=>t.report());
  const cashControl = control.report((until-begin)/day);
  console.log(scenario, date(begin), date(until-day),cost,cashControl);
  console.table(results.map(({curve,...metrics})=>metrics));
  return {scenario, symbols, bps:Math.round(cost*10000), start:date(begin), end:date(until-day), dates, results, fills, cashControl};
}
const output = (['core','cost','alternate','daily','fourHour'] as const).map(run);
writeFileSync('src/components/live/v4Results.json',JSON.stringify(output,null,2)+'\n');
