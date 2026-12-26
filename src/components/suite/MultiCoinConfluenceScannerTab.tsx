import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  RefreshCw,
  Search,
  ArrowUpDown,
  AlertTriangle,
  Play,
  ExternalLink,
} from 'lucide-react';
import { formatAdaptivePrice } from '../../lib/brain/decisionEngine';

export interface ScannerCoinItem {
  symbol: string;
  price: number;
  change24hPct: number;
  quoteVolumeUsd: number;
  fundingRatePct: number;
  netConfluenceScore: number;
  buyPowerPct: number;
  decisionTier: 'STRONG_BUY' | 'MODERATE_BUY' | 'NEUTRAL_WAIT' | 'MODERATE_SELL' | 'STRONG_SELL';
  decisionAr: string;
  leadingSectorAr: string;
  hasLeverageConflict: boolean;
  conflictAr: string | null;
  sectors: {
    exchange_flows: number;
    onchain_cycle: number;
    institutional_miners: number;
    derivatives_liquidity: number;
  };
}

interface MultiCoinConfluenceScannerTabProps {
  favorites: string[];
  currentSymbol: string;
  minLongScore: number;
  maxShortScore: number;
  onSelectSymbol: (sym: string) => void;
  onQuickExecuteCoin: (item: ScannerCoinItem) => void;
  onScannerDataLoaded?: (items: ScannerCoinItem[]) => void;
}

type DirectionFilter = 'all' | 'buy' | 'sell' | 'warnings';
type SortField = 'score' | 'change' | 'volume' | 'funding';

