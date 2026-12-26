import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../shared/spotReplay';
import { TestnetAdapter } from '../src/lib/execution/adapters/TestnetAdapter';
import { FreqtradeBridgeService } from '../server/services/freqtradeBridge';
import { OrderManager } from '../src/lib/execution/orderManager';

function flat() {
  return Array.from({ length: 103 }, (_,i) => ({
    time: (i+1)*86400, open: 100, low: 100, high: 100, close: 100
  }));
}

test('entry waits for next open even with a gap and exit pays costs', () => {
  const bars = flat();
  bars[100].high = bars[100].close = 150;
  bars[101].high = bars[101].open = 200;
  const r = replay([bars], 'breakout', 10);
  assert.equal(r.curve[0],1);
  assert.ok(Math.abs(r.total - (0.5*0.999/1.001-1)) < 1e-10);
  assert.equal(r.trades,1);
  assert.ok(Math.abs(replay([bars],'limited',0).total + 0.1) < 1e-10);
});
test('daily drawdown captures temporary losses and unaligned series fail', () => {
  const bars = flat();
  bars[101].close = bars[101].low = 60;
  assert.equal(replay([bars],'hold',0).drawdown,0.4);
  bars[101].time++;
  assert.throws(() => replay([flat(),bars],'hold'));
});
test('failed testnet requests produce no artificial balance, fill or reconciliation', async t => {
  t.mock.method(globalThis,'fetch', async () => new Response('',{status:503}));
  const adapter = new TestnetAdapter();
  await assert.rejects(adapter.getBalances());
  await assert.rejects(adapter.createOrder({clientOrderId:'x',symbol:'BTCUSDT',side:'buy',orderType:'LIMIT',price:100,quantity:1}));
  assert.equal(await adapter.cancelOrder('BTCUSDT','x'),false);
  await assert.rejects(adapter.cancelAllOrders());
  await assert.rejects(adapter.reconcilePositions());
});
test('missing Freqtrade mode cannot confirm simulation', async () => {
  const service = new FreqtradeBridgeService({env:{FREQTRADE_API_URL:'http://127.0.0.1:8080'},
    fetchFn: async () => Response.json({})});
  const status = await service.getStatus();
  assert.equal(status.connected,true);
  assert.equal(status.dryRun,false);
});
test('a pending exit cannot erase a position', async t => {
  const adapter = new TestnetAdapter();
  t.mock.method(adapter,'createOrder', async (order: object) => ({...order,state:'NEW',executedQuantity:0}));
  const storage = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  try {
    Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
      getItem: () => JSON.stringify([{id:'one',symbol:'BTCUSDT',quantity:1,side:'long',currentPrice:100}])
    }});
    const manager = new OrderManager(adapter);
    await assert.rejects(manager.closeAllPositionsNow(), /incomplete/);
    assert.equal(manager.getOpenPositions().length,1);
  } finally {
    if (storage) Object.defineProperty(globalThis,'localStorage',storage);
    else Reflect.deleteProperty(globalThis,'localStorage');
  }
});
