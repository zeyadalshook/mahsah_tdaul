import { FOUR_HOURS, PAPER_ENTRY_MS, type Confirmation, PAPER_DAY_MS, PAPER_MAX_AGE_MS, PAPER_SYMBOLS, type PaperSymbol } from '../../shared/paperAccount';
import type { Bar } from '../../shared/spotReplay';

export type Sample = { price: number; at: number; bars?: Bar[]; confirmation?: Confirmation };
export type Market = Partial<Record<PaperSymbol, Sample>>;
export type MarketReader = (now: number) => Promise<Market>;

function positive(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw Error('Invalid market value');
  return n;
}

export function closedDays(rows: unknown, midnight: number): Bar[] {
  if (!Array.isArray(rows) || rows.length !== 100) throw Error('Incomplete history');
  return rows.map((row, i) => {
    const start = midnight - (100 - i) * PAPER_DAY_MS;
    if (!Array.isArray(row) || row[0] !== start || row[6] !== start + PAPER_DAY_MS - 1)
      throw Error('Unexpected candle interval');
    const [open, high, low, close] = row.slice(1,5).map(positive);
    if (low > Math.min(open, close) || high < Math.max(open, close)) throw Error('Invalid candle range');
    // Unavailable volume must not suppress price-based protective exits.
    const volume = typeof row[5] === 'string' ? Number(row[5]) : row[5];
    return { time: start / 1000, open, high, low, close,
      volume: Number.isFinite(volume) && volume > 0 ? volume : undefined };
  });
}

export function fresh(sample: Sample | undefined, now: number): sample is Sample {
  return !!sample && Number.isFinite(sample.price) && sample.price > 0 &&
    Number.isSafeInteger(sample.at) && sample.at <= now && now - sample.at <= PAPER_MAX_AGE_MS;
}

// Public spot reads only. No exchange SDK, trading credentials, synthetic ticks or fallback fills.
export function publicSpotReader(request: typeof fetch = fetch): MarketReader {
  const cache = new Map<PaperSymbol, { midnight: number; bars: Bar[] }>();
  const confirmations = new Map<PaperSymbol, Confirmation>();
  async function read(path: string) {
    const res = await request('https://data-api.binance.vision/api/v3/' + path, {
      signal: AbortSignal.timeout(8000), redirect: 'error', cache: 'no-store',
    });
    if (!res.ok) throw Error('Market unavailable');
    return res.json();
  }
  return async now => {
    const midnight = now - now % PAPER_DAY_MS;
    const market: Market = {};
    await Promise.all(PAPER_SYMBOLS.map(async symbol => {
      let cached = cache.get(symbol);
      if (cached?.midnight !== midnight) {
        try {
          const rows = await read('klines?symbol=' + symbol + '&interval=1d&limit=100&endTime=' + (midnight - 1));
          cached = { midnight, bars: closedDays(rows, midnight) };
          cache.set(symbol, cached);
        } catch {
          cached = undefined; // A current trade can still trigger a protective exit.
        }
      }
      const window = now-now%FOUR_HOURS;
      let confirmation=confirmations.get(symbol);
      if (confirmation?.end!==window-1) {
        confirmation=undefined;
        if (now-window<PAPER_ENTRY_MS) {
          try {
            const latest = await read('klines?symbol='+symbol+'&interval=4h&limit=1&endTime='+(window-1));
            const row = Array.isArray(latest) && latest.length===1 ? latest[0] : undefined;
            if (Array.isArray(row) && row[0]===window-FOUR_HOURS && row[6]===window-1) {
              confirmation={end:row[6],open:positive(row[1]),close:positive(row[4])};
              confirmations.set(symbol,confirmation);
            }
          } catch {
            // Missing confirmation blocks a V5 entry only. Always request the current price.
          }
        }
      }
      try {
        const trades = await read('trades?symbol=' + symbol + '&limit=1');
        if (!Array.isArray(trades) || trades.length !== 1) return;
        market[symbol] = { price: positive(trades[0].price), at: trades[0].time, bars: cached?.bars, confirmation };
      } catch {
        // Omission is a data outage, never a zero price.
      }
    }));
    return market;
  };
}
