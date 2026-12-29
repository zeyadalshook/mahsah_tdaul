import {
  PAPER_BUDGET, PAPER_COST, PAPER_DAY_MS, PAPER_ENTRY_MS, PAPER_SIZE, PAPER_STOP,
  PAPER_SYMBOLS, rejectionLabels, type PaperAccount, type PaperAsset, type PaperEvent, type PaperSymbol, type Outcome,
} from '../../shared/paperAccount';
import {
  DEFAULT_DAILY_LOSS_CAP_PCT, DEFAULT_WEEKLY_LOSS_CAP_PCT, getUtcDayKey, getUtcWeekKey,
} from '../../shared/lossCapCircuitBreaker';
import { wantsPosition } from '../../shared/spotReplay';
import { allocate, type Omission, type SizingMode } from './allocation';
import { executionPrice, type SimulatedDepth } from './executionImpact';
import { passesPassiveMakerCheck, v12FloorHit, type V12Rules } from './v12';
import { v11FloorHit, v11RangeEntryTrigger, v11RangeExitReason, type V11Rules } from './v11';
import { v10FloorHit, type V10Rules } from './v10';
import { adaptiveFloorHit, turnover, type V9Rules } from './v9';
import { TREND_ONLY, profitFloorHit, type V8Rules } from './v8';
import { failedTrend, type V7Rules } from './v7';
import { V6, chooseRoute, type V6Rules } from './v6';
import { selectStrategy } from './selector';
import { adaptiveStop, cancelEntries, confirmEntry, type V5Rules } from './v5';
import { PROFIT_TRIGGER, trailHit, type V4Rules } from './v4';
import { fresh, type Market } from './market';

type Log = (event: PaperEvent) => void;
export type Policy = { adaptive?: boolean; cost?: number; evidence?: Outcome[]; diagnosticOmission?: Omission; sizingMode?: SizingMode; v4?: V4Rules; v5?: V5Rules; v6?: V6Rules; v7?: V7Rules; v8?: V8Rules; v9?: V9Rules; v10?: V10Rules; v11?: V11Rules; v12?: V12Rules; depth?: SimulatedDepth };

export function initialAccount(symbols: readonly PaperSymbol[] = PAPER_SYMBOLS): PaperAccount {
  const sleeve = PAPER_BUDGET / symbols.length;
  return {
    systemState: 'OFF', haltReason: null, lastHeartbeatTime: null,
    lastPoll: null, lastComplete: null, unavailable: [], decisionDay: null,
    assets: symbols.map(symbol => ({
      symbol, cash: sleeve, price: null, priceAt: null, referenceEntry: null, lastExitDay: null, position: null, signal: null,
    })),
    realized: 0, costs: 0, closed: 0, peak: PAPER_BUDGET, maxDrawdownPct: 0,
    day: '', week: '', dayBase: PAPER_BUDGET, weekBase: PAPER_BUDGET, dailyLock: false, weeklyLock: false,
  };
}

export function totals(account: PaperAccount, cost = PAPER_COST) {
  const sleeve = PAPER_BUDGET / account.assets.length;
  let cash = 0, invested = 0, reference = 0;
  for (const a of account.assets) {
    cash += a.cash;
    if (a.position) invested += a.position.quantity * a.price!;
    if (a.referenceEntry) {
      reference += sleeve * (1 - PAPER_SIZE + PAPER_SIZE * a.price! / a.referenceEntry / (1 + cost));
    }
  }
  return { cash, equity: cash + invested, referenceEquity: account.lastComplete ? reference : null };
}

export function expire(account: PaperAccount, now: number, log: Log) {
  if (account.systemState === 'PAPER' && now - (account.lastHeartbeatTime ?? 0) >= PAPER_DAY_MS) {
    account.systemState = 'HALT';
    account.haltEpoch=(account.haltEpoch??0)+1;
    account.haltReason = 'انتهت مهلة تأكيد المشغّل بعد 24 ساعة';
    log({ at: now, action: 'CONTROL', message: account.haltReason });
  }
}

// Include unrealized losses. A recovery or manual resume cannot clear a period lock.
function checkRisk(account: PaperAccount, now: number, log: Log) {
  const { equity } = totals(account);
  if (!Number.isFinite(equity) || equity <= 0) throw Error('Invalid portfolio valuation');
  account.peak = Math.max(account.peak, equity);
  account.maxDrawdownPct = Math.max(account.maxDrawdownPct, (1 - equity / account.peak) * 100);
  if (!account.dailyLock && equity <= account.dayBase * (1 - DEFAULT_DAILY_LOSS_CAP_PCT / 100)) {
    account.dailyLock = true;
    log({ at: now, action: 'RISK', message: 'بلغت الخسارة الحد اليومي. عُلّق الدخول حتى بداية يوم UTC التالي.' });
  }
  if (!account.weeklyLock && equity <= account.weekBase * (1 - DEFAULT_WEEKLY_LOSS_CAP_PCT / 100)) {
    account.weeklyLock = true;
    log({ at: now, action: 'RISK', message: 'بلغت الخسارة الحد الأسبوعي. عُلّق الدخول حتى بداية أسبوع UTC التالي.' });
  }
}

