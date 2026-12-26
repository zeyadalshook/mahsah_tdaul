import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chooseRoute,V6} from '../server/paper/v6';
import {allocate} from '../server/paper/allocation';
import {initialAccount,observe} from '../server/paper/portfolio';
import type {Market} from '../server/paper/market';
import {PaperEngine} from '../server/paper/engine';
import {FOUR_HOURS as step,PAPER_DAY_MS as day,PAPER_SYMBOLS,REPLAY_SYMBOLS,V6_REPLAY_SYMBOLS,
  type PaperSymbol,type TrialMark} from '../shared/paperAccount';
import {pairedRanges} from '../scripts/pairedReturns';
import {readV5Data} from '../scripts/v5Data';
import {elapsedTrialDays} from '../src/components/live/trialExport';
import {detectMarketRegime} from '../shared/regimeDetector';
import type results from '../src/components/live/v6Results.json';

const start=Date.UTC(2026,0,1);
const policy={sizingMode:'v3' as const,evidence:[],v6:V6};
function ticks(at:number,rising=7,bull=true):Market {
  return Object.fromEntries(PAPER_SYMBOLS.map((s,j)=>{
    const bars=Array.from({length:100},(_,i)=>{
      const c=i===99 ? (j<rising ? 101.4 : 99.8) : 100+Math.sin(i*.9)*0.6;
      return {time:(at-at%day-(100-i)*day)/1000,open:c,high:c+.5,low:c-.5,close:c,volume:100000};
    });
    return [s,{price:101.4,at,bars,confirmation:{end:at-at%step-1,open:bull?100:102,close:101.4}}];
  }));
}
const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-6,a+' vs '+b);
function candidates(){
  const account=initialAccount();
  account.systemState='PAPER';
  account.day='2026-01-01';
  for(const a of account.assets){
    a.signal='BUY';
    a.selection={signal:'BUY',regime:'RANGING_CHOP',adx:15,atrPct:2,atrRank:50,strategy:'breakout',reason:''};
  }
  return account;
}

test('V6 uses closed breadth only, respects exact boundaries, and gives broad stress priority',()=>{
  const a=candidates();
  const m=ticks(start,5);
  assert.equal(chooseRoute(a,ticks(start,4),V6).route,'v3');
  assert.deepEqual(chooseRoute(a,m,V6),{route:'v1',rising:5,stressed:0,total:7,day:a.day});
  for (const q of Object.values(m)) q.price=1;
  assert.equal(chooseRoute(a,m,V6).route,'v1');
  for(const x of a.assets.slice(0,3)) x.selection!.regime='TRENDING_BEAR';
  assert.equal(chooseRoute(a,m,V6).route,'v1');
  a.assets[3].selection!.regime='HIGH_VOL_CRASH';
  assert.equal(chooseRoute(a,m,V6).route,'defense');
  a.assets.reverse();
  assert.equal(chooseRoute(a,m,V6).route,'defense');
  delete m.ETHUSDT;
  assert.throws(()=>chooseRoute(a,m,V6),/Incomplete/);
});

test('V1 route retains cooldown, missing volume, liquidity, ATR, correlation and total daily cap',()=>{
  const a=candidates(),m=ticks(start);
  a.dailyRoute=chooseRoute(a,m,V6);
  a.assets[0].lastExitDay='2025-12-31';
  m.ETHUSDT!.bars![99].volume=0;
  m.BNBUSDT!.bars![99].volume=1;
  m.SOLUSDT!.bars![99].volume=50000;
  a.assets[3].selection!.atrPct=8;
  allocate(a,m,[],start,undefined,'v3');
  const sizes=a.assets.map(x=>x.allocation!);
  assert.deepEqual(sizes.slice(0,3).map(s=>s.rejection),['cooldown','volume','liquidity']);
  assert.ok(sizes[3].correlated);
  assert.equal(sizes[3].volumeRatio,.5);
  near(sizes[3].fraction,.05);
  near(sizes[4].fraction,.1);
  near(a.assets.reduce((n,x)=>n+x.cash*x.allocation!.fraction,0),500);
  a.dailyRoute.route='v3';
  allocate(a,m,[],start,undefined,'v3');
  assert.equal(a.assets[3].allocation!.rejection,'volume');
  assert.ok(a.assets[4].allocation!.quality);
  a.dailyRoute.route='defense';
  allocate(a,m,[],start,undefined,'v3');
  assert.ok(a.assets.every(x=>x.allocation?.fraction===0 && x.allocation?.rejection==='defense'));
});

