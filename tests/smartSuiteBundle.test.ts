import test from 'node:test';
import assert from 'node:assert/strict';
import { AutoTraderEngine } from '../src/lib/brain/autoTrader';
import { BrainDecision } from '../src/lib/brain/decisionTypes';
import {
  exportFullLocalBackup,
  validateBackupSnapshot,
  importFullLocalBackup,
} from '../src/lib/brain/brainStorage';
import { computePerformanceAnalytics } from '../src/utils/performanceAnalyticsEngine';

// Lightweight in-memory localStorage mock for Node test environment
function installLocalStorageMock() {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
  return store;
}

function makeDecision(coin: string, type: 'ENTER_LONG' | 'ENTER_SHORT', price: number): BrainDecision {
  const sl = type === 'ENTER_LONG' ? price * 0.98 : price * 1.02;
  const tp1 = type === 'ENTER_LONG' ? price * 1.03 : price * 0.97;
  const tp2 = type === 'ENTER_LONG' ? price * 1.05 : price * 0.95;
  return {
    coin,
    type,
    confidence: 82,
    currentPrice: price,
    entryPrice: price,
    stopLossPrice: sl,
    takeProfit1Price: tp1,
    takeProfit2Price: tp2,
    riskRewardRatio: 2.5,
    confluenceGroups: ['الزخم', 'السيولة', 'الترند'],
    confluenceCount: 3,
    indicatorGroups: [],
    reasoningAr: 'اختبار وحدة الحزمة الذكية.',
    timestamp: Date.now(),
    factors: {
      signalScore: 55,
      mtfAlignmentPct: 80,
      fundamentalScore: 85,
      fearGreedValue: 55,
      fundingRatePct: 0.01,
      regime: 'bull',
      atrUsd: price * 0.01,
      distToSupportPct: 2,
      distToResistancePct: 4,
    },
    isActionable: true,
  };
}

test('Smart Suite: Confluence Entry Gate blocks low-score & critical leverage conflict entries and approves aligned entries', () => {
  installLocalStorageMock();
  const trader = AutoTraderEngine.getInstance();
  trader.setVirtualCapital(10000, true);
  trader.updateSettings({
    autopilotEnabled: true,
    confluenceGateEnabled: true,
    minConfluenceLongScore: 20,
    maxConfluenceShortScore: -20,
    vetoOnLeverageConflict: true,
  });

  const longDecision = makeDecision('BTC', 'ENTER_LONG', 60000);

  // 1. Blocked when score is below threshold
  const gateLow = trader.evaluateConfluenceGate(longDecision, {
    netConfluenceScore: 5,
    hasCriticalLeverageConflict: false,
  });
  assert.equal(gateLow.allowed, false);

  // 2. Blocked when critical leverage conflict is active even with high score
  const gateConflict = trader.evaluateConfluenceGate(longDecision, {
    netConfluenceScore: 55,
    hasCriticalLeverageConflict: true,
    conflictTitleAr: 'صعود مدفوع بالرافعة المالية - خطر تصفية',
  });
  assert.equal(gateConflict.allowed, false);

  // 3. Approved when score >= minLong and no leverage conflict
  const gatePass = trader.evaluateConfluenceGate(longDecision, {
    netConfluenceScore: 42,
    hasCriticalLeverageConflict: false,
  });
  assert.equal(gatePass.allowed, true);
  assert.equal(gatePass.scoreUsed, 42);
});

test('Smart Suite: Dynamic Trailing Stop ratchets monotonically upward and closes at trailing stop on pullback', () => {
  installLocalStorageMock();
  const trader = AutoTraderEngine.getInstance();
  trader.setVirtualCapital(10000, true);
  trader.updateSettings({
    autopilotEnabled: true,
    confluenceGateEnabled: false,
    trailingStopEnabled: true,
    trailingActivationR: 1.0,
    trailingCallbackPct: 1.0,
    multiTierTpEnabled: true,
    takePartialProfitAtTp1: false, // isolate trailing stop test
    tp3RMultiple: 6.0,
    moveSlToBreakevenAtR: 1.0,
  });

  // Entry at $100, SL at $98 (1R = $2)
  const openRes = trader.executeDecisionNow(makeDecision('SOL', 'ENTER_LONG', 100));
  assert.equal(openRes.opened, true);

  // Push price to $105 (+2.5R) -> Trailing SL activates at 105 * 0.99 = $103.95
  trader.processDecisionsCycle([{ ...makeDecision('SOL', 'ENTER_LONG', 105), isActionable: false }]);
  let pos = trader.getState().openPositions[0];
  assert.ok(pos, 'Position should remain open at $105');
  assert.equal(pos.trailingActive, true);
  const slAt105 = pos.stopLossPrice;
  assert.ok(slAt105 >= 103.9 && slAt105 <= 104.0, `Expected trailing SL ~103.95, got ${slAt105}`);

  // Mild dip to $104.2 -> SL must NOT move downward
  trader.processDecisionsCycle([{ ...makeDecision('SOL', 'ENTER_LONG', 104.2), isActionable: false }]);
  pos = trader.getState().openPositions[0];
  assert.equal(pos.stopLossPrice, slAt105);

  // Pullback to $103.5 <= trailing SL -> closes in profit with reason 'trailing_stop'
  trader.processDecisionsCycle([{ ...makeDecision('SOL', 'ENTER_LONG', 103.5), isActionable: false }]);
  assert.equal(trader.getState().openPositions.length, 0);
  const closed = trader.getState().closedPositions[trader.getState().closedPositions.length - 1];
  assert.equal(closed.closeReason, 'trailing_stop');
  assert.ok(closed.realizedPnlUsdt > 0, 'Trailing stop close should lock in positive profit');
});

