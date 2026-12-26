import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { once } from 'node:events';
import express from 'express';
import { TestnetService, testnetRouter, type TestnetFetcher } from '../server/execution/testnetService';

const ENV = {
  TESTNET_ENABLED: 'true',
  DRY_RUN: 'true',
  PAPER_OPERATOR_TOKEN: 'T'.repeat(40),
  BINANCE_TESTNET_API_KEY: 'testnet-key-only',
  BINANCE_TESTNET_API_SECRET: 'testnet-secret-only',
};

function makeDb() {
  return new Database(':memory:');
}

test('testnet router fails closed with 503 when disabled or 401 without operator token', async t => {
  const db = makeDb();
  const app = express();
  app.use(express.json());
  const disabledSvc = new TestnetService(db, { DRY_RUN: 'true' });
  app.use('/disabled', testnetRouter(disabledSvc, { DRY_RUN: 'true' }));
  const enabledSvc = new TestnetService(db, ENV);
  app.use('/testnet', testnetRouter(enabledSvc, ENV));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); db.close(); });
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;

  assert.equal((await fetch(`http://127.0.0.1:${port}/disabled/balances`)).status, 503);
  assert.equal((await fetch(`http://127.0.0.1:${port}/testnet/balances`)).status, 401);
});

test('idempotent clientOrderId prevents duplicate order submissions and places exchange-side stop order', async t => {
  const db = makeDb();
  t.after(() => db.close());
  const calls: string[] = [];
  const fetcher: TestnetFetcher = async (url, init) => {
    assert.ok(url.startsWith('https://testnet.binance.vision/'));
    calls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
    const params = new URL(url).searchParams;
    if (params.get('type') === 'STOP_LOSS_LIMIT') {
      return { ok: true, status: 200, json: async () => ({ orderId: 9002, status: 'NEW' }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ orderId: 9001, status: 'FILLED', executedQty: '0.1', cummulativeQuoteQty: '6000' }),
    };
  };
  const svc = new TestnetService(db, ENV, fetcher, () => 1_700_000_000_000);
  const first = await svc.placeOrder({
    symbol: 'BTCUSDT',
    side: 'BUY',
    quantity: 0.1,
    stopLossPrice: 57000,
    clientOrderId: 'ord_btc_20261226_01',
  });
  const duplicate = await svc.placeOrder({
    symbol: 'BTCUSDT',
    side: 'BUY',
    quantity: 0.1,
    stopLossPrice: 57000,
    clientOrderId: 'ord_btc_20261226_01',
  });
  assert.equal(first.state, 'FILLED');
  assert.equal(first.executedPrice, 60000);
  assert.equal(first.stopExchangeOrderId, '9002');
  assert.deepEqual(duplicate, first);
  // Exactly 2 exchange POSTs total (entry + stop) — never a duplicate entry!
  assert.deepEqual(calls, ['POST /api/v3/order', 'POST /api/v3/order']);
});

test('network outage keeps PENDING order across restart, partial fill resolves on reconcile, drift halts BUY', async t => {
  const db = makeDb();
  t.after(() => db.close());
  let phase: 'outage' | 'partial' | 'drift' = 'outage';
  const fetcher: TestnetFetcher = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/api/v3/order' && init?.method === 'POST') {
      if (phase === 'outage') throw Error('NETWORK_TIMEOUT');
      return { ok: true, status: 200, json: async () => ({ orderId: 10, status: 'NEW' }) };
    }
    if (path === '/api/v3/order' && (init?.method ?? 'GET') === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          orderId: 500,
          symbol: 'ETHUSDT',
          side: 'BUY',
          type: 'LIMIT',
          origQty: '1.0',
          executedQty: '0.4',
          cummulativeQuoteQty: '1200',
          status: 'PARTIALLY_FILLED',
        }),
      };
    }
    if (path === '/api/v3/account') {
      const ethFree = phase === 'drift' ? '0.1' : '0.4';
      return {
        ok: true,
        status: 200,
        json: async () => ({ balances: [{ asset: 'ETH', free: ethFree, locked: '0' }, { asset: 'USDT', free: '8000', locked: '0' }] }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const svc1 = new TestnetService(db, ENV, fetcher, () => 1_700_000_000_000);
  await assert.rejects(
    () => svc1.placeOrder({ symbol: 'ETHUSDT', side: 'BUY', type: 'LIMIT', price: 3000, quantity: 1.0, clientOrderId: 'ord_eth_timeout_01' }),
    /NETWORK_TIMEOUT/,
  );
  // Persisted as PENDING so restart never duplicates it.
  const svcRestarted = new TestnetService(db, ENV, fetcher, () => 1_700_000_001_000);
  assert.equal(svcRestarted.getStoredOrder('ord_eth_timeout_01')?.state, 'PENDING');

  phase = 'partial';
  const recOk = await svcRestarted.reconcilePositions(1.0);
  assert.equal(recOk.ok, true);
  assert.equal(recOk.pendingOrders, 1);
  assert.equal(svcRestarted.getStoredOrder('ord_eth_timeout_01')?.state, 'PARTIALLY_FILLED');
  assert.equal(svcRestarted.getStoredOrder('ord_eth_timeout_01')?.executedQuantity, 0.4);

  // Now simulate exchange drift -> must halt new BUY orders automatically!
  phase = 'drift';
  const recDrift = await svcRestarted.reconcilePositions(1.0);
  assert.equal(recDrift.ok, false);
  assert.equal(recDrift.halted, true);
  assert.equal(recDrift.discrepancies.length, 1);
  assert.equal(recDrift.discrepancies[0].asset, 'ETH');

  await assert.rejects(
    () => svcRestarted.placeOrder({ symbol: 'BTCUSDT', side: 'BUY', quantity: 0.01, clientOrderId: 'ord_btc_blocked_01' }),
    /TESTNET_HALTED/,
  );
});
