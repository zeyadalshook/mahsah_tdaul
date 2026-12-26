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

export class TestnetService {
  private readonly baseUrl = TESTNET_BASE_URL;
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
    `);
    this.db.prepare('INSERT OR IGNORE INTO testnet_state_v1(id, halted) VALUES (1, 0)').run();
    const row = this.db.prepare('SELECT halted, halt_reason FROM testnet_state_v1 WHERE id=1').get() as { halted: number; halt_reason: string | null } | undefined;
    if (row) {
      this.halted = !!row.halted;
      this.haltReason = row.halt_reason;
    }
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

  // Idempotent order creation with partial-fill tracking and automatic exchange-side stop order on BUY.
  public async placeOrder(req: TestnetOrderRequest): Promise<TestnetStoredOrder> {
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
      requestedQuantity: req.quantity,
      executedQuantity: 0,
      executedPrice: 0,
      stopLossPrice: req.stopLossPrice ?? null,
      state: 'PENDING',
      createdAt: now,
      updatedAt: now,
    };
    this.saveOrder(pending);

    const params: Record<string, string | number> = {
      symbol,
      side: req.side,
      type: orderType,
      quantity: req.quantity,
      newClientOrderId: req.clientOrderId,
    };
    if (orderType === 'LIMIT' && req.price) {
      params.price = req.price;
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
    const state = this.mapExchangeState(exchangeRes?.status, executedQty, req.quantity);
    const updated: TestnetStoredOrder = {
      ...pending,
      exchangeOrderId: exchangeRes?.orderId != null ? String(exchangeRes.orderId) : null,
      executedQuantity: executedQty,
      executedPrice: avgPrice,
      state,
      updatedAt: this.clock(),
    };

    // Attach real exchange-side protective stop order on BUY fills (STOP_LOSS_LIMIT on Testnet).
    if (req.side === 'BUY' && executedQty > 0 && req.stopLossPrice && req.stopLossPrice > 0) {
      const stopClientId = `${req.clientOrderId}_sl`.slice(0, 36);
      const stopLimit = Number((req.stopLossPrice * 0.995).toFixed(8));
      try {
        const stopRes = await this.signedRequest('POST', '/api/v3/order', {
          symbol,
          side: 'SELL',
          type: 'STOP_LOSS_LIMIT',
          timeInForce: 'GTC',
          quantity: executedQty,
          stopPrice: req.stopLossPrice,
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

  return router;
}
