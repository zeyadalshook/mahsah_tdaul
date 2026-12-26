import { existsSync, writeFileSync } from 'node:fs';
import { PAPER_DAY_MS as day, FOUR_HOURS } from '../shared/paperAccount';
import { loadCandles } from './publicCandles';
import { endExclusive, source, validateRows } from './validationData';
import { beginAlternate } from './v4Data';

const start = Date.UTC(2021, 11, 31);

async function fetchSymbol(symbol: string) {
  const daily = await loadCandles(symbol, beginAlternate, endExclusive, day);
  const bars = validateRows(daily, beginAlternate, endExclusive).filter(b => b.time * 1000 >= start);
  const candles = await loadCandles(symbol, start, endExclusive, FOUR_HOURS);
  const prices = bars.map((b, i) => {
    const six = candles.slice(i * 6, i * 6 + 6);
    if (
      six.length !== 6 ||
      six[0][0] !== b.time * 1000 ||
      six[0][1] !== b.open ||
      six[5][4] !== b.close ||
      Math.max(...six.map(r => r[2])) !== b.high ||
      Math.min(...six.map(r => r[3])) !== b.low
    ) {
      throw Error('Daily and 4h prices disagree for ' + symbol + ' at ' + b.time);
    }
    return [b.time * 1000, ...six.flatMap(r => [r[1], r[4]])];
  });
  return [symbol, { daily, prices }] as const;
}

export async function fetchBasket(file: string, symbols: readonly string[]) {
  if (existsSync(file) || Date.now() < endExclusive) {
    throw Error('Existing snapshot or unfinished period');
  }
  const entries = [];
  for (let i = 0; i < symbols.length; i += 3) {
    entries.push(...(await Promise.all(symbols.slice(i, i + 3).map(fetchSymbol))));
  }
  writeFileSync(
    file,
    JSON.stringify({ source, interval: '4h', rows: Object.fromEntries(entries) }).replaceAll('],[', '],\n[') + '\n',
    { flag: 'wx' },
  );
}
