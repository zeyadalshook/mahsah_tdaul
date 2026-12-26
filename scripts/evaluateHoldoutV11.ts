import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FOUR_HOURS,
  PAPER_BUDGET,
  PAPER_COST,
  PAPER_DAY_MS as day,
  PAPER_SYMBOLS,
  REPLAY_SYMBOLS,
  V6_REPLAY_SYMBOLS,
  V7_REPLAY_SYMBOLS,
  V8_REPLAY_SYMBOLS,
  V9_REPLAY_SYMBOLS,
  V10_HOLDOUT_SYMBOLS,
  type Outcome,
  type PaperEvent,
  type PaperSymbol,
} from '../shared/paperAccount';
import type { Bar } from '../shared/spotReplay';
import { V8 } from '../server/paper/v8';
import { V9 } from '../server/paper/v9';
import { V10_BALANCED } from '../server/paper/v10';
import { V11_ACTIVE, V11_BALANCED, V11_CONSERVATIVE } from '../server/paper/v11';
import { computeCscvPbo, computeDeflatedSharpe, computeWeeklyStats, runMonteCarloWeekly } from '../server/paper/quantValidation';
import type { SimulatedDepth } from '../server/paper/executionImpact';
import type { Market } from '../server/paper/market';
import type { Policy } from '../server/paper/portfolio';
import { end, replayRange } from './paperHistory';
import { endExclusive, source, validateRows } from './validationData';
import { beginAlternate } from './v4Data';
import { tracker } from './paperMetrics';
import { pairedRanges } from './pairedReturns';

const firstDay = Date.UTC(2021, 11, 31);
const holdoutFile = 'data/v11-holdout-basket8.json';
const round = (n: number, d = 2) => Number(n.toFixed(d));

const PRIOR_49 = new Set<string>([
  ...PAPER_SYMBOLS,
  ...REPLAY_SYMBOLS,
  ...V6_REPLAY_SYMBOLS,
  ...V7_REPLAY_SYMBOLS,
  ...V8_REPLAY_SYMBOLS,
  ...V9_REPLAY_SYMBOLS,
  ...V10_HOLDOUT_SYMBOLS,
]);

function loadHoldout8() {
  const raw = JSON.parse(readFileSync(holdoutFile, 'utf8')) as {
    source: string;
    interval: string;
    fetchedAt: string;
    symbols: PaperSymbol[];
    substitutions: { dropped: string; reason: string; replacedWith: string }[];
    rows: Record<string, { daily: number[][]; prices: number[][] }>;
  };
  if (raw.source !== source || raw.interval !== '4h' || raw.symbols.length !== 7) {
    throw Error('Invalid Holdout Basket 8 file');
  }
  const seen = new Set<string>();
  const daily = new Map<PaperSymbol, Bar[]>();
  const pairs = new Map<PaperSymbol, number[][]>();

  for (const s of raw.symbols) {
    if (PRIOR_49.has(s)) throw Error(`Basket 8 symbol ${s} overlaps Baskets 1-7`);
    if (seen.has(s)) throw Error(`Duplicate symbol ${s}`);
    seen.add(s);
    const entry = raw.rows[s];
    const history = validateRows(entry.daily, beginAlternate, endExclusive);
    const days = history.filter(b => b.time * 1000 >= firstDay);
    const rows = entry.prices;
    if (rows.length !== (endExclusive - firstDay) / day || days.length !== rows.length) {
      throw Error(`Incomplete intraday days for ${s}`);
    }
    rows.forEach((p, i) => {
      const b = days[i];
      if (
        p.length !== 13 ||
        p[0] !== firstDay + i * day ||
        p[0] !== b.time * 1000 ||
        p[1] !== b.open ||
        p[12] !== b.close ||
        p.slice(1).some(v => !Number.isFinite(v) || v < b.low || v > b.high)
      ) {
        throw Error(`Misaligned intraday 4h data for ${s} on index ${i}`);
      }
    });
    daily.set(s, history);
    pairs.set(s, rows);
  }

  function* markets(symbols: readonly PaperSymbol[], recent: boolean) {
    const begin = recent ? end : Date.UTC(2022, 0, 1);
    const from = Date.UTC(recent ? 2025 : 2021, 0, 1);
    const until = recent ? endExclusive : end;
    for (const { open, close, start } of replayRange(from, until, symbols, s => daily.get(s)!)) {
      const ticks: Market[] = [open];
      for (const s of symbols) {
        const history = open[s]!.bars!;
        history.forEach(b => Object.freeze(b));
        Object.freeze(history);
      }
      if (start >= begin) {
        const index = (start - firstDay) / day;
        for (let i = 0; i < 6; i++) {
          const at = start + i * FOUR_HOURS;
          const market: Market = i === 0 ? open : {};
          for (const s of symbols) {
            const rows = pairs.get(s)!;
            const previous = rows[i === 0 ? index - 1 : index];
            const off = i === 0 ? 11 : 2 * i - 1;
            market[s] = {
              at,
              price: rows[index][1 + 2 * i],
              bars: open[s]!.bars,
              confirmation: { end: at - 1, open: previous[off], close: previous[off + 1] },
            };
          }
          if (i) ticks.push(market);
        }
      }
      yield { open, close, start, warming: start < begin, intermediate: ticks.slice(1) };
    }
  }

  return { meta: { fetchedAt: raw.fetchedAt, symbols: raw.symbols, substitutions: raw.substitutions }, markets };
}

