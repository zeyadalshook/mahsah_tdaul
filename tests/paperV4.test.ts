import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialAccount, observe, totals } from '../server/paper/portfolio';
import { rankMarket, V4, weightedQuality } from '../server/paper/v4';
import { PaperEngine } from '../server/paper/engine';
import type { Market } from '../server/paper/market';
import { PAPER_DAY_MS as day, PAPER_SYMBOLS, type PaperEvent } from '../shared/paperAccount';
import { readV4Data, step } from '../scripts/v4Data';
import { end, replayRange } from '../scripts/paperHistory';

const wednesday = Date.UTC(2025,0,8);
const policy = {v4:V4,evidence:[],sizingMode:'v3' as const};
const near = (a:number,b:number) => assert.ok(Math.abs(a-b)<1e-8,a+' vs '+b);
function bars(at=wednesday) {
  return Array.from({length:100},(_,i)=>{
    const c = 100+Math.sin(i*.9)*.6;
    return {time:(at-(100-i)*day)/1000,open:c,high:c+.5,low:c-.5,close:c,volume:100000};
  });
}

test('weekly score uses the last Sunday and eight preceding closes, not the unfinished week',()=>{
  const b=bars();
  for (const row of b) row.close=100;
  b[97].close=90; // Sunday
  b[98].close=150;
  b[99].close=200;
  const a=initialAccount(['BTCUSDT']);
  const m={BTCUSDT:{price:1,at:wednesday,bars:b}};
  rankMarket(a,m,V4);
  near(a.assets[0].strength!.weeklyGap,-0.1);
  assert.equal(a.assets[0].strength!.weeklyFactor,0.5);
  b[99].close=40;
  rankMarket(a,m,V4);
  near(a.assets[0].strength!.weeklyGap,-0.1);
  b[97].close=100;
  rankMarket(a,m,V4);
  assert.equal(a.assets[0].strength!.weeklyFactor,1);
});

test('momentum mid-ranks are permutation invariant, use prior closes only and never bypass sleeve limits',()=>{
  const m: Market={};
  const a=initialAccount();
  for(const [i,s] of PAPER_SYMBOLS.entries()) {
    const b=bars();
    b[79].close=100; b[39].close=100;
    b[99].close=[125,125,120,110,105,100,90][i];
    m[s]={at:wednesday,price:i+1,bars:b};
  }
  for(let i=0;i<2;i++){
    a.assets.reverse();
    rankMarket(a,m,V4);
    const first=a.assets.find(x=>x.symbol==='BTCUSDT')!.strength!;
    assert.equal(first.rank,1.5);
    assert.equal(first.momentumFactor,1.25);
    assert.equal(first.momentum,0.25);
    assert.ok(weightedQuality(0.99,first)<=1);
    assert.equal(a.assets.find(x=>x.symbol==='XRPUSDT')!.strength!.momentumFactor,0.75);
    m.BTCUSDT!.price=50000;
  }
});

function position(costRate:number) {
  const a=initialAccount(['BTCUSDT']);
  a.systemState='HALT';
  const asset=a.assets[0];
  const cost=900*(1+costRate);
  asset.cash-=cost;
  a.costs=cost-900;
  asset.price=100;
  asset.position={entry:100,openedAt:wednesday-day,cost,quantity:9,plan:'trend',entryRegime:'TRENDING_BULL'};
  return a;
}

test('a partial sale never closes a trade or starts cooldown, and final pnl counts both legs and all fees',()=>{
  for(const cost of [0.0015,0.003]){
    const a=position(cost);
    const asset=a.assets[0];
    const events:PaperEvent[]=[];
    let t=wednesday;
    function tick(price:number) {
      t++;
      observe(a,{BTCUSDT:{price,at:t}},t,e=>events.push(e),{...policy,cost});
    }
    tick(109.99);
    assert.equal(asset.position?.partial,undefined);
    tick(110);
    tick(112);
    assert.equal(events.filter(e=>e.action==='PARTIAL').length,1);
    assert.equal(events.find(e=>e.action==='PARTIAL')!.outcome,undefined);
    assert.equal(a.closed,0);
    assert.equal(asset.lastExitDay,null);
    assert.equal(asset.position!.quantity,6);
    near(asset.position!.cost,600*(1+cost));
    near(asset.position!.trailingStop!,112*.94);
    tick(108);
    near(asset.position!.trailingStop!,112*.94);
    tick(101);
    const exit=events.find(e=>e.action==='SELL')!;
    assert.equal(exit.trailing,true);
    assert.equal(exit.price,101);
    assert.equal(exit.quantity,6);
    assert.equal(a.closed,1);
    const expected=(330+606)*(1-cost)-900*(1+cost);
    near(a.costs,(330+606+900)*cost);
    near(a.realized,expected);
    near(exit.tradePnl!,expected);
    near(exit.outcome!.net,expected/(900*(1+cost)));
    near(totals(a).equity,10000+expected);
    assert.equal(asset.lastExitDay,'2025-01-08');
  }
});

