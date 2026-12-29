import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PAPER_BUDGET,
  PAPER_COST,
  PAPER_DAY_MS as day,
  PAPER_STOP,
  PAPER_SYMBOLS,
  TOP10_LIQUID_SYMBOLS,
  type Outcome,
  type PaperEvent,
  type PaperSymbol,
} from '../shared/paperAccount';
import type { Bar } from '../shared/spotReplay';
import { TREND_ONLY } from '../server/paper/v8';
import { V9, turnover } from '../server/paper/v9';
import { V10_BALANCED } from '../server/paper/v10';
import { V11_BALANCED } from '../server/paper/v11';
import {
  V12_ACTIVE,
  V12_BALANCED,
  V12_CONSERVATIVE,
  v12FloorHit,
  type V12Rules,
} from '../server/paper/v12';
import { allocate } from '../server/paper/allocation';
import { chooseRoute } from '../server/paper/v6';
import { failedTrend } from '../server/paper/v7';
import { executionPrice, type SimulatedDepth } from '../server/paper/executionImpact';
import { selectStrategy } from '../server/paper/selector';
import { initialAccount, totals, type Policy } from '../server/paper/portfolio';
import {
  computeCscvPbo,
  computeDeflatedSharpe,
  computeWeeklyStats,
  runMonteCarloWeekly,
} from '../server/paper/quantValidation';
import {
  DEFAULT_DAILY_LOSS_CAP_PCT,
  DEFAULT_WEEKLY_LOSS_CAP_PCT,
  getUtcDayKey,
  getUtcWeekKey,
} from '../shared/lossCapCircuitBreaker';
import { end, replayRange } from './paperHistory';
import { endExclusive } from './validationData';
import { tracker } from './paperMetrics';
import { readV5Data } from './v5Data';
import { pairedRanges } from './pairedReturns';
import type { Market } from '../server/paper/market';

const round = (n: number, d = 2) => Number(n.toFixed(d));
const V11_BAL_NO_RANGE = { ...V11_BALANCED, enableRangeSleeve: false };