test('incomplete data cannot originate a decision and a late recovery cannot place orders',()=>{
  const a=initialAccount();
  a.systemState='PAPER';
  const partial=ticks(start);
  delete partial.SOLUSDT;
  observe(a,partial,start,()=>{},policy);
  const currentRoute=()=>a.dailyRoute;
  assert.equal(currentRoute(),undefined);
  observe(a,ticks(start+step),start+step,()=>{},policy);
  assert.equal(currentRoute()?.route,'v1');
  assert.ok(a.assets.every(x=>!x.position && !x.allocation?.timing));
  assert.throws(()=>observe(a,partial,start+day,()=>{},{...policy,v5:{timing:true}}),/V6/);
});

test('deferred V6 buys survive restart once and retain their entry route through a later market change',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'v6-'));
  let now=start;
  const make=()=>new PaperEngine(join(dir,'test.db'),async at=>ticks(at,at>=start+day?4:7,at!==start),()=>now);
  let engine=make();
  t.after(()=>{engine.close();rmSync(dir,{recursive:true,force:true});});
  engine.control('resume');
  await engine.poll();
  const snapshot=()=>engine.snapshot().comparison!;
  assert.equal(snapshot().v6.positions,0);
  assert.equal(snapshot().decisions[0].v6Allocation?.timing?.status,'waiting');
  engine.close();
  engine=make();
  now+=step;
  await engine.poll();
  now+=60000;
  await engine.poll();
  const x=snapshot();
  assert.equal(x.recent.filter(e=>e.engine==='v6' && e.action==='BUY').length,7);
  near(x.decisions.reduce((sum,d)=>sum+d.v6Position!.cost,0),500);
  assert.equal(x.marks[0].v6,x.v6.equity);
  assert.equal(x.marks[0].route,'v1');
  engine.control('heartbeat');
  now=start+day;
  await engine.poll();
  assert.equal(snapshot().dailyRoute?.route,'v3');
  assert.equal(snapshot().decisions[0].v6Position?.entryRoute?.route,'v1');
});

test('halt between polls cancels V6 entries and price-only exits remain available while halted',async t=>{
  let now=start;
  const e=new PaperEngine(':memory:',async at=>ticks(at,7,at!==start),()=>now);
  t.after(()=>e.close());
  e.control('resume');
  await e.poll();
  e.control('kill-switch');
  e.control('resume');
  now+=step;
  await e.poll();
  const snapshot=e.snapshot().comparison!;
  assert.equal(snapshot.v6.positions,0);
  assert.equal(snapshot.decisions[0].v6Allocation?.timing?.status,'cancelled');
  const a=initialAccount();
  a.systemState='PAPER';
  observe(a,ticks(start),start,()=>{},policy);
  assert.ok(a.assets[0].position);
  a.systemState='HALT';
  observe(a,{BTCUSDT:{at:now,price:90}},now,event=>{
    if(event.action==='SELL') assert.equal(event.entryRoute?.route,'v1');
  },policy);
  assert.equal(a.assets[0].position,null);
  assert.equal(a.closed,1);
});

test('paired block ranges use identical time blocks, compound returns and reject unmatched inputs',()=>{
  const values=Array.from({length:35},(_,i)=>Math.sin(i)*.01);
  const cases={v6:values,clone:values.slice(),other:values.map(v=>-v)};
  const r=pairedRanges(cases);
  assert.deepEqual(r.clone,{low:0,high:0});
  assert.deepEqual(r,pairedRanges(cases));
  const exact=pairedRanges({v6:[Math.log(1.1),Math.log(1.1)],flat:[0,0]});
  assert.deepEqual(exact.flat,{low:21,high:21});
  assert.throws(()=>pairedRanges({v6:values,other:[]}),/Unpaired/);
});

test('elapsed paper observations exclude the start day and today, flag gaps and retain halted marks',()=>{
  const marks=[0,1,3,4].map(i=>({at:start+i*day+500,mode:i===3?'HALT':'PAPER'} as TrialMark));
  const r=elapsedTrialDays(marks,start+1,start+4*day+1000);
  assert.deepEqual(r,{absent:1,days:2,halted:1,last:marks[2]});
});

