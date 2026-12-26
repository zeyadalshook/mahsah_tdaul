import React, { useState, useEffect, useCallback } from 'react';
import {
  RefreshCw,
  TrendingUp,
  Layers,
  AlertTriangle,
  ShieldCheck,
  Target,
} from 'lucide-react';
import { SpotRadarCoinReport, SpotRadarPhase } from '../../utils/spotInstitutionalRadar';

interface SpotRadarApiResponse {
  mode: string;
  timeframe: string;
  derivativesWarningFilter: {
    fundingRatePct: number | null;
    elrZScore: number | null;
    noteAr: string;
  };
  summary: {
    institutionalBuyingCount: number;
    accumulationStartCount: number;
    overboughtDistributionCount: number;
  };
  reports: SpotRadarCoinReport[];
  updatedAt: string;
}

interface SpotInstitutionalRadarTabProps {
  favorites: string[];
  onSelectSymbol: (sym: string) => void;
}

function fmtPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '—';
  if (p >= 1000) return `$${p.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (p >= 1) return `$${p.toFixed(3)}`;
  return `$${p.toFixed(5)}`;
}

const PHASE_BADGE: Record<SpotRadarPhase, { label: string; cls: string }> = {
  INSTITUTIONAL_BUYING: {
    label: 'شراء مؤسسي جاري',
    cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
  ACCUMULATION_START: {
    label: 'بداية تجميع',
    cls: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  },
  OVERBOUGHT_DISTRIBUTION: {
    label: 'ذروة شراء وقريبة من التوزيع',
    cls: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  },
};

export const SpotInstitutionalRadarTab: React.FC<SpotInstitutionalRadarTabProps> = ({
  favorites,
  onSelectSymbol,
}) => {
  const [data, setData] = useState<SpotRadarApiResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [phaseFilter, setPhaseFilter] = useState<'ALL' | SpotRadarPhase>('ALL');

  const fetchRadar = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const syms = Array.from(
        new Set(['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'AVAX', 'LINK', 'SUI', ...favorites.slice(0, 4)])
      ).slice(0, 10);
      const res = await fetch(`/api/spot-radar?symbols=${encodeURIComponent(syms.join(','))}`);
      if (!res.ok) throw new Error('تعذر جلب بيانات رادار السمارت موني الفوري.');
      const json: SpotRadarApiResponse = await res.json();
      setData(json);
    } catch (err: any) {
      setErrorMsg(err?.message || 'حدث خطأ أثناء الاتصال برادار السبوت.');
    } finally {
      setIsLoading(false);
    }
  }, [favorites]);

  useEffect(() => {
    fetchRadar();
  }, [fetchRadar]);

  const filteredReports = (data?.reports || []).filter((r) =>
    phaseFilter === 'ALL' ? true : r.phase === phaseFilter
  );

  return (
    <div className="space-y-4" dir="rtl" data-testid="spot-institutional-radar">
      {/* Header + Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
        <div>
          <h3 className="text-sm sm:text-base font-bold text-slate-100 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>رادار السمارت موني الفوري (Spot Institutional Radar)</span>
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            أزواج سبوت حقيقية (Binance Spot / OKX Spot) · تحليل SMC BOS/CHoCH · Volume Profile (VAL/POC/VAH) · SMT مقابل BTC Spot · سحب السيولة SSL/BSL
          </p>
        </div>

        <button
          type="button"
          onClick={fetchRadar}
          disabled={isLoading}
          className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          <span>{isLoading ? 'جاري الفحص...' : 'تحديث رادار السبوت'}</span>
        </button>
      </div>

      {/* Derivatives Warning Filter Hint */}
      {data?.derivativesWarningFilter && (
        <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-slate-300">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{data.derivativesWarningFilter.noteAr}</span>
          </div>
          <div className="font-mono tabular-nums text-[11px] text-slate-400 flex items-center gap-3">
            <span>
              تمويل السوق:{' '}
              <strong
                className={
                  (data.derivativesWarningFilter.fundingRatePct ?? 0) >= 0.025
                    ? 'text-rose-400'
                    : 'text-emerald-400'
                }
              >
                {data.derivativesWarningFilter.fundingRatePct !== null
                  ? `${data.derivativesWarningFilter.fundingRatePct.toFixed(4)}%`
                  : 'غير متاح'}
              </strong>
            </span>
            <span>
              ELR Z:{' '}
              <strong className="text-slate-200">
                {data.derivativesWarningFilter.elrZScore !== null
                  ? data.derivativesWarningFilter.elrZScore.toFixed(2)
                  : 'غير متاح'}
              </strong>
            </span>
          </div>
        </div>
      )}

      {/* Phase Summary & Quick Filters */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          onClick={() => setPhaseFilter('ALL')}
          className={`px-3 py-1.5 rounded-lg border font-bold cursor-pointer whitespace-nowrap ${
            phaseFilter === 'ALL'
              ? 'bg-slate-100 text-slate-950 border-slate-100'
              : 'bg-slate-900 text-slate-300 border-slate-800 hover:bg-slate-800'
          }`}
        >
          الكل ({data?.reports.length || 0})
        </button>
        <button
          type="button"
          onClick={() => setPhaseFilter('INSTITUTIONAL_BUYING')}
          className={`px-3 py-1.5 rounded-lg border font-bold cursor-pointer whitespace-nowrap ${
            phaseFilter === 'INSTITUTIONAL_BUYING'
              ? 'bg-emerald-600 text-white border-emerald-500'
              : 'bg-slate-900 text-emerald-300 border-emerald-500/30 hover:bg-emerald-950/30'
          }`}
        >
          شراء مؤسسي جاري ({data?.summary.institutionalBuyingCount || 0})
        </button>
        <button
          type="button"
          onClick={() => setPhaseFilter('ACCUMULATION_START')}
          className={`px-3 py-1.5 rounded-lg border font-bold cursor-pointer whitespace-nowrap ${
            phaseFilter === 'ACCUMULATION_START'
              ? 'bg-sky-600 text-white border-sky-500'
              : 'bg-slate-900 text-sky-300 border-sky-500/30 hover:bg-sky-950/30'
          }`}
        >
          بداية تجميع ({data?.summary.accumulationStartCount || 0})
        </button>
        <button
          type="button"
          onClick={() => setPhaseFilter('OVERBOUGHT_DISTRIBUTION')}
          className={`px-3 py-1.5 rounded-lg border font-bold cursor-pointer whitespace-nowrap ${
            phaseFilter === 'OVERBOUGHT_DISTRIBUTION'
              ? 'bg-rose-600 text-white border-rose-500'
              : 'bg-slate-900 text-rose-300 border-rose-500/30 hover:bg-rose-950/30'
          }`}
        >
          ذروة شراء وقريبة من التوزيع ({data?.summary.overboughtDistributionCount || 0})
        </button>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Results Grid */}
      {isLoading && !data ? (
        <div className="p-8 text-center text-xs text-slate-400">
          جاري فحص أزواج السبوت الحية عبر Binance Spot / OKX Spot...
        </div>
      ) : filteredReports.length === 0 ? (
        <div className="p-8 text-center text-xs text-slate-400 border border-slate-800 rounded-xl bg-slate-950/50">
          لا توجد عملات تطابق هذا الفلتر حالياً.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          {filteredReports.map((coin) => {
            const badge = PHASE_BADGE[coin.phase];
            return (
              <div
                key={coin.symbol}
                className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 hover:border-slate-700 transition-colors space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => onSelectSymbol(coin.symbol)}
                        className="text-sm font-black text-white hover:text-emerald-400 transition-colors cursor-pointer"
                      >
                        {coin.pair}
                      </button>
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        {coin.exchangeSource}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 flex items-center gap-2 flex-wrap">
                      <span>{coin.smcStructure}</span>
                      <span>·</span>
                      <span>{coin.smtDivergence.labelAr}</span>
                    </div>
                  </div>

                  <div className="text-left font-mono tabular-nums shrink-0">
                    <div className="text-sm font-black text-slate-100">
                      {fmtPrice(coin.currentPrice)}
                    </div>
                    <div
                      className={`text-[11px] font-bold ${
                        coin.change24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {coin.change24hPct >= 0 ? '+' : ''}
                      {coin.change24hPct.toFixed(2)}% · درجة {coin.score}
                    </div>
                  </div>
                </div>

                {/* Volume Profile Row */}
                <div className="grid grid-cols-3 gap-2 p-2.5 rounded-lg bg-slate-900/70 border border-slate-800/80 text-[11px] font-mono tabular-nums">
                  <div>
                    <div className="text-slate-400 font-sans text-[10px] flex items-center gap-1">
                      <Layers className="w-3 h-3 text-sky-400" />
                      VAL (منطقة قيمة سفلية)
                    </div>
                    <div className="text-sky-300 font-bold">{fmtPrice(coin.volumeProfile.val)}</div>
                  </div>
                  <div>
                    <div className="text-slate-400 font-sans text-[10px]">POC (تركز الحجم)</div>
                    <div className="text-amber-300 font-bold">{fmtPrice(coin.volumeProfile.poc)}</div>
                  </div>
                  <div>
                    <div className="text-slate-400 font-sans text-[10px]">VAH (منطقة قيمة علوية)</div>
                    <div className="text-rose-300 font-bold">{fmtPrice(coin.volumeProfile.vah)}</div>
                  </div>
                </div>

                {/* Spot Plan: Entry Zone / SL / TP1 / TP2 / R:R */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums">
                  <div className="p-2 rounded-lg bg-slate-900/60 border border-slate-800">
                    <div className="font-sans text-[10px] text-slate-400 flex items-center gap-1">
                      <Target className="w-3 h-3 text-emerald-400" />
                      دخول سبوت
                    </div>
                    <div className="text-emerald-300 font-bold truncate">
                      {fmtPrice(coin.entryZoneLow)}–{fmtPrice(coin.entryZoneHigh)}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900/60 border border-slate-800">
                    <div className="font-sans text-[10px] text-slate-400">وقف الخسارة SL</div>
                    <div className="text-rose-300 font-bold">{fmtPrice(coin.stopLossPrice)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900/60 border border-slate-800">
                    <div className="font-sans text-[10px] text-slate-400">الأهداف TP1 / TP2</div>
                    <div className="text-sky-300 font-bold truncate">
                      {fmtPrice(coin.tp1Price)} / {fmtPrice(coin.tp2Price)}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900/60 border border-slate-800">
                    <div className="font-sans text-[10px] text-slate-400 flex items-center gap-1">
                      <TrendingUp className="w-3 h-3 text-emerald-400" />
                      العائد/المخاطرة R:R
                    </div>
                    <div className="text-emerald-400 font-black">1 : {coin.riskRewardRatio}</div>
                  </div>
                </div>

                {/* Liquidity sweep & rationale */}
                <div className="text-[11px] text-slate-300 leading-relaxed border-t border-slate-800/80 pt-2 space-y-1">
                  <div className="text-slate-400">
                    <strong className="text-slate-200">السيولة:</strong> {coin.liquiditySweep.summaryAr}
                  </div>
                  <div>{coin.rationaleAr}</div>
                  {coin.derivativesWarningAr && (
                    <div className="p-2 rounded-lg bg-amber-950/35 border border-amber-500/30 text-amber-200 text-[11px]">
                      {coin.derivativesWarningAr}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
