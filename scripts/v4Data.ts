import { readFileSync } from 'node:fs';
import { PAPER_DAY_MS as day, PAPER_SYMBOLS, REPLAY_SYMBOLS, type PaperSymbol } from '../shared/paperAccount';
import { endExclusive, source, validateRows, validationData, firstCandle } from './validationData';
import { end } from './paperHistory';
import type { Bar } from '../shared/spotReplay';
import type { Market } from '../server/paper/market';

export const snapshotPath = 'data/v4-markets.json';
export const beginAlternate = Date.UTC(2021,0,1) - 100 * day;
export const step = day/6;

export function readV4Data() {
  const raw = JSON.parse(readFileSync(snapshotPath,'utf8'));
  if (raw.source !== source) throw Error('Unknown snapshot source');
  const daily = validationData();
  const series = new Map<PaperSymbol,Bar[]>();
  const intraday = new Map<PaperSymbol,Bar[]>();
  for (const symbol of REPLAY_SYMBOLS) {
    series.set(symbol, validateRows(raw.daily[symbol],beginAlternate,end));
  }
  for (const symbol of PAPER_SYMBOLS) {
    const prior: Bar[] = JSON.parse(readFileSync('data/'+symbol+'.json','utf8'));
    series.set(symbol,[...prior.filter(b=>b.time*1000<firstCandle), ...daily[symbol]]);
    const bars = validateRows(raw.fourHour[symbol],end,endExclusive,step);
    const days = daily[symbol].filter(b=>b.time*1000>=end);
    for (const [i,candle] of days.entries()) {
      const six = bars.slice(6*i,6*i+6);
      if (six[0].open!==candle.open || six[5].close!==candle.close ||
        Math.max(...six.map(b=>b.high))!==candle.high || Math.min(...six.map(b=>b.low))!==candle.low) {
        throw Error('Daily and 4h prices disagree for '+symbol+' at '+candle.time);
      }
    }
    intraday.set(symbol,bars);
  }
  return {
    coreFourHour: (symbol:typeof PAPER_SYMBOLS[number]) => intraday.get(symbol)!,
    bars: (symbol: PaperSymbol) => series.get(symbol)!,
    // A daily replay already samples midnight and the final close. Only
    // insert the five new prices, using exactly the prior closed daily history.
    extraCloses(open: Market,start: number): Market[] {
      if (start<end || start>=endExclusive || start%day) throw Error('Invalid 4h day');
      return Array.from({length:5},(_,i)=>{
        const m: Market = {};
        for(const s of PAPER_SYMBOLS) {
          const bar = intraday.get(s)![(start-end)/step+i];
          m[s] = {at:start+(i+1)*step-1, price:bar.close, bars:open[s]!.bars};
        }
        return m;
      });
    },
  };
}
