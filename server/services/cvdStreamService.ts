// Live Free Spot vs Futures CVD (Cumulative Volume Delta) Stream Service
// Connects to public Binance aggTrade WebSocket streams (zero API keys required).
// Computes Spot CVD, Futures CVD, CVD Spread (Spot - Futures), and detects Leverage Traps.

export type CvdSignalType =
  | 'SPOT_BACKED_BULL'
  | 'LEVERAGE_TRAP'
  | 'BEARISH_DISTRIBUTION'
  | 'SPOT_ABSORPTION'
  | 'NEUTRAL';

export interface AggTradeEvent {
  market: 'spot' | 'futures';
  price: number;
  quantity: number;
  isBuyerMaker: boolean; // true => seller-initiated (-delta), false => buyer-initiated (+delta)
  timestamp: number;
}

export interface CvdHistoryPoint {
  timestamp: number;
  spotCvdUsd: number;
  futuresCvdUsd: number;
  spreadUsd: number;
  price: number;
}

export interface CvdSnapshot {
  symbol: string;
  spotCvdUsd: number;
  futuresCvdUsd: number;
  cvdSpreadUsd: number; // Spot CVD - Futures CVD
  spotCvdTrend: number; // Normalized -1..+1 for MasterConfluenceEngine
  futuresCvdTrend: number; // Normalized -1..+1 for MasterConfluenceEngine
  spotPrice: number;
  futuresPrice: number;
  priceChangePct: number;
  signal: CvdSignalType;
  labelAr: string;
  badgeColor: 'emerald' | 'rose' | 'amber' | 'slate';
  descriptionAr: string;
  spotTradesCount: number;
  futuresTradesCount: number;
  spotWsConnected: boolean;
  futuresWsConnected: boolean;
  isLive: boolean;
  dataSource: 'live' | 'fallback';
  history: CvdHistoryPoint[];
  updatedAt: string;
}

function round(val: number, digits = 2): number {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function normalizeCvdSymbol(raw: string): string {
  const clean = String(raw || 'BTC')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/USDT$/, '');
  return clean || 'BTC';
}

/**
 * Pure CVD Aggregator — zero network dependencies, 100% unit-testable with mocked aggTrades.
 */
export class CvdAggregator {
  public readonly symbol: string;
  private spotCvd = 0;
  private futuresCvd = 0;
  private spotVolumeUsd = 0;
  private futuresVolumeUsd = 0;
  private spotPrice = 0;
  private futuresPrice = 0;
  private firstPrice = 0;
  private spotTradesCount = 0;
  private futuresTradesCount = 0;
  private history: CvdHistoryPoint[] = [];
  private lastBucketTs = 0;
  private readonly maxHistory = 120;

  constructor(symbol: string) {
    this.symbol = normalizeCvdSymbol(symbol);
  }

  public ingestTrade(trade: AggTradeEvent): void {
    const price = Number(trade.price);
    const qty = Number(trade.quantity);
    if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty <= 0) {
      return;
    }

    const notionalUsd = price * qty;
    // Buyer-initiated market order (!isBuyerMaker) => positive delta
    // Seller-initiated market order (isBuyerMaker) => negative delta
    const signedDeltaUsd = trade.isBuyerMaker ? -notionalUsd : notionalUsd;

    if (trade.market === 'spot') {
      this.spotCvd += signedDeltaUsd;
      this.spotVolumeUsd += notionalUsd;
      this.spotPrice = price;
      this.spotTradesCount++;
    } else {
      this.futuresCvd += signedDeltaUsd;
      this.futuresVolumeUsd += notionalUsd;
      this.futuresPrice = price;
      this.futuresTradesCount++;
    }

    if (this.firstPrice <= 0) {
      this.firstPrice = price;
    }

