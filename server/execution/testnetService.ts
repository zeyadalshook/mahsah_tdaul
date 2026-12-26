import { createHmac, timingSafeEqual } from 'node:crypto';
import type Database from 'better-sqlite3';
import { Router, type Request, type Response } from 'express';

// Strictly locked to Binance Spot Testnet ONLY. Mainnet URLs are forbidden here.
export const TESTNET_BASE_URL = 'https://testnet.binance.vision';
export const TESTNET_MAX_DRIFT_PCT = 1.0;

export interface TestnetOrderRequest {
  symbol: string;
  side: 'BUY' | 'SELL';
  type?: 'MARKET' | 'LIMIT' | 'STOP_LOSS_LIMIT';
  quantity: number;
  price?: number;
  stopLossPrice?: number;
  clientOrderId: string;
}

export interface TestnetStoredOrder {
  clientOrderId: string;
  exchangeOrderId: string | null;
  stopClientOrderId: string | null;
  stopExchangeOrderId: string | null;
  symbol: string;
  side: 'BUY' | 'SELL';
  type: string;
  requestedQuantity: number;
  executedQuantity: number;
  executedPrice: number;
  stopLossPrice: number | null;
  state: 'PENDING' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'REJECTED';
  createdAt: number;
  updatedAt: number;
}

export interface TestnetBalance {
  asset: string;
  free: number;
  locked: number;
  total: number;
}

export interface TestnetReconcileReport {
  ok: boolean;
  halted: boolean;
  maxDriftPct: number;
  checkedAt: number;
  discrepancies: { asset: string; localQty: number; exchangeQty: number; driftPct: number }[];
  pendingOrders: number;
}

export type TestnetFetcher = (
  url: string,
  init?: { method?: string; headers?: Record<string, string> },
) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

function assertTestnetUrl(url: string): void {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'testnet.binance.vision') {
    throw Error('FORBIDDEN_NON_TESTNET_HOST');
  }
}

function safeEqual(a: string, b: string): boolean {
  const l = Buffer.from(a);
  const r = Buffer.from(b);
  return l.length === r.length && timingSafeEqual(l, r);
}

function normalizeSymbol(symbol: string): string {
  const s = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z0-9]{5,15}$/.test(s)) throw Error('INVALID_SYMBOL');
  return s;
}

export interface SymbolExchangeFilters {
  symbol: string;
  status: string;
  minQty: number;
  maxQty: number;
  stepSize: number;
  minPrice: number;
  maxPrice: number;
  tickSize: number;
  minNotional: number;
  updatedAt: number;
}

export interface TestnetDriftRecord {
  recordedAt: number;
  clientOrderId: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  paperPrice: number;
  testnetPrice: number;
  quantity: number;
  slippageBps: number;
  driftUsdt: number;
  engineId: string;
}

export interface TestnetDriftSummary {
  count: number;
  avgSlippageBps: number;
  maxAbsSlippageBps: number;
  totalDriftUsdt: number;
  halted: boolean;
  haltReason: string | null;
  recent: TestnetDriftRecord[];
}

export function decimalsForStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 8;
  const s = step.toString().toLowerCase();
  if (s.includes('e-')) {
    const [mantissa, exp] = s.split('e-');
    const frac = mantissa.includes('.') ? mantissa.split('.')[1].length : 0;
    return Number(exp) + frac;
  }
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

export function floorToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (!Number.isFinite(step) || step <= 0) return Number(value.toFixed(8));
  const decimals = decimalsForStep(step);
  const steps = Math.floor(value / step + 1e-12);
  return Number((steps * step).toFixed(decimals));
}

export function roundToTick(price: number, tick: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  if (!Number.isFinite(tick) || tick <= 0) return Number(price.toFixed(8));
  const decimals = decimalsForStep(tick);
  const ticks = Math.round(price / tick);
  return Number((ticks * tick).toFixed(decimals));
}

