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
  type Outcome,
  type PaperEvent,
  type PaperSymbol,
} from '../shared/paperAccount';
import type { Bar } from '../shared/spotReplay';
import { V6 } from '../server/paper/v6';
import { V8 } from '../server/paper/v8';
import { FIXED_FLOOR, V9 } from '../server/paper/v9';
import { V10_ACTIVE, V10_BALANCED, V10_CONSERVATIVE } from '../server/paper/v10';
import type { SimulatedDepth } from '../server/paper/executionImpact';
import type { Market } from '../server/paper/market';
import type { Policy } from '../server/paper/portfolio';
import { end, replayRange } from './paperHistory';
import { endExclusive, source, validateRows } from './validationData';
import { beginAlternate } from './v4Data';
import { tracker } from './paperMetrics';
import { pairedRanges } from './pairedReturns';

const firstDay = Date.UTC(2021, 11, 31);
const holdoutFile = 'data/v10-holdout-basket7.json';
const round = (n: number, d = 2) => Number(n.toFixed(d));

const PRIOR_42 = new Set<string>([
  ...PAPER_SYMBOLS,
  ...REPLAY_SYMBOLS,
  ...V6_REPLAY_SYMBOLS,
  ...V7_REPLAY_SYMBOLS,
  ...V8_REPLAY_SYMBOLS,
  ...V9_REPLAY_SYMBOLS,
]);

