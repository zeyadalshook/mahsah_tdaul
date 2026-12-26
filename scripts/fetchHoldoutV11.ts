import { existsSync, writeFileSync } from 'node:fs';
import {
  FOUR_HOURS,
  PAPER_DAY_MS as day,
  PAPER_SYMBOLS,
  REPLAY_SYMBOLS,
  V6_REPLAY_SYMBOLS,
  V7_REPLAY_SYMBOLS,
  V8_REPLAY_SYMBOLS,
  V9_REPLAY_SYMBOLS,
  V10_HOLDOUT_SYMBOLS,
  V11_HOLDOUT_FALLBACK_SYMBOLS,
  V11_HOLDOUT_SYMBOLS,
} from '../shared/paperAccount';
import { loadCandles } from './publicCandles';
import { endExclusive, source, validateRows } from './validationData';
import { beginAlternate } from './v4Data';

const start = Date.UTC(2021, 11, 31);
const file = 'data/v11-holdout-basket8.json';

const PRIOR_49 = new Set<string>([
  ...PAPER_SYMBOLS,
  ...REPLAY_SYMBOLS,
  ...V6_REPLAY_SYMBOLS,
  ...V7_REPLAY_SYMBOLS,
  ...V8_REPLAY_SYMBOLS,
  ...V9_REPLAY_SYMBOLS,
  ...V10_HOLDOUT_SYMBOLS,
]);

async function fetchAndVerifySymbol(symbol: string) {
  if (PRIOR_49.has(symbol)) {
    throw Error(`Holdout Basket 8 contamination: ${symbol} is already in Baskets 1-7`);
  }
  const daily = await loadCandles(symbol, beginAlternate, endExclusive, day);
  const bars = validateRows(daily, beginAlternate, endExclusive).filter(b => b.time * 1000 >= start);
  const candles = await loadCandles(symbol, start, endExclusive, FOUR_HOURS);
  const prices = bars.map((b, i) => {
    const six = candles.slice(i * 6, i * 6 + 6);
    if (
      six.length !== 6 ||
      six[0][0] !== b.time * 1000 ||
      six[0][1] !== b.open ||
      six[5][4] !== b.close ||
      Math.max(...six.map(r => r[2])) !== b.high ||
      Math.min(...six.map(r => r[3])) !== b.low
    ) {
      throw Error(`Daily and 4h prices disagree for ${symbol} at ${b.time}`);
    }
    return [b.time * 1000, ...six.flatMap(r => [r[1], r[4]])];
  });
  return { daily, prices };
}

async function main() {
  if (existsSync(file)) {
    throw Error(`Holdout Basket 8 already exists (${file}); refusing to overwrite frozen single-shot dataset.`);
  }
  if (Date.now() < endExclusive) throw Error('Unfinished evaluation period');

  const chosen: string[] = [];
  const rows: Record<string, { daily: number[][]; prices: number[][] }> = {};
  const substitutions: { dropped: string; reason: string; replacedWith: string }[] = [];
  const fallbackQueue = [...V11_HOLDOUT_FALLBACK_SYMBOLS];

  for (const primary of V11_HOLDOUT_SYMBOLS) {
    try {
      console.log(`Fetching primary Holdout Basket 8 symbol: ${primary}...`);
      rows[primary] = await fetchAndVerifySymbol(primary);
      chosen.push(primary);
      console.log(`  OK: ${primary} (${rows[primary].daily.length} daily, ${rows[primary].prices.length} 4h-days)`);
    } catch (err: any) {
      const reason = String(err?.message ?? err);
      console.warn(`  PRIMARY FAILED ${primary}: ${reason}`);
      let replaced = false;
      while (fallbackQueue.length > 0 && !replaced) {
        const candidate = fallbackQueue.shift()!;
        try {
          console.log(`  Trying pre-registered fallback: ${candidate}...`);
          rows[candidate] = await fetchAndVerifySymbol(candidate);
          chosen.push(candidate);
          substitutions.push({ dropped: primary, reason, replacedWith: candidate });
          console.log(`  OK FALLBACK: ${candidate}`);
          replaced = true;
        } catch (fbErr: any) {
          console.warn(`  FALLBACK FAILED ${candidate}: ${String(fbErr?.message ?? fbErr)}`);
        }
      }
      if (!replaced) throw Error(`Exhausted pre-registered fallbacks while replacing ${primary}`);
    }
  }

  writeFileSync(
    file,
    JSON.stringify({
      source,
      interval: '4h',
      fetchedAt: new Date().toISOString(),
      preregisteredPrimary: [...V11_HOLDOUT_SYMBOLS],
      symbols: chosen,
      substitutions,
      rows,
    }).replaceAll('],[', '],\n[') + '\n',
    { flag: 'wx' },
  );
  console.log(`\nSaved frozen Holdout Basket 8 snapshot to ${file} with symbols: ${chosen.join(', ')}`);
  if (substitutions.length) console.log('Substitutions:', substitutions);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
