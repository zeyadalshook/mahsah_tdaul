import Database from 'better-sqlite3';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeAdx14 } from '../shared/regimeDetector';
import { PAPER_DAY_MS as day, PAPER_SYMBOLS, type PaperPosition } from '../shared/paperAccount';
import type { Market } from '../server/paper/market';
import { selectStrategy } from '../server/paper/selector';
import { PaperEngine } from '../server/paper/engine';
import { initialAccount, observe, totals } from '../server/paper/portfolio';

const midnight = Date.UTC(2025,0,6);
const now = midnight + 60_000;
type Pattern = 'bull' | 'bear' | 'range' | 'rebound' | 'crash' | 'breakout';
function series(pattern: Pattern, start = midnight) {
  return Array.from({length:100}, (_,i) => {
    let c = 100 + Math.sin(i*.9)*.6;
    if (pattern === 'bull') c = 100 + i*.4;
    if (pattern === 'bear') c = 200 - i*.4;
    if (pattern === 'crash' && i >= 95) c = 100 - 8*(i-94);
    if (pattern === 'breakout' && i === 99) c = 101.4;
    if (pattern === 'rebound' && i >= 98) c = i === 98 ? 98 : 99.5;
    return {time:(start-(100-i)*day)/1000,open:c,high:c+.5,low:c-.5,close:c};
  });
}
function market(pattern: Pattern, at = now, price = 140): Market {
  const bars = series(pattern, at-at%day);
  return Object.fromEntries(PAPER_SYMBOLS.map(symbol => [symbol,{price,at,bars}]));
}
const held: PaperPosition = {quantity:1, cost:100, entry:100, plan:'reversion', openedAt:now-day};

test('ADX incorporates the first movement after Wilder initialization', () => {
  const bars = Array.from({length:17},(_,i) => ({
    open:100,close:100,high:i===15 ? 110 : 101, low:99,
  }));
  assert.ok(computeAdx14(bars).plusDi > 0);
});

test('regime selector routes confirmed trends, transitions, quiet ranges and volatility spikes', () => {
  const cases = [
    ['bull','TRENDING_BULL','trend','BUY'],
    ['breakout','RANGING_CHOP','breakout','BUY'],
    ['range','RANGING_CHOP','reversion','WAIT'],
    ['rebound','RANGING_CHOP','reversion','BUY'],
    ['bear','TRENDING_BEAR','cash','WAIT'],
    ['crash','HIGH_VOL_CRASH','cash','WAIT'],
  ] as const;
  for (const [kind,regime,plan,signal] of cases) {
    const r = selectStrategy(series(kind),null,now);
    assert.deepEqual([r.regime,r.strategy,r.signal],[regime,plan,signal]);
  }
});

test('no partial days, missing dates, non-finite prices or current-day candles enter indicators', () => {
  const bars = series('bull');
  assert.throws(() => selectStrategy(bars.slice(1),null,now));
  assert.throws(() => selectStrategy(series('bull',midnight+day),null,now));
  bars[12].time = bars[13].time;
  assert.throws(() => selectStrategy(bars,null,now));
  const bad = series('bear');
  bad[70].open = NaN;
  assert.throws(() => selectStrategy(bad,null,now));
  const a = initialAccount(), b = initialAccount();
  a.systemState = b.systemState = 'PAPER';
  observe(a,market('bull'),now,()=>{}, {adaptive:true});
  observe(b,market('bull',now,155),now,()=>{}, {adaptive:true});
  assert.deepEqual(a.assets[0].selection,b.assets[0].selection);
  assert.notEqual(a.assets[0].position?.entry,b.assets[0].position?.entry);
});

test('exit follows original plan after regime switch, with timeout and defensive exits', () => {
  assert.equal(selectStrategy(series('bull'),held,now).signal,'EXIT');
  assert.equal(selectStrategy(series('bull'),{...held,plan:'trend'},now).signal,'HOLD');
  assert.equal(selectStrategy(series('rebound'),held,now).signal,'HOLD');
  assert.equal(selectStrategy(series('rebound'),{...held, openedAt:now-10*day},now).signal,'EXIT');
  for (const kind of ['bear','crash'] as const)
    assert.equal(selectStrategy(series(kind),held,now).signal,'EXIT');
});

test('shadow comparison is independent, atomic across restarts and observes halt and stop exits',async t => {
  const dir = mkdtempSync(join(tmpdir(),'trial-'));
  let at=now, price=140;
  const open = () => new PaperEngine(join(dir,'portfolio.db'),async () => market('bull',at,price),()=>at);
  let engine = open();
  t.after(() => { engine.close(); rmSync(dir,{recursive:true,force:true}); });
  engine.control('resume');
  await engine.poll();
  const first = engine.snapshot();
  // This trend climbs by less than the prior high's wick, so the fixed strategy stays flat.
  assert.equal(first.comparison?.fixed.positions,0);
  assert.equal(first.comparison?.adaptive.positions,7);
  assert.equal(first.comparison?.fixed.equity,first.equity);
  assert.ok(first.comparison!.adaptive.costs > 0);
  assert.equal(first.events.some(e=>e.action==='BUY'),false);
  engine.close();
  engine = open();
  assert.deepEqual(engine.snapshot().comparison,first.comparison);
  await engine.poll();
  assert.equal(engine.snapshot().comparison?.recent.filter(event=>event.engine==='adaptive').length,7);
  engine.control('kill-switch');
  at += 60_000;
  price = 110;
  await engine.poll();
  const trial = engine.snapshot().comparison!;
  assert.equal(trial.adaptive.closed,7);
  assert.equal(trial.adaptive.locked,true);
  assert.equal(trial.fixed.locked,false);
  assert.equal(engine.snapshot().dailyLock,false);
  at += 7*day;
  await engine.poll();
  assert.equal(engine.snapshot().comparison?.adaptive.positions,0);
});

