import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {adaptiveStop, applyPlanLimits, confirmEntry, planWeights, V5} from '../server/paper/v5';
import {initialAccount,observe} from '../server/paper/portfolio';
import {PaperEngine} from '../server/paper/engine';
import {publicSpotReader,type Market} from '../server/paper/market';
import {FOUR_HOURS as step,PAPER_DAY_MS as day,PAPER_SYMBOLS,REPLAY_SYMBOLS,
  type EntryTiming,type Outcome,type PaperPosition,type Selection} from '../shared/paperAccount';
import {readV5Data} from '../scripts/v5Data';

const start=Date.UTC(2025,3,1);
const settings={evidence:[],sizingMode:'v3' as const,v5:V5};
const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-7,a+' vs '+b);
function tick(at:number,price=101.4,bull=true): Market {
  const bars=Array.from({length:100},(_,i)=>{
    const c=i===99 ? 101.4 : 100+Math.sin(i*.9)*0.6;
    return {time:(at-at%day-(100-i)*day)/1000,open:c,high:c+0.5,low:c-0.5,close:c,volume:100000};
  });
  return Object.fromEntries(PAPER_SYMBOLS.map(s=>[s,{price,at,bars,
    confirmation:{end:at-at%step-1,open:bull?100:102,close:101.4}}]));
}
const signal:Selection={strategy:'trend',signal:'BUY',atrPct:4,regime:'TRENDING_BULL',adx:30,reason:'',atrRank:40};
const held:PaperPosition={entry:100,openedAt:start-day,cost:400,quantity:4,plan:'trend'};

test('V5 widens the armed trail in strong markets, tightens on weakness and never lowers it',()=>{
  const pos={...held};
  assert.equal(adaptiveStop(pos,111,signal),false);
  assert.equal(pos.trailingStop,undefined);
  assert.equal(adaptiveStop(pos,112,signal),false);
  near(pos.trailingStop!,112*0.88);
  adaptiveStop(pos,125,signal);
  near(pos.trailingStop!,110);
  adaptiveStop(pos,123,{...signal,adx:19});
  near(pos.trailingStop!,115);
  adaptiveStop(pos,120,signal);
  near(pos.trailingStop!,115);
  assert.equal(adaptiveStop(pos,110),true);
  const rebound={...held,plan:'reversion' as const};
  assert.equal(adaptiveStop(rebound,140,signal),false);
  assert.equal(rebound.trailingStop,undefined);
});

test('V5 sells the full quantity at a real gap quote with no candle history or heartbeat',()=>{
  const a=initialAccount(['BTCUSDT']);
  a.systemState='HALT';
  a.assets[0].cash-=400;
  a.assets[0].position={...held,trailingStop:115};
  a.assets[0].price=120;
  let sold=0;
  observe(a,{BTCUSDT:{price:104,at:start}},start,e=>{
    if (e.action==='SELL') {
      sold++;
      assert.equal(e.trailing,true);
      assert.equal(e.quantity,4);
      assert.equal(e.price,104);
    }
  },settings);
  assert.equal(sold,1);
  assert.equal(a.closed,1);
});

test('plan limits use settled V1 trades in the prior year only and never exceed the total envelope',()=>{
  const from=Date.UTC(2024,3,1), until=start;
  const item:Outcome={at:from,plan:'trend',regime:'TRENDING_BULL',net:0.2};
  const window={from,until};
  const weights=planWeights([item,{...item,plan:'reversion',net:-0.1}],window);
  assert.deepEqual(weights,planWeights([{...item,net:500},{...item,plan:'reversion',net:-0.1},
    {...item,at:from-1},{...item,at:until},{...item,at:until+day}],window));
  assert.ok(weights[0].share>weights[1].share && weights[1].share>weights[2].share);
  near(weights.reduce((sum,p)=>sum+p.share,0),1);
  const a=initialAccount(['BTCUSDT','ETHUSDT','XRPUSDT']);
  a.assets[0].position={...held};
  a.assets[0].price=100;
  for(const b of a.assets.slice(1)){
    b.selection={...signal};
    b.allocation={day:'',count:0,mean:null,fraction:0.15,volumeRatio:1,correlated:false};
  }
  applyPlanLimits(a,10000,weights);
  const budget=a.planBudgets![0];
  near(a.assets.slice(1).reduce((n,b)=>n+b.cash*b.allocation!.fraction,0)+400,budget.limit);
  near(a.planBudgets!.reduce((n,p)=>n+p.limit,0),2000);
  a.assets[0].price=250;
  applyPlanLimits(a,10000,weights);
  assert.equal(a.assets[1].allocation?.rejection,'plan');
  assert.equal(a.assets[0].position!.quantity,4);
});

