import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PAPER_BUDGET, PAPER_COST, PAPER_DAY_MS as day, PAPER_SIZE, PAPER_STOP,
  type Outcome, type PaperAccount, type PaperAsset, type PaperEvent, type PaperSymbol,
} from '../shared/paperAccount';
import {
  DEFAULT_DAILY_LOSS_CAP_PCT, DEFAULT_WEEKLY_LOSS_CAP_PCT, getUtcDayKey, getUtcWeekKey,
} from '../shared/lossCapCircuitBreaker';
import { wantsPosition, type Bar } from '../shared/spotReplay';
import { allocate, type SizingMode } from '../server/paper/allocation';
import { executionPrice, type SimulatedDepth } from '../server/paper/executionImpact';
import { chooseRoute } from '../server/paper/v6';
import { failedTrend, type V7Rules } from '../server/paper/v7';
import { profitFloorHit, TREND_ONLY, V8, type V8Rules } from '../server/paper/v8';
import { adaptiveFloorHit, FIXED_FLOOR, turnover, V9, type V9Rules } from '../server/paper/v9';
import { selectStrategy } from '../server/paper/selector';
import { initialAccount, totals } from '../server/paper/portfolio';
import type { Market } from '../server/paper/market';
import { replayRange } from './paperHistory';

interface LongSeriesFile {
  fetchedAt: string;
  endExclusiveUtc: string;
  notes: string;
  series: Record<string, Bar[]>;
}

interface DailyPolicy {
  id: string;
  label: string;
  cost: number;
  adaptive?: boolean;
  evidence?: Outcome[];
  sizingMode?: SizingMode;
  routeV6?: boolean;
  v7Rules?: V7Rules;
  v8?: V8Rules;
  v9?: V9Rules;
  depth?: SimulatedDepth;
}

const round = (n: number, d = 2) => Number(n.toFixed(d));

