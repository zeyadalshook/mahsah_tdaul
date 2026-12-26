// Jane Street Agent Skills Engine (محرك مهارات Jane Street الكمية والمدرب السقراطي)
// مستوحى من مستودع https://github.com/janestreet/agent_skills:
// 1. المدرب السقراطي القائم على المبادئ الأولى (socratic-tutor: سؤال واحد في كل خطوة، بدون مجاملة سطحية)
// 2. تدقيق القيمة المتوقعة الصافية والاختيار العكسي (Expected Value E[R], Breakeven P*, Adverse Selection, Kelly)
// 3. خريطة إتقان المهارات الكمية مع المراجعة المتباعدة (Skill Mastery DAG & Spaced Repetition)

import { CoinDetail, TechnicalAnalysisResult, DerivativesData } from '../types/crypto';
import { formatAdaptivePrice } from '../lib/brain/decisionEngine';

export interface JaneStreetQuantAudit {
  symbol: string;
  currentPrice: number;
  estimatedWinProbPct: number;      // P(Win) %
  breakevenWinProbPct: number;      // P* = 1 / (1 + netRR) %
  probabilityEdgePct: number;       // P(Win) - P* %
  netRiskRewardRatio: number;       // Net R:R after fees
  grossExpectedValueR: number;      // Before adverse selection penalty
  adverseSelectionPenaltyR: number; // Penalty from toxic flow / chasing / crowding
  netExpectedValueR: number;        // Final E[R] in R-multiples
  adverseSelectionScore: number;    // 0 (clean) to 100 (toxic flow)
  fullKellyPct: number;             // Full Kelly fraction %
  quarterKellyPct: number;          // Conservative 0.25x Kelly %
  passedQuantGate: boolean;         // True if Net E[R] > 0.05 and adverseSelectionScore < 75
  verdictLabelAr: string;
  auditSummaryAr: string;
  warningsAr: string[];
}

export interface SocraticCheckpoint {
  stepNumber: 1 | 2 | 3;
  id: 'edge_source' | 'adverse_selection' | 'falsifiability_kelly';
  titleAr: string;
  conceptEn: string;
  questionAr: string;
  hintAr: string;
  quickTemplatesAr: string[];
  requiredKeywordsAr: string[];
}

export interface SocraticEvaluationResult {
  passed: boolean;
  rigorScore: number; // 0 to 100
  critiqueAr: string;
  followUpQuestionAr: string;
}

export interface QuantSkillNode {
  id: string;
  titleAr: string;
  titleEn: string;
  categoryAr: string;
  prerequisites: string[];
  descriptionAr: string;
  socraticQuestionAr: string;
  optionsAr: string[];
  correctOptionIndex: number;
  firstPrinciplesExplanationAr: string;
}

export interface SkillMasteryRecord {
  nodeId: string;
  masteryPct: number;        // 0 to 100
  repetitions: number;
  intervalDays: number;
  lastReviewedAt: number;
  nextReviewDueAt: number;
}

const SKILL_STORAGE_KEY = 'janestreet_quant_skill_mastery_v1';

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * 1. Jane Street Quantitative EV & Market-Making Microstructure Audit
 */