test('confirmation rejects missing, stale, future and out-of-window inputs without repeating a valid decision',()=>{
  const pending:EntryTiming={plan:'trend',status:'waiting',reference:100};
  const c={open:98,close:100,end:start-1};
  for(const bar of [undefined,{...c,end:start},{...c,end:start-step-1},{...c,open:NaN}])
    assert.equal(confirmEntry(pending,bar,start,start,100),false);
  assert.equal(confirmEntry(pending,c,start,start-1,100),false);
  assert.equal(confirmEntry(pending,c,start,start,103),false);
  assert.equal(pending.reason,'distance');
  assert.equal(confirmEntry(pending,c,start+100,start+100,101),false);
  const late=start+step+15*60000;
  assert.equal(confirmEntry(pending,{...c,end:start+step-1},late,late,101),false);
  const next=start+2*step;
  assert.equal(confirmEntry(pending,{...c,end:next-1},next,next,101),true);
  assert.equal(confirmEntry(pending,{...c,end:next-1},next,next,101),false);
});

test('V5 expiry and daily lock discard pending opportunities, a late startup cannot originate one',()=>{
  for(const reason of ['expiry','lock','late']){
    const a=initialAccount();
    a.systemState='PAPER';
    const at=reason==='late'?start+step:start;
    observe(a,tick(at,101,false),at,()=>{},settings);
    if(reason==='lock') a.dailyLock=true;
    if(reason==='expiry') {
      const last=start+step*5;
      observe(a,tick(last,101,false),last,()=>{},settings);
      assert.equal(a.assets[0].allocation?.timing?.status,'expired');
    }
    const next=reason==='expiry'?start+day-1:at+step;
    observe(a,tick(next),next,()=>{},settings);
    assert.ok(a.assets.every(b=>!b.position));
    if (reason==='lock') assert.equal(a.assets[0].allocation?.timing?.status,'cancelled');
  }
});

test('V5 pending decisions survive SQLite restart, execute only once and keep the shared 5% entry budget',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'paper-v5-'));
  let now=start;
  const make=()=>new PaperEngine(join(dir,'test.db'),async at=>tick(at,101.4,at>=start+step),()=>now);
  let e=make();
  t.after(()=>{e.close();rmSync(dir,{recursive:true,force:true});});
  e.control('resume');
  await e.poll();
  const before=e.snapshot().comparison!;
  assert.equal(before.v3.positions,7);
  assert.equal(before.v5.positions,0);
  assert.equal(before.decisions[0].v5Allocation?.timing?.status,'waiting');
  e.close();
  e=make();
  assert.deepEqual(e.snapshot().comparison,before);
  now+=step;
  await e.poll();
  now+=60000;
  await e.poll();
  const after=e.snapshot().comparison!;
  assert.equal(after.recent.filter(f=>f.engine==='v5'&&f.action==='BUY').length,7);
  assert.equal(after.v5.positions,7);
  near(after.decisions.reduce((sum,d)=>sum+d.v5Position!.cost,0),500);
  near(after.marks[0].v5,after.v5.equity);
});

test('HALT followed by immediate resume between polls cannot resurrect a deferred entry',async t=>{
  let now=start;
  const e=new PaperEngine(':memory:',async at=>tick(at,101.4,at!==start),()=>now);
  t.after(()=>e.close());
  e.control('resume');
  await e.poll();
  e.control('kill-switch');
  e.control('resume');
  now+=step;
  await e.poll();
  const trial=e.snapshot().comparison!;
  assert.equal(trial.v5.positions,0);
  assert.equal(trial.decisions[0].v5Allocation?.timing?.status,'cancelled');
});

