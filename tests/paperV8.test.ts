import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FOUR_HOURS, PAPER_DAY_MS as day, PAPER_SYMBOLS, REPLAY_SYMBOLS, V6_REPLAY_SYMBOLS,
  V7_REPLAY_SYMBOLS, V8_REPLAY_SYMBOLS, type PaperPosition, type PaperSymbol } from '../shared/paperAccount';
import { allocate } from '../server/paper/allocation';
import { initialAccount, observe } from '../server/paper/portfolio';
import { PaperEngine } from '../server/paper/engine';
import type { Market } from '../server/paper/market';
import { participationWeight, profitFloorHit, TREND_ONLY, V8 } from '../server/paper/v8';
import { readV5Data } from '../scripts/v5Data';
import { comparisonRows, fillRows } from '../src/components/live/v8Csv';
import reports from '../src/components/live/v8Results.json';
import prior from '../src/components/live/v7Results.json';

const start = Date.UTC(2026, 0, 1);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b);
const round = (n: number) => +n.toFixed(2);
const policy = { sizingMode: 'v3' as const, evidence: [], v8: V8 };

function ticks(at: number, bullish = true): Market {
  const bars = Array.from({ length: 100 }, (_, i) => {
    const c = i === 99 ? 101.4 : 100 + Math.sin(i * 0.9) * 0.6;
    return { time: (start - (100 - i) * day) / 1000, open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 100000 };
  });
  return Object.fromEntries(PAPER_SYMBOLS.map(s => [s, {
    at, price: 101.4, bars, confirmation: { end: at - 1, open: bullish ? 100 : 102, close: 101.4 },
  }]));
}

test('breadth blends only on broad rallies before volatility and budget limits', () => {
  for (const [rising, stressed, weight] of [[5, 0, 1/3], [6, 0, 2/3], [7, 0, 1], [6, 1, 0]]) {
    const account = initialAccount();
    const a = account.assets[0];
    account.dailyRoute = { day: '2026-01-01', total: 7, rising, stressed, route: 'v1' };
    a.signal = 'BUY';
    a.selection = { strategy: 'breakout', signal: 'BUY', regime: 'RANGING_CHOP', adx: 0, atrPct: 8, atrRank: 50, reason: '' };
    allocate(account, ticks(start), [], start, undefined, 'v3', undefined, false, TREND_ONLY, true);
    near(a.allocation!.nominalWeight!, weight);
    near(a.allocation!.fraction, 0.2 * 0.5 * (0.75 + weight * 0.25));
    assert.equal(participationWeight({ ...account.dailyRoute, route: 'defense' }), 0);
    assert.equal(participationWeight({ ...account.dailyRoute, route: 'v3' }), 0);
    allocate(account, ticks(start), [], start, undefined, 'v3', undefined, false, TREND_ONLY);
    near(a.allocation!.fraction, 0.1);
    assert.equal(a.allocation!.nominalWeight, undefined);
  }
});

test('V8 protects one third of observed gains from 15%, never lowers its stop or trails reversions', () => {
  for (const plan of ['breakout', 'trend'] as const) {
    const p: PaperPosition = { plan, entry: 100, quantity: 1, cost: 100, openedAt: start };
    assert.equal(profitFloorHit(p, 114.99), false);
    assert.equal(p.trailingStop, undefined);
    assert.equal(profitFloorHit(p, 115), false);
    near(Number(p.trailingStop), 105);
    assert.equal(profitFloorHit(p, 130), false);
    assert.equal(profitFloorHit(p, 111), false);
    near(Number(p.trailingStop), 110);
    assert.equal(profitFloorHit(p, 110), true);
    assert.equal(profitFloorHit({ ...p, plan: 'reversion' }, 105), false);
  }
});

test('V8 rejects incompatible policies, ignores stale highs and executes a gap exit at the quote while halted', () => {
  const a = initialAccount();
  a.systemState = 'PAPER';
  assert.throws(() => observe(a, ticks(start), start, () => {}, { ...policy, v7: TREND_ONLY }), /V8/);
  assert.throws(() => observe(a, ticks(start), start, () => {}, { ...policy, sizingMode: 'v2' }), /V8/);
  observe(a, ticks(start), start, () => {}, policy);
  assert.equal(a.assets[0].position?.entry, 101.4);
  a.systemState = 'HALT';
  const later = start + FOUR_HOURS;
  observe(a, { BTCUSDT: { at: start, price: 200 } }, later, () => {}, policy);
  assert.equal(a.assets[0].position?.highWater, undefined);
  observe(a, { BTCUSDT: { at: later + 1, price: 131.4 } }, later + 1, () => {}, policy);
  near(a.assets[0].position!.trailingStop!, 111.4);
  observe(a, { BTCUSDT: { at: later + 2, price: 103 } }, later + 2, event => {
    if (event.action !== 'SELL') return;
    assert.equal(event.price, 103);
    assert.equal(event.trailing, true);
    near(event.stopPrice!, 111.4);
  }, policy);
  assert.equal(a.closed, 1);
  assert.equal(a.assets[0].position, null);
});

