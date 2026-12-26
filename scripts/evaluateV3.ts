import { writeFileSync } from 'node:fs';
import { PAPER_BUDGET, PAPER_COST, PAPER_DAY_MS as day, PAPER_SYMBOLS, type Outcome, type PaperEvent, type PaperSymbol } from '../shared/paperAccount';
import { trainingWindow } from '../server/paper/allocation';
import { end, historicalMarkets, replayRange } from './paperHistory';
import { tracker } from './paperMetrics';
import { warmupStart, evaluationStart, endExclusive, validationData } from './validationData';

const daily = validationData();
const date = (at: number) => new Date(at).toISOString().slice(0,10);
const round = (value:number) => Number(value.toFixed(2));
const engines = ['fixed','adaptive','v2','v3','neutral'] as const;

function evaluate(period: 'development' | 'validation', symbols: readonly PaperSymbol[], cost: number) {
  const recent = period === 'validation';
  const startAt = recent ? evaluationStart : Date.UTC(2022,0,1);
  const stopAt = recent ? endExclusive : end;
  const history = recent ? replayRange(warmupStart,stopAt,symbols,s => daily[s]) : historicalMarkets(2021,symbols);

  const evidence: Outcome[] = [];
  const record = (e:PaperEvent) => { if (e.outcome) evidence.push(e.outcome); };
  const warmup = tracker(symbols,{adaptive:true,cost},record);
  // Context for interpretation only. These diagnostics do not feed a policy.
  const regimes = { TRENDING_BULL:0, TRENDING_BEAR:0, HIGH_VOL_CRASH:0, RANGING_CHOP:0 };
  const validationFills: {date:string; symbol:string; action:string; price:number; pnl:number|null}[] = [];
  const weights: number[] = [];
  const capped = new Set<string>();
  const trials = {
    fixed: tracker(symbols,{cost}),
    adaptive: tracker(symbols,{adaptive:true,cost},record),
    v2: tracker(symbols,{adaptive:true,cost,evidence}),
    v3: tracker(symbols,{adaptive:true,cost,evidence,sizingMode:'v3'},e => {
      if (recent && (e.action === 'BUY' || e.action === 'SELL')) validationFills.push({
        date:date(e.at),symbol:e.symbol!,action:e.action,price:e.price!,pnl:e.pnl == null ? null : round(e.pnl),
      });
      if (e.action !== 'BUY') return;
      if (!e.allocation?.quality) throw Error('Missing V3 decision');
      weights.push(e.allocation.quality);
      if (e.allocation.budgetScale! < 1) capped.add(date(e.at));
    }),
    neutral: tracker(symbols,{adaptive:true,cost,evidence,sizingMode:'neutral'}),
  };
  const point = (label:string) => ({
    date:label, fixed:round(trials.fixed.equity()), adaptive:round(trials.adaptive.equity()),
    v2:round(trials.v2.equity()), v3:round(trials.v3.equity()), neutral:round(trials.neutral.equity()),
  });
  const curve = [point('start')];
  let warmupExits = 0;
  for (const {open,close,start} of history) {
    if (start < startAt) {
      warmup.tick(open,close,start);
      continue;
    }
    if (start === startAt) {
      const {from,until} = trainingWindow(start);
      warmupExits = evidence.filter(o => o.at >= from && o.at < until).length;
    }
    // Previous-quarter filter in allocation.ts also excludes exits logged today.
    for (const engine of engines) trials[engine].tick(open,close,start);
    for (const regime of trials.v3.regimes()) regimes[regime]++;
    if (recent || new Date(start + day).getUTCDate() === 1) curve.push(point(date(start)));
  }
  if (curve.length !== (recent ? 72 : 49) || curve.at(-1)?.date !== date(stopAt-day))
    throw Error('Missing observations');
  function stats(engine: typeof engines[number]) {
    const {months, annual, sharpe, ...metrics} = trials[engine].report();
    return {...metrics, net:round(trials[engine].equity()-PAPER_BUDGET)};
  }
  const report = {
    period, first:date(startAt), last:date(stopAt-day), days:(stopAt-startAt)/day,
    symbols, bps:Math.round(cost*10000), warmupExits, curve,
    cappedDays:capped.size, entries:weights.length, regimes, validationFills,
    meanWeightPct:weights.length ? round(100*weights.reduce((s,w)=>s+w,0)/weights.length) : null,
    fixed:stats('fixed'), adaptive:stats('adaptive'), v2:stats('v2'), v3:stats('v3'), neutral:stats('neutral'),
  };
  console.log(period, report.bps, symbols.length, 'start evidence', warmupExits, 'entries', report.entries,
    'mean weight', report.meanWeightPct, 'capped days', report.cappedDays);
  console.table(engines.map(engine => {
    const {plans,...r} = report[engine];
    return {engine,...r};
  }));
  return report;
}

const results = (['validation','development'] as const).flatMap(period => [
  evaluate(period,PAPER_SYMBOLS,PAPER_COST),
  evaluate(period,PAPER_SYMBOLS,2*PAPER_COST),
  evaluate(period,PAPER_SYMBOLS.filter(s=>s!=='SOLUSDT'),PAPER_COST),
]);
writeFileSync('src/components/live/v3Results.json',JSON.stringify(results,null,2)+'\n');
