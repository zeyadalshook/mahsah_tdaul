import { readFileSync } from 'node:fs';
import { FOUR_HOURS, PAPER_DAY_MS as day, PAPER_SYMBOLS, REPLAY_SYMBOLS, V6_REPLAY_SYMBOLS, V7_REPLAY_SYMBOLS, type PaperSymbol } from '../shared/paperAccount';
import type { Market } from '../server/paper/market';
import { end, replayRange } from './paperHistory';
import { beginAlternate, readV4Data } from './v4Data';
import { endExclusive, source, validateRows } from './validationData';

const firstDay = Date.UTC(2021,11,31);
export function readV5Data(includeV6=false, includeV7=false) {
  const prior = readV4Data();
  const raw = JSON.parse(readFileSync('data/v5-markets.json','utf8'));
  if (raw.interval!=='4h' || raw.source!==source) throw Error('Unknown V5 data');
  const pairs = new Map<PaperSymbol,number[][]>();
  const daily = new Map<PaperSymbol,ReturnType<typeof prior.bars>>();
  const third = includeV6 ? JSON.parse(readFileSync('data/v6-markets.json','utf8')) : undefined;
  if(includeV6 && (third?.interval!=='4h' || third.source!==source)) throw Error('Unknown V6 data');
  const fourth = includeV7 ? JSON.parse(readFileSync('data/v7-markets.json','utf8')) : undefined;
  if(includeV7 && (fourth?.interval!=='4h' || fourth.source!==source)) throw Error('Unknown V7 data');
  const extraSymbols = [...(includeV6 ? V6_REPLAY_SYMBOLS : []), ...(includeV7 ? V7_REPLAY_SYMBOLS : [])];
  for (const s of [...PAPER_SYMBOLS,...REPLAY_SYMBOLS,...extraSymbols]) {
    const extra = extraSymbols.some(sym=>sym===s);
    const snapshot = V7_REPLAY_SYMBOLS.some(sym=>sym===s) ? fourth : extra ? third : raw;
    const rows: number[][] = snapshot.rows[s].prices;
    const core = PAPER_SYMBOLS.find(sym=>sym===s);
    const history = extra ? validateRows(snapshot.rows[s].daily,beginAlternate,endExclusive) : prior.bars(s).slice();
    if (core) {
      const bars = prior.coreFourHour(core);
      for(let i=0;i<bars.length;i+=6)
        rows.push([bars[i].time*1000,...bars.slice(i,i+6).flatMap(b=>[b.open,b.close])]);
    } else if (!extra) {
      history.push(...validateRows(raw.rows[s].extra,end,endExclusive));
    }
    const days = history.filter(b=>b.time*1000>=firstDay);
    if (rows.length!==(endExclusive-firstDay)/day || days.length!==rows.length) throw Error('Incomplete days '+s);
    rows.forEach((p,i)=>{
      const b=days[i];
      if (p.length!==13 || p[0]!==firstDay+i*day || p[0]!==b.time*1000 || p[1]!==b.open || p[12]!==b.close ||
          p.slice(1).some(v=>!Number.isFinite(v)||v<b.low||v>b.high)) throw Error('Misaligned intraday data '+s+' '+i);
    });
    daily.set(s,history);
    pairs.set(s,rows);
  }
  return function* markets(symbols: readonly PaperSymbol[], recent:boolean) {
    const begin = recent ? end : Date.UTC(2022,0,1);
    const from = Date.UTC(recent?2025:2021,0,1);
    const until = recent ? endExclusive : end;
    for (const {open,close,start} of replayRange(from,until,symbols,s=>daily.get(s)!)) {
      const ticks: Market[] = [open];
      for(const s of symbols) {
        const history = open[s]!.bars!;
        history.forEach(b=>Object.freeze(b));
        Object.freeze(history);
      }
      if (start>=begin) {
        const index=(start-firstDay)/day;
        for(let i=0;i<6;i++) {
          const at=start+i*FOUR_HOURS;
          const market:Market = i===0 ? open : {};
          for(const s of symbols) {
            const rows=pairs.get(s)!;
            const previous=rows[i===0 ? index-1 : index];
            const off=i===0 ? 11 : 2*i-1;
            market[s]={at, price:rows[index][1+2*i], bars:open[s]!.bars,
              confirmation:{end:at-1,open:previous[off],close:previous[off+1]}};
          }
          if (i) ticks.push(market);
        }
      }
      yield {open,close,start,warming:start<begin,intermediate:ticks.slice(1)};
    }
  };
}