test('invalid 4h response never masks a fresh spot price',async()=>{
  const read=publicSpotReader(async url=>String(url).includes('/trades?')?
    Response.json([{time:start,price:'123'}]):Response.json([[start,120,130,110,125,10,start+step-1]]));
  const m=await read(start);
  assert.equal(m.BTCUSDT?.price,123);
  assert.equal(m.BTCUSDT?.confirmation,undefined);
});

test('paper feed requests only the prior closed 4h candle and caches it within its window',async()=>{
  let count=0,at=start;
  const read=publicSpotReader(async url=>{
    const path=new URL(String(url));
    if(path.pathname.endsWith('/trades')) return Response.json([{time:at,price:100}]);
    if(path.searchParams.get('interval')!=='4h') return Response.json([]);
    count++;
    const end=Number(path.searchParams.get('endTime'));
    return Response.json([[end+1-step,'99','103','98','101','100',end]]);
  });
  const first=await read(at);
  assert.deepEqual(first.BTCUSDT?.confirmation,{open:99,close:101,end:start-1});
  at+=60000;
  await read(at);
  assert.equal(count,PAPER_SYMBOLS.length);
  at=start+step+20*60000;
  assert.equal((await read(at)).BTCUSDT?.confirmation,undefined);
  assert.equal(count,PAPER_SYMBOLS.length);
  at=start+2*step;
  assert.equal((await read(at)).BTCUSDT?.confirmation?.end,at-1);
  assert.equal(count,2*PAPER_SYMBOLS.length);
});

test('published V5 transactions use actual next opens and prior confirmations and reconcile to equity and charges',()=>{
  const reports=JSON.parse(readFileSync('src/components/live/v5Results.json','utf8'));
  assert.equal(reports.length,5);
  const history=readV5Data();
  for(const report of reports){
    assert.equal(report.results.length,9);
    const base=report.results.find((r:{id:string})=>r.id==='v3');
    assert.ok(Math.abs(base.net/2-report.cashControl.net)<=0.011);
    assert.ok(report.cashControl.maxDrawdown<=base.maxDrawdown);
    assert.ok(report.cashControl.exposure>0 && report.cashControl.exposure<base.exposure);
    const result=report.results.find((r:{id:string})=>r.id==='v5');
    const ticks=new Map<number,Market>();
    const symbols=report.scenario.toLowerCase().includes('alternate')?REPLAY_SYMBOLS:PAPER_SYMBOLS;
    const needed=new Set<number>(report.fills.map((f:{at:string})=>Date.parse(f.at)));
    for(const {warming,open,intermediate,close} of history(symbols,report.start.startsWith('2026'))){
      if(warming) continue;
      for(const m of [open,...intermediate,close]){
        const at=m[symbols[0]]!.at;
        if(needed.has(at)) ticks.set(at,m);
      }
    }
    const positions=new Map<string,number>();
    let cash=10000, fees=0, delayed=0;
    for(const f of report.fills){
      const at=Date.parse(f.at);
      const m=ticks.get(at)![f.symbol as keyof Market]!;
      assert.equal(m.price,f.price);
      const sign=f.action==='BUY'?1:-1;
      if(sign===1){
        assert.equal(at%step,0);
        assert.equal(m.confirmation!.end,at-1);
        assert.ok(m.confirmation!.close>m.confirmation!.open);
        assert.equal(m.bars!.at(-1)!.close,f.reference);
        assert.ok(f.price>=f.reference*0.98 && f.price<=f.reference*1.02);
        assert.equal(positions.has(f.symbol),false);
        positions.set(f.symbol,f.quantity);
        if(at%day) delayed++;
      } else {
        assert.equal(positions.get(f.symbol),f.quantity);
        positions.delete(f.symbol);
      }
      cash-=sign*f.quantity*f.price+f.fee;
      fees+=f.fee;
    }
    assert.equal(result.open,0);
    assert.equal(positions.size,0);
    assert.equal(delayed,result.delayed);
    near(Number(cash.toFixed(2)),result.curve.at(-1));
    near(Number(fees.toFixed(2)),result.costs);
  }
});
