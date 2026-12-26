import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runTradingAgentsPipeline } from '../src/utils/tradingAgentsEngine';
import { CoinDetail, TechnicalAnalysisResult } from '../src/types/crypto';

const mockCoin: CoinDetail = {
  id: 'bitcoin',
  symbol: 'BTC',
  name: 'Bitcoin',
  image: '',
  current_price: 68500,
  market_cap: 1350000000000,
  market_cap_rank: 1,
  fully_diluted_valuation: 1438500000000,
  total_volume: 42000000000,
  high_24h: 69400,
  low_24h: 67200,
  price_change_24h: 1200,
  price_change_percentage_24h: 1.78,
  circulating_supply: 19700000,
  total_supply: 21000000,
  max_supply: 21000000,
  ath: 73750,
  ath_change_percentage: -7.1,
  ath_date: '2024-03-14',
  atl: 67.81,
  atl_change_percentage: 100000,
  atl_date: '2013-07-06',
  last_updated: new Date().toISOString(),
};

const mockBullishAnalysis: TechnicalAnalysisResult = {
  trend: 'صاعد',
  recommendation: 'شراء قوي',
  momentumScore: 84,
  pivots: {
    pp: 68200,
    r1: 70000,
    r2: 72500,
    s1: 67000,
    s2: 65500,
    target: 71500,
    ema200: 61500,
    ema50: 66200,
    sma20: 67800,
  },
  distanceToR1Percent: 2.19,
  distanceToS1Percent: -2.19,
  distanceToTargetPercent: 4.38,
  rsi14: 56,
  macd: { macd: 420, signal: 310, histogram: 110 },
  adx14: 28,
  stochastic: { k: 62, d: 58 },
  cci20: 85,
  williamsR: -32,
  momentum10: 1100,
  annualizedVolatility: 45,
  bollingerBands: { upper: 71000, middle: 67500, lower: 64000 },
  atr14: 1450,
  supertrend: { trend: 'صاعد', value: 66400 },
  maConsensus: { buyCount: 10, neutralCount: 1, sellCount: 1, overall: 'شراء قوي', items: [] },
  oscillatorsConsensus: { buyCount: 6, neutralCount: 3, sellCount: 1, overall: 'شراء', items: [] },
  positivePoints: ['زخم إيجابي'],
  cautionPoints: [],
  isMixedPicture: false,
  volumeTrend: { currentVsAvgPercent: 25, isDeclining: false, isSurging: true },
  candlestickPatterns: [],
  chartPatterns: [],
  monthlyVolumes: [],
};

