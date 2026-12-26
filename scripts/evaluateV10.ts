import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PAPER_BUDGET, PAPER_COST, PAPER_DAY_MS as day, PAPER_SIZE, PAPER_STOP,
  PAPER_SYMBOLS, REPLAY_SYMBOLS, V6_REPLAY_SYMBOLS, V7_REPLAY_SYMBOLS,
  V8_REPLAY_SYMBOLS, V9_REPLAY_SYMBOLS,
  type Outcome, type PaperAccount, type PaperAsset, type PaperEvent, type PaperSymbol,
} from '../shared/paperAccount';
import {
  DEFAULT_DAILY_LOSS_CAP_PCT, DEFAULT_WEEKLY_LOSS_CAP_PCT, getUtcDayKey, getUtcWeekKey,
} from '../shared/lossCapCircuitBreaker';
import type { Bar } from '../shared/spotReplay';
import { DAILY_ENTRY_BUDGET, evidenceFor, correlated } from '../server/paper/allocation';
import { executionPrice, type SimulatedDepth } from '../server/paper/executionImpact';
import { chooseRoute } from '../server/paper/v6';
import { failedTrend } from '../server/paper/v7';
import { participationWeight, profitFloorHit, TREND_ONLY, V8 } from '../server/paper/v8';
import { adaptiveFloorHit, assessOpportunity, FIXED_FLOOR, sizeOpportunities, turnover, V9 } from '../server/paper/v9';
import { sizeV10Opportunities, V10, v10FloorHit, type V10Rules } from '../server/paper/v10';
import { selectStrategy } from '../server/paper/selector';
import { initialAccount, totals } from '../server/paper/portfolio';
import { trainingWindow } from '../server/paper/allocation';
import { end } from './paperHistory';
import { endExclusive } from './validationData';
import { readV5Data } from './v5Data';
import { replayRange } from './paperHistory';
import type { Market } from '../server/paper/market';

const round = (n: number, d = 2) => Number(n.toFixed(d));

type EngineKind =
  | 'v8'
  | 'v9'
  | 'v9_fixed'
  | 'v10'
  | 'v10_no_adaptive_cap'
  | 'v10_no_liq_gate'
  | 'v10_adaptive_floor';

interface EngineConfig {
  id: EngineKind;
  label: string;
  cost: number;
  depth?: SimulatedDepth;
  v10?: V10Rules;
}

function getConfigs(cost: number, depth?: SimulatedDepth): EngineConfig[] {
  return [
    { id: 'v8', label: 'V8', cost, depth },
    { id: 'v9', label: 'V9', cost, depth },
    { id: 'v9_fixed', label: 'V9 (حماية الثلث)', cost, depth },
    { id: 'v10', label: 'V10', cost, depth, v10: V10 },
    { id: 'v10_no_adaptive_cap', label: 'V10 دون adaptiveCap', cost, depth, v10: { ...V10, adaptiveCap: false } },
    { id: 'v10_no_liq_gate', label: 'V10 دون liquidityGate', cost, depth, v10: { ...V10, liquidityGate: false } },
    { id: 'v10_adaptive_floor', label: 'V10 بحماية متكيّفة', cost, depth, v10: { ...V10, fixedFloor: false } },
  ];
}

function v3Score(outcomes: Outcome[], plan: Outcome['plan'], regime: Outcome['regime'], at: number, volumeRatio: number) {
  const { from, until } = trainingWindow(at);
  const eligible = outcomes.filter(o => o.at >= from && o.at < until && o.plan === plan && o.regime === regime);
  const sum = eligible.reduce((s, o) => s + Math.max(-0.2, Math.min(0.2, o.net)), 0);
  const adjustedMean = sum / (eligible.length + 12);
  const activity = Math.max(-1, Math.min(1, Math.log2(volumeRatio)));
  const quality = 0.75 + 0.15 * Math.tanh(adjustedMean / 0.04) + 0.10 * activity;
  return { eligible, adjustedMean, quality };
}