    const ts = Number(trade.timestamp) || Date.now();
    // Record rolling snapshot point every 1.5s (or always when building initial points)
    if (this.history.length === 0 || ts - this.lastBucketTs >= 1500) {
      this.lastBucketTs = ts;
      this.history.push({
        timestamp: ts,
        spotCvdUsd: round(this.spotCvd, 2),
        futuresCvdUsd: round(this.futuresCvd, 2),
        spreadUsd: round(this.spotCvd - this.futuresCvd, 2),
        price: this.spotPrice || this.futuresPrice,
      });
      if (this.history.length > this.maxHistory) {
        this.history.shift();
      }
    }
  }

  public reset(): void {
    this.spotCvd = 0;
    this.futuresCvd = 0;
    this.spotVolumeUsd = 0;
    this.futuresVolumeUsd = 0;
    this.spotTradesCount = 0;
    this.futuresTradesCount = 0;
    this.firstPrice = this.spotPrice || this.futuresPrice;
    this.history = [];
    this.lastBucketTs = 0;
  }

  public getSnapshot(status: {
    spotWsConnected?: boolean;
    futuresWsConnected?: boolean;
    isLiveOverride?: boolean;
  } = {}): CvdSnapshot {
    const activePrice = this.spotPrice || this.futuresPrice || 0;
    const priceChangePct =
      this.firstPrice > 0 && activePrice > 0
        ? round(((activePrice - this.firstPrice) / this.firstPrice) * 100, 3)
        : 0;

    // Normalize trends between -1 and +1 relative to total volume traded
    const spotTrend =
      this.spotVolumeUsd > 0 ? round(clamp((this.spotCvd / this.spotVolumeUsd) * 2.5, -1, 1), 3) : 0;
    const futuresTrend =
      this.futuresVolumeUsd > 0
        ? round(clamp((this.futuresCvd / this.futuresVolumeUsd) * 2.5, -1, 1), 3)
        : 0;
    const spreadUsd = round(this.spotCvd - this.futuresCvd, 2);

    const hasEnoughData = this.spotTradesCount > 0 || this.futuresTradesCount > 0;
    const isLive =
      status.isLiveOverride !== undefined
        ? status.isLiveOverride
        : Boolean((status.spotWsConnected || status.futuresWsConnected) && hasEnoughData);

    // Critical Pattern Detection:
    // 1) LEVERAGE_TRAP: Price rising (or flat-up) powered by positive Futures CVD while Spot CVD sells off
    // 2) SPOT_BACKED_BULL: Spot CVD rising positively AND stronger than Futures CVD
    // 3) SPOT_ABSORPTION: Price dropping while Spot CVD accumulates positively
    // 4) BEARISH_DISTRIBUTION: Both Spot & Futures CVD selling aggressively
    let signal: CvdSignalType = 'NEUTRAL';
    let labelAr = 'تدفق متوازن / حيادي';
    let badgeColor: CvdSnapshot['badgeColor'] = 'slate';
    let descriptionAr = 'لا يوجد تباين حرج بين تدفقات السبوت والفيوتشر حالياً.';

    if (this.futuresCvd > 0 && this.spotCvd < 0 && priceChangePct >= -0.05) {
      signal = 'LEVERAGE_TRAP';
      labelAr = 'فخ رافعة مالية (Leverage Trap)';
      badgeColor = 'rose';
      descriptionAr =
        'تحذير: السعر مدعوم بشراء الفيوتشر فقط بينما سوق السبوت يبيع/يصرّف! خطر تصفية عالية للرافعة المالية.';
    } else if (this.spotCvd > 0 && this.spotCvd >= this.futuresCvd && spotTrend > 0.08) {
      signal = 'SPOT_BACKED_BULL';
      labelAr = 'صعود مدعوم بالسبوت الحقيقي';
      badgeColor = 'emerald';
      descriptionAr =
        'إشارة صحية: طلب الشراء الفوري (Spot CVD) أقوى من الفيوتشر، ما يدعم استدامة الحركة الصاعدة.';
    } else if (this.spotCvd > 0 && priceChangePct < -0.08) {
      signal = 'SPOT_ABSORPTION';
      labelAr = 'امتصاص شراء سبوت أثناء الهبوط';
      badgeColor = 'amber';
      descriptionAr =
        'رغم تراجع السعر، يظهر تجميع إيجابي في سوق السبوت قد يمهّد لارتداد سعري.';
    } else if (this.spotCvd < 0 && this.futuresCvd < 0 && (spotTrend < -0.1 || futuresTrend < -0.1)) {
      signal = 'BEARISH_DISTRIBUTION';
      labelAr = 'تصريف وضغط بيعي مشترك';
      badgeColor = 'rose';
      descriptionAr =
        'ضغط بيعي سلبي في كل من سوق السبوت والفيوتشر — يُنصح بالحذر وتشديد إدارة المخاطر.';
    }

    return {
      symbol: this.symbol,
      spotCvdUsd: round(this.spotCvd, 2),
      futuresCvdUsd: round(this.futuresCvd, 2),
      cvdSpreadUsd: spreadUsd,
      spotCvdTrend: spotTrend,
      futuresCvdTrend: futuresTrend,
      spotPrice: round(this.spotPrice, 6),
      futuresPrice: round(this.futuresPrice, 6),
      priceChangePct,
      signal,
      labelAr,
      badgeColor,
      descriptionAr,
      spotTradesCount: this.spotTradesCount,
      futuresTradesCount: this.futuresTradesCount,
      spotWsConnected: Boolean(status.spotWsConnected),
      futuresWsConnected: Boolean(status.futuresWsConnected),
      isLive,
      dataSource: isLive ? 'live' : 'fallback',
      history: this.history.slice(-60),
      updatedAt: new Date().toISOString(),
    };
  }
}

