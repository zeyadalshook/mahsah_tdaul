import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PAPER_BUDGET, PAPER_COST, PAPER_DAY_MS as day, PAPER_STOP,
  PAPER_SYMBOLS, REPLAY_SYMBOLS, V6_REPLAY_SYMBOLS, V7_REPLAY_SYMBOLS,
  V8_REPLAY_SYMBOLS, V9_REPLAY_SYMBOLS,
  type Outcome, type PaperEvent, type PaperSymbol,
} from '../shared/paperAccount';
import type { Bar } from '../shared/spotReplay';
import { V8 } from '../server/paper/v8';
import { V9, FIXED_FLOOR } from '../server/paper/v9';
import { V10_ACTIVE, V10_BALANCED, V10_CONSERVATIVE, v10FloorHit, type V10Rules } from '../server/paper/v10';
import { allocate, DAILY_ENTRY_BUDGET } from '../server/paper/allocation';
import { executionPrice, type SimulatedDepth } from '../server/paper/executionImpact';
import { chooseRoute } from '../server/paper/v6';
import { failedTrend } from '../server/paper/v7';
import { TREND_ONLY } from '../server/paper/v8';
import { turnover } from '../server/paper/v9';
import { selectStrategy } from '../server/paper/selector';
import { initialAccount, totals, type Policy } from '../server/paper/portfolio';
import { DEFAULT_DAILY_LOSS_CAP_PCT, DEFAULT_WEEKLY_LOSS_CAP_PCT, getUtcDayKey, getUtcWeekKey } from '../shared/lossCapCircuitBreaker';
import { end, replayRange } from './paperHistory';
import { endExclusive } from './validationData';
import { tracker } from './paperMetrics';
import { readV5Data } from './v5Data';
import { pairedRanges } from './pairedReturns';
import type { Market } from '../server/paper/market';

const round = (n: number, d = 2) => Number(n.toFixed(d));

// 1) Official 4h-confirmed evaluation using REAL observe() & tracker() across all 6 baskets
function evaluate4hBaskets() {
  const history = readV5Data(true, true, true, true);
  const scenarios: {
    key: string;
    symbols: readonly PaperSymbol[];
    recent: boolean;
    cost: number;
    depth?: SimulatedDepth;
  }[] = [
    { key: 'core_2022_2025', symbols: PAPER_SYMBOLS, recent: false, cost: PAPER_COST },
    { key: 'core_cost30', symbols: PAPER_SYMBOLS, recent: false, cost: PAPER_COST * 2 },
    { key: 'core_cost50', symbols: PAPER_SYMBOLS, recent: false, cost: 0.005 },
    { key: 'core_impact_1x', symbols: PAPER_SYMBOLS, recent: false, cost: PAPER_COST, depth: 1 },
    { key: 'core_thin_1pct', symbols: PAPER_SYMBOLS, recent: false, cost: PAPER_COST, depth: 0.01 },
    { key: 'alternate_2022_2025', symbols: REPLAY_SYMBOLS, recent: false, cost: PAPER_COST },
    { key: 'third_2022_2025', symbols: V6_REPLAY_SYMBOLS, recent: false, cost: PAPER_COST },
    { key: 'fourth_2022_2025', symbols: V7_REPLAY_SYMBOLS, recent: false, cost: PAPER_COST },
    { key: 'fifth_2022_2025', symbols: V8_REPLAY_SYMBOLS, recent: false, cost: PAPER_COST },
    { key: 'sixth_2022_2025', symbols: V9_REPLAY_SYMBOLS, recent: false, cost: PAPER_COST },
    { key: 'core_2026', symbols: PAPER_SYMBOLS, recent: true, cost: PAPER_COST },
    { key: 'alternate_2026', symbols: REPLAY_SYMBOLS, recent: true, cost: PAPER_COST },
    { key: 'third_2026', symbols: V6_REPLAY_SYMBOLS, recent: true, cost: PAPER_COST },
    { key: 'fourth_2026', symbols: V7_REPLAY_SYMBOLS, recent: true, cost: PAPER_COST },
    { key: 'fifth_2026', symbols: V8_REPLAY_SYMBOLS, recent: true, cost: PAPER_COST },
    { key: 'sixth_2026', symbols: V9_REPLAY_SYMBOLS, recent: true, cost: PAPER_COST },
  ];

  const out = [];
  for (const sc of scenarios) {
    const evidence: Outcome[] = [];
    const record = (e: PaperEvent) => { if (e.outcome) evidence.push(e.outcome); };
    const warmup = tracker(sc.symbols, { cost: sc.cost, depth: sc.depth, adaptive: true }, record);
    const base = { cost: sc.cost, depth: sc.depth, evidence, sizingMode: 'v3' } as const;
    const variants: Record<string, Policy> = {
      v1: { adaptive: true, cost: sc.cost, depth: sc.depth },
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
      const t = tracker(sc.symbols, policy, e => {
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
            id, net, total: stats.total, cagr, maxDrawdown: stats.maxDrawdown, sharpe: stats.sharpe,
            calmar: stats.maxDrawdown > 0 ? round(cagr / stats.maxDrawdown) : 0,
            closed: stats.closed, winPct: stats.winPct,
            profitFactor: gl > 0 ? round(gw / gl, 3) : null,
            costs: stats.costs, slippage: round(slippage), exposure: stats.exposure,
            locks: stats.locks, topCoin, loco, annual,
          };
        },
      };
    });

    for (const { open, close, start, warming, intermediate } of history(sc.symbols, sc.recent)) {
      if (warming) { warmup.tick(open, close, start); continue; }
      for (const r of runners) r.tick(open, close, start, intermediate);
    }

    const rangesVsBal = pairedRanges(daily, 'v10_bal');
    const results = runners
      .filter(r => r.id !== 'v1')
      .map(r => {
        const rep = r.report();
        return { ...rep, v10BalMinusEngine95: rangesVsBal[rep.id] };
      });
    out.push({ scenario: sc.key, symbols: sc.symbols, costBps: Math.round(sc.cost * 10000), depth: sc.depth ?? null, results });
  }
  return out;
}

