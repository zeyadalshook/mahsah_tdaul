import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { RefreshCw, Waves, AlertTriangle, Bell } from 'lucide-react';
import { formatAdaptivePrice } from '../../lib/brain/decisionEngine';

interface LiquidationCluster {
  price: number;
  offsetPct: number;
  side: 'short_liq' | 'long_liq';
  leverageTier: '100x' | '50x' | '25x' | '10x';
  estimatedLiqUsd: number;
  orderbookWallUsd: number;
}

interface WhaleTapeEntry {
  id: string;
  timestamp: number;
  side: 'buy' | 'sell';
  price: number;
  quantity: number;
  notionalUsd: number;
  source: 'futures_trade' | 'orderbook_wall';
}

interface LiquidityHeatmapResponse {
  symbol: string;
  source: string;
  markPrice: number;
  fundingRatePct: number;
  openInterestUsd: number;
  totalShortLiqUsd: number;
  totalLongLiqUsd: number;
  topShortMagnet: LiquidationCluster;
  topLongMagnet: LiquidationCluster;
  dominantMagnetSide: 'upside_short_squeeze' | 'downside_long_sweep';
  clusters: LiquidationCluster[];
  whaleSummary: {
    buyUsd: number;
    sellUsd: number;
    netFlowUsd: number;
    buyDominancePct: number;
    largestTradeUsd: number;
  };
  whaleTape: WhaleTapeEntry[];
  updatedAt: string;
}

interface LiquidationWhaleMapTabProps {
  currentSymbol: string;
  whaleThresholdUsd: number;
  onChangeWhaleThreshold: (thresholdUsd: number) => void;
  onWhaleSpikeDetected?: (payload: {
    symbol: string;
    side: 'buy' | 'sell';
    notionalUsd: number;
    price: number;
  }) => void;
}

