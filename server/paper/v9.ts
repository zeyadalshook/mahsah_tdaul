import type { Allocation, Outcome, PaperAccount, PaperPosition, Selection } from '../../shared/paperAccount';
import type { Bar } from '../../shared/spotReplay';
import type { Market } from './market';
import { estimateEdge } from './v7';
import { profitFloorHit } from './v8';

export const V9 = { expand: true, rank: true, trend: true, adaptive: true } as const;
export type V9Rules = Record<keyof typeof V9, boolean>;
export const FIXED_FLOOR: V9Rules = { ...V9, adaptive: false };
export const MAX_EXPOSURE = 0.15;
export const MAX_ENTRY = 0.03;
export const MAX_PARTICIPATION = 0.001;

// Called with the same frozen, previous-quarter V1 sample as V3 and V7.
export function assessOpportunity(size: Allocation, signal: Selection, bars: Bar[], sample: Outcome[], rules: V9Rules) {
  const close = bars.at(-1)!.close;
  if (rules.trend && signal.strategy === 'trend' &&
      (close <= Math.max(...bars.slice(-6, -1).map(b => b.close)) || (size.volumeRatio ?? 0) < 1)) {
    size.rejection = 'trendFollowThrough';
    size.fraction = 0;
    return;
  }
  if (!rules.rank) return;
  const { expected, downside } = estimateEdge(sample);
  const momentum = (close / bars.at(-21)!.close - 1) / (Math.max(signal.atrPct / 100, 0.0001) * Math.sqrt(20));
  size.priority = expected / (0.01 + downside) + 0.25 * Math.max(-1, Math.min(1, momentum));
}

export function rankWeight(value: number, scores: number[]) {
  if (scores.length < 2) return 1;
  // Number below minus number above gives tied opportunities the same midrank.
  const balance = scores.reduce((n, score) => n + Math.sign(value - score), 0);
  return 1 + 0.25 * balance / (scores.length - 1);
}

export function turnover(bars?: Bar[]) {
  const last = bars?.at(-1);
  return last ? (last.volume ?? 0) * last.close : 0;
}

// Reserve all simultaneous requests before 4h confirmation. Unused reservations
// expire instead of being redistributed later using information from that day.
export function sizeOpportunities(account: PaperAccount, market: Market, equity: number, rules: V9Rules, depth = 1) {
  const requests = account.assets.filter(a => a.allocation?.fraction);
  const scores = requests.map(a => a.allocation!.priority!);
  const invested = account.assets.reduce((n, a) => n + (a.position ? a.position.quantity * a.price! : 0), 0);
  const room = Math.max(0, MAX_EXPOSURE * equity - invested);
  for (const a of requests) {
    const size = a.allocation!;
    size.rankWeight = rules.rank ? rankWeight(size.priority!, scores) : 1;
    const request = a.cash * size.fraction * size.rankWeight * (rules.expand ? 1.5 : 1);
    const limit = Math.min(MAX_ENTRY * equity, a.cash);
    const liquid = MAX_PARTICIPATION * turnover(market[a.symbol]!.bars) * depth;
    size.liquidityLimited = liquid < Math.min(limit, request);
    size.sizeLimited = limit < Math.min(liquid, request);
    size.fraction = Math.min(request, limit, liquid) / a.cash;
    if (!room) size.rejection = 'exposure';
    else if (!size.fraction) size.rejection = 'liquidity';
  }
  return room;
}

export function adaptiveFloorHit(position: PaperPosition, price: number, signal: Selection | undefined, rules: V9Rules) {
  if (!rules.adaptive) return profitFloorHit(position, price);
  if (position.plan !== 'trend' && position.plan !== 'breakout') return false;
  const peak = Math.max(position.highWater ?? position.entry, price);
  position.highWater = peak;
  if (signal && peak >= position.entry * 1.15) {
    const strong = signal.regime === 'TRENDING_BULL' && signal.adx >= 30;
    const floor = position.entry + (peak - position.entry) * (strong ? 0.25 : 0.5);
    position.trailingStop = Math.max(position.trailingStop ?? 0, floor);
  }
  return position.trailingStop !== undefined && price <= position.trailingStop;
}
