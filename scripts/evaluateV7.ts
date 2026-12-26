import { writeFileSync } from 'node:fs';
import {
  PAPER_BUDGET, PAPER_COST, PAPER_DAY_MS as day, PAPER_SYMBOLS, REPLAY_SYMBOLS,
  V6_REPLAY_SYMBOLS, V7_REPLAY_SYMBOLS,
  type Outcome, type PaperEvent, type PaperSymbol,
} from '../shared/paperAccount';
import { V4 } from '../server/paper/v4';
import { V5 } from '../server/paper/v5';
import { V6 } from '../server/paper/v6';
import { V7, breakoutLevel } from '../server/paper/v7';
import type { Policy } from '../server/paper/portfolio';
import type { Market } from '../server/paper/market';
import { end } from './paperHistory';
import { endExclusive } from './validationData';
import { tracker } from './paperMetrics';
import { readV5Data } from './v5Data';
import { pairedRanges } from './pairedReturns';

const history = readV5Data(true, true);
const round = (n: number) => Number(n.toFixed(2));
const date = (at: number) => new Date(at).toISOString().slice(0, 10);
const baskets = {
  core: PAPER_SYMBOLS,
  cost: PAPER_SYMBOLS,
  alternate: REPLAY_SYMBOLS,
  third: V6_REPLAY_SYMBOLS,
  fourth: V7_REPLAY_SYMBOLS,
  recent: PAPER_SYMBOLS,
  recentAlternate: REPLAY_SYMBOLS,
  recentThird: V6_REPLAY_SYMBOLS,
  recentFourth: V7_REPLAY_SYMBOLS,
};

