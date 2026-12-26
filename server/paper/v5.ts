import {
  FOUR_HOURS, PAPER_DAY_MS, PAPER_ENTRY_MS, PAPER_SIZE,
  type Confirmation, type EntryPlan, type EntryTiming, type Outcome, type PaperAccount,
  type PaperPosition, type Selection,
} from '../../shared/paperAccount';

export const V5 = {exit:true, budgets:true, timing:true} as const;
export type V5Rules = Partial<Record<keyof typeof V5,boolean>>;
const plans: EntryPlan[] = ['trend','breakout','reversion'];

// The window is closed at its right boundary. All plans use the same
// independent V1 ledger, even when a V5 trade never receives confirmation.
export function planWeights(outcomes: Outcome[], {from,until}: {from:number;until:number}) {
  const scored = plans.map(plan=>{
    const sample = outcomes.filter(o=>o.plan===plan && o.at>=from && o.at<until);
    const sum = sample.reduce((s,o)=>s+Math.max(-0.2,Math.min(0.2,o.net)),0);
    return {plan, count:sample.length, score:1+0.25*Math.tanh(sum/(sample.length+12)/0.04)};
  });
  const total = scored.reduce((s,row)=>s+row.score,0);
  return scored.map(({plan,count,score})=>({plan,count,share:score/total}));
}

// These are limits on new entries, not targets for liquidation. Scale
// simultaneous requests together before the daily cap and before timing.
export function applyPlanLimits(account: PaperAccount, equity:number, weights:ReturnType<typeof planWeights>) {
  account.planBudgets = weights.map(row=>{
    const limit = equity * PAPER_SIZE * row.share;
    const invested = account.assets.reduce((sum,a)=>sum+
      (a.position?.plan===row.plan ? a.position.quantity*a.price! : 0),0);
    const orders = account.assets.filter(a=>a.selection?.strategy===row.plan && a.allocation?.fraction);
    const requested = orders.reduce((s,a)=>s+a.cash*a.allocation!.fraction,0);
    const scale = requested ? Math.min(1,Math.max(0,limit-invested)/requested) : 1;
    for (const a of orders) {
      const size = a.allocation!;
      size.planScale = scale;
      size.fraction *= scale;
      if (size.fraction===0) size.rejection='plan';
    }
    return {...row,limit,invested,scale};
  });
}

export function adaptiveStop(position: PaperPosition, price:number, selection?: Selection) {
  if (position.plan!=='trend' && position.plan!=='breakout') return false;
  const high = Math.max(position.highWater ?? position.entry,price);
  position.highWater=high;
  if (high/position.entry >= 1.12 && selection) {
    const atr = selection.atrPct/100;
    const strong = selection.regime==='TRENDING_BULL' && selection.adx>=25;
    const distance = strong ? Math.max(0.09,Math.min(0.18,3*atr)) : Math.max(0.05,Math.min(0.10,2*atr));
    position.trailingStop = Math.max(position.trailingStop ?? 0, high*(1-distance));
  }
  return position.trailingStop!==undefined && price<=position.trailingStop;
}

// A failed feed may recover within the window. Once a valid candle has
// been evaluated, repeated polls may not cherry-pick a better price.
export function confirmEntry(t:EntryTiming, candle: Confirmation|undefined, now:number, quoteAt:number, price:number) {
  if (t.status!=='waiting') return false;
  const start=now-now%FOUR_HOURS;
  if (now%PAPER_DAY_MS >= PAPER_DAY_MS-FOUR_HOURS+PAPER_ENTRY_MS) {
    t.status='expired';
    return false;
  }
  if (now-start>=PAPER_ENTRY_MS || t.lastWindow===start) return false;
  if (quoteAt<start || quoteAt>now || !candle || candle.end!==start-1 ||
      ![candle.open,candle.close,price,t.reference].every(v=>Number.isFinite(v)&&v>0)) {
    t.reason='missing';
    return false;
  }
  t.lastWindow=start;
  if (candle.close<=candle.open) t.reason='candle';
  else if (price<t.reference*0.98 || price>t.reference*1.02) t.reason='distance';
  else if (t.breakoutLevel !== undefined && !(price > t.breakoutLevel && candle.close > t.breakoutLevel))
    t.reason = 'breakout';
  else {
    t.status='filled';
    delete t.reason;
    return true;
  }
  if (start%PAPER_DAY_MS===PAPER_DAY_MS-FOUR_HOURS) t.status='expired';
  return false;
}

export function cancelEntries(account:PaperAccount) {
  for (const asset of account.assets) {
    const t=asset.allocation?.timing;
    if(t?.status==='waiting') t.status='cancelled';
  }
}
