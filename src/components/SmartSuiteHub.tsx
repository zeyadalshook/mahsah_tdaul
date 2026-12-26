import React, { useState, useEffect, useMemo, useCallback, lazy, Suspense } from 'react';
import {
  ShieldCheck,
  Radar,
  Waves,
  BarChart3,
  Bell,
  Cpu,
  FlaskConical,
} from 'lucide-react';
import { AutoTraderEngine, AutoTraderState } from '../lib/brain/autoTrader';
import { BrainAutopilotSettings } from '../lib/brain/brainStorage';
import { MasterConfluenceResult } from '../utils/masterConfluenceEngine';
import { BrainDecision } from '../lib/brain/decisionTypes';
import type { ScannerCoinItem } from './suite/MultiCoinConfluenceScannerTab';
import type { MarketRegimeResult } from '../../shared/regimeDetector';

const ConfluenceGateOrdersTab = lazy(() =>
  import('./suite/ConfluenceGateOrdersTab').then((m) => ({ default: m.ConfluenceGateOrdersTab }))
);
const MultiCoinConfluenceScannerTab = lazy(() =>
  import('./suite/MultiCoinConfluenceScannerTab').then((m) => ({
    default: m.MultiCoinConfluenceScannerTab,
  }))
);
const LiquidationWhaleMapTab = lazy(() =>
  import('./suite/LiquidationWhaleMapTab').then((m) => ({ default: m.LiquidationWhaleMapTab }))
);
const PerformanceAnalyticsTab = lazy(() =>
  import('./suite/PerformanceAnalyticsTab').then((m) => ({ default: m.PerformanceAnalyticsTab }))
);
const AlertsExportBackupTab = lazy(() =>
  import('./suite/AlertsExportBackupTab').then((m) => ({ default: m.AlertsExportBackupTab }))
);
const SpotInstitutionalRadarTab = lazy(() =>
  import('./suite/SpotInstitutionalRadarTab').then((m) => ({ default: m.SpotInstitutionalRadarTab }))
);
const FreqtradeBridgeTab = lazy(() =>
  import('./suite/FreqtradeBridgeTab').then((m) => ({ default: m.FreqtradeBridgeTab }))
);
const QuantLabTab = lazy(() =>
  import('./suite/QuantLabTab').then((m) => ({ default: m.QuantLabTab }))
);

type SuiteTabId =
  | 'gate_orders'
  | 'spot_radar'
  | 'scanner'
  | 'liquidity'
  | 'analytics'
  | 'freqtrade'
  | 'quant_lab'
  | 'alerts_backup';

interface SmartSuiteHubProps {
  currentSymbol: string;
  currentPrice: number;
  favorites: string[];
  confluenceResult: MasterConfluenceResult;
  selectedExchange?: string;
  marketRegime?: MarketRegimeResult | null;
  onSelectSymbol: (sym: string) => void;
  onScannerScoresUpdated?: (
    scores: Record<string, { score: number; hasCriticalConflict?: boolean; tier?: string }>
  ) => void;
  onWhaleSpikeAlert?: (payload: {
    symbol: string;
    side: 'buy' | 'sell';
    notionalUsd: number;
    price: number;
  }) => void;
  onBackupRestored: (favorites: string[]) => void;
  onSuiteFeedback?: (msg: string) => void;
  requestedTab?: SuiteTabId;
}

const SUITE_TABS: Array<{ id: SuiteTabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'gate_orders', label: 'بوابة التوافق والأوامر الذكية', icon: ShieldCheck },
  { id: 'spot_radar', label: 'رادار السمارت موني (Spot)', icon: Radar },
  { id: 'scanner', label: 'ماسح الفرص التوافقي', icon: Radar },
  { id: 'liquidity', label: 'خريطة التصفية والحيتان', icon: Waves },
  { id: 'analytics', label: 'الأداء وRandom Replay', icon: BarChart3 },
  { id: 'freqtrade', label: 'ربط Freqtrade وFreqAI', icon: Cpu },
  { id: 'quant_lab', label: 'مختبر المكتبات الكمية (Quant Lab)', icon: FlaskConical },
  { id: 'alerts_backup', label: 'التنبيهات وSQLite', icon: Bell },
];