test('single-rule exits stay independent, skip stale quotes, and book a gap at the observed price',()=>{
  const a=position(0.0015);
  const events:PaperEvent[]=[];
  for (const [i,price] of [130,120,90].entries()){
    const now=wednesday+day+i;
    observe(a,{BTCUSDT:{at:i===0?wednesday:now,price}},now,e=>events.push(e),{...policy,v4:{trailing:true}});
  }
  const fills=events.filter(e=>e.action==='SELL'||e.action==='PARTIAL');
  assert.equal(fills.length,1);
  assert.equal(fills[0].quantity,9);
  assert.equal(fills[0].price,90);
  assert.equal(fills[0].trailing,undefined);
  const b=position(0.0015);
  for(const [i,price] of [120,105].entries()) {
    observe(b,{BTCUSDT:{at:wednesday+i,price}},wednesday+i,()=>{},{...policy,v4:{partial:true}});
  }
  assert.equal(b.assets[0].position?.quantity,6);
  assert.equal(b.assets[0].position?.trailingStop,undefined);
});

test('a simultaneous full strategy exit takes precedence over partial profit-taking',()=>{
  const a=position(0.0015);
  const events:PaperEvent[]=[];
  a.assets[0].position!.plan='reversion';
  a.assets[0].position!.openedAt=wednesday-11*day;
  observe(a,{BTCUSDT:{price:120,at:wednesday,bars:bars()}},wednesday,e=>events.push(e),policy);
  assert.equal(a.closed,1);
  assert.equal(events.filter(e=>e.action==='PARTIAL').length,0);
  assert.equal(events.find(e=>e.action==='SELL')?.quantity,9);
});

test('V4 paper restart preserves partial sale and stop, with risk exits still active when halted',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'v4-'));
  let at=wednesday, price=100;
  const read=async()=>{
    const b=bars();
    b[99]={...b[99],open:101.4,high:101.9,low:100.9,close:101.4};
    return Object.fromEntries(PAPER_SYMBOLS.map(s=>[s,{at,price,bars:b}]));
  };
  const make=()=>new PaperEngine(join(dir,'test.db'),read,()=>at);
  let e=make();
  t.after(()=>{e.close();rmSync(dir,{recursive:true,force:true});});
  e.control('resume');
  await e.poll();
  const first=e.snapshot().comparison!.decisions[0].v4Position!;
  price=120; at++;
  await e.poll();
  const before=e.snapshot().comparison!;
  assert.ok(before.decisions[0].v4Position!.partial);
  near(before.decisions[0].v4Position!.quantity,first.quantity*2/3);
  near(before.marks[0].v4,before.v4.equity);
  e.close();
  e=make();
  assert.deepEqual(e.snapshot().comparison,before);
  e.control('kill-switch');
  at++;
  await e.poll();
  near(e.snapshot().comparison!.decisions[0].v4Position!.quantity,first.quantity*2/3);
  price=111;at++;
  await e.poll();
  const after=e.snapshot().comparison!;
  assert.equal(after.v4.closed,7);
  assert.equal(after.v3.closed,0);
  assert.equal(after.marks.length,1);
  assert.equal(after.marks[0].mode,'HALT');
});

test('4h observations add five prices in chronological order with unchanged prior-day indicators',()=>{
  const data=readV4Data();
  const [{open,close}]=[...replayRange(end,end+day,PAPER_SYMBOLS,data.bars)];
  const extra=data.extraCloses(open,end);
  assert.equal(extra.length,5);
  for (const [i,m] of extra.entries()) {
    for(const s of PAPER_SYMBOLS) {
      assert.equal(m[s]!.at,end+(i+1)*step-1);
      assert.equal(m[s]!.bars,open[s]!.bars);
      assert.ok(m[s]!.at<close[s]!.at);
      assert.ok(m[s]!.price>0);
    }
  }
  assert.throws(()=>data.extraCloses(open,end-day));
});

test('V4 exports reconcile fill-level cash and fees to account equity in every scenario',()=>{
  const reports=JSON.parse(readFileSync('src/components/live/v4Results.json','utf8'));
  const v3=JSON.parse(readFileSync('src/components/live/v3Results.json','utf8'));
  assert.equal(reports.length,5);
  for (const [i,r] of reports.entries()){
    assert.equal(r.results.length,7);
    const base=r.results.find((item:{id:string})=>item.id==='v3');
    assert.ok(Math.abs(base.net/2-r.cashControl.net)<=0.011);
    assert.ok(r.cashControl.maxDrawdown<=base.maxDrawdown);
    assert.ok(r.cashControl.exposure>0 && r.cashControl.exposure<base.exposure);
    if(i<2) assert.deepEqual(r.results[1].curve,v3[3+i].curve.map((p:{v3:number})=>p.v3));
    const ledger=new Map<string,number>();
    let cash=10000,fees=0,closed=0,partials=0;
    for(const fill of r.fills){
      const sign=fill.action==='BUY' ? 1 : -1;
      cash-=sign*fill.price*fill.quantity+fill.fee;
      fees+=fill.fee;
      ledger.set(fill.symbol,(ledger.get(fill.symbol)??0)+sign*fill.quantity);
      if (fill.action==='SELL') closed++;
      if (fill.action==='PARTIAL') partials++;
      assert.ok(ledger.get(fill.symbol)! >= -1e-8);
    }
    const v=r.results.at(-1);
    assert.equal(v.id,'v4');
    assert.equal(v.partials,partials);
    assert.equal(v.closed,closed);
    assert.equal(v.curve.length,r.dates.length);
    for (const balance of ledger.values()) near(balance,0);
    near(Number(cash.toFixed(2)),v.curve.at(-1));
    near(Number(fees.toFixed(2)),v.costs);
  }
});