// 2) Long-history daily evaluation (2012-2026) for V10 3 risk tiers using exact V10 sizing/exits
function stepV10Daily(
  account: ReturnType<typeof initialAccount>,
  market: Market,
  now: number,
  evidence: Outcome[],
  cost: number,
  rules: V10Rules,
  isOpen: boolean,
  onSell: (pnl: number) => void,
  depth?: SimulatedDepth,
) {
  const utcDay = getUtcDayKey(now), utcWeek = getUtcWeekKey(now);
  const prevEq = totals(account, cost).equity;
  if (utcDay !== account.day) { account.dailyRoute = undefined; account.day = utcDay; account.dayBase = prevEq; account.dailyLock = false; }
  if (utcWeek !== account.week) { account.week = utcWeek; account.weekBase = prevEq; account.weeklyLock = false; }

  const checkRisk = () => {
    const { equity } = totals(account, cost);
    account.peak = Math.max(account.peak, equity);
    account.maxDrawdownPct = Math.max(account.maxDrawdownPct, (1 - equity / account.peak) * 100);
    if (!account.dailyLock && equity <= account.dayBase * (1 - DEFAULT_DAILY_LOSS_CAP_PCT / 100)) account.dailyLock = true;
    if (!account.weeklyLock && equity <= account.weekBase * (1 - DEFAULT_WEEKLY_LOSS_CAP_PCT / 100)) account.weeklyLock = true;
  };

  for (const a of account.assets) {
    const sample = market[a.symbol]!;
    const bars = sample.bars!;
    a.price = sample.price;
    a.priceAt = sample.at;
    a.selection = selectStrategy(bars, a.position, now);
    if (a.position && a.selection.signal === 'HOLD' && failedTrend(a.position, bars)) {
      a.selection = { ...a.selection, signal: 'EXIT', reason: 'failedTrend' };
    }
    a.signal = a.selection.signal;
    const liq = depth === undefined ? undefined : turnover(bars) * depth;
    const stopHit = a.position && a.price <= a.position.entry * (1 - PAPER_STOP);
    const floorHit = a.position && v10FloorHit(a.position, a.price, a.selection, rules);
    if (a.position && (stopHit || a.signal === 'EXIT' || floorHit)) {
      const pos = a.position;
      const price = executionPrice('SELL', a.price, a.price * pos.quantity, liq);
      const gross = price * pos.quantity;
      const fee = gross * cost;
      const pnl = gross - fee - pos.cost;
      a.cash += gross - fee;
      account.costs += fee;
      account.realized += pnl;
      a.position = null;
      a.lastExitDay = utcDay;
      account.closed++;
      onSell(pnl);
      a.signal = 'EXIT';
    }
  }
  account.lastPoll = now;
  account.lastComplete = now;
  checkRisk();
  if (!isOpen) return;

  account.decisionDay = utcDay;
  account.dailyRoute = chooseRoute(account, market, { routing: 'switch', timing: false });
  allocate(account, market, evidence, now, undefined, 'v3', undefined, false, TREND_ONLY, true, undefined, depth ?? 1, rules);
  for (const a of account.assets) {
    if (a.position || a.signal !== 'BUY') continue;
    if (a.lastExitDay === utcDay || account.dailyLock || account.weeklyLock) continue;
    const sizing = a.allocation;
    if (!sizing || sizing.rejection || sizing.fraction <= 0) continue;
    const buyCost = a.cash * sizing.fraction;
    const gross = buyCost / (1 + cost);
    const liq = depth === undefined ? undefined : turnover(market[a.symbol]!.bars) * depth;
    const price = executionPrice('BUY', a.price!, gross, liq);
    const plan = a.selection!.strategy as Exclude<NonNullable<typeof a.selection>['strategy'], 'cash'>;
    a.position = { cost: buyCost, quantity: gross / price, entry: price, openedAt: now, plan, entryRegime: a.selection!.regime, entryRoute: account.dailyRoute };
    a.cash -= buyCost;
    account.costs += buyCost - gross;
    checkRisk();
  }
}