const published:typeof results=JSON.parse(readFileSync('src/components/live/v6Results.json','utf8'));
test('all V5 benchmarks including timing-only reproduce in each overlapping scenario',()=>{
  const previous:typeof import('../src/components/live/v5Results.json')=JSON.parse(readFileSync('src/components/live/v5Results.json','utf8'));
  assert.equal(published.length,7);
  for(const p of previous){
    const r=published.find(x=>x.scenario===p.scenario)!;
    assert.deepEqual(r.dates,p.dates);
    for(const {cancelled,limited,trails,...row} of p.results.filter(x=>!['exit','budgets'].includes(x.id))){
      const {range,...current}=r.results.find(x=>x.id===row.id)!;
      assert.deepEqual(current,row);
    }
  }
});

test('all V6 fills reconcile to the route from closed candles, confirmed price, costs and account balance',()=>{
  const replay=readV5Data(true);
  for(const report of published){
    assert.equal(report.results.length,10);
    const result=report.results.find(r=>r.id==='v6')!;
    const group=report.scenario.toLowerCase();
    const symbols=group.includes('third')?V6_REPLAY_SYMBOLS:group.includes('alternate')?REPLAY_SYMBOLS:PAPER_SYMBOLS;
    assert.deepEqual(report.symbols,symbols);
    const positions=new Map<string,typeof report.fills[number]>();
    let cash=10000,fees=0,idx=0,delayed=0,previous='',switches=0;
    const counts={v1:0,v3:0,defense:0};
    for(const {open,start:at,close,intermediate,warming} of replay(symbols,group.startsWith('recent'))){
      if(warming) continue;
      let rising=0,stressed=0;
      for(const s of symbols){
        const bars=open[s]!.bars!;
        const reg=detectMarketRegime(bars,{timeframe:'1d'}).regime;
        if(reg==='TRENDING_BEAR'||reg==='HIGH_VOL_CRASH') stressed++;
        const closes=bars.map(b=>b.close);
        if(closes[99]>closes[79] && closes[99]>closes.slice(50).reduce((a,b)=>a+b)/50) rising++;
      }
      const route=stressed>=4?'defense':rising>=5?'v1':'v3';
      counts[route]++;
      if(previous && previous!==route) switches++;
      previous=route;
      const equity=cash+Array.from(positions.values()).reduce((n,x)=>n+x.quantity*open[x.symbol as PaperSymbol]!.price,0);
      let spent=0;
      while(idx<report.fills.length && Date.parse(report.fills[idx].at)<at+day){
        const f=report.fills[idx++];
        const time=Date.parse(f.at);
        const sample=[open,...intermediate,close].find(m=>m[symbols[0]]!.at===time)![f.symbol as PaperSymbol]!;
        assert.equal(sample.price,f.price);
        const gross=f.quantity*f.price;
        near(f.fee,gross*report.bps/10000);
        fees+=f.fee;
        if(f.action==='BUY'){
          assert.equal(positions.has(f.symbol),false);
          assert.equal(f.route,route);
          assert.notEqual(route,'defense');
          assert.equal(f.day,f.at.slice(0,10));
          assert.equal(f.rising,rising);
          assert.equal(f.stressed,stressed);
          assert.equal(sample.confirmation!.end,time-1);
          assert.ok(sample.confirmation!.close>sample.confirmation!.open);
          assert.equal(f.reference,sample.bars![99].close);
          assert.ok(f.price>=f.reference!*.98 && f.price<=f.reference!*1.02);
          if(time!==at) delayed++;
          positions.set(f.symbol,f);
          spent+=gross+f.fee;
          cash-=gross+f.fee;
        } else {
          const entry=positions.get(f.symbol)!;
          assert.equal(f.route,entry.route);
          assert.equal(f.day,entry.day);
          assert.equal(f.quantity,entry.quantity);
          near(f.pnl!,gross-f.fee-entry.price*entry.quantity-entry.fee);
          positions.delete(f.symbol);
          cash+=gross-f.fee;
        }
      }
      assert.ok(spent<=equity*.05+1e-6);
    }
    for(const k of ['v1','v3','defense'] as const) assert.equal(counts[k],report.routes[k].days);
    assert.equal(report.switches,switches);
    assert.equal(idx,report.fills.length);
    assert.equal(positions.size,0);
    assert.equal(delayed,result.delayed);
    near(+cash.toFixed(2),result.curve.at(-1)!);
    near(+fees.toFixed(2),result.costs);
  }
});
