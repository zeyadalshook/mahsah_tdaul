import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Brain,
  HelpCircle,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  ArrowLeft,
  Calculator,
  BookOpen,
  Award,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  CoinDetail,
  TechnicalAnalysisResult,
  FearAndGreedData,
  DerivativesData,
  OHLCV,
} from '../types/crypto';
import {
  getSocraticPreTradePrompts,
  evaluateSocraticAnswerDeterministic,
  QUANT_SKILL_NODES,
  loadSkillMasteryState,
  recordSkillDrillResult,
  SkillMasteryRecord,
} from '../utils/janeStreetSkillsEngine';
import { evaluateUnifiedDecisionPipeline } from '../utils/unifiedDecisionPipeline';
import { formatAdaptivePrice } from '../lib/brain/decisionEngine';

interface JaneStreetSkillsModalProps {
  isOpen: boolean;
  onClose: () => void;
  coin: CoinDetail;
  analysis: TechnicalAnalysisResult;
  klines: OHLCV[];
  fearGreed?: FearAndGreedData | null;
  derivatives?: DerivativesData | null;
}

export const JaneStreetSkillsModal: React.FC<JaneStreetSkillsModalProps> = ({
  isOpen,
  onClose,
  coin,
  analysis,
  klines,
  fearGreed,
  derivatives,
}) => {
  const [activeTab, setActiveTab] = useState<'socratic' | 'ev_audit' | 'skill_map'>('socratic');

  // Socratic Pre-Trade Tutor State (One Question at a Time)
  const [currentStepIdx, setCurrentStepIdx] = useState<number>(0);
  const [userAnswer, setUserAnswer] = useState<string>('');
  const [stepFeedback, setStepFeedback] = useState<{
    passed: boolean;
    rigorScore: number;
    critiqueAr: string;
    aiCritiqueAr?: string;
  } | null>(null);
  const [completedSteps, setCompletedSteps] = useState<number[]>([]);
  const [isAiChecking, setIsAiChecking] = useState<boolean>(false);

  // Skill Map & Spaced Repetition State
  const [masteryMap, setMasteryMap] = useState<Record<string, SkillMasteryRecord>>(() =>
    loadSkillMasteryState()
  );
  const [selectedSkillId, setSelectedSkillId] = useState<string>(QUANT_SKILL_NODES[0].id);
  const [selectedOptionIdx, setSelectedOptionIdx] = useState<number | null>(null);
  const [drillSubmitted, setDrillSubmitted] = useState<boolean>(false);

  // Escape key to close
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Reset Socratic progress when coin changes
  useEffect(() => {
    setCurrentStepIdx(0);
    setUserAnswer('');
    setStepFeedback(null);
    setCompletedSteps([]);
  }, [coin.symbol]);

  const unified = useMemo(() => {
    return evaluateUnifiedDecisionPipeline({
      coin,
      analysis,
      klines,
      fearGreed,
      derivatives,
      killSwitchActive: false,
    });
  }, [coin, analysis, klines, fearGreed, derivatives]);

  const audit = unified.janeStreetAudit;
  const directionLabelAr =
    unified.tradeTicket?.directionAr ||
    (unified.bullishVotes >= unified.bearishVotes ? 'شراء افتراضي (LONG)' : 'بيع افتراضي (SHORT)');

  const socraticPrompts = useMemo(() => {
    return getSocraticPreTradePrompts(coin, audit, directionLabelAr);
  }, [coin, audit, directionLabelAr]);

  if (!isOpen) return null;

  const activePrompt = socraticPrompts[currentStepIdx] || socraticPrompts[0];

  const handleEvaluateSocraticStep = async () => {
    const detResult = evaluateSocraticAnswerDeterministic(activePrompt, userAnswer, audit);
    setStepFeedback({
      passed: detResult.passed,
      rigorScore: detResult.rigorScore,
      critiqueAr: detResult.critiqueAr,
    });

    if (detResult.passed && !completedSteps.includes(activePrompt.stepNumber)) {
      setCompletedSteps((prev) => [...prev, activePrompt.stepNumber]);
    }

    // Optional server-side Socratic refinement via Gemini
    if (userAnswer.trim().length >= 15) {
      setIsAiChecking(true);
      try {
        const res = await fetch('/api/jane-street/socratic-turn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: coin.symbol,
            questionAr: activePrompt.questionAr,
            userAnswerAr: userAnswer,
            netEvR: audit.netExpectedValueR,
            breakevenWinProbPct: audit.breakevenWinProbPct,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.socraticFeedbackAr) {
            setStepFeedback((prev) =>
              prev ? { ...prev, aiCritiqueAr: data.socraticFeedbackAr } : prev
            );
          }
        }
      } catch {
        // deterministic evaluation already shown
      } finally {
        setIsAiChecking(false);
      }
    }
  };

  const handleNextSocraticStep = () => {
    if (currentStepIdx < socraticPrompts.length - 1) {
      setCurrentStepIdx((prev) => prev + 1);
      setUserAnswer('');
      setStepFeedback(null);
    }
  };

  const activeSkillNode =
    QUANT_SKILL_NODES.find((n) => n.id === selectedSkillId) || QUANT_SKILL_NODES[0];

  const handleSubmitSkillDrill = () => {
    if (selectedOptionIdx === null) return;
    const isCorrect = selectedOptionIdx === activeSkillNode.correctOptionIndex;
    setDrillSubmitted(true);
    const updated = recordSkillDrillResult(masteryMap, activeSkillNode.id, isCorrect);
    setMasteryMap(updated);
  };

  const averageMasteryPct = Math.round(
    QUANT_SKILL_NODES.reduce((acc, n) => acc + (masteryMap[n.id]?.masteryPct || 0), 0) /
      QUANT_SKILL_NODES.length
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/85 backdrop-blur-md overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="jane-street-modal-title"
    >
      <div className="relative w-full max-w-5xl bg-[#06120b] border border-emerald-500/35 rounded-2xl shadow-2xl p-5 sm:p-6 text-slate-100 my-auto max-h-[92vh] flex flex-col gap-5 overflow-y-auto">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-800">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-400 mb-1">
              <span>مختبر المبادئ الكمية الأولى</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">janestreet / agent_skills</span>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-400 font-semibold">تداول ورقي محاكى 100%</span>
            </div>
            <h2
              id="jane-street-modal-title"
              className="text-xl sm:text-2xl font-bold text-white flex items-center gap-2.5"
            >
              <Brain className="w-6 h-6 text-emerald-400 shrink-0" />
              <span>مهارات Jane Street الكمية والمدرب السقراطي — {coin.symbol}/USDT</span>
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            title="إغلاق (Esc)"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/70 border border-slate-800 rounded-xl p-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {[
              {
                id: 'socratic',
                label: '1. المدرب السقراطي لما قبل الصفقة (Socratic Tutor)',
                icon: HelpCircle,
              },
              {
                id: 'ev_audit',
                label: '2. تدقيق القيمة المتوقعة والسيولة (Quant EV Audit)',
                icon: Calculator,
              },
              {
                id: 'skill_map',
                label: `3. خريطة إتقان المهارات الكمية (${averageMasteryPct}%)`,
                icon: BookOpen,
              },
            ].map((t) => {
              const Icon = t.icon;
              const isActive = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id as any)}
                  className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'bg-emerald-500 text-slate-950 shadow'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          <div className="text-xs font-mono tabular-nums text-slate-300 px-2">
            <span>صافي E[R]: </span>
            <strong
              className={
                audit.netExpectedValueR > 0 ? 'text-emerald-400' : 'text-rose-400'
              }
            >
              {audit.netExpectedValueR > 0
                ? `+${audit.netExpectedValueR}R`
                : `${audit.netExpectedValueR}R`}
            </strong>
          </div>
        </div>

        {/* TAB 1: SOCRATIC PRE-TRADE TUTOR (ONE QUESTION AT A TIME) */}
        {activeTab === 'socratic' && (
          <div className="space-y-4">
            {/* Progress Stepper */}
            <div className="grid grid-cols-3 gap-2.5">
              {socraticPrompts.map((p, idx) => {
                const isDone = completedSteps.includes(p.stepNumber);
                const isCurrent = idx === currentStepIdx;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setCurrentStepIdx(idx);
                      setStepFeedback(null);
                    }}
                    className={`p-3 rounded-xl border text-right transition-all ${
                      isCurrent
                        ? 'border-emerald-400 bg-emerald-950/30 text-white'
                        : isDone
                        ? 'border-emerald-500/40 bg-slate-900/80 text-emerald-300'
                        : 'border-slate-800 bg-slate-900/40 text-slate-400'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] font-mono">
                      <span>الخطوة 0{p.stepNumber}/03</span>
                      <span>{isDone ? 'مكتمل ✓' : isCurrent ? 'جاري الفحص' : 'بانتظارك'}</span>
                    </div>
                    <div className="text-xs font-bold mt-1 truncate">{p.titleAr}</div>
                  </button>
                );
              })}
            </div>

            {/* Active Socratic Question Card */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <span className="text-[11px] text-emerald-400 font-mono">
                    {activePrompt.conceptEn}
                  </span>
                  <h3 className="text-base font-bold text-white mt-0.5">
                    {activePrompt.titleAr}
                  </h3>
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  عتبة التعادل المطلوبة: {audit.breakevenWinProbPct}% · الاختيار العكسي: {audit.adverseSelectionScore}/100
                </span>
              </div>

              {/* The Single Socratic Question */}
              <div className="p-4 rounded-xl bg-slate-950 border border-emerald-500/30 text-sm text-slate-100 leading-relaxed font-medium">
                {activePrompt.questionAr}
              </div>

              {/* Quick Reasoning Templates */}
              <div className="space-y-1.5">
                <div className="text-xs text-slate-400">
                  نماذج صياغة كمية سريعة (انقر لإدراجها وتعديلها):
                </div>
                <div className="flex flex-wrap gap-2">
                  {activePrompt.quickTemplatesAr.map((tpl, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setUserAnswer(tpl)}
                      className="text-xs text-right px-3 py-2 rounded-lg bg-slate-950/90 border border-slate-800 hover:border-emerald-500/50 text-slate-300 hover:text-white transition-colors"
                    >
                      {tpl}
                    </button>
                  ))}
                </div>
              </div>

              {/* Answer Input */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-300">
                  اكتب أطروحتك الكمية (بدون عبارات انطباعية عامة):
                </label>
                <textarea
                  rows={3}
                  value={userAnswer}
                  onChange={(e) => setUserAnswer(e.target.value)}
                  placeholder={activePrompt.hintAr}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 focus:border-emerald-400 focus:outline-none p-3 text-xs sm:text-sm text-white placeholder:text-slate-500"
                />
              </div>

              <div className="flex items-center justify-between gap-3 flex-wrap">
                <button
                  type="button"
                  onClick={handleEvaluateSocraticStep}
                  disabled={isAiChecking}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs transition-colors"
                >
                  {isAiChecking ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>تحقق من صرامة الأطروحة الآن</span>
                </button>

                {stepFeedback?.passed && currentStepIdx < socraticPrompts.length - 1 && (
                  <button
                    type="button"
                    onClick={handleNextSocraticStep}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 font-bold text-xs transition-colors"
                  >
                    <span>الانتقال للسؤال السقراطي التالي</span>
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Socratic Critique Box */}
              {stepFeedback && (
                <div
                  className={`p-4 rounded-xl border space-y-2 text-xs leading-relaxed ${
                    stepFeedback.passed
                      ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-100'
                      : 'bg-amber-950/35 border-amber-500/40 text-amber-100'
                  }`}
                >
                  <div className="flex items-center justify-between font-bold">
                    <span>
                      {stepFeedback.passed
                        ? 'اجتياز الفحص السقراطي لهذه الخطوة ✓'
                        : 'ملاحظة المدرب السقراطي (مطلوب تحديد أدق):'}
                    </span>
                    <span className="font-mono tabular-nums">
                      درجة الصرامة: {stepFeedback.rigorScore}/100
                    </span>
                  </div>
                  <p>{stepFeedback.critiqueAr}</p>
                  {stepFeedback.aiCritiqueAr && (
                    <div className="pt-2 border-t border-emerald-500/20 text-slate-200">
                      <strong className="text-emerald-300">تعقيب سقراطي إضافي: </strong>
                      {stepFeedback.aiCritiqueAr}
                    </div>
                  )}
                </div>
              )}

              {/* Completion Certificate Banner */}
              {completedSteps.length === 3 && (
                <div className="p-4 rounded-xl bg-gradient-to-r from-emerald-950/60 to-slate-950 border border-emerald-400/50 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Award className="w-6 h-6 text-emerald-400 shrink-0" />
                    <div>
                      <div className="text-sm font-black text-emerald-300">
                        اكتمل الفحص السقراطي الثلاثي بنجاح على {coin.symbol}/USDT
                      </div>
                      <div className="text-xs text-slate-300">
                        تم التحقق من مصدر الأفضلية، غياب الاختيار العكسي القاتل، وقابلية الدحض المسبقة.
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: JANE STREET QUANT EV & MICROSTRUCTURE AUDIT */}
        {activeTab === 'ev_audit' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
              <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800">
                <div className="text-[11px] text-slate-400 font-sans">احتمالية الفوز المقدرة P(Win)</div>
                <div className="text-lg font-black text-white mt-1">
                  {audit.estimatedWinProbPct}%
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5 font-sans">
                  مقابل تعادل {audit.breakevenWinProbPct}%
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800">
                <div className="text-[11px] text-slate-400 font-sans">هامش الأفضلية الاحتمالية</div>
                <div
                  className={`text-lg font-black mt-1 ${
                    audit.probabilityEdgePct > 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {audit.probabilityEdgePct > 0
                    ? `+${audit.probabilityEdgePct}%`
                    : `${audit.probabilityEdgePct}%`}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5 font-sans">P(Win) - P*(Breakeven)</div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800">
                <div className="text-[11px] text-slate-400 font-sans">صافي القيمة المتوقعة Net E[R]</div>
                <div
                  className={`text-lg font-black mt-1 ${
                    audit.netExpectedValueR > 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {audit.netExpectedValueR > 0
                    ? `+${audit.netExpectedValueR}R`
                    : `${audit.netExpectedValueR}R`}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5 font-sans">
                  خصم اختيار عكسي -{audit.adverseSelectionPenaltyR}R
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800">
                <div className="text-[11px] text-slate-400 font-sans">حجم ربع كيلي (0.25x Kelly)</div>
                <div className="text-lg font-black text-emerald-300 mt-1">
                  {audit.quarterKellyPct}%
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5 font-sans">
                  كيلي الكامل: {audit.fullKellyPct}%
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-white text-sm">
                  تقرير تدقيق صناعة السوق والاختيار العكسي (Microstructure & Adverse Selection)
                </span>
                <span
                  className={`font-mono font-bold ${
                    audit.passedQuantGate ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {audit.verdictLabelAr}
                </span>
              </div>
              <p className="text-slate-200 leading-relaxed">{audit.auditSummaryAr}</p>

              {audit.warningsAr.length > 0 && (
                <div className="p-3 rounded-lg bg-amber-950/30 border border-amber-500/30 space-y-1">
                  <div className="font-bold text-amber-300">تنبيهات الاختيار العكسي وتدفق الأوامر:</div>
                  <ul className="list-disc list-inside text-slate-300 space-y-1">
                    {audit.warningsAr.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: QUANT SKILL MASTERY DAG & SPACED REPETITION */}
        {activeTab === 'skill_map' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Skill Nodes List */}
            <div className="lg:col-span-5 space-y-2.5">
              <div className="text-xs font-bold text-slate-300 mb-1">
                شجرة المهارات الكمية (Jane Street Skill DAG):
              </div>
              {QUANT_SKILL_NODES.map((node) => {
                const rec = masteryMap[node.id];
                const mastery = rec?.masteryPct || 0;
                const isSelected = node.id === selectedSkillId;
                const isDue = rec && rec.nextReviewDueAt > 0 && Date.now() >= rec.nextReviewDueAt;

                return (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => {
                      setSelectedSkillId(node.id);
                      setSelectedOptionIdx(null);
                      setDrillSubmitted(false);
                    }}
                    className={`w-full p-3.5 rounded-xl border text-right transition-all flex flex-col gap-1.5 ${
                      isSelected
                        ? 'border-emerald-400 bg-emerald-950/30'
                        : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span>{node.categoryAr}</span>
                      <span className="font-mono tabular-nums font-bold text-emerald-400">
                        إتقان {mastery}% {isDue ? '· مستحق للمراجعة' : ''}
                      </span>
                    </div>
                    <div className="text-xs font-bold text-white">{node.titleAr}</div>
                    <div className="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-300"
                        style={{ width: `${mastery}%` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Active Skill Socratic Drill */}
            <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5 space-y-4 flex flex-col justify-between">
              <div className="space-y-3">
                <div className="border-b border-slate-800 pb-3">
                  <div className="text-xs text-emerald-400 font-mono">{activeSkillNode.titleEn}</div>
                  <h3 className="text-base font-bold text-white mt-0.5">
                    {activeSkillNode.titleAr}
                  </h3>
                  <p className="text-xs text-slate-400 mt-1">{activeSkillNode.descriptionAr}</p>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs sm:text-sm text-slate-100 leading-relaxed font-semibold">
                  {activeSkillNode.socraticQuestionAr}
                </div>

                <div className="space-y-2">
                  {activeSkillNode.optionsAr.map((opt, idx) => {
                    const isPicked = selectedOptionIdx === idx;
                    const isCorrectOpt = idx === activeSkillNode.correctOptionIndex;
                    let optStyle = 'border-slate-800 bg-slate-950/80 text-slate-200 hover:border-slate-600';
                    if (drillSubmitted) {
                      if (isCorrectOpt) {
                        optStyle = 'border-emerald-500 bg-emerald-950/40 text-emerald-200 font-bold';
                      } else if (isPicked) {
                        optStyle = 'border-rose-500 bg-rose-950/40 text-rose-200';
                      }
                    } else if (isPicked) {
                      optStyle = 'border-emerald-400 bg-emerald-950/25 text-white font-semibold';
                    }

                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          if (!drillSubmitted) setSelectedOptionIdx(idx);
                        }}
                        className={`w-full p-3 rounded-xl border text-right text-xs transition-all ${optStyle}`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>

                {!drillSubmitted ? (
                  <button
                    type="button"
                    disabled={selectedOptionIdx === null}
                    onClick={handleSubmitSkillDrill}
                    className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-black text-xs transition-colors"
                  >
                    تأكيد الإجابة وجدولة المراجعة المتباعدة
                  </button>
                ) : (
                  <div className="p-3.5 rounded-xl bg-slate-950 border border-emerald-500/35 text-xs space-y-1.5">
                    <div className="font-bold text-emerald-400 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4" />
                      <span>التفسير من المبادئ الأولى (First Principles):</span>
                    </div>
                    <p className="text-slate-200 leading-relaxed">
                      {activeSkillNode.firstPrinciplesExplanationAr}
                    </p>
                    <div className="text-[11px] text-slate-400 font-mono pt-1">
                      تم تحديث فترة المراجعة المتباعدة القادمة إلى:{' '}
                      {masteryMap[activeSkillNode.id]?.intervalDays || 1} أيام.
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