export function evaluateJaneStreetQuantAudit(params: {
  coin: CoinDetail;
  analysis: TechnicalAnalysisResult;
  derivatives?: DerivativesData | null;
  candidateDirection: 'LONG' | 'SHORT' | null;
  alignedToolsCount: number;
  netRiskRewardRatio: number;
}): JaneStreetQuantAudit {
  const {
    coin,
    analysis,
    derivatives,
    candidateDirection,
    alignedToolsCount,
    netRiskRewardRatio,
  } = params;

  const symbol = coin.symbol.toUpperCase();
  const price = coin.current_price > 0 ? coin.current_price : 1;
  const rr = Math.max(0.2, netRiskRewardRatio);

  // Breakeven Win Rate: P* = 1 / (1 + R:R)
  const breakevenWinProb = 1 / (1 + rr);
  const breakevenWinProbPct = Number((breakevenWinProb * 100).toFixed(1));

  // Estimate empirical/bayesian win probability from tool confluence & momentum
  let baseProb = 0.36 + alignedToolsCount * 0.065; // 2 tools -> 49%, 3 tools -> 55.5%, 4 tools -> 62%
  if (analysis.momentumScore >= 65 && candidateDirection === 'LONG') baseProb += 0.03;
  if (analysis.momentumScore <= 35 && candidateDirection === 'SHORT') baseProb += 0.03;
  if (analysis.isMixedPicture) baseProb -= 0.06;
  if (!candidateDirection) baseProb = Math.min(baseProb, 0.42);

  // Adverse Selection & Microstructure Toxicity Score (0 to 100)
  // High when chasing extreme RSI, overcrowded funding, or low volume turnover
  const rsi = analysis.rsi14 ?? 50;
  const fundingPct = derivatives?.fundingRate !== undefined ? derivatives.fundingRate * 100 : 0.01;
  const turnoverPct = coin.market_cap > 0 ? (coin.total_volume / coin.market_cap) * 100 : 5;

  let adverseScore = 20;
  const warningsAr: string[] = [];

  if (candidateDirection === 'LONG' && rsi > 72) {
    adverseScore += 32;
    warningsAr.push(`خطر اختيار عكسي (Adverse Selection): الشراء عند RSI=${rsi.toFixed(1)} يعني أخذ السيولة من صناع السوق عند ذروة تشبع شرائي.`);
  } else if (candidateDirection === 'SHORT' && rsi < 28) {
    adverseScore += 32;
    warningsAr.push(`خطر اختيار عكسي (Adverse Selection): البيع عند RSI=${rsi.toFixed(1)} يعرضك لارتداد عنيف من تغطية المكشوف.`);
  }

  if (candidateDirection === 'LONG' && fundingPct > 0.045) {
    adverseScore += 25;
    warningsAr.push(`ازدحام التمويل (+${fundingPct.toFixed(4)}%): تدفق الأوامر مزدحم بالمضاربين المتأخرين.`);
  } else if (candidateDirection === 'SHORT' && fundingPct < -0.03) {
    adverseScore += 25;
    warningsAr.push(`تمويل سالب مزدحم (${fundingPct.toFixed(4)}%): خطر مصيدة بيعية (Short Squeeze).`);
  }

  if (turnoverPct < 2.0) {
    adverseScore += 20;
    warningsAr.push(`سيولة سوقية ضحلة (معدل الدوران ${turnoverPct.toFixed(2)}%): تكلفة عبور الفارق السعري مرتفعة.`);
  }

  adverseScore = clamp(Math.round(adverseScore), 10, 95);

  const estimatedWinProb = clamp(baseProb - (adverseScore > 55 ? 0.05 : 0), 0.25, 0.72);
  const estimatedWinProbPct = Number((estimatedWinProb * 100).toFixed(1));
  const probabilityEdgePct = Number((estimatedWinProbPct - breakevenWinProbPct).toFixed(1));

  // Gross EV in R: E_gross[R] = p * RR - (1 - p) * 1.0
  const grossExpectedValueR = Number(
    (estimatedWinProb * rr - (1 - estimatedWinProb) * 1.0).toFixed(2)
  );

  // Adverse selection & execution penalty in R
  const adverseSelectionPenaltyR = Number(((adverseScore / 100) * 0.22).toFixed(2));
  const netExpectedValueR = Number((grossExpectedValueR - adverseSelectionPenaltyR).toFixed(2));

  // Kelly Criterion: f* = p - (1 - p) / RR
  const rawKelly = estimatedWinProb - (1 - estimatedWinProb) / rr;
  const fullKellyPct = Number(clamp(rawKelly * 100, 0, 25).toFixed(2));
  const quarterKellyPct = Number((fullKellyPct * 0.25).toFixed(2));

  const passedQuantGate =
    candidateDirection !== null &&
    netExpectedValueR >= 0.05 &&
    adverseScore < 75 &&
    probabilityEdgePct > 0;

  const verdictLabelAr = passedQuantGate
    ? `قيمة متوقعة موجبة (+${netExpectedValueR}R)`
    : netExpectedValueR <= 0
    ? `قيمة متوقعة سالبة (${netExpectedValueR}R — فيتو كمي)`
    : `اختيار عكسي مرتفع (${adverseScore}/100)`;

  const auditSummaryAr = passedQuantGate
    ? `اجتازت الصفقة فحص Jane Street الكمي: احتمالية الفوز المقدرة (${estimatedWinProbPct}%) تتفوق على عتبة التعادل (${breakevenWinProbPct}%) بهامش +${probabilityEdgePct}%، مما يمنح قيمة متوقعة صافية +${netExpectedValueR}R وحجم كيلي ربعي آمن ${quarterKellyPct}%.`
    : `فشل معيار القيمة المتوقعة الصارم لـ Jane Street: صافي القيمة المتوقعة (${netExpectedValueR}R) أو درجة الاختيار العكسي (${adverseScore}/100) لا يبرران المخاطرة برأس المال عند السعر $${formatAdaptivePrice(price)}.`;

  return {
    symbol,
    currentPrice: price,
    estimatedWinProbPct,
    breakevenWinProbPct,
    probabilityEdgePct,
    netRiskRewardRatio: rr,
    grossExpectedValueR,
    adverseSelectionPenaltyR,
    netExpectedValueR,
    adverseSelectionScore: adverseScore,
    fullKellyPct,
    quarterKellyPct,
    passedQuantGate,
    verdictLabelAr,
    auditSummaryAr,
    warningsAr,
  };
}