// Pure daily Open + Close replay reusing exact V8 / V9 / V10 rules without touching V1-V9 files.
function stepEngineDaily(
  account: PaperAccount,
  market: Market,
  now: number,
  evidence: Outcome[],
  cfg: EngineConfig,
  isOpenTick: boolean,
  onSell: (pnl: number) => void,
) {
  const rate = cfg.cost;
  const utcDay = getUtcDayKey(now);
  const utcWeek = getUtcWeekKey(now);
  const prevEq = totals(account, rate).equity;
  if (utcDay !== account.day) {
    account.dailyRoute = undefined;
    account.day = utcDay;
    account.dayBase = prevEq;
    account.dailyLock = false;
  }
  if (utcWeek !== account.week) {
    account.week = utcWeek;
    account.weekBase = prevEq;
    account.weeklyLock = false;
  }

  const checkRisk = () => {
    const { equity } = totals(account, rate);
    if (!Number.isFinite(equity) || equity <= 0) throw Error('Invalid equity');
    account.peak = Math.max(account.peak, equity);
    account.maxDrawdownPct = Math.max(account.maxDrawdownPct, (1 - equity / account.peak) * 100);
    if (!account.dailyLock && equity <= account.dayBase * (1 - DEFAULT_DAILY_LOSS_CAP_PCT / 100)) account.dailyLock = true;
    if (!account.weeklyLock && equity <= account.weekBase * (1 - DEFAULT_WEEKLY_LOSS_CAP_PCT / 100)) account.weeklyLock = true;
  };

  const closePos = (a: PaperAsset, liquidity?: number) => {
    const pos = a.position!;
    const quote = a.price!;
    const price = executionPrice('SELL', quote, quote * pos.quantity, liquidity);
    const gross = price * pos.quantity;
    const fee = gross * rate;
    const pnl = gross - fee - pos.cost;
    a.cash += gross - fee;
    account.costs += fee;
    account.realized += pnl;
    a.position = null;
    a.lastExitDay = account.day;
    account.closed++;
    onSell(pnl);
  };

  for (const a of account.assets) {
    const sample = market[a.symbol]!;
    const history = sample.bars!;
    a.price = sample.price;
    a.priceAt = sample.at;
    a.selection = selectStrategy(history, a.position, now);
    if (a.position && a.selection.signal === 'HOLD' && failedTrend(a.position, history)) {
      a.selection = { ...a.selection, signal: 'EXIT', reason: '2 closes below EMA20' };
    }
    a.signal = a.selection.signal;
    const liquidity = cfg.depth === undefined ? undefined : turnover(history) * cfg.depth;
    if (a.position && a.price <= a.position.entry * (1 - PAPER_STOP)) {
      closePos(a, liquidity);
      a.signal = 'EXIT';
    } else if (a.signal === 'EXIT') {
      closePos(a, liquidity);
    } else if (a.position) {
      const hit = cfg.id === 'v8'
        ? profitFloorHit(a.position, a.price)
        : cfg.id === 'v9'
        ? adaptiveFloorHit(a.position, a.price, a.selection, V9)
        : cfg.id === 'v9_fixed'
        ? adaptiveFloorHit(a.position, a.price, a.selection, FIXED_FLOOR)
        : v10FloorHit(a.position, a.price, a.selection, cfg.v10!);
      if (hit) {
        closePos(a, liquidity);
        a.signal = 'EXIT';
      }
    }
  }
  account.lastPoll = now;
  account.lastComplete = now;
  checkRisk();
  if (!isOpenTick) return;

  account.decisionDay = utcDay;
  account.dailyRoute = chooseRoute(account, market, { routing: 'switch', timing: false });
  const vote = account.dailyRoute;
  const all = account.assets;

  for (const asset of all) {
    asset.allocation = undefined;
    if (asset.position || asset.signal !== 'BUY') continue;
    const bars = market[asset.symbol]!.bars!;
    const { strategy, regime, atrPct } = asset.selection!;
    if (strategy === 'cash') continue;
    const { count, mean } = evidenceFor(evidence, strategy, regime, now);
    const result = { day: account.day, count, mean, fraction: 0, correlated: false, volumeRatio: null as number | null };
    if (vote.route === 'defense') { asset.allocation = { ...result, rejection: 'defense' }; continue; }
    const volumes = bars.slice(-21).map(b => b.volume ?? 0);
    const lastVol = volumes.pop()!;
    if (!lastVol || volumes.some(v => !v)) { asset.allocation = { ...result, rejection: 'volume' }; continue; }
    volumes.sort((a, b) => a - b);
    result.volumeRatio = lastVol / ((volumes[9] + volumes[10]) / 2);
    if (asset.lastExitDay && now - Date.parse(asset.lastExitDay) < 3 * day) {
      asset.allocation = { ...result, rejection: 'cooldown' }; continue;
    }
    if (vote.route !== 'v1' && result.volumeRatio < (strategy === 'breakout' ? 1 : 0.5)) {
      asset.allocation = { ...result, rejection: 'volume' }; continue;
    }
    if (asset.cash * PAPER_SIZE > lastVol * bars.at(-1)!.close * 0.001) {
      asset.allocation = { ...result, rejection: 'liquidity' }; continue;
    }
    const volatility = Math.min(1, 4 / Math.max(atrPct, 0.01));
    const { eligible, adjustedMean, quality } = v3Score(evidence, strategy, regime, now, result.volumeRatio);
    let q = quality;
    if (vote.route === 'v1') {
      const w = participationWeight(vote);
      q = quality + w * (1 - quality);
    }
    const alloc = { ...result, adjustedMean, quality: q, fraction: PAPER_SIZE * q * volatility };
    if (strategy === 'trend') {
      const last = bars.at(-1)!;
      const ema = bars.slice(-26).map(b => b.close);
      // Use exact V7 trend filter from selectStrategy/refineEntry via fast check:
      const prevClose = bars.at(-2)!.close;
      // Compute EMA20 over all 100 bars for exact parity:
      const k = 2 / 21;
      let e = bars[0].close;
      const emaSeries = [e];
      for (let i = 1; i < bars.length; i++) { e = bars[i].close * k + e * (1 - k); emaSeries.push(e); }
      void ema;
      if (
        last.close <= prevClose ||
        emaSeries.at(-1)! <= emaSeries.at(-6)! ||
        last.close > emaSeries.at(-1)! + 2 * last.close * atrPct / 100
      ) {
        asset.allocation = { ...alloc, rejection: 'weakTrend', fraction: 0 };
        continue;
      }
    }
    if (cfg.id !== 'v8' && alloc.fraction > 0) {
      assessOpportunity(alloc, asset.selection!, bars, eligible, V9);
    }
    asset.allocation = alloc;
  }

  const peers = all.filter(a => a.position || a.allocation?.fraction);
  for (const a of peers) {
    if (!a.allocation?.fraction) continue;
    if (peers.some(b => a !== b && correlated(market[a.symbol]!.bars!, market[b.symbol]!.bars!))) {
      a.allocation.correlated = true;
      a.allocation.fraction *= 0.5;
    }
  }

  const equity = all.reduce((sum, a) => sum + a.cash + (a.position ? a.position.quantity * a.price! : 0), 0);
  const depth = cfg.depth ?? 1;
  const room = cfg.id === 'v8'
    ? Infinity
    : cfg.v10
    ? sizeV10Opportunities(account, market, equity, cfg.v10, depth)
    : sizeOpportunities(account, market, equity, cfg.id === 'v9' ? V9 : FIXED_FLOOR, depth);
  const requested = all.reduce((sum, a) => sum + a.cash * (a.allocation?.fraction ?? 0), 0);
  const scale = requested > 0 ? Math.min(1, Math.min(room, DAILY_ENTRY_BUDGET * equity) / requested) : 1;
  for (const a of all) {
    if (!a.allocation?.fraction) continue;
    a.allocation.fraction *= scale;
  }

  for (const a of all) {
    if (a.position || a.signal !== 'BUY') continue;
    if (a.lastExitDay === utcDay || account.dailyLock || account.weeklyLock) continue;
    const sizing = a.allocation;
    if (!sizing || sizing.rejection || sizing.fraction <= 0) continue;
    const cost = a.cash * sizing.fraction;
    const gross = cost / (1 + rate);
    const quote = a.price!;
    const price = executionPrice('BUY', quote, gross, cfg.depth === undefined ? undefined : turnover(market[a.symbol]!.bars) * cfg.depth);
    const quantity = gross / price;
    const plan = a.selection!.strategy as Exclude<NonNullable<typeof a.selection>['strategy'], 'cash'>;
    a.position = { cost, quantity, entry: price, openedAt: now, plan, entryRegime: a.selection!.regime, entryRoute: vote };
    a.cash -= cost;
    account.costs += cost - gross;
    checkRisk();
  }
}

