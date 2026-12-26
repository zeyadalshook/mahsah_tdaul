import { PAPER_DAY_MS, PAPER_SIZE, type Allocation, type Outcome, type PaperPosition, type Selection } from '../../shared/paperAccount';
import { computeEmaSeries } from '../../shared/regimeDetector';
import type { Bar } from '../../shared/spotReplay';

export const V7 = { breakout: true, trend: true, cap: true, edge: true } as const;
export type V7Rules = Partial<Record<keyof typeof V7, boolean>>;
export const V7_ENTRY_CAP = 0.015;

// The signal candle is excluded from its own resistance level.
export function breakoutLevel(bars: Bar[]) {
  return Math.max(...bars.slice(-21, -1).map(b => b.high));
}

// Called only after the common quarter, plan and regime filter. Twelve
// zero-return observations shrink sparse samples. Downside has a 3% prior.
export function estimateEdge(sample: Outcome[]) {
  let sum = 0;
  let downsideSquares = 12 * 0.03 ** 2;
  for (const o of sample) {
    const r = Math.max(-0.2, Math.min(0.2, o.net));
    sum += r;
    downsideSquares += Math.min(r, 0) ** 2;
  }
  const expected = sum / (sample.length + 12);
  const downside = Math.sqrt(downsideSquares / (sample.length + 12));
  return { expected, downside, factor: 1 + 0.25 * Math.tanh(expected / (0.01 + downside)) };
}

function ema20(bars: Bar[]) {
  return computeEmaSeries(bars.map(b => b.close), 20);
}

// Applied once before testing correlations so a rejected trade does not
// shrink simultaneous candidates. Nothing here observes a future bar.
export function refineEntry(
  size: Allocation,
  signal: Selection,
  bars: Bar[],
  eligible: Outcome[],
  rules: V7Rules,
  volatility: number,
) {
  const last = bars.at(-1)!;
  if (rules.breakout && signal.strategy === 'breakout') {
    size.breakoutLevel = breakoutLevel(bars);
    if (last.close < (last.low + last.high) / 2 || last.close <= size.breakoutLevel) {
      size.rejection = 'weakBreakout';
      size.fraction = 0;
      return;
    }
  }
  if (rules.trend && signal.strategy === 'trend') {
    const ema = ema20(bars);
    if (
      last.close <= bars.at(-2)!.close ||
      ema.at(-1)! <= ema.at(-6)! ||
      last.close > ema.at(-1)! + 2 * last.close * signal.atrPct / 100
    ) {
      size.rejection = 'weakTrend';
      size.fraction = 0;
      return;
    }
  }
  if (rules.edge) {
    size.edge = estimateEdge(eligible);
    size.fraction = Math.min(PAPER_SIZE * volatility, size.fraction * size.edge.factor);
  }
}

export function capEntry(size: Allocation, cash: number, equity: number) {
  const requested = cash * size.fraction;
  if (requested <= equity * V7_ENTRY_CAP) return;
  size.capScale = (equity * V7_ENTRY_CAP) / requested;
  size.fraction *= size.capScale;
}

// Only closes after the fill count. Never infer a trend failure from
// unclosed intraday prices or replace the existing emergency stop.
export function failedTrend(position: PaperPosition, bars: Bar[]) {
  if (position.plan !== 'trend') return false;
  const first = bars.at(-2)!;
  const second = bars.at(-1)!;
  if (first.time * 1000 + PAPER_DAY_MS <= position.openedAt || second.close >= position.entry) return false;
  const ema = ema20(bars);
  return first.close < ema.at(-2)! && second.close < ema.at(-1)!;
}
