// Public market data only. An existing experiment snapshot is never overwritten.
import { existsSync, writeFileSync } from 'node:fs';
import { PAPER_SYMBOLS } from '../shared/paperAccount';
import { firstCandle, endExclusive, expectedRows, source, file, validateRows } from './validationData';

if (existsSync(file)) throw Error('Snapshot already exists. Use npm run paper:v3 to replay it.');
if (Date.now() < endExclusive) throw Error('Period has not closed');
const rows: Record<string, unknown[][]> = {};
for (const symbol of PAPER_SYMBOLS) {
  const url = new URL(source);
  url.search = new URLSearchParams({
    symbol, interval:'1d', startTime:String(firstCandle), endTime:String(endExclusive-1), limit:String(expectedRows),
  }).toString();
  const res = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000)});
  if (!res.ok) throw Error(symbol + ' HTTP ' + res.status);
  const candles = await res.json();
  validateRows(candles);
  rows[symbol] = candles.map((row: unknown[]) => row.slice(0,7));
  console.log(symbol, rows[symbol].length, 'complete candles');
}
const payload = {source, interval:'1d', rows};
writeFileSync(file, JSON.stringify(payload).replaceAll('],[', '],\n[')+'\n', {flag:'wx'});
