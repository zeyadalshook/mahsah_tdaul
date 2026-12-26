import { PAPER_DAY_MS as day, type TrialMark } from '../../../shared/paperAccount';

export function saveCsv(name: string, lines: string[]) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')],{type:'text/csv;charset=utf-8'}));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function exportTrial(rows: TrialMark[]) {
  saveCsv('paper-trial-v9.csv',[
    'observed_utc,mode,fixed_usdt,v1_usdt,v2_usdt,v3_usdt,v4_usdt,v5_usdt,v6_usdt,v7_usdt,v6_trend_usdt,v8_usdt,v9_usdt,v9_fixed_floor_usdt,market_route',
    ...rows.map(r => [new Date(r.at).toISOString(),r.mode,r.fixed,r.adaptive,r.v2,r.v3,r.v4,r.v5,r.v6,r.v7,r.trend,r.v8,r.v9,r.fixedFloor,r.route].join(',')),
  ]);
}

// Compare the last synchronized marks of elapsed UTC days. The day the
// server was started and the in-progress day cannot count as full days.
export function elapsedTrialDays(rows:TrialMark[], startedAt:number, now:number) {
  const today=Math.floor(now/day);
  const begin=Math.max(Math.floor(startedAt/day)+1,today-365);
  const elapsed=rows.filter(r=>r.at>=begin*day && r.at<today*day);
  const absent=Math.max(0,today-begin-elapsed.length);
  const halted=elapsed.filter(r=>r.mode==='HALT').length;
  const last=elapsed.at(-1);
  return {days:elapsed.length,absent,halted,last};
}
