import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {allocate,evidenceFor,trainingWindow} from '../server/paper/allocation';
import {initialAccount,observe} from '../server/paper/portfolio';
import {closedDays,type Market} from '../server/paper/market';
import {PaperEngine} from '../server/paper/engine';
import {PAPER_DAY_MS as day, PAPER_SYMBOLS, type Outcome} from '../shared/paperAccount';

const april = Date.UTC(2025,3,1);
function bars(start = april) {
  return closedDays(Array.from({length:100},(_,i)=>{
    const at = start - (100-i)*day;
    const c = i===99 ? 101.4 : 100+Math.sin(i*.9)*0.6;
    return [at,c,c+0.5,c-0.5,c,'100000',at+day-1];
  }),start);
}
function ticks(at=april+10) {
  const b = bars(at-at%day);
  return Object.fromEntries(PAPER_SYMBOLS.map(s=>[s,{at,bars:b.map(row=>({...row})),price:101}])) as Market;
}
const past:Outcome={at:april-1,plan:'breakout',regime:'RANGING_CHOP',net:0.02};

test('quarterly learning is keyed by entry regime and plan, excluding current quarter, future and expired exits',()=>{
  const from = Date.UTC(2024,3,1);
  assert.deepEqual(trainingWindow(Date.UTC(2025,5,30)),{from,until:april});
  const items: Outcome[] = [past,{...past,at:from},{...past,at:from-1,net:-10},
    {...past,at:april,net:-1},{...past,at:april+200*day,net:5},
    {...past,plan:'trend',net:-10},{...past,regime:'TRENDING_BULL',net:-10}];
  for(const date of [april,april+75*day])
    assert.deepEqual(evidenceFor(items,past.plan,past.regime,date),{count:2,mean:0.02});
  assert.deepEqual(evidenceFor(items,past.plan,past.regime,Date.UTC(2025,6,1)),{count:2,mean:-0.49});
});

test('market loader preserves volume and weak or missing volume suppresses entries only in v2',()=>{
  for (const [volume,reason] of [[undefined,'volume'],[99999,'volume'],[1,'liquidity']] as const) {
    const m=ticks();
    const history=m.BTCUSDT!.bars!;
    assert.equal(history.at(-1)?.volume,100000);
    if(volume===1) history.forEach(b=>b.volume=1);
    history.at(-1)!.volume=volume;
    const a=initialAccount(), b=initialAccount();
    a.systemState=b.systemState='PAPER';
    observe(a,m,april+10,()=>{},{adaptive:true});
    observe(b,m,april+10,()=>{},{evidence:[]});
    assert.ok(a.assets[0].position);
    assert.equal(b.assets[0].position,null);
    assert.equal(b.assets[0].allocation?.rejection,reason);
  }
});

test('entry score blocks nonpositive outcomes after eight observations, with no same-quarter leakage',()=>{
  for(const [count,allowed] of [[7,true],[8,false]] as const) {
    const a=initialAccount(['BTCUSDT']);
    a.systemState='PAPER';
    const evidence = [...Array(count).fill({...past,net:-0.02}),{...past,at:april,net:100}];
    observe(a,ticks(),april+10,()=>{},{evidence});
    assert.equal(!!a.assets[0].position,allowed);
    assert.equal(a.assets[0].allocation?.count,count);
    assert.equal(a.assets[0].allocation?.rejection,allowed?undefined:'expectancy');
  }
});

test('size respects volatility and cluster limits irrespective of order, cooldown and cold start are separate',()=>{
  const a=initialAccount(['ETHUSDT','BTCUSDT']);
  const m=ticks();
  a.day='2025-04-01';
  for(const asset of a.assets){
    asset.selection={regime:'TRENDING_BULL',strategy:'trend',adx:30,atrRank:70,atrPct:8,reason:'',signal:'BUY'};
    asset.signal='BUY';
  }
  for(let i=0;i<2;i++) {
    a.assets.reverse();
    allocate(a,m,[],april+10);
    for(const asset of a.assets) assert.equal(asset.allocation?.fraction,0.025);
  }
  a.assets[0].lastExitDay='2025-03-31';
  a.assets[1].selection!.strategy='reversion';
  allocate(a,m,[],april+10);
  assert.equal(a.assets[0].allocation?.rejection,'cooldown');
  assert.equal(a.assets[1].allocation?.rejection,'sample');
  a.assets[0].lastExitDay='2025-03-29';
  allocate(a,m,[],april+10);
  assert.equal(a.assets[0].allocation?.fraction,0.05);
});

test('v2 keeps protective exits when data is incomplete and applies two-sided costs to entry-regime evidence',()=>{
  const a=initialAccount();
  a.systemState='PAPER';
  observe(a,ticks(),april+10,()=>{},{evidence:[]});
  assert.equal(a.assets[0].position?.plan,'breakout');
  a.systemState='HALT';
  const recorded:Outcome[]=[];
  observe(a,{BTCUSDT:{price:90,at:april+20}},april+20,e=>{if(e.outcome) recorded.push(e.outcome);},{evidence:[]});
  assert.equal(a.closed,1);
  assert.equal(recorded[0].regime,'RANGING_CHOP');
  assert.ok(Math.abs(recorded[0].net - (90/101*0.9985/1.0015-1))<1e-9);
});

