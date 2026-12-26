// Sample the server portfolio at two points per day using the local daily history.
// No network, operational database, automatic parameter search or hidden test period.
import { historicalMarkets } from './paperHistory';
import { PAPER_BUDGET, PAPER_SYMBOLS, type PaperEvent } from '../shared/paperAccount';
import { initialAccount, observe, totals } from '../server/paper/portfolio';

const pct = (n: number) => (100 * n).toFixed(2) + '%';

function run(year: number) {
  const a = initialAccount();
  a.systemState = 'PAPER';
  const events: PaperEvent[] = [];
  let referencePeak = PAPER_BUDGET, referenceDrawdown = 0;
  for (const { open, close } of historicalMarkets(year, PAPER_SYMBOLS)) {
    for (const market of [open,close]) {
      observe(a, market, market.BTCUSDT!.at, e => events.push(e));
      if (a.unavailable.length) throw Error('Incomplete replay data');
      const ref = totals(a).referenceEquity!;
      referencePeak = Math.max(referencePeak,ref);
      referenceDrawdown = Math.max(referenceDrawdown, 1-ref/referencePeak);
    }
  }
  const { equity, referenceEquity } = totals(a);
  return {
    years: year + '–2025', netReturn: pct(equity/PAPER_BUDGET-1), maxDrawdown: pct(a.maxDrawdownPct/100),
    passive20: pct(referenceEquity!/PAPER_BUDGET-1), passiveDrawdown: pct(referenceDrawdown),
    closed: a.closed, open: a.assets.filter(b => b.position).length,
    costsUSDT: a.costs.toFixed(2), riskLocks: events.filter(e => e.action === 'RISK').length,
  };
}

console.log('Historical daily opens/closes only. Assumes operator confirmation. End positions marked, not liquidated.');
console.table([run(2021), run(2022)]);
