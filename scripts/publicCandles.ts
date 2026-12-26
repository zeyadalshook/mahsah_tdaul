import { setTimeout as wait } from 'node:timers/promises';
import { PAPER_DAY_MS as day } from '../shared/paperAccount';
import { source, validateRows } from './validationData';

export async function loadCandles(symbol:string, first:number, until:number, span:number) {
  const rows: number[][] = [];
  for(let start=first;start<until;start+=1000*span){
    const stop = Math.min(until, start+1000*span);
    const url = new URL(source);
    url.search = new URLSearchParams({symbol,interval:span===day?'1d':'4h',
      startTime:String(start),endTime:String(stop-1),limit:String((stop-start)/span)}).toString();
    for(let attempt=0; ; attempt++){
      try {
        const r = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(18000)});
        if(!r.ok) throw Error(symbol+' HTTP '+r.status);
        const batch = await r.json();
        validateRows(batch,start,stop,span);
        rows.push(...batch.map((row:unknown[])=>row.slice(0,7).map(Number)));
        break;
      } catch (err) {
        if(attempt>=2) throw err;
        await wait(1000*(attempt+1));
      }
    }
  }
  console.log(symbol,rows.length);
  return rows;
}
