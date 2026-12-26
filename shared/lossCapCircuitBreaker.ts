// Layer 3: Hard Stop-Loss & Daily/Weekly Loss-Cap Circuit Breaker
// Pure deterministic state machine + hard stop enforcement.
// State is designed to be persisted in SQLite so browser reloads or server restarts
// NEVER reset an active pause prematurely within the same UTC day/week.

export const DEFAULT_DAILY_LOSS_CAP_PCT = 2.0;   // -2.0% hard daily limit
export const DEFAULT_WEEKLY_LOSS_CAP_PCT = 5.0;  // -5.0% hard weekly limit
export const MAX_ALLOWED_DAILY_CAP_PCT = 5.0;    // upper safety ceiling
export const MAX_ALLOWED_WEEKLY_CAP_PCT = 10.0;  // upper safety ceiling

export type CircuitBreakerPauseStatus =
  | 'ACTIVE'
  | 'TRADING_PAUSED_DAILY_CAP'
  | 'TRADING_PAUSED_WEEKLY_CAP';

export interface ThreeTraderRulesConfig {
  simonsMinConfidenceScore: number; // default 65 (10..95)
  dailyLossCapPct: number;          // positive magnitude, default 2.0 means -2.0%
  weeklyLossCapPct: number;         // positive magnitude, default 5.0 means -5.0%
  maxKellyFraction: number;         // default 0.25 (quarter Kelly)
}

export interface CircuitBreakerAuditEvent {
  id: string;
  timestamp: string;
  type: 'DAILY_CAP_PAUSED' | 'WEEKLY_CAP_PAUSED' | 'MANUAL_RESET' | 'UTC_ROLLOVER_RESET' | 'CONFIG_UPDATED';
  status: CircuitBreakerPauseStatus;
  equitySnapshotUsdt: number;
  dailyPnlPct: number;
  weeklyPnlPct: number;
  reasonAr: string;
}

export interface CircuitBreakerState {
  status: CircuitBreakerPauseStatus;
  isPaused: boolean;
  utcDayKey: string;
  utcWeekKey: string;
  dailyPnlUsdt: number;
  weeklyPnlUsdt: number;
  dailyPnlPct: number;  // e.g. -2.15 means -2.15%
  weeklyPnlPct: number; // e.g. -5.30 means -5.30%
  dailyBaseEquityUsdt: number;
  weeklyBaseEquityUsdt: number;
  pausedAt: string | null;
  pausedReasonAr: string | null;
  lastUpdatedAt: string;
  events: CircuitBreakerAuditEvent[];
}

