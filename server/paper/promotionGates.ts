import type Database from 'better-sqlite3';
import {
  PAPER_BUDGET,
  PAPER_DAY_MS,
  type PaperSnapshot,
  type PromotionGateCriterion,
  type PromotionGateReport,
} from '../../shared/paperAccount';
import type { TestnetDriftSummary } from '../execution/testnetService';

const clampPct = (v: number) => Math.max(0, Math.min(100, Number(v.toFixed(1))));

export interface PromotionGateInput {
  db: Database.Database;
  snapshot: PaperSnapshot;
  testnetEnabled: boolean;
  testnetHalted: boolean;
  drift?: TestnetDriftSummary | null;
  now?: number;
}

// Evaluates objective, strictly non-bypassable institutional incubation gates from live SQLite state.
export function evaluatePromotionGates(input: PromotionGateInput): PromotionGateReport {
  const now = input.now ?? Date.now();
  const snap = input.snapshot;

  // Prefer paper_trial_v12 -> paper_trial_v10 -> main paper snapshot for live incubation tracking
  const v12 = snap.v12Comparison;
  const v10 = snap.v10Comparison;
  const engineTracked = v12 ? 'v12Bal (paper_trial_v12)' : v10 ? 'v10Bal (paper_trial_v10)' : 'paper (main)';
  const startedAt = v12?.startedAt ?? v10?.startedAt ?? snap.lastComplete ?? now;
  const paperDays = Math.max(0, Math.floor((now - startedAt) / PAPER_DAY_MS));
  const closedTrades = v12 ? v12.v12Bal.closed : v10 ? v10.v10Bal.closed : snap.closed;
  const equity = v12 ? v12.v12Bal.equity : v10 ? v10.v10Bal.equity : snap.equity;

  // Compute live Profit Factor and LOCO from recorded SELL fills in the active trial recent/events log
  const sellEvents = v12
    ? v12.recent.filter(e => e.engine === 'v12Bal' && e.action === 'SELL')
    : v10
      ? v10.recent.filter(e => e.engine === 'v10Bal' && e.action === 'SELL')
      : snap.events.filter(e => e.action === 'SELL');

  let grossWin = 0;
  let grossLoss = 0;
  const pnlByCoin = new Map<string, number>();
  for (const e of sellEvents) {
    const p = e.tradePnl ?? e.pnl ?? 0;
    if (p > 0) grossWin += p;
    else grossLoss += Math.abs(p);
    if (e.symbol) pnlByCoin.set(e.symbol, (pnlByCoin.get(e.symbol) ?? 0) + p);
  }
  const livePf = grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : grossWin > 0 ? 9.99 : 0;
  const netPnl = Number((equity - PAPER_BUDGET).toFixed(2));
  let maxCoinPnl = 0;
  for (const p of pnlByCoin.values()) if (p > maxCoinPnl) maxCoinPnl = p;
  const liveLoco = Number((netPnl - maxCoinPnl).toFixed(2));

  const paperCriteria: PromotionGateCriterion[] = [
    {
      key: 'paper_days',
      labelAr: 'مدة التشغيل الورقي الحي المتواصل',
      current: `${paperDays} يوم`,
      target: '≥ 90 يوماً (يفضّل 180)',
      passed: paperDays >= 90,
      progressPct: clampPct((paperDays / 90) * 100),
    },
    {
      key: 'paper_closed',
      labelAr: 'عدد الصفقات الورقية المغلقة',
      current: closedTrades,
      target: '≥ 100 صفقة مغلقة',
      passed: closedTrades >= 100,
      progressPct: clampPct((closedTrades / 100) * 100),
    },
    {
      key: 'paper_pf',
      labelAr: 'معامل الربحية الحي (Profit Factor)',
      current: livePf,
      target: '≥ 1.30',
      passed: closedTrades >= 10 && livePf >= 1.3,
      progressPct: clampPct((livePf / 1.3) * 100),
    },
    {
      key: 'paper_loco',
      labelAr: 'الصافي بعد استبعاد أفضل عملة (LOCO)',
      current: `${liveLoco >= 0 ? '+' : ''}${liveLoco.toFixed(2)} USDT`,
      target: '> 0 USDT',
      passed: closedTrades >= 10 && liveLoco > 0,
      progressPct: liveLoco > 0 ? 100 : 0,
    },
  ];
  const paperPassed = paperCriteria.every(c => c.passed);

  // Query live Testnet SQLite tables safely (even if tables don't exist yet)
  let testnetDays = 0;
  let testnetFills = input.drift?.count ?? 0;
  let avgSlippageBps = input.drift?.avgSlippageBps ?? 0;
  let maxAbsSlippageBps = input.drift?.maxAbsSlippageBps ?? 0;
  let failedStops = 0;
  let duplicateOrders = 0;

  try {
    const orderStats = input.db.prepare(`
      SELECT
        MIN(created_at) AS first_at,
        SUM(CASE WHEN side='BUY' AND executed_qty > 0 AND stop_loss_price > 0 AND stop_exchange_order_id IS NULL THEN 1 ELSE 0 END) AS failed_stops
      FROM testnet_orders_v1
    `).get() as { first_at: number | null; failed_stops: number | null } | undefined;
    if (orderStats?.first_at) {
      testnetDays = Math.max(0, Math.floor((now - orderStats.first_at) / PAPER_DAY_MS));
    }
    failedStops = orderStats?.failed_stops ?? 0;

    // Duplicate check (should always be 0 due to PRIMARY KEY on client_order_id)
    const dupRow = input.db.prepare(`
      SELECT COUNT(*) AS dups FROM (
        SELECT client_order_id FROM testnet_orders_v1 GROUP BY client_order_id HAVING COUNT(*) > 1
      )
    `).get() as { dups: number } | undefined;
    duplicateOrders = dupRow?.dups ?? 0;

    if (!input.drift) {
      const driftAgg = input.db.prepare(`
        SELECT COUNT(*) AS cnt, COALESCE(AVG(slippage_bps),0) AS avg_bps, COALESCE(MAX(ABS(slippage_bps)),0) AS max_bps
        FROM testnet_drift_v1
      `).get() as { cnt: number; avg_bps: number; max_bps: number } | undefined;
      if (driftAgg) {
        testnetFills = driftAgg.cnt;
        avgSlippageBps = Number(driftAgg.avg_bps.toFixed(2));
        maxAbsSlippageBps = Number(driftAgg.max_bps.toFixed(2));
      }
    }
  } catch {
    // Tables not initialized yet — keep zero metrics honestly
  }

  const testnetCriteria: PromotionGateCriterion[] = [
    {
      key: 'testnet_days',
      labelAr: 'مدة مطابقة Binance Spot Testnet',
      current: `${testnetDays} يوم`,
      target: '≥ 30 يوماً',
      passed: testnetDays >= 30,
      progressPct: clampPct((testnetDays / 30) * 100),
    },
    {
      key: 'testnet_fills',
      labelAr: 'الصفقات المنفذة والمقاسة على Testnet',
      current: testnetFills,
      target: '≥ 30 صفقة',
      passed: testnetFills >= 30,
      progressPct: clampPct((testnetFills / 30) * 100),
    },
    {
      key: 'testnet_slippage',
      labelAr: 'متوسط الانزلاق الفعلي (Drift)',
      current: `${avgSlippageBps.toFixed(2)} bps (أقصى ${maxAbsSlippageBps.toFixed(1)})`,
      target: '≤ 25 bps وفرق أرصدة ≤ 1%',
      passed: testnetFills >= 5 && Math.abs(avgSlippageBps) <= 25 && !input.testnetHalted,
      progressPct: testnetFills === 0 ? 0 : Math.abs(avgSlippageBps) <= 25 && !input.testnetHalted ? 100 : 40,
    },
    {
      key: 'testnet_stops_and_dups',
      labelAr: 'سلامة أوامر الوقف ومنع التكرار',
      current: `وقف فاشل: ${failedStops} • مكرر: ${duplicateOrders}`,
      target: '0 فشل وقف • 0 أوامر مكررة',
      passed: failedStops === 0 && duplicateOrders === 0 && !input.testnetHalted,
      progressPct: failedStops === 0 && duplicateOrders === 0 && !input.testnetHalted ? 100 : 0,
    },
  ];
  const testnetPassed = testnetCriteria.every(c => c.passed);

  const overallStatus: PromotionGateReport['overallStatus'] =
    paperPassed && testnetPassed
      ? 'CANARY_REVIEW_READY'
      : paperPassed
        ? 'TESTNET_READY'
        : 'LOCKED_IN_PROOF';

  const statusLabelAr =
    overallStatus === 'CANARY_REVIEW_READY'
      ? 'مستوفٍ لشروط المراجعة التجريبية — يتطلب قرار مشغّل صريح'
      : overallStatus === 'TESTNET_READY'
        ? 'اجتاز بوابة الورقي — جاهز لإكمال بوابة Testnet (30 يوماً)'
        : 'مقفل — قيد الإثبات الحي (DRY_RUN=true)';

  return {
    checkedAt: now,
    overallStatus,
    statusLabelAr,
    paperGate: { passed: paperPassed, engineTracked, criteria: paperCriteria },
    testnetGate: {
      passed: testnetPassed,
      enabled: input.testnetEnabled,
      halted: input.testnetHalted,
      criteria: testnetCriteria,
    },
  };
}
