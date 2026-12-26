import { writeFileSync, readFileSync } from 'node:fs';
import { replay, type Bar } from '../shared/spotReplay.ts';

const symbols = ['BTC','ETH','BNB','SOL','LTC','ADA','XRP'];
const begin = Date.UTC(2021,0,1)/1000;
const end = Date.UTC(2026,0,1)/1000;
const markets = symbols.map(symbol => {
  const data: Bar[] = JSON.parse(readFileSync('data/'+symbol+'USDT.json','utf8'));
  const sample = data.filter(b => b.time >= begin - 100*86400 && b.time < end);
  if (sample[100]?.time !== begin || sample.at(-1)?.time !== end - 86400) throw Error(symbol);
  return sample;
});
const pct = (n: number) => (100*n).toFixed(2)+'%';
console.log('Strategy | Total | CAGR | MaxDD | Trades | Win | Time invested | Total at 30bps | 2021–2025 | From 2022 | Without one asset (min/max)');
const report = [];
for (const rule of ['hold','trend','breakout','consensus','limited'] as const) {
  const r = replay(markets,rule);
  const stress = replay(markets,rule,30);
  let prior = 1;
  const years = [2021,2022,2023,2024,2025].map(year => {
    const value = r.curve[(Date.UTC(year+1,0,1)/1000-begin)/86400-1];
    const change = value/prior - 1;
    prior = value;
    return pct(change);
  });
  const omitted = symbols.map((symbol,i) => ({
    symbol, total: replay(markets.filter((_,j) => j !== i),rule).total
  })).sort((a,b) => a.total-b.total);
  const worst = omitted[0], best = omitted.at(-1)!;
  const from2022 = replay(markets,rule,15,100 + 365).total;
  report.push({ rule, years, total: pct(r.total), annual: pct(r.annual), drawdown: pct(r.drawdown),
    trades: r.trades, win: pct(r.wins/r.trades), stressed: pct(stress.total),
    from2022: pct(from2022), omitted: worst.symbol, without: pct(worst.total) });
  console.log(rule,pct(r.total),pct(r.annual),pct(r.drawdown),r.trades,pct(r.wins/r.trades),
    pct(r.exposure),pct(stress.total),years.join(' '),pct(from2022),
    worst.symbol,pct(worst.total),best.symbol,pct(best.total));
}

writeFileSync('src/components/live/research.json', JSON.stringify(report, null, 2) + '\n');