function evaluate4hV12() {
  const history = readV5Data(true, false, false, false);
  const scenarios: {
    key: string;
    symbols: readonly PaperSymbol[];
    recent: boolean;
    cost: number;
    depth?: SimulatedDepth;
    maker?: boolean;
  }[] = [
    { key: 'core_2022_2025', symbols: PAPER_SYMBOLS, recent: false, cost: PAPER_COST },
    { key: 'core_cost30', symbols: PAPER_SYMBOLS, recent: false, cost: PAPER_COST * 2 },
    { key: 'core_cost50', symbols: PAPER_SYMBOLS, recent: false, cost: 0.005 },
    { key: 'core_impact_1x', symbols: PAPER_SYMBOLS, recent: false, cost: PAPER_COST, depth: 1 },
    { key: 'core_thin_1pct', symbols: PAPER_SYMBOLS, recent: false, cost: PAPER_COST, depth: 0.01 },
    { key: 'core_maker_6bps', symbols: PAPER_SYMBOLS, recent: false, cost: 0.0006, maker: true },
    { key: 'core_2026', symbols: PAPER_SYMBOLS, recent: true, cost: PAPER_COST },
    { key: 'top10_liquid_2022_2025', symbols: TOP10_LIQUID_SYMBOLS, recent: false, cost: PAPER_COST },
    { key: 'top10_liquid_cost30', symbols: TOP10_LIQUID_SYMBOLS, recent: false, cost: PAPER_COST * 2 },
    { key: 'top10_liquid_impact_1x', symbols: TOP10_LIQUID_SYMBOLS, recent: false, cost: PAPER_COST, depth: 1 },
    { key: 'top10_liquid_maker_6bps', symbols: TOP10_LIQUID_SYMBOLS, recent: false, cost: 0.0006, maker: true },
    { key: 'top10_liquid_2026', symbols: TOP10_LIQUID_SYMBOLS, recent: true, cost: PAPER_COST },
  ];

  const out = [];
  const csvRows = [
    'scenario,cost_bps,depth,maker,engine,total_pct,cagr_pct,max_dd_pct,sharpe,sortino,calmar,pf,closed,exposure_pct,loco_usdt,median_week_pct,mean_week_pct,win_weeks_pct,worst_week_pct,dsr_prob,mc_var99_week_pct,mc_p95_dd_pct',
  ];

  // Store daily points for core_2022_2025 & top10_liquid_2022_2025 for rolling 6-month walk-forward OOS windows
  const wfSeries: Record<string, Record<string, { at: number; equity: number }[]>> = {};

  for (const sc of scenarios) {
    const evidence: Outcome[] = [];
    const record = (e: PaperEvent) => { if (e.outcome) evidence.push(e.outcome); };
    const warmup = tracker(sc.symbols, { cost: sc.cost, depth: sc.depth, adaptive: true }, record);
    const base = { cost: sc.cost, depth: sc.depth, evidence, sizingMode: 'v3' } as const;
    const makerChase = sc.maker ? 0.02 : undefined;

    const variants: Record<string, Policy> = {
      v1: { adaptive: true, cost: sc.cost, depth: sc.depth },
      v9: { ...base, v9: V9 },
      v10_bal: { ...base, v10: V10_BALANCED },
      v11_bal_no_range: { ...base, v11: V11_BAL_NO_RANGE },
      v12_cons: { ...base, v12: { ...V12_CONSERVATIVE, makerMaxChasePct: makerChase } },
      v12_bal: { ...base, v12: { ...V12_BALANCED, makerMaxChasePct: makerChase } },
      v12_bal_no_leader: { ...base, v12: { ...V12_BALANCED, enableLeaderFocus: false, makerMaxChasePct: makerChase } },
      v12_bal_no_hrp: { ...base, v12: { ...V12_BALANCED, enableHrpVol: false, makerMaxChasePct: makerChase } },
      v12_act: { ...base, v12: { ...V12_ACTIVE, makerMaxChasePct: makerChase } },
    };

    const dailyLog: Record<string, number[]> = {};
    const dailyPct: Record<string, number[]> = {};
    const trackWf = sc.key === 'core_2022_2025' || sc.key === 'top10_liquid_2022_2025';
    if (trackWf) wfSeries[sc.key] = {};

    const runners = Object.entries(variants).map(([id, policy]) => {
      dailyLog[id] = [];
      dailyPct[id] = [];
      const points: { at: number; equity: number }[] = [];
      let prior = PAPER_BUDGET, gw = 0, gl = 0, slippage = 0, missedMaker = 0;
      const byCoin = new Map<string, number>();

      const t = tracker(sc.symbols, policy, e => {
        if (id === 'v1') record(e);
        slippage += e.slippageUsdt ?? 0;
        if (e.action === 'SKIP' && e.message.includes('Maker')) missedMaker++;
        if (e.action === 'SELL') {
          const pnl = e.tradePnl ?? e.pnl!;
          if (pnl > 0) gw += pnl; else gl += Math.abs(pnl);
          byCoin.set(e.symbol!, (byCoin.get(e.symbol!) ?? 0) + pnl);
        }
      });

      return {
        id,
        points,
        tick(open: Market, close: Market, start: number, intermediate: Market[]) {
          t.tick(open, close, start, intermediate);
          const eq = t.equity();
          points.push({ at: start, equity: eq });
          dailyLog[id].push(Math.log(eq / prior));
          dailyPct[id].push(eq / prior - 1);
          prior = eq;
        },
        report(trialsCount: number) {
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
          const dsr = computeDeflatedSharpe(dailyPct[id], trialsCount);
          const mc = runMonteCarloWeekly(weekly.weeklyReturns, 10_000, 20261227);
          const { weeklyReturns, ...weeklySummary } = weekly;
          // Save compact weekly series for UI histogram only for main core/top10 scenarios
          const compactWeekly = trackWf ? weeklyReturns.map(r => round(r, 2)) : undefined;
          return {
            id, net, total: stats.total, cagr, maxDrawdown: stats.maxDrawdown, sharpe: stats.sharpe,
            sortino: weeklySummary.sortino, calmar: stats.maxDrawdown > 0 ? round(cagr / stats.maxDrawdown) : 0,
            closed: stats.closed, winPct: stats.winPct, profitFactor: gl > 0 ? round(gw / gl, 3) : null,
            costs: stats.costs, slippage: round(slippage), exposure: stats.exposure, locks: stats.locks,
            missedMaker, topCoin, loco, annual, weekly: weeklySummary,
            ...(compactWeekly ? { weeklySeries: compactWeekly } : {}),
            dsr, monteCarlo: mc,
          };
        },
      };
    });

    for (const { open, close, start, warming, intermediate } of history(sc.symbols, sc.recent)) {
      if (warming) { warmup.tick(open, close, start); continue; }
      for (const r of runners) r.tick(open, close, start, intermediate);
    }

    if (trackWf) {
      for (const r of runners) if (r.id !== 'v1') wfSeries[sc.key][r.id] = r.points;
    }

    const activeIds = runners.filter(r => r.id !== 'v1').map(r => r.id);
    const cscv = computeCscvPbo(activeIds.map(id => dailyPct[id]), 8);
    const rangesVsV12Bal = pairedRanges(dailyLog, 'v12_bal');
    const results = runners
      .filter(r => r.id !== 'v1')
      .map(r => {
        const rep = r.report(activeIds.length);
        csvRows.push([
          sc.key, Math.round(sc.cost * 10000), sc.depth ?? '', sc.maker ? '1' : '0', rep.id,
          rep.total, rep.cagr, rep.maxDrawdown, rep.sharpe, rep.sortino, rep.calmar,
          rep.profitFactor ?? '', rep.closed, rep.exposure, rep.loco,
          rep.weekly.medianWeeklyPct, rep.weekly.meanWeeklyPct, rep.weekly.winWeeksPct, rep.weekly.worstWeekPct,
          rep.dsr.deflatedSharpeProb, rep.monteCarlo.var99WeeklyPct, rep.monteCarlo.p95MaxDrawdownPct,
        ].join(','));
        return { ...rep, v12BalMinusEngine95: rangesVsV12Bal[rep.id] };
      });

    out.push({
      scenario: sc.key,
      symbols: sc.symbols,
      costBps: Math.round(sc.cost * 10000),
      depth: sc.depth ?? null,
      maker: !!sc.maker,
      cscv,
      results,
    });
  }

  // Rolling 24m-train / 6m-test OOS walk-forward splits (4 consecutive non-overlapping 6-month OOS windows in 2024-2025)
  const windows = [
    { label: '2024-H1', from: Date.UTC(2024, 0, 1), to: Date.UTC(2024, 6, 1) },
    { label: '2024-H2', from: Date.UTC(2024, 6, 1), to: Date.UTC(2025, 0, 1) },
    { label: '2025-H1', from: Date.UTC(2025, 0, 1), to: Date.UTC(2025, 6, 1) },
    { label: '2025-H2', from: Date.UTC(2025, 6, 1), to: Date.UTC(2026, 0, 1) },
  ];
  const walkForward: Record<string, {
    window: string;
    engines: Record<string, { returnPct: number; maxDdPct: number }>;
  }[]> = {};
  for (const [key, seriesMap] of Object.entries(wfSeries)) {
    walkForward[key] = windows.map(w => {
      const engines: Record<string, { returnPct: number; maxDdPct: number }> = {};
      for (const id of ['v9', 'v10_bal', 'v11_bal_no_range', 'v12_cons', 'v12_bal', 'v12_act']) {
        const pts = (seriesMap[id] ?? []).filter(p => p.at >= w.from && p.at < w.to);
        if (pts.length < 2) { engines[id] = { returnPct: 0, maxDdPct: 0 }; continue; }
        let peak = pts[0].equity, dd = 0;
        for (const p of pts) {
          if (p.equity > peak) peak = p.equity;
          dd = Math.max(dd, (1 - p.equity / peak) * 100);
        }
        engines[id] = {
          returnPct: round((pts[pts.length - 1].equity / pts[0].equity - 1) * 100),
          maxDdPct: round(dd),
        };
      }
      return { window: w.label, engines };
    });
  }

  return { out, csvRows, walkForward };
}

