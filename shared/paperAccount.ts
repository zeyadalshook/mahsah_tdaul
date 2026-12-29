import type { MarketRegimeType } from './regimeDetector';
// One isolated research portfolio. All timestamps are milliseconds UTC.
export const PAPER_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'LTCUSDT', 'ADAUSDT', 'XRPUSDT'] as const;
// The alternate universe is confined to offline replays.
export const REPLAY_SYMBOLS = ['AVAXUSDT','BCHUSDT','DOTUSDT','ETCUSDT','LINKUSDT','TRXUSDT','XLMUSDT'] as const;
export const V6_REPLAY_SYMBOLS = ['DOGEUSDT','ATOMUSDT','VETUSDT','ALGOUSDT','XTZUSDT','UNIUSDT','ZECUSDT'] as const;
export const V7_REPLAY_SYMBOLS = ['SANDUSDT','MANAUSDT','SUSHIUSDT','EGLDUSDT','FETUSDT','RUNEUSDT','DASHUSDT'] as const;
export const V8_REPLAY_SYMBOLS = ['ZILUSDT','IOTAUSDT','KAVAUSDT','COMPUSDT','CRVUSDT','SNXUSDT','ONTUSDT'] as const;
export const V9_REPLAY_SYMBOLS = ['THETAUSDT','QTUMUSDT','BATUSDT','ZRXUSDT','ENJUSDT','KSMUSDT','YFIUSDT'] as const;
// Pre-registered Single-Shot Out-of-Sample Holdout Basket 7 (zero overlap with Baskets 1-6).
export const V10_HOLDOUT_SYMBOLS = ['HBARUSDT','STXUSDT','CHZUSDT','NEOUSDT','PAXGUSDT','RVNUSDT','ANKRUSDT'] as const;
export const V10_HOLDOUT_FALLBACK_SYMBOLS = ['ZENUSDT','BANDUSDT','KNCUSDT','COTIUSDT','ONEUSDT','RLCUSDT','DGBUSDT'] as const;
// Pre-registered Single-Shot Out-of-Sample Holdout Basket 8 for V11 (zero overlap with Baskets 1-7 — 49 prior coins).
export const V11_HOLDOUT_SYMBOLS = ['ZENUSDT','BANDUSDT','KNCUSDT','COTIUSDT','ONEUSDT','RLCUSDT','DGBUSDT'] as const;
export const V11_HOLDOUT_FALLBACK_SYMBOLS = ['LSKUSDT','IOSTUSDT','CELRUSDT','SCUSDT','ARPAUSDT'] as const;
// Top-10 Liquid Mega-Cap universe (subset of frozen verified Baskets 1-3).
export const TOP10_LIQUID_SYMBOLS = ['BTCUSDT','ETHUSDT','BNBUSDT','SOLUSDT','LTCUSDT','ADAUSDT','XRPUSDT','AVAXUSDT','LINKUSDT','DOGEUSDT'] as const;
export type PaperSymbol =
  | typeof PAPER_SYMBOLS[number]
  | typeof REPLAY_SYMBOLS[number]
  | typeof V6_REPLAY_SYMBOLS[number]
  | typeof V7_REPLAY_SYMBOLS[number]
  | typeof V8_REPLAY_SYMBOLS[number]
  | typeof V9_REPLAY_SYMBOLS[number]
  | typeof V10_HOLDOUT_SYMBOLS[number]
  | typeof V10_HOLDOUT_FALLBACK_SYMBOLS[number]
  | typeof V11_HOLDOUT_FALLBACK_SYMBOLS[number];
export const PAPER_BUDGET = 10_000;
export const PAPER_POLL_MS = 60_000;
export const PAPER_DAY_MS = 86_400_000;
export const FOUR_HOURS = PAPER_DAY_MS / 6;
export const PAPER_MAX_AGE_MS = 90_000;
export const PAPER_ENTRY_MS = 15 * 60_000;
export const PAPER_COST = 0.0015;
export const PAPER_SIZE = 0.2;
export const PAPER_STOP = 0.05;

