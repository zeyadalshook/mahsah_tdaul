import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import Database from 'better-sqlite3';
import express from 'express';
import {
  TestnetService,
  testnetRouter,
  floorToStep,
  roundToTick,
  validateAndNormalizeOrder,
  type SymbolExchangeFilters,
  type TestnetFetcher,
} from '../server/execution/testnetService';
import { PaperToTestnetBridge, buildBridgeClientOrderId } from '../server/execution/paperTestnetBridge';
import { PaperEngine } from '../server/paper/engine';

const ENV = {
  TESTNET_ENABLED: 'true',
  TESTNET_AUTO_BRIDGE: 'true',
  DRY_RUN: 'true',
  PAPER_OPERATOR_TOKEN: 'B'.repeat(40),
  BINANCE_TESTNET_API_KEY: 'testnet-key-bridge',
  BINANCE_TESTNET_API_SECRET: 'testnet-secret-bridge',
};

const BTC_FILTERS: SymbolExchangeFilters = {
  symbol: 'BTCUSDT',
  status: 'TRADING',
  minQty: 0.0001,
  maxQty: 1000,
  stepSize: 0.00001,
  minPrice: 0.01,
  maxPrice: 1_000_000,
  tickSize: 0.01,
  minNotional: 10,
  updatedAt: 1_700_000_000_000,
};

test('exchangeInfo filter math floors stepSize, rounds tickSize, and enforces minQty/minNotional', () => {
  assert.equal(floorToStep(0.123459, 0.00001), 0.12345);
  assert.equal(floorToStep(15.999, 0.1), 15.9);
  assert.equal(roundToTick(65123.456, 0.01), 65123.46);
  assert.equal(roundToTick(0.08764, 0.0001), 0.0876);

  const ok = validateAndNormalizeOrder(
    { symbol: 'BTCUSDT', side: 'BUY', quantity: 0.012349, stopLossPrice: 57123.456, clientOrderId: 'ord_check_001' },
    BTC_FILTERS,
    60000,
  );
  assert.equal(ok.quantity, 0.01234);
  assert.equal(ok.stopLossPrice, 57123.46);

  assert.throws(
    () => validateAndNormalizeOrder(
      { symbol: 'BTCUSDT', side: 'BUY', quantity: 0.00005, clientOrderId: 'ord_small_qty' },
      BTC_FILTERS,
      60000,
    ),
    /ORDER_BELOW_MIN_QTY/,
  );

  assert.throws(
    () => validateAndNormalizeOrder(
      { symbol: 'BTCUSDT', side: 'BUY', quantity: 0.0001, clientOrderId: 'ord_small_notional' },
      BTC_FILTERS,
      50000, // 0.0001 * 50000 = $5 < $10 minNotional
    ),
    /ORDER_BELOW_MIN_NOTIONAL/,
  );
});

test('PaperToTestnetBridge syncs filters, places normalized BUY/SELL + stop, records drift, and is idempotent', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());

  const calls: { method: string; path: string; params: URLSearchParams }[] = [];
  const fetcher: TestnetFetcher = async (url, init) => {
    assert.ok(url.startsWith('https://testnet.binance.vision/'));
    const parsed = new URL(url);
    calls.push({ method: init?.method ?? 'GET', path: parsed.pathname, params: parsed.searchParams });

    if (parsed.pathname === '/api/v3/exchangeInfo') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          symbols: [{
            symbol: 'BTCUSDT',
            status: 'TRADING',
            filters: [
              { filterType: 'LOT_SIZE', minQty: '0.00010000', maxQty: '1000.00000000', stepSize: '0.00001000' },
              { filterType: 'PRICE_FILTER', minPrice: '0.01000000', maxPrice: '1000000.00000000', tickSize: '0.01000000' },
              { filterType: 'NOTIONAL', minNotional: '10.00000000' },
            ],
          }],
        }),
      };
    }

    if (parsed.pathname === '/api/v3/order' && init?.method === 'POST') {
      const type = parsed.searchParams.get('type');
      const side = parsed.searchParams.get('side');
      const qty = Number(parsed.searchParams.get('quantity'));
      if (type === 'STOP_LOSS_LIMIT') {
        return { ok: true, status: 200, json: async () => ({ orderId: 7772, status: 'NEW' }) };
      }
      // Simulate +10 bps adverse slippage on BUY (60060 vs 60000) and +15 bps on SELL (61907 vs 62000)
      const fillPrice = side === 'BUY' ? 60060 : 61907;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          orderId: side === 'BUY' ? 7771 : 7773,
          status: 'FILLED',
          executedQty: String(qty),
          cummulativeQuoteQty: String(qty * fillPrice),
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ balances: [] }) };
  };

  const svc = new TestnetService(db, ENV, fetcher, () => 1_700_000_100_000);
  const bridge = new PaperToTestnetBridge(svc, { env: ENV, engineId: 'paper' });
  assert.equal(bridge.isActive(), true);

  const buyEvent = {
    at: 1_700_000_000_000,
    action: 'BUY' as const,
    message: 'شراء تجريبي BTC',
    symbol: 'BTCUSDT' as const,
    price: 60000,
    quantity: 0.012349,
  };
  const buyRes = await bridge.handlePaperEvent(buyEvent);
  assert.equal(buyRes.forwarded, true);
  assert.equal(buyRes.order?.requestedQuantity, 0.01234); // floored by LOT_SIZE stepSize
  assert.equal(buyRes.order?.stopExchangeOrderId, '7772');
  assert.equal(buyRes.drift?.slippageBps, 10);
  assert.ok(Math.abs((buyRes.drift?.driftUsdt ?? 0) - 0.7404) < 1e-4);

  // Replaying exact same PaperEvent must NOT submit duplicate exchange order or duplicate drift row!
  const dupRes = await bridge.handlePaperEvent(buyEvent);
  assert.equal(dupRes.forwarded, true);
  assert.equal(dupRes.order?.clientOrderId, buildBridgeClientOrderId(buyEvent));

  // Verify SELL also forwards cleanly and records adverse SELL slippage
  const sellRes = await bridge.handlePaperEvent({
    at: 1_700_000_050_000,
    action: 'SELL',
    message: 'خروج تجريبي BTC',
    symbol: 'BTCUSDT',
    price: 62000,
    quantity: 0.01234,
  });
  assert.equal(sellRes.forwarded, true);
  assert.equal(sellRes.drift?.slippageBps, 15);

  const summary = svc.getDriftSummary(10);
  assert.equal(summary.count, 2);
  assert.equal(summary.avgSlippageBps, 12.5);
  assert.equal(summary.maxAbsSlippageBps, 15);
  // Calls: 1 exchangeInfo + 1 BUY + 1 STOP_LOSS_LIMIT + 1 SELL = 4 calls total
  assert.equal(calls.length, 4);
});