function formatUsdShort(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

const THRESHOLD_PRESETS = [50000, 100000, 250000, 500000];

export const LiquidationWhaleMapTab: React.FC<LiquidationWhaleMapTabProps> = ({
  currentSymbol,
  whaleThresholdUsd,
  onChangeWhaleThreshold,
  onWhaleSpikeDetected,
}) => {
  const [data, setData] = useState<LiquidityHeatmapResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hoveredCluster, setHoveredCluster] = useState<LiquidationCluster | null>(null);
  const lastAlertedWhaleIdRef = useRef<string | null>(null);

  const loadHeatmap = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/liquidity/heatmap/${encodeURIComponent(currentSymbol)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: LiquidityHeatmapResponse = await res.json();
      setData(json);

      // Trigger automatic whale alert if largest fresh trade crosses user threshold
      const topWhale = json.whaleTape.find((w) => w.notionalUsd >= whaleThresholdUsd);
      if (topWhale && topWhale.id !== lastAlertedWhaleIdRef.current) {
        lastAlertedWhaleIdRef.current = topWhale.id;
        if (onWhaleSpikeDetected) {
          onWhaleSpikeDetected({
            symbol: json.symbol,
            side: topWhale.side,
            notionalUsd: topWhale.notionalUsd,
            price: topWhale.price,
          });
        }
      }
    } catch {
      setErrorMsg('تعذّر جلب خريطة التصفية وتدفقات الحيتان حالياً.');
    } finally {
      setIsLoading(false);
    }
  }, [currentSymbol, whaleThresholdUsd, onWhaleSpikeDetected]);

  useEffect(() => {
    loadHeatmap();
  }, [loadHeatmap]);

  const maxLiqUsd = useMemo(() => {
    if (!data?.clusters?.length) return 1;
    return Math.max(...data.clusters.map((c) => c.estimatedLiqUsd), 1);
  }, [data]);

  const filteredWhales = useMemo(() => {
    if (!data?.whaleTape) return [];
    const matched = data.whaleTape.filter((w) => w.notionalUsd >= whaleThresholdUsd);
    return matched.length > 0 ? matched : data.whaleTape.slice(0, 8);
  }, [data, whaleThresholdUsd]);

  const hasOverThresholdWhales = Boolean(
    data?.whaleTape?.some((w) => w.notionalUsd >= whaleThresholdUsd)
  );

  return (
    <div className="space-y-4" dir="rtl">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
          <Waves className="w-4 h-4 text-sky-400" />
          <span className="font-bold text-slate-100">
            خريطة التصفية والسيولة الحية لـ {currentSymbol}/USDT
          </span>
          {data && (
            <>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-300">
                السعر المرجعي: ${formatAdaptivePrice(data.markPrice)}
              </span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-400">
                الفائدة المفتوحة OI: {formatUsdShort(data.openInterestUsd)}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-950 border border-slate-800 text-xs">
            <span className="px-2 text-[11px] text-slate-400">عتبة الحيتان:</span>
            {THRESHOLD_PRESETS.map((thr) => (
              <button
                key={thr}
                type="button"
                onClick={() => onChangeWhaleThreshold(thr)}
                className={`px-2 py-0.5 rounded font-mono tabular-nums text-[11px] transition-colors cursor-pointer ${
                  whaleThresholdUsd === thr
                    ? 'bg-sky-600 text-white font-bold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {formatUsdShort(thr)}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={loadHeatmap}
            disabled={isLoading}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-sky-400 ${isLoading ? 'animate-spin' : ''}`} />
            <span>تحديث الخريطة</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/30 text-xs text-rose-200 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button type="button" onClick={loadHeatmap} className="underline font-bold cursor-pointer">
            إعادة المحاولة
          </button>
        </div>
      )}

      {isLoading && !data ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 animate-pulse">
          <div className="lg:col-span-7 h-72 rounded-xl bg-slate-950/70 border border-slate-800" />
          <div className="lg:col-span-5 h-72 rounded-xl bg-slate-950/70 border border-slate-800" />
        </div>
      ) : data ? (
        <>
          {/* 4 Key Liquidation & Whale Summary KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono tabular-nums text-xs">
            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="font-sans text-[11px] text-slate-400">مغناطيس تصفية البيع (فوق السعر)</div>
              <div className="text-sm font-bold text-amber-300 mt-1">
                ${formatAdaptivePrice(data.topShortMagnet.price)} ({data.topShortMagnet.leverageTier})
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                سيولة مركّزة: {formatUsdShort(data.topShortMagnet.estimatedLiqUsd)}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="font-sans text-[11px] text-slate-400">مغناطيس تصفية الشراء (أسفل السعر)</div>
              <div className="text-sm font-bold text-rose-400 mt-1">
                ${formatAdaptivePrice(data.topLongMagnet.price)} ({data.topLongMagnet.leverageTier})
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                سيولة مركّزة: {formatUsdShort(data.topLongMagnet.estimatedLiqUsd)}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="font-sans text-[11px] text-slate-400">المغناطيس المهيمن حالياً</div>
              <div
                className={`text-sm font-sans font-bold mt-1 ${
                  data.dominantMagnetSide === 'upside_short_squeeze'
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}
              >
                {data.dominantMagnetSide === 'upside_short_squeeze'
                  ? 'جذب علوي (ضغط Short Squeeze)'
                  : 'جذب سفلي (سحب سيولة Longs)'}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                علوي {formatUsdShort(data.totalShortLiqUsd)} / سفلي {formatUsdShort(data.totalLongLiqUsd)}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800">
              <div className="font-sans text-[11px] text-slate-400">صافي تدفق الحيتان الحي</div>
              <div
                className={`text-sm font-bold mt-1 ${
                  data.whaleSummary.netFlowUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {data.whaleSummary.netFlowUsd >= 0 ? '+' : ''}
                {formatUsdShort(data.whaleSummary.netFlowUsd)}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                هيمنة شراء الحيتان: {data.whaleSummary.buyDominancePct}%
              </div>
            </div>
          </div>

          {/* 2-Column Main Visual: SVG Liquidation Cluster Chart + Live Whale Tape */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left: Interactive SVG Liquidation Clusters Chart */}
            <div className="lg:col-span-7 p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <h3 className="font-bold text-slate-100">توزيع تجمعات التصفية حسب السعر والرافعة (10x – 100x)</h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    مرّر المؤشر على أي عمود لقراءة السعر الدقيق، حجم التصفية المقدّر، وجدران دفتر الأوامر.
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="text-rose-400 font-medium">■ تصفيات شراء (Longs)</span>
                  <span className="text-amber-300 font-medium">■ تصفيات بيع (Shorts)</span>
                </div>
              </div>

              {/* Hover Readout Bar */}
              <div className="px-3 py-2 rounded-lg bg-slate-900/90 border border-slate-800 text-xs flex flex-wrap items-center justify-between gap-2 font-mono tabular-nums min-h-[36px]">
                {hoveredCluster ? (
                  <>
                    <span className="font-bold text-slate-100">
                      السعر: ${formatAdaptivePrice(hoveredCluster.price)} ({hoveredCluster.offsetPct > 0 ? '+' : ''}
                      {hoveredCluster.offsetPct}%)
                    </span>
                    <span className={hoveredCluster.side === 'short_liq' ? 'text-amber-300 font-bold' : 'text-rose-400 font-bold'}>
                      {hoveredCluster.side === 'short_liq' ? 'تصفية بيع (Short)' : 'تصفية شراء (Long)'} · رافعة {hoveredCluster.leverageTier}
                    </span>
                    <span className="text-emerald-300 font-bold">
                      الحجم المقدّر: {formatUsdShort(hoveredCluster.estimatedLiqUsd)}
                    </span>
                  </>
                ) : (
                  <span className="font-sans text-slate-400">
                    السعر الحالي يتوسط الخريطة عند ${formatAdaptivePrice(data.markPrice)} — حرك المؤشر فوق الأعمدة للفحص
                  </span>
                )}
              </div>

              {/* SVG Bar Heatmap */}
              <div className="w-full overflow-x-auto">
                <svg viewBox="0 0 640 210" className="w-full h-52 select-none" role="img" aria-label="خريطة تجمعات التصفية">
                  {/* Horizontal Gridlines */}
                  {[0.25, 0.5, 0.75].map((r) => (
                    <line
                      key={r}
                      x1={14}
                      x2={626}
                      y1={175 - r * 145}
                      y2={175 - r * 145}
                      stroke="#1e293b"
                      strokeDasharray="3 3"
                      strokeWidth="1"
                    />
                  ))}

                  {/* Center Mark Price Divider */}
                  <line x1={320} x2={320} y1={14} y2={182} stroke="#38bdf8" strokeDasharray="4 3" strokeWidth="1.5" />
                  <text x={320} y={12} textAnchor="middle" fill="#38bdf8" fontSize="10" fontFamily="monospace">
                    السعر الحي ${formatAdaptivePrice(data.markPrice)}
                  </text>

                  {/* 24 Cluster Bars */}
                  {data.clusters.map((cluster, idx) => {
                    const barW = 19;
                    const gap = 6;
                    const x = 16 + idx * (barW + gap) + (idx >= 12 ? 12 : 0);
                    const h = Math.max(6, (cluster.estimatedLiqUsd / maxLiqUsd) * 145);
                    const y = 175 - h;
                    const isHovered = hoveredCluster?.price === cluster.price;
                    const fill =
                      cluster.side === 'short_liq'
                        ? isHovered
                          ? '#fcd34d'
                          : '#f59e0b'
                        : isHovered
                        ? '#fb7185'
                        : '#e11d48';

                    return (
                      <g
                        key={`${cluster.side}_${cluster.offsetPct}`}
                        onMouseEnter={() => setHoveredCluster(cluster)}
                        onMouseLeave={() => setHoveredCluster(null)}
                        className="cursor-pointer"
                      >
                        <rect
                          x={x}
                          y={y}
                          width={barW}
                          height={h}
                          rx={3}
                          fill={fill}
                          fillOpacity={isHovered ? 1 : 0.82}
                        />
                        {idx % 3 === 0 && (
                          <text
                            x={x + barW / 2}
                            y={196}
                            textAnchor="middle"
                            fill="#94a3b8"
                            fontSize="9"
                            fontFamily="monospace"
                          >
                            {cluster.offsetPct > 0 ? `+${cluster.offsetPct}%` : `${cluster.offsetPct}%`}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>

            {/* Right: Live Whale Tape & Alert Radar */}
            <div className="lg:col-span-5 p-4 rounded-xl bg-slate-950/70 border border-slate-800 flex flex-col justify-between gap-3">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                    <Bell className="w-3.5 h-3.5 text-amber-400" />
                    <span>رادار صفقات وجدران الحيتان الحية ({filteredWhales.length})</span>
                  </h3>
                  <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                    {hasOverThresholdWhales ? `≥ ${formatUsdShort(whaleThresholdUsd)}` : 'أكبر الصفقات المسجلة'}
                  </span>
                </div>

                {/* Buy vs Sell Whale Dominance Bar */}
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] font-mono tabular-nums">
                    <span className="text-emerald-400 font-semibold">
                      شراء حيتان: {formatUsdShort(data.whaleSummary.buyUsd)} ({data.whaleSummary.buyDominancePct}%)
                    </span>
                    <span className="text-rose-400 font-semibold">
                      بيع حيتان: {formatUsdShort(data.whaleSummary.sellUsd)} ({(100 - data.whaleSummary.buyDominancePct).toFixed(1)}%)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-rose-500/40 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-all"
                      style={{ width: `${Math.max(5, Math.min(95, data.whaleSummary.buyDominancePct))}%` }}
                    />
                  </div>
                </div>

                {/* Tape Table */}
                <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/70 border-t border-slate-800">
                  {filteredWhales.slice(0, 10).map((w) => {
                    const isMega = w.notionalUsd >= whaleThresholdUsd;
                    return (
                      <div
                        key={w.id}
                        className="py-2 flex items-center justify-between gap-2 text-xs font-mono tabular-nums"
                      >
                        <div className="flex items-center gap-2 font-sans">
                          <span
                            className={`font-bold ${
                              w.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {w.side === 'buy' ? 'شراء' : 'بيع'}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {w.source === 'orderbook_wall' ? 'جدار سيولة' : 'صفقة سوق'}
                          </span>
                          {isMega && (
                            <AlertTriangle className="w-3 h-3 text-amber-400" aria-label="تجاوز عتبة الحيتان" />
                          )}
                        </div>

                        <span className="text-slate-300">${formatAdaptivePrice(w.price)}</span>
                        <span className="font-bold text-slate-100">{formatUsdShort(w.notionalUsd)}</span>
                        <span className="text-[10px] text-slate-500">
                          {new Date(w.timestamp).toLocaleTimeString('ar-EG')}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {onWhaleSpikeDetected && filteredWhales[0] && (
                <button
                  type="button"
                  onClick={() =>
                    onWhaleSpikeDetected({
                      symbol: data.symbol,
                      side: filteredWhales[0].side,
                      notionalUsd: filteredWhales[0].notionalUsd,
                      price: filteredWhales[0].price,
                    })
                  }
                  className="w-full py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium transition-colors cursor-pointer"
                >
                  اختبار إطلاق تنبيه حوت فوري (مرئي + صوتي)
                </button>
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
};