export type DailyRoute = {
  day:string;
  route:'defense'|'v1'|'v3';
  rising:number;
  stressed:number;
  total:number;
};
export type EntryPlan = 'trend' | 'reversion' | 'breakout';
export type Selection = {
  regime: MarketRegimeType;
  strategy: EntryPlan | 'cash';
  adx: number;
  atrRank: number;
  atrPct: number;
  reason: string;
  signal: 'BUY' | 'EXIT' | 'HOLD' | 'WAIT';
};
export type Outcome = { at: number; plan: EntryPlan; regime: MarketRegimeType; net: number };
export const rejectionLabels = {
  weakBreakout: 'إغلاق الاختراق ضعيف',
  trendFollowThrough: 'لم يؤكد اتجاه السعر أو حجم التداول استمرار الصعود',
  exposure: 'لا تتوفر مساحة ضمن حد التعرض',
  weakTrend: 'زخم الاتجاه ضعيف أو السعر بعيد عن المتوسط',
  defense: 'توقّف الشراء لاتساع الهبوط أو التقلب الحاد',
  plan: 'استُنفدت ميزانية الخطة',
  cooldown: 'مهلة انتظار بعد الخروج',
  volume: 'حجم مفقود أو ضعيف',
  liquidity: 'حجم الصفقة كبير بالنسبة إلى التداول اليومي',
  sample: 'عدد صفقات الارتداد غير كافٍ',
  expectancy: 'متوسط عائد الخطة بعد التكاليف غير موجب',
};

export type PlanBudget = {
  plan: EntryPlan;
  count: number;
  share: number;
  limit: number;
  invested: number;
  scale: number;
};
export type Confirmation = { end: number; open: number; close: number };
export type EntryTiming = {
  plan: EntryPlan;
  reference: number;
  status: 'waiting' | 'filled' | 'cancelled' | 'expired';
  lastWindow?: number;
  breakoutLevel?: number;
  reason?: 'missing' | 'candle' | 'distance' | 'breakout';
};

export type Allocation = {
  breakoutLevel?: number;
  edge?: { expected: number; downside: number; factor: number };
  capScale?: number;
  nominalWeight?: number;
  priority?: number;
  rankWeight?: number;
  liquidityLimited?: boolean;
  sizeLimited?: boolean;
  timing?: EntryTiming;
  planScale?: number;
  day: string;
  count: number;
  mean: number | null;
  fraction: number;
  volumeRatio: number | null;
  correlated: boolean;
  // V3 multipliers, not probabilities of success.
  quality?: number;
  adjustedMean?: number;
  budgetScale?: number;
  rejection?: keyof typeof rejectionLabels;
};
export type Strength = {
  day: string;
  momentum: number;
  weeklyGap: number;
  rank: number;
  momentumFactor: number;
  weeklyFactor: number;
};
export type PaperPosition = {
  entryRoute?: DailyRoute;
  trailingStop?: number;
  highWater?: number;
  partial?: { at: number; cost: number; pnl: number };
  entryRegime?: MarketRegimeType;
  plan?: EntryPlan;
  sleeve?: 'trend_breakout' | 'range_reversion';
  quantity: number;
  cost: number;
  entry: number;
  openedAt: number;
};
export type PaperAsset = {
  symbol: PaperSymbol;
  cash: number;
  position: PaperPosition | null;
  price: number | null;
  priceAt: number | null;
  referenceEntry: number | null;
  lastExitDay: string | null;
  signal: Selection['signal'] | null;
  selection?: Selection;
  strength?: Strength;
  allocation?: Allocation;
};
export type PaperEvent = {
  entryRoute?: DailyRoute;
  at: number;
  action: 'BUY' | 'SELL' | 'PARTIAL' | 'CONTROL' | 'RISK' | 'FEED' | 'SKIP';
  message: string;
  symbol?: PaperSymbol;
  price?: number;
  quantity?: number;
  costUsdt?: number;
  quote?: number;
  slippageUsdt?: number;
  // pnl belongs to this fill. tradePnl includes all legs on final exit.
  pnl?: number;
  tradePnl?: number;
  trailing?: boolean;
  stopPrice?: number;
  highWater?: number;
  outcome?: Outcome;
  allocation?: Allocation;
  plan?: EntryPlan;
};
export type PaperAccount = {
  dailyRoute?: DailyRoute;
  haltEpoch?: number;
  planBudgets?: PlanBudget[];
  systemState: 'OFF' | 'PAPER' | 'HALT';
  haltReason: string | null;
  lastHeartbeatTime: number | null;
  lastPoll: number | null;
  lastComplete: number | null;
  unavailable: PaperSymbol[];
  decisionDay: string | null;
  assets: PaperAsset[];
  realized: number;
  costs: number;
  closed: number;
  peak: number;
  maxDrawdownPct: number;
  day: string;
  week: string;
  dayBase: number;
  weekBase: number;
  dailyLock: boolean;
  weeklyLock: boolean;
};
export type PaperMark = { at: number; equity: number; reference: number; cash: number };
export type PaperSnapshot = PaperAccount & {
  comparison?: PaperComparison;
  v10Comparison?: V10LiveComparison;
  v11Comparison?: V11LiveComparison;
  v12Comparison?: V12LiveComparison;
  timestamp: number;
  equity: number;
  cash: number;
  referenceEquity: number | null;
  events: PaperEvent[];
  history: PaperMark[];
};

