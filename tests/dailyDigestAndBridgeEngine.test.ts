import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { PAPER_DAY_MS as day, PAPER_SYMBOLS } from '../shared/paperAccount';
import type { Bar } from '../shared/spotReplay';
import type { Market } from '../server/paper/market';
import { PaperEngine } from '../server/paper/engine';
import { TestnetService, type TestnetFetcher } from '../server/execution/testnetService';
import { PaperToTestnetBridge, resolveBridgeEngine } from '../server/execution/paperTestnetBridge';
import { DailyDigestScheduler, formatDailyDigestArabic, type DigestFetcher } from '../server/paper/dailyDigest';

function makeBreakoutBars(at: number): Bar[] {
  const dayStart = at - (at % day);
  return Array.from({ length: 100 }, (_, i) => {
    const time = (dayStart - (100 - i) * day) / 1000;
    const c = i === 99 ? 106 : 100 + Math.sin(i * 0.85) * 0.4;
    return { time, open: c - 0.2, high: c + 0.5, low: c - 0.5, close: c, volume: 250_000 };
  });
}

function makeMarket(at: number): Market {
  return Object.fromEntries(
    PAPER_SYMBOLS.map(s => [
      s,
      { at, price: 106, bars: makeBreakoutBars(at), confirmation: { end: at - 1, open: 103, close: 106 } },
    ]),
  );
}

test('PaperToTestnetBridge supports selectable engine (v10Bal) and ignores non-selected engines', async t => {
  const db = new Database(':memory:');
  t.after(() => db.close());

  const env = {
    DRY_RUN: 'true',
    TESTNET_ENABLED: 'true',
    TESTNET_AUTO_BRIDGE: 'true',
    TESTNET_BRIDGE_ENGINE: 'v10Bal',
    BINANCE_TESTNET_API_KEY: 'testnet-key',
    BINANCE_TESTNET_API_SECRET: 'testnet-secret',
  };

  assert.equal(resolveBridgeEngine('v10Bal'), 'v10Bal');
  assert.equal(resolveBridgeEngine('unknown'), 'paper');

  let orderCalls = 0;
  const fetcher: TestnetFetcher = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/api/v3/exchangeInfo') {
      return { ok: true, status: 200, json: async () => ({ symbols: [] }) };
    }
    if (parsed.pathname === '/api/v3/order' && init?.method === 'POST') {
      orderCalls++;
      const qty = Number(parsed.searchParams.get('quantity'));
      if (parsed.searchParams.get('type') === 'STOP_LOSS_LIMIT') {
        return { ok: true, status: 200, json: async () => ({ orderId: 2002, status: 'NEW' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ orderId: 2001, status: 'FILLED', executedQty: String(qty), cummulativeQuoteQty: String(qty * 106.106) }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ balances: [] }) };
  };

  const svc = new TestnetService(db, env, fetcher, () => 1_700_000_000_000);
  const bridge = new PaperToTestnetBridge(svc, { env });
  assert.equal(bridge.getTargetEngine(), 'v10Bal');
  assert.equal(bridge.shouldHandle('paper'), false);
  assert.equal(bridge.shouldHandle('v9'), false);
  assert.equal(bridge.shouldHandle('v10Cons'), false);
  assert.equal(bridge.shouldHandle('v10Bal'), true);

  const event = {
    at: 1_700_000_000_000,
    action: 'BUY' as const,
    message: 'v10Bal fill',
    symbol: 'BTCUSDT' as const,
    price: 106,
    quantity: 1.5,
  };
  const ignored = await bridge.handlePaperEvent(event, 'v9');
  assert.equal(ignored.forwarded, false);
  assert.match(ignored.reason ?? '', /ENGINE_MISMATCH/);
  assert.equal(orderCalls, 0);

  const accepted = await bridge.handlePaperEvent(event, 'v10Bal');
  assert.equal(accepted.forwarded, true);
  assert.equal(accepted.drift?.engineId, 'v10Bal');
  assert.equal(accepted.drift?.slippageBps, 10);
  assert.equal(orderCalls, 2); // entry + STOP_LOSS_LIMIT
});

test('DailyDigestScheduler formats V9 vs V10 + Testnet drift cleanly and deduplicates per UTC day across restarts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-digest-'));
  const dbPath = join(dir, 'paper.db');
  const now = Date.UTC(2026, 0, 10, 0, 5, 0);
  let engine: PaperEngine | undefined;
  let db: Database.Database | undefined;
  t.after(() => {
    engine?.close();
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  engine = new PaperEngine(dbPath, async () => makeMarket(now), () => now);
  engine.control('resume');
  await engine.poll();
  const snap = engine.snapshot();

  const text = formatDailyDigestArabic(
    snap,
    { count: 2, avgSlippageBps: 8.5, maxAbsSlippageBps: 12, totalDriftUsdt: 0.42, halted: false, haltReason: null, recent: [] },
    'v10Bal',
  );
  assert.match(text, /DRY_RUN=true/);
  assert.match(text, /V9 الرسمي/);
  assert.match(text, /V10 المحافظ/);
  assert.match(text, /V10 المتوازن/);
  assert.match(text, /v10Bal/);
  assert.match(text, /8\.50 bps/);

  db = new Database(dbPath);
  const env = {
    TELEGRAM_DAILY_DIGEST: 'true',
    TELEGRAM_BOT_TOKEN: 'bot-token-test',
    TELEGRAM_CHAT_ID: '123456',
  };
  const sentBodies: string[] = [];
  const fetcher: DigestFetcher = async (_url, init) => {
    sentBodies.push(init?.body ?? '');
    return { ok: true, status: 200 };
  };

  const sched1 = new DailyDigestScheduler(db, env, fetcher);
  const first = await sched1.maybeSend(snap, null, 'v10Bal');
  assert.equal(first.sent, true);
  assert.equal(first.day, '2026-01-10');

  // Re-instantiate scheduler (simulating server restart) on same UTC day -> must NOT send duplicate!
  const sched2 = new DailyDigestScheduler(db, env, fetcher);
  const second = await sched2.maybeSend(snap, null, 'v10Bal');
  assert.equal(second.sent, false);
  assert.equal(second.reason, 'ALREADY_SENT_TODAY');
  assert.equal(sentBodies.length, 1);
});
