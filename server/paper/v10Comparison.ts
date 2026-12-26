import type Database from 'better-sqlite3';
import {
  PAPER_SYMBOLS,
  V10_LIVE_ENGINES,
  type Outcome,
  type PaperAccount,
  type PaperEvent,
  type TrialStats,
  type V10LiveComparison,
  type V10LiveEngine,
  type V10LiveMark,
} from '../../shared/paperAccount';

export type PaperComparisonEvent = PaperEvent & { engine: V10LiveEngine };
import type { Market } from './market';
import { V9 } from './v9';
import { V10_BALANCED, V10_CONSERVATIVE } from './v10';
import { cancelEntries } from './v5';
import { trainingWindow } from './allocation';
import { initialAccount, observe, totals } from './portfolio';

const recentLimit = V10_LIVE_ENGINES.length * (PAPER_SYMBOLS.length + 3);

type V10TrialState = {
  startedAt: number;
  adaptive: PaperAccount;
  v9: PaperAccount;
  v10Cons: PaperAccount;
  v10Bal: PaperAccount;
  evidence: Outcome[];
  recent: V10LiveComparison['recent'];
};

function summarize(account: PaperAccount): TrialStats {
  return {
    equity: totals(account).equity,
    maxDrawdownPct: account.maxDrawdownPct,
    closed: account.closed,
    costs: account.costs,
    locked: account.dailyLock || account.weeklyLock,
    positions: account.assets.filter(asset => asset.position).length,
  };
}

// Dedicated isolated live comparison store for V10_CONSERVATIVE & V10_BALANCED side-by-side with V9.
// Uses its own tables (paper_trial_v10 & paper_trial_days_v10) so paper_trial_v1..v9 stay 100% untouched.
export class V10LiveComparisonStore {
  constructor(private db: Database.Database) {
    db.exec('CREATE TABLE IF NOT EXISTS paper_trial_v10 (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL)');
    db.exec(`CREATE TABLE IF NOT EXISTS paper_trial_days_v10 (
      day TEXT PRIMARY KEY,
      at INTEGER NOT NULL,
      mode TEXT NOT NULL,
      v9 REAL NOT NULL,
      v10Cons REAL NOT NULL,
      v10Bal REAL NOT NULL,
      route TEXT NOT NULL
    )`);
  }

  private read(): V10TrialState | undefined {
    const row = this.db.prepare('SELECT state FROM paper_trial_v10 WHERE id=1').get() as { state: string } | undefined;
    if (row) return JSON.parse(row.state);
  }