function stepDaily(
  account: PaperAccount,
  market: Market,
  now: number,
  log: (e: PaperEvent) => void,
  policy: DailyPolicy,
  isOpenTick: boolean,
) {
  const rate = policy.cost;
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

  const filters = policy.v9 || policy.v8 ? TREND_ONLY : policy.v7Rules;
  const closePosition = (a: PaperAsset, reason: string, liquidity?: number) => {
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
    log({
      at: now, action: 'SELL', symbol: a.symbol, price, quantity: pos.quantity,
      costUsdt: fee, pnl, tradePnl: pnl, plan: pos.plan, message: reason,
      outcome: pos.entryRegime && pos.plan ? { at: now, plan: pos.plan, regime: pos.entryRegime, net: pnl / pos.cost } : undefined,
    });
  };

  const checkRisk = () => {
    const { equity } = totals(account, rate);
    if (!Number.isFinite(equity) || equity <= 0) throw Error('Invalid equity');
    account.peak = Math.max(account.peak, equity);
    account.maxDrawdownPct = Math.max(account.maxDrawdownPct, (1 - equity / account.peak) * 100);
    if (!account.dailyLock && equity <= account.dayBase * (1 - DEFAULT_DAILY_LOSS_CAP_PCT / 100)) account.dailyLock = true;
    if (!account.weeklyLock && equity <= account.weekBase * (1 - DEFAULT_WEEKLY_LOSS_CAP_PCT / 100)) account.weeklyLock = true;
  };

  for (const a of account.assets) {
    const sample = market[a.symbol]!;
    const history = sample.bars!;
    a.price = sample.price;
    a.priceAt = sample.at;
    a.signal = null;
    a.selection = undefined;
    if (policy.adaptive || policy.evidence) {
      a.selection = selectStrategy(history, a.position, now);
      if (filters?.trend && a.position && a.selection.signal === 'HOLD' && failedTrend(a.position, history)) {
        a.selection = { ...a.selection, signal: 'EXIT', reason: '2 closes below EMA20 below entry' };
      }
      a.signal = a.selection.signal;
    } else {
      const hold = wantsPosition(history, 'limited', !!a.position);
      a.signal = a.position ? (hold ? 'HOLD' : 'EXIT') : (hold ? 'BUY' : 'WAIT');
    }
    const liquidity = policy.depth === undefined ? undefined : turnover(history) * policy.depth;
    if (a.position && a.price <= a.position.entry * (1 - PAPER_STOP)) {
      closePosition(a, 'stop_loss_5pct', liquidity);
      a.signal = 'EXIT';
    } else if (a.signal === 'EXIT') {
      closePosition(a, a.selection?.reason ?? 'breakout_exit', liquidity);
    } else if (
      a.position && (
        (policy.v8?.protect && profitFloorHit(a.position, a.price)) ||
        (policy.v9 && adaptiveFloorHit(a.position, a.price, a.selection, policy.v9))
      )
    ) {
      closePosition(a, 'profit_floor', liquidity);
      a.signal = 'EXIT';
    }
  }
  account.lastPoll = now;
  account.lastComplete = now;
  checkRisk();

  if (!isOpenTick) return;
  account.decisionDay = utcDay;
  if (policy.routeV6) account.dailyRoute = chooseRoute(account, market, { routing: 'switch', timing: false });
  if (policy.evidence) {
    allocate(
      account, market, policy.evidence, now, undefined, policy.sizingMode ?? 'v2',
      undefined, false, filters, policy.v9 ? true : policy.v8?.blend, policy.v9, policy.depth,
    );
  }
  for (const a of account.assets) {
    if (a.position || a.signal !== 'BUY') continue;
    if (a.lastExitDay === utcDay || account.dailyLock || account.weeklyLock) continue;
    const sizing = policy.evidence ? a.allocation : undefined;
    if (sizing?.rejection) continue;
    const plan = a.selection?.strategy;
    if (plan === 'cash') continue;
    const fraction = sizing?.fraction ?? PAPER_SIZE;
    if (fraction <= 0) continue;
    const cost = a.cash * fraction;
    const gross = cost / (1 + rate);
    const quote = a.price!;
    const liquidity = policy.depth === undefined ? undefined : turnover(market[a.symbol]!.bars) * policy.depth;
    const price = executionPrice('BUY', quote, gross, liquidity);
    const quantity = gross / price;
    a.position = { cost, quantity, entry: price, openedAt: now, plan, entryRegime: a.selection?.regime, entryRoute: account.dailyRoute };
    a.cash -= cost;
    account.costs += cost - gross;
    log({
      at: now, action: 'BUY', symbol: a.symbol, price, quantity,
      costUsdt: cost - gross, plan, allocation: sizing, message: 'entry',
    });
    checkRisk();
  }
}

interface SimSummary {
  id: string;
  label: string;
  net: number;
  totalPct: number;
  cagrPct: number;
  maxDrawdownPct: number;
  sharpe: number;
  calmar: number;
  closed: number;
  open: number;
  winPct: number;
  profitFactor: number | null;
  costs: number;
  exposurePct: number;
  annual: Record<string, number>;
}