function stepV1Warmup(account: PaperAccount, market: Market, now: number, cost: number, record: (o: Outcome) => void, isOpen: boolean, depth?: SimulatedDepth) {
  const utcDay = getUtcDayKey(now);
  if (utcDay !== account.day) { account.day = utcDay; account.dailyLock = false; }
  for (const a of account.assets) {
    const sample = market[a.symbol]!;
    a.price = sample.price;
    a.priceAt = sample.at;
    a.selection = selectStrategy(sample.bars!, a.position, now);
    a.signal = a.selection.signal;
    const liq = depth === undefined ? undefined : turnover(sample.bars!) * depth;
    if (a.position && (a.price <= a.position.entry * (1 - PAPER_STOP) || a.signal === 'EXIT')) {
      const pos = a.position;
      const price = executionPrice('SELL', a.price, a.price * pos.quantity, liq);
      const gross = price * pos.quantity;
      const fee = gross * cost;
      const pnl = gross - fee - pos.cost;
      a.cash += gross - fee;
      a.position = null;
      a.lastExitDay = utcDay;
      if (pos.entryRegime && pos.plan) record({ at: now, plan: pos.plan, regime: pos.entryRegime, net: pnl / pos.cost });
    }
  }
  if (!isOpen) return;
  for (const a of account.assets) {
    if (a.position || a.signal !== 'BUY' || a.lastExitDay === utcDay) continue;
    const plan = a.selection?.strategy;
    if (!plan || plan === 'cash') continue;
    const costUsdt = a.cash * PAPER_SIZE;
    const gross = costUsdt / (1 + cost);
    const liq = depth === undefined ? undefined : turnover(market[a.symbol]!.bars) * depth;
    const price = executionPrice('BUY', a.price!, gross, liq);
    a.position = { cost: costUsdt, quantity: gross / price, entry: price, openedAt: now, plan, entryRegime: a.selection!.regime };
    a.cash -= costUsdt;
  }
}

