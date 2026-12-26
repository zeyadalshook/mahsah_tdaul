import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { breakoutLevel, capEntry, estimateEdge, failedTrend, refineEntry, V7, V7_ENTRY_CAP } from '../server/paper/v7';
import { confirmEntry } from '../server/paper/v5';
import { initialAccount, observe } from '../server/paper/portfolio';
import type { Market } from '../server/paper/market';
import { PaperEngine } from '../server/paper/engine';
import {
  FOUR_HOURS as step, PAPER_DAY_MS as day, PAPER_SIZE, PAPER_SYMBOLS, REPLAY_SYMBOLS,
  V6_REPLAY_SYMBOLS, V7_REPLAY_SYMBOLS, type Allocation, type EntryTiming, type Outcome, type PaperPosition, type PaperSymbol,
} from '../shared/paperAccount';
import { readV5Data } from '../scripts/v5Data';
import { detectMarketRegime, computeEmaSeries } from '../shared/regimeDetector';
import type results from '../src/components/live/v7Results.json';
import { comparisonRows, fillRows } from '../src/components/live/v7Csv';

const start = Date.UTC(2026, 0, 1);
const policy = { sizingMode: 'v3' as const, evidence: [], v7: V7 };
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

function makeBars(at: number, custom?: (i: number) => { open: number; high: number; low: number; close: number; volume?: number }) {
  return Array.from({ length: 100 }, (_, i) => {
    const time = (at - (at % day) - (100 - i) * day) / 1000;
    if (custom) {
      const b = custom(i);
      return { time, volume: 100000, ...b };
    }
    const c = i === 99 ? 101.4 : 100 + Math.sin(i * 0.9) * 0.6;
    return { time, open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 100000 };
  });
}

function ticks(at: number, rising = 7, bull = true, price = 101.4): Market {
  return Object.fromEntries(PAPER_SYMBOLS.map((s, j) => {
    const bars = makeBars(at, i => {
      const c = i === 99 ? (j < rising ? 101.4 : 99.8) : 100 + Math.sin(i * 0.9) * 0.6;
      return { open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 100000 };
    });
    return [s, { price, at, bars, confirmation: { end: at - (at % step) - 1, open: bull ? 100 : 102, close: price } }];
  }));
}

function emptyAlloc(): Allocation {
  return { day: '2026-01-01', count: 0, mean: null, fraction: PAPER_SIZE, correlated: false, volumeRatio: 1 };
}

test('breakoutLevel excludes the signal candle and refineEntry rejects weak closes', () => {
  const bars = makeBars(start, i => {
    if (i === 99) return { open: 100, high: 110, low: 98, close: 103 }; // lower half (< 104)
    const c = 100 + (i === 85 ? 2 : 0);
    return { open: c, high: c + 0.5, low: c - 0.5, close: c };
  });
  assert.equal(breakoutLevel(bars), 102.5);
  const weak = emptyAlloc();
  refineEntry(weak, { regime: 'RANGING_CHOP', strategy: 'breakout', adx: 15, atrRank: 50, atrPct: 2, reason: '', signal: 'BUY' }, bars, [], { breakout: true }, 1);
  assert.equal(weak.rejection, 'weakBreakout');
  assert.equal(weak.fraction, 0);
  assert.equal(weak.breakoutLevel, 102.5);

  bars[99] = { ...bars[99], close: 104 }; // exactly midpoint of [98, 110]
  const ok = emptyAlloc();
  refineEntry(ok, { regime: 'RANGING_CHOP', strategy: 'breakout', adx: 15, atrRank: 50, atrPct: 2, reason: '', signal: 'BUY' }, bars, [], { breakout: true }, 1);
  assert.equal(ok.rejection, undefined);
  assert.equal(ok.fraction, PAPER_SIZE);
});

