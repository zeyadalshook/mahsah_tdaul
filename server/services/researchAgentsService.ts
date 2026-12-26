// Multi-Agent Research Brief Service (TradingAgents / QuantDinger style)
// 3 specialized agents: Technical Structure, Macro/Liquidity/News, and Risk Officer (Objections).
// Provider priority: 1) Local Ollama (127.0.0.1/localhost only, strict SSRF guard)
//                    2) Server-side Gemini API (optional, only if GEMINI_API_KEY configured)
//                    3) Deterministic Rule-Based Brief (100% offline, zero API keys needed)

export interface ResearchBriefInput {
  symbol: string;
  price: number;
  trend?: string;
  rsi14?: number;
  adx14?: number;
  regime?: string;
  regimeLabelAr?: string;
  spotCvdTrend?: number;
  futuresCvdTrend?: number;
  cvdSignal?: string;
  fearGreedValue?: number;
  fearGreedLabel?: string;
  stablecoin7dChangePct?: number;
  netConfluenceScore?: number;
  liveDataCoveragePct?: number;
  maxClusterRiskPct?: number;
  currentClusterRiskPct?: number;
  maxDrawdownPct?: number;
  ollamaModel?: string;
  preferProvider?: 'auto' | 'ollama' | 'gemini' | 'deterministic';
  openBbSummary?: string;
}

export interface AgentBriefCard {
  agentId: 'technical' | 'macro' | 'risk_officer';
  nameAr: string;
  stance: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'VETO';
  confidencePct: number;
  summaryAr: string;
  keyPointsAr: string[];
}

export interface ResearchBriefResult {
  symbol: string;
  providerUsed: 'ollama' | 'gemini' | 'deterministic';
  providerLabelAr: string;
  modelName: string;
  finalVerdict: 'ALLOW_RESEARCH_LONG' | 'WAIT_CONFIRMATION' | 'REJECT_RISK';
  finalVerdictLabelAr: string;
  agents: AgentBriefCard[];
  disclaimerAr: string;
  generatedAt: string;
}

/**
 * Strict SSRF guard for OLLAMA_BASE_URL:
 * Permits ONLY explicit local loopback (http://127.0.0.1 or http://localhost).
 * Rejects external hosts, private LAN IPs, metadata IPs, and embedded credentials.
 */
export function validateOllamaBaseUrl(rawUrl: string | undefined | null): {
  valid: boolean;
  cleanUrl: string | null;
  reason?: string;
} {
  const candidate = (rawUrl || 'http://127.0.0.1:11434').trim();
  try {
    const parsed = new URL(candidate);
    if (parsed.username || parsed.password) {
      return { valid: false, cleanUrl: null, reason: 'ممنوع تضمين بيانات دخول في OLLAMA_BASE_URL' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, cleanUrl: null, reason: 'البروتوكول المسموح http أو https محلياً فقط' };
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host !== '127.0.0.1' && host !== 'localhost') {
      return {
        valid: false,
        cleanUrl: null,
        reason: 'حماية SSRF: يُسمح بالاتصال بـ Ollama على 127.0.0.1 أو localhost فقط.',
      };
    }
    return {
      valid: true,
      cleanUrl: parsed.origin + parsed.pathname.replace(/\/+$/, ''),
    };
  } catch {
    return { valid: false, cleanUrl: null, reason: 'تنسيق رابط OLLAMA_BASE_URL غير صالح' };
  }
}

