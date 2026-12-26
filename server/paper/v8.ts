import type { DailyRoute, PaperPosition } from '../../shared/paperAccount';

// All V8 variants inherit V6 routing and the V7 trend rule alone.
export const TREND_ONLY = { trend: true } as const;
export const V8 = { blend: true, protect: true } as const;
export type V8Rules = { blend: boolean; protect: boolean };

// The nominal-size share on a seven-symbol rally is 1/3, 2/3, then 1.
// A stressed component removes that premium, never the underlying V3 limits.
export function participationWeight(vote: DailyRoute) {
  if (vote.route !== 'v1' || vote.stressed > 0) return 0;
  const threshold = Math.ceil(2 * vote.total / 3);
  return Math.max(0, Math.min(1, (vote.rising - threshold + 1) / (vote.total - threshold + 1)));
}

// Caller supplies only fresh observed prices. The trigger is not a guaranteed
// fill price. This also works when the daily feed is missing or buys are halted.
export function profitFloorHit(position: PaperPosition, price: number) {
  if (position.plan !== 'trend' && position.plan !== 'breakout') return false;
  const high = Math.max(position.highWater ?? position.entry, price);
  position.highWater = high;
  if (high >= position.entry * 1.15) {
    const floor = position.entry + (high - position.entry) / 3;
    position.trailingStop = Math.max(position.trailingStop ?? 0, floor);
  }
  return position.trailingStop !== undefined && price <= position.trailingStop;
}
