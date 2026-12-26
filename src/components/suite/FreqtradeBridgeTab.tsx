import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Cpu,
  Download,
  Upload,
  RefreshCw,
  Copy,
  Check,
  Terminal,
  TrendingUp,
  AlertTriangle,
} from 'lucide-react';
import { BrainAutopilotSettings } from '../../lib/brain/brainStorage';

interface FreqtradeStatus {
  connected: boolean;
  mode: 'live_api' | 'offline_fallback';
  configuredUrl: string | null;
  dryRun: boolean;
  state: string;
  balanceTotalUsdt: number;
  openTradesCount: number;
  messageAr: string;
  localRunCommand: string;
  checkedAt: string;
}

interface FreqtradeTrade {
  tradeId: number;
  pair: string;
  isOpen: boolean;
  profitAbs: number;
  profitPct: number;
  openDate: string;
  exitReason: string | null;
}

interface BacktestSummary {
  strategyName: string;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePct: number;
  netProfitUsdt: number;
  netProfitPct: number;
  maxDrawdownPct: number;
  profitFactor: number;
  expectancyR: number;
  sharpeRatio: number;
  avgDurationMin: number;
  equityCurve: Array<{ index: number; date: string; equity: number; drawdownPct: number }>;
  comparison: {
    beforeFilters: { trades: number; winRatePct: number; maxDrawdownPct: number; profitFactor: number };
    afterFilters: { trades: number; winRatePct: number; maxDrawdownPct: number; profitFactor: number };
  };
  featureImportance?: Array<{ feature: string; importancePct: number }>;
}

