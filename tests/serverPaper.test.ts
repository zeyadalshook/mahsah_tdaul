import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { PaperEngine } from '../server/paper/engine';
import { closedDays, publicSpotReader, type Market } from '../server/paper/market';
import { paperRouter } from '../server/paper/routes';
import { PAPER_COST, PAPER_DAY_MS as day, PAPER_SYMBOLS } from '../shared/paperAccount';

const monday = Date.UTC(2025, 0, 6);
const start = monday + 60_000;
function rows(now: number, last = 110) {
  const midnight = now - now % day;
  return Array.from({ length: 100 }, (_, i) => {
    const time = midnight - (100 - i) * day;
    const close = i === 99 ? last : 100;
    return [time, '100', Math.max(101, close), Math.min(99, close), close, 50, time + day - 1];
  });
}
function prices(now: number, price = 100, close = 110): Market {
  const bars = closedDays(rows(now, close), now - now % day);
  return Object.fromEntries(PAPER_SYMBOLS.map(symbol => [symbol, { price, at: now, bars }]));
}

test('only a contiguous completed UTC history is accepted, public reader caches it for one day', async () => {
  assert.throws(() => closedDays(rows(start).slice(1), monday));
  assert.throws(() => closedDays(rows(start + day), monday));
  const bad = rows(start);
  bad[40][3] = 'not a price';
  assert.throws(() => closedDays(bad, monday));
  let candles = 0, confirmations=0, trades = 0, now = start;
  const read = publicSpotReader(async (url, init) => {
    assert.equal(init?.headers, undefined);
    assert.equal(init?.method ?? 'GET', 'GET');
    if (String(url).includes('interval=4h')) {
      confirmations++;
      const at=now-now%(day/6);
      return Response.json([[at-day/6,100,103,99,102,10,at-1]]);
    }
    if (String(url).includes('/klines?')) {
      candles++;
      return Response.json(rows(now));
    }
    trades++;
    return Response.json([{ price: '100', time: now }]);
  });
  const first=await read(now);
  assert.equal(first.BTCUSDT?.bars?.length, 100);
  assert.deepEqual(first.BTCUSDT?.confirmation,{end:monday-1,open:100,close:102});
  await read(++now);
  assert.deepEqual([candles, trades, confirmations], [7,14,7]);
  now += day;
  await read(now);
  assert.equal(candles,14);
  assert.equal(confirmations,14);
});

test('SQLite restart, two workers and repeated polls preserve one entry per symbol and day', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'spot-paper-'));
  const file = join(dir, 'portfolio.db');
  let now = start;
  const make = () => new PaperEngine(file, async at => prices(at), () => now);
  const first = make(), other = make();
  let restarted: PaperEngine | undefined;
  t.after(() => { restarted?.close(); first.close(); other.close(); rmSync(dir, {recursive:true, force:true}); });
  await first.poll();
  assert.equal(first.snapshot().lastPoll, null);
  first.control('resume');
  await Promise.all([first.poll(),other.poll()]);
  const initial = first.snapshot();
  assert.equal(initial.events.filter(e => e.action === 'BUY').length, 7);
  assert.ok(Math.abs(initial.cash - 8000) < 1e-8);
  assert.ok(Math.abs(initial.costs - 2000 * PAPER_COST / (1 + PAPER_COST)) < 1e-8);
  assert.ok(Math.abs(initial.referenceEquity! - initial.equity) < 1e-8);
  first.close();
  other.close();
  restarted = make();
  now += 120000;
  await restarted.poll();
  const restored = restarted.snapshot();
  assert.equal(restored.events.length, initial.events.length);
  assert.equal(restored.history.length,1);
  assert.equal(restored.history[0].at,now);
  now += 3600000;
  await restarted.poll();
  assert.equal(restarted.snapshot().history.length,2);
  assert.equal(restored.equity, initial.equity);
  assert.deepEqual(restored.assets[0].position, initial.assets[0].position);
});

test('halt during an in-flight poll wins, heartbeat does not resume, skipped signals are not replayed', async t => {
  let now = start;
  let resolve!: (value: Market) => void;
  const wait = new Promise<Market>(done => { resolve = done; });
  const engine = new PaperEngine(':memory:', () => wait, () => now);
  t.after(() => engine.close());
  engine.control('resume');
  const job = engine.poll();
  engine.control('kill-switch');
  engine.control('heartbeat');
  resolve(prices(now));
  await job;
  assert.equal(engine.snapshot().systemState, 'HALT');
  assert.equal(engine.snapshot().events.filter(e => e.action === 'SKIP').length,7);
  now++;
  engine.control('resume');
  await engine.poll();
  assert.equal(engine.snapshot().assets[0].position, null);
});

test('missing, stale and future prices block entries, then fresh prices allow recovery within window', async t => {
  let now = start, sample = prices(now);
  const engine = new PaperEngine(':memory:', async () => sample, () => now);
  t.after(() => engine.close());
  engine.control('resume');
  delete sample.BTCUSDT;
  sample.ETHUSDT!.at -= 95_000;
  sample.SOLUSDT!.at += 10_000;
  await engine.poll();
  assert.deepEqual(engine.snapshot().unavailable, ['BTCUSDT','ETHUSDT','SOLUSDT']);
  assert.equal(engine.snapshot().decisionDay,null);
  sample = prices(++now);
  await engine.poll();
  assert.equal(engine.snapshot().unavailable.length,0);
  assert.ok(engine.snapshot().assets.every(a => a.position));
});