function loadHoldoutData() {
  const raw = JSON.parse(readFileSync(holdoutFile, 'utf8')) as {
    source: string;
    interval: string;
    fetchedAt: string;
    symbols: PaperSymbol[];
    substitutions: { dropped: string; reason: string; replacedWith: string }[];
    rows: Record<string, { daily: number[][]; prices: number[][] }>;
  };
  if (raw.source !== source || raw.interval !== '4h') {
    throw Error('Unexpected holdout dataset header');
  }
  if (!Array.isArray(raw.symbols) || raw.symbols.length !== 7) {
    throw Error('Holdout basket must contain exactly 7 symbols');
  }
  const seen = new Set<string>();
  const daily = new Map<PaperSymbol, Bar[]>();
  const pairs = new Map<PaperSymbol, number[][]>();

  for (const s of raw.symbols) {
    if (PRIOR_42.has(s)) throw Error(`Holdout symbol ${s} overlaps Baskets 1-6`);
    if (seen.has(s)) throw Error(`Duplicate holdout symbol ${s}`);
    seen.add(s);

    const entry = raw.rows[s];
    if (!entry) throw Error(`Missing rows for ${s}`);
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
  const { meta, markets } = loadHoldoutData();
  const scenarios: { key: string; recent: boolean; cost: number; depth?: SimulatedDepth }[] = [
    { key: 'holdout7_2022_2025', recent: false, cost: PAPER_COST },
    { key: 'holdout7_2022_2025_30bps', recent: false, cost: PAPER_COST * 2 },
    { key: 'holdout7_2022_2025_50bps', recent: false, cost: 0.005 },
    { key: 'holdout7_2022_2025_impact_1x', recent: false, cost: PAPER_COST, depth: 1 },
    { key: 'holdout7_2022_2025_thin_1pct', recent: false, cost: PAPER_COST, depth: 0.01 },
    { key: 'holdout7_2026', recent: true, cost: PAPER_COST },
  ];

  const allResults = [];
  const csvRows = [
    'scenario,cost_bps,depth,engine,net_usdt,total_pct,cagr_pct,max_dd_pct,sharpe,calmar,closed,win_pct,profit_factor,costs_usdt,slippage_usdt,exposure_pct,top_coin,loco_usdt',
  ];

  for (const sc of scenarios) {
    const evidence: Outcome[] = [];
    const record = (e: PaperEvent) => { if (e.outcome) evidence.push(e.outcome); };
    const warmup = tracker(meta.symbols, { cost: sc.cost, depth: sc.depth, adaptive: true }, record);
    const base = { cost: sc.cost, depth: sc.depth, evidence, sizingMode: 'v3' } as const;
    const variants: Record<string, Policy> = {
      fixed: { cost: sc.cost, depth: sc.depth },
      v1: { adaptive: true, cost: sc.cost, depth: sc.depth },
      v3: base,
      v6: { ...base, v6: V6 },
      v8: { ...base, v8: V8 },
      v9: { ...base, v9: V9 },
      v9_fixed: { ...base, v9: FIXED_FLOOR },
      v10_cons: { ...base, v10: V10_CONSERVATIVE },
      v10_bal: { ...base, v10: V10_BALANCED },
      v10_act: { ...base, v10: V10_ACTIVE },
    };

    const daily: Record<string, number[]> = {};
    const runners = Object.entries(variants).map(([id, policy]) => {
      daily[id] = [];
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
          daily[id].push(Math.log(t.equity() / prior));
          prior = t.equity();
        },
        report() {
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
          return {
            id,
            net,
            total: stats.total,
            cagr,
            maxDrawdown: stats.maxDrawdown,
            sharpe: stats.sharpe,
            calmar: stats.maxDrawdown > 0 ? round(cagr / stats.maxDrawdown) : 0,
            closed: stats.closed,
            winPct: stats.winPct,
            profitFactor: gl > 0 ? round(gw / gl, 3) : null,
            costs: stats.costs,
            slippage: round(slippage),
            exposure: stats.exposure,
            locks: stats.locks,
            topCoin,
            loco,
            annual,
          };
        },
      };
    });

    for (const { open, close, start, warming, intermediate } of markets(meta.symbols, sc.recent)) {
      if (warming) { warmup.tick(open, close, start); continue; }
      for (const r of runners) r.tick(open, close, start, intermediate);
    }

    const ciVsBal = pairedRanges(daily, 'v10_bal');
    const ciVsCons = pairedRanges(daily, 'v10_cons');
    const ciVsV9 = pairedRanges(daily, 'v9');
    const results = runners.map(r => {
      const rep = r.report();
      csvRows.push([
        sc.key, Math.round(sc.cost * 10000), sc.depth ?? '', rep.id,
        rep.net, rep.total, rep.cagr, rep.maxDrawdown, rep.sharpe, rep.calmar,
        rep.closed, rep.winPct, rep.profitFactor ?? '', rep.costs, rep.slippage,
        rep.exposure, rep.topCoin, rep.loco,
      ].join(','));
      return {
        ...rep,
        v10BalMinus95: ciVsBal[rep.id],
        v10ConsMinus95: ciVsCons[rep.id],
        v9Minus95: ciVsV9[rep.id],
      };
    });

    allResults.push({
      scenario: sc.key,
      costBps: Math.round(sc.cost * 10000),
      depth: sc.depth ?? null,
      results,
    });
  }

  mkdirSync('reports/v10', { recursive: true });
  writeFileSync(
    join('reports/v10', 'holdout-basket7-results.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), ...meta, scenarios: allResults }, null, 2) + '\n',
  );
  writeFileSync(join('reports/v10', 'holdout-basket7-comparison.csv'), csvRows.join('\n') + '\n');

  console.log(`=== SINGLE-SHOT HOLDOUT BASKET 7 (${meta.symbols.join(', ')}) ===`);
  for (const s of allResults) {
    console.log(`\n[${s.scenario}] (${s.costBps}bps${s.depth ? ' depth=' + s.depth : ''})`);
    for (const r of s.results) {
      console.log(
        `  ${r.id.padEnd(10)} tot=${String(r.total + '%').padStart(8)} CAGR=${String(r.cagr + '%').padStart(7)} DD=${String(r.maxDrawdown + '%').padStart(7)} Sh=${String(r.sharpe).padStart(5)} PF=${String(r.profitFactor ?? '-').padStart(6)} cl=${String(r.closed).padStart(3)} exp=${String(r.exposure + '%').padStart(6)} LOCO=${r.loco}`,
      );
    }
  }
}

main();
