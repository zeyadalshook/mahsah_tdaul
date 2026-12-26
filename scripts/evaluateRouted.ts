import { writeFileSync } from 'node:fs';
import {
  PAPER_BUDGET, PAPER_COST, PAPER_DAY_MS as day, PAPER_SYMBOLS, REPLAY_SYMBOLS,
  V6_REPLAY_SYMBOLS, V7_REPLAY_SYMBOLS, V8_REPLAY_SYMBOLS, V9_REPLAY_SYMBOLS,
  type Outcome, type PaperEvent, type PaperSymbol,
} from '../shared/paperAccount';
import { V4 } from '../server/paper/v4';
import { V5 } from '../server/paper/v5';
import { V6 } from '../server/paper/v6';
import { V9, FIXED_FLOOR } from '../server/paper/v9';
import { V8, TREND_ONLY } from '../server/paper/v8';
import { V7, breakoutLevel } from '../server/paper/v7';
import type { Policy } from '../server/paper/portfolio';
import type { Market } from '../server/paper/market';
import { end } from './paperHistory';
import { endExclusive } from './validationData';
import { tracker } from './paperMetrics';
import { readV5Data } from './v5Data';
import { pairedRanges } from './pairedReturns';

type Target = 'v7' | 'v8' | 'v9';
const round = (n: number) => Number(n.toFixed(2));
const date = (at: number) => new Date(at).toISOString().slice(0, 10);
const baskets = {
  core: PAPER_SYMBOLS,
  cost: PAPER_SYMBOLS,
  impact: PAPER_SYMBOLS,
  thin: PAPER_SYMBOLS,
  alternate: REPLAY_SYMBOLS,
  third: V6_REPLAY_SYMBOLS,
  fourth: V7_REPLAY_SYMBOLS,
  fifth: V8_REPLAY_SYMBOLS,
  sixth: V9_REPLAY_SYMBOLS,
  recent: PAPER_SYMBOLS,
  recentAlternate: REPLAY_SYMBOLS,
  recentThird: V6_REPLAY_SYMBOLS,
  recentFourth: V7_REPLAY_SYMBOLS,
  recentFifth: V8_REPLAY_SYMBOLS,
  recentSixth: V9_REPLAY_SYMBOLS,
};

