// Shared Spot-Only 1x quantitative strategy used by Random Replay and Walk-Forward.
// Rules are structural (regime / trend / ATR risk), not fitted to a single seed:
// - Long-only, 1x notional cap, no shorts
// - Enter only in TRENDING_BULL with EMA alignment and a non-overbought RSI band
// - Simons score gates weak signals and scales size; Dalio EV must be positive
// - Signal on a closed bar, fill at the next bar open (zero lookahead)
// - ATR stop, partial TP, ATR trail that never loosens
// - Same-candle OHLC collision: stop is always assumed before target
// - Fees 0.1%/side and slippage are applied by the caller via options

import { detectMarketRegime, computeWilderAtrSeries, MarketRegimeType } from './regimeDetector';
import { evaluateStatisticalSignalFilter } from './statisticalSignalFilter';
import { evaluateProbabilitySizing } from './probabilitySizing';
import { calculateAtrVolatilitySizedPosition } from './portfolioRisk';

export interface SpotCandle {
  time?: number | string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface SpotStrategyParams {
  fastEma: number;
  slowEma: number;
  rsiMin: number;
  rsiMax: number;
}

export interface SpotStrategySimOptions {
  symbol?: string;
  timeframe?: string;
  feePctPerSide?: number;
  slippagePct?: number;
  initialCapitalUsdt?: number;
  params?: Partial<SpotStrategyParams>;
  antiBlowoffGuard?: boolean;
  antiBlowoffMaxAtrAboveEma20?: number;
}

export interface SpotStrategyTrade {
  entryIndex: number;
  exitIndex: number;
  entryPrice: number;
  exitPrice: number;
  units: number;
  pnlUsdt: number;
  returnPct: number;
  exitReason: 'stop' | 'trail' | 'regime' | 'window_end' | 'partial_tp';
}

export interface SpotStrategySimResult {
  totalReturnPct: number;
  maxDrawdownPct: number;
  tradesCount: number;
  winningTrades: number;
  losingTrades: number;
  profitFactor: number;
  grossWin: number;
  grossLoss: number;
  tradeReturnsPct: number[];
  trades: SpotStrategyTrade[];
  sharpe: number;
}

export const DEFAULT_SPOT_STRATEGY_PARAMS: SpotStrategyParams = {
  fastEma: 20,
  slowEma: 50,
  rsiMin: 42,
  rsiMax: 72,
};

function round(val: number, digits = 2): number {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

export function computeEmaSeries(closes: number[], period: number): number[] {
  if (closes.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [closes[0]];
  for (let i = 1; i < closes.length; i++) {
    out.push(closes[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

export function computeRsiSeries(closes: number[], period = 14): number[] {
  const out = new Array(closes.length).fill(50);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gain += diff;
    else loss += Math.abs(diff);
  }
  let avgG = gain / period;
  let avgL = loss / period;
  out[period] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    avgG = (avgG * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgL = (avgL * (period - 1) + (diff < 0 ? Math.abs(diff) : 0)) / period;
    out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  }
  return out;
}

/** Simons synergy: skip statistically empty bars, otherwise scale size by score quality. */
export function simonsSizeMultiplier(statConfidenceScore: number): number {
  // Trend bars often score 35–50 on the Simons composite; a hard 65/45 floor
  // skipped almost every valid TRENDING_BULL continuation. Keep a weak-signal
  // floor, then scale size instead of requiring a rare high score.
  if (!Number.isFinite(statConfidenceScore) || statConfidenceScore < 38) return 0;
  if (statConfidenceScore >= 65) return 1;
  if (statConfidenceScore >= 55) return 0.8;
  if (statConfidenceScore >= 45) return 0.6;
  return 0.4;
}

export interface AntiBlowoffGuardInput {
  close: number;
  high: number;
  low: number;
  ema20: number;
  atr: number;
  atrPercentile90d: number;
  maxAtrAboveEma20?: number;
  maxAtrPercentile?: number;
  maxRangeAtrMult?: number;
}

/** Universal entry guard: skip blowoff extensions and panic/volatility spikes. */
export function evaluateAntiBlowoffGuard(input: AntiBlowoffGuardInput): {
  blocked: boolean;
  reason: 'none' | 'ema_extension' | 'atr_percentile' | 'range_spike';
} {
  const atr = Math.max(0, Number(input.atr) || 0);
  const maxExt = input.maxAtrAboveEma20 ?? 2.5;
  const maxPct = input.maxAtrPercentile ?? 92;
  const maxRange = input.maxRangeAtrMult ?? 2.5;
  if (atr > 0 && input.close > input.ema20 + maxExt * atr) {
    return { blocked: true, reason: 'ema_extension' };
  }
  if (Number(input.atrPercentile90d) >= maxPct) {
    return { blocked: true, reason: 'atr_percentile' };
  }
  const range = Math.max(0, input.high - input.low);
  if (atr > 0 && range > maxRange * atr) {
    return { blocked: true, reason: 'range_spike' };
  }
  return { blocked: false, reason: 'none' };
}

export function isSpotLongRegimeAllowed(
  regime: MarketRegimeType,
  _emaAlignment?: 'BULLISH' | 'BEARISH' | 'MIXED'
): boolean {
  return regime === 'TRENDING_BULL';
}

function sharpeFromReturns(tradeReturnsPct: number[]): number {
  if (tradeReturnsPct.length < 2) return 0;
  const mean = tradeReturnsPct.reduce((s, r) => s + r, 0) / tradeReturnsPct.length;
  const variance =
    tradeReturnsPct.reduce((s, r) => s + Math.pow(r - mean, 2), 0) / (tradeReturnsPct.length - 1);
  const std = Math.sqrt(variance);
  return std > 0 ? round((mean / std) * Math.sqrt(tradeReturnsPct.length), 2) : 0;
}

/**
 * Simulate the Spot-Only strategy on `candles`.
 * Entries may only be filled on bars with index >= activeStartIndex.
 * Indicator warmup may use earlier bars already present in `candles`.
 */
export function simulateSpotOnlyStrategy(
  candles: SpotCandle[],
  options: SpotStrategySimOptions & { activeStartIndex?: number } = {}
): SpotStrategySimResult {
  const symbol = (options.symbol || 'BTC').toUpperCase();
  const timeframe = options.timeframe || '1d';
  const feeFrac = Math.max(0, options.feePctPerSide ?? 0.1) / 100;
  const slipFrac = Math.max(0, options.slippagePct ?? 0.05) / 100;
  const initialCapital = Math.max(1, options.initialCapitalUsdt ?? 10000);
  const params: SpotStrategyParams = { ...DEFAULT_SPOT_STRATEGY_PARAMS, ...(options.params || {}) };
  const activeStart = Math.max(0, Math.floor(options.activeStartIndex ?? 0));
  const antiBlowoffGuard = Boolean(options.antiBlowoffGuard);
  const antiBlowoffMaxAtrAboveEma20 = options.antiBlowoffMaxAtrAboveEma20 ?? 2.5;

  const empty: SpotStrategySimResult = {
    totalReturnPct: 0,
    maxDrawdownPct: 0,
    tradesCount: 0,
    winningTrades: 0,
    losingTrades: 0,
    profitFactor: 0,
    grossWin: 0,
    grossLoss: 0,
    tradeReturnsPct: [],
    trades: [],
    sharpe: 0,
  };

  if (!Array.isArray(candles) || candles.length < params.slowEma + 8) return empty;

  const closes = candles.map((c) => c.close);
  const emaFast = computeEmaSeries(closes, params.fastEma);
  const emaSlow = computeEmaSeries(closes, params.slowEma);
  const ema20 = computeEmaSeries(closes, 20);
  const rsi = computeRsiSeries(closes, 14);
  const atr = computeWilderAtrSeries(candles, 14);

  let equity = initialCapital;
  let peakEquity = equity;
  let maxDdPct = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  const trades: SpotStrategyTrade[] = [];
  const tradeReturnsPct: number[] = [];

  let inPos = false;
  let entryPrice = 0;
  let remaining = 0;
  let initialUnits = 0;
  let stopPrice = 0;
  let tp1Price = 0;
  let tp1Hit = false;
  let peakPrice = 0;
  let entryIndex = 0;
  let realizedPnl = 0;
  let cooldown = 0;
  let trailArmed = false;

  const markDrawdown = () => {
    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (dd > maxDdPct) maxDdPct = dd;
  };

  const closeUnits = (
    exitPrice: number,
    units: number,
    exitIndex: number,
    reason: SpotStrategyTrade['exitReason'],
    finalize: boolean
  ) => {
    if (units <= 0 || exitPrice <= 0) return;
    const pnl = exitPrice * units * (1 - feeFrac) - entryPrice * units * (1 + feeFrac);
    equity += pnl;
    realizedPnl += pnl;
    markDrawdown();
    if (!finalize) return;
    const retPct = initialCapital > 0 ? (realizedPnl / initialCapital) * 100 : 0;
    // Equity-level return so Walk-Forward / Monte Carlo compounding stays realistic under 1% risk.
    const equityBefore = equity - realizedPnl;
    const equityRetPct = equityBefore > 0 ? (realizedPnl / equityBefore) * 100 : 0;
    tradeReturnsPct.push(round(equityRetPct, 3));
    trades.push({
      entryIndex,
      exitIndex,
      entryPrice,
      exitPrice,
      units: initialUnits,
      pnlUsdt: realizedPnl,
      returnPct: round(retPct, 4),
      exitReason: reason,
    });
    if (realizedPnl > 0) {
      wins++;
      grossWin += realizedPnl;
    } else {
      losses++;
      grossLoss += Math.abs(realizedPnl);
    }
  };

  const firstBar = Math.max(params.slowEma + 2, activeStart, 50);

  for (let i = firstBar; i < candles.length; i++) {
    const bar = candles[i];
    if (cooldown > 0) cooldown--;

    if (inPos) {
      // Conservative OHLC: stop is evaluated strictly before any target.
      if (bar.low <= stopPrice) {
        const raw = Math.min(bar.open, stopPrice);
        const exitPx = raw * (1 - slipFrac);
        closeUnits(exitPx, remaining, i, trailArmed || tp1Hit ? 'trail' : 'stop', true);
        inPos = false;
        remaining = 0;
        cooldown = 2;
        continue;
      }

      if (!tp1Hit && bar.high >= tp1Price) {
        const exitPx = tp1Price * (1 - slipFrac);
        const closeQty = remaining * 0.4;
        closeUnits(exitPx, closeQty, i, 'partial_tp', false);
        remaining -= closeQty;
        tp1Hit = true;
        // Breakeven after partial, never worsen the stop.
        if (entryPrice > stopPrice) stopPrice = entryPrice;
      }

      peakPrice = Math.max(peakPrice, bar.high);
      const atrNow = Math.max(atr[i] || 0, entryPrice * 0.004);
      const trailCandidate = peakPrice - 2.4 * atrNow;
      if (trailCandidate > stopPrice) {
        stopPrice = trailCandidate;
        trailArmed = true;
      }

      const regimeNow = detectMarketRegime(candles.slice(Math.max(0, i - 90), i + 1), {
        symbol,
        timeframe,
      });
      const trendBroken =
        regimeNow.regime === 'TRENDING_BEAR' ||
        (regimeNow.regime === 'RANGING_CHOP' && bar.close < emaSlow[i]);
      if (trendBroken && remaining > 0) {
        closeUnits(bar.close * (1 - slipFrac), remaining, i, 'regime', true);
        inPos = false;
        remaining = 0;
        cooldown = 2;
      }
      continue;
    }

    if (cooldown > 0 || i < 1) continue;
    // Finite replay windows cannot manage a fill on the last bar.
    if (i >= candles.length - 1) continue;

    // Zero lookahead: decide on closed bar s, fill at next open (bar i).
    const s = i - 1;
    const window = candles.slice(Math.max(0, s - 90), s + 1);
    const regime = detectMarketRegime(window, { symbol, timeframe });
    if (!isSpotLongRegimeAllowed(regime.regime, regime.emaAlignment)) continue;
    if (s >= 1) {
      const prevWindow = candles.slice(Math.max(0, s - 91), s);
      const prevRegime = detectMarketRegime(prevWindow, { symbol, timeframe });
      if (!isSpotLongRegimeAllowed(prevRegime.regime, prevRegime.emaAlignment)) continue;
    }
    if (!(regime.plusDi14 > regime.minusDi14)) continue;
    // Skip fresh downside impulse on the signal bar (close well below open).
    const signal = candles[s];
    if (signal.open > 0 && signal.close < signal.open * 0.985) continue;
    if (!(emaFast[s] > emaSlow[s] && closes[s] > emaSlow[s])) continue;
    if (!(rsi[s] >= params.rsiMin && rsi[s] <= params.rsiMax)) continue;
    if (antiBlowoffGuard) {
      const guard = evaluateAntiBlowoffGuard({
        close: closes[s],
        high: candles[s].high,
        low: candles[s].low,
        ema20: ema20[s] ?? closes[s],
        atr: atr[s] || 0,
        atrPercentile90d: regime.atrPercentile90d,
        maxAtrAboveEma20: antiBlowoffMaxAtrAboveEma20,
      });
      if (guard.blocked) continue;
    }

    const simons = evaluateStatisticalSignalFilter({
      candles: window,
      direction: 'ENTER_LONG',
    });
    const simonsMult = simonsSizeMultiplier(simons.statConfidenceScore);
    if (simonsMult <= 0) continue;

    const fill = (bar.open || bar.close) * (1 + slipFrac);
    if (!(fill > 0)) continue;
    const atrPct = Math.max(0.5, closes[s] > 0 ? ((atr[s] || 0) / closes[s]) * 100 : 2.5);
    const stopDistPct = Math.max(1.2, Math.min(7.0, atrPct * 2.2));
    const candidateStop = fill * (1 - stopDistPct / 100);

    const dalio = evaluateProbabilitySizing({
      direction: 'ENTER_LONG',
      regime: regime.regime,
      atrPercentile90d: regime.atrPercentile90d,
      // Dalio EV uses the live score, floored at 50 so a valid bull regime is not
      // auto-rejected solely because the Simons composite sits near its median.
      statConfidenceScore: Math.max(simons.statConfidenceScore, 50),
      rewardToRisk: 1.8,
      baseRiskPct: 1.0,
      equity,
      entryPrice: fill,
      stopLossPrice: candidateStop,
      atrPct,
      maxLeverage: 1,
    });
    if (!dalio.allowed) continue;

    const sized = calculateAtrVolatilitySizedPosition({
      equity,
      baseRiskPct: 1.0 * simonsMult * Math.max(0.2, dalio.allocationMultiplier || 1),
      entryPrice: fill,
      stopLossPrice: candidateStop,
      atrPct,
      targetAtrPct: 2.5,
      maxLeverage: 1,
      regimeRiskMultiplier: 1,
    });
    if (sized.units <= 0 || sized.notionalUsdt < 10) continue;
    // Hard Spot 1x cap
    const maxUnits = fill > 0 ? equity / fill : 0;
    const units = Math.min(sized.units, maxUnits);
    if (units <= 0) continue;

    inPos = true;
    entryPrice = fill;
    remaining = units;
    initialUnits = units;
    stopPrice = candidateStop;
    tp1Price = fill + (fill - candidateStop) * 1.8;
    tp1Hit = false;
    peakPrice = fill;
    entryIndex = i;
    realizedPnl = 0;
    trailArmed = false;
  }

  if (inPos && remaining > 0) {
    const last = candles[candles.length - 1];
    closeUnits(last.close * (1 - slipFrac), remaining, candles.length - 1, 'window_end', true);
  }

  const totalReturnPct = ((equity - initialCapital) / initialCapital) * 100;
  const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 3 : 0;

  return {
    totalReturnPct: round(totalReturnPct, 2),
    maxDrawdownPct: round(maxDdPct, 2),
    tradesCount: wins + losses,
    winningTrades: wins,
    losingTrades: losses,
    profitFactor: round(pf, 2),
    grossWin,
    grossLoss,
    tradeReturnsPct,
    trades,
    sharpe: sharpeFromReturns(tradeReturnsPct),
  };
}
