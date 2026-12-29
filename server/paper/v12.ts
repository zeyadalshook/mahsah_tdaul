import type { PaperAccount, PaperPosition, Selection } from '../../shared/paperAccount';
import type { Bar } from '../../shared/spotReplay';
import type { Market } from './market';
import { adaptiveEntryCap, clamp } from './v10';
import { annualizedVolatility, computeHrpMultipliers } from './v11';
import { adaptiveFloorHit, MAX_PARTICIPATION, rankWeight, turnover, V9 } from './v9';

export interface V12Rules {
  targetVol: number;          // Crypto-calibrated annualized target volatility (0.24, 0.36, 0.48)
  maxExposure: number;        // Portfolio open exposure cap (0.20, 0.36, 0.52)
  dailyBudget: number;        // Max daily entry budget (0.08, 0.12, 0.18)
  expansion: number;          // Sizing expansion multiplier (2.0, 3.0, 4.2)
  capNumerator: number;       // Adaptive per-coin cap numerator
  minEntryCap: number;        // Min per-coin cap at large N
  maxEntryCap: number;        // Max per-coin cap at small N
  volFloor: number;           // Min annualized vol floor (0.35)
  volScalarMin: number;       // Lower clamp for vol scalar (0.65)
  volScalarMax: number;       // Upper clamp for vol scalar (1.85)
  leaderTopK: number;         // Number of relative-strength leaders receiving concentration boost
  leaderBoost: number;        // Multiplier for top-K leaders (1.20)
  laggardScale: number;       // Multiplier for non-leaders (0.65)
  enableLeaderFocus: boolean; // Toggle for clean ablation
  enableHrpVol: boolean;      // Toggle for clean ablation
  enableBearTighten: boolean; // Tighten profit floor to 50% under defense/stress
  makerMaxChasePct?: number;  // Optional passive maker simulation: skip if 4h price chased > X% above daily close
}

export const V12_CONSERVATIVE: V12Rules = {
  targetVol: 0.24,
  maxExposure: 0.20,
  dailyBudget: 0.08,
  expansion: 2.0,
  capNumerator: 0.30,
  minEntryCap: 0.04,
  maxEntryCap: 0.16,
  volFloor: 0.35,
  volScalarMin: 0.65,
  volScalarMax: 1.85,
  leaderTopK: 4,
  leaderBoost: 1.20,
  laggardScale: 0.65,
  enableLeaderFocus: true,
  enableHrpVol: true,
  enableBearTighten: true,
};

export const V12_BALANCED: V12Rules = {
  targetVol: 0.36,
  maxExposure: 0.36,
  dailyBudget: 0.12,
  expansion: 3.0,
  capNumerator: 0.48,
  minEntryCap: 0.07,
  maxEntryCap: 0.22,
  volFloor: 0.35,
  volScalarMin: 0.65,
  volScalarMax: 1.85,
  leaderTopK: 4,
  leaderBoost: 1.20,
  laggardScale: 0.65,
  enableLeaderFocus: true,
  enableHrpVol: true,
  enableBearTighten: true,
};

export const V12_ACTIVE: V12Rules = {
  targetVol: 0.48,
  maxExposure: 0.52,
  dailyBudget: 0.18,
  expansion: 4.2,
  capNumerator: 0.68,
  minEntryCap: 0.10,
  maxEntryCap: 0.28,
  volFloor: 0.35,
  volScalarMin: 0.65,
  volScalarMax: 1.85,
  leaderTopK: 4,
  leaderBoost: 1.20,
  laggardScale: 0.65,
  enableLeaderFocus: true,
  enableHrpVol: true,
  enableBearTighten: true,
};

export const V12: V12Rules = V12_BALANCED;

export const V12_TIERS = {
  conservative: V12_CONSERVATIVE,
  balanced: V12_BALANCED,
  active: V12_ACTIVE,
} as const;