test('paired trials suspend entries until full price coverage returns',async t => {
  let at=now, ticks = market('breakout');
  delete ticks.SOLUSDT;
  const e = new PaperEngine(':memory:',async()=>ticks,()=>at);
  t.after(()=>e.close());
  e.control('resume');
  await e.poll();
  const trial = e.snapshot().comparison!;
  assert.equal(trial.fixed.positions,0);
  assert.equal(trial.adaptive.positions,0);
  assert.equal(trial.decisions.find(x=>x.symbol==='SOLUSDT')?.selection,undefined);
  ticks = market('breakout',++at);
  await e.poll();
  const s = e.snapshot();
  assert.equal(s.comparison?.fixed.positions,7);
  assert.equal(s.comparison?.adaptive.positions,7);
  assert.equal(s.comparison?.adaptive.equity,s.equity);
  assert.equal(s.comparison?.fixed.equity,s.equity);
});

test('identical trades have identical costs and size under both policies, including stress fees', () => {
  for (const cost of [0.0015,0.003]) {
    const accounts = [false,true].map(adaptive => {
      const a = initialAccount();
      a.systemState = 'PAPER';
      observe(a,market('breakout',now,100),now,()=>{},{adaptive,cost});
      observe(a,market('breakout',now+1,90),now+1,()=>{},{adaptive,cost});
      return a;
    });
    const expected = 8000 + 2000 * 0.9*(1-cost)/(1+cost);
    for (const a of accounts) assert.ok(Math.abs(totals(a).equity-expected)<1e-8);
    assert.equal(accounts[0].costs,accounts[1].costs);
  }
});

test('upgrading an existing paper account starts fresh comparison portfolios without inheriting old gains', async t => {
  const dir = mkdtempSync(join(tmpdir(),'upgrade-'));
  const file = join(dir,'old.db');
  const db = new Database(file);
  const old = initialAccount();
  old.systemState = 'PAPER';
  old.lastHeartbeatTime = now;
  old.assets[0].cash += 1000;
  old.realized = 1000;
  old.closed = 5;
  db.exec('CREATE TABLE paper_account_v1(id INTEGER PRIMARY KEY, state TEXT NOT NULL)');
  db.prepare('INSERT INTO paper_account_v1 VALUES(1,?)').run(JSON.stringify(old));
  db.close();
  const e = new PaperEngine(file,async()=>market('range'),()=>now);
  t.after(()=>{ e.close(); rmSync(dir,{recursive:true,force:true}); });
  await e.poll();
  const s = e.snapshot();
  assert.equal(s.closed,5);
  assert.equal(Math.round(s.equity),11000);
  assert.equal(Math.round(s.comparison!.fixed.equity),10000);
  assert.equal(Math.round(s.comparison!.adaptive.equity),10000);
  assert.equal(s.comparison?.fixed.closed,0);
  assert.equal(s.comparison?.adaptive.closed,0);
  for (const trial of [s.comparison!.v2,s.comparison!.v3,s.comparison!.v4,s.comparison!.v5,s.comparison!.v6,s.comparison!.v7,s.comparison!.trend,s.comparison!.v8,s.comparison!.v9,s.comparison!.fixedFloor]) {
    assert.equal(Math.round(trial.equity),10000);
    assert.equal(trial.closed,0);
  }
});

test('a failed trial transaction leaves all trial accounts unchanged and cannot roll back a main exit', async t => {
  const dir = mkdtempSync(join(tmpdir(),'isolated-'));
  const file = join(dir,'test.db');
  let at = now;
  const e = new PaperEngine(file,async()=>market('breakout',at,at===now ? 100 : 90),()=>at);
  const db = new Database(file);
  t.after(()=>{e.close(); db.close(); rmSync(dir,{recursive:true,force:true});});
  e.control('resume');
  await e.poll();
  const before = e.snapshot().comparison;
  db.exec("CREATE TRIGGER reject_trial BEFORE INSERT ON paper_trial_v9 BEGIN SELECT RAISE(ABORT,'test failure'); END;");
  const errors = t.mock.method(console,'error',()=>{});
  at++;
  await e.poll();
  assert.equal(errors.mock.callCount(),1);
  assert.deepEqual(e.snapshot().comparison,before);
  assert.equal(e.snapshot().closed,7);
});