test('no fills after entry window or on market outage, no fallback to stale prices', async t => {
  let now = monday + 16*60000;
  let fail = false;
  const engine = new PaperEngine(':memory:', async at => {
    if (fail) throw Error('offline');
    return prices(at);
  }, () => now);
  t.after(() => engine.close());
  engine.control('resume');
  await engine.poll();
  assert.equal(engine.snapshot().events.filter(e => e.action === 'SKIP').length, 7);
  fail = true;
  ++now;
  await engine.poll();
  assert.equal(engine.snapshot().unavailable.length, 7);
  assert.equal(engine.snapshot().history[0].at, now-1);
  assert.ok(engine.snapshot().assets.every(a => !a.position));
});

test('stop exits at observed gap price despite halt and missing history; double-sided costs balance', async t => {
  let now = start, sample = prices(now);
  const engine = new PaperEngine(':memory:', async () => sample, () => now);
  t.after(() => engine.close());
  engine.control('resume');
  await engine.poll();
  engine.control('kill-switch');
  sample = { BTCUSDT: { at: ++now, price: 80 } };
  await engine.poll();
  const a = engine.snapshot();
  assert.equal(a.closed,1);
  assert.equal(a.assets[0].position,null);
  assert.ok(a.assets[1].position);
  const exit = a.events.find(e => e.action === 'SELL')!;
  assert.equal(exit.price,80);
  const spent = 2000/7;
  assert.ok(Math.abs(a.realized - (spent * 0.8 * (1-PAPER_COST)/(1+PAPER_COST) - spent)) < 1e-8);
});

test('daily and weekly portfolio locks survive resume, clear independently on UTC rollover', async t => {
  let now = start, price = 100;
  const engine = new PaperEngine(':memory:', async at => prices(at,price), () => now);
  t.after(() => engine.close());
  engine.control('resume');
  await engine.poll();
  price = 70;
  ++now;
  await engine.poll();
  const a = engine.snapshot();
  assert.ok(a.dailyLock && a.weeklyLock);
  assert.equal(a.closed,7);
  assert.ok(Math.abs(a.equity - 10000 - a.realized) < 1e-8);
  now += day;
  engine.control('resume');
  await engine.poll();
  assert.equal(engine.snapshot().dailyLock,false);
  assert.equal(engine.snapshot().weeklyLock,true);
  assert.ok(engine.snapshot().assets.every(asset => !asset.position));
  now += 6*day;
  engine.control('resume');
  await engine.poll();
  assert.equal(engine.snapshot().weeklyLock,false);
  assert.ok(engine.snapshot().assets.every(asset => asset.position));
});

test('24-hour timeout is enforced by the worker without browser reads, exits still run', async t => {
  let now = start, lastClose = 110;
  const engine = new PaperEngine(':memory:', async at => prices(at,100,lastClose), () => now);
  t.after(() => engine.close());
  engine.control('resume');
  await engine.poll();
  now += day;
  lastClose = 98;
  await engine.poll();
  assert.equal(engine.snapshot().systemState,'HALT');
  assert.equal(engine.snapshot().closed,7);
});

test('operator-only API, explicit simulation and private Telegram halt share the same state', async t => {
  const app = express();
  const engine = new PaperEngine(':memory:', async () => prices(start), () => start);
  const token = 'X'.repeat(40), secret = 'Y'.repeat(40);
  app.use(express.json());
  app.use('/off',paperRouter(engine,{}).router);
  app.use('/run',paperRouter(engine,{
    PAPER_OPERATOR_TOKEN:token, TELEGRAM_WEBHOOK_SECRET:secret, TELEGRAM_OPERATOR_ID:'42',
  }).router);
  const server = app.listen(0,'127.0.0.1');
  t.after(() => {server.close();engine.close();});
  await once(server,'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('No port');
  const host = 'http://127.0.0.1:'+addr.port;
  const headers = { Authorization:'Bearer '+token, 'Content-Type':'application/json' };
  assert.equal((await fetch(host+'/off/state',{headers})).status,503);
  assert.equal((await fetch(host+'/run/state')).status,401);
  assert.equal((await fetch(host+'/run/resume',{method:'POST'})).status,401);
  assert.equal((await fetch(host+'/run/resume',{method:'POST',headers,body:'{"phase":"LIVE"}'})).status,400);
  assert.equal((await fetch(host+'/run/resume',{method:'POST',headers})).status,200);
  assert.equal(engine.snapshot().systemState,'PAPER');
  const msg = {message:{text:'/halt',from:{id:42,is_bot:false},chat:{id:42,type:'private'}}};
  await fetch(host+'/run/telegram/webhook',{method:'POST',headers:{'Content-Type':'application/json',
    'X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify(msg)});
  const response = await fetch(host+'/run/state',{headers});
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  const state = await response.json();
  assert.equal(state.systemState,'HALT');
  assert.equal(JSON.stringify(state).includes(token),false);
});