/**
 * 2. Socratic Tutor Checkpoints (inspired by janestreet/agent_skills/socratic-tutor)
 * Guides the trader one question at a time without giving away the answer or offering empty praise.
 */
export function getSocraticPreTradePrompts(
  coin: CoinDetail,
  audit: JaneStreetQuantAudit,
  directionAr: string
): SocraticCheckpoint[] {
  const sym = coin.symbol.toUpperCase();
  const priceStr = formatAdaptivePrice(coin.current_price);

  return [
    {
      stepNumber: 1,
      id: 'edge_source',
      titleAr: 'السؤال السقراطي 1: تحديد مصدر الأفضلية الرياضية (Source of Edge)',
      conceptEn: 'Expected Value & Bayesian Edge',
      questionAr: `تحتاج هذه الصفقة (${directionAr} على ${sym} عند $${priceStr}) إلى احتمالية نجاح تزيد عن عتبة التعادل (${audit.breakevenWinProbPct}%) لتحقيق قيمة متوقعة موجبة. من المبادئ الأولى: ما هو الخلل السعري أو الهيكلي المحدد الذي يمنحك أفضلية حقيقية فوق هذه العتبة الآن؟`,
      hintAr: 'فكّر في عدم توازن العرض والطلب (FVG / Order Block)، أو تصفية مراكز مضطرين، وليس مجرد «المؤشر أخضر».',
      quickTemplatesAr: [
        `السعر يرتكز على منطقة عدم توازن مؤسسية مع عائد للمخاطرة 1:${audit.netRiskRewardRatio} يخفض عتبة التعادل إلى ${audit.breakevenWinProbPct}% فقط.`,
        `توافق الزخم الفني مع غياب ازدحام التمويل يمنح أفضلية احتمالية تفوق تكلفة العبور والانزلاق.`,
      ],
      requiredKeywordsAr: ['احتمال', 'تعادل', 'سيولة', 'مخاطرة', 'عائد', 'طلب', 'عرض', 'أفضلية', 'توازن', 'زخم'],
    },
    {
      stepNumber: 2,
      id: 'adverse_selection',
      titleAr: 'السؤال السقراطي 2: فحص الطرف المقابل والاختيار العكسي (Adverse Selection)',
      conceptEn: 'Market Microstructure & Counterparty Analysis',
      questionAr: `في كل صفقة بالسوق يوجد طرف مقابل يأخذ الجانب الآخر من أمرك عند $${priceStr}. من هو الطرف الذي يبيعك/يشتري منك الآن، ولماذا لا تخشى أنك تتعرض لاختيار عكسي (Adverse Selection) أمام متداول أكثر اطلاعاً؟`,
      hintAr: 'في صناعة السوق لدى Jane Street، السؤال الأهم هو: هل الطرف المقابل مضطر لتوفير سيولة أم يمتلك معلومة متفوقة؟',
      quickTemplatesAr: [
        `الطرف المقابل هم متداولون يغلقون مراكز متأخرة أو أوامر وقف قسرية، ودرجة الاختيار العكسي الحالية (${audit.adverseSelectionScore}/100) ضمن النطاق الآمن.`,
        `لا توجد أخبار طارئة أو فجوة تمويل متطرفة تشير إلى تدفق أوامر سام (Toxic Flow) من محافظ مطلعة.`,
      ],
      requiredKeywordsAr: ['طرف', 'سيولة', 'عكسي', 'تمويل', 'وقف', 'مضطر', 'تدفق', 'سوق', 'تصفية', 'أوامر'],
    },
    {
      stepNumber: 3,
      id: 'falsifiability_kelly',
      titleAr: 'السؤال السقراطي 3: قابلية الدحض وحجم رهان كيلي (Falsifiability & Kelly Sizing)',
      conceptEn: 'Popperian Falsifiability & Kelly Criterion',
      questionAr: `الفرضية العلمية والكمية الصحيحة يجب أن تكون قابلة للدحض (Falsifiable). ما هو الحدث السعري أو الهيكلي الدقيق الذي سيقنعك بأن فرضيتك خاطئة تماماً، ولماذا اخترت حجم المخاطرة (معيار ربع كيلي المقترح: ${audit.quarterKellyPct}%)؟`,
      hintAr: 'حدد شرط إبطال موضوعي لا يقبل التأويل العاطفي أو تحريك وقف الخسارة.',
      quickTemplatesAr: [
        `تبطل الفرضية فور إغلاق شمعة دون مستوى وقف الخسارة الهيكلي، وألتزم بحجم ربع كيلي (${audit.quarterKellyPct}%) لتجنب خطر الإفلاس التراكمي.`,
        `إذا تلاشى الزخم وكُسر مستوى الدعم مع توسع حجم البيع أخرج فوراً دون تحريك وقف الخسارة.`,
      ],
      requiredKeywordsAr: ['إبطال', 'وقف', 'كسر', 'إغلاق', 'كيلي', 'مخاطرة', 'حجم', 'خسارة', 'شمعة', 'التزام'],
    },
  ];
}

