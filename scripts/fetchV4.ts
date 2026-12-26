import { existsSync, writeFileSync } from 'node:fs';
import { loadCandles as load } from './publicCandles';
import { PAPER_SYMBOLS, REPLAY_SYMBOLS, PAPER_DAY_MS as day } from '../shared/paperAccount';
import { source, endExclusive } from './validationData';
import { end } from './paperHistory';
import { snapshotPath, beginAlternate, step } from './v4Data';

if (existsSync(snapshotPath)) throw Error('Snapshot already exists. Run npm run paper:v4');
if (Date.now() < endExclusive) throw Error('Only completed candles can be used');

const daily: Record<string,number[][]> = {}, fourHour: Record<string,number[][]> = {};
for (const s of REPLAY_SYMBOLS) daily[s] = await load(s,beginAlternate,end,day);
for (const s of PAPER_SYMBOLS) fourHour[s] = await load(s,end,endExclusive,step);
writeFileSync(snapshotPath,JSON.stringify({source,daily,fourHour}).replaceAll('],[','],\n[')+'\n',{flag:'wx'});
