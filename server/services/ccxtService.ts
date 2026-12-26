import ccxt from 'ccxt';

export type CcxtMarketType = 'spot' | 'swap';

export interface CcxtNormalizedCandle {
  time: number; // Unix seconds (compatible with lightweight-charts & OHLCV)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface CcxtExchangeStatus {
  id: string;
  name: string;
  supportedMarkets: CcxtMarketType[];
  default: boolean;
  status: 'live' | 'degraded';
  hasServerApiKey: boolean;
  latencyMs: number | null;
  lastError: string | null;
}

export interface CcxtNormalizedTicker {
  exchange: string;
  symbol: string; // e.g. BTC/USDT
  market: CcxtMarketType;
  last: number;
  bid: number;
  ask: number;
  spreadAbs: number;
  spreadPct: number;
  volume24h: number;
  quoteVolume24h: number;
  change24hPct: number;
  timestamp: number;
  source: string;
}

export interface CcxtNormalizedOrderBook {
  exchange: string;
  symbol: string;
  market: CcxtMarketType;
  bids: Array<{ price: number; amount: number; notionalUsd: number }>;
  asks: Array<{ price: number; amount: number; notionalUsd: number }>;
  bestBid: number;
  bestAsk: number;
  spreadAbs: number;
  spreadPct: number;
  bidDepthUsd: number;
  askDepthUsd: number;
  imbalanceRatio: number; // bidDepth / (bidDepth + askDepth)
  timestamp: number;
}

export interface CcxtSpreadComparisonItem {
  exchange: string;
  symbol: string;
  ok: boolean;
  last: number | null;
  bid: number | null;
  ask: number | null;
  spreadPct: number | null;
  volume24hUsd: number | null;
  latencyMs: number | null;
  error: string | null;
}

export interface CcxtSpreadComparisonResult {
  symbol: string;
  market: CcxtMarketType;
  bestBuyExchange: string | null;
  bestSellExchange: string | null;
  maxPriceGapPct: number;
  items: CcxtSpreadComparisonItem[];
  updatedAt: string;
}

export interface CcxtExchangeLike {
  id: string;
  name?: string;
  fetchTicker(symbol: string): Promise<any>;
  fetchOHLCV(symbol: string, timeframe?: string, since?: number, limit?: number): Promise<any[]>;
  fetchOrderBook(symbol: string, limit?: number): Promise<{ bids: any[]; asks: any[]; timestamp?: number }>;
}

export interface CcxtServiceOptions {
  env?: NodeJS.ProcessEnv;
  spotOnlyEnforced?: boolean;
  exchangeFactory?: (exchangeId: string, market: CcxtMarketType) => CcxtExchangeLike;
  cacheTtlMs?: number;
}

export const DEFAULT_CCXT_EXCHANGES = ['okx', 'binance', 'bybit'] as const;

const ALLOWED_TIMEFRAMES = new Set([
  '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '1w',
]);

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export function normalizeCcxtPair(rawSymbol: string): string {
  const clean = String(rawSymbol || 'BTC/USDT')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9/_-]/g, '');

  if (clean.includes('/')) {
    const [base, quote] = clean.split('/');
    return `${base || 'BTC'}/${quote || 'USDT'}`;
  }
  if (clean.includes('-')) {
    const [base, quote] = clean.split('-');
    return `${base || 'BTC'}/${quote || 'USDT'}`;
  }
  if (clean.endsWith('USDT') && clean.length > 4) {
    return `${clean.slice(0, -4)}/USDT`;
  }
  return `${clean || 'BTC'}/USDT`;
}

export function normalizeCcxtExchangeId(rawId: string): string {
  const id = String(rawId || 'okx')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');
  if (!id || !(ccxt.exchanges as string[]).includes(id)) {
    return 'okx';
  }
  return id;
}