function runBuyAndHold(
  symbols: PaperSymbol[],
  barsFor: (s: PaperSymbol) => Bar[],
  beginMs: number,
  endMs: number,
  cost: number,
): SimSummary {
  const sleeve = PAPER_BUDGET / symbols.length;
  const holdings: { qty: number; cash: number }[] = [];
  let initialized = false;
  let peak = PAPER_BUDGET, maxDd = 0, prev = PAPER_BUDGET, priorYear = PAPER_BUDGET;
  let costs = 0;
  const returns: number[] = [];
  const annual: Record<string, number> = {};

  for (const { open, close, start } of replayRange(beginMs, endMs, symbols, barsFor)) {
    if (!initialized) {
      for (const s of symbols) {
        const fee = sleeve * cost / (1 + cost);
        costs += fee;
        holdings.push({ qty: (sleeve - fee) / open[s]!.price, cash: 0 });
      }
      initialized = true;
    }
    const valAt = (m: Market) => holdings.reduce((sum, h, i) => sum + h.cash + h.qty * m[symbols[i]]!.price, 0);
    for (const m of [open, close]) {
      const eq = valAt(m);
      peak = Math.max(peak, eq);
      maxDd = Math.max(maxDd, (1 - eq / peak) * 100);
    }
    const eq = valAt(close);
    returns.push(eq / prev - 1);
    prev = eq;
    const next = new Date(start + day);
    if (next.getUTCDate() === 1 && next.getUTCMonth() === 0) {
      annual[String(next.getUTCFullYear() - 1)] = round((eq / priorYear - 1) * 100);
      priorYear = eq;
    } else if (start + day === endMs) {
      annual[String(new Date(start).getUTCFullYear())] = round((eq / priorYear - 1) * 100);
    }
  }
  const years = (endMs - beginMs) / (365.25 * day);
  const avg = returns.reduce((s, r) => s + r, 0) / returns.length;
  const sd = Math.sqrt(returns.reduce((s, r) => s + (r - avg) ** 2, 0) / Math.max(1, returns.length - 1));
  const cagrPct = (Math.pow(prev / PAPER_BUDGET, 1 / years) - 1) * 100;
  return {
    id: 'bh100', label: 'الاحتفاظ 100%',
    net: round(prev - PAPER_BUDGET),
    totalPct: round((prev / PAPER_BUDGET - 1) * 100),
    cagrPct: round(cagrPct),
    maxDrawdownPct: round(maxDd),
    sharpe: sd > 0 ? round((avg / sd) * Math.sqrt(365.25)) : 0,
    calmar: maxDd > 0 ? round(cagrPct / maxDd) : 0,
    closed: 0, open: symbols.length, winPct: 0, profitFactor: null,
    costs: round(costs), exposurePct: 100, annual,
  };
}