test('Testnet bridge failure never breaks PaperEngine state commits, and drift/sync-filters routes require auth', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-bridge-'));
  const dbPath = join(dir, 'paper.db');
  const testDb = new Database(':memory:');
  let engine: PaperEngine | undefined;
  const app = express();
  app.use(express.json());

  const failingFetcher: TestnetFetcher = async (url) => {
    const path = new URL(url).pathname;
    if (path === '/api/v3/exchangeInfo') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          symbols: [{
            symbol: 'ETHUSDT',
            status: 'TRADING',
            filters: [
              { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '1000', stepSize: '0.001' },
              { filterType: 'PRICE_FILTER', minPrice: '0.01', maxPrice: '100000', tickSize: '0.01' },
              { filterType: 'NOTIONAL', minNotional: '10' },
            ],
          }],
        }),
      };
    }
    throw Error('TESTNET_OFFLINE');
  };

  const svc = new TestnetService(testDb, ENV, failingFetcher, () => 1_700_000_200_000);
  const bridge = new PaperToTestnetBridge(svc, { env: ENV });
  app.use('/api/execution/testnet', testnetRouter(svc, ENV));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    engine?.close();
    testDb.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;

  // PaperEngine listener throwing must NEVER abort SQLite state transition
  let callbackCalled = 0;
  engine = new PaperEngine(dbPath, async () => ({}), () => 1_700_000_200_000, () => {
    callbackCalled++;
    throw Error('SIMULATED_LISTENER_CRASH');
  });
  const snap = engine.control('resume');
  assert.equal(snap.systemState, 'PAPER');
  assert.equal(callbackCalled, 1);

  // Bridge failure returns cleanly without throwing
  const failRes = await bridge.handlePaperEvent({
    at: 1_700_000_200_000,
    action: 'BUY',
    message: 'ETH entry',
    symbol: 'ETHUSDT',
    price: 3000,
    quantity: 0.5,
  });
  assert.equal(failRes.forwarded, false);
  assert.match(failRes.reason ?? '', /TESTNET_OFFLINE/);

  // Unauthenticated access to new routes is blocked with 401
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/execution/testnet/drift`)).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/execution/testnet/sync-filters`, { method: 'POST' })).status, 401);

  // Authenticated access succeeds
  const authHeaders = { Authorization: `Bearer ${ENV.PAPER_OPERATOR_TOKEN}`, 'Content-Type': 'application/json' };
  const syncRes = await fetch(`http://127.0.0.1:${port}/api/execution/testnet/sync-filters`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ symbols: ['ETHUSDT'] }),
  });
  assert.equal(syncRes.status, 200);
  const syncBody = await syncRes.json() as { count: number };
  assert.equal(syncBody.count, 1);

  const driftRes = await fetch(`http://127.0.0.1:${port}/api/execution/testnet/drift`, { headers: authHeaders });
  assert.equal(driftRes.status, 200);
  const driftBody = await driftRes.json() as { count: number };
  assert.equal(driftBody.count, 0);
});
