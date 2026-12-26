import type { PaperAccount, PaperPosition, Strength } from '../../shared/paperAccount';
import type { Bar } from '../../shared/spotReplay';
import type { Market } from './market';

// Offline runs toggle one rule at a time. The V4 paper account uses the complete set.
export const V4 = { weekly:true, momentum:true, partial:true, trailing:true } as const;
export type V4Rules = Partial<Record<keyof typeof V4,boolean>>;
export const PROFIT_TRIGGER = 1.10;
const TRAIL_DISTANCE = 0.06;

function indicators(bars: Bar[]) {
  const latest = bars.at(-1)!.close;
  const momentum = (latest / bars.at(-21)!.close + latest / bars.at(-61)!.close) / 2 - 1;
  // Closed daily bars only. Sunday close is Monday 00:00 UTC minus one millisecond.
  const weeks = bars.filter(b=>new Date(b.time * 1000).getUTCDay() === 0).slice(-9);
  if (weeks.length !== 9) throw Error('Nine weekly closes required');
  const reference = weeks.slice(0,-1).reduce((sum,b)=>sum + b.close,0)/8;
  return { momentum, weeklyGap:weeks[8].close/reference - 1 };
}

// Use the entire market, including other plans and held assets. Mid-ranks make
// ties independent of configuration order. The score is frozen for the UTC day.
export function rankMarket(account: PaperAccount, market: Market, rules: V4Rules) {
  const values = account.assets.map(a=>indicators(market[a.symbol]!.bars!));
  for (const [i,a] of account.assets.entries()) {
    const {momentum,weeklyGap} = values[i];
    const ahead = values.filter(b=>b.momentum > momentum).length;
    const tied = values.filter(b=>b.momentum === momentum).length;
    const rank = ahead + (tied + 1)/2;
    const momentumFactor = !rules.momentum ? 1
      : momentum <= 0 || rank > (values.length+1)/2 ? 0.75
      : rank <= 2 ? 1.25 : 1;
    const weeklyFactor = rules.weekly && weeklyGap < 0 ? 0.5 : 1;
    a.strength = {day:account.day,momentum,weeklyGap,rank,momentumFactor,weeklyFactor};
  }
}

export function weightedQuality(quality: number, strength: Strength) {
  return Math.min(1, quality * strength.momentumFactor) * strength.weeklyFactor;
}

// Only actual poll prices update the stop. Never infer an order between a
// candle's high and low, or assume a fill at a stop crossed during a gap.
export function trailHit(position: PaperPosition, price: number) {
  if (price / position.entry >= PROFIT_TRIGGER) {
    position.trailingStop = Math.max(position.trailingStop ?? 0, price * (1 - TRAIL_DISTANCE));
  }
  return position.trailingStop !== undefined && price <= position.trailingStop;
}