interface SymbolStreamHandle {
  aggregator: CvdAggregator;
  spotWs: WebSocket | null;
  futuresWs: WebSocket | null;
  spotConnected: boolean;
  futuresConnected: boolean;
  lastAccessAt: number;
  closed: boolean;
  reconnectSpotTimer?: ReturnType<typeof setTimeout>;
  reconnectFuturesTimer?: ReturnType<typeof setTimeout>;
}

/**
 * Manages free public Binance Spot & Futures WebSocket aggTrade streams per symbol.
 * Uses native Node 22 WebSocket, zero API keys, and auto-cleans idle streams.
 */
export class CvdStreamManager {
  private readonly streams = new Map<string, SymbolStreamHandle>();
  private readonly idleTimeoutMs = 5 * 60 * 1000;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.cleanupTimer = setInterval(() => this.pruneIdleStreams(), 60_000);
    if (typeof (this.cleanupTimer as any).unref === 'function') {
      (this.cleanupTimer as any).unref();
    }
  }

  private connectWs(handle: SymbolStreamHandle, market: 'spot' | 'futures'): void {
    if (handle.closed) return;
    if (typeof WebSocket === 'undefined') return;

    const symLower = `${handle.aggregator.symbol.toLowerCase()}usdt`;
    const url =
      market === 'spot'
        ? `wss://stream.binance.com:9443/ws/${symLower}@aggTrade`
        : `wss://fstream.binance.com/ws/${symLower}@aggTrade`;

    try {
      const ws = new WebSocket(url);
      if (market === 'spot') handle.spotWs = ws;
      else handle.futuresWs = ws;

      ws.addEventListener('open', () => {
        if (market === 'spot') handle.spotConnected = true;
        else handle.futuresConnected = true;
      });

      ws.addEventListener('message', (event: MessageEvent) => {
        try {
          const msg = JSON.parse(String(event.data || '{}'));
          const price = Number(msg.p);
          const qty = Number(msg.q);
          const isBuyerMaker = Boolean(msg.m);
          const ts = Number(msg.T || msg.E) || Date.now();
          if (price > 0 && qty > 0) {
            handle.aggregator.ingestTrade({
              market,
              price,
              quantity: qty,
              isBuyerMaker,
              timestamp: ts,
            });
          }
        } catch {
          // ignore malformed frames
        }
      });

      const handleClose = () => {
        if (market === 'spot') handle.spotConnected = false;
        else handle.futuresConnected = false;
        if (handle.closed) return;
        const timer = setTimeout(() => this.connectWs(handle, market), 5000);
        if (typeof (timer as any).unref === 'function') (timer as any).unref();
        if (market === 'spot') handle.reconnectSpotTimer = timer;
        else handle.reconnectFuturesTimer = timer;
      };

      ws.addEventListener('close', handleClose);
      ws.addEventListener('error', () => {
        // Error handler prevents unhandled crash; close handler handles reconnection
      });
    } catch {
      if (market === 'spot') handle.spotConnected = false;
      else handle.futuresConnected = false;
    }
  }

  public ensureStream(rawSymbol: string): SymbolStreamHandle {
    const sym = normalizeCvdSymbol(rawSymbol);
    const existing = this.streams.get(sym);
    if (existing) {
      existing.lastAccessAt = Date.now();
      return existing;
    }

    const handle: SymbolStreamHandle = {
      aggregator: new CvdAggregator(sym),
      spotWs: null,
      futuresWs: null,
      spotConnected: false,
      futuresConnected: false,
      lastAccessAt: Date.now(),
      closed: false,
    };
    this.streams.set(sym, handle);
    this.connectWs(handle, 'spot');
    this.connectWs(handle, 'futures');
    return handle;
  }

  public getSnapshot(rawSymbol: string): CvdSnapshot {
    const handle = this.ensureStream(rawSymbol);
    return handle.aggregator.getSnapshot({
      spotWsConnected: handle.spotConnected,
      futuresWsConnected: handle.futuresConnected,
    });
  }

  private pruneIdleStreams(): void {
    const now = Date.now();
    for (const [sym, handle] of this.streams.entries()) {
      if (now - handle.lastAccessAt > this.idleTimeoutMs) {
        this.closeHandle(handle);
        this.streams.delete(sym);
      }
    }
  }

  private closeHandle(handle: SymbolStreamHandle): void {
    handle.closed = true;
    if (handle.reconnectSpotTimer) clearTimeout(handle.reconnectSpotTimer);
    if (handle.reconnectFuturesTimer) clearTimeout(handle.reconnectFuturesTimer);
    try { handle.spotWs?.close(); } catch {}
    try { handle.futuresWs?.close(); } catch {}
  }

  public shutdown(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    for (const handle of this.streams.values()) {
      this.closeHandle(handle);
    }
    this.streams.clear();
  }
}
