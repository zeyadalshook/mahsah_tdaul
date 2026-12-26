// Unified Sequential Decision Pipeline (المسار التسلسلي الموحد لربط جميع الأدوات)
// يربط: 1) التحليل الفني -> 2) السيولة المؤسسية SMC -> 3) الأساسيات والمشتقات -> 4) مناظرة وكلاء التداول -> 5) بوابة Jane Street الكمية (EV & Risk Gate)
// ليصدر النتيجة النهائية الحاسمة: «ادخل (شراء / بيع + الدخول والهدف ووقف الخسارة + صافي القيمة المتوقعة EV)» أو «لا تدخل (مع السبب)»

import {
  CoinDetail,
  TechnicalAnalysisResult,
  FearAndGreedData,
  DerivativesData,
  OHLCV,
  NewsItem,
} from '../types/crypto';
import { analyzeSmartMoneyConcepts, SmcAnalysisReport } from './smcScanner';
import { runTradingAgentsPipeline, TradingAgentsPipelineResult } from './tradingAgentsEngine';
import { evaluateJaneStreetQuantAudit, JaneStreetQuantAudit } from './janeStreetSkillsEngine';
import { formatAdaptivePrice } from '../lib/brain/decisionEngine';
import {
  IfpAnalysisResult,
  IfpConfirmationResult,
  applyIfpConfirmationFilter,
} from './ifpEngine';

export type StepVote = 'LONG' | 'SHORT' | 'NEUTRAL';
export type RiskGateStatus = 'PASS' | 'WARNING' | 'VETO';

export interface UnifiedPipelineStep {
  stepNumber: number;
  id: 'technical' | 'smc' | 'fundamentals_derivatives' | 'trading_agents' | 'risk_gate';
  titleAr: string;
  subtitleAr: string;
  toolTabId: string;
  toolButtonLabelAr: string;
  vote: StepVote;
  voteLabelAr: string;
  score: number; // -100 to +100
  confidencePct: number;
  summaryAr: string;
  keyMetricLabelAr: string;
  keyMetricValue: string;
  isRiskVeto?: boolean;
}

export interface UnifiedTradeTicket {
  direction: 'LONG' | 'SHORT';
  directionAr: 'شراء (LONG)' | 'بيع (SHORT)';
  entryPrice: number;
  takeProfit1: number;
  takeProfit2: number;
  stopLoss: number;
  riskRewardRatio: number;
  netExpectedValueR: number;
  breakevenWinProbPct: number;
  estimatedWinProbPct: number;
  recommendedRiskPct: number;
  stopDistancePct: number;
  target1DistancePct: number;
  target2DistancePct: number;
  roundTripFeeIncludedPct: number;
  invalidationLevelAr: string;
}

export interface UnifiedPipelineResult {
  symbol: string;
  currentPrice: number;
  steps: UnifiedPipelineStep[];
  bullishVotes: number;
  bearishVotes: number;
  neutralVotes: number;
  hasRiskVeto: boolean;
  riskVetoReasonsAr: string[];
  finalDecision: 'ENTER' | 'DO_NOT_ENTER';
  finalDecisionTitleAr: string;
  finalDecisionSubtitleAr: string;
  overallConfidencePct: number;
  tradeTicket?: UnifiedTradeTicket;
  doNotEnterReasonsAr: string[];
  reEntryWatchTriggerAr: string;
  watchTriggerPrice: number;
  watchTriggerCondition: 'price_above' | 'price_below';
  smcReport: SmcAnalysisReport;
  agentsResult: TradingAgentsPipelineResult;
  janeStreetAudit: JaneStreetQuantAudit;
  ifpConfirmation?: IfpConfirmationResult;
}