interface RowSummary {
  id: EngineKind;
  label: string;
  totalPct: number;
  cagrPct: number;
  maxDrawdownPct: number;
  sharpe: number;
  closed: number;
  winPct: number;
  profitFactor: number | null;
  costs: number;
  exposurePct: number;
}

function runDailyBasket(
  scenario: string,
  symbols: readonly PaperSymbol[],
  barsGen: () => Generator<{ open: Market; close: Market; start: number; warming: boolean }>,
  years: number,
  cost: number,
  depth?: SimulatedDepth,
) {
  const evidence: Outcome[] = [];
  const warm = initialAccount(symbols);
  warm.systemState = 'PAPER';
  const configs = getConfigs(cost, depth);
  const runners = configs.map(cfg => {
    const account = initialAccount(symbols);
    account.systemState = 'PAPER';
    return { cfg, account, prev: PAPER_BUDGET, returns: [] as number[], invSum: 0, wins: 0, gw: 0, gl: 0 };
  });

  for (const { open, close, start, warming } of barsGen()) {
    if (warming) {
      stepV1Warmup(warm, open, start, cost, o => evidence.push(o), true, depth);
      stepV1Warmup(warm, close, start + day - 1, cost, o => evidence.push(o), false, depth);
      continue;
    }
    stepV1Warmup(warm, open, start, cost, o => evidence.push(o), true, depth);
    stepV1Warmup(warm, close, start + day - 1, cost, o => evidence.push(o), false, depth);
    for (const r of runners) {
      const onSell = (pnl: number) => {
        if (pnl > 0) { r.wins++; r.gw += pnl; }
        else r.gl += Math.abs(pnl);
      };
      stepEngineDaily(r.account, open, start, evidence, r.cfg, true, onSell);
      stepEngineDaily(r.account, close, start + day - 1, evidence, r.cfg, false, onSell);
      const { equity, cash } = totals(r.account, cost);
      r.returns.push(equity / r.prev - 1);
      r.invSum += 1 - cash / equity;
      r.prev = equity;
    }
  }

  const results: RowSummary[] = runners.map(r => {
    const avg = r.returns.reduce((s, v) => s + v, 0) / r.returns.length;
    const sd = Math.sqrt(r.returns.reduce((s, v) => s + (v - avg) ** 2, 0) / Math.max(1, r.returns.length - 1));
    const cagr = (Math.pow(r.prev / PAPER_BUDGET, 1 / years) - 1) * 100;
    return {
      id: r.cfg.id,
      label: r.cfg.label,
      totalPct: round((r.prev / PAPER_BUDGET - 1) * 100),
      cagrPct: round(cagr),
      maxDrawdownPct: round(r.account.maxDrawdownPct),
      sharpe: sd > 0 ? round((avg / sd) * Math.sqrt(365.25)) : 0,
      closed: r.account.closed,
      winPct: r.account.closed ? round((100 * r.wins) / r.account.closed) : 0,
      profitFactor: r.gl > 0 ? round(r.gw / r.gl, 3) : null,
      costs: round(r.account.costs),
      exposurePct: round((r.invSum / r.returns.length) * 100),
    };
  });
  return { scenario, symbols, years: round(years, 2), costBps: Math.round(cost * 10000), depth: depth ?? null, results };
}

