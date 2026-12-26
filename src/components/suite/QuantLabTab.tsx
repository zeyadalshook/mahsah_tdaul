import React, { useState, useEffect, useCallback } from 'react';
import {
  FlaskConical,
  Download,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  Globe2,
  Bot,
  FileCode2,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import type { AutoTraderState } from '../../lib/brain/autoTrader';
import type {
  OpenBbMacroResult,
  QuantStatsMetrics,
  RiskParityPortfolioResult,
  QuantExporterBundle,
} from '../../../server/services/quantEcosystemService';
import type { ResearchBriefResult } from '../../../server/services/researchAgentsService';

interface QuantLabTabProps {
  currentSymbol: string;
  currentPrice: number;
  favorites: string[];
  selectedExchange?: string;
  traderState: AutoTraderState;
  confluenceScore?: number;
  liveDataCoveragePct?: number;
  regime?: string;
  regimeLabelAr?: string;
}

const EXPORTERS: Array<{
  tool: QuantExporterBundle['tool'];
  label: string;
  subtitle: string;
}> = [
  { tool: 'quantstats', label: 'QuantStats (Python)', subtitle: 'تقرير HTML + CSV' },
  { tool: 'riskfolio', label: 'Riskfolio-Lib (HRP/CVaR)', subtitle: 'تحسين المحفظة Spot' },
  { tool: 'qlib', label: 'Microsoft Qlib', subtitle: 'عوامل ألفا LightGBM' },
  { tool: 'lean', label: 'QuantConnect LEAN', subtitle: 'استراتيجية Spot CLI' },
  { tool: 'hftbacktest', label: 'HftBacktest (L2)', subtitle: 'محاكاة دفتر الأوامر' },
  { tool: 'barter_rs', label: 'Barter-rs (Rust)', subtitle: 'إعداد باكتست متوازٍ' },
];

function downloadTextFile(fileName: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

export const QuantLabTab: React.FC<QuantLabTabProps> = ({
  currentSymbol,
  currentPrice,
  favorites,
  selectedExchange = 'binance',
  traderState,
  confluenceScore = 0,
  liveDataCoveragePct = 0,
  regime = 'RANGING_CHOP',
  regimeLabelAr,
}) => {
  const [openBb, setOpenBb] = useState<OpenBbMacroResult | null>(null);
  const [loadingOpenBb, setLoadingOpenBb] = useState(false);

  const [analytics, setAnalytics] = useState<{
    returnsSource: string;
    quantStats: QuantStatsMetrics;
    riskParity: RiskParityPortfolioResult;
  } | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);

  const [selectedBundle, setSelectedBundle] = useState<QuantExporterBundle | null>(null);
  const [loadingExportTool, setLoadingExportTool] = useState<string | null>(null);

  const [ollamaModel, setOllamaModel] = useState('gemma4:e2b');
  const [preferProvider, setPreferProvider] = useState<'auto' | 'ollama' | 'deterministic'>('auto');
  const [brief, setBrief] = useState<ResearchBriefResult | null>(null);
  const [loadingBrief, setLoadingBrief] = useState(false);

  const loadOpenBb = useCallback(async () => {
    setLoadingOpenBb(true);
    try {
      const res = await fetch('/api/quant/openbb-macro');
      if (res.ok) setOpenBb(await res.json());
    } catch {
      // handled gracefully
    } finally {
      setLoadingOpenBb(false);
    }
  }, []);

  const loadAnalytics = useCallback(async () => {
    setLoadingAnalytics(true);
    try {
      const tradeReturns = traderState.closedPositions
        .map((p) =>
          p.entryPrice > 0 && p.initialQuantity > 0
            ? (p.realizedPnlUsdt / (p.entryPrice * p.initialQuantity)) * 100
            : 0
        )
        .filter((x) => Number.isFinite(x));
      const syms = Array.from(new Set([currentSymbol, ...(favorites || []), 'BTC', 'ETH', 'SOL', 'BNB'])).slice(0, 6);
      const res = await fetch('/api/quant/analytics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnsPct: tradeReturns, symbols: syms }),
      });
      if (res.ok) setAnalytics(await res.json());
    } catch {
      // ignore
    } finally {
      setLoadingAnalytics(false);
    }
  }, [traderState.closedPositions, currentSymbol, favorites]);

  useEffect(() => {
    loadOpenBb();
    loadAnalytics();
  }, [loadOpenBb, loadAnalytics]);

  const handleExport = async (tool: QuantExporterBundle['tool']) => {
    setLoadingExportTool(tool);
    try {
      const tradeReturns = traderState.closedPositions
        .map((p) =>
          p.entryPrice > 0 && p.initialQuantity > 0
            ? (p.realizedPnlUsdt / (p.entryPrice * p.initialQuantity)) * 100
            : 0
        )
        .filter((x) => Number.isFinite(x));
      const syms = Array.from(new Set([currentSymbol, ...(favorites || []), 'BTC', 'ETH', 'SOL', 'BNB'])).slice(0, 6);
      const res = await fetch('/api/quant/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool,
          symbol: currentSymbol,
          symbols: syms,
          exchange: selectedExchange,
          returnsPct: tradeReturns,
        }),
      });
      if (res.ok) {
        const bundle: QuantExporterBundle = await res.json();
        setSelectedBundle(bundle);
      }
    } finally {
      setLoadingExportTool(null);
    }
  };

  const handleRunBrief = async () => {
    setLoadingBrief(true);
    try {
      const openBbSummary = openBb?.connected
        ? `OpenBB حي: فائدة=${openBb.indicators.fedFundsRatePct ?? '-'}% · CPI=${openBb.indicators.cpiYoyPct ?? '-'}% · DXY=${openBb.indicators.dxyIndex ?? '-'}`
        : undefined;
      const res = await fetch('/api/agents/research-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: currentSymbol,
          price: currentPrice,
          regime,
          regimeLabelAr,
          netConfluenceScore: confluenceScore,
          liveDataCoveragePct,
          ollamaModel,
          preferProvider,
          openBbSummary,
        }),
      });
      if (res.ok) setBrief(await res.json());
    } finally {
      setLoadingBrief(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="quant-lab-tab">
      {/* Header */}
      <div className="p-4 rounded-xl bg-slate-950/90 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">
            <FlaskConical className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">
              مختبر المكتبات الكمية (Quant Lab — Spot-Only 1x / DRY_RUN=true)
            </h3>
            <p className="text-[11px] text-slate-400">
              جسر OpenBB + حسابات QuantStats وCVaR وRisk Parity + مصدّرات Qlib / LEAN / HftBacktest / Barter-rs + وكلاء أبحاث مع Ollama المحلي.
            </p>
          </div>
        </div>
        <span className="px-2.5 py-1 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold">
          🔒 محاكاة آمنة DRY_RUN=true
        </span>
      </div>

      {/* 1) OpenBB Macro Bridge */}
      <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3" data-testid="openbb-macro-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
            <Globe2 className="w-4 h-4 text-sky-400" />
            <span>OpenBB — بيانات الماكرو والأخبار (REST محمي من SSRF)</span>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`px-2 py-0.5 rounded border text-[10px] font-bold ${
                openBb?.connected
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
              }`}
            >
              {openBb?.connected ? '🟢 live_openbb' : '🟡 offline_fallback'}
            </span>
            <button
              type="button"
              onClick={loadOpenBb}
              disabled={loadingOpenBb}
              className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] border border-slate-700 cursor-pointer flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${loadingOpenBb ? 'animate-spin' : ''}`} />
              <span>فحص</span>
            </button>
          </div>
        </div>
        <p className="text-[11px] text-slate-300">{openBb?.messageAr || 'جارٍ فحص حالة OpenBB...'}</p>
        {openBb?.connected ? (
          <div className="grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
            <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
              <div className="font-sans text-[10px] text-slate-400">Fed Funds</div>
              <div className="text-sky-300 font-bold">{openBb.indicators.fedFundsRatePct ?? '-'}%</div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
              <div className="font-sans text-[10px] text-slate-400">US CPI YoY</div>
              <div className="text-amber-300 font-bold">{openBb.indicators.cpiYoyPct ?? '-'}%</div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
              <div className="font-sans text-[10px] text-slate-400">DXY Index</div>
              <div className="text-emerald-300 font-bold">{openBb.indicators.dxyIndex ?? '-'}</div>
            </div>
          </div>
        ) : (
          openBb?.localRunGuide && (
            <pre className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-[10px] text-slate-300 font-mono overflow-x-auto" dir="ltr">
              {openBb.localRunGuide.join('\n')}
            </pre>
          )
        )}
      </div>

      {/* 2) QuantStats + CVaR + Risk Parity */}
      <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3" data-testid="quantstats-riskparity-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>QuantStats + Riskfolio-Lib (مدمج TypeScript)</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleExport('quantstats')}
              className="px-2.5 py-1 rounded-md bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-200 text-[11px] font-bold cursor-pointer flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              <span>تصدير QuantStats + CSV</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('riskfolio')}
              className="px-2.5 py-1 rounded-md bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 text-sky-200 text-[11px] font-bold cursor-pointer flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              <span>تصدير Riskfolio HRP</span>
            </button>
          </div>
        </div>

        {loadingAnalytics ? (
          <div className="text-xs text-slate-400">جارٍ حساب مقاييس المخاطر والعائد...</div>
        ) : analytics ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-8 gap-2 font-mono tabular-nums text-[11px]">
              {[
                ['Sharpe', analytics.quantStats.sharpeRatio],
                ['Sortino', analytics.quantStats.sortinoRatio],
                ['Calmar', analytics.quantStats.calmarRatio],
                ['Omega', analytics.quantStats.omegaRatio],
                ['Tail Ratio', analytics.quantStats.tailRatio],
                ['Max DD', `-${analytics.quantStats.maxDrawdownPct}%`],
                ['VaR 95%', `${analytics.quantStats.var95Pct}%`],
                ['CVaR 95%', `${analytics.quantStats.cvar95Pct}%`],
              ].map(([lbl, val]) => (
                <div key={String(lbl)} className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                  <div className="font-sans text-[10px] text-slate-400">{lbl}</div>
                  <div className="text-slate-100 font-bold mt-0.5">{val}</div>
                </div>
              ))}
            </div>
            <div className="text-[10px] text-slate-400">
              المصدر: {analytics.returnsSource === 'trades' ? 'صفقاتك الورقية المغلقة' : `عوائد ${currentSymbol} اليومية (احتياطي حتى إغلاق 3 صفقات)`} · مدة التعافي القصوى: {analytics.quantStats.recoveryBars} فترة.
            </div>
            {analytics.riskParity.allocations.length > 0 && (
              <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                <div className="text-[11px] font-bold text-slate-200">توزيع أوزان المحفظة (Inverse-Volatility Risk Parity):</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px]">
                  {analytics.riskParity.allocations.map((a) => (
                    <div key={a.symbol} className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="flex justify-between">
                        <span className="font-bold text-white">{a.symbol}</span>
                        <span className="text-emerald-300 font-bold">{a.weightPct}%</span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-800 rounded mt-1 overflow-hidden">
                        <div className="h-full bg-indigo-500" style={{ width: `${Math.min(100, a.weightPct)}%` }} />
                      </div>
                      <div className="text-[10px] text-slate-400 mt-1">تقلب يومي: {a.volatilityPct}%</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>

      {/* 3) Quant Exporters (Qlib, LEAN, HftBacktest, Barter-rs) */}
      <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
          <FileCode2 className="w-4 h-4 text-purple-400" />
          <span>مصدّرات القوالب الاحترافية للتشغيل المحلي</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2">
          {EXPORTERS.map((exp) => (
            <button
              key={exp.tool}
              type="button"
              onClick={() => handleExport(exp.tool)}
              disabled={loadingExportTool === exp.tool}
              className={`p-2.5 rounded-lg border text-right transition-colors cursor-pointer ${
                selectedBundle?.tool === exp.tool
                  ? 'bg-indigo-500/20 border-indigo-500/60 text-white'
                  : 'bg-slate-900 border-slate-800 hover:border-slate-700 text-slate-200'
              }`}
            >
              <div className="text-[11px] font-bold">{exp.label}</div>
              <div className="text-[10px] text-slate-400 mt-0.5">{exp.subtitle}</div>
            </button>
          ))}
        </div>

        {selectedBundle && (
          <div className="p-3 rounded-lg bg-slate-900 border border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-indigo-300">{selectedBundle.titleAr}</span>
              <div className="flex flex-wrap gap-1.5">
                {selectedBundle.files.map((f) => (
                  <button
                    key={f.fileName}
                    type="button"
                    onClick={() => downloadTextFile(f.fileName, f.content)}
                    className="px-2.5 py-1 rounded bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-200 text-[10px] font-bold cursor-pointer flex items-center gap-1"
                  >
                    <Download className="w-3 h-3" />
                    <span>{f.fileName}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="text-[10px] font-mono text-amber-300 bg-slate-950 px-2.5 py-1.5 rounded border border-slate-800" dir="ltr">
              $ {selectedBundle.runCommand}
            </div>
            <pre className="p-2.5 rounded bg-slate-950 border border-slate-800 text-[10px] font-mono text-slate-300 max-h-48 overflow-auto" dir="ltr">
              {selectedBundle.files[0]?.content}
            </pre>
          </div>
        )}
      </div>

      {/* 4) Multi-Agent Research Brief (Ollama / Gemini / Deterministic) */}
      <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3" data-testid="research-agents-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
            <Bot className="w-4 h-4 text-amber-400" />
            <span>وكلاء الأبحاث المالية (فني · ماكرو · مسؤول المخاطر) مع دعم Ollama المحلي</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={preferProvider}
              onChange={(e) => setPreferProvider(e.target.value as any)}
              className="px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[11px] text-slate-200"
            >
              <option value="auto">تلقائي (Ollama ← Gemini ← قواعد)</option>
              <option value="ollama">Ollama محلي فقط</option>
              <option value="deterministic">قواعد حتمية (بدون LLM)</option>
            </select>
            <input
              type="text"
              value={ollamaModel}
              onChange={(e) => setOllamaModel(e.target.value)}
              placeholder="gemma4:e2b"
              dir="ltr"
              className="w-28 px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[11px] text-slate-200 font-mono"
            />
            <button
              type="button"
              onClick={handleRunBrief}
              disabled={loadingBrief}
              className="px-3 py-1 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold cursor-pointer"
            >
              {loadingBrief ? 'جارٍ التحليل...' : 'تشغيل فريق الأبحاث'}
            </button>
          </div>
        </div>

        {brief && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-xs">
              <div className="flex items-center gap-2">
                {brief.finalVerdict === 'REJECT_RISK' ? (
                  <ShieldAlert className="w-4 h-4 text-rose-400" />
                ) : brief.finalVerdict === 'ALLOW_RESEARCH_LONG' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                )}
                <span className="font-bold text-white">{brief.finalVerdictLabelAr}</span>
              </div>
              <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-mono text-sky-300">
                {brief.providerLabelAr}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {brief.agents.map((ag) => (
                <div key={ag.agentId} className="p-3 rounded-lg bg-slate-900/80 border border-slate-800 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-100 text-[11px]">{ag.nameAr}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold font-mono ${
                        ag.stance === 'BULLISH'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : ag.stance === 'VETO' || ag.stance === 'BEARISH'
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'bg-amber-500/20 text-amber-300'
                      }`}
                    >
                      {ag.stance}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">{ag.summaryAr}</p>
                  <ul className="space-y-0.5 text-[10px] text-slate-400 list-disc pr-4">
                    {ag.keyPointsAr.map((pt, i) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <p className="text-[10px] text-slate-500">{brief.disclaimerAr}</p>
          </div>
        )}
      </div>
    </div>
  );
};