function sell(account: PaperAccount, a: PaperAsset, now: number, message: string, log: Log, rate: number,
              liquidity?: number, kind: 'full' | 'partial' | 'trailing' = 'full') {
  const position = a.position!;
  const { plan, entryRegime } = position;
  const partial = kind === 'partial';
  const quantity = partial ? position.quantity / 3 : position.quantity;
  const cost = partial ? position.cost / 3 : position.cost;
  const quote = a.price!;
  const price = executionPrice('SELL', quote, quote * quantity, liquidity);
  const gross = price * quantity;
  const costUsdt = gross * rate;
  const pnl = gross - costUsdt - cost;
  a.cash += gross - costUsdt;
  account.costs += costUsdt;
  account.realized += pnl;
  const fill = { entryRoute:position.entryRoute, at:now, symbol:a.symbol, price, quantity, costUsdt, pnl, message, plan,
    ...(liquidity === undefined ? {} : { quote, slippageUsdt: (quote - price) * quantity }) };
  if (partial) {
    position.partial = { at:now, cost, pnl };
    position.quantity -= quantity;
    position.cost -= cost;
    log({ ...fill, action:'PARTIAL' });
    return;
  }
  const tradePnl = pnl + (position.partial?.pnl ?? 0);
  const originalCost = cost + (position.partial?.cost ?? 0);
  a.position = null;
  a.lastExitDay = account.day;
  account.closed++;
  log({ ...fill, action:'SELL', tradePnl,
    ...(kind === 'trailing' ? { stopPrice: position.trailingStop, highWater: position.highWater } : {}),
    trailing: kind === 'trailing' || undefined,
    outcome: entryRegime && plan ? { at: now, plan, regime: entryRegime, net: tradePnl/originalCost } : undefined });
}

