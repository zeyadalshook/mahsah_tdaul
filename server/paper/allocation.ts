import { PAPER_DAY_MS, PAPER_SIZE, type DailyRoute, type Allocation, type Outcome, type PaperAccount, type PaperAsset } from '../../shared/paperAccount';
import type { Bar } from '../../shared/spotReplay';
import { sizeV12Opportunities, type V12Rules } from './v12';
import { sizeV11Opportunities, type V11Rules } from './v11';
import { sizeV10Opportunities, type V10Rules } from './v10';
import { assessOpportunity, sizeOpportunities, V9, type V9Rules } from './v9';
import { participationWeight } from './v8';
import { capEntry, refineEntry, type V7Rules } from './v7';
import { applyPlanLimits, planWeights } from './v5';
import { rankMarket, weightedQuality, type V4Rules } from './v4';
import type { Market } from './market';

export function trainingWindow(at: number) {
  const date = new Date(at);
  const month = Math.floor(date.getUTCMonth()/3)*3;
  return {
    from: Date.UTC(date.getUTCFullYear()-1, month, 1),
    until: Date.UTC(date.getUTCFullYear(), month, 1),
  };
}

// Use settled v1 trades so a rejected plan can rebuild its record independently.
// Each quarter uses exactly the same preceding twelve months for all its decisions.
function matching(outcomes: Outcome[], plan: Outcome['plan'], regime: Outcome['regime'], at: number) {
  const {from,until} = trainingWindow(at);
  return outcomes.filter(o => o.at >= from && o.at < until && o.plan === plan && o.regime === regime);
}

function summary(eligible: Outcome[]) {
  return {count: eligible.length, mean: eligible.length ?
    eligible.reduce((sum,o) => sum + o.net, 0)/eligible.length : null};
}

export function evidenceFor(outcomes: Outcome[], plan: Outcome['plan'], regime: Outcome['regime'], at: number) {
  return summary(matching(outcomes, plan, regime, at));
}

export type SizingMode = 'v2' | 'v3' | 'neutral';
export const DAILY_ENTRY_BUDGET = 0.05;

// Bound extreme returns and shrink sparse samples towards zero. No trade is
// vetoed solely because the past mean is negative or the sample is small.
function score(eligible: Outcome[], volumeRatio: number) {
  const sum = eligible.reduce((s,o) => s + Math.max(-0.2, Math.min(0.2, o.net)), 0);
  const adjustedMean = sum / (eligible.length + 12);
  const activity = Math.max(-1, Math.min(1, Math.log2(volumeRatio)));
  const quality = 0.75 + 0.15 * Math.tanh(adjustedMean / 0.04) + 0.10 * activity;
  return { adjustedMean, quality };
}

function returns(bars: Bar[]) {
  const last = bars.slice(-31);
  const values = last.slice(1).map((b,i)=>Math.log(b.close / last[i].close));
  const avg = values.reduce((sum,v)=>sum+v,0)/values.length;
  return values.map(v=>v-avg);
}

export function correlated(left: Bar[], right: Bar[]) {
  const x = returns(left), y = returns(right);
  let xy=0, xx=0, yy=0;
  for (let i=0;i<x.length;i++) {
    xy += x[i]*y[i];
    xx += x[i]**2;
    yy += y[i]**2;
  }
  return xx > 0 && yy > 0 && xy/Math.sqrt(xx*yy) >= 0.75;
}

// Only the offline diagnostic passes an omission. The running trial uses all filters.
export type Omission = 'evidence' | 'volume' | 'sizing' | 'cooldown';

