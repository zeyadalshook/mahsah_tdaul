import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAPER_DAY_MS as day, PAPER_SYMBOLS } from '../shared/paperAccount';
import { validationData, validateRows, expectedRows, evaluationStart, endExclusive, file, warmupStart } from '../scripts/validationData';
import { replayRange } from '../scripts/paperHistory';
import { trainingWindow } from '../server/paper/allocation';

test('new market snapshot rejects incomplete, misaligned and invalid OHLCV without backfilling',()=>{
  const input = JSON.parse(readFileSync(file,'utf8')).rows.BTCUSDT;
  assert.equal(validateRows(input).length,expectedRows);
  assert.throws(()=>validateRows(input.slice(1)));
  for(const [index,value] of [[0,input[1][0]],[6,input[0][6]+1],[2,1],[4,NaN],[5,0],[5,'none']]){
    const copy = structuredClone(input);
    copy[0][index]=value;
    assert.throws(()=>validateRows(copy));
  }
});

test('validation uses only preceding closed days and remains separate from the old research period',()=>{
  const input=validationData();
  assert.equal(trainingWindow(evaluationStart).from,warmupStart);
  assert.equal(trainingWindow(evaluationStart).until, Date.UTC(2026,9,1));
  assert.equal(evaluationStart,Date.UTC(2026,9,16));
  let n=0;
  for(const {open,close,start} of replayRange(evaluationStart,endExclusive,PAPER_SYMBOLS,s=>input[s])){
    assert.equal(start,evaluationStart+n*day);
    for(const s of PAPER_SYMBOLS){
      assert.equal(open[s]!.bars!.length,100);
      assert.equal(open[s]!.bars!.at(-1)!.time*1000,start-day);
      assert.equal(close[s]!.at,start+day-1);
      assert.equal(open[s]!.price,input[s][expectedRows-71+n].open);
    }
    n++;
  }
  assert.equal(n,71);
});

test('published V3 curves reconcile to equity, trade counts and prior development benchmarks',()=>{
  const results=JSON.parse(readFileSync('src/components/live/v3Results.json','utf8'));
  const baseline=JSON.parse(readFileSync('src/components/live/walkForward.json','utf8'));
  assert.equal(results.length,6);
  for(const r of results){
    const recent=r.period==='validation';
    assert.equal(r.curve.length,recent?72:49);
    assert.equal(r.curve.at(-1).date,r.last);
    assert.equal(r.entries,r.v3.closed+r.v3.open);
    assert.equal(Object.values<number>(r.regimes).reduce((sum,k)=>sum+k,0),r.days*r.symbols.length);
    for(const key of ['fixed','adaptive','v2','v3','neutral']){
      assert.equal(r.curve[0][key],10000);
      assert.equal(Math.round((r.curve.at(-1)[key]-10000)*100),Math.round(r[key].net*100));
      if (!recent && key!=='v3' && key!=='neutral'){
        const old=baseline.find((b:typeof r)=>b.bps===r.bps && b.symbols.length===r.symbols.length);
        assert.deepEqual(r.curve.map((p:Record<string,number>)=>p[key]),old[key].months);
      }
    }
  }
});
