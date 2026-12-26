import { writeFileSync } from 'node:fs';
import { PAPER_COST, PAPER_SYMBOLS, type PaperSymbol } from '../shared/paperAccount';
import { historicalMarkets } from './paperHistory';
import { tracker } from './paperMetrics';

function run(year: number, symbols: readonly PaperSymbol[], cost: number) {
  const fixed = tracker(symbols,{cost}), adaptive = tracker(symbols,{adaptive:true,cost});
  for (const {open, close, start} of historicalMarkets(year,symbols)) {
    fixed.tick(open,close,start);
    adaptive.tick(open,close,start);
  }
  return { year, symbols, bps: Math.round(cost*10000), fixed:fixed.report(), adaptive:adaptive.report() };
}

const scenarios = [
  run(2021,PAPER_SYMBOLS,PAPER_COST),
  run(2022,PAPER_SYMBOLS,PAPER_COST),
  run(2021,PAPER_SYMBOLS,2*PAPER_COST),
  run(2021,PAPER_SYMBOLS.filter(s=>s!=='SOLUSDT'),PAPER_COST),
];
console.table(scenarios.flatMap(s => (['fixed','adaptive'] as const).map(engine => {
  const {annual,plans,months,...values} = s[engine];
  return {year:s.year, assets:s.symbols.length, bps:s.bps, engine, ...values};
})));
console.log('Yearly returns',scenarios[0].fixed.annual,scenarios[0].adaptive.annual);
console.log('Adaptive trade attribution',scenarios[0].adaptive.plans);
writeFileSync('src/components/live/strategyComparison.json',JSON.stringify(scenarios,null,2)+'\n');