function runScenario(
  name: string,
  description: string,
  symbols: PaperSymbol[],
  barsFor: (s: PaperSymbol) => Bar[],
  beginMs: number,
  endMs: number,
  warmupStartMs: number,
  cost: number,
  depth?: SimulatedDepth,
) {
  const evidence: Outcome[] = [];
  const warmupAcct = initialAccount(symbols);
  warmupAcct.systemState = 'PAPER';
  const warmupPolicy: DailyPolicy = { id: 'warmup', label: 'warmup', cost, adaptive: true, depth };
  if (warmupStartMs < beginMs) {
    for (const { open, close, start } of replayRange(warmupStartMs, beginMs, symbols, barsFor)) {
      stepDaily(warmupAcct, open, start, e => { if (e.outcome) evidence.push(e.outcome); }, warmupPolicy, true);
      stepDaily(warmupAcct, close, start + day - 1, e => { if (e.outcome) evidence.push(e.outcome); }, warmupPolicy, false);
    }
  }

  const policies: DailyPolicy[] = [
    { id: 'fixed', label: 'الاختراق الثابت', cost, depth },
    { id: 'v1', label: 'V1', cost, adaptive: true, depth },
    { id: 'v3', label: 'V3', cost, adaptive: true, evidence, sizingMode: 'v3', depth },
    { id: 'v6_d', label: 'V6', cost, adaptive: true, evidence, sizingMode: 'v3', routeV6: true, depth },
    { id: 'v6_t', label: 'V6+trend', cost, adaptive: true, evidence, sizingMode: 'v3', routeV6: true, v7Rules: TREND_ONLY, depth },
    { id: 'v8_d', label: 'V8 (الرسمي)', cost, adaptive: true, evidence, sizingMode: 'v3', routeV6: true, v8: V8, depth },
    { id: 'v9_d', label: 'V9 (الرسمي)', cost, adaptive: true, evidence, sizingMode: 'v3', routeV6: true, v9: V9, depth },
    { id: 'v9_f', label: 'V9 (حماية الثلث)', cost, adaptive: true, evidence, sizingMode: 'v3', routeV6: true, v9: FIXED_FLOOR, depth },
  ];

  const states = policies.map(p => {
    const account = initialAccount(symbols);
    account.systemState = 'PAPER';
    return {
      policy: p,
      account,
      returns: [] as number[],
      annual: {} as Record<string, number>,
      prev: PAPER_BUDGET,
      priorYear: PAPER_BUDGET,
      investedSum: 0,
      wins: 0,
      grossWin: 0,
      grossLoss: 0,
    };
  });

  for (const { open, close, start } of replayRange(beginMs, endMs, symbols, barsFor)) {
    for (const st of states) {
      const record = (e: PaperEvent) => {
        if (st.policy.id === 'v1' && e.outcome) evidence.push(e.outcome);
        if (e.action === 'SELL') {
          const pnl = e.tradePnl ?? e.pnl!;
          if (pnl > 0) { st.wins++; st.grossWin += pnl; }
          else st.grossLoss += Math.abs(pnl);
        }
      };
      stepDaily(st.account, open, start, record, st.policy, true);
      stepDaily(st.account, close, start + day - 1, record, st.policy, false);
      const { equity, cash } = totals(st.account, cost);
      st.returns.push(equity / st.prev - 1);
      st.investedSum += 1 - cash / equity;
      st.prev = equity;
      const next = new Date(start + day);
      if (next.getUTCDate() === 1 && next.getUTCMonth() === 0) {
        st.annual[String(next.getUTCFullYear() - 1)] = round((equity / st.priorYear - 1) * 100);
        st.priorYear = equity;
      } else if (start + day === endMs) {
        st.annual[String(new Date(start).getUTCFullYear())] = round((equity / st.priorYear - 1) * 100);
      }
    }
  }

  const years = (endMs - beginMs) / (365.25 * day);
  const bh100 = runBuyAndHold(symbols, barsFor, beginMs, endMs, cost);
  const results: SimSummary[] = [
    bh100,
    ...states.map(st => {
      const avg = st.returns.reduce((s, r) => s + r, 0) / st.returns.length;
      const sd = Math.sqrt(st.returns.reduce((s, r) => s + (r - avg) ** 2, 0) / Math.max(1, st.returns.length - 1));
      const cagrPct = (Math.pow(st.prev / PAPER_BUDGET, 1 / years) - 1) * 100;
      const pf = st.grossLoss > 0 ? round(st.grossWin / st.grossLoss, 3) : null;
      return {
        id: st.policy.id,
        label: st.policy.label,
        net: round(st.prev - PAPER_BUDGET),
        totalPct: round((st.prev / PAPER_BUDGET - 1) * 100),
        cagrPct: round(cagrPct),
        maxDrawdownPct: round(st.account.maxDrawdownPct),
        sharpe: sd > 0 ? round((avg / sd) * Math.sqrt(365.25)) : 0,
        calmar: st.account.maxDrawdownPct > 0 ? round(cagrPct / st.account.maxDrawdownPct) : 0,
        closed: st.account.closed,
        open: st.account.assets.filter(a => a.position).length,
        winPct: st.account.closed ? round((100 * st.wins) / st.account.closed) : 0,
        profitFactor: pf,
        costs: round(st.account.costs),
        exposurePct: round((st.investedSum / st.returns.length) * 100),
        annual: st.annual,
      };
    }),
  ];
  return { name, description, symbols, from: new Date(beginMs).toISOString().slice(0, 10), through: new Date(endMs - day).toISOString().slice(0, 10), years: round(years, 2), costBpsPerSide: Math.round(cost * 10000), depth: depth ?? null, results };
}