function evaluate(scenario: keyof typeof baskets, target: Target, history: ReturnType<typeof readV5Data>) {
  const recent = scenario.startsWith('recent');
  const symbols = baskets[scenario];
  const begin = recent ? end : Date.UTC(2022, 0, 1);
  const until = recent ? endExclusive : end;
  const cost = scenario === 'cost' ? PAPER_COST * 2 : PAPER_COST;
  const depth = scenario === 'impact' ? 1 : scenario === 'thin' ? 0.01 : undefined;
  const evidence: Outcome[] = [];
  const record = (e: PaperEvent) => { if (e.outcome) evidence.push(e.outcome); };
  const warmup = tracker(symbols, { cost, depth, adaptive: true }, record);
  const base = { cost, depth, evidence, sizingMode: 'v3' } as const;
  const variants: Record<string, Policy> = {
    fixed: { cost, depth },
    v1: { adaptive: true, cost, depth },
    v2: { cost, evidence, depth },
    v3: base,
    v4: { ...base, v4: V4 },
    v5: { ...base, v5: V5 },
    v6: { ...base, v6: V6 },
    v7: { ...base, v7: V7 },
    ...(target === 'v9' ? {
      v8: { ...base, v8: V8 },
      v9: { ...base, v9: V9 },
      noExpansion: { ...base, v9: { ...V9, expand: false } },
      noRanking: { ...base, v9: { ...V9, rank: false } },
      noTrendFilter: { ...base, v9: { ...V9, trend: false } },
      fixedFloor: { ...base, v9: FIXED_FLOOR },
    } : target === 'v8' ? {
      v8: { ...base, v8: V8 },
      trend: { ...base, v7: TREND_ONLY },
      blend: { ...base, v8: { blend: true, protect: false } },
      protect: { ...base, v8: { blend: false, protect: true } },
    } : {
      breakout: { ...base, v7: { breakout: true } },
      trend: { ...base, v7: TREND_ONLY },
      cap: { ...base, v7: { cap: true } },
      edge: { ...base, v7: { edge: true } },
    }),
  };
  const dates = ['start'];
  const fills: {
    at: string; symbol: string; action: string; plan: string; quantity: number; price: number;
    fee: number; pnl: number | null; day: string; route: string; rising: number; stressed: number;
    reference: number | null; sample: number | null;
    level?: number | null; expected?: number | null; downside?: number | null;
    factor?: number | null; capScale?: number | null;
    nominalWeight?: number | null; quality?: number | null; gapBps?: number | null;
    priority?: number | null; rankWeight?: number | null; sizeLimited?: boolean; liquidityLimited?: boolean;
    quote?: number; slippage?: number;
    trailing?: boolean; stopPrice?: number | null; highWater?: number | null;
  }[] = [];
  const daily: Record<string, number[]> = {};
  const trials = Object.entries(variants).map(([id, policy]) => {
    const curve = [PAPER_BUDGET];
    daily[id] = [];
    let settled = 0, entries = 0, delayed = 0, expired = 0, prior = PAPER_BUDGET, capped = 0;
    let examined = 0, failed = 0, weakBreakout = 0, weakTrend = 0;
    let reduced = 0, protectedExits = 0, protectedPnl = 0, gapSum = 0, timedEntries = 0;
    let slippage = 0, promoted = 0, reducedByRank = 0, sizeLimited = 0, liquidityLimited = 0, trendFiltered = 0;
    const trades: number[] = [];
    let opening: Market = {};
    // Outcome monitoring has no access to the strategy's decisions or ledger.
    const pending: { symbol: PaperSymbol; level: number; days: number; failed: boolean }[] = [];
    const t = tracker(symbols, policy, e => {
      if (id === 'v1') record(e);
      if (e.action !== 'BUY' && e.action !== 'SELL' && e.action !== 'PARTIAL') return;
      settled += e.pnl ?? 0;
      slippage += e.slippageUsdt ?? 0;
      if (e.action === 'SELL') trades.push(e.tradePnl!);
      if (e.trailing && (policy.v8?.protect || policy.v9)) {
        protectedExits++;
        protectedPnl += e.tradePnl!;
      }
      const size = e.allocation;
      const gapBps = size?.timing ? 10000 * (e.price! / size.timing.reference - 1) : null;
      if (e.action === 'BUY') {
        if (size?.sizeLimited) sizeLimited++;
        if (size?.liquidityLimited) liquidityLimited++;
        if ((size?.rankWeight ?? 1) > 1) promoted++;
        if ((size?.rankWeight ?? 1) < 1) reducedByRank++;
        if (size?.nominalWeight != null && size.nominalWeight < 1) reduced++;
        if (gapBps != null) { gapSum += gapBps; timedEntries++; }
        entries++;
        if (e.at % day !== 0) delayed++;
        if (e.allocation?.capScale != null) capped++;
        if ((e.plan ?? 'breakout') === 'breakout') {
          const bars = opening[e.symbol!]!.bars!;
          pending.push({ symbol: e.symbol!, level: breakoutLevel(bars), days: 0, failed: false });
        }
      }
      if (id !== target) return;
      if (!e.entryRoute || e.entryRoute.route === 'defense') throw Error('Invalid entry route for ' + target);
      const { day: decision, route, rising, stressed } = e.entryRoute;
      fills.push({
        at: new Date(e.at).toISOString(), symbol: e.symbol!, action: e.action, plan: e.plan!,
        quantity: e.quantity!, price: e.price!, fee: e.costUsdt!, pnl: e.pnl ?? null,
        day: decision, route, rising, stressed,
        reference: size?.timing?.reference ?? null,
        ...(target !== 'v7' ? {
          ...(target === 'v9' ? {
            quote: e.quote ?? e.price!, slippage: e.slippageUsdt ?? 0,
            priority: size?.priority ?? null, rankWeight: size?.rankWeight ?? null,
            sizeLimited: !!size?.sizeLimited, liquidityLimited: !!size?.liquidityLimited,
          } : {}),
          sample: size?.count ?? null,
          nominalWeight: size?.nominalWeight ?? null,
          quality: size?.quality ?? null,
          gapBps: gapBps == null ? null : round(gapBps),
          trailing: !!e.trailing, stopPrice: e.stopPrice ?? null, highWater: e.highWater ?? null,
        } : {
          level: size?.breakoutLevel ?? null,
          sample: size?.count ?? null,
          expected: size?.edge?.expected ?? null,
          downside: size?.edge?.downside ?? null,
          factor: size?.edge?.factor ?? null,
          capScale: size?.capScale ?? null,
        }),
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
        trendFiltered += s.trendFiltered;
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
          ...(target !== 'v7' ? {
            reduced, protectedExits, protectedPnl: round(protectedPnl),
            avgGapBps: timedEntries ? round(gapSum / timedEntries) : null,
          } : {}),
          ...(target === 'v9' ? {
            promoted, reducedByRank, sizeLimited, liquidityLimited, trendFiltered, slippage: round(slippage),
          } : {}),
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
  const ranges = pairedRanges(daily, target);
  const results = trials.map(t => { const row = t.report(); return { ...row, range: ranges[row.id] }; });
  console.log(scenario, results.map(x => [x.id, x.total, x.maxDrawdown, x.sharpe, x.rest].join(' ')));
  return { ...(target !== 'v7' ? { version: target } : {}),
    ...(target === 'v9' ? { depth: depth ?? null } : {}), scenario, symbols, start: date(begin), end: date(until - day), bps: Math.round(cost * 10000), dates, results, fills };
}

export function evaluateRouted(target: Target) {
  const history = readV5Data(true, true, target !== 'v7', target === 'v9');
  const cases = Object.keys(baskets) as (keyof typeof baskets)[];
  const reports = cases
    .filter(s => target !== 'v7' || baskets[s] !== V8_REPLAY_SYMBOLS)
    .filter(s => target === 'v9' || (baskets[s] !== V9_REPLAY_SYMBOLS && s !== 'impact' && s !== 'thin'))
    .map(s => evaluate(s, target, history));
  writeFileSync('src/components/live/' + target + 'Results.json', JSON.stringify(reports, null, 2) + '\n');
}