function stepV12Daily(
  account: ReturnType<typeof initialAccount>,
  market: Market,
  now: number,
  evidence: Outcome[],
  cost: number,
  rules: V12Rules,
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
    const floorHit = a.position && v12FloorHit(a.position, a.price, a.selection, account.dailyRoute?.route, rules);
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
  allocate(account, market, evidence, now, undefined, 'v3', undefined, false, TREND_ONLY, true, undefined, depth ?? 1, undefined, undefined, rules);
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
    a.position = {
      cost: buyCost,
      quantity: gross / price,
      entry: price,
      openedAt: now,
      plan,
      entryRegime: a.selection!.regime,
      entryRoute: account.dailyRoute,
    };
    a.cash -= buyCost;
    account.costs += buyCost - gross;
    checkRisk();
  }
}

function evaluateLongHistoryV12() {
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

    const tiers: { id: string; rules: V12Rules }[] = [
      { id: 'v12_cons', rules: V12_CONSERVATIVE },
      { id: 'v12_bal', rules: V12_BALANCED },
      { id: 'v12_act', rules: V12_ACTIVE },
    ];
    const runners = tiers.map(t => {
      const account = initialAccount(s.syms);
      account.systemState = 'PAPER';
      return {
        ...t, account, prev: PAPER_BUDGET,
        returns: [] as number[], points: [] as { at: number; equity: number }[],
        invSum: 0, wins: 0, gw: 0, gl: 0,
      };
    });

    for (const { open, close, start } of replayRange(s.from, s.to, s.syms, s.fn)) {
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
        stepV12Daily(r.account, open, start, evidence, s.cost, r.rules, true, onSell, s.depth);
        stepV12Daily(r.account, close, start + day - 1, evidence, s.cost, r.rules, false, onSell, s.depth);
        const { equity, cash } = totals(r.account, s.cost);
        r.returns.push(equity / r.prev - 1);
        r.points.push({ at: start, equity });
        r.invSum += 1 - cash / equity;
        r.prev = equity;
      }
    }

    const cscv = computeCscvPbo(runners.map(r => r.returns), 8);
    const results = runners.map(r => {
      const avg = r.returns.reduce((a, b) => a + b, 0) / r.returns.length;
      const sd = Math.sqrt(r.returns.reduce((a, b) => a + (b - avg) ** 2, 0) / Math.max(1, r.returns.length - 1));
      const cagr = round((Math.pow(r.prev / PAPER_BUDGET, 1 / years) - 1) * 100);
      const weekly = computeWeeklyStats(r.points);
      const dsr = computeDeflatedSharpe(r.returns, runners.length);
      const mc = runMonteCarloWeekly(weekly.weeklyReturns, 10_000, 20261227);
      const { weeklyReturns: _wr, ...weeklySummary } = weekly;
      void _wr;
      return {
        id: r.id, total: round((r.prev / PAPER_BUDGET - 1) * 100), cagr,
        maxDrawdown: round(r.account.maxDrawdownPct),
        sharpe: sd > 0 ? round((avg / sd) * Math.sqrt(365.25)) : 0,
        sortino: weeklySummary.sortino,
        calmar: r.account.maxDrawdownPct > 0 ? round(cagr / r.account.maxDrawdownPct) : 0,
        closed: r.account.closed,
        winPct: r.account.closed ? round((100 * r.wins) / r.account.closed) : 0,
        profitFactor: r.gl > 0 ? round(r.gw / r.gl, 3) : null,
        exposure: round((r.invSum / r.returns.length) * 100),
        weekly: weeklySummary, dsr, monteCarlo: mc,
      };
    });
    out.push({ scenario: s.key, years: round(years, 2), costBps: Math.round(s.cost * 10000), depth: s.depth ?? null, cscv, results });
  }
  return out;
}

