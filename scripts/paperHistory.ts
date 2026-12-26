// Earlier experiments keep their original cutoff. V3 additionally supplies a separate, bounded data set.
import { readFileSync } from 'node:fs';
import { PAPER_DAY_MS as day, type PaperSymbol } from '../shared/paperAccount';
import { closedDays, type Market } from '../server/paper/market';
import type { Bar } from '../shared/spotReplay';

export const end = Date.UTC(2026, 0, 1);
export function* historicalMarkets(year: number, symbols: readonly PaperSymbol[]) {
  return yield* replayRange(Date.UTC(year,0,1), end, symbols, symbol =>
    JSON.parse(readFileSync('data/' + symbol + '.json', 'utf8')));
}

export function* replayRange(begin: number, end: number, symbols: readonly PaperSymbol[], rowsFor: (symbol: PaperSymbol) => Bar[]) {
  if (begin >= end || begin % day || end % day) throw Error('Invalid daily range');
  const data = symbols.map(symbol => {
    const rows = rowsFor(symbol);
    const sample = rows.filter(b => b.time * 1000 >= begin - 100 * day && b.time * 1000 < end);
    if (sample.length !== (end - begin) / day + 100 || sample.some((b,i) =>
      b.time * 1000 !== begin + (i - 100) * day ||
      ![b.open,b.high,b.low,b.close].every(n => Number.isFinite(n) && n > 0) ||
      b.low > Math.min(b.open,b.close) || b.high < Math.max(b.open,b.close))) {
      throw Error('Invalid or missing prices for ' + symbol);
    }
    return { symbol, sample };
  });
  for (let start = begin, i = 100; start < end; start += day, i++) {
    const open: Market = {}, close: Market = {};
    for (const { symbol, sample } of data) {
      const history = closedDays(sample.slice(i - 100, i).map(b =>
        [b.time * 1000, b.open, b.high, b.low, b.close, b.volume, b.time * 1000 + day - 1]), start);
      open[symbol] = { at: start, price: sample[i].open, bars: history };
      close[symbol] = { at: start+day-1, price: sample[i].close, bars: history };
    }
    yield { start, open, close };
  }
}
