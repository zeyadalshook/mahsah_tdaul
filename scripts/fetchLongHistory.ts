import { mkdirSync, writeFileSync } from 'node:fs';
import type { Bar } from '../shared/spotReplay';

const DAY_S = 86400;
const END_EXCLUSIVE_S = Math.floor(Date.UTC(2026, 11, 26) / 1000); // through 2026-12-25 UTC inclusive
const HEADERS = { 'User-Agent': 'mahsah_tdaul-research/1.0' };

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function validateContiguous(bars: Bar[], label: string): Bar[] {
  const byTime = new Map<number, Bar>();
  for (const b of bars) {
    if (
      !Number.isFinite(b.time) ||
      !Number.isFinite(b.open) || !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) || !Number.isFinite(b.close) ||
      b.open <= 0 || b.high <= 0 || b.low <= 0 || b.close <= 0
    ) continue;
    const t = Math.floor(b.time / DAY_S) * DAY_S;
    if (t >= END_EXCLUSIVE_S) continue;
    byTime.set(t, {
      time: t,
      open: b.open,
      high: Math.max(b.high, b.open, b.close),
      low: Math.min(b.low, b.open, b.close),
      close: b.close,
      volume: Number.isFinite(b.volume) && (b.volume ?? 0) >= 0 ? b.volume : 0,
    });
  }
  const sorted = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  if (!sorted.length) throw Error(`No bars for ${label}`);

  let gaps = 0;
  const maxAllowed = 0;
  for (let i = 1; i < sorted.length; i++) {
    const diff = (sorted[i].time - sorted[i - 1].time) / DAY_S;
    if (diff !== 1) gaps += diff - 1;
  }
  console.log(
    `[DATA] ${label}: ${sorted.length} bars | ${new Date(sorted[0].time * 1000).toISOString().slice(0, 10)} -> ${new Date(sorted.at(-1)!.time * 1000).toISOString().slice(0, 10)} | gaps=${gaps}`,
  );
  if (gaps > maxAllowed) {
    console.warn(`[WARN] ${label} has ${gaps} missing day(s) — checking exact gap dates`);
    const missing: string[] = [];
    for (let i = 1; i < sorted.length && missing.length < 15; i++) {
      const diff = (sorted[i].time - sorted[i - 1].time) / DAY_S;
      if (diff > 1) {
        for (let d = 1; d < diff && missing.length < 15; d++) {
          missing.push(new Date((sorted[i - 1].time + d * DAY_S) * 1000).toISOString().slice(0, 10));
        }
      }
    }
    console.warn(`[WARN] ${label} sample missing dates: ${missing.join(', ')}`);
  }
  return sorted;
}

async function fetchJson(url: string, retries = 3): Promise<any> {
  for (let i = 0; i < retries; i++) {
    try {
      const r = await fetch(url, { headers: HEADERS });
      if (!r.ok) throw Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i === retries - 1) throw e;
      await sleep(700 * (i + 1));
    }
  }
}

async function fetchBitstamp(pair: string, startYear: number): Promise<Bar[]> {
  const out: Bar[] = [];
  let start = Math.floor(Date.UTC(startYear, 0, 1) / 1000);
  while (start < END_EXCLUSIVE_S) {
    const url = `https://www.bitstamp.net/api/v2/ohlc/${pair}/?step=86400&limit=1000&start=${start}`;
    const json = await fetchJson(url);
    const rows: any[] = json?.data?.ohlc ?? [];
    if (!rows.length) break;
    for (const row of rows) {
      out.push({
        time: Number(row.timestamp),
        open: Number(row.open),
        high: Number(row.high),
        low: Number(row.low),
        close: Number(row.close),
        volume: Number(row.volume),
      });
    }
    const lastTs = Number(rows.at(-1).timestamp);
    if (lastTs <= start) break;
    start = lastTs + DAY_S;
    await sleep(150);
  }
  return validateContiguous(out, `bitstamp:${pair}`);
}

async function fetchCoinbase(product: string, startIso: string): Promise<Bar[]> {
  const out: Bar[] = [];
  let cursor = Math.floor(Date.parse(startIso) / 1000);
  const chunkDays = 280; // Coinbase limit is 300 candles per call
  while (cursor < END_EXCLUSIVE_S) {
    const end = Math.min(END_EXCLUSIVE_S, cursor + chunkDays * DAY_S);
    const s = new Date(cursor * 1000).toISOString();
    const e = new Date(end * 1000).toISOString();
    const url = `https://api.exchange.coinbase.com/products/${product}/candles?granularity=86400&start=${s}&end=${e}`;
    const rows: any[] = await fetchJson(url);
    if (Array.isArray(rows)) {
      for (const row of rows) {
        // Coinbase format: [time, low, high, open, close, volume]
        out.push({
          time: Number(row[0]),
          low: Number(row[1]),
          high: Number(row[2]),
          open: Number(row[3]),
          close: Number(row[4]),
          volume: Number(row[5]),
        });
      }
    }
    cursor = end;
    await sleep(180);
  }
  return validateContiguous(out, `coinbase:${product}`);
}

async function fetchYahoo(symbol: string, startYear: number): Promise<Bar[]> {
  const period1 = Math.floor(Date.UTC(startYear, 0, 1) / 1000);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?period1=${period1}&period2=${END_EXCLUSIVE_S}&interval=1d`;
  const json = await fetchJson(url);
  const res = json?.chart?.result?.[0];
  const ts: number[] = res?.timestamp ?? [];
  const q = res?.indicators?.quote?.[0] ?? {};
  const out: Bar[] = [];
  for (let i = 0; i < ts.length; i++) {
    out.push({
      time: ts[i],
      open: Number(q.open[i]),
      high: Number(q.high[i]),
      low: Number(q.low[i]),
      close: Number(q.close[i]),
      volume: Number(q.volume[i]),
    });
  }
  return validateContiguous(out, `yahoo:${symbol}`);
}

async function main() {
  mkdirSync('data', { recursive: true });
  const [
    bsBtc,
    bsXrp,
    cbBtc,
    cbEth,
    cbLtc,
    yhBtc,
    yhLtc,
  ] = await Promise.all([
    fetchBitstamp('btcusd', 2012),
    fetchBitstamp('xrpusd', 2017),
    fetchCoinbase('BTC-USD', '2015-07-20T00:00:00Z'),
    fetchCoinbase('ETH-USD', '2016-05-18T00:00:00Z'),
    fetchCoinbase('LTC-USD', '2016-08-17T00:00:00Z'),
    fetchYahoo('BTC-USD', 2014),
    fetchYahoo('LTC-USD', 2014),
  ]);

  const payload = {
    fetchedAt: new Date().toISOString(),
    endExclusiveUtc: new Date(END_EXCLUSIVE_S * 1000).toISOString(),
    notes: 'Real public daily OHLCV fetched from Bitstamp, Coinbase Exchange, and Yahoo Finance (no synthetic candles, no API keys).',
    series: {
      'bitstamp:BTCUSDT': bsBtc,
      'bitstamp:XRPUSDT': bsXrp,
      'coinbase:BTCUSDT': cbBtc,
      'coinbase:ETHUSDT': cbEth,
      'coinbase:LTCUSDT': cbLtc,
      'yahoo:BTCUSDT': yhBtc,
      'yahoo:LTCUSDT': yhLtc,
    },
  };
  writeFileSync('data/long-history-10y.json', JSON.stringify(payload));
  console.log('Saved data/long-history-10y.json successfully.');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