/**
 * Deterministic Socratic Answer Evaluator (no empty praise, rigorous check)
 */
export function evaluateSocraticAnswerDeterministic(
  checkpoint: SocraticCheckpoint,
  answerText: string,
  audit: JaneStreetQuantAudit
): SocraticEvaluationResult {
  const clean = answerText.trim();
  if (clean.length < 20) {
    return {
      passed: false,
      rigorScore: 25,
      critiqueAr:
        'إجابة مقتضبة جداً. في منهجية المدرب السقراطي لـ Jane Street، لا نقبل العبارات العامة؛ صِغْ آلية واضحة تربط بين الاحتمالات وهيكل السيولة.',
      followUpQuestionAr: checkpoint.questionAr,
    };
  }

  const matchedKeywords = checkpoint.requiredKeywordsAr.filter((kw) => clean.includes(kw));
  const hasNumbers = /\d/.test(clean);
  const rigorScore = clamp(
    45 + matchedKeywords.length * 15 + (hasNumbers ? 15 : 0),
    35,
    98
  );
  const passed = rigorScore >= 60;

  if (!passed) {
    return {
      passed: false,
      rigorScore,
      critiqueAr: `إجابتك تفتقر إلى التحديد الكمي الكافي (درجة الصرامة: ${rigorScore}/100). تجنب التبرير الانطباعي وحدد بوضوح: ${checkpoint.hintAr}`,
      followUpQuestionAr: checkpoint.questionAr,
    };
  }

  return {
    passed: true,
    rigorScore,
    critiqueAr:
      checkpoint.stepNumber === 1
        ? `صياغة منضبطة لمصدر الأفضلية (درجة الصرامة: ${rigorScore}/100). ربطتَ بين عتبة التعادل (${audit.breakevenWinProbPct}%) وهيكل السعر. لننتقل الآن إلى فحص الطرف المقابل.`
        : checkpoint.stepNumber === 2
        ? `تحليل سليم لمخاطر الاختيار العكسي وتدفق الأوامر (درجة الصرامة: ${rigorScore}/100). تذكّر دائماً أن غياب الطرف المضطر يرفع تكلفة التنفيذ. لنختم الآن بشرط الإبطال وحجم الرهان.`
        : `اكتمل الفحص السقراطي الثلاثي بنجاح (درجة الصرامة: ${rigorScore}/100). التزامك بشرط إبطال مسبق وحجم كيلي الجزئي (${audit.quarterKellyPct}%) يحقق معيار الانضباط الكمي.`,
    followUpQuestionAr:
      checkpoint.stepNumber < 3
        ? 'انتقل إلى السؤال السقراطي التالي لإتمام تدقيق ما قبل الصفقة.'
        : 'أطروحة مكتملة الأركان الكمية — يمكنك الآن التنفيذ الورقي أو المراجعة.',
  };
}

