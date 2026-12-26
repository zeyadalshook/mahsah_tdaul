import type { DailyRoute, PaperAccount } from '../../shared/paperAccount';
import type { Market } from './market';

export type V6Rules = { routing:'switch'|'alwaysV1'; timing:boolean };
export const V6: V6Rules = {routing:'switch',timing:true};

// Run once on a complete universe, before sizing. Prices of the new day
// and the performance of the competing engines never enter this vote.
export function chooseRoute(account:PaperAccount, market:Market, rules:V6Rules): DailyRoute {
  let rising=0, stressed=0;
  const total=account.assets.length;
  if (!total) throw Error('Missing universe');
  for (const {symbol,selection} of account.assets) {
    const bars=market[symbol]?.bars;
    if (!selection || bars?.length!==100) throw Error('Incomplete V6 universe');
    const close=bars[99].close;
    const average=bars.slice(-50).reduce((s,b)=>s+b.close,0)/50;
    if (close>average && close>bars[79].close) rising++;
    if (selection.regime==='TRENDING_BEAR' || selection.regime==='HIGH_VOL_CRASH') stressed++;
  }
  const route=rules.routing==='alwaysV1' ? 'v1'
    : stressed*2>total ? 'defense'
    : rising*3>=2*total ? 'v1' : 'v3';
  return {day:account.day,route,rising,stressed,total};
}