export type TrialStats = {
  equity: number;
  maxDrawdownPct: number;
  closed: number;
  costs: number;
  locked: boolean;
  positions: number;
};
export const TRIAL_ENGINES = ['fixed','adaptive','v2','v3','v4','v5','v6','v7','trend','v8','v9','fixedFloor'] as const;
export type TrialEngine = typeof TRIAL_ENGINES[number];
export type TrialMark = Record<TrialEngine, number> & {
  at: number;
  route: DailyRoute['route'];
  mode: PaperAccount['systemState'];
};

export type PaperComparison = Record<TrialEngine, TrialStats> & {
  marks: TrialMark[];
  startedAt: number;
  asOf: number;
  dailyRoute?: DailyRoute;
  planBudgets: PlanBudget[];
  trainingCount: number;
  decisions: {
    symbol: PaperSymbol;
    selection?: Selection;
    openPlan?: EntryPlan;
    v2Signal: PaperAsset['signal'];
    v2Allocation?: Allocation;
    v2Position?: EntryPlan;
    v3Signal: PaperAsset['signal'];
    v3Allocation?: Allocation;
    v3Position?: EntryPlan;
    v4Signal: PaperAsset['signal'];
    v4Position?: PaperPosition;
    v4Allocation?: Allocation;
    strength?: Strength;
    v5Signal: PaperAsset['signal'];
    v5Position?: PaperPosition;
    v5Allocation?: Allocation;
    v6Signal: PaperAsset['signal'];
    v6Position?: PaperPosition;
    v6Allocation?: Allocation;
    v7Signal: PaperAsset['signal'];
    v7Position?: PaperPosition;
    v7Allocation?: Allocation;
    fixedFloorSignal: PaperAsset['signal'];
    fixedFloorPosition?: PaperPosition;
    fixedFloorAllocation?: Allocation;
    v9Signal: PaperAsset['signal'];
    v9Position?: PaperPosition;
    v9Allocation?: Allocation;
    v8Signal: PaperAsset['signal'];
    v8Position?: PaperPosition;
    v8Allocation?: Allocation;
    trendSignal: PaperAsset['signal'];
    trendPosition?: PaperPosition;
    trendAllocation?: Allocation;
    fixedSignal: PaperAsset['signal'];
  }[];
  recent: (PaperEvent & { engine: TrialEngine })[];
};

