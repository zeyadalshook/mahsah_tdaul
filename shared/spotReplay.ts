// Offline daily spot replay. Each symbol has an independent cash sleeve.
export type Bar = { time: number; open: number; close: number; low: number; high: number; volume?: number };
export type Rule = 'hold' | 'trend' | 'breakout' | 'consensus' | 'limited';

export function wantsPosition(history: Bar[], rule: Rule, invested: boolean) {
  if (rule === 'hold') return true;
  if (history.length < 100) return false;
  const latest = history.at(-1)!.close;
  const trend = latest > history.slice(-100).reduce((sum, b) => sum + b.close, 0) / 100;
  const prior = history.slice(invested ? -11 : -21, -1);
  const breakout = invested ? latest >= Math.min(...prior.map(b => b.low))
    : latest > Math.max(...prior.map(b => b.high));
  return rule === 'trend' ? trend : (rule === 'breakout' || rule === 'limited') ? breakout : trend && breakout;
}

export function replay(markets: Bar[][], rule: Rule, costBps = 15, start = 100) {
  const days = markets[0]?.length ?? 0;
  if (!Number.isInteger(start) || start < 100 || start >= days ||
      !Number.isFinite(costBps) || costBps < 0 || costBps >= 10000) throw Error('Invalid replay settings');
  for (const bars of markets) {
    if (bars.length !== days || bars.some((b,i) =>
      ![b.open,b.high,b.low,b.close,b.time].every(v => Number.isFinite(v) && v > 0) ||
      b.low > Math.min(b.open,b.close) || b.high < Math.max(b.open,b.close) ||
      b.time !== markets[0][i].time || (i > 0 && b.time - bars[i-1].time !== 86400)))
      throw Error('Invalid or unaligned daily candles');
  }
  const cost = costBps / 10000;
  const accounts = markets.map(() => ({ cash: 1 / markets.length, qty: 0, reserve: 0 }));
  let peak = 1, drawdown = 0, trades = 0, wins = 0, exposure = 0;
  const curve: number[] = [];
  for (let i = start; i < days; i++) {
    let equity = 0;
    markets.forEach((bars, j) => {
      const a = accounts[j];
      const { open, close } = bars[i];
      const enter = wantsPosition(bars.slice(i-100, i), rule, a.qty > 0);
      if (enter && !a.qty) {
        a.reserve = rule === 'limited' ? a.cash * 0.8 : 0;
        a.qty = (a.cash - a.reserve) / (open * (1 + cost));
      }
      if (a.qty && enter) exposure++;
      if (a.qty && (!enter || i === days - 1)) {
        const proceeds = a.reserve + a.qty * (enter ? close : open) * (1 - cost);
        if (proceeds > a.cash) wins++;
        trades++;
        a.qty = 0;
        a.cash = proceeds;
      }
      equity += a.qty ? a.reserve + a.qty * close : a.cash;
    });
    curve.push(equity);
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, 1 - equity / peak);
  }
  const end = curve.at(-1)!;
  return { curve, total: end - 1, annual: end ** (365.25 / curve.length) - 1,
    drawdown, trades, wins, exposure: exposure / (curve.length * markets.length) };
}