describe('TauricResearch / TradingAgents Multi-Agent Pipeline', () => {
  it('generates 4 specialized Analyst reports and 3 dialectical Bull vs Bear debate rounds', () => {
    const result = runTradingAgentsPipeline({
      coin: mockCoin,
      analysis: mockBullishAnalysis,
      riskProfile: 'balanced',
      killSwitchActive: false,
    });

    assert.equal(result.analysts.length, 4);
    assert.deepEqual(
      result.analysts.map((a) => a.id),
      ['technical', 'fundamental', 'sentiment', 'news']
    );
    assert.equal(result.debate.rounds.length, 3);
    assert.equal(result.debate.bullConvictionPct + result.debate.bearConvictionPct, 100);
    assert.equal(result.fundManager.finalAction, 'ENTER_LONG');
    assert.ok(result.fundManager.approvedRiskPct > 0);
  });

  it('enforces Risk Management Team VETO when Kill Switch is active', () => {
    const result = runTradingAgentsPipeline({
      coin: mockCoin,
      analysis: mockBullishAnalysis,
      riskProfile: 'aggressive',
      killSwitchActive: true,
    });

    assert.equal(result.riskReview.status, 'VETOED');
    assert.equal(result.fundManager.finalAction, 'HOLD_WAIT');
    assert.equal(result.fundManager.approvedRiskPct, 0);
  });

  it('enforces Risk Management Team VETO on severe negative security/regulatory news', () => {
    const result = runTradingAgentsPipeline({
      coin: mockCoin,
      analysis: mockBullishAnalysis,
      news: [
        {
          id: 'n1',
          title: 'Major bridge exploit and hack reported',
          source: 'CryptoAlert',
          url: '#',
          published_at: new Date().toISOString(),
          sentiment: 'negative',
          confidence: 95,
          arabic_summary: 'تم رصد اختراق أمني خطير',
        },
      ],
      riskProfile: 'balanced',
      killSwitchActive: false,
    });

    assert.equal(result.riskReview.status, 'VETOED');
    assert.equal(result.fundManager.finalAction, 'HOLD_WAIT');
  });

  it('Unified Sequential Pipeline returns ENTER with full trade ticket when majority of tools agree and no risk veto exists', async () => {
    const { evaluateUnifiedDecisionPipeline } = await import('../src/utils/unifiedDecisionPipeline');
    const klines = Array.from({ length: 30 }, (_, i) => ({
      time: 1700000000 + i * 3600,
      open: 66000 + i * 80,
      high: 66300 + i * 80,
      low: 65800 + i * 80,
      close: 66200 + i * 80,
      volume: 1500 + i * 20,
    }));

    const unified = evaluateUnifiedDecisionPipeline({
      coin: mockCoin,
      analysis: mockBullishAnalysis,
      klines,
      killSwitchActive: false,
    });

    assert.equal(unified.steps.length, 5);
    assert.equal(unified.finalDecision, 'ENTER');
    assert.ok(unified.tradeTicket);
    assert.equal(unified.tradeTicket.direction, 'LONG');
    assert.equal(unified.tradeTicket.entryPrice, 68500);
    assert.ok(unified.tradeTicket.takeProfit1 > unified.tradeTicket.entryPrice);
    assert.ok(unified.tradeTicket.stopLoss < unified.tradeTicket.entryPrice);
  });

  it('Unified Sequential Pipeline returns DO_NOT_ENTER when Kill Switch veto is active', async () => {
    const { evaluateUnifiedDecisionPipeline } = await import('../src/utils/unifiedDecisionPipeline');
    const unified = evaluateUnifiedDecisionPipeline({
      coin: mockCoin,
      analysis: mockBullishAnalysis,
      klines: [],
      killSwitchActive: true,
    });

    assert.equal(unified.finalDecision, 'DO_NOT_ENTER');
    assert.equal(unified.tradeTicket, undefined);
    assert.ok(unified.doNotEnterReasonsAr.length > 0);
  });

  it('Jane Street Agent Skills: computes positive Net E[R], Socratic checkpoints, and updates spaced repetition intervals', async () => {
    const {
      evaluateJaneStreetQuantAudit,
      getSocraticPreTradePrompts,
      evaluateSocraticAnswerDeterministic,
      loadSkillMasteryState,
      recordSkillDrillResult,
    } = await import('../src/utils/janeStreetSkillsEngine');

    const audit = evaluateJaneStreetQuantAudit({
      coin: mockCoin,
      analysis: mockBullishAnalysis,
      candidateDirection: 'LONG',
      alignedToolsCount: 4,
      netRiskRewardRatio: 2.1,
    });

    assert.ok(audit.netExpectedValueR > 0);
    assert.equal(audit.passedQuantGate, true);
    assert.ok(audit.quarterKellyPct > 0);

    const prompts = getSocraticPreTradePrompts(mockCoin, audit, 'شراء (LONG)');
    assert.equal(prompts.length, 3);

    const evalRes = evaluateSocraticAnswerDeterministic(
      prompts[0],
      prompts[0].quickTemplatesAr[0],
      audit
    );
    assert.equal(evalRes.passed, true);

    const initialMastery = loadSkillMasteryState();
    const afterCorrect = recordSkillDrillResult(initialMastery, 'ev_fundamentals', true);
    assert.ok(afterCorrect['ev_fundamentals'].masteryPct >= 75);
    assert.equal(afterCorrect['ev_fundamentals'].intervalDays, 1);
  });

  it('Live Virtual Auto-Trader: sets custom virtual capital, calculates risk-based position size, and automatically enters & closes at TP/SL', async () => {
    const { AutoTraderEngine } = await import('../src/lib/brain/autoTrader');
    const trader = AutoTraderEngine.getInstance();

    // 1. Set virtual capital to $25,000 and reset positions (classic 2-tier TP1/TP2 mode)
    trader.setVirtualCapital(25000, true);
    trader.updateSettings({ riskPerTradePct: 1.0, autopilotEnabled: true, multiTierTpEnabled: false });
    assert.equal(trader.getState().equity, 25000);
    assert.equal(trader.getState().initialVirtualCapitalUsdt, 25000);

    // 2. Open a virtual LONG trade on SOL via executeDecisionNow
    const entryDecision = {
      coin: 'SOL',
      type: 'ENTER_LONG' as const,
      confidence: 84,
      isActionable: true,
      currentPrice: 180,
      entryPrice: 180,
      stopLossPrice: 171,
      takeProfit1Price: 192,
      takeProfit2Price: 205,
      riskRewardRatio: 2.5,
      confluenceCount: 5,
      confluenceGroups: ['Momentum', 'Trend', 'Volume', 'MTF', 'Derivatives'],
      indicatorGroups: [],
      factors: {} as any,
      reasoningAr: 'توافق صاعد قوي على سولانا',
      timestamp: Date.now(),
    };

    const execResult = trader.executeDecisionNow(entryDecision);
    assert.equal(execResult.opened, true);
    assert.equal(trader.getState().openPositions.length, 1);

    // 3. Simulate price hitting TP2 ($206) -> should auto-close position and add net profit to virtual equity
    trader.processDecisionsCycle([
      {
        ...entryDecision,
        type: 'STAY_OUT',
        isActionable: false,
        currentPrice: 206,
      },
    ]);

    assert.equal(trader.getState().openPositions.length, 0);
    assert.ok(trader.getState().closedPositions.length >= 1);
    assert.ok(trader.getState().equity > 25000);
  });

  it('AutoRiskManager: configures risk percentage and max leverage, enforcing leverage capping on positions', async () => {
    const { AutoTraderEngine } = await import('../src/lib/brain/autoTrader');
    const trader = AutoTraderEngine.getInstance();
    const prevSpotOnly = trader.getState().settings.spotOnlyMode;

    try {
      // Disable default Spot-Only lock to verify multi-leverage Derivatives capping math
      trader.setSpotOnlyMode(false);

      // 1. Configure 1.5% risk and 2x leverage
      trader.updateRiskSettings(1.5, 2);
      assert.equal(trader.getState().settings.riskPerTradePct, 1.5);
      assert.equal(trader.getState().settings.maxLeverage, 2);

      const equity = 10000;
      const entryPrice = 200;
      const tightSl = 199; // SL distance = $1 (0.5% move). 1.5% risk on $10,000 = $150.
      // Uncapped units would be 150 / 1 = 150 units -> Notional = 150 * 200 = $30,000 (3x leverage).
      // But max leverage is 2x ($20,000 max notional) -> Should be capped at $20,000 (100 units)!
      const sizingWith2x = trader.calculatePositionSize(entryPrice, tightSl, equity, 1.5, undefined, 2);
      assert.equal(sizingWith2x.isCapped, true);
      assert.equal(sizingWith2x.notionalUsdt, 20000);
      assert.equal(sizingWith2x.quantity, 100);
      assert.equal(sizingWith2x.effectiveLeverage, 2);

      // 2. Configure 5x leverage on same trade -> $30,000 notional fits within 5x ($50,000 max notional)!
      const sizingWith5x = trader.calculatePositionSize(entryPrice, tightSl, equity, 1.5, undefined, 5);
      assert.equal(sizingWith5x.isCapped, false);
      assert.equal(sizingWith5x.notionalUsdt, 30000);
      assert.equal(sizingWith5x.quantity, 150);
      assert.equal(sizingWith5x.effectiveLeverage, 3);
    } finally {
      trader.setSpotOnlyMode(prevSpotOnly);
    }
  });
});