test('upgrade retains old trial data and persists all trial accounts independently with no same-quarter training',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'paper2-')), file=join(dir,'paper.db');
  const db=new Database(file);
  db.exec("CREATE TABLE paper_trial_v1(id INTEGER PRIMARY KEY,state TEXT); INSERT INTO paper_trial_v1 VALUES(1,'archived')");
  db.exec("CREATE TABLE paper_trial_v2(id INTEGER PRIMARY KEY,state TEXT); INSERT INTO paper_trial_v2 VALUES(1,'previous')");
  db.exec("CREATE TABLE paper_trial_v3(id INTEGER PRIMARY KEY,state TEXT); INSERT INTO paper_trial_v3 VALUES(1,'earlier')");
  db.exec("CREATE TABLE paper_trial_v6(id INTEGER PRIMARY KEY,state TEXT); INSERT INTO paper_trial_v6 VALUES(1,'archived-v6')");
  db.exec("CREATE TABLE paper_trial_v7(id INTEGER PRIMARY KEY,state TEXT); INSERT INTO paper_trial_v7 VALUES(1,'archived-v7')");
  db.exec("CREATE TABLE paper_trial_v8(id INTEGER PRIMARY KEY,state TEXT); INSERT INTO paper_trial_v8 VALUES(1,'archived-v8')");
  db.exec("CREATE TABLE paper_trial_v5(id INTEGER PRIMARY KEY,state TEXT); INSERT INTO paper_trial_v5 VALUES(1,'archived-v5')");
  db.exec("CREATE TABLE paper_trial_v4(id INTEGER PRIMARY KEY,state TEXT); INSERT INTO paper_trial_v4 VALUES(1,'archived-v4')");
  let at=april+10;
  const engine=()=>new PaperEngine(file,async()=>ticks(at),()=>at);
  let e=engine();
  t.after(()=>{e.close();db.close();rmSync(dir,{recursive:true,force:true});});
  e.control('resume');
  await e.poll();
  const snapshot=e.snapshot().comparison!;
  assert.equal(snapshot.v2.positions,7);
  assert.equal(snapshot.v3.positions,7);
  assert.equal(snapshot.v4.positions,7);
  assert.equal(snapshot.v5.positions,0);
  assert.equal(snapshot.v6.positions,0);
  assert.equal(snapshot.v7.positions,0);
  assert.equal(snapshot.v8.positions,0);
  assert.equal(snapshot.v9.positions,0);
  assert.equal(snapshot.fixedFloor.positions,0);
  assert.equal(snapshot.trend.positions,0);
  assert.equal(snapshot.decisions[0].v8Allocation?.timing?.reason,'missing');
  assert.equal(snapshot.decisions[0].v9Allocation?.timing?.reason,'missing');
  assert.equal(snapshot.decisions[0].fixedFloorAllocation?.timing?.reason,'missing');
  assert.equal(snapshot.decisions[0].trendAllocation?.timing?.reason,'missing');
  assert.equal(snapshot.decisions[0].v7Allocation?.timing?.reason,'missing');
  assert.equal(snapshot.decisions[0].v6Allocation?.timing?.reason,'missing');
  assert.equal(snapshot.decisions[0].v5Allocation?.timing?.reason,'missing');
  assert.equal(snapshot.planBudgets.length,3);
  assert.ok(snapshot.decisions[0].strength);
  assert.ok(snapshot.decisions[0].v4Allocation?.quality);
  assert.equal(snapshot.decisions[0].v3Allocation?.quality,0.75);
  assert.ok(snapshot.v3.costs < snapshot.v2.costs);
  assert.equal(snapshot.decisions[0].v2Allocation?.fraction,0.1);
  assert.equal(snapshot.trainingCount,0);
  e.close();
  e=engine();
  assert.deepEqual(e.snapshot().comparison,snapshot);
  assert.deepEqual(db.prepare('SELECT state FROM paper_trial_v1').get(),{state:'archived'});
  assert.deepEqual(db.prepare('SELECT state FROM paper_trial_v6').get(),{state:'archived-v6'});
  assert.deepEqual(db.prepare('SELECT state FROM paper_trial_v7').get(),{state:'archived-v7'});
  assert.deepEqual(db.prepare('SELECT state FROM paper_trial_v8').get(),{state:'archived-v8'});
  assert.deepEqual(db.prepare('SELECT state FROM paper_trial_v5').get(),{state:'archived-v5'});
  assert.deepEqual(db.prepare('SELECT state FROM paper_trial_v4').get(),{state:'archived-v4'});
  assert.deepEqual(db.prepare('SELECT state FROM paper_trial_v3').get(),{state:'earlier'});
  assert.deepEqual(db.prepare('SELECT state FROM paper_trial_v2').get(),{state:'previous'});
});