test('confirmEntry requires both 4h close and execution price strictly above breakoutLevel', () => {
  const timing: EntryTiming = { plan: 'breakout', status: 'waiting', reference: 104, breakoutLevel: 102.5 };
  assert.equal(confirmEntry(timing, { end: start - 1, open: 101, close: 102.5 }, start, start, 103), false);
  assert.equal(timing.reason, 'breakout');
  assert.equal(timing.status, 'waiting');
  assert.equal(confirmEntry(timing, { end: start + step - 1, open: 102, close: 103 }, start + step, start + step, 102.5), false);
  assert.equal(timing.reason, 'breakout');
  assert.equal(confirmEntry(timing, { end: start + 2 * step - 1, open: 102, close: 103 }, start + 2 * step, start + 2 * step, 103), true);
  assert.equal(timing.status, 'filled');

  const last = { plan: 'breakout' as const, status: 'waiting' as const, reference: 104, breakoutLevel: 102.5 };
  const endWindow = start + 5 * step;
  assert.equal(confirmEntry(last, { end: endWindow - 1, open: 101, close: 102 }, endWindow, endWindow, 103), false);
  assert.equal(last.status, 'expired');
});

test('trend entry filter checks close rise, rising EMA20, and 2*ATR distance', () => {
  const bullBars = makeBars(start, i => {
    const c = 100 + i * 0.5;
    return { open: c - 0.2, high: c + 0.5, low: c - 0.5, close: c };
  });
  const sig = { regime: 'TRENDING_BULL' as const, strategy: 'trend' as const, adx: 30, atrRank: 50, atrPct: 2, reason: '', signal: 'BUY' as const };
  const pass = emptyAlloc();
  refineEntry(pass, sig, bullBars, [], { trend: true }, 1);
  assert.equal(pass.rejection, undefined);

  // Overextended close (> EMA20 + 2 * close * atrPct/100)
  const stretched = bullBars.map(b => ({ ...b }));
  stretched[99] = { ...stretched[99], close: 165, high: 166 };
  const over = emptyAlloc();
  refineEntry(over, sig, stretched, [], { trend: true }, 1);
  assert.equal(over.rejection, 'weakTrend');
  assert.equal(over.fraction, 0);

  // Down close vs previous day
  const down = bullBars.map(b => ({ ...b }));
  down[99] = { ...down[99], close: down[98].close, high: down[98].close + 0.5 };
  const falling = emptyAlloc();
  refineEntry(falling, sig, down, [], { trend: true }, 1);
  assert.equal(falling.rejection, 'weakTrend');
});

test('failedTrend requires two closes below EMA20 after openedAt and final close below entry', () => {
  const bars = makeBars(start, i => {
    const c = i >= 98 ? 90 : 100 + (i % 2) * 0.1;
    return { open: c, high: c + 0.5, low: c - 0.5, close: c };
  });
  const ema = computeEmaSeries(bars.map(b => b.close), 20);
  assert.ok(bars[98].close < ema[98] && bars[99].close < ema[99]);
  const pos: PaperPosition = { plan: 'trend', quantity: 1, cost: 100, entry: 100, openedAt: start - 3 * day };
  assert.equal(failedTrend(pos, bars), true);
  assert.equal(failedTrend({ ...pos, plan: 'breakout' }, bars), false);
  assert.equal(failedTrend({ ...pos, entry: 89 }, bars), false);
  // First candle closed at start - day; opening at start - day must NOT count it.
  assert.equal(failedTrend({ ...pos, openedAt: start - day }, bars), false);
  assert.equal(failedTrend({ ...pos, openedAt: start - day - 1 }, bars), true);
});

