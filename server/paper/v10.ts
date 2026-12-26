import type { Allocation, PaperAccount, PaperPosition, Selection } from '../../shared/paperAccount';
import type { Bar } from '../../shared/spotReplay';
import type { Market } from './market';
import { adaptiveFloorHit, MAX_EXPOSURE, MAX_PARTICIPATION, rankWeight, turnover, V9 } from './v9';

export interface V10Rules {
  adaptiveCap: boolean;
  liquidityGate: boolean;
  fixedFloor: boolean;
  minMedianTurnoverUsd: number;
  maxExposure: number;
  dailyBudget: number;
  expansion: number;
  capNumerator: number;
  minEntryCap: number;
  maxEntryCap: number;
}

export const V10_MIN_TURNOVER_USD = 25_000_000;

// Three disciplined risk-budgeted V10 presets (all drop the failed $25M hard USD cap
// and default to fixed one-third profit protection + basket/volatility-adaptive cap):
export const V10_CONSERVATIVE: V10Rules = {
  adaptiveCap: true,
  liquidityGate: false,
  fixedFloor: true,
  minMedianTurnoverUsd: 0,
  maxExposure: MAX_EXPOSURE, // 15%
  dailyBudget: 0.05,
  expansion: 1.5,
  capNumerator: 0.21, // 3.00% @ N=7, 7.00% @ N=3, 12.00% @ N=1
  minEntryCap: 0.03,
  maxEntryCap: 0.12,
};

export const V10_BALANCED: V10Rules = {
  adaptiveCap: true,
  liquidityGate: false,
  fixedFloor: true,
  minMedianTurnoverUsd: 0,
  maxExposure: 0.30, // 30% max open exposure (~1.5% theoretical 5%-stop risk at full exposure)
  dailyBudget: 0.10,
  expansion: 2.5,
  capNumerator: 0.42, // 6.00% @ N=7, 14.00% @ N=3, 20.00% @ N=1
  minEntryCap: 0.06,
  maxEntryCap: 0.20,
};

export const V10_ACTIVE: V10Rules = {
  adaptiveCap: true,
  liquidityGate: false,
  fixedFloor: true,
  minMedianTurnoverUsd: 0,
  maxExposure: 0.45, // 45% max open exposure (~2.25% theoretical 5%-stop risk at full exposure)
  dailyBudget: 0.15,
  expansion: 3.5,
  capNumerator: 0.63, // 9.00% @ N=7, 21.00% @ N=3, 25.00% @ N=1
  minEntryCap: 0.09,
  maxEntryCap: 0.25,
};

// Default V10 export (conservative clean base without rigid $25M USD filter).
export const V10: V10Rules = V10_CONSERVATIVE;

export const V10_TIERS = {
  conservative: V10_CONSERVATIVE,
  balanced: V10_BALANCED,
  active: V10_ACTIVE,
} as const;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function adaptiveEntryCap(
  universeSize: number,
  atrPct: number,
  rules: Pick<V10Rules, 'capNumerator' | 'minEntryCap' | 'maxEntryCap'> = V10_CONSERVATIVE,
): number {
  const n = Math.max(1, Math.floor(universeSize));
  const baseCap = clamp(rules.capNumerator / n, rules.minEntryCap, rules.maxEntryCap);
  const volScale = clamp(4 / Math.max(atrPct, 0.01), 0.5, 1.0);
  return baseCap * volScale;
}

export function medianQuoteTurnover(bars?: Bar[]): number {
  if (!bars || bars.length < 20) return 0;
  const values = bars
    .slice(-20)
    .map(b => (b.volume ?? 0) * b.close)
    .filter(v => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (values.length < 20) return 0;
  return (values[9] + values[10]) / 2;
}

export function passesLiquidityGate(bars: Bar[] | undefined, minTurnoverUsd: number): boolean {
  if (minTurnoverUsd <= 0) return true;
  return medianQuoteTurnover(bars) >= minTurnoverUsd;
}

export function sizeV10Opportunities(
  account: PaperAccount,
  market: Market,
  equity: number,
  rules: V10Rules,
  depth = 1,
): number {
  const requests = account.assets.filter(a => a.allocation?.fraction);
  const scores = requests.map(a => a.allocation!.priority ?? 0);
  const invested = account.assets.reduce((n, a) => n + (a.position ? a.position.quantity * a.price! : 0), 0);
  const room = Math.max(0, rules.maxExposure * equity - invested);
  const universeSize = account.assets.length;

  for (const a of requests) {
    const size = a.allocation!;
    const bars = market[a.symbol]!.bars;
    if (rules.liquidityGate && !passesLiquidityGate(bars, rules.minMedianTurnoverUsd)) {
      size.rejection = 'liquidity';
      size.fraction = 0;
      size.liquidityLimited = true;
      continue;
    }
    size.rankWeight = rankWeight(size.priority ?? 0, scores);
    const request = a.cash * size.fraction * size.rankWeight * rules.expansion;
    const atrPct = a.selection?.atrPct ?? 4;
    const capPct = rules.adaptiveCap ? adaptiveEntryCap(universeSize, atrPct, rules) : rules.minEntryCap;
    const limit = Math.min(capPct * equity, a.cash);
    const liquid = MAX_PARTICIPATION * turnover(bars) * depth;
    size.liquidityLimited = liquid < Math.min(limit, request);
    size.sizeLimited = limit < Math.min(liquid, request);
    size.fraction = Math.min(request, limit, liquid) / a.cash;
    if (!room) {
      size.rejection = 'exposure';
      size.fraction = 0;
    } else if (!size.fraction) {
      size.rejection = 'liquidity';
    }
  }
  return room;
}

export function v10FloorHit(
  position: PaperPosition,
  price: number,
  signal: Selection | undefined,
  rules: V10Rules,
): boolean {
  return adaptiveFloorHit(position, price, signal, { ...V9, adaptive: !rules.fixedFloor });
}