function candidate(outcomes: Outcome[], volume = 100000, strategy:'breakout'|'reversion' = 'breakout') {
  const account = initialAccount(['BTCUSDT']);
  const a = account.assets[0];
  a.selection = {regime:past.regime,strategy,adx:15,atrRank:25,atrPct:2,reason:'',signal:'BUY'};
  a.signal = 'BUY';
  const m = ticks();
  m.BTCUSDT!.bars!.at(-1)!.volume = volume;
  allocate(account,m,outcomes,april+10,undefined,'v3');
  return a.allocation!;
}

test('v3 scores sparse and negative plans continuously and ignores later or unrelated trades',()=>{
  const base = candidate([]);
  assert.equal(base.quality,0.75);
  assert.equal(candidate([],100000,'reversion').quality,0.75);
  const losses = Array(8).fill({...past,net:-0.05});
  const discounted = candidate(losses);
  assert.ok(discounted.fraction > 0 && discounted.quality! < base.quality!);
  assert.ok(candidate([past]).quality! > base.quality!);
  assert.ok(candidate(Array(8).fill(past)).quality! > candidate([past]).quality!);
  assert.deepEqual(discounted,candidate([...losses,{...past,at:april},{...past,at:april+day},
    {...past,regime:'TRENDING_BULL'},{...past,plan:'trend'},{...past,at:Date.UTC(2024,2,31)}]));
});

test('v3 clips both tails, bounds activity and preserves the hard volume rule',()=>{
  for (const sign of [-1,1]) {
    const r = candidate([{...past,net:100*sign}]);
    assert.equal(r.adjustedMean,0.2*sign/13);
    assert.equal(r.quality,candidate([{...past,net:0.2*sign}]).quality);
    assert.ok(r.quality! >= 0.5 && r.quality! <= 1);
  }
  assert.equal(candidate([],99999).rejection,'volume');
  assert.equal(candidate([],200000).quality,candidate([],900000).quality);
  assert.ok(candidate([],200000).quality! > candidate([]).quality!);
});

test('v3 allocates the daily budget by quality, independent of asset order, with fees included',()=>{
  const m = ticks();
  m.ETHUSDT!.bars!.at(-1)!.volume = 200000;
  const results = [PAPER_SYMBOLS,[...PAPER_SYMBOLS].reverse()].map(symbols=>{
    const a = initialAccount(symbols);
    a.systemState = 'PAPER';
    const events: number[] = [];
    const policy = {evidence:[],sizingMode:'v3' as const};
    observe(a,m,april+10,e=>{if(e.action==='BUY') events.push(e.allocation!.quality!);},policy);
    assert.equal(events.length,7);
    assert.ok(Math.abs(a.assets.reduce((s,asset)=>s+asset.position!.cost,0) - 500) < 1e-8);
    assert.ok(a.assets.every(asset=>asset.allocation?.correlated && asset.allocation.budgetScale! < 1));
    observe(a,ticks(april+20),april+20,e=>assert.notEqual(e.action,'BUY'),policy);
    return Object.fromEntries(a.assets.map(asset=>[asset.symbol,asset.position!.cost]));
  });
  assert.ok(results[0].ETHUSDT > results[0].BTCUSDT);
  for(const s of PAPER_SYMBOLS) assert.ok(Math.abs(results[0][s]-results[1][s]) < 1e-8);
});

test('v3 respects the entry lock and continues price-only protective exits',()=>{
  const a = initialAccount();
  a.systemState='PAPER';
  const policy = {evidence:[],sizingMode:'v3' as const};
  observe(a,ticks(),april+10,()=>{},policy);
  a.systemState='HALT';
  observe(a,{BTCUSDT:{at:april+20,price:85}},april+20,()=>{},policy);
  assert.equal(a.closed,1);
  assert.equal(a.assets[0].position,null);
  const next=april+4*day;
  observe(a,ticks(next),next,e=>assert.notEqual(e.action,'BUY'),policy);
  assert.equal(a.assets[0].position,null);
  assert.throws(()=>observe(a,ticks(next),next,()=>{},{sizingMode:'v3'}),/ledger/);
});

test('trial marks persist only the most recent complete poll per UTC day, including halted days',async t=>{
  let now=april+10;
  let complete=true;
  const engine=new PaperEngine(':memory:',async at=>complete?ticks(at):{},()=>now);
  t.after(()=>engine.close());
  engine.control('resume');
  const marks=()=>engine.snapshot().comparison!.marks;
  await engine.poll();
  now+=60000;
  await engine.poll();
  const first=marks();
  assert.equal(first.length,1);
  assert.equal(first[0].at,now);
  assert.equal(first[0].v3,engine.snapshot().comparison!.v3.equity);
  complete=false;
  now+=day;
  await engine.poll();
  assert.deepEqual(marks(),first);
  complete=true;
  now+=60000;
  await engine.poll();
  assert.equal(marks().length,2);
  assert.equal(marks()[1].mode,'HALT');
  assert.equal(marks()[1].at,now);
});