interface FreqtradeBridgeTabProps {
  selectedExchange: string;
  settings: BrainAutopilotSettings;
  favorites: string[];
}

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const FreqtradeBridgeTab: React.FC<FreqtradeBridgeTabProps> = ({
  selectedExchange,
  settings,
  favorites,
}) => {
  const [status, setStatus] = useState<FreqtradeStatus | null>(null);
  const [trades, setTrades] = useState<FreqtradeTrade[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [copiedCmd, setCopiedCmd] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ text: string; ok: boolean } | null>(null);
  const [backtest, setBacktest] = useState<BacktestSummary | null>(null);
  const [exportMode, setExportMode] = useState<'classic' | 'freqai'>('freqai');
  const [freqaiModel, setFreqaiModel] = useState<'LightGBMRegressor' | 'XGBoostRegressor'>('LightGBMRegressor');
  const [liveRetrainHours, setLiveRetrainHours] = useState<number>(12);
  const [minProbThreshold, setMinProbThreshold] = useState<number>(0.62);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadStatusAndTrades = useCallback(async () => {
    setIsLoading(true);
    try {
      const [sRes, tRes] = await Promise.all([
        fetch('/api/freqtrade/status'),
        fetch('/api/freqtrade/trades'),
      ]);
      if (sRes.ok) setStatus(await sRes.json());
      if (tRes.ok) {
        const tJson = await tRes.json();
        setTrades(Array.isArray(tJson?.trades) ? tJson.trades : []);
      }
    } catch {
      // offline graceful fallback
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatusAndTrades();
  }, [loadStatusAndTrades]);

  const handleCopyCommand = async () => {
    if (!status?.localRunCommand) return;
    try {
      await navigator.clipboard.writeText(status.localRunCommand);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2000);
    } catch {}
  };

  const handleExportBundle = async () => {
    setIsExporting(true);
    setFeedback(null);
    try {
      const pairs = Array.from(
        new Set(['BTC/USDT', 'ETH/USDT', 'SOL/USDT', ...favorites.map((s) => `${s.toUpperCase()}/USDT`)])
      ).slice(0, 12);

      const res = await fetch('/api/freqtrade/export-strategy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: exportMode,
          freqaiModel,
          liveRetrainHours,
          minProbThreshold,
          exchange: selectedExchange || 'okx',
          spotOnlyMode: settings.spotOnlyMode,
          minConfluenceLongScore: settings.minConfluenceLongScore,
          trailingStopEnabled: settings.trailingStopEnabled,
          trailingCallbackPct: settings.trailingCallbackPct,
          trailingActivationR: settings.trailingActivationR,
          pairs,
          feePct: 0.1,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.strategyPythonCode) {
        throw new Error(json?.error || 'تعذر توليد ملفات Freqtrade.');
      }

      downloadTextFile(
        json.strategyFileName || 'ConfluenceSpotStrategy.py',
        json.strategyPythonCode,
        'text/x-python;charset=utf-8'
      );
      setTimeout(() => {
        downloadTextFile(
          json.configFileName || 'config_dry_run.json',
          json.configJsonText,
          'application/json;charset=utf-8'
        );
      }, 250);

      setFeedback({
        ok: true,
        text: `تم توليد وتنزيل ${json.strategyFileName} و ${json.configFileName} (وضع dry_run: true وعمولة 0.1% مدمجة).`,
      });
    } catch (err: any) {
      setFeedback({ ok: false, text: err?.message || 'فشل توليد حزمة Freqtrade.' });
    } finally {
      setIsExporting(false);
    }
  };

  const handleBacktestFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        const res = await fetch('/api/freqtrade/backtest-summary', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ report: parsed }),
        });
        const json = await res.json();
        if (!res.ok || !json?.summary) {
          throw new Error(json?.error || 'ملف نتائج Backtest غير صالح.');
        }
        setBacktest(json.summary);
        setFeedback({
          ok: true,
          text: `تم استيراد وحفظ تقرير Backtest للاستراتيجية ${json.summary.strategyName} (${json.summary.totalTrades} صفقة).`,
        });
      } catch (err: any) {
        setFeedback({ ok: false, text: err?.message || 'تعذر قراءة ملف JSON.' });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Build SVG path for equity curve
  const renderEquityCurveSvg = (curve: BacktestSummary['equityCurve']) => {
    if (!curve || curve.length < 2) return null;
    const w = 600;
    const h = 160;
    const pad = 16;
    const vals = curve.map((c) => c.equity);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = Math.max(1, maxV - minV);
    const points = curve
      .map((c, idx) => {
        const x = pad + (idx / Math.max(1, curve.length - 1)) * (w - pad * 2);
        const y = h - pad - ((c.equity - minV) / span) * (h - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const isUp = vals[vals.length - 1] >= vals[0];
    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-40 rounded-lg bg-slate-900/70 border border-slate-800">
        <polyline
          fill="none"
          stroke={isUp ? '#10b981' : '#f43f5e'}
          strokeWidth="2.4"
          points={points}
        />
      </svg>
    );
  };

  return (
    <div className="space-y-4" dir="rtl" data-testid="freqtrade-bridge-tab">
      {/* Header & Live Connection Status */}
      <div className="p-4 rounded-xl bg-slate-950/75 border border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm sm:text-base font-bold text-slate-100 flex items-center gap-2">
              <Cpu className="w-4 h-4 text-sky-400" />
              <span>ربط Freqtrade والباكتست الاحترافي (Python IStrategy + Dry-Run)</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              يتصل بخادم Freqtrade REST API عبر متغيرات بيئة آمنة على الخادم فقط — مع وضع Offline Fallback واضح وتوليد تلقائي لملفات التشغيل.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`px-2.5 py-1 rounded-md border text-xs font-bold ${
                status?.connected
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
              }`}
            >
              {status?.connected ? '🟢 متصل (dry_run)' : '🟡 غير متصل (Offline Fallback)'}
            </span>
            <button
              type="button"
              onClick={loadStatusAndTrades}
              disabled={isLoading}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>فحص الاتصال</span>
            </button>
          </div>
        </div>

        <p className="text-xs text-slate-300">{status?.messageAr}</p>

        {/* One-line Local Run Command */}
        {status?.localRunCommand && (
          <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-900 border border-slate-800">
            <div className="flex items-center gap-2 min-w-0">
              <Terminal className="w-4 h-4 text-emerald-400 shrink-0" />
              <code dir="ltr" className="text-[11px] font-mono text-emerald-300 truncate">
                {status.localRunCommand}
              </code>
            </div>
            <button
              type="button"
              onClick={handleCopyCommand}
              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {copiedCmd ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copiedCmd ? 'تم النسخ' : 'نسخ'}</span>
            </button>
          </div>
        )}

        {/* v4 FreqAI Meta-Labeling Configuration */}
        <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-950 border border-slate-800">
              <button
                type="button"
                onClick={() => setExportMode('classic')}
                className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                  exportMode === 'classic'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Classic Spot
              </button>
              <button
                type="button"
                onClick={() => setExportMode('freqai')}
                className={`px-3 py-1 rounded-md text-xs font-bold cursor-pointer ${
                  exportMode === 'freqai'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                FreqAI Meta-Labeling (ML Filter)
              </button>
            </div>
            <span className="text-[11px] text-slate-400">
              يعمل النموذج كفلتر احتمالية فوق إشارات SMC + Confluence فقط (dry_run: true)
            </span>
          </div>

          {exportMode === 'freqai' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400">خوارزمية التعلم الآلي</span>
                <select
                  value={freqaiModel}
                  onChange={(e) =>
                    setFreqaiModel(e.target.value as 'LightGBMRegressor' | 'XGBoostRegressor')
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                >
                  <option value="LightGBMRegressor">LightGBMRegressor</option>
                  <option value="XGBoostRegressor">XGBoostRegressor</option>
                </select>
              </label>

              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400">إعادة التدريب الدوري (ساعات)</span>
                <input
                  type="number"
                  min={1}
                  max={168}
                  value={liveRetrainHours}
                  onChange={(e) => setLiveRetrainHours(Math.max(1, Number(e.target.value) || 12))}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-slate-100"
                />
              </label>

              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400">
                  عتبة ثقة النموذج ({Math.round(minProbThreshold * 100)}%)
                </span>
                <input
                  type="range"
                  min={0.5}
                  max={0.9}
                  step={0.01}
                  value={minProbThreshold}
                  onChange={(e) => setMinProbThreshold(Number(e.target.value))}
                  className="w-full accent-sky-500 mt-2"
                />
              </label>
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2.5 pt-2">
          <button
            type="button"
            onClick={handleExportBundle}
            disabled={isExporting}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>
              {isExporting
                ? 'جاري التوليد...'
                : exportMode === 'freqai'
                ? `توليد وتنزيل FreqAI (${freqaiModel.replace('Regressor', '')}) + config_freqai.json`
                : 'توليد وتنزيل استراتيجية Freqtrade (.py + config.json)'}
            </span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleBacktestFile}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>استيراد نتائج Backtest من Freqtrade (JSON)</span>
          </button>
        </div>

        {feedback && (
          <div
            className={`p-2.5 rounded-lg border text-xs flex items-center gap-2 ${
              feedback.ok
                ? 'bg-emerald-950/40 border-emerald-500/35 text-emerald-200'
                : 'bg-rose-950/40 border-rose-500/35 text-rose-200'
            }`}
          >
            {!feedback.ok && <AlertTriangle className="w-4 h-4 shrink-0" />}
            <span>{feedback.text}</span>
          </div>
        )}
      </div>

      {/* Imported Backtest Report Panel */}
      {backtest && (
        <div className="p-4 rounded-xl bg-slate-950/75 border border-emerald-500/30 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-emerald-300 flex items-center gap-2">
              <TrendingUp className="w-4 h-4" />
              <span>نتائج الباكتست المستوردة: {backtest.strategyName}</span>
            </h4>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {backtest.totalTrades} صفقة ({backtest.winningTrades} ربح / {backtest.losingTrades} خسارة)
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 font-mono tabular-nums text-xs">
            <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
              <div className="font-sans text-[10px] text-slate-400">صافي الربح</div>
              <div className={`font-black text-sm ${backtest.netProfitUsdt >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {backtest.netProfitUsdt >= 0 ? '+' : ''}${backtest.netProfitUsdt.toFixed(2)}
              </div>
              <div className="text-[10px] text-slate-400">{backtest.netProfitPct.toFixed(2)}%</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
              <div className="font-sans text-[10px] text-slate-400">نسبة الفوز</div>
              <div className="font-black text-sm text-emerald-300">{backtest.winRatePct.toFixed(1)}%</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
              <div className="font-sans text-[10px] text-slate-400">أقصى تراجع (Max DD)</div>
              <div className="font-black text-sm text-rose-400">{backtest.maxDrawdownPct.toFixed(2)}%</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
              <div className="font-sans text-[10px] text-slate-400">Profit Factor</div>
              <div className="font-black text-sm text-sky-300">{backtest.profitFactor.toFixed(2)}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
              <div className="font-sans text-[10px] text-slate-400">Expectancy R</div>
              <div className="font-black text-sm text-amber-300">{backtest.expectancyR.toFixed(2)}R</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
              <div className="font-sans text-[10px] text-slate-400">Sharpe Ratio</div>
              <div className="font-black text-sm text-slate-100">{backtest.sharpeRatio.toFixed(2)}</div>
            </div>
          </div>

          {renderEquityCurveSvg(backtest.equityCurve)}

          {/* Before / After Filters Comparison */}
          <div className="overflow-x-auto border border-slate-800 rounded-lg">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="py-2 px-3 font-semibold">المقارنة</th>
                  <th className="py-2 px-3 font-semibold text-center">الصفقات</th>
                  <th className="py-2 px-3 font-semibold text-center">نسبة الفوز</th>
                  <th className="py-2 px-3 font-semibold text-center">Max Drawdown</th>
                  <th className="py-2 px-3 font-semibold text-left">Profit Factor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                <tr>
                  <td className="py-2 px-3 font-sans text-slate-300">قبل فلاتر التوافق (مرجعي)</td>
                  <td className="py-2 px-3 text-center text-slate-400">{backtest.comparison.beforeFilters.trades}</td>
                  <td className="py-2 px-3 text-center text-slate-400">{backtest.comparison.beforeFilters.winRatePct}%</td>
                  <td className="py-2 px-3 text-center text-rose-400">{backtest.comparison.beforeFilters.maxDrawdownPct}%</td>
                  <td className="py-2 px-3 text-left text-slate-400">{backtest.comparison.beforeFilters.profitFactor}</td>
                </tr>
                <tr className="bg-emerald-950/15">
                  <td className="py-2 px-3 font-sans font-bold text-emerald-300">بعد فلاتر التوافق (Freqtrade)</td>
                  <td className="py-2 px-3 text-center text-emerald-200 font-bold">{backtest.comparison.afterFilters.trades}</td>
                  <td className="py-2 px-3 text-center text-emerald-300 font-bold">{backtest.comparison.afterFilters.winRatePct}%</td>
                  <td className="py-2 px-3 text-center text-emerald-300 font-bold">{backtest.comparison.afterFilters.maxDrawdownPct}%</td>
                  <td className="py-2 px-3 text-left text-emerald-300 font-bold">{backtest.comparison.afterFilters.profitFactor}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* v4 FreqAI Feature Importance Chart (shown when imported JSON contains feature importance) */}
          {backtest.featureImportance && backtest.featureImportance.length > 0 && (
            <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 space-y-2">
              <div className="text-xs font-bold text-sky-300">
                أهمية الميزات في نموذج FreqAI (Feature Importance)
              </div>
              <div className="space-y-1.5">
                {backtest.featureImportance.map((fi) => (
                  <div key={fi.feature} className="flex items-center gap-2 text-[11px] font-mono">
                    <span className="w-40 text-slate-300 truncate text-right" dir="ltr">
                      {fi.feature}
                    </span>
                    <div className="flex-1 h-2 bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-sky-500 rounded-full"
                        style={{ width: `${Math.min(100, Math.max(2, fi.importancePct))}%` }}
                      />
                    </div>
                    <span className="w-12 text-slate-200 tabular-nums text-left">
                      {fi.importancePct.toFixed(1)}%
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Live Freqtrade Trades Table (when connected) */}
      {trades.length > 0 && (
        <div className="p-4 rounded-xl bg-slate-950/75 border border-slate-800 space-y-2">
          <div className="text-xs font-bold text-slate-200">
            سجل صفقات Freqtrade ({trades.length})
          </div>
          <div className="overflow-x-auto max-h-60">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="py-1.5 px-2.5">الزوج</th>
                  <th className="py-1.5 px-2.5 text-center">الحالة</th>
                  <th className="py-1.5 px-2.5 text-center">الربح $</th>
                  <th className="py-1.5 px-2.5 text-left">السبب</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                {trades.slice(0, 20).map((t) => (
                  <tr key={t.tradeId}>
                    <td className="py-1.5 px-2.5 text-slate-200">{t.pair}</td>
                    <td className="py-1.5 px-2.5 text-center font-sans text-slate-400">
                      {t.isOpen ? 'مفتوحة' : 'مغلقة'}
                    </td>
                    <td
                      className={`py-1.5 px-2.5 text-center font-bold ${
                        t.profitAbs >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {t.profitAbs >= 0 ? '+' : ''}
                      {t.profitAbs.toFixed(2)}$
                    </td>
                    <td className="py-1.5 px-2.5 text-left font-sans text-slate-400">
                      {t.exitReason || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