test('estimateEdge clips returns, shrinks sparse samples, and capEntry enforces 1.5% equity cap', () => {
  const empty = estimateEdge([]);
  assert.equal(empty.expected, 0);
  near(empty.downside, 0.03);
  assert.equal(empty.factor, 1);

  const extreme: Outcome[] = [{ at: start - day, plan: 'breakout', regime: 'RANGING_CHOP', net: 100 }];
  const clipped = estimateEdge(extreme);
  near(clipped.expected, 0.2 / 13);
  assert.ok(clipped.factor > 1 && clipped.factor < 1.25);

  const losing: Outcome[] = Array.from({ length: 12 }, () => ({ at: start - day, plan: 'breakout', regime: 'RANGING_CHOP', net: -10 }));
  const down = estimateEdge(losing);
  near(down.expected, -0.1);
  assert.ok(down.factor < 1 && down.factor > 0.75);

  const size = emptyAlloc();
  capEntry(size, 2000, 10000);
  near(2000 * size.fraction, 10000 * V7_ENTRY_CAP);
  near(size.capScale!, 150 / 400);

  const small = { ...emptyAlloc(), fraction: 0.05 };
  capEntry(small, 2000, 10000);
  assert.equal(small.capScale, undefined);
  assert.equal(small.fraction, 0.05);
});

test('V7 sizing only uses settled matching V1 outcomes from the year before the quarter', () => {
  const decide = (evidence: Outcome[]) => {
    const account = initialAccount();
    account.systemState = 'PAPER';
    observe(account, ticks(start), start, () => {}, { ...policy, evidence });
    return account.assets[0];
  };
  const signal = decide([]).selection!;
  assert.equal(signal.strategy, 'breakout');
  const from = Date.UTC(2025, 0, 1);
  const first: Outcome = { at: from, plan: 'breakout', regime: signal.regime, net: -0.08 };
  const last = { ...first, at: start - 1, net: 0.03 };
  const size = decide([
    first, last,
    { ...first, at: from - 1 }, { ...first, at: start }, { ...first, at: start + day },
    { ...first, plan: 'trend' },
    { ...first, regime: signal.regime === 'TRENDING_BEAR' ? 'TRENDING_BULL' : 'TRENDING_BEAR' },
  ]).allocation!;
  assert.equal(size.count, 2);
  assert.deepEqual(size.edge, estimateEdge([first, last]));
  assert.ok(size.edge!.factor < 1);
});

test('V7 cancels pending buys on a halt even if the operator resumes between observations', async t => {
  let now = start;
  const engine = new PaperEngine(':memory:', async at => ticks(at, 7, at !== start), () => now);
  t.after(() => engine.close());
  engine.control('resume');
  await engine.poll();
  assert.equal(engine.snapshot().comparison!.decisions[0].v7Allocation?.timing?.status, 'waiting');
  engine.control('kill-switch');
  engine.control('resume');
  now += step;
  await engine.poll();
  const trial = engine.snapshot().comparison!;
  assert.equal(trial.v7.positions, 0);
  assert.equal(trial.decisions[0].v7Allocation?.timing?.status, 'cancelled');
});

test('V7 rejects incompatible policy combinations and enforces 1.5% cap in live deferred engine', async t => {
  const a = initialAccount();
  a.systemState = 'PAPER';
  assert.throws(() => observe(a, ticks(start), start, () => {}, { ...policy, v6: { routing: 'switch', timing: true } }), /V7/);
  assert.throws(() => observe(a, ticks(start), start, () => {}, { ...policy, sizingMode: 'v2' }), /V7/);

  const dir = mkdtempSync(join(tmpdir(), 'v7-'));
  let now = start;
  const make = () => new PaperEngine(join(dir, 'test.db'), async at => ticks(at, 7, at !== start, 101.4), () => now);
  let engine = make();
  t.after(() => { engine.close(); rmSync(dir, { recursive: true, force: true }); });
  engine.control('resume');
  await engine.poll();
  const s1 = engine.snapshot().comparison!;
  assert.equal(s1.v7.positions, 0);
  assert.equal(s1.decisions[0].v7Allocation?.timing?.status, 'waiting');
  assert.ok(s1.decisions[0].v7Allocation?.breakoutLevel != null);

  engine.close();
  engine = make();
  now += step;
  await engine.poll();
  now += 60000;
  await engine.poll();
  const s2 = engine.snapshot().comparison!;
  assert.equal(s2.v7.positions, 7);
  for (const d of s2.decisions) assert.ok(d.v7Position!.cost <= 150 + 1e-6);
  near(s2.decisions.reduce((n, d) => n + d.v7Position!.cost, 0), 500);
  assert.equal(s2.marks[0].v7, s2.v7.equity);
});