const { out: baskets4h, csvRows, walkForward } = evaluate4hV12();
const longHistory = evaluateLongHistoryV12();

mkdirSync('reports/v12', { recursive: true });
writeFileSync(
  join('reports/v12', 'v12-results.json'),
  JSON.stringify({ generatedAt: new Date().toISOString(), baskets4h, walkForward, longHistory }, null, 2) + '\n',
);
writeFileSync(join('reports/v12', 'v12-comparison.csv'), csvRows.join('\n') + '\n');

console.log('=== V12 HYBRID CHAMPION 4H (CORE + TOP-10 LIQUID + MAKER VS TAKER) ===');
for (const b of baskets4h) {
  console.log(`\n[${b.scenario}] (${b.costBps}bps${b.depth ? ' depth=' + b.depth : ''}${b.maker ? ' MAKER' : ''} | PBO=${b.cscv.pbo})`);
  for (const r of b.results) {
    console.log(
      `  ${r.id.padEnd(18)} tot=${String(r.total + '%').padStart(8)} CAGR=${String(r.cagr + '%').padStart(7)} DD=${String(r.maxDrawdown + '%').padStart(7)} Sh=${String(r.sharpe).padStart(5)} So=${String(r.sortino).padStart(5)} PF=${String(r.profitFactor ?? '-').padStart(6)} exp=${String(r.exposure + '%').padStart(6)} wkMean=${String(r.weekly.meanWeeklyPct + '%').padStart(7)} winWk=${String(r.weekly.winWeeksPct + '%').padStart(6)} LOCO=${r.loco}`,
    );
  }
}

console.log('\n=== V12 ROLLING WALK-FORWARD OOS (6-MONTH WINDOWS 2024-2025) ===');
for (const [key, wins] of Object.entries(walkForward)) {
  console.log(`\n[${key}]`);
  for (const w of wins) {
    const line = Object.entries(w.engines).map(([id, m]) => `${id}:${m.returnPct}%(DD${m.maxDdPct}%)`).join(' | ');
    console.log(`  ${w.window}: ${line}`);
  }
}

console.log('\n=== V12 HYBRID LONG HISTORY (8.17 - 14.65y) ===');
for (const l of longHistory) {
  console.log(`\n[${l.scenario}] (${l.years}y | PBO=${l.cscv.pbo})`);
  for (const r of l.results) {
    console.log(
      `  ${r.id.padEnd(12)} tot=${String(r.total + '%').padStart(9)} CAGR=${String(r.cagr + '%').padStart(7)} DD=${String(r.maxDrawdown + '%').padStart(7)} Sh=${String(r.sharpe).padStart(5)} Cal=${String(r.calmar).padStart(5)} PF=${String(r.profitFactor ?? '-').padStart(6)} wkMean=${String(r.weekly.meanWeeklyPct + '%').padStart(7)} VaR99=${r.monteCarlo.var99WeeklyPct}%`,
    );
  }
}