test('Smart Suite: 3-Tier Partial Take-Profit (TP1/TP2/TP3) executes 40% / 35% / 25% splits accurately', () => {
  installLocalStorageMock();
  const trader = AutoTraderEngine.getInstance();
  trader.setVirtualCapital(10000, true);
  trader.updateSettings({
    autopilotEnabled: true,
    confluenceGateEnabled: false,
    trailingStopEnabled: false,
    multiTierTpEnabled: true,
    takePartialProfitAtTp1: true,
    tp1ClosePct: 40,
    tp2ClosePct: 35,
    tp3ClosePct: 25,
    tp3RMultiple: 3.5,
  });

  // Entry $100, SL $98 (1R=$2), TP1=$103, TP2=$105, TP3=$107
  trader.executeDecisionNow(makeDecision('ETH', 'ENTER_LONG', 100));
  const initialQty = trader.getState().openPositions[0].initialQuantity;

  // Hit TP1 ($103) -> 40% closed, 60% remaining
  trader.processDecisionsCycle([{ ...makeDecision('ETH', 'ENTER_LONG', 103.1), isActionable: false }]);
  let pos = trader.getState().openPositions[0];
  assert.equal(pos.isTp1Hit, true);
  assert.equal(pos.isTp2Hit, false);
  assert.ok(Math.abs(pos.quantity / initialQty - 0.6) < 0.02, '60% quantity should remain after TP1');

  // Hit TP2 ($105) -> additional 35% closed, 25% remaining
  trader.processDecisionsCycle([{ ...makeDecision('ETH', 'ENTER_LONG', 105.1), isActionable: false }]);
  pos = trader.getState().openPositions[0];
  assert.equal(pos.isTp2Hit, true);
  assert.ok(Math.abs(pos.quantity / initialQty - 0.25) < 0.02, '25% runner should remain after TP2');

  // Hit TP3 ($107) -> remaining 25% closed with reason 'take_profit_3'
  trader.processDecisionsCycle([{ ...makeDecision('ETH', 'ENTER_LONG', 107.2), isActionable: false }]);
  assert.equal(trader.getState().openPositions.length, 0);
  const closed = trader.getState().closedPositions[trader.getState().closedPositions.length - 1];
  assert.equal(closed.closeReason, 'take_profit_3');
  assert.equal(closed.isTp3Hit, true);
  assert.ok(closed.realizedPnlUsdt > 150, `Expected strong positive 3-tier PnL, got ${closed.realizedPnlUsdt}`);
});

test('Smart Suite: Performance Analytics builds Equity Curve, Drawdown, and 3-Strategy Comparison Matrix', () => {
  const analytics = computePerformanceAnalytics([], 10000, { forceBenchmark: true });
  assert.equal(analytics.summary.isBenchmarkReplay, true);
  assert.ok(analytics.equityCurve.length >= 10);
  assert.equal(analytics.strategyComparison.length, 3);

  const std = analytics.strategyComparison.find((s) => s.id === 'standard')!;
  const gated = analytics.strategyComparison.find((s) => s.id === 'confluence_gated')!;
  const smart = analytics.strategyComparison.find((s) => s.id === 'confluence_smart_orders')!;

  assert.ok(gated.winRatePct > std.winRatePct, 'Confluence gating should improve benchmark win rate');
  assert.ok(smart.netReturnPct > std.netReturnPct, 'Confluence + Smart Orders should outperform standard benchmark');
  assert.ok(analytics.summary.maxDrawdownPct >= 0);
});

test('Smart Suite: Local JSON Backup export & validated import handles valid and malformed snapshots safely', () => {
  installLocalStorageMock();
  const trader = AutoTraderEngine.getInstance();
  trader.setVirtualCapital(25000, true);
  trader.updateSettings({ minConfluenceLongScore: 30, trailingCallbackPct: 1.8 });

  const snapshot = exportFullLocalBackup();
  assert.equal(snapshot.schemaVersion, 'smart_suite_backup_v1');
  assert.equal(snapshot.settings.minConfluenceLongScore, 30);

  // Reject malformed JSON
  const badCheck = validateBackupSnapshot('{ not valid json');
  assert.equal(badCheck.valid, false);

  // Reject wrong schema version
  const wrongVersion = validateBackupSnapshot(JSON.stringify({ schemaVersion: 'unknown_v99' }));
  assert.equal(wrongVersion.valid, false);

  // Accept valid JSON & restore cleanly
  const raw = JSON.stringify(snapshot);
  const importRes = importFullLocalBackup(raw);
  assert.equal(importRes.valid, true);
  assert.equal(importRes.summary?.capitalUsdt, 25000);
});