export function validateAndNormalizeOrder(
  req: TestnetOrderRequest,
  filters: SymbolExchangeFilters,
  referencePrice?: number,
): { quantity: number; price?: number; stopLossPrice?: number } {
  if (filters.status && filters.status !== 'TRADING') {
    throw Error(`SYMBOL_NOT_TRADING:${filters.symbol}`);
  }
  const quantity = floorToStep(req.quantity, filters.stepSize);
  if (quantity <= 0 || quantity < filters.minQty) {
    throw Error(`ORDER_BELOW_MIN_QTY:${quantity}<${filters.minQty}`);
  }
  if (filters.maxQty > 0 && quantity > filters.maxQty) {
    throw Error(`ORDER_ABOVE_MAX_QTY:${quantity}>${filters.maxQty}`);
  }
  let price = req.price;
  if (price !== undefined) {
    price = roundToTick(price, filters.tickSize);
    if (filters.minPrice > 0 && price < filters.minPrice) {
      throw Error(`PRICE_BELOW_MIN:${price}<${filters.minPrice}`);
    }
    if (filters.maxPrice > 0 && price > filters.maxPrice) {
      throw Error(`PRICE_ABOVE_MAX:${price}>${filters.maxPrice}`);
    }
  }
  let stopLossPrice = req.stopLossPrice;
  if (stopLossPrice !== undefined && stopLossPrice > 0) {
    stopLossPrice = roundToTick(stopLossPrice, filters.tickSize);
  }
  const notionalPrice = price ?? referencePrice ?? 0;
  if (filters.minNotional > 0 && notionalPrice > 0) {
    const notional = quantity * notionalPrice;
    if (notional + 1e-9 < filters.minNotional) {
      throw Error(`ORDER_BELOW_MIN_NOTIONAL:${notional.toFixed(4)}<${filters.minNotional}`);
    }
  }
  return { quantity, price, stopLossPrice };
}

export class TestnetService {
  private readonly baseUrl = TESTNET_BASE_URL;
  private readonly filtersCache = new Map<string, SymbolExchangeFilters>();
  private halted = false;
  private haltReason: string | null = null;

