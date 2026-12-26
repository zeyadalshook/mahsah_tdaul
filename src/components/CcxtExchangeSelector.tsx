import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, ArrowLeftRight, ShieldCheck } from 'lucide-react';

export type CcxtExchangeChoice = 'okx' | 'binance' | 'bybit';

interface SpreadItem {
  exchange: string;
  symbol: string;
  ok: boolean;
  last: number | null;
  bid: number | null;
  ask: number | null;
  spreadPct: number | null;
  latencyMs: number | null;
  error: string | null;
}

interface SpreadCompareData {
  symbol: string;
  market: string;
  bestBuyExchange: string | null;
  bestSellExchange: string | null;
  maxPriceGapPct: number;
  items: SpreadItem[];
  updatedAt: string;
}

interface CcxtExchangeSelectorProps {
  selectedExchange: CcxtExchangeChoice;
  symbol: string;
  spotOnlyMode?: boolean;
  onSelectExchange: (exchange: CcxtExchangeChoice) => void;
}

const EXCHANGE_META: Array<{ id: CcxtExchangeChoice; label: string }> = [
  { id: 'okx', label: 'OKX' },
  { id: 'binance', label: 'Binance' },
  { id: 'bybit', label: 'Bybit' },
];

export const CcxtExchangeSelector: React.FC<CcxtExchangeSelectorProps> = ({
  selectedExchange,
  symbol,
  spotOnlyMode = true,
  onSelectExchange,
}) => {
  const [spreadData, setSpreadData] = useState<SpreadCompareData | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const loadSpreads = useCallback(async () => {
    setIsLoading(true);
    try {
      const market = spotOnlyMode ? 'spot' : 'swap';
      const pair = `${symbol.toUpperCase()}-USDT`;
      const res = await fetch(
        `/api/ccxt/spread-compare/${encodeURIComponent(pair)}?market=${market}&spotOnly=${spotOnlyMode ? 'true' : 'false'}`
      );
      if (res.ok) {
        const json: SpreadCompareData = await res.json();
        setSpreadData(json);
      }
    } catch {
      // resilient silent fallback
    } finally {
      setIsLoading(false);
    }
  }, [symbol, spotOnlyMode]);

  useEffect(() => {
    loadSpreads();
  }, [loadSpreads]);

  const itemFor = (id: string) => spreadData?.items.find((i) => i.exchange === id);

  return (
    <div
      data-testid="ccxt-exchange-selector"
      className="rounded-xl bg-slate-900/95 border border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
      dir="rtl"
    >
      {/* Exchange Switcher */}
      <div className="flex items-center gap-2.5 flex-wrap">
        <span className="text-slate-400 font-semibold flex items-center gap-1.5 whitespace-nowrap">
          <ArrowLeftRight className="w-3.5 h-3.5 text-emerald-400" />
          <span>مصدر CCXT الموحّد:</span>
        </span>

        <div className="flex items-center gap-1 bg-slate-950/90 p-1 rounded-lg border border-slate-800">
          {EXCHANGE_META.map((ex) => {
            const active = selectedExchange === ex.id;
            const info = itemFor(ex.id);
            return (
              <button
                key={ex.id}
                type="button"
                onClick={() => onSelectExchange(ex.id)}
                className={`px-3 py-1 rounded-md font-bold transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    info?.ok ? 'bg-emerald-300' : info ? 'bg-amber-400' : 'bg-slate-500'
                  }`}
                />
                <span>{ex.label}</span>
                {info?.last ? (
                  <span className="font-mono tabular-nums text-[10px] opacity-90">
                    ${info.last.toLocaleString('en-US', { maximumFractionDigits: info.last >= 100 ? 1 : 4 })}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <span className="text-[11px] text-slate-400 flex items-center gap-1 whitespace-nowrap">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
          <span>{spotOnlyMode ? 'Spot-Only' : 'Spot/Swap'} · DRY_RUN</span>
        </span>
      </div>

      {/* Spread Comparison Strip */}
      <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] flex-wrap">
        {spreadData && spreadData.bestBuyExchange && (
          <span className="text-slate-300 font-sans">
            أفضل شراء:{' '}
            <strong className="text-emerald-400 uppercase font-mono">
              {spreadData.bestBuyExchange}
            </strong>
            {spreadData.bestSellExchange && (
              <>
                {' · '}أفضل بيع:{' '}
                <strong className="text-sky-400 uppercase font-mono">
                  {spreadData.bestSellExchange}
                </strong>
              </>
            )}
            {' · '}فجوة السعر:{' '}
            <strong className="text-amber-300 font-mono">
              {spreadData.maxPriceGapPct.toFixed(3)}%
            </strong>
          </span>
        )}

        <button
          type="button"
          onClick={loadSpreads}
          disabled={isLoading}
          className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
          title="تحديث مقارنة السبريد بين OKX و Binance و Bybit"
        >
          <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
          <span>مقارنة السبريد</span>
        </button>
      </div>
    </div>
  );
};