// Only the latest closed day can trigger an entry. A restart never fills missed trades in the past.
export function observe(account: PaperAccount, market: Market, now: number, log: Log, policy: Policy = {}) {
  if (policy.v7 && (policy.v4 || policy.v5 || policy.v6 || policy.sizingMode!=='v3')) throw Error('V7 requires the V3 sizing base and includes V6 routing');
  if (policy.v8 && (policy.v4 || policy.v5 || policy.v6 || policy.v7 || policy.sizingMode !== 'v3'))
    throw Error('V8 requires the V3 sizing base and includes V6 routing and the trend rule');
  if (policy.v12 && (policy.v4 || policy.v5 || policy.v6 || policy.v7 || policy.v8 || policy.v9 || policy.v10 || policy.v11 || policy.sizingMode !== 'v3'))
    throw Error('V12 requires the V3 sizing base alone and includes Hybrid Champion routing');
  if (policy.v11 && (policy.v4 || policy.v5 || policy.v6 || policy.v7 || policy.v8 || policy.v9 || policy.v10 || policy.sizingMode !== 'v3'))
    throw Error('V11 requires the V3 sizing base alone and includes All-Weather multi-sleeve routing');
  if (policy.v10 && (policy.v4 || policy.v5 || policy.v6 || policy.v7 || policy.v8 || policy.v9 || policy.sizingMode !== 'v3'))
    throw Error('V10 requires the V3 sizing base alone and includes V8/V9 routing');
  if (policy.v9 && (policy.v4 || policy.v5 || policy.v6 || policy.v7 || policy.v8 || policy.sizingMode !== 'v3'))
    throw Error('V9 requires the V3 sizing base and includes the V8 rules');
  const filters = policy.v12 || policy.v11 || policy.v10 || policy.v9 || policy.v8 ? TREND_ONLY : policy.v7;
  const routing = filters ? V6 : policy.v6;
  if (policy.v6 && (policy.v4 || policy.v5 || policy.sizingMode!=='v3')) throw Error('V6 requires the V3 base alone');
  const timed=policy.v5?.timing || routing?.timing;
  if (policy.v5 && (policy.v4 || policy.sizingMode!=='v3')) throw Error('V5 requires the V3 base without V4 rules');
  if (policy.v4 && policy.sizingMode !== 'v3') throw Error('V4 requires V3 sizing');
  if (policy.sizingMode && !policy.evidence) throw Error('Sizing requires an evidence ledger');
  const rate = policy.cost ?? PAPER_COST;
  if (account.systemState === 'OFF' || now <= (account.lastPoll ?? 0)) return;
  const day = getUtcDayKey(now), week = getUtcWeekKey(now);
  const midnight = now - now % PAPER_DAY_MS;
  const previousEquity = totals(account).equity;
  if (day !== account.day) {
    if (policy.v5 || routing) {
      account.dailyRoute=undefined;
      cancelEntries(account);
      account.planBudgets=undefined;
    }
    account.day = day;
    account.dayBase = previousEquity;
    account.dailyLock = false;
  }
  if (week !== account.week) {
    account.week = week;
    account.weekBase = previousEquity;
    account.weeklyLock = false;
  }
  const unavailable: PaperAccount['unavailable'] = [];
  for (const a of account.assets) {
    const sample = market[a.symbol];
    const valid = fresh(sample, now) && sample.at >= midnight && sample.at >= (a.priceAt ?? 0);
    const history = sample?.bars;
    const ready = valid && history?.length === 100 && history[99].time * 1000 === midnight - PAPER_DAY_MS;
    if (!ready) unavailable.push(a.symbol);
    a.signal = null;
    a.selection = undefined;
    if (!valid) continue;
    a.price = sample.price;
    a.priceAt = sample.at;
    if (ready && (policy.adaptive || policy.evidence)) {
      a.selection = selectStrategy(history, a.position, now);
      if (policy.v11 && !a.position && a.selection.signal !== 'BUY' && v11RangeEntryTrigger(history, a.selection, policy.v11)) {
        a.selection = {
          ...a.selection,
          strategy: 'reversion',
          signal: 'BUY',
          reason: 'كمّ V11 العرضي: تشبّع بيعي قصير (RSI2/Z20) داخل نطاق هادئ',
        };
      }
      if (filters?.trend && a.position && a.selection.signal === 'HOLD' && failedTrend(a.position, history)) {
        a.selection = { ...a.selection, signal: 'EXIT', reason: 'إغلاقان تحت متوسط 20 وآخر إغلاق أدنى من الدخول' };
      }
      a.signal = a.selection.signal;
    } else if (ready) {
      const hold = wantsPosition(history, 'limited', !!a.position);
      a.signal = a.position ? (hold ? 'HOLD' : 'EXIT') : (hold ? 'BUY' : 'WAIT');
    }
    const liquidity = policy.depth === undefined ? undefined : turnover(history) * policy.depth;
    const v11RangeExit = policy.v11 && a.position && history
      ? v11RangeExitReason(a.position, a.price, history, a.selection, now, policy.v11)
      : null;
    // Exits continue even when entries are suspended or another market is missing.
    if (a.position && a.price <= a.position.entry * (1 - PAPER_STOP)) {
      const reason = 'وقف خسارة محاكى بسعر الرصد';
      sell(account, a, now, reason, log, rate, liquidity);
      if (a.selection) a.selection = { ...a.selection, reason, signal: 'EXIT' };
      a.signal = 'EXIT';
    } else if (v11RangeExit) {
      sell(account, a, now, v11RangeExit, log, rate, liquidity);
      if (a.selection) a.selection = { ...a.selection, reason: v11RangeExit, signal: 'EXIT' };
      a.signal = 'EXIT';
    } else if (a.signal === 'EXIT') {
      sell(account, a, now, a.selection?.reason ?? 'إغلاق تحت أدنى سعر لعشرة أيام', log, rate, liquidity);
    } else if (a.position && ((policy.v4?.trailing && trailHit(a.position, a.price)) ||
      (policy.v5?.exit && adaptiveStop(a.position,a.price,a.selection)) ||
      (policy.v8?.protect && profitFloorHit(a.position, a.price)) ||
      (policy.v9 && adaptiveFloorHit(a.position, a.price, a.selection, policy.v9)) ||
      (policy.v10 && v10FloorHit(a.position, a.price, a.selection, policy.v10)) ||
      (policy.v11 && v11FloorHit(a.position, a.price, a.selection, account.dailyRoute?.route, policy.v11)) ||
      (policy.v12 && v12FloorHit(a.position, a.price, a.selection, account.dailyRoute?.route, policy.v12)))) {
      const reason = policy.v12 ? 'حماية ربح V12 بسعر الرصد' : policy.v11 ? 'حماية ربح V11 بسعر الرصد' : policy.v10 ? 'حماية ربح V10 بسعر الرصد' : policy.v9 ? 'حماية ربح V9 بسعر الرصد' : policy.v8 ? 'حماية ربح V8 بسعر الرصد' : 'تفعيل الوقف المتحرك بسعر الرصد';
      sell(account, a, now, reason, log, rate, liquidity, 'trailing');
      if (a.selection) a.selection = { ...a.selection, reason, signal:'EXIT' };
      a.signal = 'EXIT';
    } else if (a.position && policy.v4?.partial && !a.position.partial && a.price / a.position.entry >= PROFIT_TRIGGER) {
      sell(account, a, now, 'جني ربح على ثلث الكمية', log, rate, liquidity, 'partial');
    }
  }

  if (account.unavailable.join() !== unavailable.join()) {
    log({ at: now, action: 'FEED', message: unavailable.length
      ? 'تعليق الدخول لعدم اكتمال البيانات: ' + unavailable.join(', ') : 'عادت بيانات جميع العملات' });
  }
  account.unavailable = unavailable;
  account.lastPoll = now;
  checkRisk(account, now, log);
  if (timed && (account.systemState==='HALT' || account.dailyLock || account.weeklyLock))
    cancelEntries(account);
  if (unavailable.length) return;
  account.lastComplete = now;
  for (const a of account.assets) a.referenceEntry ??= a.price;
  const first = account.decisionDay !== day;
  if (first) {
    account.decisionDay = day;
    if (routing) account.dailyRoute=chooseRoute(account,market,routing);
    if (policy.evidence) allocate(account, market, policy.evidence, now, policy.diagnosticOmission,
      policy.sizingMode, policy.v4, policy.v5?.budgets, filters, policy.v12 || policy.v11 || policy.v10 || policy.v9 ? true : policy.v8?.blend, policy.v9, policy.depth, policy.v10, policy.v11, policy.v12);
  } else if (!timed) return;
  for (const a of account.assets) {
    const timing=a.allocation?.timing;
    if (!first && (!timing || timing.status!=='waiting' || a.allocation?.day!==day)) continue;
    if (a.position || a.signal!=='BUY' || (timing && a.selection?.strategy!==timing.plan)) {
      if (timing?.status==='waiting') timing.status='cancelled';
      continue;
    }
    const blocked = a.lastExitDay === day ? 'منع إعادة الدخول في يوم الخروج'
      : account.systemState === 'HALT' ? 'الدخول موقوف'
      : account.dailyLock || account.weeklyLock ? 'حد الخسارة'
      : first && now - midnight >= PAPER_ENTRY_MS ? 'انتهت نافذة الدخول' : null;
    if (blocked) {
      if (timing) timing.status='cancelled';
      log({ at: now, action: 'SKIP', symbol: a.symbol, message: blocked });
      continue;
    }
    const sizing = policy.evidence ? a.allocation : undefined;
    if (sizing?.rejection) {
      log({ at: now, action: 'SKIP', symbol: a.symbol, message: rejectionLabels[sizing.rejection] });
      continue;
    }
    const plan = a.selection?.strategy;
    if (plan === 'cash') continue;
    if (timed) {
      if (!plan || !sizing || !sizing.fraction) continue;
      const sample=market[a.symbol]!;
      if (first) sizing.timing={plan,status:'waiting',reference:sample.bars!.at(-1)!.close,breakoutLevel:sizing.breakoutLevel};
      if (!sizing.timing || !confirmEntry(sizing.timing,sample.confirmation,now,sample.at,sample.price)) continue;
      if (policy.v12?.makerMaxChasePct && !passesPassiveMakerCheck(sample.price, sizing.timing.reference, policy.v12.makerMaxChasePct)) {
        sizing.timing.status = 'cancelled';
        log({ at: now, action: 'SKIP', symbol: a.symbol, message: 'عدم امتلاء أمر Maker السلبي بسبب ابتعاد السعر' });
        continue;
      }
    }
    const cost = a.cash * (sizing?.fraction ?? PAPER_SIZE);
    const gross = cost / (1 + rate);
    const quote = a.price!;
    const price = executionPrice('BUY', quote, gross, policy.depth === undefined
      ? undefined : turnover(market[a.symbol]!.bars) * policy.depth);
    const quantity = gross / price;
    const sleeve = policy.v11 ? (plan === 'reversion' ? 'range_reversion' : 'trend_breakout') : undefined;
    a.position = { cost, quantity, entry: price, openedAt: now, plan, ...(sleeve ? { sleeve } : {}), entryRoute:account.dailyRoute, entryRegime: a.selection?.regime };
    a.cash -= cost;
    account.costs += cost - gross;
    log({ at: now, action: 'BUY', entryRoute:account.dailyRoute, symbol: a.symbol, price, quantity,
      ...(policy.depth === undefined ? {} : { quote, slippageUsdt: (price - quote) * quantity }),
      costUsdt: cost - gross, plan, allocation: sizing, message: a.selection?.reason ?? 'اختراق أعلى سعر لعشرين يومًا' });
    checkRisk(account, now, log);
  }
}