function evaluate(scenario: keyof typeof baskets) {
  const recent = scenario.startsWith('recent');
  const symbols = baskets[scenario];
  const begin = recent ? end : Date.UTC(2022, 0, 1);
  const until = recent ? endExclusive : end;
  const cost = scenario === 'cost' ? PAPER_COST * 2 : PAPER_COST;
  const evidence: Outcome[] = [];
  const record = (e: PaperEvent) => { if (e.outcome) evidence.push(e.outcome); };
  const warmup = tracker(symbols, { cost, adaptive: true }, record);
  const base = { cost, evidence, sizingMode: 'v3' } as const;
  const variants: Record<string, Policy> = {
    fixed: { cost },
    v1: { adaptive: true, cost },
    v2: { cost, evidence },
    v3: base,
    v4: { ...base, v4: V4 },
    v5: { ...base, v5: V5 },
    v6: { ...base, v6: V6 },
    v7: { ...base, v7: V7 },
    breakout: { ...base, v7: { breakout: true } },
    trend: { ...base, v7: { trend: true } },
    cap: { ...base, v7: { cap: true } },
    edge: { ...base, v7: { edge: true } },
  };
  const dates = ['start'];
  const fills: {
    at: string; symbol: string; action: string; plan: string; quantity: number; price: number;
    fee: number; pnl: number | null; day: string; route: string; rising: number; stressed: number;
    reference: number | null; level: number | null; sample: number | null;
    expected: number | null; downside: number | null; factor: number | null; capScale: number | null;
  }[] = [];
  const daily: Record<string, number[]> = {};
  const trials = Object.entries(variants).map(([id, policy]) => {
    const curve = [PAPER_BUDGET];
    daily[id] = [];
    let settled = 0, entries = 0, delayed = 0, expired = 0, prior = PAPER_BUDGET, capped = 0;
    let examined = 0, failed = 0, weakBreakout = 0, weakTrend = 0;
    const trades: number[] = [];
    let opening: Market = {};
    // Outcome monitoring has no access to the strategy's decisions or ledger.
    const pending: { symbol: PaperSymbol; level: number; days: number; failed: boolean }[] = [];
    const t = tracker(symbols, policy, e => {
      if (id === 'v1') record(e);
      if (e.action !== 'BUY' && e.action !== 'SELL' && e.action !== 'PARTIAL') return;
      settled += e.pnl ?? 0;
      if (e.action === 'SELL') trades.push(e.tradePnl!);
      if (e.action === 'BUY') {
        entries++;
        if (e.at % day !== 0) delayed++;
        if (e.allocation?.capScale != null) capped++;
        if ((e.plan ?? 'breakout') === 'breakout') {
          const bars = opening[e.symbol!]!.bars!;
          pending.push({ symbol: e.symbol!, level: breakoutLevel(bars), days: 0, failed: false });
        }
      }
      if (id !== 'v7') return;
      if (!e.entryRoute || e.entryRoute.route === 'defense') throw Error('Invalid V7 entry route');
      const { day: decision, route, rising, stressed } = e.entryRoute;
      const size = e.allocation;
      fills.push({
        at: new Date(e.at).toISOString(), symbol: e.symbol!, action: e.action, plan: e.plan!,
        quantity: e.quantity!, price: e.price!, fee: e.costUsdt!, pnl: e.pnl ?? null,
        day: decision, route, rising, stressed,
        reference: size?.timing?.reference ?? null,
        level: size?.breakoutLevel ?? null,
        sample: size?.count ?? null,
        expected: size?.edge?.expected ?? null,
        downside: size?.edge?.downside ?? null,
        factor: size?.edge?.factor ?? null,
        capScale: size?.capScale ?? null,
      });
    });
    return {
      tick(...args: Parameters<typeof t.tick>) {
        opening = args[0];
        t.tick(...args);
        for (let i = pending.length - 1; i >= 0; i--) {
          const p = pending[i];
          if (args[1][p.symbol]!.price <= p.level) p.failed = true;
          if (++p.days === 3) {
            examined++;
            if (p.failed) failed++;
            pending.splice(i, 1);
          }
        }
        const s = t.timingSummary();
        expired += s.expired;
        weakBreakout += s.weakBreakout;
        weakTrend += s.weakTrend;
        daily[id].push(Math.log(t.equity() / prior));
        prior = t.equity();
        if (curve.length < dates.length) curve.push(round(prior));
      },
      report() {
        const { annual, months, ...stats } = t.report();
        const net = t.equity() - PAPER_BUDGET;
        if (
          entries !== stats.closed + stats.open ||
          trades.length !== stats.closed ||
          (!stats.open && Math.abs(net - settled) > 1e-6) ||
          curve.length !== dates.length ||
          curve.at(-1) !== round(t.equity()) ||
          daily[id].length !== (until - begin) / day
        ) {
          throw Error('Reconciliation failure ' + id);
        }
        const wins = trades.filter(p => p > 0).sort((a, b) => b - a);
        const grossWins = wins.reduce((s, n) => s + n, 0);
        const top = wins.slice(0, 5).reduce((s, n) => s + n, 0);
        const rest = trades.reduce((s, n) => s + n, 0) - top;
        return {
          id, ...stats, net: round(net), curve, delayed, expired, examined, failed,
          failurePct: examined ? round((100 * failed) / examined) : null,
          weakBreakout, weakTrend, capped,
          grossWins: round(grossWins), top: round(top), rest: round(rest),
          share: grossWins ? round((100 * top) / grossWins) : null,
        };
      },
    };
  });
  for (const { open, close, start, warming, intermediate } of history(symbols, recent)) {
    if (warming) { warmup.tick(open, close, start); continue; }
    if (start + day === until || new Date(start + day).getUTCDate() === 1) dates.push(date(start));
    for (const trial of trials) trial.tick(open, close, start, intermediate);
  }
  if (dates.length !== (recent ? 13 : 49)) throw Error('Missing month');
  const ranges = pairedRanges(daily, 'v7');
  const results = trials.map(t => { const row = t.report(); return { ...row, range: ranges[row.id] }; });
  console.log(scenario, results.map(x => [x.id, x.total, x.maxDrawdown, x.sharpe, x.rest].join(' ')));
  return { scenario, symbols, start: date(begin), end: date(until - day), bps: Math.round(cost * 10000), dates, results, fills };
}

const reports = (Object.keys(baskets) as (keyof typeof baskets)[]).map(evaluate);
writeFileSync('src/components/live/v7Results.json', JSON.stringify(reports, null, 2) + '\n');