function screen(asset: PaperAsset, bars: Bar[], outcomes: Outcome[], at: number, day: string, mode: SizingMode, omit?: Omission, v4?: V4Rules, vote?: DailyRoute, v7?: V7Rules, blend = false, v9?: V9Rules): Allocation {
  const route = vote?.route;
  const {strategy, regime, atrPct} = asset.selection!;
  if (strategy === 'cash') throw Error('Cash is not an entry plan');
  const eligible = matching(outcomes,strategy,regime,at);
  const {count,mean} = summary(eligible);
  const result: Allocation = { day, count, mean, fraction:0, correlated:false, volumeRatio:null };
  if (route==='defense') return {...result,rejection:'defense'};
  const volumes = bars.slice(-21).map(b=>b.volume ?? 0);
  const last = volumes.pop()!;
  if (!last || volumes.some(v=>!v)) return {...result,rejection:'volume'};
  volumes.sort((a,b)=>a-b);
  result.volumeRatio = last / ((volumes[9]+volumes[10])/2);
  if (omit !== 'cooldown' && asset.lastExitDay && at - Date.parse(asset.lastExitDay) < 3*PAPER_DAY_MS)
    return {...result,rejection:'cooldown'};
  if (route!=='v1' && omit !== 'volume' && result.volumeRatio < (strategy === 'breakout' ? 1 : 0.5)) return {...result,rejection:'volume'};
  if (omit !== 'volume' && asset.cash * PAPER_SIZE > last * bars.at(-1)!.close * 0.001) return {...result,rejection:'liquidity'};
  const volatility = Math.min(1,4/Math.max(atrPct,0.01));
  // A broad rally restores V1's nominal size, still subject to V3's
  // cooldown, liquidity, volatility, correlation and daily account cap.
  if (route==='v1') {
    result.fraction=PAPER_SIZE * volatility;
    if (blend && vote) {
      const { adjustedMean, quality } = score(eligible, result.volumeRatio);
      const weight = participationWeight(vote);
      result.adjustedMean = adjustedMean;
      result.nominalWeight = weight;
      result.quality = quality + weight * (1 - quality);
      result.fraction *= result.quality;
    }
  } else if (mode !== 'v2') {
    const { adjustedMean, quality } = score(eligible, result.volumeRatio);
    result.adjustedMean = adjustedMean;
    result.quality = mode === 'neutral' ? 0.75 : quality;
    if (v4) result.quality = weightedQuality(result.quality, asset.strength!);
    result.fraction = PAPER_SIZE * result.quality * volatility;
  }
  if (mode !== 'v2' || route === 'v1') {
    if (v7) refineEntry(result, asset.selection!, bars, eligible, v7, volatility);
    if (v9 && result.fraction > 0) assessOpportunity(result, asset.selection!, bars, eligible, v9);
    return result;
  }
  if (omit !== 'evidence' && count < 8 && strategy === 'reversion') return {...result,rejection:'sample'};
  if (omit !== 'evidence' && count >= 8 && mean! <= 0) return {...result,rejection:'expectancy'};
  const experience = omit !== 'evidence' && count < 8 && strategy === 'trend' ? 0.5 : 1;
  result.fraction = PAPER_SIZE * experience * (omit === 'sizing' ? 1 : volatility);
  return result;
}

// Screen all candidates before sizing so symbol iteration order does not decide the correlation penalty.
export function allocate(account: PaperAccount, market: Market, outcomes: Outcome[], at: number, omit?: Omission, mode: SizingMode = 'v2', v4?: V4Rules, budgets = false, v7?: V7Rules, blend = false, v9?: V9Rules, depth = 1, v10?: V10Rules, v11?: V11Rules, v12?: V12Rules) {
  if (mode !== 'v2' && omit) throw Error('Only V2 supports diagnostic omissions');
  if (v4) {
    if (mode !== 'v3') throw Error('V4 requires V3 sizing');
    rankMarket(account, market, v4);
  }
  const effectiveV9 = v12 || v11 || v10 ? V9 : v9;
  const effectiveBlend = v12 || v11 || v10 ? true : blend;
  const all = account.assets;
  for (const asset of all) {
    asset.allocation = !asset.position && asset.signal === 'BUY'
      ? screen(asset,market[asset.symbol]!.bars!,outcomes,at,account.day,mode,omit,v4,account.dailyRoute,v7,effectiveBlend,effectiveV9) : undefined;
  }
  if (omit === 'sizing') return;
  const peers = all.filter(a => a.position || a.allocation?.fraction);
  for (const a of peers) {
    if (!a.allocation) continue;
    if (peers.some(b=>a!==b && correlated(market[a.symbol]!.bars!,market[b.symbol]!.bars!))) {
      a.allocation.correlated = true;
      a.allocation.fraction *= 0.5;
    }
  }
  if (mode === 'v2') return;

  // Ratios already include quality, volatility and correlation. Shrink all
  // requests proportionally, never transfer unspent balances between assets.
  const equity = all.reduce((sum, a) => sum + a.cash + (a.position ? a.position.quantity * a.price! : 0), 0);
  if (v7?.cap) for (const a of all) {
    if (a.allocation?.fraction) capEntry(a.allocation, a.cash, equity);
  }
  if (budgets) applyPlanLimits(account,equity,planWeights(outcomes,trainingWindow(at)));
  const room = v12
    ? sizeV12Opportunities(account, market, equity, v12, depth)
    : v11
    ? sizeV11Opportunities(account, market, equity, v11, depth)
    : v10
    ? sizeV10Opportunities(account, market, equity, v10, depth)
    : v9
    ? sizeOpportunities(account, market, equity, v9, depth)
    : Infinity;
  const dailyBudget = v12 ? v12.dailyBudget : v11 ? v11.dailyBudget : v10 ? v10.dailyBudget : DAILY_ENTRY_BUDGET;
  const requested = all.reduce((sum, a) => sum + a.cash * (a.allocation?.fraction ?? 0), 0);
  const scale = requested > 0 ? Math.min(1, Math.min(room, dailyBudget * equity) / requested) : 1;
  for (const a of all) {
    if (!a.allocation?.fraction) continue;
    a.allocation.budgetScale = scale;
    a.allocation.fraction *= scale;
  }
}