export function normalizeCcxtOhlcvRows(rows: any[]): CcxtNormalizedCandle[] {
  if (!Array.isArray(rows)) return [];
  const out: CcxtNormalizedCandle[] = [];
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < 6) continue;
    const rawTs = Number(r[0]);
    const time = rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
    const open = Number(r[1]);
    const high = Number(r[2]);
    const low = Number(r[3]);
    const close = Number(r[4]);
    const volume = Number(r[5]);
    if (
      !Number.isFinite(time) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue;
    }
    out.push({
      time,
      open,
      high,
      low,
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

function readOptionalExchangeCredentials(exchangeId: string, env: NodeJS.ProcessEnv): {
  apiKey?: string;
  secret?: string;
  password?: string;
} {
  // Strictly server-side read-only credentials (never exposed to browser)
  if (exchangeId === 'binance') {
    const apiKey = env.BINANCE_API_KEY?.trim();
    const secret = env.BINANCE_API_SECRET?.trim();
    return apiKey && secret ? { apiKey, secret } : {};
  }
  if (exchangeId === 'okx') {
    const apiKey = env.OKX_API_KEY?.trim();
    const secret = env.OKX_API_SECRET?.trim();
    const password = env.OKX_API_PASSPHRASE?.trim();
    return apiKey && secret ? { apiKey, secret, password } : {};
  }
  if (exchangeId === 'bybit') {
    const apiKey = env.BYBIT_API_KEY?.trim();
    const secret = env.BYBIT_API_SECRET?.trim();
    return apiKey && secret ? { apiKey, secret } : {};
  }
  return {};
}

export class CcxtService {
  private readonly env: NodeJS.ProcessEnv;
  private readonly defaultSpotOnly: boolean;
  private readonly customFactory?: (exchangeId: string, market: CcxtMarketType) => CcxtExchangeLike;
  private readonly cache = new Map<string, CacheEntry<any>>();
  private readonly instances = new Map<string, CcxtExchangeLike>();
  private readonly cacheTtlMs: number;
  public readonly dryRun: boolean = true; // Strictly enforced DRY_RUN=true

  constructor(options: CcxtServiceOptions = {}) {
    this.env = options.env ?? process.env;
    this.defaultSpotOnly = options.spotOnlyEnforced ?? true;
    this.customFactory = options.exchangeFactory;
    this.cacheTtlMs = options.cacheTtlMs ?? 15_000;
  }

  private resolveMarket(requested?: string, spotOnlyOverride?: boolean): CcxtMarketType {
    const spotOnly = spotOnlyOverride ?? this.defaultSpotOnly;
    if (spotOnly) return 'spot';
    return requested === 'swap' || requested === 'futures' ? 'swap' : 'spot';
  }

  private getOrCreateExchange(exchangeId: string, market: CcxtMarketType): CcxtExchangeLike {
    const safeId = normalizeCcxtExchangeId(exchangeId);
    const cacheKey = `${safeId}:${market}`;
    const existing = this.instances.get(cacheKey);
    if (existing) return existing;

    if (this.customFactory) {
      const inst = this.customFactory(safeId, market);
      this.instances.set(cacheKey, inst);
      return inst;
    }

    const ExchangeClass = (ccxt as Record<string, any>)[safeId];
    if (typeof ExchangeClass !== 'function') {
      throw new Error(`المنصة ${safeId} غير مدعومة في CCXT.`);
    }

    const creds = readOptionalExchangeCredentials(safeId, this.env);
    // Read-only public market data mode by default; DRY_RUN always enforced
    const inst: CcxtExchangeLike = new ExchangeClass({
      enableRateLimit: true,
      timeout: 6500,
      options: {
        defaultType: market === 'swap' ? 'swap' : 'spot',
      },
      ...creds,
    });
    this.instances.set(cacheKey, inst);
    return inst;
  }

  private getCached<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry.value as T;
  }

  private setCached<T>(key: string, value: T, ttlMs = this.cacheTtlMs): void {
    this.cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  public getSupportedExchangesCount(): number {
    return Array.isArray(ccxt.exchanges) ? ccxt.exchanges.length : 100;
  }

  public getAllSupportedIds(): string[] {
    return Array.isArray(ccxt.exchanges) ? [...ccxt.exchanges] : [...DEFAULT_CCXT_EXCHANGES];
  }

  public async getExchangesStatus(): Promise<{
    totalSupported: number;
    dryRun: boolean;
    defaultExchange: string;
    exchanges: CcxtExchangeStatus[];
  }> {
    const cacheKey = 'ccxt_exchanges_status';
    const hit = this.getCached<{
      totalSupported: number;
      dryRun: boolean;
      defaultExchange: string;
      exchanges: CcxtExchangeStatus[];
    }>(cacheKey);
    if (hit) return hit;

    const statuses: CcxtExchangeStatus[] = await Promise.all(
      DEFAULT_CCXT_EXCHANGES.map(async (id): Promise<CcxtExchangeStatus> => {
        const creds = readOptionalExchangeCredentials(id, this.env);
        const start = Date.now();
        try {
          const ex = this.getOrCreateExchange(id, 'spot');
          await ex.fetchTicker('BTC/USDT');
          return {
            id,
            name: id.toUpperCase(),
            supportedMarkets: ['spot', 'swap'],
            default: id === 'okx',
            status: 'live',
            hasServerApiKey: Boolean(creds.apiKey),
            latencyMs: Date.now() - start,
            lastError: null,
          };
        } catch (err: any) {
          return {
            id,
            name: id.toUpperCase(),
            supportedMarkets: ['spot', 'swap'],
            default: id === 'okx',
            status: 'degraded',
            hasServerApiKey: Boolean(creds.apiKey),
            latencyMs: null,
            lastError: err?.message ? String(err.message).slice(0, 120) : 'تعذر الوصول إلى المنصة',
          };
        }
      })
    );

    const payload = {
      totalSupported: this.getSupportedExchangesCount(),
      dryRun: true,
      defaultExchange: 'okx',
      exchanges: statuses,
    };
    this.setCached(cacheKey, payload, 25_000);
    return payload;
  }

  public async fetchTicker(
    exchangeId: string,
    rawSymbol: string,
    marketReq?: string,
    spotOnlyOverride?: boolean
  ): Promise<CcxtNormalizedTicker> {
    const safeId = normalizeCcxtExchangeId(exchangeId);
    const symbol = normalizeCcxtPair(rawSymbol);
    const market = this.resolveMarket(marketReq, spotOnlyOverride);
    const cacheKey = `ticker:${safeId}:${market}:${symbol}`;
    const hit = this.getCached<CcxtNormalizedTicker>(cacheKey);
    if (hit) return hit;

    const order = [safeId, ...DEFAULT_CCXT_EXCHANGES.filter((e) => e !== safeId)];
    let lastErr: unknown = null;

    for (const candidateId of order) {
      try {
        const ex = this.getOrCreateExchange(candidateId, market);
        const t = await ex.fetchTicker(symbol);
        const last = Number(t?.last ?? t?.close ?? 0);
        if (!Number.isFinite(last) || last <= 0) {
          throw new Error('سعر غير صالح من المنصة');
        }
        const bid = Number(t?.bid) > 0 ? Number(t.bid) : last;
        const ask = Number(t?.ask) > 0 ? Number(t.ask) : last;
        const spreadAbs = Math.max(0, ask - bid);
        const spreadPct = bid > 0 ? (spreadAbs / bid) * 100 : 0;

        const normalized: CcxtNormalizedTicker = {
          exchange: candidateId,
          symbol,
          market,
          last,
          bid,
          ask,
          spreadAbs: Math.round(spreadAbs * 1e6) / 1e6,
          spreadPct: Math.round(spreadPct * 10000) / 10000,
          volume24h: Number.isFinite(Number(t?.baseVolume)) ? Number(t.baseVolume) : 0,
          quoteVolume24h: Number.isFinite(Number(t?.quoteVolume)) ? Number(t.quoteVolume) : 0,
          change24hPct: Number.isFinite(Number(t?.percentage))
            ? Math.round(Number(t.percentage) * 100) / 100
            : 0,
          timestamp: Number(t?.timestamp) || Date.now(),
          source: candidateId === safeId ? `ccxt:${candidateId}` : `ccxt:${candidateId} (fallback)`,
        };
        this.setCached(cacheKey, normalized, 10_000);
        return normalized;
      } catch (err) {
        lastErr = err;
      }
    }

    throw new Error(
      `تعذر جلب السعر الحي للزوج ${symbol}: ${(lastErr as Error)?.message || 'خطأ شبكة'}`
    );
  }

  public async fetchOhlcv(
    exchangeId: string,
    rawSymbol: string,
    timeframe = '1h',
    limit = 200,
    marketReq?: string,
    spotOnlyOverride?: boolean
  ): Promise<{
    exchange: string;
    symbol: string;
    market: CcxtMarketType;
    timeframe: string;
    fallbackUsed: boolean;
    candles: CcxtNormalizedCandle[];
  }> {
    const safeId = normalizeCcxtExchangeId(exchangeId);
    const symbol = normalizeCcxtPair(rawSymbol);
    const market = this.resolveMarket(marketReq, spotOnlyOverride);
    const safeTf = ALLOWED_TIMEFRAMES.has(timeframe) ? timeframe : '1h';
    const safeLimit = Math.max(10, Math.min(500, Math.floor(Number(limit) || 200)));
    const cacheKey = `ohlcv:${safeId}:${market}:${symbol}:${safeTf}:${safeLimit}`;
    const hit = this.getCached<{
      exchange: string;
      symbol: string;
      market: CcxtMarketType;
      timeframe: string;
      fallbackUsed: boolean;
      candles: CcxtNormalizedCandle[];
    }>(cacheKey);
    if (hit) return hit;

    const order = [safeId, ...DEFAULT_CCXT_EXCHANGES.filter((e) => e !== safeId)];
    let lastErr: unknown = null;

    for (const candidateId of order) {
      try {
        const ex = this.getOrCreateExchange(candidateId, market);
        const rawRows = await ex.fetchOHLCV(symbol, safeTf, undefined, safeLimit);
        const candles = normalizeCcxtOhlcvRows(rawRows);
        if (candles.length < 5) {
          throw new Error('بيانات شموع غير كافية');
        }
        const out = {
          exchange: candidateId,
          symbol,
          market,
          timeframe: safeTf,
          fallbackUsed: candidateId !== safeId,
          candles,
        };
        this.setCached(cacheKey, out, 20_000);
        return out;
      } catch (err) {
        lastErr = err;
      }
    }

    throw new Error(
      `تعذر جلب شموع OHLCV للزوج ${symbol}: ${(lastErr as Error)?.message || 'خطأ شبكة'}`
    );
  }

  public async fetchOrderBook(
    exchangeId: string,
    rawSymbol: string,
    limit = 25,
    marketReq?: string,
    spotOnlyOverride?: boolean
  ): Promise<CcxtNormalizedOrderBook> {
    const safeId = normalizeCcxtExchangeId(exchangeId);
    const symbol = normalizeCcxtPair(rawSymbol);
    const market = this.resolveMarket(marketReq, spotOnlyOverride);
    const safeLimit = Math.max(5, Math.min(100, Math.floor(Number(limit) || 25)));
    const cacheKey = `ob:${safeId}:${market}:${symbol}:${safeLimit}`;
    const hit = this.getCached<CcxtNormalizedOrderBook>(cacheKey);
    if (hit) return hit;

    const order = [safeId, ...DEFAULT_CCXT_EXCHANGES.filter((e) => e !== safeId)];
    let lastErr: unknown = null;

    for (const candidateId of order) {
      try {
        const ex = this.getOrCreateExchange(candidateId, market);
        const ob = await ex.fetchOrderBook(symbol, safeLimit);
        const bids = (ob?.bids || []).slice(0, safeLimit).map((lvl) => {
          const price = Number(lvl[0]) || 0;
          const amount = Number(lvl[1]) || 0;
          return {
            price,
            amount,
            notionalUsd: Math.round(price * amount * 100) / 100,
          };
        });
        const asks = (ob?.asks || []).slice(0, safeLimit).map((lvl) => {
          const price = Number(lvl[0]) || 0;
          const amount = Number(lvl[1]) || 0;
          return {
            price,
            amount,
            notionalUsd: Math.round(price * amount * 100) / 100,
          };
        });

        const bestBid = bids[0]?.price || 0;
        const bestAsk = asks[0]?.price || 0;
        const spreadAbs = Math.max(0, bestAsk - bestBid);
        const spreadPct = bestBid > 0 ? (spreadAbs / bestBid) * 100 : 0;
        const bidDepthUsd = bids.reduce((s, b) => s + b.notionalUsd, 0);
        const askDepthUsd = asks.reduce((s, a) => s + a.notionalUsd, 0);
        const totalDepth = bidDepthUsd + askDepthUsd;
        const imbalanceRatio = totalDepth > 0 ? bidDepthUsd / totalDepth : 0.5;

        const out: CcxtNormalizedOrderBook = {
          exchange: candidateId,
          symbol,
          market,
          bids,
          asks,
          bestBid,
          bestAsk,
          spreadAbs: Math.round(spreadAbs * 1e6) / 1e6,
          spreadPct: Math.round(spreadPct * 10000) / 10000,
          bidDepthUsd: Math.round(bidDepthUsd * 100) / 100,
          askDepthUsd: Math.round(askDepthUsd * 100) / 100,
          imbalanceRatio: Math.round(imbalanceRatio * 1000) / 1000,
          timestamp: Number(ob?.timestamp) || Date.now(),
        };
        this.setCached(cacheKey, out, 8_000);
        return out;
      } catch (err) {
        lastErr = err;
      }
    }

    throw new Error(
      `تعذر جلب دفتر الأوامر للزوج ${symbol}: ${(lastErr as Error)?.message || 'خطأ شبكة'}`
    );
  }

  public async compareSpreads(
    rawSymbol: string,
    marketReq?: string,
    spotOnlyOverride?: boolean
  ): Promise<CcxtSpreadComparisonResult> {
    const symbol = normalizeCcxtPair(rawSymbol);
    const market = this.resolveMarket(marketReq, spotOnlyOverride);
    const cacheKey = `spread:${market}:${symbol}`;
    const hit = this.getCached<CcxtSpreadComparisonResult>(cacheKey);
    if (hit) return hit;

    const items: CcxtSpreadComparisonItem[] = await Promise.all(
      DEFAULT_CCXT_EXCHANGES.map(async (id): Promise<CcxtSpreadComparisonItem> => {
        const start = Date.now();
        try {
          const ex = this.getOrCreateExchange(id, market);
          const t = await ex.fetchTicker(symbol);
          const last = Number(t?.last ?? t?.close ?? 0);
          const bid = Number(t?.bid) > 0 ? Number(t.bid) : last;
          const ask = Number(t?.ask) > 0 ? Number(t.ask) : last;
          const spreadPct = bid > 0 ? Math.round(((ask - bid) / bid) * 100000) / 1000 : 0;
          return {
            exchange: id,
            symbol,
            ok: last > 0,
            last: last > 0 ? last : null,
            bid: bid > 0 ? bid : null,
            ask: ask > 0 ? ask : null,
            spreadPct: last > 0 ? spreadPct : null,
            volume24hUsd: Number.isFinite(Number(t?.quoteVolume)) ? Math.round(Number(t.quoteVolume)) : null,
            latencyMs: Date.now() - start,
            error: null,
          };
        } catch (err: any) {
          return {
            exchange: id,
            symbol,
            ok: false,
            last: null,
            bid: null,
            ask: null,
            spreadPct: null,
            volume24hUsd: null,
            latencyMs: null,
            error: err?.message ? String(err.message).slice(0, 100) : 'غير متاح',
          };
        }
      })
    );

    const valid = items.filter((i) => i.ok && i.ask !== null && i.bid !== null && i.last !== null);
    let bestBuyExchange: string | null = null;
    let bestSellExchange: string | null = null;
    let minAsk = Infinity;
    let maxBid = -Infinity;

    for (const v of valid) {
      if ((v.ask as number) < minAsk) {
        minAsk = v.ask as number;
        bestBuyExchange = v.exchange;
      }
      if ((v.bid as number) > maxBid) {
        maxBid = v.bid as number;
        bestSellExchange = v.exchange;
      }
    }

    const prices = valid.map((v) => v.last as number);
    const maxPriceGapPct =
      prices.length >= 2 && Math.min(...prices) > 0
        ? Math.round(((Math.max(...prices) - Math.min(...prices)) / Math.min(...prices)) * 10000) / 100
        : 0;

    const result: CcxtSpreadComparisonResult = {
      symbol,
      market,
      bestBuyExchange,
      bestSellExchange,
      maxPriceGapPct,
      items,
      updatedAt: new Date().toISOString(),
    };
    this.setCached(cacheKey, result, 12_000);
    return result;
  }
}