function main() {
  void TREND_ONLY;
  const replay = readV5Data(true, true, true, true);
  const longData = JSON.parse(readFileSync('data/long-history-10y.json', 'utf8')) as { series: Record<string, Bar[]> };
  const getLong = (prefix: string) => (s: PaperSymbol) => longData.series[`${prefix}:${s}`];
  const getCbXrp = (s: PaperSymbol) => (s === 'XRPUSDT' ? longData.series['bitstamp:XRPUSDT'] : longData.series[`coinbase:${s}`]);
  const getBinance = (s: PaperSymbol) => JSON.parse(readFileSync(`data/${s}.json`, 'utf8')) as Bar[];

  const sixBaskets = [
    { key: 'core', symbols: PAPER_SYMBOLS },
    { key: 'alternate', symbols: REPLAY_SYMBOLS },
    { key: 'third', symbols: V6_REPLAY_SYMBOLS },
    { key: 'fourth', symbols: V7_REPLAY_SYMBOLS },
    { key: 'fifth', symbols: V8_REPLAY_SYMBOLS },
    { key: 'sixth', symbols: V9_REPLAY_SYMBOLS },
  ];

  const outputs = [];
  // 1) Official 6 Binance baskets (2022-2025) + core stress tests (30bps, 50bps, slippage 1x & 0.01x)
  for (const b of sixBaskets) {
    outputs.push(runDailyBasket(`${b.key}_2022_2025`, b.symbols, () => replay(b.symbols, false), 4, PAPER_COST));
  }
  outputs.push(runDailyBasket('core_cost30', PAPER_SYMBOLS, () => replay(PAPER_SYMBOLS, false), 4, PAPER_COST * 2));
  outputs.push(runDailyBasket('core_cost50', PAPER_SYMBOLS, () => replay(PAPER_SYMBOLS, false), 4, 0.005));
  outputs.push(runDailyBasket('core_slippage_1x', PAPER_SYMBOLS, () => replay(PAPER_SYMBOLS, false), 4, PAPER_COST, 1));
  outputs.push(runDailyBasket('core_slippage_1pct', PAPER_SYMBOLS, () => replay(PAPER_SYMBOLS, false), 4, PAPER_COST, 0.01));

  // 2) Long-history 8.17 to 14.65 years (15/30/50 bps + slippage)
  const end2026 = Date.UTC(2026, 11, 26);
  const longSpecs = [
    { key: 'bitstamp_btc_14_6y_15bps', syms: ['BTCUSDT'] as PaperSymbol[], fn: getLong('bitstamp'), from: Date.UTC(2012, 4, 1), to: end2026, cost: PAPER_COST },
    { key: 'bitstamp_btc_14_6y_30bps', syms: ['BTCUSDT'] as PaperSymbol[], fn: getLong('bitstamp'), from: Date.UTC(2012, 4, 1), to: end2026, cost: 0.003 },
    { key: 'bitstamp_btc_14_6y_50bps', syms: ['BTCUSDT'] as PaperSymbol[], fn: getLong('bitstamp'), from: Date.UTC(2012, 4, 1), to: end2026, cost: 0.005 },
    { key: 'coinbase_trio_10y_15bps', syms: ['BTCUSDT', 'ETHUSDT', 'LTCUSDT'] as PaperSymbol[], fn: getLong('coinbase'), from: Date.UTC(2016, 11, 1), to: end2026, cost: PAPER_COST },
    { key: 'coinbase_trio_10y_30bps', syms: ['BTCUSDT', 'ETHUSDT', 'LTCUSDT'] as PaperSymbol[], fn: getLong('coinbase'), from: Date.UTC(2016, 11, 1), to: end2026, cost: 0.003 },
    { key: 'coinbase_trio_10y_50bps', syms: ['BTCUSDT', 'ETHUSDT', 'LTCUSDT'] as PaperSymbol[], fn: getLong('coinbase'), from: Date.UTC(2016, 11, 1), to: end2026, cost: 0.005 },
    { key: 'coinbase_trio_10y_slippage', syms: ['BTCUSDT', 'ETHUSDT', 'LTCUSDT'] as PaperSymbol[], fn: getLong('coinbase'), from: Date.UTC(2016, 11, 1), to: end2026, cost: PAPER_COST, depth: 1 as SimulatedDepth },
    { key: 'cb_bs_xrp_9_7y_15bps', syms: ['BTCUSDT', 'ETHUSDT', 'LTCUSDT', 'XRPUSDT'] as PaperSymbol[], fn: getCbXrp, from: Date.UTC(2017, 3, 15), to: end2026, cost: PAPER_COST },
    { key: 'binance_6coin_8_2y_15bps', syms: ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'LTCUSDT', 'ADAUSDT', 'XRPUSDT'] as PaperSymbol[], fn: getBinance, from: Date.UTC(2018, 7, 15), to: Date.UTC(2026, 9, 16), cost: PAPER_COST },
  ];
  for (const s of longSpecs) {
    const years = (s.to - s.from) / (365.25 * day);
    outputs.push(
      runDailyBasket(
        s.key,
        s.syms,
        function* () {
          for (const row of replayRange(s.from, s.to, s.syms, s.fn)) {
            yield { ...row, warming: false };
          }
        },
        years,
        s.cost,
        s.depth,
      ),
    );
  }

  void end;
  void endExclusive;
  const outDir = 'reports/v10';
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'v10-results.json'), JSON.stringify({ generatedAt: new Date().toISOString(), outputs }, null, 2) + '\n');

  const csvLines = [
    'scenario,years,cost_bps,depth,engine,total_return_pct,cagr_pct,max_drawdown_pct,sharpe,closed,win_pct,profit_factor,costs_usdt,exposure_pct',
    ...outputs.flatMap(o =>
      o.results.map(r =>
        [o.scenario, o.years, o.costBps, o.depth ?? '', r.id, r.totalPct, r.cagrPct, r.maxDrawdownPct, r.sharpe, r.closed, r.winPct, r.profitFactor ?? '', r.costs, r.exposurePct].join(','),
      ),
    ),
  ];
  writeFileSync(join(outDir, 'v10-comparison.csv'), csvLines.join('\r\n') + '\r\n');

  for (const o of outputs) {
    console.log(`\n=== ${o.scenario} (${o.years}y | ${o.costBps}bps${o.depth ? ' | depth=' + o.depth : ''}) ===`);
    for (const r of o.results) {
      console.log(
        `${r.id.padEnd(20)} tot=${String(r.totalPct + '%').padStart(8)} DD=${String(r.maxDrawdownPct + '%').padStart(7)} Sh=${String(r.sharpe).padStart(5)} PF=${String(r.profitFactor ?? '-').padStart(6)} cl=${String(r.closed).padStart(3)} exp=${r.exposurePct}%`,
      );
    }
  }
}

main();