// Strictly causal closed-bar 20d/60d relative momentum + liquidity quality score across the basket.
export function computeLeaderMultipliers(
  account: PaperAccount,
  market: Market,
  rules: Pick<V12Rules, 'leaderTopK' | 'leaderBoost' | 'laggardScale' | 'enableLeaderFocus'>,
): Map<string, number> {
  const out = new Map<string, number>();
  const assets = account.assets;
  if (!rules.enableLeaderFocus || assets.length <= 2) {
    for (const a of assets) out.set(a.symbol, 1.0);
    return out;
  }

  const scored: { symbol: string; mom: number; liq: number }[] = [];
  for (const a of assets) {
    const bars = market[a.symbol]?.bars;
    if (!bars || bars.length < 61) {
      scored.push({ symbol: a.symbol, mom: -Infinity, liq: 0 });
      continue;
    }
    const last = bars[bars.length - 1].close;
    const c20 = bars[bars.length - 21].close;
    const c60 = bars[bars.length - 61].close;
    const ret20 = c20 > 0 ? last / c20 - 1 : 0;
    const ret60 = c60 > 0 ? last / c60 - 1 : 0;
    scored.push({
      symbol: a.symbol,
      mom: 0.5 * ret20 + 0.5 * ret60,
      liq: turnover(bars),
    });
  }

  // Rank liquidity cleanly (0..1) and combine 80% momentum rank + 20% liquidity rank.
  const byLiq = [...scored].sort((a, b) => a.liq - b.liq);
  const liqRank = new Map<string, number>();
  byLiq.forEach((item, idx) => liqRank.set(item.symbol, byLiq.length > 1 ? idx / (byLiq.length - 1) : 0.5));

  const byMom = [...scored].sort((a, b) => a.mom - b.mom);
  const momRank = new Map<string, number>();
  byMom.forEach((item, idx) => momRank.set(item.symbol, byMom.length > 1 ? idx / (byMom.length - 1) : 0.5));

  const composite = scored
    .map(s => ({
      symbol: s.symbol,
      score: 0.8 * (momRank.get(s.symbol) ?? 0) + 0.2 * (liqRank.get(s.symbol) ?? 0),
    }))
    .sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));

  const topK = Math.min(rules.leaderTopK, Math.max(1, Math.ceil(assets.length / 2)));
  const leaders = new Set(composite.slice(0, topK).map(c => c.symbol));

  for (const a of assets) {
    out.set(a.symbol, leaders.has(a.symbol) ? rules.leaderBoost : rules.laggardScale);
  }
  return out;
}

// Bear-defense tightened profit floor (fixed 1/3 normally; tightened 50% under defense/crash/bear).
export function v12FloorHit(
  position: PaperPosition,
  price: number,
  signal: Selection | undefined,
  route: string | undefined,
  rules: V12Rules,
): boolean {
  const stressed =
    rules.enableBearTighten &&
    (route === 'defense' || signal?.regime === 'HIGH_VOL_CRASH' || signal?.regime === 'TRENDING_BEAR');
  return adaptiveFloorHit(position, price, signal, { ...V9, adaptive: stressed });
}

// Realistic Passive Maker Limit check: returns false (missed fill) if live price already chased above reference.
export function passesPassiveMakerCheck(
  livePrice: number,
  referenceClose: number,
  maxChasePct?: number,
): boolean {
  if (maxChasePct === undefined || maxChasePct <= 0 || referenceClose <= 0) return true;
  return (livePrice - referenceClose) / referenceClose <= maxChasePct;
}

export function sizeV12Opportunities(
  account: PaperAccount,
  market: Market,
  equity: number,
  rules: V12Rules,
  depth = 1,
): number {
  const requests = account.assets.filter(a => a.allocation?.fraction);
  const scores = requests.map(a => a.allocation!.priority ?? 0);
  const invested = account.assets.reduce((n, a) => n + (a.position ? a.position.quantity * a.price! : 0), 0);
  const room = Math.max(0, rules.maxExposure * equity - invested);
  const universeSize = account.assets.length;

  const hrpMap = rules.enableHrpVol
    ? computeHrpMultipliers(requests.map(a => ({ symbol: a.symbol, bars: market[a.symbol]!.bars! })))
    : new Map<string, number>();

  const leaderMap = computeLeaderMultipliers(account, market, rules);

  for (const a of requests) {
    const size = a.allocation!;
    const bars: Bar[] = market[a.symbol]!.bars!;
    size.rankWeight = rankWeight(size.priority ?? 0, scores);

    const annVol = annualizedVolatility(bars, 20);
    const volScalar = rules.enableHrpVol
      ? clamp(rules.targetVol / Math.max(annVol, rules.volFloor), rules.volScalarMin, rules.volScalarMax)
      : 1.0;
    const hrpWeight = hrpMap.get(a.symbol) ?? 1.0;
    const leaderWeight = leaderMap.get(a.symbol) ?? 1.0;

    const request = a.cash * size.fraction * size.rankWeight * rules.expansion * volScalar * hrpWeight * leaderWeight;
    const atrPct = a.selection?.atrPct ?? 4;
    const capPct = adaptiveEntryCap(universeSize, atrPct, rules);
    const limit = Math.min(capPct * equity, a.cash);
    const liquid = MAX_PARTICIPATION * turnover(bars) * depth;

    size.liquidityLimited = liquid < Math.min(limit, request);
    size.sizeLimited = limit < Math.min(liquid, request);
    size.fraction = Math.min(request, limit, liquid) / a.cash;

    if (!room) {
      size.rejection = 'exposure';
      size.fraction = 0;
    } else if (!size.fraction) {
      size.rejection = 'liquidity';
    }
  }
  return room;
}
