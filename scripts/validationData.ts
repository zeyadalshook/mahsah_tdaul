import { readFileSync } from 'node:fs';
import { PAPER_DAY_MS as day, PAPER_SYMBOLS, type PaperSymbol } from '../shared/paperAccount';
import type { Bar } from '../shared/spotReplay';

export const warmupStart = Date.UTC(2025,9,1);
export const evaluationStart = Date.UTC(2026,9,16);
export const endExclusive = Date.UTC(2026,11,26);
export const firstCandle = warmupStart - 100 * day;
export const source = 'https://data-api.binance.vision/api/v3/klines';
export const file = 'data/validation-v3.json';
export const expectedRows = (endExclusive - firstCandle) / day;

// Store only daily OHLCV plus the two time bounds. Verify the entire date
// grid, including close time, before allowing the replay to see any candle.
export function validateRows(rows: unknown, from = firstCandle, until = endExclusive, interval = day): Bar[] {
  if (!Array.isArray(rows) || rows.length !== (until-from)/interval) throw Error('Incomplete validation period');
  return rows.map((row,i) => {
    const start = from + i * interval;
    if (!Array.isArray(row) || row[0] !== start || row[6] !== start + interval - 1)
      throw Error('Misaligned or duplicate validation candle');
    const [open, high, low, close, volume] = row.slice(1,6).map(v => typeof v === 'string' ? Number(v) : v);
    if (![open, high, low, close, volume].every(v => Number.isFinite(v) && v > 0) ||
        low > Math.min(open,close) || high < Math.max(open,close)) throw Error('Invalid validation OHLCV');
    return { time: start/1000, open, high, low, close, volume };
  });
}

export function validationData() {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  if (raw.source !== source || raw.interval !== '1d') throw Error('Unexpected data set');
  return Object.fromEntries(PAPER_SYMBOLS.map(s => [s,validateRows(raw.rows[s])])) as Record<PaperSymbol,Bar[]>;
}