export function buildDeterministicResearchBrief(input: ResearchBriefInput): ResearchBriefResult {
  const sym = (input.symbol || 'BTC').toUpperCase();
  const price = Number(input.price) || 0;
  const rsi = Number.isFinite(Number(input.rsi14)) ? Number(input.rsi14) : 50;
  const adx = Number.isFinite(Number(input.adx14)) ? Number(input.adx14) : 20;
  const regime = input.regime || 'RANGING_CHOP';
  const spotCvd = Number(input.spotCvdTrend ?? 0);
  const futCvd = Number(input.futuresCvdTrend ?? 0);
  const fg = Number.isFinite(Number(input.fearGreedValue)) ? Number(input.fearGreedValue) : 50;
  const stable7d = Number(input.stablecoin7dChangePct ?? 0);
  const confScore = Number(input.netConfluenceScore ?? 0);
  const liveCov = Number(input.liveDataCoveragePct ?? 0);
  const clusterRisk = Number(input.currentClusterRiskPct ?? 0);
  const maxCluster = Number(input.maxClusterRiskPct ?? 3.0);
  const maxDd = Number(input.maxDrawdownPct ?? 0);

  // Agent 1: Technical & Structure
  let techStance: AgentBriefCard['stance'] = 'NEUTRAL';
  if (regime === 'TRENDING_BULL' && spotCvd >= 0 && rsi < 72) techStance = 'BULLISH';
  else if (regime === 'TRENDING_BEAR' || (futCvd > 0.3 && spotCvd < -0.2)) techStance = 'BEARISH';

  const techCard: AgentBriefCard = {
    agentId: 'technical',
    nameAr: 'وكيل التحليل الفني وهيكل السوق (SMC + Regime + CVD)',
    stance: techStance,
    confidencePct: regime === 'TRENDING_BULL' || regime === 'TRENDING_BEAR' ? 76 : 55,
    summaryAr:
      techStance === 'BULLISH'
        ? `هيكل السوق لعملة ${sym} داعم للاتجاه الصاعد عند $${price} مع زخم مقبول وتدفق فوري إيجابي.`
        : techStance === 'BEARISH'
        ? `ضغط بيعي أو فخ رافعة ظاهر على ${sym}؛ يُفضّل تجنّب الشراء الفوري قبل تأكيد استيعاب العرض.`
        : `حركة ${sym} متذبذبة (${input.regimeLabelAr || regime}) مع ADX = ${adx.toFixed(1)}؛ لا توجد إشارة اختراق نظيفة.`,
    keyPointsAr: [
      `نظام السوق الحالي: ${input.regimeLabelAr || regime} (ADX ${adx.toFixed(1)})`,
      `RSI(14): ${rsi.toFixed(1)} · صافي التوافق: ${confScore >= 0 ? '+' : ''}${confScore.toFixed(1)}`,
      `اتجاه CVD: فوري ${spotCvd.toFixed(2)} مقابل عقود ${futCvd.toFixed(2)}${input.cvdSignal ? ` (${input.cvdSignal})` : ''}`,
    ],
  };

  // Agent 2: Macro, Liquidity & News
  let macroStance: AgentBriefCard['stance'] = 'NEUTRAL';
  if (stable7d > 0.25 && fg >= 25 && fg <= 72) macroStance = 'BULLISH';
  else if (stable7d < -0.35 || fg >= 82) macroStance = 'BEARISH';

  const macroCard: AgentBriefCard = {
    agentId: 'macro',
    nameAr: 'وكيل الماكرو والسيولة والأخبار (OpenBB + Stablecoins + F&G)',
    stance: macroStance,
    confidencePct: input.openBbSummary ? 74 : 62,
    summaryAr:
      macroStance === 'BULLISH'
        ? `توسّع سيولة العملات المستقرة (+${stable7d.toFixed(2)}% أسبوعياً) مع معنويات متوازنة (${fg}/100) يدعم مراكز Spot الانتقائية.`
        : macroStance === 'BEARISH'
        ? `إما تقلّص في سيولة المستقرة (${stable7d.toFixed(2)}%) أو تشبّع طمع (${fg}/100) يستوجب تخفيف التعرّض.`
        : `السيولة ومعنويات السوق محايدة حالياً (${fg}/100) — انتظار محفّز ماكرو أو تدفق سيولة أوضح.`,
    keyPointsAr: [
      `مؤشر الخوف والطمع: ${fg}/100 (${input.fearGreedLabel || 'Neutral'})`,
      `تغيّر معروض العملات المستقرة (7d): ${stable7d >= 0 ? '+' : ''}${stable7d.toFixed(2)}%`,
      input.openBbSummary || 'OpenBB غير متصل محلياً — استُخدمت مصادر الماكرو المجانية الحية.',
    ],
  };

  // Agent 3: Risk Officer (always looks for objections)
  const objections: string[] = [];
  if (regime === 'RANGING_CHOP') objections.push('حجب الدخول بسبب نظام السوق العرضي (RANGING_CHOP).');
  if (regime === 'HIGH_VOL_CRASH') objections.push('تقلب حاد (HIGH_VOL_CRASH) — خفض حجم المخاطرة للنصف إلزامي.');
  if (liveCov > 0 && liveCov < 50) objections.push(`نسبة التغطية الحية منخفضة (${liveCov.toFixed(1)}% < 50%).`);
  if (clusterRisk >= maxCluster) objections.push(`مخاطرة مجموعة الارتباط (${clusterRisk.toFixed(2)}%) وصلت السقف (${maxCluster.toFixed(2)}%).`);
  if (maxDd > 10) objections.push(`أقصى تراجع تاريخي للمحفظة (${maxDd.toFixed(2)}%) يتجاوز 10%.`);
  if (input.cvdSignal === 'LEVERAGE_TRAP') objections.push('رصد فخ رافعة (LEVERAGE_TRAP) في تدفق العقود.');

  const riskVeto =
    regime === 'RANGING_CHOP' ||
    clusterRisk >= maxCluster ||
    (liveCov > 0 && liveCov < 50) ||
    input.cvdSignal === 'LEVERAGE_TRAP';

  const riskCard: AgentBriefCard = {
    agentId: 'risk_officer',
    nameAr: 'وكيل إدارة المخاطر والاعتراض (Risk Officer)',
    stance: riskVeto ? 'VETO' : objections.length > 0 ? 'NEUTRAL' : 'BULLISH',
    confidencePct: riskVeto ? 88 : 70,
    summaryAr: riskVeto
      ? `اعتراض مخاطر (VETO): رُصدت ${objections.length} موانع تحمي رأس المال من دخول غير متماثل.`
      : objections.length > 0
      ? `تحذيرات جزئية (${objections.length}) — يُسمح بالبحث فقط بحجم مخفّض ضمن وضع Spot-Only 1x.`
      : `لا توجد موانع مخاطر حرجة حالياً — الالتزام بتحجيم ATR وسقف الارتباط (${maxCluster.toFixed(1)}%) ووقف الخسارة.`,
    keyPointsAr:
      objections.length > 0
        ? objections
        : [
            'وضع التنفيذ: Spot-Only (رافعة 1x، بدون Short، DRY_RUN=true).',
            `سقف مجموعة الارتباط (>0.80): ${clusterRisk.toFixed(2)}% / ${maxCluster.toFixed(2)}%`,
            `تغطية البيانات الحية: ${liveCov.toFixed(1)}%`,
          ],
  };

  const finalVerdict: ResearchBriefResult['finalVerdict'] = riskVeto
    ? 'REJECT_RISK'
    : techStance === 'BULLISH' && macroStance !== 'BEARISH'
    ? 'ALLOW_RESEARCH_LONG'
    : 'WAIT_CONFIRMATION';

  return {
    symbol: sym,
    providerUsed: 'deterministic',
    providerLabelAr: 'محرّك القواعد الحتمي (يعمل بدون إنترنت أو مفاتيح)',
    modelName: 'rule-based-v5',
    finalVerdict,
    finalVerdictLabelAr:
      finalVerdict === 'REJECT_RISK'
        ? 'رفض/تأجيل بسبب اعتراض إدارة المخاطر (VETO)'
        : finalVerdict === 'ALLOW_RESEARCH_LONG'
        ? 'موافقة بحثية مبدئية (Spot-Only DRY_RUN فقط)'
        : 'انتظار تأكيد إضافي قبل أي قرار ورقي',
    agents: [techCard, macroCard, riskCard],
    disclaimerAr:
      'تقرير بحثي تعليمي آلي (DRY_RUN=true / Spot-Only 1x) — ليس نصيحة مالية ولا ينفّذ أي أمر حقيقي.',
    generatedAt: new Date().toISOString(),
  };
}