const published: typeof results = JSON.parse(readFileSync('src/components/live/v7Results.json', 'utf8'));

test('V7 downloadable CSVs match the panel and published evaluation', () => {
  const files = [
    ['v7-comparison.csv', comparisonRows(published), 108],
    ['v7-fills.csv', fillRows(published.filter(r => r.scenario === 'core')), 422],
    ['v7-all-fills.csv', fillRows(published), 2252],
  ] as const;
  for (const [name, rows, count] of files) {
    assert.equal(rows.length, count + 1);
    const width = rows[0].split(',').length;
    assert.ok(rows.every(row => row.split(',').length === width));
    const csv = readFileSync('reports/v7/' + name, 'utf8').replaceAll('\r\n', '\n');
    assert.ok(csv === rows.join('\n') + '\n', 'Stale ' + name + '. Run npm run paper:v7:report');
  }
});

test('all V6 benchmarks reproduce identically across all seven overlapping scenarios', () => {
  const v6Published: typeof import('../src/components/live/v6Results.json') = JSON.parse(
    readFileSync('src/components/live/v6Results.json', 'utf8'),
  );
  assert.equal(published.length, 9);
  for (const p of v6Published) {
    const r = published.find(x => x.scenario === p.scenario)!;
    assert.deepEqual(r.dates, p.dates);
    for (const prev of p.results.filter(x => ['fixed', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6'].includes(x.id))) {
      const curr = r.results.find(x => x.id === prev.id)!;
      assert.equal(curr.net, prev.net, `${p.scenario}:${prev.id} net`);
      assert.equal(curr.total, prev.total, `${p.scenario}:${prev.id} total`);
      assert.equal(curr.maxDrawdown, prev.maxDrawdown, `${p.scenario}:${prev.id} dd`);
      assert.equal(curr.sharpe, prev.sharpe, `${p.scenario}:${prev.id} sharpe`);
      assert.equal(curr.closed, prev.closed, `${p.scenario}:${prev.id} closed`);
      assert.equal(curr.costs, prev.costs, `${p.scenario}:${prev.id} costs`);
      assert.deepEqual(curr.curve, prev.curve, `${p.scenario}:${prev.id} curve`);
    }
  }
});

test('all V7 fills reconcile across all 9 scenarios including breakout level, caps, fees and concentration', () => {
  const replay = readV5Data(true, true);
  for (const report of published) {
    assert.equal(report.results.length, 12);
    const result = report.results.find(r => r.id === 'v7')!;
    const group = report.scenario.toLowerCase();
    const symbols = group.includes('fourth') ? V7_REPLAY_SYMBOLS
      : group.includes('third') ? V6_REPLAY_SYMBOLS
      : group.includes('alternate') ? REPLAY_SYMBOLS
      : PAPER_SYMBOLS;
    assert.deepEqual(report.symbols, symbols);
    const positions = new Map<string, typeof report.fills[number]>();
    const closesByDay = new Map<number, Market>();
    const trades: number[] = [];
    let cash = 10000, fees = 0, idx = 0, delayed = 0;

    for (const { open, start: at, close, intermediate, warming } of replay(symbols, group.startsWith('recent'))) {
      if (warming) continue;
      closesByDay.set(at, close);
      let rising = 0, stressed = 0;
      for (const s of symbols) {
        const bars = open[s]!.bars!;
        const reg = detectMarketRegime(bars, { timeframe: '1d' }).regime;
        if (reg === 'TRENDING_BEAR' || reg === 'HIGH_VOL_CRASH') stressed++;
        const closes = bars.map(b => b.close);
        if (closes[99] > closes[79] && closes[99] > closes.slice(50).reduce((a, b) => a + b) / 50) rising++;
      }
      const route = stressed >= 4 ? 'defense' : rising >= 5 ? 'v1' : 'v3';
      const equity = cash + Array.from(positions.values()).reduce((n, x) => n + x.quantity * open[x.symbol as PaperSymbol]!.price, 0);
      let spent = 0;
      while (idx < report.fills.length && Date.parse(report.fills[idx].at) < at + day) {
        const f = report.fills[idx++];
        const time = Date.parse(f.at);
        const sample = [open, ...intermediate, close].find(m => m[symbols[0]]!.at === time)![f.symbol as PaperSymbol]!;
        assert.equal(sample.price, f.price);
        const gross = f.quantity * f.price;
        near(f.fee, gross * report.bps / 10000);
        fees += f.fee;
        if (f.action === 'BUY') {
          assert.equal(positions.has(f.symbol), false);
          assert.equal(f.route, route);
          assert.notEqual(route, 'defense');
          assert.equal(sample.confirmation!.end, time - 1);
          assert.ok(sample.confirmation!.close > sample.confirmation!.open);
          assert.equal(f.reference, sample.bars![99].close);
          assert.ok(f.price >= f.reference! * 0.98 && f.price <= f.reference! * 1.02);
          if (f.plan === 'breakout') {
            assert.equal(f.level, Math.max(...sample.bars!.slice(79, 99).map(b => b.high)));
            assert.ok(f.price > f.level! && sample.confirmation!.close > f.level!);
          }
          assert.ok(f.factor != null && f.factor >= 0.75 && f.factor <= 1.25);
          assert.ok(gross + f.fee <= equity * V7_ENTRY_CAP + 1e-6);
          if (time !== at) delayed++;
          positions.set(f.symbol, f);
          spent += gross + f.fee;
          cash -= gross + f.fee;
        } else {
          const entry = positions.get(f.symbol)!;
          assert.equal(f.quantity, entry.quantity);
          const pnl = gross - f.fee - entry.price * entry.quantity - entry.fee;
          near(f.pnl!, pnl);
          trades.push(pnl);
          positions.delete(f.symbol);
          cash += gross - f.fee;
        }
      }
      assert.ok(spent <= equity * 0.05 + 1e-6);
    }
    assert.equal(idx, report.fills.length);
    assert.equal(positions.size, 0);
    assert.equal(delayed, result.delayed);
    // Reconstruct the diagnostic after replay, even for trades already closed.
    let examined = 0, failed = 0;
    for (const f of report.fills) {
      if (f.action !== 'BUY' || f.plan !== 'breakout') continue;
      const bought = Math.floor(Date.parse(f.at) / day) * day;
      const prices = [0, 1, 2].map(i => closesByDay.get(bought + i * day)?.[f.symbol as PaperSymbol]?.price);
      if (prices.some(price => price == null)) continue;
      examined++;
      if (prices.some(price => price! <= f.level!)) failed++;
    }
    assert.equal(result.examined, examined);
    assert.equal(result.failed, failed);
    assert.equal(result.failurePct, examined ? +(failed * 100 / examined).toFixed(2) : null);
    near(+cash.toFixed(2), result.curve.at(-1)!);
    near(+fees.toFixed(2), result.costs);
    const wins = trades.filter(p => p > 0).sort((a, b) => b - a);
    const grossWins = wins.reduce((s, n) => s + n, 0);
    const top = wins.slice(0, 5).reduce((s, n) => s + n, 0);
    const rest = trades.reduce((s, n) => s + n, 0) - top;
    near(result.grossWins, +grossWins.toFixed(2));
    near(result.top, +top.toFixed(2));
    near(result.rest, +rest.toFixed(2));
  }
});