function main() {
  const { meta, markets } = loadHoldout8();
  const scenarios: { key: string; recent: boolean; cost: number; depth?: SimulatedDepth }[] = [
    { key: 'holdout8_2022_2025', recent: false, cost: PAPER_COST },
    { key: 'holdout8_2022_2025_30bps', recent: false, cost: PAPER_COST * 2 },
    { key: 'holdout8_2022_2025_50bps', recent: false, cost: 0.005 },
    { key: 'holdout8_2022_2025_impact_1x', recent: false, cost: PAPER_COST, depth: 1 },
    { key: 'holdout8_2022_2025_thin_1pct', recent: false, cost: PAPER_COST, depth: 0.01 },
    { key: 'holdout8_2026', recent: true, cost: PAPER_COST },
  ];

  const allScenarios = [];
  const csvRows = [
    'scenario,cost_bps,depth,engine,total_pct,cagr_pct,max_dd_pct,sharpe,sortino,pf,closed,exposure_pct,loco_usdt,median_week_pct,mean_week_pct,win_weeks_pct,worst_week_pct',
  ];

  for (const sc of scenarios) {
    const evidence: Outcome[] = [];
    const record = (e: PaperEvent) => { if (e.outcome) evidence.push(e.outcome); };
    const warmup = tracker(meta.symbols, { cost: sc.cost, depth: sc.depth, adaptive: true }, record);
    const base = { cost: sc.cost, depth: sc.depth, evidence, sizingMode: 'v3' } as const;
    const variants: Record<string, Policy> = {
      fixed: { cost: sc.cost, depth: sc.depth },
      v1: { adaptive: true, cost: sc.cost, depth: sc.depth },
      v8: { ...base, v8: V8 },
      v9: { ...base, v9: V9 },
      v10_bal: { ...base, v10: V10_BALANCED },
      v11_cons: { ...base, v11: V11_CONSERVATIVE },
      v11_bal: { ...base, v11: V11_BALANCED },
      v11_act: { ...base, v11: V11_ACTIVE },
    };

    const dailyLog: Record<string, number[]> = {};
    const dailyPct: Record<string, number[]> = {};
    const runners = Object.entries(variants).map(([id, policy]) => {
      dailyLog[id] = [];
      dailyPct[id] = [];
      const points: { at: number; equity: number }[] = [];
      let prior = PAPER_BUDGET, gw = 0, gl = 0, slippage = 0;
      const byCoin = new Map<string, number>();
      const t = tracker(meta.symbols, policy, e => {
        if (id === 'v1') record(e);
        slippage += e.slippageUsdt ?? 0;
        if (e.action === 'SELL') {
          const pnl = e.tradePnl ?? e.pnl!;
          if (pnl > 0) gw += pnl; else gl += Math.abs(pnl);
          byCoin.set(e.symbol!, (byCoin.get(e.symbol!) ?? 0) + pnl);
        }
      });
      return {
        id,
        tick(open: Market, close: Market, start: number, intermediate: Market[]) {
          t.tick(open, close, start, intermediate);
          const eq = t.equity();
          points.push({ at: start, equity: eq });
          dailyLog[id].push(Math.log(eq / prior));
          dailyPct[id].push(eq / prior - 1);
          prior = eq;
        },
        report(trials: number) {
          const { annual, months, ...stats } = t.report();
          void months;
          const net = round(t.equity() - PAPER_BUDGET);
          const years = sc.recent ? (endExclusive - end) / (365.25 * day) : 4;
          const cagr = round((Math.pow(t.equity() / PAPER_BUDGET, 1 / years) - 1) * 100);
          let topCoin = '', topCoinPnl = -Infinity;
          for (const [sym, pnl] of byCoin) {
            if (pnl > topCoinPnl) { topCoin = sym; topCoinPnl = pnl; }
          }
          const loco = byCoin.size ? round(net - Math.max(0, topCoinPnl)) : net;
          const weekly = computeWeeklyStats(points);
          const dsr = computeDeflatedSharpe(dailyPct[id], trials);
          const mc = runMonteCarloWeekly(weekly.weeklyReturns, 10_000, 20261227);
          const { weeklyReturns: _wr, ...weeklySummary } = weekly;
          void _wr;
          return {
            id, net, total: stats.total, cagr, maxDrawdown: stats.maxDrawdown, sharpe: stats.sharpe,
            sortino: weeklySummary.sortino, calmar: stats.maxDrawdown > 0 ? round(cagr / stats.maxDrawdown) : 0,
            closed: stats.closed, winPct: stats.winPct, profitFactor: gl > 0 ? round(gw / gl, 3) : null,
            costs: stats.costs, slippage: round(slippage), exposure: stats.exposure, locks: stats.locks,
            topCoin, loco, annual, weekly: weeklySummary, dsr, monteCarlo: mc,
          };
        },
      };
    });

    for (const { open, close, start, warming, intermediate } of markets(meta.symbols, sc.recent)) {
      if (warming) { warmup.tick(open, close, start); continue; }
      for (const r of runners) r.tick(open, close, start, intermediate);
    }

    const activeIds = runners.filter(r => r.id !== 'v1').map(r => r.id);
    const cscv = computeCscvPbo(activeIds.map(id => dailyPct[id]), 8);
    const ciVsV11Bal = pairedRanges(dailyLog, 'v11_bal');
    const results = runners
      .filter(r => r.id !== 'v1')
      .map(r => {
        const rep = r.report(activeIds.length);
        csvRows.push([
          sc.key, Math.round(sc.cost * 10000), sc.depth ?? '', rep.id,
          rep.total, rep.cagr, rep.maxDrawdown, rep.sharpe, rep.sortino, rep.profitFactor ?? '',
          rep.closed, rep.exposure, rep.loco,
          rep.weekly.medianWeeklyPct, rep.weekly.meanWeeklyPct, rep.weekly.winWeeksPct, rep.weekly.worstWeekPct,
        ].join(','));
        return { ...rep, v11BalMinus95: ciVsV11Bal[rep.id] };
      });
    allScenarios.push({ scenario: sc.key, costBps: Math.round(sc.cost * 10000), depth: sc.depth ?? null, cscv, results });
  }

  mkdirSync('reports/v11', { recursive: true });
  writeFileSync(
    join('reports/v11', 'holdout-basket8-results.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), ...meta, scenarios: allScenarios }, null, 2) + '\n',
  );
  writeFileSync(join('reports/v11', 'holdout-basket8-comparison.csv'), csvRows.join('\n') + '\n');

  console.log(`=== SINGLE-SHOT HOLDOUT BASKET 8 (${meta.symbols.join(', ')}) ===`);
  for (const s of allScenarios) {
    console.log(`\n[${s.scenario}] (${s.costBps}bps${s.depth ? ' depth=' + s.depth : ''} | PBO=${s.cscv.pbo})`);
    for (const r of s.results) {
      console.log(
        `  ${r.id.padEnd(10)} tot=${String(r.total + '%').padStart(8)} DD=${String(r.maxDrawdown + '%').padStart(7)} Sh=${String(r.sharpe).padStart(5)} PF=${String(r.profitFactor ?? '-').padStart(6)} exp=${String(r.exposure + '%').padStart(6)} LOCO=${String(r.loco).padStart(8)} wkMean=${r.weekly.meanWeeklyPct}% winWk=${r.weekly.winWeeksPct}%`,
      );
    }
  }
}

main();