/**
 * 3. Jane Street Quantitative Skill Map DAG & Spaced Repetition Nodes
 */
export const QUANT_SKILL_NODES: QuantSkillNode[] = [
  {
    id: 'ev_fundamentals',
    titleAr: '01. القيمة المتوقعة الصافية (Expected Value)',
    titleEn: 'Expected Value (EV) Calculus',
    categoryAr: 'الاحتمالات التأسيسية',
    prerequisites: [],
    descriptionAr: 'حساب القيمة المتوقعة لقرارات التداول غير المؤكدة بعد خصم تكاليف التنفيذ والانزلاق.',
    socraticQuestionAr:
      'إذا كانت صفقة تمنحك ربح +2R عند النجاح وخسارة -1R عند الفشل، وكانت تكلفة العمولات والانزلاق 0.2R في كل صفقة، فما هي أقل نسبة فوز (Breakeven Win Rate) تحتاجها لتكون القيمة المتوقعة الصافية موجبة؟',
    optionsAr: [
      '33.3% لأن العائد ضعف المخاطرة ظاهرياً',
      '40.0% لأن صافي الربح +1.8R وصافي الخسارة -1.2R، وبالتالي 1.2 / (1.8 + 1.2) = 40%',
      '50.0% لأن أي صفقة تتطلب الفوز في نصف المحاولات على الأقل',
    ],
    correctOptionIndex: 1,
    firstPrinciplesExplanationAr:
      'من المبادئ الأولى: E[R] = p × (2 - 0.2) - (1 - p) × (1 + 0.2) = 1.8p - 1.2(1 - p) = 3p - 1.2. لكي تكون E[R] > 0 يجب أن تكون p > 1.2 / 3 = 0.40 أي 40%. إهمال العمولات يجعل المتداول يظن خطأً أن 34% كافية!',
  },
  {
    id: 'bayesian_updating',
    titleAr: '02. التحديث البايزي للاحتمالات (Bayesian Updating)',
    titleEn: 'Bayesian Signal Updating',
    categoryAr: 'الاستدلال الإحصائي',
    prerequisites: ['ev_fundamentals'],
    descriptionAr: 'تحديث الاحتمال المسبق (Prior) تدريجياً عند ورود إشارات جديدة مستقلة بدلاً من الجزم القطعي.',
    socraticQuestionAr:
      'لماذا يفشل المتداول الذي يجمع 5 مؤشرات زخم متشابهة (مثل RSI وStochastic وCCI) ويعتبرها 5 أدلة مستقلة ترفع احتمالية نجاحه إلى 95%؟',
    optionsAr: [
      'لأن المؤشرات الثلاثة مشتقة من نفس متغير السعر (ارتباط عالٍ جداً)، فلا تضيف معلومات بايزية مستقلة جديدة',
      'لأن المؤشرات الفنية لا تعمل إلا على الفريم الأسبوعي',
      'لأن قاعدة بايز تشترط استخدام مؤشر واحد فقط في كل الأوقات',
    ],
    correctOptionIndex: 0,
    firstPrinciplesExplanationAr:
      'في الاستدلال البايزي، تضاعف نسبة الأرجحية (Likelihood Ratio) يتطلب استقلالاً شرطياً بين الأدلة. دمج مؤشرات مترابطة هو حساب مكرر لنفس المعلومة (Double Counting).',
  },
  {
    id: 'adverse_selection',
    titleAr: '03. الاختيار العكسي وتدفق الأوامر السام (Adverse Selection)',
    titleEn: 'Microstructure & Adverse Selection',
    categoryAr: 'صناعة السوق والسيولة',
    prerequisites: ['ev_fundamentals'],
    descriptionAr: 'فهم متى يكون تنفيذ أمرك الفوري ضحية لمتداول يملك معلومات أو موقعاً أفضل في دفتر الأوامر.',
    socraticQuestionAr:
      'عندما تضع أمر شراء معلق (Limit Order) عند مستوى دعم مشهور، متى تكون معرّضاً لأقصى درجات الاختيار العكسي (Adverse Selection)؟',
    optionsAr: [
      'عندما يتنفذ أمرك ببطء شديد في سوق هادئ',
      'عندما يتنفذ أمرك فوراً وبعنف أثناء صدور خبر سلبي كسر الدعم، حيث يتنفذ أمرك فقط في الحالات التي ينهار فيها السعر',
      'عندما يرتد السعر قبل ملامسة أمرك المعلق',
    ],
    correctOptionIndex: 1,
    firstPrinciplesExplanationAr:
      'لغز الأوامر المعلقة في صناعة السوق: إذا ارتد السعر قبل أمرك لن تتنفذ صفقتك (ربح ضائع)، وإذا اخترق السعر أمرك بقوة بسبب تدفق أوامر مطلع فإنك تشتري الأصل اللحظة التي فقد فيها قيمته.',
  },
  {
    id: 'kelly_criterion',
    titleAr: '04. معيار كيلي وتجنب الإفلاس (Kelly & Ruin)',
    titleEn: 'Kelly Criterion & Ergodicity',
    categoryAr: 'إدارة رأس المال الكمية',
    prerequisites: ['ev_fundamentals', 'bayesian_updating'],
    descriptionAr: 'الموازنة بين تعظيم معدل النمو الهندسي وتجنب التراجعات الكارثية عبر كيلي الجزئي.',
    socraticQuestionAr:
      'لماذا يستخدم المتداولون الكميون في الواقع (Quarter-Kelly أو Half-Kelly) بدلاً من معيار كيلي الكامل (Full Kelly) حتى عندما تكون القيمة المتوقعة موجبة؟',
    optionsAr: [
      'لأن احتمالية الفوز الحقيقية في الأسواق المالية مقدّرة وليست معروفة بدقة، والمبالغة في تقدير الأفضلية فوق كيلي الكامل تؤدي لانهيار معدل النمو الهندسي',
      'لأن معيار كيلي الكامل لا يحقق أي أرباح على المدى الطويل',
      'لأن المنصات تمنع المخاطرة بأكثر من 1%',
    ],
    correctOptionIndex: 0,
    firstPrinciplesExplanationAr:
      'منحنى النمو اللوغاريتمي لكيلي غير متماثل: المخاطرة بنصف كيلي تحقق 75% من معدل النمو الأقصى مع خفض التقلبات إلى النصف، بينما تجاوز كيلي الكامل بسبب خطأ بسيط في تقدير الاحتمال يحول معدل النمو الهندسي إلى سالب!',
  },
  {
    id: 'falsifiability_precommit',
    titleAr: '05. قابلية الدحض والالتزام المسبق (Falsifiability)',
    titleEn: 'Thesis Falsification & Pre-Commitment',
    categoryAr: 'الانضباط السلوكي الكمي',
    prerequisites: ['bayesian_updating', 'adverse_selection'],
    descriptionAr: 'تحديد نقطة إبطال الفرضية قبل فتح المركز لمنع انحياز التبرير اللاحق وتحريك وقف الخسارة.',
    socraticQuestionAr:
      'ما الفرق الجوهري بين «وقف الخسارة العشوائي كنسبة مئوية ثابتة» و«نقطة إبطال الفرضية الهيكلية (Structural Invalidation)»؟',
    optionsAr: [
      'لا يوجد فرق بينهما نهائياً',
      'نقطة الإبطال الهيكلية توضع عند السعر الذي تصبح فيه القيمة المتوقعة للأطروحة سالبة رياضياً، وليس مجرد رقم عشوائي',
      'وقف الخسارة الهيكلي يعني عدم وضع أي وقف خسارة على الإطلاق',
    ],
    correctOptionIndex: 1,
    firstPrinciplesExplanationAr:
      'يوضع وقف الخسارة في المكان الذي لو وصل إليه السعر لبطلت الأسباب التي دفعتك للدخول أصلاً، ومنه يتم اشتقاق حجم المركز، وليس العكس.',
  },
];

