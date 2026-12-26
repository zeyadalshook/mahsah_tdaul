import { writeFileSync } from 'node:fs';
import { PAPER_COST, PAPER_DAY_MS, PAPER_SYMBOLS, type Outcome, type PaperEvent, type PaperSymbol } from '../shared/paperAccount';
import { trainingWindow } from '../server/paper/allocation';
import { historicalMarkets } from './paperHistory';
import { tracker } from './paperMetrics';

const change = (v:number,base:number) => Number(((v/base-1)*100).toFixed(2));
function run(symbols:readonly PaperSymbol[],cost:number) {
  const evidence: Outcome[] = [];
  const record = (event:PaperEvent) => { if (event.outcome) evidence.push(event.outcome); };
  // No warm-up positions or profit flow into any scored account.
  const warmup = tracker(symbols,{adaptive:true,cost},record);
  const fixed = tracker(symbols,{cost});
  const adaptive = tracker(symbols,{adaptive:true,cost},record);
  const skips: Record<string,number> = {};
  const v2 = tracker(symbols,{adaptive:true,cost,evidence},event=>{
    if (event.action==='SKIP') skips[event.message]=(skips[event.message]??0)+1;
  });
  const omissions = (['evidence','volume','sizing','cooldown'] as const).map(omitted => ({
    omitted, trial: tracker(symbols,{adaptive:true,cost,evidence,diagnosticOmission:omitted}),
  }));
  const folds = [];
  let bases = [fixed.equity(), adaptive.equity(), v2.equity()];
  for (const {open,close,start} of historicalMarkets(2021,symbols)) {
    if (start < Date.UTC(2022,0,1)) {
      warmup.tick(open,close,start);
      continue;
    }
    const {from,until} = trainingWindow(start);
    fixed.tick(open,close,start);
    adaptive.tick(open,close,start);
    v2.tick(open,close,start);
    for (const {trial} of omissions) trial.tick(open,close,start);
    if (trainingWindow(start+PAPER_DAY_MS).until !== until) {
      const balances = [fixed.equity(), adaptive.equity(), v2.equity()];
      const [current,first,second] = balances.map((v,i)=>change(v,bases[i]));
      const firstDay = new Date(until);
      folds.push({
        quarter: firstDay.getUTCFullYear()+' Q'+(1+firstDay.getUTCMonth()/3),
        training: evidence.filter(e=>e.at>=from && e.at<until).length,
        fixed:current, adaptive:first, v2:second,
      });
      bases = balances;
    }
  }
  if (folds.length !== 16) throw Error('Incomplete walk-forward replay');
  const diagnostics = omissions.map(({omitted,trial}) => {
    const {total,maxDrawdown,sharpe,exposure,closed} = trial.report();
    return {omitted,total,maxDrawdown,sharpe,exposure,closed};
  });
  return {diagnostics,symbols, bps:Math.round(cost*10000), fixed:fixed.report(), adaptive:adaptive.report(), v2:v2.report(), folds, skips};
}

const scenarios = [
  run(PAPER_SYMBOLS,PAPER_COST),
  run(PAPER_SYMBOLS,2*PAPER_COST),
  run(PAPER_SYMBOLS.filter(s=>s!=='SOLUSDT'),PAPER_COST),
];
console.table(scenarios.flatMap(s=>(['fixed','adaptive','v2'] as const).map(engine=>{
  const {annual,plans,months,...stats}=s[engine];
  return {engine,bps:s.bps,assets:s.symbols.length,...stats};
})));
console.table(scenarios[0].folds);
console.table(scenarios[0].diagnostics);
console.log(scenarios[0].v2.annual,scenarios[0].v2.plans,scenarios[0].skips);
writeFileSync('src/components/live/walkForward.json',JSON.stringify(scenarios,null,2)+'\n');