export interface UnifiedPipelineInput {
  coin: CoinDetail;
  analysis: TechnicalAnalysisResult;
  klines: OHLCV[];
  fearGreed?: FearAndGreedData | null;
  derivatives?: DerivativesData | null;
  news?: NewsItem[];
  killSwitchActive?: boolean;
  ifpAnalysis?: IfpAnalysisResult | null;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function evaluateUnifiedDecisionPipeline(
  input: UnifiedPipelineInput
): UnifiedPipelineResult {
  const {
    coin,
    analysis,
    klines,
    fearGreed,
    derivatives,
    news = [],
    killSwitchActive = false,
    ifpAnalysis = null,
  } = input;

  const symbol = coin.symbol.toUpperCase();
  const price = coin.current_price > 0 ? coin.current_price : 1;

  // Run underlying engines
  const smcReport = analyzeSmartMoneyConcepts(klines, price);
  const agentsResult = runTradingAgentsPipeline({
    coin,
    analysis,
    fearGreed,
    derivatives,
    news,
    riskProfile: 'balanced',
    killSwitchActive,
  });

  // ============================================================================
  // STEP 1: التحليل الفني وتوافق المؤشرات (Technical & Multi-Indicator Consensus)
  // ============================================================================
  const techAgent = agentsResult.analysts.find((a) => a.id === 'technical')!;
  let step1Vote: StepVote = 'NEUTRAL';
  if (
    analysis.recommendation.includes('شراء') ||
    (analysis.trend === 'صاعد' && techAgent.score >= 15)
  ) {
    step1Vote = 'LONG';
  } else if (
    analysis.recommendation.includes('بيع') ||
    (analysis.trend === 'هابط' && techAgent.score <= -15)
  ) {
    step1Vote = 'SHORT';
  }

  const step1: UnifiedPipelineStep = {
    stepNumber: 1,
    id: 'technical',
    titleAr: '1. المؤشرات الفنية والاتجاه',
    subtitleAr: 'RSI · MACD · المتوسطات · الدعوم والمقاومات',
    toolTabId: 'one-click-analysis',
    toolButtonLabelAr: 'فحص التحليل الشامل',
    vote: step1Vote,
    voteLabelAr: step1Vote === 'LONG' ? 'إشارة شراء' : step1Vote === 'SHORT' ? 'إشارة بيع' : 'حياد / ترقب',
    score: techAgent.score,
    confidencePct: techAgent.confidencePct,
    summaryAr: `الاتجاه العام ${analysis.trend} والتوصية الفنية «${analysis.recommendation}» مع قراءة RSI عند ${analysis.rsi14.toFixed(1)}.`,
    keyMetricLabelAr: 'توافق المتوسطات',
    keyMetricValue: `${analysis.maConsensus.overall} (${analysis.maConsensus.buyCount} شراء / ${analysis.maConsensus.sellCount} بيع)`,
  };

  // ============================================================================
  // STEP 2: هيكل السوق والسيولة المؤسسية (SMC & Fair Value Gaps)
  // ============================================================================
  let smcScore = 0;
  if (smcReport.currentZone === 'discount') smcScore += 25;
  else if (smcReport.currentZone === 'premium') smcScore -= 25;

  if (
    smcReport.latestStructure?.type === 'BOS_BULLISH' ||
    smcReport.latestStructure?.type === 'CHOCH_BULLISH'
  ) {
    smcScore += 30;
  } else if (
    smcReport.latestStructure?.type === 'BOS_BEARISH' ||
    smcReport.latestStructure?.type === 'CHOCH_BEARISH'
  ) {
    smcScore -= 30;
  }

  const bullFvgs = smcReport.unmitigatedFvgs.filter((f) => f.type === 'bullish').length;
  const bearFvgs = smcReport.unmitigatedFvgs.filter((f) => f.type === 'bearish').length;
  smcScore += (bullFvgs - bearFvgs) * 10;
  smcScore = clamp(smcScore, -100, 100);

  const step2Vote: StepVote = smcScore >= 15 ? 'LONG' : smcScore <= -15 ? 'SHORT' : 'NEUTRAL';

  const step2: UnifiedPipelineStep = {
    stepNumber: 2,
    id: 'smc',
    titleAr: '2. السيولة المؤسسية والفجوات (SMC)',
    subtitleAr: 'مناطق الطلب والعرض · FVG · BOS/CHoCH',
    toolTabId: 'execution-liquidity',
    toolButtonLabelAr: 'فحص عمق السيولة',
    vote: step2Vote,
    voteLabelAr: step2Vote === 'LONG' ? 'تجميع شرائي' : step2Vote === 'SHORT' ? 'تصريف بيعي' : 'توازن سعري',
    score: smcScore,
    confidencePct: clamp(55 + Math.round(Math.abs(smcScore) * 0.4), 50, 92),
    summaryAr: `${smcReport.institutionalBiasAr} (${smcReport.currentZoneLabelAr} عند ${smcReport.rangePositionPct.toFixed(0)}% من النطاق).`,
    keyMetricLabelAr: 'موقع السعر في النطاق',
    keyMetricValue: `${smcReport.currentZoneLabelAr} (${smcReport.unmitigatedFvgs.length} فجوات نشطة)`,
  };

  // ============================================================================
  // STEP 3: الأساسيات والمشتقات والمعنويات (Fundamentals, Derivatives & Sentiment)
  // ============================================================================
  const fundAgent = agentsResult.analysts.find((a) => a.id === 'fundamental')!;
  const sentAgent = agentsResult.analysts.find((a) => a.id === 'sentiment')!;
  const combinedFundSentScore = Math.round(fundAgent.score * 0.5 + sentAgent.score * 0.5);
  const step3Vote: StepVote =
    combinedFundSentScore >= 12 ? 'LONG' : combinedFundSentScore <= -12 ? 'SHORT' : 'NEUTRAL';

  const fundingPct = derivatives?.fundingRate !== undefined ? derivatives.fundingRate * 100 : 0.01;

  const step3: UnifiedPipelineStep = {
    stepNumber: 3,
    id: 'fundamentals_derivatives',
    titleAr: '3. الأساسيات والمشتقات والمعنويات',
    subtitleAr: 'التمويل · الفائدة المفتوحة · القيمة السوقية',
    toolTabId: 'derivatives-pro',
    toolButtonLabelAr: 'فتح المشتقات والأساسيات',
    vote: step3Vote,
    voteLabelAr: step3Vote === 'LONG' ? 'داعم للشراء' : step3Vote === 'SHORT' ? 'داعم للبيع' : 'محايد',
    score: combinedFundSentScore,
    confidencePct: Math.round((fundAgent.confidencePct + sentAgent.confidencePct) / 2),
    summaryAr: `الترتيب السوقي #${coin.market_cap_rank || '—'}، الخوف والطمع عند ${fearGreed?.value ?? 50} (${fearGreed?.classification_ar || 'حياد'})، والتمويل ${fundingPct.toFixed(4)}%.`,
    keyMetricLabelAr: 'معدل التمويل و L/S',
    keyMetricValue: `${fundingPct >= 0 ? '+' : ''}${fundingPct.toFixed(4)}% · L/S ${(derivatives?.longShortRatio ?? 1.05).toFixed(2)}`,
  };

  // ============================================================================
  // STEP 4: مناظرة وكلاء التداول (TauricResearch TradingAgents Debate)
  // ============================================================================
  const netEdge = agentsResult.debate.netEdgeScore;
  const step4Vote: StepVote = netEdge >= 12 ? 'LONG' : netEdge <= -12 ? 'SHORT' : 'NEUTRAL';

  const step4: UnifiedPipelineStep = {
    stepNumber: 4,
    id: 'trading_agents',
    titleAr: '4. مناظرة وكلاء التداول (TradingAgents)',
    subtitleAr: 'الباحث الصعودي ضد الهبوطي · قرار مدير الصندوق',
    toolTabId: 'trading-agents',
    toolButtonLabelAr: 'فتح غرفة الوكلاء',
    vote: step4Vote,
    voteLabelAr:
      step4Vote === 'LONG'
        ? `تفوق صعودي (${agentsResult.debate.bullConvictionPct}%)`
        : step4Vote === 'SHORT'
        ? `تفوق هبوطي (${agentsResult.debate.bearConvictionPct}%)`
        : 'تعادل جدلي',
    score: netEdge,
    confidencePct: agentsResult.fundManager.consensusConfidencePct,
    summaryAr: agentsResult.debate.consensusSummaryAr,
    keyMetricLabelAr: 'نتيجة المناظرة',
    keyMetricValue: `${agentsResult.debate.bullConvictionPct}% صعودي مقابل ${agentsResult.debate.bearConvictionPct}% هبوطي`,
  };

  // ============================================================================
  // STEP 5: بوابة Jane Street الكمية والمخاطر (Jane Street EV & Risk Gatekeeper)
  // ============================================================================
  const analyticalSteps = [step1, step2, step3, step4];
  const bullishVotes = analyticalSteps.filter((s) => s.vote === 'LONG').length;
  const bearishVotes = analyticalSteps.filter((s) => s.vote === 'SHORT').length;
  const neutralVotes = analyticalSteps.filter((s) => s.vote === 'NEUTRAL').length;

  let candidateDirection: 'LONG' | 'SHORT' | null = null;
  if (bullishVotes >= 3 || (bullishVotes === 2 && bearishVotes === 0)) {
    candidateDirection = 'LONG';
  } else if (bearishVotes >= 3 || (bearishVotes === 2 && bullishVotes === 0)) {
    candidateDirection = 'SHORT';
  }

  const atr = analysis.atr14 && analysis.atr14 > 0 ? analysis.atr14 : price * 0.025;
  const structuralSupport = Math.min(
    analysis.pivots?.s1 || price * 0.97,
    smcReport.orderBlocks.find((o) => o.type === 'demand')?.bottomPrice || price * 0.97
  );
  const structuralResistance = Math.max(
    analysis.pivots?.r1 || price * 1.03,
    smcReport.orderBlocks.find((o) => o.type === 'supply')?.topPrice || price * 1.03
  );

  const stopDistanceRaw = clamp(atr * 1.6, price * 0.015, price * 0.065);
  const isShortCandidate = candidateDirection === 'SHORT';

  const entryPrice = price;
  const stopLoss = isShortCandidate
    ? Math.max(entryPrice + stopDistanceRaw, Math.min(structuralResistance * 1.005, entryPrice * 1.06))
    : Math.max(0.0000001, Math.min(entryPrice - stopDistanceRaw, Math.max(structuralSupport * 0.995, entryPrice * 0.94)));

  const actualRiskDist = Math.abs(entryPrice - stopLoss);
  const takeProfit1 = isShortCandidate
    ? Math.max(0.0000001, entryPrice - actualRiskDist * 1.8)
    : entryPrice + actualRiskDist * 1.8;
  const takeProfit2 = isShortCandidate
    ? Math.max(0.0000001, entryPrice - actualRiskDist * 2.8)
    : entryPrice + actualRiskDist * 2.8;

  // Net R:R after 0.25% round-trip friction
  const roundTripFeePct = 0.25;
  const grossRewardPct = (Math.abs(takeProfit2 - entryPrice) / entryPrice) * 100;
  const grossRiskPct = (actualRiskDist / entryPrice) * 100;
  const netRewardPct = Math.max(0.1, grossRewardPct - roundTripFeePct);
  const netRiskPct = grossRiskPct + roundTripFeePct;
  const riskRewardRatio = Number((netRewardPct / Math.max(0.1, netRiskPct)).toFixed(2));

  // Jane Street Quantitative EV & Microstructure Audit
  const alignedToolsCount =
    candidateDirection === 'LONG'
      ? bullishVotes
      : candidateDirection === 'SHORT'
      ? bearishVotes
      : Math.max(bullishVotes, bearishVotes);

  const janeStreetAudit = evaluateJaneStreetQuantAudit({
    coin,
    analysis,
    derivatives,
    candidateDirection,
    alignedToolsCount,
    netRiskRewardRatio: riskRewardRatio,
  });

  // Evaluate Risk Vetoes
  const riskVetoReasonsAr: string[] = [];
  if (killSwitchActive) {
    riskVetoReasonsAr.push('مفتاح إيقاف الطوارئ (Kill Switch) مفعّل حالياً — تم حظر جميع الصفقات الجديدة.');
  }
  const hasSevereNewsVeto = agentsResult.riskReview.checks.some(
    (c) => c.id === 'severe_news' && c.severity === 'VETO'
  );
  if (hasSevereNewsVeto) {
    riskVetoReasonsAr.push('تم رصد أخبار سلبية طارئة (مخاطر أمنية أو تنظيمية) تمنع المخاطرة.');
  }
  if (riskRewardRatio < 1.35) {
    riskVetoReasonsAr.push(
      `نسبة العائد إلى المخاطرة الصافية بعد العمولات (1:${riskRewardRatio}) أقل من الحد الأدنى الآمن (1:1.35).`
    );
  }
  if (candidateDirection !== null && !janeStreetAudit.passedQuantGate) {
    riskVetoReasonsAr.push(
      `فيتو Jane Street الكمي: صافي القيمة المتوقعة (${janeStreetAudit.netExpectedValueR}R) أو درجة الاختيار العكسي (${janeStreetAudit.adverseSelectionScore}/100) لا يحققان أفضلية رياضية موجبة.`
    );
  }
  if (candidateDirection === 'LONG' && fundingPct > 0.075) {
    riskVetoReasonsAr.push(`تكدس مفرط في عقود الشراء (معدل التمويل +${fundingPct.toFixed(4)}%) يرفع خطر التصفية الطويلة.`);
  }
  if (candidateDirection === 'SHORT' && fundingPct < -0.05) {
    riskVetoReasonsAr.push(`تكدس مفرط في عقود البيع (معدل التمويل ${fundingPct.toFixed(4)}%) يرفع خطر عصر البائعين (Short Squeeze).`);
  }

  const hasRiskVeto = riskVetoReasonsAr.length > 0;

  const step5: UnifiedPipelineStep = {
    stepNumber: 5,
    id: 'risk_gate',
    titleAr: '5. تدقيق Jane Street الكمي والمخاطر',
    subtitleAr: 'القيمة المتوقعة E[R] · الاختيار العكسي · كيلي',
    toolTabId: 'jane-street',
    toolButtonLabelAr: 'فتح مختبر Jane Street والمدرب السقراطي',
    vote: hasRiskVeto ? 'NEUTRAL' : candidateDirection || 'NEUTRAL',
    voteLabelAr: hasRiskVeto
      ? 'فيتو كمي / مخاطر'
      : `EV +${janeStreetAudit.netExpectedValueR}R ✓`,
    score: hasRiskVeto ? -90 : 85,
    confidencePct: hasRiskVeto ? 95 : 88,
    summaryAr: hasRiskVeto ? riskVetoReasonsAr[0] : janeStreetAudit.auditSummaryAr,
    keyMetricLabelAr: 'صافي القيمة المتوقعة و R:R',
    keyMetricValue: `E[R]: ${janeStreetAudit.netExpectedValueR > 0 ? `+${janeStreetAudit.netExpectedValueR}` : janeStreetAudit.netExpectedValueR}R · 1:${riskRewardRatio.toFixed(2)}`,
    isRiskVeto: hasRiskVeto,
  };

  const steps: UnifiedPipelineStep[] = [step1, step2, step3, step4, step5];

  // Apply IFP as a Confirmation Filter (never as a standalone entry signal)
  const ifpConfirmation = ifpAnalysis
    ? applyIfpConfirmationFilter(ifpAnalysis, candidateDirection)
    : undefined;

  if (ifpConfirmation && ifpConfirmation.ifpValue !== null && ifpConfirmation.sma90Value !== null) {
    step3.summaryAr = `${step3.summaryAr} · ${ifpConfirmation.statusLabelAr} (IFP ${ifpConfirmation.ifpValue} مقابل SMA90 ${ifpConfirmation.sma90Value}).`;
    step3.keyMetricLabelAr = 'التمويل · L/S · IFP';
    step3.keyMetricValue = `${step3.keyMetricValue} · IFP ${ifpConfirmation.ifpValue.toFixed(2)}`;
  }

  // ============================================================================
  // STEP 6: FINAL UNIFIED DECISION (ادخل vs لا تدخل)
  // ============================================================================
  const finalDecision: 'ENTER' | 'DO_NOT_ENTER' =
    candidateDirection !== null && !hasRiskVeto ? 'ENTER' : 'DO_NOT_ENTER';

  const baseConfidencePct = Math.round(
    steps.reduce((acc, s) => acc + s.confidencePct, 0) / steps.length
  );
  const overallConfidencePct = clamp(
    baseConfidencePct + (ifpConfirmation ? ifpConfirmation.confidenceAdjustment : 0),
    40,
    95
  );

  if (finalDecision === 'ENTER' && candidateDirection) {
    const isLong = candidateDirection === 'LONG';
    const recommendedRiskPct =
      janeStreetAudit.quarterKellyPct > 0.25
        ? Math.min(1.5, janeStreetAudit.quarterKellyPct)
        : agentsResult.riskReview.adjustedRiskPct > 0
        ? agentsResult.riskReview.adjustedRiskPct
        : 1.0;

    const tradeTicket: UnifiedTradeTicket = {
      direction: candidateDirection,
      directionAr: isLong ? 'شراء (LONG)' : 'بيع (SHORT)',
      entryPrice,
      takeProfit1,
      takeProfit2,
      stopLoss,
      riskRewardRatio,
      netExpectedValueR: janeStreetAudit.netExpectedValueR,
      breakevenWinProbPct: janeStreetAudit.breakevenWinProbPct,
      estimatedWinProbPct: janeStreetAudit.estimatedWinProbPct,
      recommendedRiskPct,
      stopDistancePct: Number(grossRiskPct.toFixed(2)),
      target1DistancePct: Number(((Math.abs(takeProfit1 - entryPrice) / entryPrice) * 100).toFixed(2)),
      target2DistancePct: Number(grossRewardPct.toFixed(2)),
      roundTripFeeIncludedPct: roundTripFeePct,
      invalidationLevelAr: isLong
        ? `إغلاق شمعة دون مستوى وقف الخسارة $${formatAdaptivePrice(stopLoss)}`
        : `إغلاق شمعة أعلى مستوى وقف الخسارة $${formatAdaptivePrice(stopLoss)}`,
    };

    const alignedCount = isLong ? bullishVotes : bearishVotes;

    return {
      symbol,
      currentPrice: price,
      steps,
      bullishVotes,
      bearishVotes,
      neutralVotes,
      hasRiskVeto: false,
      riskVetoReasonsAr: [],
      finalDecision: 'ENTER',
      finalDecisionTitleAr: isLong ? 'ادخل — صفقة شراء (LONG)' : 'ادخل — صفقة بيع (SHORT)',
      finalDecisionSubtitleAr:
        ifpConfirmation && ifpConfirmation.status !== 'NEUTRAL'
          ? `توافق ${alignedCount} من 4 محركات تحليلية مع قيمة متوقعة صافية موجبة (+${janeStreetAudit.netExpectedValueR}R) · ${ifpConfirmation.statusLabelAr}.`
          : `توافق ${alignedCount} من 4 محركات تحليلية مع قيمة متوقعة صافية موجبة (+${janeStreetAudit.netExpectedValueR}R) واجتياز كامل لبوابة المخاطر.`,
      overallConfidencePct,
      tradeTicket,
      doNotEnterReasonsAr: [],
      reEntryWatchTriggerAr: tradeTicket.invalidationLevelAr,
      watchTriggerPrice: takeProfit1,
      watchTriggerCondition: isLong ? 'price_above' : 'price_below',
      smcReport,
      agentsResult,
      janeStreetAudit,
      ifpConfirmation,
    };
  }

  // Case: DO_NOT_ENTER (لا تدخل)
  const doNotEnterReasonsAr: string[] = [...riskVetoReasonsAr];
  if (candidateDirection === null) {
    doNotEnterReasonsAr.push(
      `تضارب أو عدم اكتمال توافق الأغلبية بين الأدوات التحليلية (${bullishVotes} شراء مقابل ${bearishVotes} بيع و${neutralVotes} حياد).`
    );
  }
  if (analysis.isMixedPicture && analysis.mixedPictureReason) {
    doNotEnterReasonsAr.push(analysis.mixedPictureReason);
  }

  const breakoutLevel = analysis.pivots?.r1 || price * 1.025;
  const supportBounceLevel = analysis.pivots?.s1 || price * 0.975;
  const watchTriggerPrice = bullishVotes >= bearishVotes ? breakoutLevel : supportBounceLevel;
  const watchTriggerCondition: 'price_above' | 'price_below' =
    bullishVotes >= bearishVotes ? 'price_above' : 'price_below';

  const reEntryWatchTriggerAr =
    bullishVotes >= bearishVotes
      ? `انتظر اختراق المقاومة $${formatAdaptivePrice(breakoutLevel)} بثبات أو تراجع السعر لمنطقة الطلب عند $${formatAdaptivePrice(supportBounceLevel)} لتحسين القيمة المتوقعة E[R].`
      : `انتظر كسر الدعم $${formatAdaptivePrice(supportBounceLevel)} لتأكيد الموجة الهابطة أو استعادة المستوى $${formatAdaptivePrice(breakoutLevel)}.`;

  return {
    symbol,
    currentPrice: price,
    steps,
    bullishVotes,
    bearishVotes,
    neutralVotes,
    hasRiskVeto,
    riskVetoReasonsAr,
    finalDecision: 'DO_NOT_ENTER',
    finalDecisionTitleAr: 'لا تدخل — انتظار ومراقبة (DO NOT ENTER)',
    finalDecisionSubtitleAr: hasRiskVeto
      ? 'تم إيقاف الدخول بواسطة بوابة Jane Street الكمية وإدارة المخاطر لحماية رأس المال.'
      : 'لم يتحقق توافق الأغلبية المطلوب أو القيمة المتوقعة الموجبة للدخول الآمن.',
    overallConfidencePct,
    doNotEnterReasonsAr,
    reEntryWatchTriggerAr,
    watchTriggerPrice,
    watchTriggerCondition,
    smcReport,
    agentsResult,
    janeStreetAudit,
    ifpConfirmation,
  };
}