export const SmartSuiteHub: React.FC<SmartSuiteHubProps> = ({
  currentSymbol,
  currentPrice,
  favorites,
  confluenceResult,
  selectedExchange = 'okx',
  marketRegime,
  onSelectSymbol,
  onScannerScoresUpdated,
  onWhaleSpikeAlert,
  onBackupRestored,
  onSuiteFeedback,
  requestedTab,
}) => {
  const trader = useMemo(() => AutoTraderEngine.getInstance(), []);
  const [traderState, setTraderState] = useState<AutoTraderState>(() => trader.getState());
  const [activeTab, setActiveTab] = useState<SuiteTabId>(requestedTab || 'gate_orders');
  const [quickExecFeedback, setQuickExecFeedback] = useState<string | null>(null);

  useEffect(() => {
    return trader.subscribe(() => {
      setTraderState(trader.getState());
    });
  }, [trader]);

  useEffect(() => {
    if (requestedTab) setActiveTab(requestedTab);
  }, [requestedTab]);

  const handleUpdateSettings = useCallback(
    (partial: Partial<BrainAutopilotSettings>) => {
      trader.updateSettings(partial);
    },
    [trader]
  );

  const handleScannerDataLoaded = useCallback(
    (items: ScannerCoinItem[]) => {
      if (!onScannerScoresUpdated) return;
      const map: Record<string, { score: number; hasCriticalConflict?: boolean; tier?: string }> = {};
      for (const it of items) {
        map[it.symbol.toUpperCase()] = {
          score: it.netConfluenceScore,
          hasCriticalConflict: it.hasLeverageConflict,
          tier: it.decisionTier,
        };
      }
      onScannerScoresUpdated(map);
    },
    [onScannerScoresUpdated]
  );

  const handleQuickExecuteScannerCoin = useCallback(
    (item: ScannerCoinItem) => {
      const isBuy = item.netConfluenceScore >= (traderState.settings.minConfluenceLongScore ?? 15);
      const sideType = isBuy ? 'ENTER_LONG' : 'ENTER_SHORT';
      const riskDist = item.price * 0.025;
      const decision: BrainDecision = {
        coin: item.symbol,
        type: sideType,
        confidence: Math.min(95, Math.round(55 + Math.abs(item.netConfluenceScore) * 0.4)),
        currentPrice: item.price,
        entryPrice: item.price,
        stopLossPrice: isBuy ? Number((item.price - riskDist).toFixed(6)) : Number((item.price + riskDist).toFixed(6)),
        takeProfit1Price: isBuy ? Number((item.price + riskDist * 1.5).toFixed(6)) : Number((item.price - riskDist * 1.5).toFixed(6)),
        takeProfit2Price: isBuy ? Number((item.price + riskDist * 2.5).toFixed(6)) : Number((item.price - riskDist * 2.5).toFixed(6)),
        riskRewardRatio: 2.5,
        confluenceGroups: ['ماسح التوافق الشامل', item.leadingSectorAr],
        confluenceCount: 3,
        indicatorGroups: [],
        reasoningAr: `تنفيذ سريع من ماسح التوافق (${item.decisionAr} · ${item.netConfluenceScore >= 0 ? '+' : ''}${item.netConfluenceScore.toFixed(1)} نقطة).`,
        timestamp: Date.now(),
        factors: {
          signalScore: item.netConfluenceScore,
          mtfAlignmentPct: item.buyPowerPct,
          fundamentalScore: 80,
          fearGreedValue: 55,
          fundingRatePct: item.fundingRatePct,
          regime: isBuy ? 'bull' : 'bear',
          atrUsd: riskDist * 0.5,
          distToSupportPct: 2.5,
          distToResistancePct: 3.5,
        },
        isActionable: true,
      };

      const res = trader.executeDecisionNow(decision, {
        netConfluenceScore: item.netConfluenceScore,
        decisionTier: item.decisionTier,
        hasCriticalLeverageConflict: item.hasLeverageConflict,
        conflictTitleAr: item.conflictAr || undefined,
      });

      setQuickExecFeedback(res.messageAr);
      if (onSuiteFeedback) onSuiteFeedback(res.messageAr);
      setTimeout(() => {
        setQuickExecFeedback((prev) => (prev === res.messageAr ? null : prev));
      }, 4500);
    },
    [trader, traderState.settings.minConfluenceLongScore, onSuiteFeedback]
  );

  const handleBackupRestoredInternal = useCallback(
    (restoredFavorites: string[]) => {
      trader.reloadFromStorage();
      onBackupRestored(restoredFavorites);
    },
    [trader, onBackupRestored]
  );

  return (
    <section
      id="smart-suite-hub"
      className="scroll-mt-56 rounded-2xl bg-slate-900/95 border border-slate-800 shadow-xl overflow-hidden"
      dir="rtl"
      aria-label="حزمة التداول الذكي والسيولة المؤسسية"
    >
      {/* Clean Single-Elevation Suite Header + Segmented Navigation Tabs */}
      <div className="px-4 sm:px-5 pt-4 pb-3 border-b border-slate-800 bg-slate-950/60 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-slate-100">
              حزمة التداول الذكي والسيولة المؤسسية
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              بوابة التوافق والأوامر الذكية · ماسح الفرص المتعدد · خريطة التصفية والحيتان · تحليلات الأداء · التنبيهات والنسخ الاحتياطي
            </p>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
            <span>
              بوابة التوافق:{' '}
              <strong className={traderState.settings.confluenceGateEnabled ? 'text-emerald-400' : 'text-slate-400'}>
                {traderState.settings.confluenceGateEnabled ? 'مفعّلة' : 'معطّلة'}
              </strong>
            </span>
            <span className="text-slate-700" aria-hidden="true">·</span>
            <span>
              وقف متحرك:{' '}
              <strong className={traderState.settings.trailingStopEnabled ? 'text-sky-400' : 'text-slate-400'}>
                {traderState.settings.trailingStopEnabled ? `${traderState.settings.trailingCallbackPct}%` : 'متوقف'}
              </strong>
            </span>
            <span className="text-slate-700" aria-hidden="true">·</span>
            <span>
              أهداف مجزأة:{' '}
              <strong className="text-emerald-300">
                {traderState.settings.multiTierTpEnabled ? 'TP1/2/3' : 'TP1/2'}
              </strong>
            </span>
          </div>
        </div>

        {/* Fast Single-Line Segmented Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {SUITE_TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-emerald-600 text-white font-bold'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white border border-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {quickExecFeedback && (
        <div className="px-4 py-2 bg-emerald-950/50 border-b border-emerald-500/30 text-xs text-emerald-200 flex items-center justify-between">
          <span>{quickExecFeedback}</span>
          <button
            type="button"
            onClick={() => setQuickExecFeedback(null)}
            className="text-slate-400 hover:text-white text-xs cursor-pointer"
          >
            إغلاق
          </button>
        </div>
      )}

      {/* Active Tab Content */}
      <div className="p-4 sm:p-5">
        <Suspense
          fallback={
            <div className="p-8 text-center text-xs text-slate-400">
              جارٍ تحميل التبويب...
            </div>
          }
        >
          {activeTab === 'gate_orders' && (
            <ConfluenceGateOrdersTab
              traderState={traderState}
              confluenceResult={confluenceResult}
              currentSymbol={currentSymbol}
              currentPrice={currentPrice}
              onUpdateSettings={handleUpdateSettings}
            />
          )}

          {activeTab === 'spot_radar' && (
            <SpotInstitutionalRadarTab
              favorites={favorites}
              onSelectSymbol={onSelectSymbol}
            />
          )}

          {activeTab === 'scanner' && (
            <MultiCoinConfluenceScannerTab
              favorites={favorites}
              currentSymbol={currentSymbol}
              minLongScore={traderState.settings.minConfluenceLongScore ?? 15}
              maxShortScore={traderState.settings.maxConfluenceShortScore ?? -15}
              onSelectSymbol={onSelectSymbol}
              onQuickExecuteCoin={handleQuickExecuteScannerCoin}
              onScannerDataLoaded={handleScannerDataLoaded}
            />
          )}

          {activeTab === 'liquidity' && (
            <LiquidationWhaleMapTab
              currentSymbol={currentSymbol}
              whaleThresholdUsd={traderState.settings.whaleAlertThresholdUsd ?? 100000}
              onChangeWhaleThreshold={(thr) => handleUpdateSettings({ whaleAlertThresholdUsd: thr })}
              onWhaleSpikeDetected={onWhaleSpikeAlert}
            />
          )}

          {activeTab === 'analytics' && (
            <PerformanceAnalyticsTab traderState={traderState} currentSymbol={currentSymbol} />
          )}

          {activeTab === 'freqtrade' && (
            <FreqtradeBridgeTab
              selectedExchange={selectedExchange}
              settings={traderState.settings}
              favorites={favorites}
            />
          )}

          {activeTab === 'quant_lab' && (
            <QuantLabTab
              currentSymbol={currentSymbol}
              currentPrice={currentPrice}
              favorites={favorites}
              selectedExchange={selectedExchange}
              traderState={traderState}
              confluenceScore={confluenceResult.netConfluenceScore}
              liveDataCoveragePct={confluenceResult.liveDataCoveragePct}
              regime={marketRegime?.regime}
              regimeLabelAr={marketRegime?.labelAr}
            />
          )}

          {activeTab === 'alerts_backup' && (
            <AlertsExportBackupTab
              settings={traderState.settings}
              currentSymbol={currentSymbol}
              currentPrice={currentPrice}
              confluenceResult={confluenceResult}
              onUpdateSettings={handleUpdateSettings}
              onBackupRestored={handleBackupRestoredInternal}
            />
          )}
        </Suspense>
      </div>
    </section>
  );
};
