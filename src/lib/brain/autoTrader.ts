// Autonomous Paper Trader Engine (المتداول الآلي المحاكى للعقل المدبر)
// Executes and manages simulated paper positions based on deterministic BrainDecisions
// Strictly adheres to risk guards: daily loss limit, consecutive losses, and Kill Switch halt

import { BrainDecision } from './decisionTypes';
import {
  BrainAutopilotSettings,
  loadBrainSettings,
  saveBrainSettings,
  appendBrainActivity,
  addBrainAlert,
  getBrainActivityLog,
  getLocalDateString,
} from './brainStorage';

import { evaluateRegimeGate, MarketRegimeResult } from '../../../shared/regimeDetector';
import {
  calculateAtrVolatilitySizedPosition,
  evaluateCorrelationExposureCap,
  DEFAULT_MAX_CLUSTER_RISK_PCT,
} from '../../../shared/portfolioRisk';
import {
  evaluateStatisticalSignalFilter,
  DEFAULT_SIMONS_MIN_SCORE,
  StatCandleInput,
  StatisticalSignalFilterResult,
} from '../../../shared/statisticalSignalFilter';
import {
  evaluateProbabilitySizing,
  ProbabilitySizingResult,
} from '../../../shared/probabilitySizing';
import {
  CircuitBreakerState,
  DEFAULT_DAILY_LOSS_CAP_PCT,
  DEFAULT_WEEKLY_LOSS_CAP_PCT,
  enforceStopLossNeverWorsens,
  checkHardStopLossHit,
  evaluateCircuitBreakerGate,
  normalizeThreeTraderRulesConfig,
} from '../../../shared/lossCapCircuitBreaker';

export interface ConfluenceGateContext {
  netConfluenceScore: number;         // -100 to +100
  liveDataCoveragePct?: number;       // 0 to 100 — blocks auto-trade if < 50% unless explicitly overridden
  decisionTier?: string;
  hasCriticalLeverageConflict?: boolean;
  conflictTitleAr?: string;
  perCoinScores?: Record<string, { score: number; hasCriticalConflict?: boolean; tier?: string }>;
  // v4 Quant Guards (optional for full backward compatibility)
  marketRegime?: Pick<MarketRegimeResult, 'regime' | 'adx14' | 'atrPercentile90d' | 'labelAr' | 'atrPct'> | null;
  maxClusterRiskPct?: number;
  correlationSeries?: Record<string, number[]>;
  correlationDataSource?: 'live' | 'fallback';
  enforceRegimeGate?: boolean;
  enforceCorrelationCap?: boolean;
  // v6 Three-Trader Rules Layer (optional for full backward compatibility)
  enforceThreeTraderRules?: boolean;
  statCandles?: StatCandleInput[];
  simonsMinConfidenceScore?: number;
  dailyLossCapPct?: number;
  weeklyLossCapPct?: number;
  maxKellyFraction?: number;
  circuitBreakerState?: CircuitBreakerState | null;
}

export interface ThreeTraderRulesAuditSummary {
  circuitBreaker: { allowed: boolean; status: string; reasonAr: string };
  simonsFilter?: StatisticalSignalFilterResult;
  dalioSizing?: ProbabilitySizingResult;
}

export interface ConfluenceGateEvaluation {
  allowed: boolean;
  scoreUsed: number | null;
  reasonAr: string;
  riskMultiplier?: number;
  threeTraderAudit?: ThreeTraderRulesAuditSummary;
}

export interface AutoTraderEvent {
  kind: 'trade_entry' | 'profit_tp' | 'trailing_sl' | 'warning_veto' | 'trade_closed';
  coin: string;
  titleAr: string;
  messageAr: string;
  price?: number;
  pnlUsdt?: number;
  pnlR?: number;
  timestamp: number;
}

export interface BrainPosition {
  id: string;
  symbol: string;
  side: 'long' | 'short';
  entryPrice: number;
  currentPrice: number;
  quantity: number;
  initialQuantity: number;
  stopLossPrice: number;
  initialStopLossPrice: number;
  takeProfit1Price: number;
  takeProfit2Price: number;
  takeProfit3Price?: number;
  riskAmountUsdt: number;
  riskDistanceUsdt: number; // |entry - SL|
  leverage?: number;
  marketType?: 'spot' | 'futures';
  fundingPaidUsdt?: number;
  isBreakevenMoved: boolean;
  isTp1Hit: boolean;
  isTp2Hit?: boolean;
  isTp3Hit?: boolean;
  trailingStopEnabled?: boolean;
  trailingActive?: boolean;
  trailingCallbackPct?: number;
  peakPrice?: number;
  entryConfluenceScore?: number;
  entryConfluenceTier?: string;
  unrealizedPnlUsdt: number;
  unrealizedPnlR: number;
  realizedPnlUsdt: number;
  realizedPnlR: number;
  feeUsdt?: number;
  roundTripFeePct?: number;
  openedAt: number;
  updatedAt: number;
  reasoningAr: string;
  status: 'OPEN' | 'CLOSED';
  closeReason?: string;
  closedAt?: number;
}

export interface AutoTraderState {
  settings: BrainAutopilotSettings;
  equity: number;
  initialVirtualCapitalUsdt: number;
  initialDailyEquity: number;
  dailyRealizedPnlUsdt: number;
  dailyLossConsumedPct: number;
  consecutiveLosses: number;
  isHalted: boolean;
  haltReasonAr: string | null;
  openPositions: BrainPosition[];
  closedPositions: BrainPosition[];
  lastEvaluationTimestamp: number;
  killSwitchTriggered: boolean;
}

const STORAGE_KEYS = {
  POSITIONS: 'brain_paper_positions_v1',
  TRADER_STATE: 'brain_trader_state_v1',
  PAPER_BALANCE: 'ctr_paper_balance',
  INITIAL_CAPITAL: 'ctr_paper_initial_capital',
  PAPER_ORDERS: 'ctr_paper_orders',
};

export class AutoTraderEngine {
  private static instance: AutoTraderEngine;
  private state: AutoTraderState;
  private listeners: Set<() => void> = new Set();
  private eventListeners: Set<(ev: AutoTraderEvent) => void> = new Set();
  private lastVetoTimestampByCoin: Map<string, number> = new Map();
  private qualifiedBasketEnabled = false;
  private qualifiedBasketSymbols: string[] = [];

  private constructor() {
    this.state = this.loadState();
  }