function evaluateLongHistoryTiers() {
  const longData = JSON.parse(readFileSync('data/long-history-10y.json', 'utf8')) as { series: Record<string, Bar[]> };
  const getLong = (prefix: string) => (s: PaperSymbol) => longData.series[`${prefix}:${s}`];
  const getCbXrp = (s: PaperSymbol) => (s === 'XRPUSDT' ? longData.series['bitstamp:XRPUSDT'] : longData.series[`coinbase:${s}`]);
  const getBinance = (s: PaperSymbol) => JSON.parse(readFileSync(`data/${s}.json`, 'utf8')) as Bar[];
  const end2026 = Date.UTC(2026, 11, 26);

  const specs = [
    { key: 'bitstamp_btc_14_6y', syms: ['BTCUSDT'] as PaperSymbol[], fn: getLong('bitstamp'), from: Date.UTC(2012, 4, 1), to: end2026, cost: PAPER_COST },
    { key: 'coinbase_trio_10y', syms: ['BTCUSDT', 'ETHUSDT', 'LTCUSDT'] as PaperSymbol[], fn: getLong('coinbase'), from: Date.UTC(2016, 11, 1), to: end2026, cost: PAPER_COST },
    { key: 'coinbase_trio_10y_slippage', syms: ['BTCUSDT', 'ETHUSDT', 'LTCUSDT'] as PaperSymbol[], fn: getLong('coinbase'), from: Date.UTC(2016, 11, 1), to: end2026, cost: PAPER_COST, depth: 1 as SimulatedDepth },
    { key: 'cb_bs_xrp_9_7y', syms: ['BTCUSDT', 'ETHUSDT', 'LTCUSDT', 'XRPUSDT'] as PaperSymbol[], fn: getCbXrp, from: Date.UTC(2017, 3, 15), to: end2026, cost: PAPER_COST },
    { key: 'binance_6coin_8_2y', syms: ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'LTCUSDT', 'ADAUSDT', 'XRPUSDT'] as PaperSymbol[], fn: getBinance, from: Date.UTC(2018, 7, 15), to: Date.UTC(2026, 9, 16), cost: PAPER_COST },
  ];

  const out = [];
  for (const s of specs) {
    const years = (s.to - s.from) / (365.25 * day);
    const evidence: Outcome[] = [];
    const v1Acct = initialAccount(s.syms);
    v1Acct.systemState = 'PAPER';

    const tiers: { id: string; rules: V10Rules }[] = [
      { id: 'v10_cons', rules: V10_CONSERVATIVE },
      { id: 'v10_bal', rules: V10_BALANCED },
      { id: 'v10_act', rules: V10_ACTIVE },
    ];
    const runners = tiers.map(t => {
      const account = initialAccount(s.syms);
      account.systemState = 'PAPER';
      return { ...t, account, prev: PAPER_BUDGET, returns: [] as number[], invSum: 0, wins: 0, gw: 0, gl: 0 };
    });

    for (const { open, close, start } of replayRange(s.from, s.to, s.syms, s.fn)) {
      // Update V1 evidence ledger on open & close
      for (const [m, isOpen] of [[open, true], [close, false]] as const) {
        const utcDay = getUtcDayKey(m[s.syms[0]]!.at);
        if (utcDay !== v1Acct.day) v1Acct.day = utcDay;
        for (const a of v1Acct.assets) {
          const sample = m[a.symbol]!;
          a.price = sample.price;
          a.selection = selectStrategy(sample.bars!, a.position, sample.at);
          a.signal = a.selection.signal;
          const liq = s.depth === undefined ? undefined : turnover(sample.bars!) * s.depth;
          if (a.position && (a.price <= a.position.entry * (1 - PAPER_STOP) || a.signal === 'EXIT')) {
            const pos = a.position;
            const price = executionPrice('SELL', a.price, a.price * pos.quantity, liq);
            const gross = price * pos.quantity;
            const pnl = gross * (1 - s.cost) - pos.cost;
            a.cash += gross * (1 - s.cost);
            a.position = null;
            a.lastExitDay = utcDay;
            if (pos.entryRegime && pos.plan) evidence.push({ at: sample.at, plan: pos.plan, regime: pos.entryRegime, net: pnl / pos.cost });
          } else if (isOpen && !a.position && a.signal === 'BUY' && a.lastExitDay !== utcDay && a.selection.strategy !== 'cash') {
            const buyCost = a.cash * 0.2;
            const gross = buyCost / (1 + s.cost);
            const price = executionPrice('BUY', a.price, gross, liq);
            a.position = { cost: buyCost, quantity: gross / price, entry: price, openedAt: sample.at, plan: a.selection.strategy, entryRegime: a.selection.regime };
            a.cash -= buyCost;
          }
        }
      }
      for (const r of runners) {
        const onSell = (pnl: number) => { if (pnl > 0) { r.wins++; r.gw += pnl; } else r.gl += Math.abs(pnl); };
        stepV10Daily(r.account, open, start, evidence, s.cost, r.rules, true, onSell, s.depth);
        stepV10Daily(r.account, close, start + day - 1, evidence, s.cost, r.rules, false, onSell, s.depth);
        const { equity, cash } = totals(r.account, s.cost);
        r.returns.push(equity / r.prev - 1);
        r.invSum += 1 - cash / equity;
        r.prev = equity;
      }
    }

    const results = runners.map(r => {
      const avg = r.returns.reduce((a, b) => a + b, 0) / r.returns.length;
      const sd = Math.sqrt(r.returns.reduce((a, b) => a + (b - avg) ** 2, 0) / Math.max(1, r.returns.length - 1));
      const cagr = round((Math.pow(r.prev / PAPER_BUDGET, 1 / years) - 1) * 100);
      return {
        id: r.id,
        total: round((r.prev / PAPER_BUDGET - 1) * 100),
        cagr,
        maxDrawdown: round(r.account.maxDrawdownPct),
        sharpe: sd > 0 ? round((avg / sd) * Math.sqrt(365.25)) : 0,
        calmar: r.account.maxDrawdownPct > 0 ? round(cagr / r.account.maxDrawdownPct) : 0,
        closed: r.account.closed,
        winPct: r.account.closed ? round((100 * r.wins) / r.account.closed) : 0,
        profitFactor: r.gl > 0 ? round(r.gw / r.gl, 3) : null,
        exposure: round((r.invSum / r.returns.length) * 100),
      };
    });
    out.push({ scenario: s.key, years: round(years, 2), costBps: Math.round(s.cost * 10000), depth: s.depth ?? null, results });
  }
  return out;
}