export function loadSkillMasteryState(): Record<string, SkillMasteryRecord> {
  try {
    const raw = localStorage.getItem(SKILL_STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // ignore storage errors
  }

  const initial: Record<string, SkillMasteryRecord> = {};
  for (const node of QUANT_SKILL_NODES) {
    initial[node.id] = {
      nodeId: node.id,
      masteryPct: 0,
      repetitions: 0,
      intervalDays: 0,
      lastReviewedAt: 0,
      nextReviewDueAt: 0,
    };
  }
  return initial;
}

export function recordSkillDrillResult(
  currentMap: Record<string, SkillMasteryRecord>,
  nodeId: string,
  isCorrect: boolean
): Record<string, SkillMasteryRecord> {
  const existing = currentMap[nodeId] || {
    nodeId,
    masteryPct: 0,
    repetitions: 0,
    intervalDays: 0,
    lastReviewedAt: 0,
    nextReviewDueAt: 0,
  };

  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  let nextReps = isCorrect ? existing.repetitions + 1 : 0;
  let nextIntervalDays = 1;
  if (isCorrect) {
    if (nextReps === 1) nextIntervalDays = 1;
    else if (nextReps === 2) nextIntervalDays = 3;
    else if (nextReps === 3) nextIntervalDays = 7;
    else nextIntervalDays = 14;
  } else {
    nextIntervalDays = 1;
  }

  const nextMastery = isCorrect
    ? clamp(existing.masteryPct === 0 ? 75 : existing.masteryPct + 15, 0, 100)
    : clamp(existing.masteryPct - 25, 15, 100);

  const updated: Record<string, SkillMasteryRecord> = {
    ...currentMap,
    [nodeId]: {
      nodeId,
      masteryPct: nextMastery,
      repetitions: nextReps,
      intervalDays: nextIntervalDays,
      lastReviewedAt: now,
      nextReviewDueAt: now + nextIntervalDays * dayMs,
    },
  };

  try {
    localStorage.setItem(SKILL_STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // ignore
  }

  return updated;
}
