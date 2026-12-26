import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAPER_SYMBOLS, REPLAY_SYMBOLS, V6_REPLAY_SYMBOLS, V7_REPLAY_SYMBOLS,
  V8_REPLAY_SYMBOLS, V9_REPLAY_SYMBOLS, type PaperSymbol } from '../shared/paperAccount';
import { detectMarketRegime } from '../shared/regimeDetector';
import { readV5Data } from '../scripts/v5Data';
import type { Market } from '../server/paper/market';
import { comparisonRows, fillRows } from '../src/components/live/v9Csv';
import reports from '../src/components/live/v9Results.json';
import prior from '../src/components/live/v8Results.json';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b);
const round = (n: number) => +n.toFixed(2);

test('V9 replay preserves all nine older engines across eleven original scenarios', () => {
  assert.equal(new Set(reports.map(r => r.scenario)).size, 15);
  for (const r of prior) {
    const current = reports.find(x => x.scenario === r.scenario)!;
    assert.deepEqual(current.dates, r.dates);
    assert.deepEqual(current.symbols, r.symbols);
    assert.equal(current.bps, r.bps);
    assert.equal(current.depth, null);
    for (const id of ['fixed','v1','v2','v3','v4','v5','v6','v7','v8']) {
      const { range, ...baseline } = r.results.find(x => x.id === id)!;
      const actual: typeof reports[number]["results"][number] = current.results.find(x => x.id === id)!;
      for (const key of Object.keys(baseline) as (keyof typeof baseline)[]) {
        assert.deepEqual(actual[key], baseline[key], [r.scenario, id, key].join(' '));
      }
    }
  }
});