  step(
    market: Market,
    now: number,
    mode: PaperAccount['systemState'],
    haltEpoch = 0,
    onEvent?: (event: PaperComparisonEvent) => void,
  ) {
    if (mode === 'OFF') return;
    const emitted: PaperComparisonEvent[] = [];
    this.db.transaction(() => {
      const trial: V10TrialState = this.read() ?? {
        startedAt: now,
        adaptive: initialAccount(),
        v9: initialAccount(),
        v10Cons: initialAccount(),
        v10Bal: initialAccount(),
        evidence: [],
        recent: [],
      };
      if ((trial.v9.lastPoll ?? 0) >= now) return;

      for (const account of [trial.v9, trial.v10Cons, trial.v10Bal]) {
        if ((account.haltEpoch ?? 0) !== haltEpoch) cancelEntries(account);
        account.haltEpoch = haltEpoch;
      }

      const { from } = trainingWindow(now);
      trial.evidence = trial.evidence.filter(e => e.at >= from);

      // Step strictly causal V1 adaptive evidence ledger first.
      trial.adaptive.systemState = mode;
      observe(
        trial.adaptive,
        market,
        now,
        event => { if (event.outcome) trial.evidence.push(event.outcome); },
        { adaptive: true },
      );

      // Step V9, V10_CONSERVATIVE, and V10_BALANCED on the exact same market sample & prior-year evidence.
      const tracked: { id: V10LiveEngine; policy: Parameters<typeof observe>[4] }[] = [
        { id: 'v9', policy: { adaptive: true, evidence: trial.evidence, sizingMode: 'v3', v9: V9 } },
        { id: 'v10Cons', policy: { adaptive: true, evidence: trial.evidence, sizingMode: 'v3', v10: V10_CONSERVATIVE } },
        { id: 'v10Bal', policy: { adaptive: true, evidence: trial.evidence, sizingMode: 'v3', v10: V10_BALANCED } },
      ];

      for (const { id, policy } of tracked) {
        const account = trial[id];
        account.systemState = mode;
        observe(account, market, now, event => {
          const tagged = { ...event, engine: id };
          trial.recent.unshift(tagged);
          emitted.push(tagged);
        }, policy);
      }

      const allComplete =
        trial.adaptive.lastComplete === now &&
        V10_LIVE_ENGINES.every(id => trial[id].lastComplete === now);

      if (allComplete) {
        const vote = trial.v9.dailyRoute;
        if (
          !vote ||
          [trial.v10Cons, trial.v10Bal].some(
            a =>
              a.dailyRoute?.route !== vote.route ||
              a.dailyRoute.day !== vote.day ||
              a.dailyRoute.rising !== vote.rising ||
              a.dailyRoute.stressed !== vote.stressed,
          )
        ) {
          throw Error('Inconsistent V10 market routes');
        }
        this.db
          .prepare('INSERT OR REPLACE INTO paper_trial_days_v10(day,at,mode,v9,v10Cons,v10Bal,route) VALUES (?,?,?,?,?,?,?)')
          .run(
            trial.v9.day,
            now,
            mode,
            totals(trial.v9).equity,
            totals(trial.v10Cons).equity,
            totals(trial.v10Bal).equity,
            vote.route,
          );
      }

      trial.recent.length = Math.min(trial.recent.length, recentLimit);
      this.db.prepare('INSERT OR REPLACE INTO paper_trial_v10(id,state) VALUES (1,?)').run(JSON.stringify(trial));
    }).immediate();

    if (onEvent && emitted.length > 0) {
      for (const e of emitted) {
        try { onEvent(e); }
        catch { console.error('V10 live event listener failed; committed state preserved.'); }
      }
    }
  }

  snapshot(haltEpoch = 0): V10LiveComparison | undefined {
    const trial = this.read();
    if (!trial) return;
    for (const account of [trial.v9, trial.v10Cons, trial.v10Bal]) {
      if ((account.haltEpoch ?? 0) !== haltEpoch) cancelEntries(account);
    }
    const { until } = trainingWindow(trial.v9.lastPoll!);
    return {
      marks: (
        this.db
          .prepare('SELECT at,mode,v9,v10Cons,v10Bal,route FROM paper_trial_days_v10 ORDER BY day DESC LIMIT 366')
          .all() as V10LiveMark[]
      ).reverse(),
      startedAt: trial.startedAt,
      asOf: trial.v9.lastPoll!,
      v9: summarize(trial.v9),
      v10Cons: summarize(trial.v10Cons),
      v10Bal: summarize(trial.v10Bal),
      dailyRoute: trial.v9.dailyRoute,
      trainingCount: trial.evidence.filter(e => e.at < until).length,
      decisions: trial.v9.assets.map((asset, i) => ({
        symbol: asset.symbol,
        selection: asset.selection,
        v9Signal: trial.v9.assets[i].signal,
        v9Position: trial.v9.assets[i].position ?? undefined,
        v9Allocation: trial.v9.assets[i].allocation?.day === trial.v9.day ? trial.v9.assets[i].allocation : undefined,
        v10ConsSignal: trial.v10Cons.assets[i].signal,
        v10ConsPosition: trial.v10Cons.assets[i].position ?? undefined,
        v10ConsAllocation:
          trial.v10Cons.assets[i].allocation?.day === trial.v10Cons.day ? trial.v10Cons.assets[i].allocation : undefined,
        v10BalSignal: trial.v10Bal.assets[i].signal,
        v10BalPosition: trial.v10Bal.assets[i].position ?? undefined,
        v10BalAllocation:
          trial.v10Bal.assets[i].allocation?.day === trial.v10Bal.day ? trial.v10Bal.assets[i].allocation : undefined,
      })),
      recent: trial.recent,
    };
  }
}