void DAILY_ENTRY_BUDGET;
const baskets4h = evaluate4hBaskets();
const longHistory = evaluateLongHistoryTiers();

mkdirSync('reports/v10', { recursive: true });
writeFileSync(
  join('reports/v10', 'v10-tiers-4h-and-long.json'),
  JSON.stringify({ generatedAt: new Date().toISOString(), baskets4h, longHistory }, null, 2) + '\n',
);

console.log('=== 4H CONFIRMED OFFICIAL BASKETS (REAL observe()) ===');
for (const b of baskets4h) {
  console.log(`\n[${b.scenario}] (${b.costBps}bps${b.depth ? ' depth=' + b.depth : ''})`);
  for (const r of b.results) {
    console.log(
      `  ${r.id.padEnd(10)} tot=${String(r.total + '%').padStart(8)} CAGR=${String(r.cagr + '%').padStart(7)} DD=${String(r.maxDrawdown + '%').padStart(7)} Sh=${String(r.sharpe).padStart(5)} PF=${String(r.profitFactor ?? '-').padStart(6)} cl=${String(r.closed).padStart(3)} exp=${String(r.exposure + '%').padStart(6)} LOCO=${r.loco}`,
    );
  }
}
console.log('\n=== LONG HISTORY (8.17 - 14.65y) V10 TIERS ===');
for (const l of longHistory) {
  console.log(`\n[${l.scenario}] (${l.years}y | ${l.costBps}bps${l.depth ? ' depth=' + l.depth : ''})`);
  for (const r of l.results) {
    console.log(
      `  ${r.id.padEnd(10)} tot=${String(r.total + '%').padStart(8)} CAGR=${String(r.cagr + '%').padStart(7)} DD=${String(r.maxDrawdown + '%').padStart(7)} Sh=${String(r.sharpe).padStart(5)} Cal=${String(r.calmar).padStart(5)} PF=${String(r.profitFactor ?? '-').padStart(6)} exp=${r.exposure}%`,
    );
  }
}