function main() {
  const longData: LongSeriesFile = JSON.parse(readFileSync('data/long-history-10y.json', 'utf8'));
  const getLong = (prefix: string) => (s: PaperSymbol) => {
    const rows = longData.series[`${prefix}:${s}`];
    if (!rows) throw Error(`Missing ${prefix}:${s}`);
    return rows;
  };
  const getCbPlusXrp = (s: PaperSymbol) =>
    s === 'XRPUSDT' ? longData.series['bitstamp:XRPUSDT'] : longData.series[`coinbase:${s}`];
  const getBinance = (s: PaperSymbol) => JSON.parse(readFileSync(`data/${s}.json`, 'utf8')) as Bar[];

  const end2026 = Date.UTC(2026, 11, 26);
  const endBinanceLocal = Date.UTC(2026, 9, 16);

  const scenarios = [
    runScenario('bitstamp_btc_14_6y', 'Bitstamp BTC/USD (14.65y)', ['BTCUSDT'], getLong('bitstamp'), Date.UTC(2012, 4, 1), end2026, Date.UTC(2012, 4, 1), PAPER_COST),
    runScenario('bitstamp_btc_14_6y_slippage', 'Bitstamp BTC/USD (14.65y + slippage)', ['BTCUSDT'], getLong('bitstamp'), Date.UTC(2012, 4, 1), end2026, Date.UTC(2012, 4, 1), PAPER_COST, 1),
    runScenario('yahoo_btc_ltc_12y', 'Yahoo BTC+LTC (11.98y)', ['BTCUSDT', 'LTCUSDT'], getLong('yahoo'), Date.UTC(2015, 0, 1), end2026, Date.UTC(2015, 0, 1), PAPER_COST),
    runScenario('coinbase_trio_10y', 'Coinbase BTC+ETH+LTC (10.07y)', ['BTCUSDT', 'ETHUSDT', 'LTCUSDT'], getLong('coinbase'), Date.UTC(2016, 11, 1), end2026, Date.UTC(2016, 11, 1), PAPER_COST),
    runScenario('coinbase_trio_10y_cost30', 'Coinbase BTC+ETH+LTC (10.07y, 30bps)', ['BTCUSDT', 'ETHUSDT', 'LTCUSDT'], getLong('coinbase'), Date.UTC(2016, 11, 1), end2026, Date.UTC(2016, 11, 1), PAPER_COST * 2),
    runScenario('coinbase_trio_10y_slippage', 'Coinbase BTC+ETH+LTC (10.07y + slippage)', ['BTCUSDT', 'ETHUSDT', 'LTCUSDT'], getLong('coinbase'), Date.UTC(2016, 11, 1), end2026, Date.UTC(2016, 11, 1), PAPER_COST, 1),
    runScenario('cb_btc_eth_ltc_bs_xrp_9_7y', 'CB Trio + BS XRP (9.70y)', ['BTCUSDT', 'ETHUSDT', 'LTCUSDT', 'XRPUSDT'], getCbPlusXrp, Date.UTC(2017, 3, 15), end2026, Date.UTC(2017, 3, 15), PAPER_COST),
    runScenario('binance_6coin_8_2y', 'Binance 6-coin no SOL (8.17y)', ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'LTCUSDT', 'ADAUSDT', 'XRPUSDT'], getBinance, Date.UTC(2018, 7, 15), endBinanceLocal, Date.UTC(2018, 7, 15), PAPER_COST),
    runScenario('binance_core7_2022_2025_daily', 'Binance Core 7 (2022-2025 daily check)', ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'LTCUSDT', 'ADAUSDT', 'XRPUSDT'], getBinance, Date.UTC(2022, 0, 1), Date.UTC(2026, 0, 1), Date.UTC(2021, 0, 1), PAPER_COST),
  ];

  const outDir = 'reports/long-history';
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'v9-long-results.json'), JSON.stringify({ generatedAt: new Date().toISOString(), branch: 'v9-results (7863409)', scenarios }, null, 2) + '\n');

  for (const sc of scenarios) {
    console.log(`\n=== ${sc.description} | ${sc.from} -> ${sc.through} (${sc.years}y) | ${sc.costBpsPerSide}bps ${sc.depth ? '+slip' : ''} ===`);
    for (const r of sc.results) {
      console.log(
        `${r.id.padEnd(7)} total=${String(r.totalPct + '%').padStart(10)} CAGR=${String(r.cagrPct + '%').padStart(7)} DD=${String(r.maxDrawdownPct + '%').padStart(7)} Sh=${String(r.sharpe).padStart(5)} Cal=${String(r.calmar).padStart(5)} PF=${String(r.profitFactor ?? '-').padStart(6)} cl=${String(r.closed).padStart(4)} WR=${String(r.winPct + '%').padStart(6)} exp=${r.exposurePct}%`,
      );
    }
    const years = Object.keys(sc.results[0].annual);
    for (const id of ['v8_d', 'v9_d', 'v9_f', 'bh100']) {
      console.log(`ANN ${id.padEnd(5)}:`, years.map(y => `${y}:${sc.results.find(x => x.id === id)!.annual[y]}%`).join(' '));
    }
  }
}

main();