export async function generateResearchBrief(
  input: ResearchBriefInput,
  options: {
    env?: NodeJS.ProcessEnv;
    fetchFn?: typeof fetch;
    geminiClient?: { models: { generateContent: (args: any) => Promise<{ text?: string }> } } | null;
  } = {}
): Promise<ResearchBriefResult> {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? fetch;
  const baseDeterministic = buildDeterministicResearchBrief(input);
  const prefer = input.preferProvider ?? 'auto';

  if (prefer === 'deterministic') {
    return baseDeterministic;
  }

  // 1) Try Local Ollama first (100% free, strict localhost SSRF protection)
  if (prefer === 'auto' || prefer === 'ollama') {
    const check = validateOllamaBaseUrl(env.OLLAMA_BASE_URL);
    if (check.valid && check.cleanUrl) {
      const model = (input.ollamaModel || env.OLLAMA_MODEL || 'gemma4:e2b').trim().slice(0, 60);
      const prompt = `أنت فريق من 3 وكلاء أبحاث مالية (فني، ماكرو، مسؤول مخاطر) لعملة ${baseDeterministic.symbol} بسعر $${input.price}.
البيانات: نظام السوق=${input.regimeLabelAr || input.regime}، ADX=${input.adx14}، RSI=${input.rsi14}، CVD فوري=${input.spotCvdTrend}، عقود=${input.futuresCvdTrend}، الخوف والطمع=${input.fearGreedValue}، تغيّر العملات المستقرة 7d=${input.stablecoin7dChangePct}%، التوافق=${input.netConfluenceScore}، تغطية حية=${input.liveDataCoveragePct}%.
قدّم تعليقاً عربياً مركزاً وموضوعياً (3 جمل قصيرة) دون وعود ربح أو نصائح مالية قطعية.`;

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const resp = await fetchFn(`${check.cleanUrl}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            model,
            prompt,
            stream: false,
            options: { temperature: 0.2, num_predict: 220 },
          }),
        });
        clearTimeout(timer);

        if (resp.ok) {
          const data: any = await resp.json().catch(() => null);
          const text = String(data?.response || '').trim();
          if (text.length > 15) {
            return {
              ...baseDeterministic,
              providerUsed: 'ollama',
              providerLabelAr: `Ollama محلي مجاني (${model})`,
              modelName: model,
              agents: baseDeterministic.agents.map((a, idx) =>
                idx === 0 ? { ...a, summaryAr: text.slice(0, 600) } : a
              ),
            };
          }
        }
      } catch {
        // Gracefully fall through to Gemini or deterministic brief
      }
    }
  }

  // 2) Optional server-side Gemini fallback (only if configured)
  if ((prefer === 'auto' || prefer === 'gemini') && options.geminiClient) {
    try {
      const prompt = `لخّص بالعربية في 3 جمل قصيرة وموضوعية قرار فريق الأبحاث لعملة ${baseDeterministic.symbol} عند $${input.price}: الحكم=${baseDeterministic.finalVerdictLabelAr}، نظام السوق=${input.regimeLabelAr || input.regime}، التوافق=${input.netConfluenceScore}، التغطية الحية=${input.liveDataCoveragePct}%. بدون وعود ربح.`;
      const response = await options.geminiClient.models.generateContent({
        model: 'gemini-3.8-flash',
        contents: prompt,
      });
      const text = String(response?.text || '').trim();
      if (text.length > 15) {
        return {
          ...baseDeterministic,
          providerUsed: 'gemini',
          providerLabelAr: 'Gemini API (خادم)',
          modelName: 'gemini-3.8-flash',
          agents: baseDeterministic.agents.map((a, idx) =>
            idx === 0 ? { ...a, summaryAr: text.slice(0, 600) } : a
          ),
        };
      }
    } catch {
      // Fall through to deterministic brief
    }
  }

  return baseDeterministic;
}