  constructor(
    private readonly db: Database.Database,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetcher: TestnetFetcher = (url, init) => fetch(url, init),
    private readonly clock: () => number = Date.now,
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS testnet_orders_v1 (
        client_order_id TEXT PRIMARY KEY,
        exchange_order_id TEXT,
        stop_client_order_id TEXT,
        stop_exchange_order_id TEXT,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        type TEXT NOT NULL,
        requested_qty REAL NOT NULL,
        executed_qty REAL NOT NULL DEFAULT 0,
        executed_price REAL NOT NULL DEFAULT 0,
        stop_loss_price REAL,
        state TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS testnet_state_v1 (
        id INTEGER PRIMARY KEY CHECK(id=1),
        halted INTEGER NOT NULL DEFAULT 0,
        halt_reason TEXT,
        last_reconcile_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS testnet_filters_v1 (
        symbol TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        min_qty REAL NOT NULL,
        max_qty REAL NOT NULL,
        step_size REAL NOT NULL,
        min_price REAL NOT NULL,
        max_price REAL NOT NULL,
        tick_size REAL NOT NULL,
        min_notional REAL NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS testnet_drift_v1 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recorded_at INTEGER NOT NULL,
        client_order_id TEXT NOT NULL UNIQUE,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        paper_price REAL NOT NULL,
        testnet_price REAL NOT NULL,
        quantity REAL NOT NULL,
        slippage_bps REAL NOT NULL,
        drift_usdt REAL NOT NULL,
        engine_id TEXT NOT NULL DEFAULT 'paper'
      );
    `);
    this.db.prepare('INSERT OR IGNORE INTO testnet_state_v1(id, halted) VALUES (1, 0)').run();
    const row = this.db.prepare('SELECT halted, halt_reason FROM testnet_state_v1 WHERE id=1').get() as { halted: number; halt_reason: string | null } | undefined;
    if (row) {
      this.halted = !!row.halted;
      this.haltReason = row.halt_reason;
    }
    const filterRows = this.db.prepare('SELECT * FROM testnet_filters_v1').all() as any[];
    for (const f of filterRows) {
      this.filtersCache.set(f.symbol, {
        symbol: f.symbol,
        status: f.status,
        minQty: f.min_qty,
        maxQty: f.max_qty,
        stepSize: f.step_size,
        minPrice: f.min_price,
        maxPrice: f.max_price,
        tickSize: f.tick_size,
        minNotional: f.min_notional,
        updatedAt: f.updated_at,
      });
    }
  }

  public getSymbolFilters(symbol: string): SymbolExchangeFilters | null {
    return this.filtersCache.get(normalizeSymbol(symbol)) ?? null;
  }

  public setSymbolFilters(filters: SymbolExchangeFilters): void {
    const clean = normalizeSymbol(filters.symbol);
    const normalized: SymbolExchangeFilters = { ...filters, symbol: clean };
    this.filtersCache.set(clean, normalized);
    this.db.prepare(`
      INSERT OR REPLACE INTO testnet_filters_v1(
        symbol, status, min_qty, max_qty, step_size, min_price, max_price, tick_size, min_notional, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(
      normalized.symbol, normalized.status, normalized.minQty, normalized.maxQty, normalized.stepSize,
      normalized.minPrice, normalized.maxPrice, normalized.tickSize, normalized.minNotional, normalized.updatedAt,
    );
  }

  public async syncExchangeFilters(symbols?: readonly string[]): Promise<SymbolExchangeFilters[]> {
    const query = symbols && symbols.length > 0
      ? `?symbols=${encodeURIComponent(JSON.stringify(symbols.map(normalizeSymbol)))}`
      : '';
    const url = `${this.baseUrl}/api/v3/exchangeInfo${query}`;
    assertTestnetUrl(url);
    const res = await this.fetcher(url, { method: 'GET' });
    if (!res.ok) throw Error(`TESTNET_EXCHANGE_INFO_HTTP_${res.status}`);
    const data = await res.json();
    const list: any[] = Array.isArray(data?.symbols) ? data.symbols : [];
    const now = this.clock();
    const synced: SymbolExchangeFilters[] = [];
    for (const s of list) {
      const symbol = String(s?.symbol ?? '');
      if (!/^[A-Z0-9]{5,15}$/.test(symbol)) continue;
      const filters: any[] = Array.isArray(s?.filters) ? s.filters : [];
      const lot = filters.find(f => f?.filterType === 'LOT_SIZE') ?? {};
      const priceF = filters.find(f => f?.filterType === 'PRICE_FILTER') ?? {};
      const notional = filters.find(f => f?.filterType === 'NOTIONAL' || f?.filterType === 'MIN_NOTIONAL') ?? {};
      const parsed: SymbolExchangeFilters = {
        symbol,
        status: String(s?.status ?? 'TRADING'),
        minQty: Number(lot.minQty ?? 0),
        maxQty: Number(lot.maxQty ?? 0),
        stepSize: Number(lot.stepSize ?? 0),
        minPrice: Number(priceF.minPrice ?? 0),
        maxPrice: Number(priceF.maxPrice ?? 0),
        tickSize: Number(priceF.tickSize ?? 0),
        minNotional: Number(notional.minNotional ?? 0),
        updatedAt: now,
      };
      this.setSymbolFilters(parsed);
      synced.push(parsed);
    }
    return synced;
  }

  public recordDrift(input: {
    clientOrderId: string;
    symbol: string;
    side: 'BUY' | 'SELL';
    paperPrice: number;
    testnetPrice: number;
    quantity: number;
    engineId?: string;
  }): TestnetDriftRecord {
    const cleanSymbol = normalizeSymbol(input.symbol);
    const recordedAt = this.clock();
    // Positive slippageBps / driftUsdt means Testnet fill was worse than Paper price.
    const diff = input.side === 'BUY'
      ? input.testnetPrice - input.paperPrice
      : input.paperPrice - input.testnetPrice;
    const slippageBps = input.paperPrice > 0 ? Number(((diff / input.paperPrice) * 10_000).toFixed(4)) : 0;
    const driftUsdt = Number((diff * input.quantity).toFixed(6));
    const engineId = input.engineId ?? 'paper';
    this.db.prepare(`
      INSERT OR IGNORE INTO testnet_drift_v1(
        recorded_at, client_order_id, symbol, side, paper_price, testnet_price, quantity, slippage_bps, drift_usdt, engine_id
      ) VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(
      recordedAt, input.clientOrderId, cleanSymbol, input.side,
      input.paperPrice, input.testnetPrice, input.quantity, slippageBps, driftUsdt, engineId,
    );
    return {
      recordedAt,
      clientOrderId: input.clientOrderId,
      symbol: cleanSymbol,
      side: input.side,
      paperPrice: input.paperPrice,
      testnetPrice: input.testnetPrice,
      quantity: input.quantity,
      slippageBps,
      driftUsdt,
      engineId,
    };
  }

  public getDriftSummary(limit = 50): TestnetDriftSummary {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const agg = this.db.prepare(`
      SELECT
        COUNT(*) AS cnt,
        COALESCE(AVG(slippage_bps), 0) AS avg_bps,
        COALESCE(MAX(ABS(slippage_bps)), 0) AS max_abs_bps,
        COALESCE(SUM(drift_usdt), 0) AS total_drift
      FROM testnet_drift_v1
    `).get() as { cnt: number; avg_bps: number; max_abs_bps: number; total_drift: number };
    const rows = this.db.prepare(`
      SELECT * FROM testnet_drift_v1 ORDER BY id DESC LIMIT ?
    `).all(safeLimit) as any[];
    return {
      count: agg.cnt,
      avgSlippageBps: Number(agg.avg_bps.toFixed(4)),
      maxAbsSlippageBps: Number(agg.max_abs_bps.toFixed(4)),
      totalDriftUsdt: Number(agg.total_drift.toFixed(6)),
      halted: this.halted,
      haltReason: this.haltReason,
      recent: rows.map(r => ({
        recordedAt: r.recorded_at,
        clientOrderId: r.client_order_id,
        symbol: r.symbol,
        side: r.side,
        paperPrice: r.paper_price,
        testnetPrice: r.testnet_price,
        quantity: r.quantity,
        slippageBps: r.slippage_bps,
        driftUsdt: r.drift_usdt,
        engineId: r.engine_id,
      })),
    };
  }

  public isEnabled(): boolean {
    const enabledFlag = this.env.TESTNET_ENABLED === 'true';
    const hasKeys = !!(this.env.BINANCE_TESTNET_API_KEY?.trim() && this.env.BINANCE_TESTNET_API_SECRET?.trim());
    const dryRunLocked = (this.env.DRY_RUN ?? 'true') !== 'false';
    return enabledFlag && hasKeys && dryRunLocked;
  }

  public isHalted(): { halted: boolean; reason: string | null } {
    return { halted: this.halted, reason: this.haltReason };
  }

  private setHalt(halted: boolean, reason: string | null) {
    this.halted = halted;
    this.haltReason = reason;
    this.db.prepare('UPDATE testnet_state_v1 SET halted=?, halt_reason=?, last_reconcile_at=? WHERE id=1')
      .run(halted ? 1 : 0, reason, this.clock());
  }

  private sign(query: string): string {
    const secret = this.env.BINANCE_TESTNET_API_SECRET ?? '';
    return createHmac('sha256', secret).update(query).digest('hex');
  }

  private async signedRequest(method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string | number> = {}) {
    if (!this.isEnabled()) throw Error('TESTNET_DISABLED');
    const apiKey = this.env.BINANCE_TESTNET_API_KEY ?? '';
    const qs = new URLSearchParams({
      ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
      recvWindow: '5000',
      timestamp: String(this.clock()),
    }).toString();
    const signature = this.sign(qs);
    const url = `${this.baseUrl}${path}?${qs}&signature=${signature}`;
    assertTestnetUrl(url);
    const res = await this.fetcher(url, {
      method,
      headers: { 'X-MBX-APIKEY': apiKey },
    });
    if (!res.ok) {
      throw Error(`TESTNET_HTTP_${res.status}`);
    }
    return await res.json();
  }

  public getStoredOrder(clientOrderId: string): TestnetStoredOrder | null {
    const row = this.db.prepare('SELECT * FROM testnet_orders_v1 WHERE client_order_id=?').get(clientOrderId) as any;
    if (!row) return null;
    return {
      clientOrderId: row.client_order_id,
      exchangeOrderId: row.exchange_order_id,
      stopClientOrderId: row.stop_client_order_id,
      stopExchangeOrderId: row.stop_exchange_order_id,
      symbol: row.symbol,
      side: row.side,
      type: row.type,
      requestedQuantity: row.requested_qty,
      executedQuantity: row.executed_qty,
      executedPrice: row.executed_price,
      stopLossPrice: row.stop_loss_price,
      state: row.state,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private saveOrder(order: TestnetStoredOrder) {
    this.db.prepare(`
      INSERT OR REPLACE INTO testnet_orders_v1(
        client_order_id, exchange_order_id, stop_client_order_id, stop_exchange_order_id,
        symbol, side, type, requested_qty, executed_qty, executed_price, stop_loss_price,
        state, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      order.clientOrderId, order.exchangeOrderId, order.stopClientOrderId, order.stopExchangeOrderId,
      order.symbol, order.side, order.type, order.requestedQuantity, order.executedQuantity,
      order.executedPrice, order.stopLossPrice, order.state, order.createdAt, order.updatedAt,
    );
  }

  private mapExchangeState(status: string | undefined, executedQty: number, requestedQty: number): TestnetStoredOrder['state'] {
    if (status === 'FILLED' || (executedQty > 0 && executedQty >= requestedQty)) return 'FILLED';
    if (status === 'PARTIALLY_FILLED' || (executedQty > 0 && executedQty < requestedQty)) return 'PARTIALLY_FILLED';
    if (status === 'CANCELED' || status === 'EXPIRED') return 'CANCELED';
    if (status === 'REJECTED') return 'REJECTED';
    return 'PENDING';
  }

  private computeAvgPrice(data: any): number {
    const executed = Number(data?.executedQty ?? 0);
    const quoteQty = Number(data?.cummulativeQuoteQty ?? 0);
    if (executed > 0 && quoteQty > 0) return quoteQty / executed;
    return Number(data?.price ?? 0);
  }

  public async getBalances(): Promise<TestnetBalance[]> {
    const data = await this.signedRequest('GET', '/api/v3/account');
    const balances: any[] = Array.isArray(data?.balances) ? data.balances : [];
    return balances
      .map(b => {
        const free = Number(b.free ?? 0);
        const locked = Number(b.locked ?? 0);
        return { asset: String(b.asset), free, locked, total: free + locked };
      })
      .filter(b => Number.isFinite(b.total) && b.total > 0);
  }

  // Idempotent order creation with exchangeInfo filter normalization, partial-fill tracking, and automatic stop order on BUY.
  public async placeOrder(req: TestnetOrderRequest, referencePrice?: number): Promise<TestnetStoredOrder> {
    if (!req.clientOrderId || !/^[a-zA-Z0-9_-]{8,64}$/.test(req.clientOrderId)) {
      throw Error('INVALID_CLIENT_ORDER_ID');
    }
    const symbol = normalizeSymbol(req.symbol);
    if (!Number.isFinite(req.quantity) || req.quantity <= 0) throw Error('INVALID_QUANTITY');
    if (req.side !== 'BUY' && req.side !== 'SELL') throw Error('INVALID_SIDE');

    // Idempotency: return existing persisted order instead of submitting a duplicate!
    const existing = this.getStoredOrder(req.clientOrderId);
    if (existing) return existing;

    if (req.side === 'BUY' && this.halted) {
      throw Error(`TESTNET_HALTED: ${this.haltReason ?? 'drift or operator halt'}`);
    }

    const filters = this.filtersCache.get(symbol);
    let normalizedQty = req.quantity;
    let normalizedPrice = req.price;
    let normalizedStop = req.stopLossPrice;
    if (filters) {
      const checked = validateAndNormalizeOrder({ ...req, symbol }, filters, referencePrice);
      normalizedQty = checked.quantity;
      normalizedPrice = checked.price;
      normalizedStop = checked.stopLossPrice;
    }

    const now = this.clock();
    const orderType = req.type ?? 'MARKET';
    const pending: TestnetStoredOrder = {
      clientOrderId: req.clientOrderId,
      exchangeOrderId: null,
      stopClientOrderId: null,
      stopExchangeOrderId: null,
      symbol,
      side: req.side,
      type: orderType,
      requestedQuantity: normalizedQty,
      executedQuantity: 0,
      executedPrice: 0,
      stopLossPrice: normalizedStop ?? null,
      state: 'PENDING',
      createdAt: now,
      updatedAt: now,
    };
    this.saveOrder(pending);

    const params: Record<string, string | number> = {
      symbol,
      side: req.side,
      type: orderType,
      quantity: normalizedQty,
      newClientOrderId: req.clientOrderId,
    };
    if (orderType === 'LIMIT' && normalizedPrice) {
      params.price = normalizedPrice;
      params.timeInForce = 'GTC';
    }

    let exchangeRes: any;
    try {
      exchangeRes = await this.signedRequest('POST', '/api/v3/order', params);
    } catch (err) {
      // Keep the PENDING record so a restart/reconcile resolves it without duplicate resend!
      throw err;
    }

    const executedQty = Number(exchangeRes?.executedQty ?? 0);
    const avgPrice = this.computeAvgPrice(exchangeRes);
    const state = this.mapExchangeState(exchangeRes?.status, executedQty, normalizedQty);
    const updated: TestnetStoredOrder = {
      ...pending,
      exchangeOrderId: exchangeRes?.orderId != null ? String(exchangeRes.orderId) : null,
      executedQuantity: executedQty,
      executedPrice: avgPrice,
      state,
      updatedAt: this.clock(),
    };

    // Attach real exchange-side protective stop order on BUY fills (STOP_LOSS_LIMIT on Testnet).
    if (req.side === 'BUY' && executedQty > 0 && normalizedStop && normalizedStop > 0) {
      const stopClientId = `${req.clientOrderId}_sl`.slice(0, 36);
      const stopQty = filters ? floorToStep(executedQty, filters.stepSize) : executedQty;
      const stopPrice = filters ? roundToTick(normalizedStop, filters.tickSize) : normalizedStop;
      const rawLimit = stopPrice * 0.995;
      const stopLimit = filters ? roundToTick(rawLimit, filters.tickSize) : Number(rawLimit.toFixed(8));
      try {
        const stopRes = await this.signedRequest('POST', '/api/v3/order', {
          symbol,
          side: 'SELL',
          type: 'STOP_LOSS_LIMIT',
          timeInForce: 'GTC',
          quantity: stopQty,
          stopPrice,
          price: stopLimit,
          newClientOrderId: stopClientId,
        });
        updated.stopClientOrderId = stopClientId;
        updated.stopExchangeOrderId = stopRes?.orderId != null ? String(stopRes.orderId) : null;
      } catch {
        // Halt new entries if exchange-side protective stop could not be placed.
        this.setHalt(true, `تعذّر وضع أمر وقف الخسارة في Testnet لرمز ${symbol}`);
      }
    }

    this.saveOrder(updated);
    return updated;
  }

  public async getOrderStatus(symbol: string, clientOrderId: string): Promise<TestnetStoredOrder | null> {
    const cleanSymbol = normalizeSymbol(symbol);
    const existing = this.getStoredOrder(clientOrderId);
    const data = await this.signedRequest('GET', '/api/v3/order', {
      symbol: cleanSymbol,
      origClientOrderId: clientOrderId,
    });
    const executedQty = Number(data?.executedQty ?? 0);
    const origQty = Number(data?.origQty ?? existing?.requestedQuantity ?? 0);
    const updated: TestnetStoredOrder = {
      clientOrderId,
      exchangeOrderId: data?.orderId != null ? String(data.orderId) : existing?.exchangeOrderId ?? null,
      stopClientOrderId: existing?.stopClientOrderId ?? null,
      stopExchangeOrderId: existing?.stopExchangeOrderId ?? null,
      symbol: cleanSymbol,
      side: (data?.side ?? existing?.side ?? 'BUY') as 'BUY' | 'SELL',
      type: String(data?.type ?? existing?.type ?? 'MARKET'),
      requestedQuantity: origQty,
      executedQuantity: executedQty,
      executedPrice: this.computeAvgPrice(data),
      stopLossPrice: existing?.stopLossPrice ?? null,
      state: this.mapExchangeState(data?.status, executedQty, origQty),
      createdAt: existing?.createdAt ?? this.clock(),
      updatedAt: this.clock(),
    };
    this.saveOrder(updated);
    return updated;
  }

  public async cancelOrder(symbol: string, clientOrderId: string): Promise<boolean> {
    const cleanSymbol = normalizeSymbol(symbol);
    await this.signedRequest('DELETE', '/api/v3/order', {
      symbol: cleanSymbol,
      origClientOrderId: clientOrderId,
    });
    const existing = this.getStoredOrder(clientOrderId);
    if (existing) {
      this.saveOrder({ ...existing, state: 'CANCELED', updatedAt: this.clock() });
    }
    return true;
  }

  public async cancelAll(symbol?: string): Promise<number> {
    if (symbol) {
      const clean = normalizeSymbol(symbol);
      const data = await this.signedRequest('DELETE', '/api/v3/openOrders', { symbol: clean });
      return Array.isArray(data) ? data.length : 0;
    }
    const openSymbols = this.db
      .prepare("SELECT DISTINCT symbol FROM testnet_orders_v1 WHERE state IN ('PENDING','PARTIALLY_FILLED')")
      .all() as { symbol: string }[];
    let total = 0;
    for (const row of openSymbols) {
      const data = await this.signedRequest('DELETE', '/api/v3/openOrders', { symbol: row.symbol });
      total += Array.isArray(data) ? data.length : 0;
    }
    return total;
  }

  // Reconcile pending orders and local vs exchange balances; halts new BUY entries on drift.
  public async reconcilePositions(maxDriftPct = TESTNET_MAX_DRIFT_PCT): Promise<TestnetReconcileReport> {
    const pendingRows = this.db
      .prepare("SELECT symbol, client_order_id FROM testnet_orders_v1 WHERE state IN ('PENDING','PARTIALLY_FILLED')")
      .all() as { symbol: string; client_order_id: string }[];

    for (const row of pendingRows) {
      try {
        await this.getOrderStatus(row.symbol, row.client_order_id);
      } catch {
        this.setHalt(true, `تعذّر مطابقة الأمر المعلّق ${row.client_order_id}`);
      }
    }

    const balances = await this.getBalances();
    const exchangeMap = new Map<string, number>();
    for (const b of balances) exchangeMap.set(b.asset, b.total);

    const localNet = new Map<string, number>();
    const fills = this.db
      .prepare("SELECT symbol, side, executed_qty FROM testnet_orders_v1 WHERE executed_qty > 0")
      .all() as { symbol: string; side: 'BUY' | 'SELL'; executed_qty: number }[];
    for (const f of fills) {
      const asset = f.symbol.replace(/USDT$/, '');
      const prev = localNet.get(asset) ?? 0;
      localNet.set(asset, prev + (f.side === 'BUY' ? f.executed_qty : -f.executed_qty));
    }

    const discrepancies: TestnetReconcileReport['discrepancies'] = [];
    let worst = 0;
    for (const [asset, localQty] of localNet) {
      if (localQty <= 1e-8) continue;
      const exchangeQty = exchangeMap.get(asset) ?? 0;
      const driftPct = Math.abs(exchangeQty - localQty) / Math.max(localQty, 1e-8) * 100;
      worst = Math.max(worst, driftPct);
      if (driftPct > maxDriftPct) {
        discrepancies.push({ asset, localQty, exchangeQty, driftPct: Number(driftPct.toFixed(4)) });
      }
    }

    const stillPending = (
      this.db.prepare("SELECT COUNT(*) AS c FROM testnet_orders_v1 WHERE state IN ('PENDING','PARTIALLY_FILLED')").get() as { c: number }
    ).c;

    if (discrepancies.length > 0) {
      this.setHalt(true, `فجوة مطابقة الأرصدة تجاوزت الحد (${worst.toFixed(2)}%)`);
    } else if (!this.halted) {
      this.db.prepare('UPDATE testnet_state_v1 SET last_reconcile_at=? WHERE id=1').run(this.clock());
    }

    return {
      ok: discrepancies.length === 0 && !this.halted,
      halted: this.halted,
      maxDriftPct: Number(worst.toFixed(4)),
      checkedAt: this.clock(),
      discrepancies,
      pendingOrders: stillPending,
    };
  }
}

export function testnetRouter(service: TestnetService, env: NodeJS.ProcessEnv = process.env) {
  const router = Router();
  const token = (env.PAPER_OPERATOR_TOKEN ?? '').trim();
  const tokenConfigured = /^[a-zA-Z0-9_-]{32,128}$/.test(token);

  router.use((req: Request, res: Response, next) => {
    res.set('Cache-Control', 'no-store');
    if (!tokenConfigured || !service.isEnabled()) {
      return res.status(503).json({ error: 'TESTNET_DISABLED' });
    }
    const auth = req.get('Authorization') ?? '';
    if (!safeEqual(auth, `Bearer ${token}`)) {
      return res.status(401).json({ error: 'OPERATOR_REQUIRED' });
    }
    next();
  });

  router.get('/balances', async (_req, res) => {
    try { res.json(await service.getBalances()); }
    catch (e: any) { res.status(502).json({ error: e?.message ?? 'TESTNET_ERROR' }); }
  });

  router.post('/order', async (req, res) => {
    try { res.json(await service.placeOrder(req.body)); }
    catch (e: any) { res.status(400).json({ error: e?.message ?? 'TESTNET_ORDER_ERROR' }); }
  });

  router.get('/order/:symbol/:clientOrderId', async (req, res) => {
    try {
      const order = await service.getOrderStatus(req.params.symbol, req.params.clientOrderId);
      if (!order) return res.status(404).json({ error: 'NOT_FOUND' });
      res.json(order);
    } catch (e: any) { res.status(502).json({ error: e?.message ?? 'TESTNET_ERROR' }); }
  });

  router.delete('/order/:symbol/:clientOrderId', async (req, res) => {
    try { res.json({ canceled: await service.cancelOrder(req.params.symbol, req.params.clientOrderId) }); }
    catch (e: any) { res.status(502).json({ error: e?.message ?? 'TESTNET_ERROR' }); }
  });

  router.post('/cancel-all', async (req, res) => {
    try { res.json({ canceledCount: await service.cancelAll(req.body?.symbol) }); }
    catch (e: any) { res.status(502).json({ error: e?.message ?? 'TESTNET_ERROR' }); }
  });

  router.post('/reconcile', async (req, res) => {
    try {
      const maxDrift = Number(req.body?.maxDriftPct) || TESTNET_MAX_DRIFT_PCT;
      res.json(await service.reconcilePositions(maxDrift));
    } catch (e: any) { res.status(502).json({ error: e?.message ?? 'TESTNET_ERROR' }); }
  });

  router.post('/sync-filters', async (req, res) => {
    try {
      const symbols = Array.isArray(req.body?.symbols) ? req.body.symbols.map(String) : undefined;
      const synced = await service.syncExchangeFilters(symbols);
      res.json({ count: synced.length, symbols: synced });
    } catch (e: any) { res.status(502).json({ error: e?.message ?? 'TESTNET_FILTERS_ERROR' }); }
  });

  router.get('/drift', (req, res) => {
    try {
      const limit = Number(req.query.limit) || 50;
      res.json(service.getDriftSummary(limit));
    } catch (e: any) { res.status(500).json({ error: e?.message ?? 'TESTNET_DRIFT_ERROR' }); }
  });

  return router;
}