export function getUtcDayKey(now: Date | number | string = new Date()): string {
  const d = now instanceof Date ? now : new Date(now);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getUtcWeekKey(now: Date | number | string = new Date()): string {
  const d = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  // ISO-8601 UTC week key
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((target.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function round(val: number, decimals = 2): number {
  const f = Math.pow(10, decimals);
  return Math.round((Number.isFinite(val) ? val : 0) * f) / f;
}

export function normalizeThreeTraderRulesConfig(
  raw?: Partial<ThreeTraderRulesConfig> | null
): ThreeTraderRulesConfig {
  const simons = clamp(Math.round(Number(raw?.simonsMinConfidenceScore ?? 65)), 10, 95);
  const daily = round(
    clamp(Math.abs(Number(raw?.dailyLossCapPct ?? DEFAULT_DAILY_LOSS_CAP_PCT)), 0.5, MAX_ALLOWED_DAILY_CAP_PCT),
    2
  );
  const weekly = round(
    clamp(
      Math.max(daily, Math.abs(Number(raw?.weeklyLossCapPct ?? DEFAULT_WEEKLY_LOSS_CAP_PCT))),
      1.0,
      MAX_ALLOWED_WEEKLY_CAP_PCT
    ),
    2
  );
  const kelly = round(clamp(Number(raw?.maxKellyFraction ?? 0.25), 0.05, 0.5), 2);
  return {
    simonsMinConfidenceScore: simons,
    dailyLossCapPct: daily,
    weeklyLossCapPct: weekly,
    maxKellyFraction: kelly,
  };
}

export function createInitialCircuitBreakerState(
  equityUsdt = 10000,
  now: Date | number | string = new Date()
): CircuitBreakerState {
  const base = Math.max(100, Number(equityUsdt) || 10000);
  const iso = new Date(now).toISOString();
  return {
    status: 'ACTIVE',
    isPaused: false,
    utcDayKey: getUtcDayKey(now),
    utcWeekKey: getUtcWeekKey(now),
    dailyPnlUsdt: 0,
    weeklyPnlUsdt: 0,
    dailyPnlPct: 0,
    weeklyPnlPct: 0,
    dailyBaseEquityUsdt: base,
    weeklyBaseEquityUsdt: base,
    pausedAt: null,
    pausedReasonAr: null,
    lastUpdatedAt: iso,
    events: [],
  };
}

/**
 * Checks UTC day/week rollover. NEVER clears an active pause within the same UTC period.
 */
export function normalizeCircuitBreakerForClock(
  state: CircuitBreakerState,
  currentEquityUsdt: number,
  now: Date | number | string = new Date()
): CircuitBreakerState {
  const currentDay = getUtcDayKey(now);
  const currentWeek = getUtcWeekKey(now);
  const iso = new Date(now).toISOString();
  const safeEq = Math.max(100, Number(currentEquityUsdt) || state.dailyBaseEquityUsdt || 10000);

  let next: CircuitBreakerState = {
    ...state,
    events: Array.isArray(state.events) ? [...state.events] : [],
  };

  let rolled = false;

  if (next.utcWeekKey !== currentWeek) {
    next.utcWeekKey = currentWeek;
    next.weeklyPnlUsdt = 0;
    next.weeklyPnlPct = 0;
    next.weeklyBaseEquityUsdt = safeEq;
    if (next.status === 'TRADING_PAUSED_WEEKLY_CAP' || next.status === 'TRADING_PAUSED_DAILY_CAP') {
      next.status = 'ACTIVE';
      next.isPaused = false;
      next.pausedAt = null;
      next.pausedReasonAr = null;
      rolled = true;
    }
  }

  if (next.utcDayKey !== currentDay) {
    next.utcDayKey = currentDay;
    next.dailyPnlUsdt = 0;
    next.dailyPnlPct = 0;
    next.dailyBaseEquityUsdt = safeEq;
    // Daily pause resets on new UTC day; WEEKLY pause MUST stay locked until new UTC week!
    if (next.status === 'TRADING_PAUSED_DAILY_CAP') {
      next.status = 'ACTIVE';
      next.isPaused = false;
      next.pausedAt = null;
      next.pausedReasonAr = null;
      rolled = true;
    }
  }

  if (rolled) {
    next.events = [
      {
        id: `cb_roll_${Date.now()}`,
        timestamp: iso,
        type: 'UTC_ROLLOVER_RESET' as const,
        status: next.status,
        equitySnapshotUsdt: round(safeEq, 2),
        dailyPnlPct: next.dailyPnlPct,
        weeklyPnlPct: next.weeklyPnlPct,
        reasonAr: 'تصفير تلقائي آمن عند بداية يوم/أسبوع UTC جديد.',
      },
      ...next.events,
    ].slice(0, 50);
    next.lastUpdatedAt = iso;
  }

  return next;
}

/**
 * Records a realized PnL event and immediately trips DAILY (-2%) or WEEKLY (-5%) circuit breaker.
 */
export function recordRealizedPnlForCircuitBreaker(
  rawState: CircuitBreakerState,
  config: ThreeTraderRulesConfig,
  params: { pnlUsdt: number; equityUsdt: number; now?: Date | number | string; symbol?: string }
): {
  nextState: CircuitBreakerState;
  tripped: boolean;
  trippedEvent: CircuitBreakerAuditEvent | null;
} {
  const nowVal = params.now ?? new Date();
  const iso = new Date(nowVal).toISOString();
  const cfg = normalizeThreeTraderRulesConfig(config);
  const next = normalizeCircuitBreakerForClock(rawState, params.equityUsdt, nowVal);

  const pnl = Number(params.pnlUsdt) || 0;
  next.dailyPnlUsdt = round(next.dailyPnlUsdt + pnl, 2);
  next.weeklyPnlUsdt = round(next.weeklyPnlUsdt + pnl, 2);
  next.dailyPnlPct = round((next.dailyPnlUsdt / Math.max(100, next.dailyBaseEquityUsdt)) * 100, 2);
  next.weeklyPnlPct = round((next.weeklyPnlUsdt / Math.max(100, next.weeklyBaseEquityUsdt)) * 100, 2);
  next.lastUpdatedAt = iso;

  let tripped = false;
  let trippedEvent: CircuitBreakerAuditEvent | null = null;

  // Weekly cap takes priority (harder lock)
  if (next.weeklyPnlPct <= -cfg.dailyLossCapPct && next.weeklyPnlPct <= -cfg.weeklyLossCapPct) {
    if (next.status !== 'TRADING_PAUSED_WEEKLY_CAP') {
      next.status = 'TRADING_PAUSED_WEEKLY_CAP';
      next.isPaused = true;
      next.pausedAt = iso;
      next.pausedReasonAr = `توقف إجباري (سقف الخسارة الأسبوعي): الخسارة الأسبوعية (${next.weeklyPnlPct.toFixed(2)}%) بلغت السقف الصارم (-${cfg.weeklyLossCapPct.toFixed(2)}%). لا يُستأنف قبل أسبوع UTC جديد أو تأكيد يدوي موثّق.`;
      tripped = true;
      trippedEvent = {
        id: `cb_wk_${Date.now()}`,
        timestamp: iso,
        type: 'WEEKLY_CAP_PAUSED',
        status: next.status,
        equitySnapshotUsdt: round(params.equityUsdt, 2),
        dailyPnlPct: next.dailyPnlPct,
        weeklyPnlPct: next.weeklyPnlPct,
        reasonAr: next.pausedReasonAr,
      };
      next.events = [trippedEvent, ...next.events].slice(0, 50);
    }
  } else if (next.dailyPnlPct <= -cfg.dailyLossCapPct) {
    if (!next.isPaused) {
      next.status = 'TRADING_PAUSED_DAILY_CAP';
      next.isPaused = true;
      next.pausedAt = iso;
      next.pausedReasonAr = `توقف إجباري (سقف الخسارة اليومي): الخسارة اليومية (${next.dailyPnlPct.toFixed(2)}%) بلغت السقف الصارم (-${cfg.dailyLossCapPct.toFixed(2)}%). لا يُستأنف قبل يوم UTC جديد أو تأكيد يدوي موثّق.`;
      tripped = true;
      trippedEvent = {
        id: `cb_day_${Date.now()}`,
        timestamp: iso,
        type: 'DAILY_CAP_PAUSED',
        status: next.status,
        equitySnapshotUsdt: round(params.equityUsdt, 2),
        dailyPnlPct: next.dailyPnlPct,
        weeklyPnlPct: next.weeklyPnlPct,
        reasonAr: next.pausedReasonAr,
      };
      next.events = [trippedEvent, ...next.events].slice(0, 50);
    }
  }

  return { nextState: next, tripped, trippedEvent };
}

/**
 * Checks whether new automated trade entry is permitted by the Circuit Breaker.
 */
export function evaluateCircuitBreakerGate(
  state: CircuitBreakerState,
  config: ThreeTraderRulesConfig,
  equityUsdt = 10000,
  now: Date | number | string = new Date()
): { allowed: boolean; status: CircuitBreakerPauseStatus; reasonAr: string } {
  const cfg = normalizeThreeTraderRulesConfig(config);
  const current = normalizeCircuitBreakerForClock(state, equityUsdt, now);

  if (current.isPaused || current.status !== 'ACTIVE') {
    return {
      allowed: false,
      status: current.status,
      reasonAr:
        current.pausedReasonAr ||
        `التداول الآلي متوقف حالياً (${current.status}) لحماية رأس المال.`,
    };
  }

  if (current.weeklyPnlPct <= -cfg.weeklyLossCapPct) {
    return {
      allowed: false,
      status: 'TRADING_PAUSED_WEEKLY_CAP',
      reasonAr: `حجب الدخول: الخسارة الأسبوعية (${current.weeklyPnlPct.toFixed(2)}%) بلغت السقف الصارم (-${cfg.weeklyLossCapPct.toFixed(2)}%).`,
    };
  }

  if (current.dailyPnlPct <= -cfg.dailyLossCapPct) {
    return {
      allowed: false,
      status: 'TRADING_PAUSED_DAILY_CAP',
      reasonAr: `حجب الدخول: الخسارة اليومية (${current.dailyPnlPct.toFixed(2)}%) بلغت السقف الصارم (-${cfg.dailyLossCapPct.toFixed(2)}%).`,
    };
  }

  return {
    allowed: true,
    status: 'ACTIVE',
    reasonAr: `القاطع الصارم نشط وآمن (يومي ${current.dailyPnlPct >= 0 ? '+' : ''}${current.dailyPnlPct.toFixed(2)}% / -${cfg.dailyLossCapPct}% · أسبوعي ${current.weeklyPnlPct >= 0 ? '+' : ''}${current.weeklyPnlPct.toFixed(2)}% / -${cfg.weeklyLossCapPct}%).`,
  };
}

/**
 * Manual pause reset — requires explicit confirmation and documented reason.
 */
export function manualResetCircuitBreaker(
  rawState: CircuitBreakerState,
  params: { confirmed: boolean; reason: string; equityUsdt?: number; now?: Date | number | string }
): { ok: boolean; nextState: CircuitBreakerState; messageAr: string } {
  const cleanReason = String(params.reason || '').trim();
  if (!params.confirmed) {
    return {
      ok: false,
      nextState: rawState,
      messageAr: 'يتطلب الاستئناف اليدوي تأكيداً صريحاً (confirmed: true).',
    };
  }
  if (cleanReason.length < 5) {
    return {
      ok: false,
      nextState: rawState,
      messageAr: 'يجب كتابة سبب واضح للاستئناف اليدوي (5 أحرف على الأقل) لتوثيقه في SQLite.',
    };
  }
  const iso = new Date(params.now ?? new Date()).toISOString();
  const prevStatus = rawState.status;
  const event: CircuitBreakerAuditEvent = {
    id: `cb_reset_${Date.now()}`,
    timestamp: iso,
    type: 'MANUAL_RESET',
    status: 'ACTIVE',
    equitySnapshotUsdt: round(params.equityUsdt ?? rawState.dailyBaseEquityUsdt ?? 10000, 2),
    dailyPnlPct: rawState.dailyPnlPct,
    weeklyPnlPct: rawState.weeklyPnlPct,
    reasonAr: `استئناف يدوي مؤكد من حالة (${prevStatus}): ${cleanReason}`,
  };
  const nextState: CircuitBreakerState = {
    ...rawState,
    status: 'ACTIVE',
    isPaused: false,
    pausedAt: null,
    pausedReasonAr: null,
    lastUpdatedAt: iso,
    events: [event, ...(rawState.events || [])].slice(0, 50),
  };
  return {
    ok: true,
    nextState,
    messageAr: 'تم استئناف التداول الآلي بتأكيد يدوي وتوثيق السبب في SQLite.',
  };
}

/**
 * HARD STOP-LOSS INVARIANT: Never allow moving/widening a stop-loss into a worse loss.
 */
export function enforceStopLossNeverWorsens(
  side: 'long' | 'short',
  currentStopLoss: number,
  proposedStopLoss: number
): { allowed: boolean; effectiveStopLoss: number; reasonAr: string } {
  const cur = Number(currentStopLoss);
  const prop = Number(proposedStopLoss);
  if (!Number.isFinite(cur) || cur <= 0 || !Number.isFinite(prop) || prop <= 0) {
    return {
      allowed: false,
      effectiveStopLoss: cur,
      reasonAr: 'قيمة وقف الخسارة غير صالحة — تم الإبقاء على الوقف الحالي.',
    };
  }
  if (side === 'long' && prop < cur - 1e-10) {
    return {
      allowed: false,
      effectiveStopLoss: cur,
      reasonAr: `ممنوع توسيع وقف الخسارة لصفقة شراء (Long): المقترح ($${prop}) أسوأ من الوقف الصارم الحالي ($${cur}).`,
    };
  }
  if (side === 'short' && prop > cur + 1e-10) {
    return {
      allowed: false,
      effectiveStopLoss: cur,
      reasonAr: `ممنوع توسيع وقف الخسارة لصفقة بيع (Short): المقترح ($${prop}) أسوأ من الوقف الصارم الحالي ($${cur}).`,
    };
  }
  return {
    allowed: true,
    effectiveStopLoss: prop,
    reasonAr: 'تحريك وقف الخسارة مقبول (في اتجاه تقليص المخاطرة فقط).',
  };
}

/**
 * Immediate Hard Stop-Loss hit detector.
 */
export function checkHardStopLossHit(
  side: 'long' | 'short',
  currentPrice: number,
  stopLossPrice: number
): { triggered: boolean; reasonAr: string } {
  const px = Number(currentPrice);
  const sl = Number(stopLossPrice);
  if (!Number.isFinite(px) || px <= 0 || !Number.isFinite(sl) || sl <= 0) {
    return { triggered: false, reasonAr: 'بيانات السعر أو الوقف غير صالحة.' };
  }
  const hit = side === 'long' ? px <= sl : px >= sl;
  return {
    triggered: hit,
    reasonAr: hit
      ? `تنفيذ قطع فوري إلزامي (Hard Stop-Loss): لامس السعر ($${px}) وقف الخسارة ($${sl}).`
      : `السعر ($${px}) ضمن هامش الأمان عن الوقف الصارم ($${sl}).`,
  };
}