test('V9 reconstructs execution, decision limits, exits, exposure, risk and net returns from closed prices', () => {
  const replay = readV5Data(true, true, true, true);
  const baskets = [PAPER_SYMBOLS, REPLAY_SYMBOLS, V6_REPLAY_SYMBOLS, V7_REPLAY_SYMBOLS, V8_REPLAY_SYMBOLS, V9_REPLAY_SYMBOLS];
  assert.equal(new Set(baskets.flat()).size, 42);
  for (const r of reports) {
    const symbols = baskets.find(b => b.join() === r.symbols.join())!;
    assert.ok(symbols);
    assert.equal(r.results.length, 14);
    const row = r.results.find(x => x.id === 'v9')!;
    const depth = r.scenario === 'impact' ? 1 : r.scenario === 'thin' ? 0.01 : null;
    assert.equal(r.depth, depth);
    for (const x of r.results) assert.equal(x.slippage > 0, depth !== null);
    const positions = new Map<PaperSymbol, { buy: typeof r.fills[number]; high: number; floor: number }>();
    const returns: number[] = [];
    let cash = 10000, prev = cash, peak = cash, dd = 0, fees = 0, slip = 0, exposure = 0, index = 0;
    let protectedExits = 0, protectedPnl = 0, closed = 0, up = 0, down = 0;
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
    for (const { open, intermediate, close, warming } of replay(symbols, r.scenario.startsWith('recent'))) {
      if (warming) continue;
      let spent = 0, reserved = 0, base = 0;
      // Each market observation is independent of execution costs. Stops act on quotes.
      const strong = new Map<PaperSymbol, boolean>();
      for (const m of [open, ...intermediate, close]) {
        const at = m[symbols[0]]!.at;
        for (const [s, p] of positions) {
          p.high = Math.max(p.high, m[s]!.price);
          if (p.buy.plan === 'reversion' || p.high < p.buy.price * 1.15) continue;
          if (!strong.has(s)) {
            const regime = detectMarketRegime(open[s]!.bars!, { timeframe: '1d' });
            strong.set(s, regime.regime === 'TRENDING_BULL' && regime.adx14 >= 30);
          }
          p.floor = Math.max(p.floor, p.buy.price + (p.high - p.buy.price) * (strong.get(s) ? 0.25 : 0.5));
        }
        const begin = index;
        while (index < r.fills.length && Date.parse(r.fills[index].at) === at) index++;
        const fills = r.fills.slice(begin, index);
        function verify(f: typeof r.fills[number]) {
          const point = m[f.symbol as PaperSymbol]!;
          const yesterday = point.bars!.at(-1)!;
          const turnover = yesterday.close * yesterday.volume! * (depth ?? 1);
          near(f.quote, point.price);
          const notional = (f.action === 'BUY' ? f.price : f.quote) * f.quantity;
          const impact = depth ? Math.min(0.01, 0.0005 + Math.sqrt(notional / turnover) / 2) : 0;
          near(f.price, f.quote * (1 + (f.action === 'BUY' ? impact : -impact)));
          near(f.fee, (r.bps / 10000) * f.price * f.quantity);
          near(f.slippage, Math.abs(f.quote - f.price) * f.quantity);
          fees += f.fee;
          slip += f.slippage;
          return turnover;
        }
        for (const f of fills.filter(x => x.action === 'SELL')) {
          verify(f);
          const s = f.symbol as PaperSymbol;
          const { buy, high, floor } = positions.get(s)!;
          near(f.quantity, buy.quantity);
          const net = f.quantity * (f.price - buy.price) - f.fee - buy.fee;
          near(f.pnl!, net);
          if (f.trailing) {
            assert.ok(floor > 0 && f.quote <= floor && f.quote > buy.price * 0.95);
            near(f.highWater!, high);
            near(f.stopPrice!, floor);
            protectedPnl += net;
            protectedExits++;
          }
          cash += f.price * f.quantity - f.fee;
          closed++;
          positions.delete(s);
        }
        for (const [s, p] of positions) assert.ok(m[s]!.price > p.floor);
        mark(m);
        if (m === open) {
          base = equity(open);
          reserved = Math.max(0, Math.min(0.05 * base, 0.15 * base - (base - cash)));
        }
        for (const f of fills.filter(x => x.action === 'BUY')) {
          const turnover = verify(f);
          const s = f.symbol as PaperSymbol;
          const q = m[s]!;
          assert.equal(q.confirmation!.end, at - 1);
          assert.ok(q.confirmation!.close > q.confirmation!.open);
          near(f.reference!, q.bars!.at(-1)!.close);
          assert.ok(f.quote >= f.reference! * 0.98 && f.quote <= f.reference! * 1.02);
          assert.ok(!positions.has(s) && f.stressed < 4);
          assert.ok(f.rankWeight! >= 0.75 && f.rankWeight! <= 1.25 && Number.isFinite(f.priority));
          if (f.rankWeight! > 1) up++;
          if (f.rankWeight! < 1) down++;
          if (f.plan === 'trend') {
            const bars = q.bars!;
            const vols = bars.slice(-21, -1).map(b => b.volume!).sort((a, b) => a - b);
            assert.ok(f.reference! > Math.max(...bars.slice(-6, -1).map(b => b.close)));
            assert.ok(bars.at(-1)!.volume! >= (vols[9]+vols[10])/2);
          }
          const cost = f.quantity * f.price + f.fee;
          assert.ok(cost <= Math.min(0.03 * base, 0.001 * turnover) + 1e-6);
          spent += cost;
          cash -= cost;
          positions.set(s, { buy: f, high: f.price, floor: 0 });
          mark(m);
        }
      }
      assert.ok(spent <= reserved + 1e-6);
      const value = equity(close);
      returns.push(value / prev - 1);
      exposure += 1 - cash / value;
      prev = value;
    }
    assert.equal(index, r.fills.length);
    assert.equal(positions.size, row.open);
    assert.equal(closed, row.closed);
    assert.equal(up, row.promoted);
    assert.equal(down, row.reducedByRank);
    assert.equal(protectedExits, row.protectedExits);
    near(round(protectedPnl), row.protectedPnl);
    near(round(prev - 10000), row.net);
    near(round(fees), row.costs);
    near(round(slip), row.slippage);
    near(round(dd), row.maxDrawdown);
    near(round(100 * exposure / returns.length), row.exposure);
    const avg = returns.reduce((s,x) => s+x, 0) / returns.length;
    const variance = returns.reduce((s,x) => s + (x-avg)**2, 0) / (returns.length-1);
    near(round(avg * Math.sqrt(365.25 / variance)), row.sharpe);
  }
});

test('V9 exports every scenario, control and fill without stale CSV files', () => {
  const files = [
    ['v9-comparison.csv', comparisonRows(reports), 210],
    ['v9-fills.csv', fillRows(reports.filter(r => r.scenario === 'core')), reports[0].fills.length],
    ['v9-all-fills.csv', fillRows(reports), reports.reduce((sum, r) => sum + r.fills.length, 0)],
  ] as const;
  for (const [file, lines, count] of files) {
    assert.equal(lines.length, count + 1);
    const width = lines[0].split(',').length;
    assert.ok(lines.every(l => l.split(',').length === width));
    assert.ok(readFileSync('reports/v9/' + file, 'utf8').replaceAll('\r\n','\n') === lines.join('\n') + '\n', file);
  }
});