test('V8 and trend-only accounts cancel waiting buys across an operator halt and restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-v8-'));
  let now = start;
  const make = () => new PaperEngine(join(dir, 'test.db'), async at => ticks(at, at !== start), () => now);
  let engine = make();
  t.after(() => { engine.close(); rmSync(dir, { recursive: true, force: true }); });
  engine.control('resume');
  await engine.poll();
  const first = engine.snapshot().comparison!.decisions[0];
  assert.equal(first.v8Allocation?.timing?.status, 'waiting');
  assert.equal(first.trendAllocation?.timing?.status, 'waiting');
  engine.control('kill-switch');
  engine.close();
  engine = make();
  engine.control('resume');
  now += FOUR_HOURS;
  await engine.poll();
  const trial = engine.snapshot().comparison!;
  assert.equal(trial.v8.positions, 0);
  assert.equal(trial.trend.positions, 0);
  assert.equal(trial.decisions[0].v8Allocation?.timing?.status, 'cancelled');
  assert.equal(trial.decisions[0].trendAllocation?.timing?.status, 'cancelled');
  near(trial.marks[0].v8, 10000);
  near(trial.marks[0].trend, 10000);
});

test('V8 SQLite restart preserves the armed floor and gaps execute once at the next fresh price', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-v8-stop-'));
  let now = start;
  let price = 131.4;
  const make = () => new PaperEngine(join(dir, 'trial.db'), async at =>
    at === start ? ticks(at) : { BTCUSDT: { at, price } }, () => now);
  let engine = make();
  t.after(() => { engine.close(); rmSync(dir, { recursive: true, force: true }); });
  engine.control('resume');
  await engine.poll();
  now += FOUR_HOURS;
  await engine.poll();
  near(engine.snapshot().comparison!.decisions[0].v8Position!.trailingStop!, 111.4);
  engine.close();
  engine = make();
  engine.control('kill-switch');
  price = 103;
  now += FOUR_HOURS;
  await engine.poll();
  now += 60000;
  await engine.poll();
  const snapshot = engine.snapshot().comparison!;
  const exits = snapshot.recent.filter(e => e.engine === 'v8' && e.action === 'SELL');
  assert.equal(exits.length, 1);
  assert.equal(exits[0].price, 103);
  assert.equal(snapshot.v8.closed, 1);
  assert.equal(snapshot.trend.closed, 0);
});

test('V8 reproduces the eight prior engines and the trend-only control in all nine shared cases', () => {
  assert.equal(reports.length, 11);
  for (const r of prior) {
    const current = reports.find(x => x.scenario === r.scenario)!;
    assert.deepEqual(current.dates, r.dates);
    for (const id of ['fixed','v1','v2','v3','v4','v5','v6','v7','trend']) {
      // Intervals are relative to a different target in each release.
      const { range, ...baseline } = r.results.find(x => x.id === id)!;
      const actual = current.results.find(x => x.id === id)!;
      for (const key of Object.keys(baseline) as (keyof typeof baseline)[]) {
        assert.deepEqual(actual[key], baseline[key], [r.scenario, id, key].join(' '));
      }
    }
  }
});

