import type { Allocation, PaperAccount, PaperPosition, Selection } from '../../shared/paperAccount';
import type { Bar } from '../../shared/spotReplay';
import type { Market } from './market';
import { adaptiveFloorHit, MAX_EXPOSURE, MAX_PARTICIPATION, rankWeight, turnover, V9 } from './v9';

export interface V10Rules {
  adaptiveCap: boolean;
  liquidityGate: boolean;
  fixedFloor: boolean;
  minMedianTurnoverUsd: number;
}

export const V10_MIN_TURNOVER_USD = 25_000_000;
export const V10: V10Rules = {
  adaptiveCap: true,
  liquidityGate: true,
  fixedFloor: true,
  minMedianTurnoverUsd: V10_MIN_TURNOVER_USD,
};

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

// Replaces V9's rigid 3% cap with a basket-aware, volatility-scaled cap:
// N=7 -> 3.00% (unchanged vs V9), N=4 -> 5.25%, N=3 -> 7.00%, N=2 -> 10.50%, N=1 -> 12.00%.
export function adaptiveEntryCap(universeSize: number, atrPct: number): number {
  const n = Math.max(1, Math.floor(universeSize));
  const baseCap = clamp(0.21 / n, 0.03, 0.12);
  const volScale = clamp(4 / Math.max(atrPct, 0.01), 0.5, 1.0);
  return baseCap * volScale;
}

// Median daily quote turnover (close * volume) across the last 20 closed sessions.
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

// Size simultaneous candidates using V10's adaptive cap and optional liquidity gate.
// Returns available portfolio exposure headroom (MAX_EXPOSURE = 15%).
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
  const room = Math.max(0, MAX_EXPOSURE * equity - invested);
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
    const request = a.cash * size.fraction * size.rankWeight * 1.5;
    const atrPct = a.selection?.atrPct ?? 4;
    const capPct = rules.adaptiveCap ? adaptiveEntryCap(universeSize, atrPct) : 0.03;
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