  public static getInstance(): AutoTraderEngine {
    if (!AutoTraderEngine.instance) {
      AutoTraderEngine.instance = new AutoTraderEngine();
    }
    return AutoTraderEngine.instance;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeEvents(listener: (ev: AutoTraderEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  private emitEvent(ev: Omit<AutoTraderEvent, 'timestamp'>): void {
    const full: AutoTraderEvent = { ...ev, timestamp: Date.now() };
    this.eventListeners.forEach((fn) => {
      try {
        fn(full);
      } catch {}
    });
  }

  public reloadFromStorage(): void {
    this.state = this.loadState();
    this.notifyListeners();
  }

  public setQualifiedBasket(enabled: boolean, symbols: string[]): void {
    this.qualifiedBasketEnabled = Boolean(enabled);
    this.qualifiedBasketSymbols = Array.from(
      new Set((symbols || []).map((s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')).filter(Boolean))
    );
  }

  public getQualifiedBasket(): { enabled: boolean; symbols: string[] } {
    return { enabled: this.qualifiedBasketEnabled, symbols: [...this.qualifiedBasketSymbols] };
  }

  private qualifiedBasketBlockReason(coin: string): string | null {
    if (!this.qualifiedBasketEnabled) return null;
    const symbol = String(coin || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (this.qualifiedBasketSymbols.includes(symbol)) return null;
    return `العملة ${symbol} محجوبة: سلة المحاكاة الحية المؤهلة لا تشملها (${this.qualifiedBasketSymbols.join('، ') || 'لا توجد عملات مؤهلة'}).`;
  }

  private notifyListeners(): void {
    this.listeners.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  }

  private loadState(): AutoTraderState {
    const settings = loadBrainSettings();
    let equity = 10000;
    let initialVirtualCapitalUsdt = 10000;
    try {
      const savedInit = localStorage.getItem(STORAGE_KEYS.INITIAL_CAPITAL);
      if (savedInit && !isNaN(parseFloat(savedInit)) && parseFloat(savedInit) > 0) {
        initialVirtualCapitalUsdt = parseFloat(savedInit);
        equity = initialVirtualCapitalUsdt;
      }
      const savedBal = localStorage.getItem(STORAGE_KEYS.PAPER_BALANCE);
      if (savedBal && !isNaN(parseFloat(savedBal)) && parseFloat(savedBal) > 0) {
        equity = parseFloat(savedBal);
      }
    } catch {}

    let positions: BrainPosition[] = [];
    try {
      const rawPos = localStorage.getItem(STORAGE_KEYS.POSITIONS);
      if (rawPos) {
        positions = JSON.parse(rawPos);
      }
    } catch {}

    const openPositions = positions.filter((p) => p.status === 'OPEN');
    const closedPositions = positions.filter((p) => p.status === 'CLOSED');

    let savedStatePartial: any = {};
    try {
      const rawS = localStorage.getItem(STORAGE_KEYS.TRADER_STATE);
      if (rawS) savedStatePartial = JSON.parse(rawS);
    } catch {}

    // Reset daily loss if date changed (using user local timezone date)
    const todayStr = getLocalDateString(new Date());
    const lastDateStr = savedStatePartial.lastDateStr || todayStr;
    const isNewDay = todayStr !== lastDateStr;

    return {
      settings,
      equity,
      initialVirtualCapitalUsdt: savedStatePartial.initialVirtualCapitalUsdt || initialVirtualCapitalUsdt,
      initialDailyEquity: isNewDay ? equity : savedStatePartial.initialDailyEquity || equity,
      dailyRealizedPnlUsdt: isNewDay ? 0 : savedStatePartial.dailyRealizedPnlUsdt || 0,
      dailyLossConsumedPct: isNewDay ? 0 : savedStatePartial.dailyLossConsumedPct || 0,
      consecutiveLosses: isNewDay ? 0 : savedStatePartial.consecutiveLosses || 0,
      isHalted: isNewDay ? false : Boolean(savedStatePartial.isHalted),
      haltReasonAr: isNewDay ? null : savedStatePartial.haltReasonAr || null,
      openPositions,
      closedPositions: closedPositions.slice(-100),
      lastEvaluationTimestamp: Date.now(),
      killSwitchTriggered: false,
    };
  }

  private saveState(): void {
    try {
      const allPos = [...this.state.openPositions, ...this.state.closedPositions];
      localStorage.setItem(STORAGE_KEYS.POSITIONS, JSON.stringify(allPos));

      const todayStr = getLocalDateString(new Date());
      localStorage.setItem(
        STORAGE_KEYS.TRADER_STATE,
        JSON.stringify({
          lastDateStr: todayStr,
          initialVirtualCapitalUsdt: this.state.initialVirtualCapitalUsdt,
          initialDailyEquity: this.state.initialDailyEquity,
          dailyRealizedPnlUsdt: this.state.dailyRealizedPnlUsdt,
          dailyLossConsumedPct: this.state.dailyLossConsumedPct,
          consecutiveLosses: this.state.consecutiveLosses,
          isHalted: this.state.isHalted,
          haltReasonAr: this.state.haltReasonAr,
        })
      );

      // Sync paper balance & initial capital
      localStorage.setItem(STORAGE_KEYS.PAPER_BALANCE, this.state.equity.toFixed(2));
      localStorage.setItem(STORAGE_KEYS.INITIAL_CAPITAL, this.state.initialVirtualCapitalUsdt.toFixed(2));
    } catch {}
    this.notifyListeners();
  }

  public getState(): AutoTraderState {
    return { ...this.state };
  }

  public setVirtualCapital(amountUsdt: number, resetHistory: boolean = false): void {
    const cleanAmount = Math.max(50, Math.min(10000000, Number(amountUsdt) || 10000));
    this.state.equity = cleanAmount;
    this.state.initialVirtualCapitalUsdt = cleanAmount;
    this.state.initialDailyEquity = cleanAmount;
    this.state.dailyRealizedPnlUsdt = 0;
    this.state.dailyLossConsumedPct = 0;
    this.state.consecutiveLosses = 0;
    this.state.isHalted = false;
    this.state.haltReasonAr = null;
    this.state.killSwitchTriggered = false;

    if (resetHistory) {
      this.state.openPositions = [];
      this.state.closedPositions = [];
      try {
        localStorage.setItem(STORAGE_KEYS.PAPER_ORDERS, JSON.stringify([]));
      } catch {}
    }

    this.saveState();

    appendBrainActivity({
      coin: 'ALL',
      decision: 'STAY_OUT',
      confidence: 100,
      action: 'ANALYSIS',
      reasoningAr: `تحديث رأس المال الافتراضي للمحفظة الحية إلى $${cleanAmount.toLocaleString()} USDT${resetHistory ? ' مع تصفير سجل المراكز السابقة' : ''}.`,
    });

    addBrainAlert({
      coin: 'ALL',
      type: 'RISK_HALT',
      titleAr: `ضبط المبلغ الافتراضي: $${cleanAmount.toLocaleString()} USDT`,
      messageAr: `تم اعتماد رأس المال الافتراضي بقيمة $${cleanAmount.toLocaleString()} USDT لحساب أحجام الصفقات الآلية الحية.`,
      severity: 'info',
    });
  }

  public updateSettings(newSettings: Partial<BrainAutopilotSettings>): void {
    this.state.settings = { ...this.state.settings, ...newSettings };
    saveBrainSettings(this.state.settings);
    this.saveState();
  }

  public updateRiskSettings(riskPerTradePct: number, maxLeverage: number): void {
    const cleanRisk = Math.max(0.1, Math.min(10.0, Number(riskPerTradePct) || 1.0));
    const requestedLeverage = Math.max(1, Math.min(50, Math.round(Number(maxLeverage) || 3)));
    const cleanLeverage = this.state.settings.spotOnlyMode ? 1 : requestedLeverage;
    this.updateSettings({
      riskPerTradePct: cleanRisk,
      maxLeverage: cleanLeverage,
    });
    addBrainAlert({
      coin: 'ALL',
      type: 'RISK_HALT',
      titleAr: this.state.settings.spotOnlyMode
        ? `تحديث إدارة المخاطر (Spot-Only): مخاطرة ${cleanRisk}% · رافعة 1x مقفلة`
        : `تحديث إدارة المخاطر: مخاطرة ${cleanRisk}% · رافعة ${cleanLeverage}x`,
      messageAr: `تم تحديث معايير AutoRiskManager: المخاطرة لكل صفقة ${cleanRisk}%، والرافعة المالية القصوى ${cleanLeverage}x (سقف الصفقة $${(this.state.equity * cleanLeverage).toLocaleString()} USDT).`,
      severity: 'info',
    });
  }

  public setSpotOnlyMode(enabled: boolean): void {
    this.updateSettings({
      spotOnlyMode: enabled,
      maxLeverage: enabled ? 1 : Math.max(1, this.state.settings.maxLeverage || 3),
    });
    addBrainAlert({
      coin: 'ALL',
      type: 'RISK_HALT',
      titleAr: enabled ? 'تفعيل وضع السبوت الصافي (Spot-Only 1x)' : 'تفعيل وضع المشتقات (Derivatives)',
      messageAr: enabled
        ? 'تم قفل الرافعة عند 1x فقط ومنع صفقات البيع على المكشوف (Short) والتصفية ورسوم التمويل.'
        : 'تم السماح بتداول العقود والرافعة المالية ضمن حدود إدارة المخاطر المحددة.',
      severity: 'info',
    });
  }

  public toggleAutopilot(enabled: boolean): void {
    this.updateSettings({ autopilotEnabled: enabled });
    addBrainAlert({
      coin: 'ALL',
      type: 'RISK_HALT',
      titleAr: enabled ? 'تفعيل التداول الآلي الحي (Live Autopilot ON)' : 'إيقاف التداول الآلي الحي (Autopilot OFF)',
      messageAr: enabled
        ? `تم تشغيل المحرك الحي للتداول الورقي الآلي برأس مال افتراضي $${this.state.equity.toLocaleString()} USDT ومخاطرة ${this.state.settings.riskPerTradePct}% لكل صفقة.`
        : 'تم إيقاف فتح الصفقات الآلية الجديدة؛ المراكز المفتوحة ستبقى محمية بأوامر الوقف والأهداف.',
      severity: enabled ? 'success' : 'info',
    });
  }

  public triggerKillSwitchHalt(
    reasonAr: string = 'تم تفعيل زر الإيقاف الطارئ (Kill Switch)',
    currentPrices?: Record<string, number>
  ): void {
    this.state.isHalted = true;
    this.state.haltReasonAr = reasonAr;
    this.state.killSwitchTriggered = true;

    // Flatten ALL open positions immediately at the current live price
    const positionsToFlatten = [...this.state.openPositions];
    for (const pos of positionsToFlatten) {
      const exitPrice =
        currentPrices && currentPrices[pos.symbol] && currentPrices[pos.symbol] > 0
          ? currentPrices[pos.symbol]
          : pos.currentPrice;
      this.closePositionRecord(pos, exitPrice, 'kill_switch_flatten');
    }
    this.state.openPositions = [];

    this.saveState();

    appendBrainActivity({
      coin: 'ALL',
      decision: 'STAY_OUT',
      confidence: 100,
      action: 'HALT',
      reasoningAr: `تفعيل الإيقاف الطارئ وتصفية كافة المراكز المفتوحة (Kill Switch Flatten): ${reasonAr}`,
    });

    addBrainAlert({
      coin: 'ALL',
      type: 'KILL_SWITCH',
      titleAr: 'تفعيل مفتاح الإيقاف الطارئ (Kill Switch) وتصفية المراكز',
      messageAr: `تم تصفية وإغلاق كافة المراكز الورقية المفتوحة فورياً (${positionsToFlatten.length} مراكز) وحظر الأنشطة الآلية: ${reasonAr}`,
      severity: 'danger',
    });
  }

  public resetHalt(): void {
    this.state.isHalted = false;
    this.state.haltReasonAr = null;
    this.state.consecutiveLosses = 0;
    this.state.killSwitchTriggered = false;
    this.saveState();

    addBrainAlert({
      coin: 'ALL',
      type: 'RISK_HALT',
      titleAr: 'استئناف النظام بعد الإيقاف',
      messageAr: 'تمت إعادة ضبط موانع المخاطر واستئناف جاهزية التداول الآلي الورقي.',
      severity: 'info',
    });
  }

  /**
   * Position Sizing Math:
   * Risk Amount = Equity * (riskPerTradePct / 100)
   * Units = Risk Amount / |entryPrice - stopLossPrice|
   * Capped by Max Leverage (e.g. 3x or 5x equity notional) and Max Notional
   */
  public calculatePositionSize(
    entryPrice: number,
    stopLossPrice: number,
    equity: number,
    riskPct: number = this.state.settings.riskPerTradePct,
    maxNotionalPct?: number,
    maxLeverageOverride?: number
  ): {
    quantity: number;
    riskAmountUsdt: number;
    notionalUsdt: number;
    effectiveLeverage: number;
    isCapped: boolean;
  } {
    const stopDistance = Math.abs(entryPrice - stopLossPrice);
    if (stopDistance <= 0 || entryPrice <= 0 || equity <= 0) {
      return { quantity: 0, riskAmountUsdt: 0, notionalUsdt: 0, effectiveLeverage: 1, isCapped: false };
    }

    const targetRiskUsdt = equity * (riskPct / 100);
    let units = targetRiskUsdt / stopDistance;
    let notional = units * entryPrice;

    // Check leverage limit (strictly locked to 1x in Spot-Only mode)
    const rawLeverageLimit = Math.max(1, maxLeverageOverride ?? this.state.settings.maxLeverage ?? 3);
    const leverageLimit = this.state.settings.spotOnlyMode ? 1 : rawLeverageLimit;
    const maxLeverageNotional = equity * leverageLimit;

    // Backward compatibility: if maxNotionalPct was explicitly provided (e.g. from tests with 10%), respect it
    let maxAllowedNotional = maxLeverageNotional;
    if (maxNotionalPct !== undefined && maxNotionalPct > 0) {
      const explicitNotional = equity * (maxNotionalPct / 100);
      maxAllowedNotional = Math.min(maxAllowedNotional, explicitNotional);
    }

    let isCapped = false;
    if (notional > maxAllowedNotional) {
      units = maxAllowedNotional / entryPrice;
      notional = maxAllowedNotional;
      isCapped = true;
    }

    const actualRiskUsdt = units * stopDistance;
    const effectiveLeverage = equity > 0 ? Number((notional / equity).toFixed(2)) : 1;

    return {
      quantity: Number(units.toFixed(6)),
      riskAmountUsdt: Number(actualRiskUsdt.toFixed(2)),
      notionalUsdt: Number(notional.toFixed(2)),
      effectiveLeverage,
      isCapped,
    };
  }

  /**
   * Evaluate Master Confluence Entry Gate for a candidate trade decision
   */
  public evaluateConfluenceGate(
    decision: BrainDecision,
    confluenceContext?: ConfluenceGateContext | null
  ): ConfluenceGateEvaluation {
    // Hard Spot-Only guard: strictly block Short entries
    if (this.state.settings.spotOnlyMode && decision.type === 'ENTER_SHORT') {
      return {
        allowed: false,
        scoreUsed: confluenceContext?.netConfluenceScore ?? null,
        reasonAr: 'وضع السبوت فقط (Spot-Only) يمنع فتح صفقات بيع على المكشوف (Short).',
      };
    }

    const basketBlock = this.qualifiedBasketBlockReason(decision.coin);
    if (basketBlock && (decision.type === 'ENTER_LONG' || decision.type === 'ENTER_SHORT')) {
      return {
        allowed: false,
        scoreUsed: confluenceContext?.netConfluenceScore ?? null,
        reasonAr: basketBlock,
      };
    }

    // Hard Live Data Coverage guard: block auto-entry when coverage < 50% unless explicitly overridden
    if (
      confluenceContext &&
      typeof confluenceContext.liveDataCoveragePct === 'number' &&
      confluenceContext.liveDataCoveragePct < 50 &&
      !this.state.settings.allowLowCoverageAutoTrade
    ) {
      return {
        allowed: false,
        scoreUsed: confluenceContext.netConfluenceScore,
        reasonAr: `تم تعليق الدخول الآلي: نسبة التغطية الحية (${confluenceContext.liveDataCoveragePct}%) أقل من 50%. اربط مفتاح بيانات حي أو فعّل التأكيد اليدوي.`,
      };
    }

    // --- v6 Three-Trader Rules Middleware (Sequential Order: 1 -> 2 -> 3) ---
    let v6Audit: ThreeTraderRulesAuditSummary | undefined;
    let dalioMultiplier = 1.0;
    const shouldRunV6 = Boolean(
      confluenceContext?.enforceThreeTraderRules ||
        confluenceContext?.circuitBreakerState ||
        (confluenceContext?.statCandles && confluenceContext.statCandles.length > 0)
    );

    if (shouldRunV6 && confluenceContext && (decision.type === 'ENTER_LONG' || decision.type === 'ENTER_SHORT')) {
      const rulesCfg = normalizeThreeTraderRulesConfig({
        simonsMinConfidenceScore: confluenceContext.simonsMinConfidenceScore ?? DEFAULT_SIMONS_MIN_SCORE,
        dailyLossCapPct: confluenceContext.dailyLossCapPct ?? DEFAULT_DAILY_LOSS_CAP_PCT,
        weeklyLossCapPct: confluenceContext.weeklyLossCapPct ?? DEFAULT_WEEKLY_LOSS_CAP_PCT,
        maxKellyFraction: confluenceContext.maxKellyFraction ?? 0.25,
      });

      // Layer 3 (Checked First): Loss-Cap Circuit Breaker (Daily -2% / Weekly -5%)
      const cbGate = confluenceContext.circuitBreakerState
        ? evaluateCircuitBreakerGate(
            confluenceContext.circuitBreakerState,
            rulesCfg,
            this.state.equity
          )
        : this.state.dailyLossConsumedPct >= rulesCfg.dailyLossCapPct
        ? {
            allowed: false,
            status: 'TRADING_PAUSED_DAILY_CAP',
            reasonAr: `توقف إجباري (سقف الخسارة اليومي): استُهلك ${this.state.dailyLossConsumedPct.toFixed(2)}% ≥ ${rulesCfg.dailyLossCapPct}%.`,
          }
        : {
            allowed: true,
            status: 'ACTIVE',
            reasonAr: `القاطع الصارم نشط وآمن (استهلاك اليوم ${this.state.dailyLossConsumedPct.toFixed(2)}% / -${rulesCfg.dailyLossCapPct}%).`,
          };

      v6Audit = { circuitBreaker: cbGate };

      if (!cbGate.allowed) {
        return {
          allowed: false,
          scoreUsed: confluenceContext.netConfluenceScore,
          reasonAr: cbGate.reasonAr,
          riskMultiplier: 0,
          threeTraderAudit: v6Audit,
        };
      }

      // Layer 1: Jim Simons Statistical Signal Filter (0..100, default >= 65)
      if (confluenceContext.statCandles) {
        const simonsRes = evaluateStatisticalSignalFilter({
          candles: confluenceContext.statCandles,
          direction: decision.type,
          minConfidenceScore: rulesCfg.simonsMinConfidenceScore,
        });
        v6Audit.simonsFilter = simonsRes;
        if (!simonsRes.allowed) {
          return {
            allowed: false,
            scoreUsed: confluenceContext.netConfluenceScore,
            reasonAr: simonsRes.reasonAr,
            riskMultiplier: 0,
            threeTraderAudit: v6Audit,
          };
        }

        // Layer 2: Ray Dalio Multi-Scenario Probability-Weighted Sizing
        const stopDist = Math.abs((decision.entryPrice || decision.currentPrice) - (decision.stopLossPrice || 0));
        const openRisk = this.state.openPositions.map((p) => ({
          symbol: p.symbol,
          riskPct:
            this.state.equity > 0 && p.riskAmountUsdt > 0
              ? (p.riskAmountUsdt / this.state.equity) * 100
              : this.state.settings.riskPerTradePct,
        }));
        const dalioRes = evaluateProbabilitySizing({
          direction: decision.type,
          regime: confluenceContext.marketRegime?.regime ?? null,
          atrPercentile90d: confluenceContext.marketRegime?.atrPercentile90d,
          statConfidenceScore: simonsRes.statConfidenceScore,
          rewardToRisk: decision.riskRewardRatio || 2.0,
          baseRiskPct: this.state.settings.riskPerTradePct,
          maxKellyFraction: rulesCfg.maxKellyFraction,
          equity: this.state.equity,
          entryPrice: decision.entryPrice || decision.currentPrice,
          stopLossPrice: stopDist > 0 ? decision.stopLossPrice : undefined,
          atrPct: confluenceContext.marketRegime?.atrPct,
          maxLeverage: this.state.settings.spotOnlyMode ? 1 : this.state.settings.maxLeverage ?? 3,
          openPositions: openRisk,
          candidateSymbol: decision.coin,
          maxClusterRiskPct: confluenceContext.maxClusterRiskPct ?? DEFAULT_MAX_CLUSTER_RISK_PCT,
          returnSeries: confluenceContext.correlationSeries,
        });
        v6Audit.dalioSizing = dalioRes;
        if (!dalioRes.allowed) {
          return {
            allowed: false,
            scoreUsed: confluenceContext.netConfluenceScore,
            reasonAr: dalioRes.reasonAr,
            riskMultiplier: 0,
            threeTraderAudit: v6Audit,
          };
        }
        dalioMultiplier = dalioRes.allocationMultiplier;
      }
    }

    // v4 Market Regime Gate: blocks trend auto-entries in RANGING_CHOP & halves risk in HIGH_VOL_CRASH
    let regimeRiskMultiplier = 1.0;
    if (confluenceContext?.enforceRegimeGate && confluenceContext.marketRegime) {
      const regGate = evaluateRegimeGate(confluenceContext.marketRegime, decision.type);
      if (!regGate.allowed) {
        return {
          allowed: false,
          scoreUsed: confluenceContext.netConfluenceScore,
          reasonAr: regGate.reasonAr,
          riskMultiplier: 0,
        };
      }
      regimeRiskMultiplier = regGate.riskMultiplier;
    }

    // v4 Correlation Exposure Cap: treat assets correlated > 0.80 as one risk cluster (default <= 3%)
    if (confluenceContext?.enforceCorrelationCap) {
      const openRisk = this.state.openPositions.map((p) => ({
        symbol: p.symbol,
        riskPct:
          this.state.equity > 0 && p.riskAmountUsdt > 0
            ? (p.riskAmountUsdt / this.state.equity) * 100
            : this.state.settings.riskPerTradePct,
      }));
      const corrEval = evaluateCorrelationExposureCap({
        openPositions: openRisk,
        candidateSymbol: decision.coin,
        candidateRiskPct: this.state.settings.riskPerTradePct * regimeRiskMultiplier,
        maxClusterRiskPct: confluenceContext.maxClusterRiskPct ?? DEFAULT_MAX_CLUSTER_RISK_PCT,
        returnSeries: confluenceContext.correlationSeries,
      });
      if (!corrEval.allowed) {
        return {
          allowed: false,
          scoreUsed: confluenceContext.netConfluenceScore,
          reasonAr: corrEval.reasonAr,
          riskMultiplier: 0,
        };
      }
    }

    // Combine v4 regime multiplier and v6 Dalio probability multiplier (strictly take smallest safe multiplier)
    const combinedRiskMultiplier = Number(Math.min(regimeRiskMultiplier, dalioMultiplier).toFixed(3));

    if (!this.state.settings.confluenceGateEnabled || !confluenceContext) {
      return {
        allowed: true,
        scoreUsed: confluenceContext?.netConfluenceScore ?? null,
        reasonAr: 'بوابة التوافق غير مفعّلة أو لم تُمرَّر بيانات توافق؛ السماح بالدخول.',
        riskMultiplier: combinedRiskMultiplier,
        threeTraderAudit: v6Audit,
      };
    }

    const coinOverride = confluenceContext.perCoinScores?.[decision.coin.toUpperCase()];
    const score = coinOverride ? coinOverride.score : confluenceContext.netConfluenceScore;
    const hasConflict = Boolean(
      coinOverride?.hasCriticalConflict ?? confluenceContext.hasCriticalLeverageConflict
    );

    if (decision.type === 'ENTER_LONG') {
      if (this.state.settings.vetoOnLeverageConflict && hasConflict) {
        return {
          allowed: false,
          scoreUsed: score,
          reasonAr: `رفض بوابة التوافق (فيتو رافعة): ${confluenceContext.conflictTitleAr || 'صعود مدفوع بالرافعة المالية - خطر تصفية'}.`,
          threeTraderAudit: v6Audit,
        };
      }
      const minLong = this.state.settings.minConfluenceLongScore ?? 15;
      if (score < minLong) {
        return {
          allowed: false,
          scoreUsed: score,
          reasonAr: `رفض بوابة التوافق لـ ${decision.coin}: نقاط التوافق (${score >= 0 ? '+' : ''}${score.toFixed(1)}) أقل من الحد الأدنى للشراء (+${minLong}).`,
          threeTraderAudit: v6Audit,
        };
      }
      return {
        allowed: true,
        scoreUsed: score,
        reasonAr: `موافقة بوابة التوافق للشراء (${score >= 0 ? '+' : ''}${score.toFixed(1)} ≥ +${minLong}).`,
        riskMultiplier: combinedRiskMultiplier,
        threeTraderAudit: v6Audit,
      };
    }

    if (decision.type === 'ENTER_SHORT') {
      const maxShort = this.state.settings.maxConfluenceShortScore ?? -15;
      if (score > maxShort) {
        return {
          allowed: false,
          scoreUsed: score,
          reasonAr: `رفض بوابة التوافق لـ ${decision.coin}: نقاط التوافق (${score >= 0 ? '+' : ''}${score.toFixed(1)}) أعلى من سقف البيع (${maxShort}).`,
          threeTraderAudit: v6Audit,
        };
      }
      return {
        allowed: true,
        scoreUsed: score,
        reasonAr: `موافقة بوابة التوافق للبيع (${score.toFixed(1)} ≤ ${maxShort}).`,
        riskMultiplier: combinedRiskMultiplier,
        threeTraderAudit: v6Audit,
      };
    }

    return {
      allowed: true,
      scoreUsed: score,
      reasonAr: 'لا يوجد دخول جديد.',
      riskMultiplier: combinedRiskMultiplier,
      threeTraderAudit: v6Audit,
    };
  }

  /**
   * Run full evaluation cycle over an array of decisions
   */
  public processDecisionsCycle(
    decisions: BrainDecision[],
    confluenceContext?: ConfluenceGateContext | null
  ): void {
    this.state.lastEvaluationTimestamp = Date.now();

    // 1. Manage Existing Open Positions (Breakeven, Trailing SL, TP1/TP2/TP3, SL)
    this.manageOpenPositions(decisions);

    // 2. Check Risk Guards before entering new positions
    if (!this.state.settings.autopilotEnabled) {
      this.saveState();
      return;
    }

    if (this.state.killSwitchTriggered) {
      this.saveState();
      return;
    }

    // Check Daily Loss Limit (default 3%)
    if (this.state.dailyLossConsumedPct >= this.state.settings.maxDailyLossPct) {
      if (!this.state.isHalted) {
        this.state.isHalted = true;
        this.state.haltReasonAr = `تجاوز سقف الخسارة اليومية المسموح (${this.state.dailyLossConsumedPct.toFixed(1)}% ≥ ${this.state.settings.maxDailyLossPct}%). حظر الدخول حتى نهاية اليوم.`;
        this.saveState();

        appendBrainActivity({
          coin: 'ALL',
          decision: 'STAY_OUT',
          confidence: 100,
          action: 'HALT',
          reasoningAr: this.state.haltReasonAr,
        });

        addBrainAlert({
          coin: 'ALL',
          type: 'RISK_HALT',
          titleAr: 'إيقاف التداول: سقف الخسارة اليومي',
          messageAr: this.state.haltReasonAr,
          severity: 'danger',
        });
      }
      return;
    }

    // Check Consecutive Losses Limit (default 3)
    if (this.state.consecutiveLosses >= this.state.settings.maxConsecutiveLosses) {
      if (!this.state.isHalted) {
        this.state.isHalted = true;
        this.state.haltReasonAr = `تتابع ${this.state.consecutiveLosses} صفقات خاسرة متتالية (الحد: ${this.state.settings.maxConsecutiveLosses}). إيقاف الدخول لفترة تهدئة وانضباط.`;
        this.saveState();

        appendBrainActivity({
          coin: 'ALL',
          decision: 'STAY_OUT',
          confidence: 100,
          action: 'HALT',
          reasoningAr: this.state.haltReasonAr,
        });

        addBrainAlert({
          coin: 'ALL',
          type: 'RISK_HALT',
          titleAr: 'إيقاف التداول: تتابع الخسائر',
          messageAr: this.state.haltReasonAr,
          severity: 'warning',
        });
      }
      return;
    }

    // 3. Process New Actionable Entries (with Master Confluence Gate)
    for (const d of decisions) {
      if (!d.isActionable) continue;
      if (d.type !== 'ENTER_LONG' && d.type !== 'ENTER_SHORT') continue;

      // Prevent duplicate position on same coin (No Pyramiding rule)
      const existing = this.state.openPositions.find((p) => p.symbol === d.coin);
      if (existing) continue;

      // Master Confluence Gate filter
      const gate = this.evaluateConfluenceGate(d, confluenceContext);
      if (!gate.allowed) {
        const now = Date.now();
        const prevLog = this.lastVetoTimestampByCoin.get(d.coin) || 0;
        if (now - prevLog > 60000) {
          this.lastVetoTimestampByCoin.set(d.coin, now);
          appendBrainActivity({
            coin: d.coin,
            decision: 'STAY_OUT',
            confidence: d.confidence,
            action: 'CONFLUENCE_VETO',
            reasoningAr: gate.reasonAr,
          });
          addBrainAlert({
            coin: d.coin,
            type: 'CONFLUENCE_VETO',
            titleAr: `حجب دخول آلي (${d.coin}) عبر بوابة التوافق`,
            messageAr: gate.reasonAr,
            severity: 'warning',
          });
          this.emitEvent({
            kind: 'warning_veto',
            coin: d.coin,
            titleAr: `بوابة التوافق حجبت دخول ${d.coin}`,
            messageAr: gate.reasonAr,
            price: d.currentPrice,
          });
        }
        continue;
      }

      // Execute Open Position (scaled by Market Regime riskMultiplier & ATR volatility when provided)
      const regimeMult = gate.riskMultiplier ?? 1.0;
      const atrPct = confluenceContext?.marketRegime?.atrPct;
      this.executeNewPaperPosition(
        d,
        gate.scoreUsed ?? undefined,
        confluenceContext?.decisionTier,
        regimeMult,
        atrPct
      );
    }

    this.saveState();
  }

  public executeDecisionNow(
    decision: BrainDecision,
    confluenceContext?: ConfluenceGateContext | null,
    bypassConfluenceGate: boolean = false
  ): { opened: boolean; messageAr: string } {
    if (this.state.isHalted || this.state.killSwitchTriggered) {
      return {
        opened: false,
        messageAr: this.state.haltReasonAr || 'النظام في حالة إيقاف حماية للمخاطر؛ قم باستئناف النظام أولاً.',
      };
    }
    if (decision.type !== 'ENTER_LONG' && decision.type !== 'ENTER_SHORT') {
      return {
        opened: false,
        messageAr: `القرار الحالي لعملة ${decision.coin} هو "لا تدخل" (${decision.blockedReasonAr || 'انتظار توافق الشروط'}).`,
      };
    }
    if (this.state.settings.spotOnlyMode && decision.type === 'ENTER_SHORT') {
      return {
        opened: false,
        messageAr: 'وضع السبوت فقط (Spot-Only) يمنع فتح صفقات بيع على المكشوف (Short).',
      };
    }
    const basketBlock = this.qualifiedBasketBlockReason(decision.coin);
    if (basketBlock) {
      return { opened: false, messageAr: basketBlock };
    }
    const existing = this.state.openPositions.find((p) => p.symbol === decision.coin);
    if (existing) {
      return {
        opened: false,
        messageAr: `يوجد مركز افتراضي مفتوح بالفعل على ${decision.coin}.`,
      };
    }

    let gateScore: number | undefined;
    if (!bypassConfluenceGate && confluenceContext) {
      const gate = this.evaluateConfluenceGate(decision, confluenceContext);
      gateScore = gate.scoreUsed ?? undefined;
      if (!gate.allowed) {
        return {
          opened: false,
          messageAr: gate.reasonAr,
        };
      }
    } else if (confluenceContext) {
      gateScore =
        confluenceContext.perCoinScores?.[decision.coin.toUpperCase()]?.score ??
        confluenceContext.netConfluenceScore;
    }

    this.executeNewPaperPosition(decision, gateScore, confluenceContext?.decisionTier);
    this.saveState();
    return {
      opened: true,
      messageAr: `تم فتح صفقة افتراضية حية على ${decision.coin} (${decision.type === 'ENTER_LONG' ? 'شراء' : 'بيع'}) بنجاح.`,
    };
  }

  private executeNewPaperPosition(
    decision: BrainDecision,
    entryConfluenceScore?: number,
    entryConfluenceTier?: string,
    regimeRiskMultiplier = 1.0,
    atrPct?: number
  ): void {
    const entryPrice = decision.entryPrice || decision.currentPrice;
    const side = decision.type === 'ENTER_LONG' ? 'long' : 'short';
    const stopLossPrice =
      decision.stopLossPrice || (side === 'long' ? entryPrice * 0.96 : entryPrice * 1.04);
    const riskDist = Math.abs(entryPrice - stopLossPrice);
    const tp1 =
      decision.takeProfit1Price ||
      (side === 'long' ? entryPrice + riskDist * 1.5 : entryPrice - riskDist * 1.5);
    const tp2 =
      decision.takeProfit2Price ||
      (side === 'long' ? entryPrice + riskDist * 2.5 : entryPrice - riskDist * 2.5);
    const tp3Mult = Math.max(2.6, this.state.settings.tp3RMultiple || 3.5);
    const tp3 =
      side === 'long'
        ? Number((entryPrice + riskDist * tp3Mult).toFixed(6))
        : Number((entryPrice - riskDist * tp3Mult).toFixed(6));

    const effectiveRiskPct = this.state.settings.riskPerTradePct * Math.max(0.1, Math.min(1, regimeRiskMultiplier));
    let sizing = this.calculatePositionSize(
      entryPrice,
      stopLossPrice,
      this.state.equity,
      effectiveRiskPct
    );
    if (atrPct && atrPct > 0) {
      const volSized = calculateAtrVolatilitySizedPosition({
        equity: this.state.equity,
        baseRiskPct: this.state.settings.riskPerTradePct,
        entryPrice,
        stopLossPrice,
        atrPct,
        maxLeverage: this.state.settings.spotOnlyMode ? 1 : this.state.settings.maxLeverage ?? 3,
        regimeRiskMultiplier,
      });
      if (volSized.units > 0 && volSized.units < sizing.quantity) {
        sizing = {
          quantity: volSized.units,
          riskAmountUsdt: volSized.adjustedRiskUsdt,
          notionalUsdt: volSized.notionalUsdt,
          effectiveLeverage: volSized.effectiveLeverage,
          isCapped: volSized.isCappedByLeverage,
        };
      }
    }
    if (sizing.quantity <= 0) return;

    const posId = `pos_brain_${decision.coin}_${Date.now()}`;

    const newPos: BrainPosition = {
      id: posId,
      symbol: decision.coin,
      side,
      entryPrice,
      currentPrice: entryPrice,
      quantity: sizing.quantity,
      initialQuantity: sizing.quantity,
      stopLossPrice,
      initialStopLossPrice: stopLossPrice,
      takeProfit1Price: tp1,
      takeProfit2Price: tp2,
      takeProfit3Price: tp3,
      riskAmountUsdt: sizing.riskAmountUsdt,
      riskDistanceUsdt: riskDist,
      leverage: this.state.settings.spotOnlyMode ? 1 : sizing.effectiveLeverage,
      marketType: this.state.settings.spotOnlyMode ? 'spot' : 'futures',
      fundingPaidUsdt: 0, // Strictly zero in Spot-Only mode
      isBreakevenMoved: false,
      isTp1Hit: false,
      isTp2Hit: false,
      isTp3Hit: false,
      trailingStopEnabled: Boolean(this.state.settings.trailingStopEnabled),
      trailingActive: false,
      trailingCallbackPct: this.state.settings.trailingCallbackPct || 1.2,
      peakPrice: entryPrice,
      entryConfluenceScore,
      entryConfluenceTier,
      unrealizedPnlUsdt: 0,
      unrealizedPnlR: 0,
      realizedPnlUsdt: 0,
      realizedPnlR: 0,
      openedAt: Date.now(),
      updatedAt: Date.now(),
      reasoningAr: decision.reasoningAr,
      status: 'OPEN',
    };

    this.state.openPositions.push(newPos);

    // Sync to paper trading storage
    this.syncToPaperOrders(newPos, 'OPEN');

    // Append to append-only log
    appendBrainActivity({
      coin: decision.coin,
      decision: decision.type,
      confidence: decision.confidence,
      action: decision.type === 'ENTER_LONG' ? 'ENTER_LONG' : 'ENTER_SHORT',
      reasoningAr:
        entryConfluenceScore !== undefined
          ? `${decision.reasoningAr} [توافق الدخول: ${entryConfluenceScore >= 0 ? '+' : ''}${entryConfluenceScore.toFixed(1)}]`
          : decision.reasoningAr,
      entryPrice,
      confluenceCount: decision.confluenceCount,
      confluenceGroups: decision.confluenceGroups,
    });

    // Fire Alert
    addBrainAlert({
      coin: decision.coin,
      type: 'TRADE_OPENED',
      titleAr: `فتح صفقة ورقية جديدة: ${decision.coin} (${side === 'long' ? 'شراء' : 'بيع'})`,
      messageAr: `تم فتح مركز ${side === 'long' ? 'شراء' : 'بيع'} بحجم ${sizing.quantity} بسعر $${entryPrice} ووقف $${stopLossPrice} (مخاطرة $${sizing.riskAmountUsdt} USDT).`,
      severity: 'success',
    });

    this.emitEvent({
      kind: 'trade_entry',
      coin: decision.coin,
      titleAr: `دخول آلي جديد: ${decision.coin} (${side === 'long' ? 'شراء Long' : 'بيع Short'})`,
      messageAr: `الدخول $${entryPrice} · الوقف $${stopLossPrice} · TP1 $${tp1} · مخاطرة $${sizing.riskAmountUsdt}`,
      price: entryPrice,
    });
  }

  private manageOpenPositions(decisions: BrainDecision[]): void {
    const decisionMap = new Map(decisions.map((d) => [d.coin, d]));
    const updatedPositions: BrainPosition[] = [];

    for (const pos of this.state.openPositions) {
      const decision = decisionMap.get(pos.symbol);
      const curPrice = decision ? decision.currentPrice : pos.currentPrice;
      pos.currentPrice = curPrice;
      pos.updatedAt = Date.now();

      // Update Watermark Peak Price (highest for long, lowest for short)
      if (pos.side === 'long') {
        pos.peakPrice = Math.max(pos.peakPrice ?? pos.entryPrice, curPrice);
      } else {
        pos.peakPrice = Math.min(pos.peakPrice ?? pos.entryPrice, curPrice);
      }

      // Calculate Current PnL (net of round-trip trading costs / slippage)
      const feeRate =
        (this.state.settings.roundTripFeePct !== undefined
          ? this.state.settings.roundTripFeePct
          : 0.25) / 100;
      const priceDiff =
        pos.side === 'long' ? curPrice - pos.entryPrice : pos.entryPrice - curPrice;
      const grossUnrealizedUsdt = priceDiff * pos.quantity;
      const estUnrealizedFee =
        (pos.quantity * pos.entryPrice + pos.quantity * curPrice) * (feeRate / 2);
      const unrealizedUsdt = grossUnrealizedUsdt - estUnrealizedFee;
      const unrealizedR = pos.riskAmountUsdt > 0 ? unrealizedUsdt / pos.riskAmountUsdt : 0;
      // Price-based R multiple (independent of partial closes so trailing activation stays accurate)
      const priceR =
        pos.riskDistanceUsdt > 0 ? priceDiff / pos.riskDistanceUsdt : unrealizedR;

      pos.unrealizedPnlUsdt = Number(unrealizedUsdt.toFixed(2));
      pos.unrealizedPnlR = Number(unrealizedR.toFixed(2));

      // 1. Move SL to Breakeven at +moveSlToBreakevenAtR
      if (!pos.isBreakevenMoved && priceR >= this.state.settings.moveSlToBreakevenAtR) {
        pos.isBreakevenMoved = true;
        if (
          (pos.side === 'long' && pos.entryPrice > pos.stopLossPrice) ||
          (pos.side === 'short' && pos.entryPrice < pos.stopLossPrice)
        ) {
          pos.stopLossPrice = pos.entryPrice;
        }

        appendBrainActivity({
          coin: pos.symbol,
          decision: 'STAY_OUT',
          confidence: 90,
          action: 'MOVE_SL_BREAKEVEN',
          reasoningAr: `تأمين الصفقة: تم تحريك وقف الخسارة إلى نقطة الدخول ($${pos.entryPrice}) بعد بلوغ ربح +${priceR.toFixed(1)}R.`,
          entryPrice: pos.entryPrice,
          pnlR: pos.unrealizedPnlR,
        });

        addBrainAlert({
          coin: pos.symbol,
          type: 'SL_BREAKEVEN',
          titleAr: `تأمين الصفقة (${pos.symbol}): وقف الخسارة عند الدخول`,
          messageAr: `بلغت الصفقة أرباح +${priceR.toFixed(1)}R؛ تم تحريك الوقف إلى نقطة الدخول لحماية رأس المال.`,
          severity: 'info',
        });
      }

      // 1B. Dynamic Monotonic Trailing Stop-Loss (ratchets strictly in profit direction)
      const trailingEnabled =
        pos.trailingStopEnabled ?? Boolean(this.state.settings.trailingStopEnabled);
      const activationR = this.state.settings.trailingActivationR ?? 1.0;
      const callbackPct = Math.max(
        0.2,
        Math.min(10, pos.trailingCallbackPct ?? this.state.settings.trailingCallbackPct ?? 1.2)
      );
      if (trailingEnabled && (pos.trailingActive || priceR >= activationR)) {
        const wasActive = Boolean(pos.trailingActive);
        pos.trailingActive = true;
        const candidateSl =
          pos.side === 'long'
            ? Number((pos.peakPrice * (1 - callbackPct / 100)).toFixed(6))
            : Number((pos.peakPrice * (1 + callbackPct / 100)).toFixed(6));

        const improved =
          pos.side === 'long'
            ? candidateSl > pos.stopLossPrice * 1.0001
            : candidateSl < pos.stopLossPrice * 0.9999;

        if (improved) {
          pos.stopLossPrice = candidateSl;
          if (!wasActive) {
            appendBrainActivity({
              coin: pos.symbol,
              decision: 'STAY_OUT',
              confidence: 92,
              action: 'TRAILING_SL',
              reasoningAr: `تفعيل الوقف المتحرك (Trailing SL ${callbackPct}%) لـ ${pos.symbol} عند $${candidateSl} لحماية الأرباح العائمة.`,
              entryPrice: pos.entryPrice,
              pnlR: pos.unrealizedPnlR,
            });
            addBrainAlert({
              coin: pos.symbol,
              type: 'TRAILING_SL',
              titleAr: `تفعيل الوقف المتحرك (${pos.symbol})`,
              messageAr: `تم رفع الوقف المتحرك إلى $${candidateSl} بنسبة تتبع ${callbackPct}% خلف القمة.`,
              severity: 'info',
            });
            this.emitEvent({
              kind: 'trailing_sl',
              coin: pos.symbol,
              titleAr: `وقف متحرك نشط (${pos.symbol})`,
              messageAr: `تحرك الوقف إلى $${candidateSl} (تتبع ${callbackPct}%).`,
              price: candidateSl,
            });
          }
        }
      }

      // 2. Partial Take Profit Tiers (3-Tier TP1/TP2/TP3 when multiTierTpEnabled, else classic 2-Tier 50%/100%)
      const useMultiTier = Boolean(this.state.settings.multiTierTpEnabled && pos.takeProfit3Price);
      const tp1Frac = useMultiTier
        ? Math.max(0.1, Math.min(0.8, (this.state.settings.tp1ClosePct || 40) / 100))
        : 0.5;

      // 2A. TP1 Partial Close
      if (
        this.state.settings.takePartialProfitAtTp1 &&
        !pos.isTp1Hit &&
        ((pos.side === 'long' && curPrice >= pos.takeProfit1Price) ||
          (pos.side === 'short' && curPrice <= pos.takeProfit1Price))
      ) {
        pos.isTp1Hit = true;
        const closeQty = Number((pos.initialQuantity * tp1Frac).toFixed(6));
        const actualCloseQty = Math.min(pos.quantity, closeQty);
        const grossPartialUsdt =
          (pos.side === 'long'
            ? pos.takeProfit1Price - pos.entryPrice
            : pos.entryPrice - pos.takeProfit1Price) * actualCloseQty;
        const partialFee =
          (actualCloseQty * pos.entryPrice + actualCloseQty * pos.takeProfit1Price) * (feeRate / 2);
        const netPartialUsdt = grossPartialUsdt - partialFee;
        const partialPnlR = pos.riskAmountUsdt > 0 ? netPartialUsdt / pos.riskAmountUsdt : 0;

        pos.quantity = Math.max(0, Number((pos.quantity - actualCloseQty).toFixed(6)));
        pos.feeUsdt = Number(((pos.feeUsdt || 0) + partialFee).toFixed(4));
        pos.realizedPnlUsdt = Number((pos.realizedPnlUsdt + netPartialUsdt).toFixed(2));
        pos.realizedPnlR = Number((pos.realizedPnlR + partialPnlR).toFixed(2));
        this.state.equity += netPartialUsdt;
        this.state.dailyRealizedPnlUsdt += netPartialUsdt;

        const pctDisplay = Math.round(tp1Frac * 100);
        appendBrainActivity({
          coin: pos.symbol,
          decision: 'STAY_OUT',
          confidence: 88,
          action: 'PARTIAL_TP',
          reasoningAr: `جني أرباح جزئي TP1 (${pctDisplay}%) لـ ${pos.symbol} عند $${pos.takeProfit1Price} بربح صافٍ +$${netPartialUsdt.toFixed(2)} USDT.`,
          exitPrice: pos.takeProfit1Price,
          pnlR: partialPnlR,
          pnlUsdt: netPartialUsdt,
          feeUsdt: partialFee,
          netPnlUsdt: netPartialUsdt,
        });

        addBrainAlert({
          coin: pos.symbol,
          type: 'TRADE_CLOSED',
          titleAr: `تحقق الهدف الأول TP1 (${pos.symbol}) — جني ${pctDisplay}%`,
          messageAr: `تم جني ${pctDisplay}% عند $${pos.takeProfit1Price} بربح صافٍ +$${netPartialUsdt.toFixed(2)} USDT.`,
          severity: 'success',
        });

        this.emitEvent({
          kind: 'profit_tp',
          coin: pos.symbol,
          titleAr: `جني أرباح TP1 (${pos.symbol})`,
          messageAr: `أُغلق ${pctDisplay}% عند $${pos.takeProfit1Price} بربح +$${netPartialUsdt.toFixed(2)}`,
          price: pos.takeProfit1Price,
          pnlUsdt: netPartialUsdt,
          pnlR: partialPnlR,
        });
      }

      // 2B. TP2 Partial Close (only when 3-Tier Multi-TP is enabled and quantity remains)
      if (
        useMultiTier &&
        !pos.isTp2Hit &&
        pos.quantity > 0 &&
        ((pos.side === 'long' && curPrice >= pos.takeProfit2Price) ||
          (pos.side === 'short' && curPrice <= pos.takeProfit2Price))
      ) {
        pos.isTp2Hit = true;
        const tp2Frac = Math.max(0.1, Math.min(0.8, (this.state.settings.tp2ClosePct || 35) / 100));
        const desiredQty = Number((pos.initialQuantity * tp2Frac).toFixed(6));
        const actualCloseQty = Math.min(pos.quantity, desiredQty);
        const grossPartialUsdt =
          (pos.side === 'long'
            ? pos.takeProfit2Price - pos.entryPrice
            : pos.entryPrice - pos.takeProfit2Price) * actualCloseQty;
        const partialFee =
          (actualCloseQty * pos.entryPrice + actualCloseQty * pos.takeProfit2Price) * (feeRate / 2);
        const netPartialUsdt = grossPartialUsdt - partialFee;
        const partialPnlR = pos.riskAmountUsdt > 0 ? netPartialUsdt / pos.riskAmountUsdt : 0;

        pos.quantity = Math.max(0, Number((pos.quantity - actualCloseQty).toFixed(6)));
        pos.feeUsdt = Number(((pos.feeUsdt || 0) + partialFee).toFixed(4));
        pos.realizedPnlUsdt = Number((pos.realizedPnlUsdt + netPartialUsdt).toFixed(2));
        pos.realizedPnlR = Number((pos.realizedPnlR + partialPnlR).toFixed(2));
        this.state.equity += netPartialUsdt;
        this.state.dailyRealizedPnlUsdt += netPartialUsdt;

        const pctDisplay = Math.round(tp2Frac * 100);
        appendBrainActivity({
          coin: pos.symbol,
          decision: 'STAY_OUT',
          confidence: 92,
          action: 'TP2_PARTIAL',
          reasoningAr: `جني أرباح جزئي TP2 (${pctDisplay}%) لـ ${pos.symbol} عند $${pos.takeProfit2Price} بربح صافٍ +$${netPartialUsdt.toFixed(2)} USDT؛ المتبقي يستهدف TP3.`,
          exitPrice: pos.takeProfit2Price,
          pnlR: partialPnlR,
          pnlUsdt: netPartialUsdt,
          feeUsdt: partialFee,
          netPnlUsdt: netPartialUsdt,
        });

        addBrainAlert({
          coin: pos.symbol,
          type: 'TRADE_CLOSED',
          titleAr: `تحقق الهدف الثاني TP2 (${pos.symbol}) — جني ${pctDisplay}%`,
          messageAr: `تم جني ${pctDisplay}% عند $${pos.takeProfit2Price} بربح صافٍ +$${netPartialUsdt.toFixed(2)} USDT.`,
          severity: 'success',
        });

        this.emitEvent({
          kind: 'profit_tp',
          coin: pos.symbol,
          titleAr: `جني أرباح TP2 (${pos.symbol})`,
          messageAr: `أُغلق ${pctDisplay}% عند $${pos.takeProfit2Price} بربح +$${netPartialUsdt.toFixed(2)}`,
          price: pos.takeProfit2Price,
          pnlUsdt: netPartialUsdt,
          pnlR: partialPnlR,
        });
      }

      // 3. Check Immediate Hard Stop-Loss / Trailing SL Hit (Layer 3 invariant)
      const isSlHit = checkHardStopLossHit(pos.side, curPrice, pos.stopLossPrice).triggered;

      // 4. Check Final Target Hit (TP3 if multi-tier enabled, else TP2)
      const isTp2FullExit =
        !useMultiTier &&
        (pos.side === 'long' ? curPrice >= pos.takeProfit2Price : curPrice <= pos.takeProfit2Price);
      const isTp3Hit =
        useMultiTier &&
        Boolean(pos.takeProfit3Price) &&
        (pos.side === 'long'
          ? curPrice >= (pos.takeProfit3Price as number)
          : curPrice <= (pos.takeProfit3Price as number));

      // 5. Check Explicit EXIT Decision from Brain
      const isExitDecision = decision && decision.type === 'EXIT';

      if (isSlHit || isTp2FullExit || isTp3Hit || isExitDecision || pos.quantity <= 0) {
        let closeReason = 'manual';
        let exitPrice = curPrice;

        if (isTp3Hit) {
          pos.isTp3Hit = true;
          closeReason = 'take_profit_3';
          exitPrice = pos.takeProfit3Price as number;
        } else if (isTp2FullExit) {
          pos.isTp2Hit = true;
          closeReason = 'take_profit_2';
          exitPrice = pos.takeProfit2Price;
        } else if (isSlHit) {
          closeReason = pos.trailingActive
            ? 'trailing_stop'
            : pos.isBreakevenMoved
            ? 'breakeven_sl'
            : 'stop_loss';
          exitPrice = pos.stopLossPrice;
        } else if (isExitDecision) {
          closeReason = 'brain_signal_exit';
          exitPrice = curPrice;
        }

        this.closePositionRecord(pos, exitPrice, closeReason);
      } else {
        updatedPositions.push(pos);
      }
    }

    this.state.openPositions = updatedPositions;
  }

  public closePositionManually(positionId: string): boolean {
    const pos = this.state.openPositions.find((p) => p.id === positionId);
    if (!pos) return false;

    this.closePositionRecord(pos, pos.currentPrice, 'manual_override');
    this.state.openPositions = this.state.openPositions.filter((p) => p.id !== positionId);
    this.saveState();
    return true;
  }

  /**
   * Layer 3 Hard Stop-Loss Invariant:
   * Never allows widening/moving a stop-loss into a worse loss.
   */
  public updatePositionStopLoss(
    positionId: string,
    proposedStopLoss: number
  ): { allowed: boolean; effectiveStopLoss: number | null; reasonAr: string } {
    const pos = this.state.openPositions.find((p) => p.id === positionId);
    if (!pos) {
      return { allowed: false, effectiveStopLoss: null, reasonAr: 'المركز غير موجود.' };
    }
    const check = enforceStopLossNeverWorsens(pos.side, pos.stopLossPrice, proposedStopLoss);
    if (!check.allowed) {
      return { allowed: false, effectiveStopLoss: pos.stopLossPrice, reasonAr: check.reasonAr };
    }
    pos.stopLossPrice = check.effectiveStopLoss;
    pos.updatedAt = Date.now();
    this.saveState();
    return { allowed: true, effectiveStopLoss: pos.stopLossPrice, reasonAr: check.reasonAr };
  }

  private closePositionRecord(pos: BrainPosition, exitPrice: number, reason: string): void {
    pos.status = 'CLOSED';
    pos.closedAt = Date.now();
    pos.closeReason = reason;

    const feeRate = (this.state.settings.roundTripFeePct !== undefined ? this.state.settings.roundTripFeePct : 0.25) / 100;
    const remainingQty = pos.quantity;
    const priceDiff = pos.side === 'long' ? exitPrice - pos.entryPrice : pos.entryPrice - exitPrice;
    const remainingGrossPnlUsdt = priceDiff * remainingQty;
    const entryFee = (remainingQty * pos.entryPrice) * (feeRate / 2);
    const exitFee = (remainingQty * exitPrice) * (feeRate / 2);
    const remainingFeeUsdt = entryFee + exitFee;
    const totalFeeUsdt = (pos.feeUsdt || 0) + remainingFeeUsdt;

    const netRemainingUsdt = remainingGrossPnlUsdt - remainingFeeUsdt;
    const finalNetPnlUsdt = (pos.realizedPnlUsdt || 0) + netRemainingUsdt;
    const finalPnlR = pos.riskAmountUsdt > 0 ? (finalNetPnlUsdt / pos.riskAmountUsdt) : 0;

    pos.feeUsdt = Number(totalFeeUsdt.toFixed(2));
    pos.realizedPnlUsdt = Number(finalNetPnlUsdt.toFixed(2));
    pos.realizedPnlR = Number(finalPnlR.toFixed(2));
    pos.unrealizedPnlUsdt = 0;
    pos.unrealizedPnlR = 0;

    // Update account equity net of fees
    this.state.equity += netRemainingUsdt;
    this.state.dailyRealizedPnlUsdt += netRemainingUsdt;

    // Update consecutive losses & daily loss consumed %
    if (finalNetPnlUsdt < 0) {
      this.state.consecutiveLosses++;
      const lossUsdt = Math.abs(finalNetPnlUsdt);
      const lossPct = (lossUsdt / Math.max(100, this.state.initialDailyEquity)) * 100;
      this.state.dailyLossConsumedPct += lossPct;
    } else if (finalNetPnlUsdt > 0) {
      this.state.consecutiveLosses = 0;
    }

    this.state.closedPositions.push(pos);

    // Sync to paper orders
    this.syncToPaperOrders(pos, 'CLOSED', exitPrice, reason, finalNetPnlUsdt);

    appendBrainActivity({
      coin: pos.symbol,
      decision: 'EXIT',
      confidence: 100,
      action: reason === 'manual_override' ? 'MANUAL_CLOSE' : 'EXIT',
      reasoningAr: `إغلاق صفقة ${pos.symbol} (${reason}) بسعر $${exitPrice} بنتيجة صافية: ${finalPnlR >= 0 ? '+' : ''}${finalPnlR.toFixed(2)}R (${finalNetPnlUsdt >= 0 ? '+' : ''}$${finalNetPnlUsdt.toFixed(2)} USDT شامل رسوم وانزلاق $${totalFeeUsdt.toFixed(2)}).`,
      exitPrice,
      pnlR: pos.realizedPnlR,
      pnlUsdt: pos.realizedPnlUsdt,
      feeUsdt: pos.feeUsdt,
      netPnlUsdt: pos.realizedPnlUsdt,
    });

    addBrainAlert({
      coin: pos.symbol,
      type: 'TRADE_CLOSED',
      titleAr: `إغلاق الصفقة (${pos.symbol}): ${finalNetPnlUsdt >= 0 ? 'ربح' : 'خسارة'}`,
      messageAr: `تم إغلاق المركز (${reason}) بنتيجة صافية: ${finalPnlR >= 0 ? '+' : ''}${finalPnlR.toFixed(2)}R (${finalNetPnlUsdt >= 0 ? '+' : ''}$${finalNetPnlUsdt.toFixed(2)} USDT شامل الرسوم).`,
      severity: finalNetPnlUsdt >= 0 ? 'success' : 'warning',
    });

    this.emitEvent({
      kind: finalNetPnlUsdt >= 0 ? 'profit_tp' : 'trade_closed',
      coin: pos.symbol,
      titleAr: `إغلاق صفقة ${pos.symbol} (${reason})`,
      messageAr: `النتيجة الصافية: ${finalNetPnlUsdt >= 0 ? '+' : ''}$${finalNetPnlUsdt.toFixed(2)} USDT (${finalPnlR >= 0 ? '+' : ''}${finalPnlR.toFixed(2)}R)`,
      price: exitPrice,
      pnlUsdt: pos.realizedPnlUsdt,
      pnlR: pos.realizedPnlR,
    });
  }

  private syncToPaperOrders(
    pos: BrainPosition,
    action: 'OPEN' | 'CLOSED',
    exitPrice?: number,
    reason?: string,
    pnlUsdt?: number
  ): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.PAPER_ORDERS);
      let list: any[] = raw ? JSON.parse(raw) : [];

      if (action === 'OPEN') {
        list.push({
          id: pos.id,
          symbol: pos.symbol,
          side: pos.side === 'long' ? 'buy' : 'sell',
          type: 'market',
          orderPrice: pos.entryPrice,
          stopLoss: pos.stopLossPrice,
          takeProfit: pos.takeProfit1Price,
          amountCoins: pos.quantity,
          totalUsdt: pos.quantity * pos.entryPrice,
          createdAt: new Date().toISOString(),
          timestamp: pos.openedAt,
          status: 'filled',
          isDemo: false,
        });
      } else {
        list = list.map((o) => {
          if (o.id === pos.id) {
            return {
              ...o,
              status: 'closed',
              closePrice: exitPrice,
              closedAt: new Date().toISOString(),
              closedTimestamp: Date.now(),
              closeReason: reason || 'manual',
              pnlUsdt,
              pnlPercent: pos.entryPrice > 0 && exitPrice ? ((exitPrice - pos.entryPrice) / pos.entryPrice) * 100 : 0,
            };
          }
          return o;
        });
      }

      localStorage.setItem(STORAGE_KEYS.PAPER_ORDERS, JSON.stringify(list));
    } catch {}
  }
}