function formatCompactUsd(val: number): string {
  if (val >= 1_000_000_000) return `$${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 1_000_000) return `$${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `$${(val / 1_000).toFixed(0)}K`;
  return `$${val.toFixed(0)}`;
}

export const MultiCoinConfluenceScannerTab: React.FC<MultiCoinConfluenceScannerTabProps> = ({
  favorites,
  currentSymbol,
  minLongScore,
  maxShortScore,
  onSelectSymbol,
  onQuickExecuteCoin,
  onScannerDataLoaded,
}) => {
  const [items, setItems] = useState<ScannerCoinItem[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string>('');
  const [sourceLabel, setSourceLabel] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [directionFilter, setDirectionFilter] = useState<DirectionFilter>('all');
  const [sortField, setSortField] = useState<SortField>('score');
  const [sortAsc, setSortAsc] = useState<boolean>(false);

  const loadScanner = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const favQuery = encodeURIComponent(Array.from(new Set([...favorites, currentSymbol])).join(','));
      const res = await fetch(`/api/confluence/scanner?symbols=${favQuery}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const loadedItems: ScannerCoinItem[] = Array.isArray(data?.items) ? data.items : [];
      setItems(loadedItems);
      setUpdatedAt(data?.updatedAt || new Date().toISOString());
      setSourceLabel(
        data?.source === 'binance_live_spot_futures'
          ? 'بيانات حية (Binance Spot & Futures)'
          : 'بيانات مرجعية احتياطية'
      );
      if (onScannerDataLoaded) onScannerDataLoaded(loadedItems);
    } catch {
      setErrorMsg('تعذّر تحديث ماسح الفرص حالياً؛ يمكنك إعادة المحاولة.');
    } finally {
      setIsLoading(false);
    }
  }, [favorites, currentSymbol, onScannerDataLoaded]);

  useEffect(() => {
    loadScanner();
  }, [loadScanner]);

  const handleSortClick = (field: SortField) => {
    if (sortField === field) {
      setSortAsc((prev) => !prev);
    } else {
      setSortField(field);
      setSortAsc(false);
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    return items
      .filter((item) => {
        if (q && !item.symbol.includes(q) && !item.leadingSectorAr.includes(q)) return false;
        if (directionFilter === 'buy') return item.netConfluenceScore >= minLongScore;
        if (directionFilter === 'sell') return item.netConfluenceScore <= maxShortScore;
        if (directionFilter === 'warnings') return item.hasLeverageConflict;
        return true;
      })
      .sort((a, b) => {
        let diff = 0;
        if (sortField === 'score') diff = b.netConfluenceScore - a.netConfluenceScore;
        else if (sortField === 'change') diff = b.change24hPct - a.change24hPct;
        else if (sortField === 'volume') diff = b.quoteVolumeUsd - a.quoteVolumeUsd;
        else if (sortField === 'funding') diff = b.fundingRatePct - a.fundingRatePct;
        return sortAsc ? -diff : diff;
      });
  }, [items, searchQuery, directionFilter, sortField, sortAsc, minLongScore, maxShortScore]);

  const counts = useMemo(() => {
    return {
      all: items.length,
      buy: items.filter((i) => i.netConfluenceScore >= minLongScore).length,
      sell: items.filter((i) => i.netConfluenceScore <= maxShortScore).length,
      warnings: items.filter((i) => i.hasLeverageConflict).length,
    };
  }, [items, minLongScore, maxShortScore]);

  return (
    <div className="space-y-4" dir="rtl">
      {/* Toolbar: Search + Segmented Direction Filter + Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث عن عملة (مثل BTC, SOL)..."
              className="pr-8 pl-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 w-52"
            />
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-950 border border-slate-800">
            {(
              [
                { id: 'all', label: `الكل (${counts.all})` },
                { id: 'buy', label: `فرص شراء (${counts.buy})` },
                { id: 'sell', label: `فرص بيع (${counts.sell})` },
                { id: 'warnings', label: `تحذيرات (${counts.warnings})` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setDirectionFilter(f.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  directionFilter === f.id
                    ? 'bg-slate-800 text-slate-100 font-bold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-400">
          <span>
            {sourceLabel}
            {updatedAt ? ` · ${new Date(updatedAt).toLocaleTimeString('ar-EG')}` : ''}
          </span>
          <button
            type="button"
            onClick={loadScanner}
            disabled={isLoading}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${isLoading ? 'animate-spin' : ''}`} />
            <span>تحديث المسح</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/30 text-xs text-rose-200 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button type="button" onClick={loadScanner} className="underline font-bold cursor-pointer">
            إعادة المحاولة
          </button>
        </div>
      )}

      {/* High-Density Sortable Scanner Table */}
      <div className="rounded-xl bg-slate-950/70 border border-slate-800 overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800">
            <tr>
              <th className="py-2.5 px-3 font-medium">العملة</th>
              <th className="py-2.5 px-3 font-medium">السعر الحي</th>
              <th className="py-2.5 px-3 font-medium">
                <button
                  type="button"
                  onClick={() => handleSortClick('change')}
                  className="inline-flex items-center gap-1 hover:text-slate-200 cursor-pointer"
                >
                  <span>تغير 24س</span>
                  <ArrowUpDown className="w-3 h-3" />
                </button>
              </th>
              <th className="py-2.5 px-3 font-medium">
                <button
                  type="button"
                  onClick={() => handleSortClick('score')}
                  className="inline-flex items-center gap-1 hover:text-slate-200 cursor-pointer"
                >
                  <span>نقاط التوافق</span>
                  <ArrowUpDown className="w-3 h-3" />
                </button>
              </th>
              <th className="py-2.5 px-3 font-medium">توزيع القطاعات (4)</th>
              <th className="py-2.5 px-3 font-medium">
                <button
                  type="button"
                  onClick={() => handleSortClick('funding')}
                  className="inline-flex items-center gap-1 hover:text-slate-200 cursor-pointer"
                >
                  <span>التمويل والحجم</span>
                  <ArrowUpDown className="w-3 h-3" />
                </button>
              </th>
              <th className="py-2.5 px-3 font-medium">القرار والمحرك</th>
              <th className="py-2.5 px-3 font-medium text-center">إجراء فوري</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-800/70">
            {isLoading && items.length === 0 ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <tr key={idx} className="animate-pulse">
                  <td colSpan={8} className="py-3 px-3">
                    <div className="h-5 bg-slate-800/60 rounded w-full" />
                  </td>
                </tr>
              ))
            ) : filteredItems.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-slate-400">
                  لا توجد عملات مطابقة لمرشّح البحث الحالي.
                </td>
              </tr>
            ) : (
              filteredItems.map((item) => {
                const isSelected = item.symbol === currentSymbol;
                const isBuy = item.netConfluenceScore >= minLongScore;
                const isSell = item.netConfluenceScore <= maxShortScore;
                const scoreColor =
                  item.netConfluenceScore >= 40
                    ? 'text-emerald-400'
                    : item.netConfluenceScore >= 15
                    ? 'text-emerald-300'
                    : item.netConfluenceScore <= -40
                    ? 'text-rose-400'
                    : item.netConfluenceScore <= -15
                    ? 'text-amber-400'
                    : 'text-slate-300';

                const sectorVals = [
                  { k: 'تدفقات', v: item.sectors.exchange_flows },
                  { k: 'دورة', v: item.sectors.onchain_cycle },
                  { k: 'مؤسسات', v: item.sectors.institutional_miners },
                  { k: 'مشتقات', v: item.sectors.derivatives_liquidity },
                ];

                return (
                  <tr
                    key={item.symbol}
                    className={`transition-colors ${
                      isSelected ? 'bg-emerald-950/25' : 'hover:bg-slate-900/50'
                    }`}
                  >
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={() => onSelectSymbol(item.symbol)}
                        className="font-bold text-slate-100 hover:text-emerald-400 transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>{item.symbol}/USDT</span>
                        {favorites.includes(item.symbol) && (
                          <span className="text-[10px] text-amber-400">★</span>
                        )}
                      </button>
                    </td>

                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-200 font-semibold">
                      ${formatAdaptivePrice(item.price)}
                    </td>

                    <td
                      className={`py-2.5 px-3 font-mono tabular-nums font-semibold ${
                        item.change24hPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {item.change24hPct >= 0 ? '+' : ''}
                      {item.change24hPct.toFixed(2)}%
                    </td>

                    <td className="py-2.5 px-3 font-mono tabular-nums">
                      <div className={`font-bold text-sm ${scoreColor}`}>
                        {item.netConfluenceScore >= 0 ? '+' : ''}
                        {item.netConfluenceScore.toFixed(1)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        شراء {item.buyPowerPct}%
                      </div>
                    </td>

                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5 font-mono tabular-nums text-[10px]">
                        {sectorVals.map((sv) => (
                          <div key={sv.k} className="w-11" title={`${sv.k}: ${sv.v}`}>
                            <div className="text-slate-500 truncate">{sv.k}</div>
                            <div className="h-1.5 bg-slate-800 rounded-sm overflow-hidden mt-0.5">
                              <div
                                className={sv.v >= 0 ? 'h-full bg-emerald-500' : 'h-full bg-rose-500'}
                                style={{ width: `${Math.min(100, Math.max(8, Math.abs(sv.v)))}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </td>

                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-300">
                      <div className={item.fundingRatePct > 0.03 ? 'text-amber-400 font-bold' : ''}>
                        {item.fundingRatePct >= 0 ? '+' : ''}
                        {item.fundingRatePct.toFixed(3)}%
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {formatCompactUsd(item.quoteVolumeUsd)}
                      </div>
                    </td>

                    <td className="py-2.5 px-3">
                      <div className={`font-semibold ${scoreColor}`}>{item.decisionAr}</div>
                      <div className="text-[11px] text-slate-400">
                        المحرك: {item.leadingSectorAr}
                      </div>
                      {item.hasLeverageConflict && (
                        <div className="text-[10px] text-amber-400 flex items-center gap-1 mt-0.5">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>{item.conflictAr}</span>
                        </div>
                      )}
                    </td>

                    <td className="py-2.5 px-3">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(item.symbol)}
                          className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          title="عرض التحليل الكامل للعملة"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>تحليل</span>
                        </button>
                        {(isBuy || isSell) && (
                          <button
                            type="button"
                            onClick={() => onQuickExecuteCoin(item)}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                              isBuy
                                ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                                : 'bg-rose-600 hover:bg-rose-500 text-white'
                            }`}
                            title="تنفيذ صفقة افتراضية فورية وفق إدارة المخاطر"
                          >
                            <Play className="w-3 h-3 fill-current" />
                            <span>{isBuy ? 'شراء آلي' : 'بيع آلي'}</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
