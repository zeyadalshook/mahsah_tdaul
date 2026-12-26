// Replay stress only. Quote and indicators remain untouched. The adverse fill
// changes quantity, fees, the entry cost basis and all later decisions.
export type SimulatedDepth = 1 | 0.01;

export function executionPrice(side: 'BUY' | 'SELL', quote: number, notional: number, liquidity?: number) {
  if (liquidity === undefined) return quote;
  if (!Number.isFinite(liquidity) || liquidity <= 0) throw Error('Missing closed-day liquidity for execution stress');
  const slip = Math.min(0.01, 0.0005 + 0.5 * Math.sqrt(notional / liquidity));
  return quote * (side === 'BUY' ? 1 + slip : 1 - slip);
}