export const V10_LIVE_ENGINES = ['v9', 'v10Cons', 'v10Bal'] as const;
export type V10LiveEngine = typeof V10_LIVE_ENGINES[number];
export type V10LiveMark = Record<V10LiveEngine, number> & {
  at: number;
  route: DailyRoute['route'];
  mode: PaperAccount['systemState'];
};
export type V10LiveComparison = Record<V10LiveEngine, TrialStats> & {
  marks: V10LiveMark[];
  startedAt: number;
  asOf: number;
  dailyRoute?: DailyRoute;
  trainingCount: number;
  decisions: {
    symbol: PaperSymbol;
    selection?: Selection;
    v9Signal: PaperAsset['signal'];
    v9Position?: PaperPosition;
    v9Allocation?: Allocation;
    v10ConsSignal: PaperAsset['signal'];
    v10ConsPosition?: PaperPosition;
    v10ConsAllocation?: Allocation;
    v10BalSignal: PaperAsset['signal'];
    v10BalPosition?: PaperPosition;
    v10BalAllocation?: Allocation;
  }[];
  recent: (PaperEvent & { engine: V10LiveEngine })[];
};

export const V11_LIVE_ENGINES = ['v9', 'v10Bal', 'v11Cons', 'v11Bal'] as const;
export type V11LiveEngine = typeof V11_LIVE_ENGINES[number];
export type V11LiveMark = Record<V11LiveEngine, number> & {
  at: number;
  route: DailyRoute['route'];
  mode: PaperAccount['systemState'];
};
export type V11LiveComparison = Record<V11LiveEngine, TrialStats> & {
  marks: V11LiveMark[];
  startedAt: number;
  asOf: number;
  dailyRoute?: DailyRoute;
  trainingCount: number;
  decisions: {
    symbol: PaperSymbol;
    selection?: Selection;
    v11ConsSignal: PaperAsset['signal'];
    v11ConsPosition?: PaperPosition;
    v11ConsAllocation?: Allocation;
    v11BalSignal: PaperAsset['signal'];
    v11BalPosition?: PaperPosition;
    v11BalAllocation?: Allocation;
  }[];
  recent: (PaperEvent & { engine: V11LiveEngine })[];
};

export const V12_LIVE_ENGINES = ['v9', 'v10Bal', 'v11Bal', 'v12Cons', 'v12Bal'] as const;
export type V12LiveEngine = typeof V12_LIVE_ENGINES[number];
export type V12LiveMark = Record<V12LiveEngine, number> & {
  at: number;
  route: DailyRoute['route'];
  mode: PaperAccount['systemState'];
};
export type V12LiveComparison = Record<V12LiveEngine, TrialStats> & {
  marks: V12LiveMark[];
  startedAt: number;
  asOf: number;
  dailyRoute?: DailyRoute;
  trainingCount: number;
  decisions: {
    symbol: PaperSymbol;
    selection?: Selection;
    v12ConsSignal: PaperAsset['signal'];
    v12ConsPosition?: PaperPosition;
    v12ConsAllocation?: Allocation;
    v12BalSignal: PaperAsset['signal'];
    v12BalPosition?: PaperPosition;
    v12BalAllocation?: Allocation;
  }[];
  recent: (PaperEvent & { engine: V12LiveEngine })[];
};

export interface PromotionGateCriterion {
  key: string;
  labelAr: string;
  current: number | string;
  target: string;
  passed: boolean;
  progressPct: number;
}

export interface PromotionGateReport {
  checkedAt: number;
  overallStatus: 'LOCKED_IN_PROOF' | 'TESTNET_READY' | 'CANARY_REVIEW_READY';
  statusLabelAr: string;
  paperGate: {
    passed: boolean;
    engineTracked: string;
    criteria: PromotionGateCriterion[];
  };
  testnetGate: {
    passed: boolean;
    enabled: boolean;
    halted: boolean;
    criteria: PromotionGateCriterion[];
  };
}
