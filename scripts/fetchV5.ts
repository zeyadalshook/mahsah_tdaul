import { existsSync, writeFileSync } from 'node:fs';
import { PAPER_DAY_MS as day, PAPER_SYMBOLS, REPLAY_SYMBOLS, type PaperSymbol } from '../shared/paperAccount';
import { loadCandles } from './publicCandles';
import { end } from './paperHistory';
import { endExclusive, source, validateRows } from './validationData';
import { readV4Data, step } from './v4Data';

const file = 'data/v5-markets.json';
if (existsSync(file) || Date.now()<endExclusive) throw Error('Existing snapshot or unfinished test period');
const prior = readV4Data();
const start = Date.UTC(2021,11,31);
const symbols: PaperSymbol[] = [...PAPER_SYMBOLS,...REPLAY_SYMBOLS];
async function fetchOne(symbol: PaperSymbol) {
  const alternate = REPLAY_SYMBOLS.some(s=>s===symbol);
  const stop = alternate ? endExclusive : end;
  const extra = alternate ? await loadCandles(symbol,end,endExclusive,day) : [];
  const daily = [...prior.bars(symbol),...(alternate ? validateRows(extra,end,endExclusive) : [])]
    .filter(b=>b.time*1000>=start && b.time*1000<stop);
  const raw = await loadCandles(symbol,start,stop,step);
  if (raw.length!==daily.length*6) throw Error('Invalid day count for '+symbol);
  // Retain only prices needed at replay time. Check the full six-candle OHLC
  // against daily bars before reducing each observation to an open/close pair.
  const prices = daily.map((b,i)=>{
    const six=raw.slice(i*6,i*6+6);
    if (six[0][0]!==b.time*1000 || six[0][1]!==b.open || six[5][4]!==b.close ||
        Math.max(...six.map(c=>c[2]))!==b.high || Math.min(...six.map(c=>c[3]))!==b.low)
      throw Error('Mismatched OHLC '+symbol+' '+new Date(b.time*1000).toISOString());
    return [b.time*1000,...six.flatMap(c=>[c[1],c[4]])];
  });
  return {prices,extra};
}
const rows:Partial<Record<PaperSymbol,Awaited<ReturnType<typeof fetchOne>>>>={};
for(let i=0;i<symbols.length;i+=4) {
  const group=symbols.slice(i,i+4);
  const batch=await Promise.all(group.map(fetchOne));
  group.forEach((s,j)=>{rows[s]=batch[j];});
}
writeFileSync(file,JSON.stringify({source,interval:'4h',rows}).replaceAll('],[','],\n[')+'\n',{flag:'wx'});