test('V8 fills reconstruct cash, observed peaks, exit floors, drawdown and daily Sharpe from the price grid', () => {
  const history = readV5Data(true, true, true);
  const baskets = [PAPER_SYMBOLS, REPLAY_SYMBOLS, V6_REPLAY_SYMBOLS, V7_REPLAY_SYMBOLS, V8_REPLAY_SYMBOLS];
  assert.equal(new Set(baskets.flat()).size, 35);
  for (const r of reports) {
    const symbols = baskets.find(b => b.join() === r.symbols.join())!;
    assert.ok(symbols);
    assert.equal(r.results.length, 12);
    const row = r.results.find(x => x.id === 'v8')!;
    type Fill = typeof r.fills[number];
    const positions = new Map<PaperSymbol, { buy: Fill; high: number }>();
    const returns: number[] = [];
    const pnl: number[] = [];
    let index = 0, cash = 10000, previous = cash, peak = cash, dd = 0, fees = 0;
    let entries = 0, gap = 0, protectedExits = 0, protectedPnl = 0, reduced = 0;
    function equity(m: Market) {
      let value = cash;
      for (const [s, p] of positions) value += p.buy.quantity * m[s]!.price;
      return value;
    }
    function mark(m: Market) {
      const value = equity(m);
      peak = Math.max(peak, value);
      dd = Math.max(dd, 100 * (1 - value / peak));
    }
    for (const { open, intermediate, close, warming } of history(symbols, r.scenario.startsWith('recent'))) {
      if (warming) continue;
      const budget = equity(open) * 0.05;
      let spent = 0;
      for (const m of [open, ...intermediate, close]) {
        const at = m[symbols[0]]!.at;
        for (const [s, p] of positions) p.high = Math.max(p.high, m[s]!.price);
        while (index < r.fills.length && Date.parse(r.fills[index].at) === at) {
          const f = r.fills[index++];
          const symbol = f.symbol as PaperSymbol;
          const quote = m[symbol]!;
          assert.equal(quote.price, f.price);
          const gross = f.price * f.quantity;
          near(f.fee, gross * r.bps / 10000);
          fees += f.fee;
          if (f.action === 'BUY') {
            assert.ok(!positions.has(symbol) && f.stressed < 4);
            assert.equal(f.route, f.rising >= 5 ? 'v1' : 'v3');
            assert.equal(f.reference, quote.bars!.at(-1)!.close);
            assert.equal(quote.confirmation!.end, at - 1);
            assert.ok(quote.confirmation!.close > quote.confirmation!.open);
            const diff = (f.price / f.reference! - 1) * 10000;
            assert.ok(Math.abs(diff) <= 200 + 1e-6);
            near(f.gapBps!, round(diff));
            gap += diff;
            entries++;
            if (f.route === 'v1') {
              const weight = f.stressed ? 0 : (f.rising - 4) / 3;
              near(f.nominalWeight!, weight);
              if (weight < 1) reduced++;
            } else assert.equal(f.nominalWeight, null);
            assert.ok(f.quality! > 0 && f.quality! <= 1);
            positions.set(symbol, { buy: f, high: f.price });
            spent += gross + f.fee;
            cash -= gross + f.fee;
          } else {
            assert.equal(f.action, 'SELL');
            const { buy, high } = positions.get(symbol)!;
            near(buy.quantity, f.quantity);
            assert.equal(buy.day, f.day);
            const net = gross - f.fee - buy.quantity * buy.price - buy.fee;
            near(f.pnl!, net);
            if (f.trailing) {
              assert.notEqual(buy.plan, 'reversion');
              near(f.highWater!, high);
              assert.ok(high >= buy.price * 1.15);
              near(f.stopPrice!, buy.price + (high - buy.price) / 3);
              assert.ok(f.price <= f.stopPrice! && f.price > buy.price * 0.95);
              protectedExits++;
              protectedPnl += net;
            }
            pnl.push(net);
            cash += gross - f.fee;
            positions.delete(symbol);
          }
        }
        // An armed floor may never be breached by a surviving position.
        for (const [s, { buy, high }] of positions) {
          if (buy.plan !== 'reversion' && high >= buy.price * 1.15)
            assert.ok(m[s]!.price > buy.price + (high - buy.price) / 3);
        }
        mark(m);
      }
      assert.ok(spent <= budget + 1e-6);
      returns.push(equity(close) / previous - 1);
      previous = equity(close);
    }
    assert.equal(index, r.fills.length);
    assert.equal(positions.size, row.open);
    assert.equal(pnl.length, row.closed);
    assert.equal(reduced, row.reduced);
    assert.equal(protectedExits, row.protectedExits);
    near(round(protectedPnl), row.protectedPnl);
    near(round(gap / entries), row.avgGapBps!);
    near(round(previous - 10000), row.net);
    near(round(fees), row.costs);
    near(round(dd), row.maxDrawdown);
    const avg = returns.reduce((s, x) => s + x, 0) / returns.length;
    const variance = returns.reduce((s, x) => s + (x - avg) ** 2, 0) / (returns.length - 1);
    near(round(avg * Math.sqrt(365.25 / variance)), row.sharpe);
    const top = pnl.filter(x => x > 0).sort((a, b) => b - a).slice(0, 5).reduce((s, x) => s + x, 0);
    near(round(top), row.top);
    near(round(pnl.reduce((s, x) => s + x, 0) - top), row.rest);
  }
});

test('published V8 CSVs match every panel export and the full replay', () => {
  const files = [
    ['v8-comparison.csv', comparisonRows(reports), 132],
    ['v8-fills.csv', fillRows(reports.filter(r => r.scenario === 'core')), 430],
    ['v8-all-fills.csv', fillRows(reports), 2944],
  ] as const;
  for (const [file, lines, count] of files) {
    assert.equal(lines.length, count + 1);
    assert.ok(lines.every(l => l.split(',').length === lines[0].split(',').length));
    assert.ok(readFileSync('reports/v8/' + file, 'utf8').replaceAll('\r\n','\n') === lines.join('\n') + '\n', file);
  }
});
