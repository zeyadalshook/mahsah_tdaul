import type Database from 'better-sqlite3';
import {
  PAPER_SYMBOLS,
  V11_LIVE_ENGINES,
  type Outcome,
  type PaperAccount,
  type PaperEvent,
  type TrialStats,
  type V11LiveComparison,
  type V11LiveEngine,
  type V11LiveMark,
} from '../../shared/paperAccount';
import type { Market } from './market';
import { V9 } from './v9';
import { V10_BALANCED } from './v10';
import { V11_BALANCED, V11_CONSERVATIVE } from './v11';
import { cancelEntries } from './v5';
import { trainingWindow } from './allocation';
import { initialAccount, observe, totals } from './portfolio';

export type V11LiveEvent = PaperEvent & { engine: V11LiveEngine };
const recentLimit = V11_LIVE_ENGINES.length * (PAPER_SYMBOLS.length + 3);

type V11TrialState = {
  startedAt: number;
  adaptive: PaperAccount;
  v9: PaperAccount;
  v10Bal: PaperAccount;
  v11Cons: PaperAccount;
  v11Bal: PaperAccount;
  evidence: Outcome[];
  recent: V11LiveComparison['recent'];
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

// Isolated live comparison store for V11 All-Weather (paper_trial_v11 & paper_trial_days_v11).
// Never modifies or touches paper_trial_v1..v10 tables.
export class V11LiveComparisonStore {
  constructor(private db: Database.Database) {
    db.exec('CREATE TABLE IF NOT EXISTS paper_trial_v11 (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL)');
    db.exec(`CREATE TABLE IF NOT EXISTS paper_trial_days_v11 (
      day TEXT PRIMARY KEY,
      at INTEGER NOT NULL,
      mode TEXT NOT NULL,
      v9 REAL NOT NULL,
      v10Bal REAL NOT NULL,
      v11Cons REAL NOT NULL,
      v11Bal REAL NOT NULL,
      route TEXT NOT NULL
    )`);
  }

  private read(): V11TrialState | undefined {
    const row = this.db.prepare('SELECT state FROM paper_trial_v11 WHERE id=1').get() as { state: string } | undefined;
    if (row) return JSON.parse(row.state);
  }

  step(
    market: Market,
    now: number,
    mode: PaperAccount['systemState'],
    haltEpoch = 0,
    onEvent?: (event: V11LiveEvent) => void,
  ) {
    if (mode === 'OFF') return;
    const emitted: V11LiveEvent[] = [];
    this.db.transaction(() => {
      const trial: V11TrialState = this.read() ?? {
        startedAt: now,
        adaptive: initialAccount(),
        v9: initialAccount(),
        v10Bal: initialAccount(),
        v11Cons: initialAccount(),
        v11Bal: initialAccount(),
        evidence: [],
        recent: [],
      };
      if ((trial.v11Bal.lastPoll ?? 0) >= now) return;

      for (const account of [trial.v9, trial.v10Bal, trial.v11Cons, trial.v11Bal]) {
        if ((account.haltEpoch ?? 0) !== haltEpoch) cancelEntries(account);
        account.haltEpoch = haltEpoch;
      }

      const { from } = trainingWindow(now);
      trial.evidence = trial.evidence.filter(e => e.at >= from);

      trial.adaptive.systemState = mode;
      observe(
        trial.adaptive,
        market,
        now,
        event => { if (event.outcome) trial.evidence.push(event.outcome); },
        { adaptive: true },
      );

      const tracked: { id: V11LiveEngine; policy: Parameters<typeof observe>[4] }[] = [
        { id: 'v9', policy: { adaptive: true, evidence: trial.evidence, sizingMode: 'v3', v9: V9 } },
        { id: 'v10Bal', policy: { adaptive: true, evidence: trial.evidence, sizingMode: 'v3', v10: V10_BALANCED } },
        { id: 'v11Cons', policy: { adaptive: true, evidence: trial.evidence, sizingMode: 'v3', v11: V11_CONSERVATIVE } },
        { id: 'v11Bal', policy: { adaptive: true, evidence: trial.evidence, sizingMode: 'v3', v11: V11_BALANCED } },
      ];

      for (const { id, policy } of tracked) {
        const account = trial[id];
        account.systemState = mode;
        observe(account, market, now, event => {
          const tagged: V11LiveEvent = { ...event, engine: id };
          trial.recent.unshift(tagged);
          emitted.push(tagged);
        }, policy);
      }

      const allComplete =
        trial.adaptive.lastComplete === now &&
        V11_LIVE_ENGINES.every(id => trial[id].lastComplete === now);

      if (allComplete) {
        const vote = trial.v9.dailyRoute;
        if (
          !vote ||
          [trial.v10Bal, trial.v11Cons, trial.v11Bal].some(
            a =>
              a.dailyRoute?.route !== vote.route ||
              a.dailyRoute.day !== vote.day ||
              a.dailyRoute.rising !== vote.rising ||
              a.dailyRoute.stressed !== vote.stressed,
          )
        ) {
          throw Error('Inconsistent V11 market routes');
        }
        this.db
          .prepare('INSERT OR REPLACE INTO paper_trial_days_v11(day,at,mode,v9,v10Bal,v11Cons,v11Bal,route) VALUES (?,?,?,?,?,?,?,?)')
          .run(
            trial.v9.day,
            now,
            mode,
            totals(trial.v9).equity,
            totals(trial.v10Bal).equity,
            totals(trial.v11Cons).equity,
            totals(trial.v11Bal).equity,
            vote.route,
          );
      }

      trial.recent.length = Math.min(trial.recent.length, recentLimit);
      this.db.prepare('INSERT OR REPLACE INTO paper_trial_v11(id,state) VALUES (1,?)').run(JSON.stringify(trial));
    }).immediate();

    if (onEvent && emitted.length > 0) {
      for (const e of emitted) {
        try { onEvent(e); }
        catch { console.error('V11 live event listener failed; committed state preserved.'); }
      }
    }
  }

  snapshot(haltEpoch = 0): V11LiveComparison | undefined {
    const trial = this.read();
    if (!trial) return;
    for (const account of [trial.v9, trial.v10Bal, trial.v11Cons, trial.v11Bal]) {
      if ((account.haltEpoch ?? 0) !== haltEpoch) cancelEntries(account);
    }
    const { until } = trainingWindow(trial.v9.lastPoll!);
    return {
      marks: (
        this.db
          .prepare('SELECT at,mode,v9,v10Bal,v11Cons,v11Bal,route FROM paper_trial_days_v11 ORDER BY day DESC LIMIT 366')
          .all() as V11LiveMark[]
      ).reverse(),
      startedAt: trial.startedAt,
      asOf: trial.v9.lastPoll!,
      v9: summarize(trial.v9),
      v10Bal: summarize(trial.v10Bal),
      v11Cons: summarize(trial.v11Cons),
      v11Bal: summarize(trial.v11Bal),
      dailyRoute: trial.v9.dailyRoute,
      trainingCount: trial.evidence.filter(e => e.at < until).length,
      decisions: trial.v11Bal.assets.map((asset, i) => ({
        symbol: asset.symbol,
        selection: asset.selection,
        v11ConsSignal: trial.v11Cons.assets[i].signal,
        v11ConsPosition: trial.v11Cons.assets[i].position ?? undefined,
        v11ConsAllocation:
          trial.v11Cons.assets[i].allocation?.day === trial.v11Cons.day ? trial.v11Cons.assets[i].allocation : undefined,
        v11BalSignal: trial.v11Bal.assets[i].signal,
        v11BalPosition: trial.v11Bal.assets[i].position ?? undefined,
        v11BalAllocation:
          trial.v11Bal.assets[i].allocation?.day === trial.v11Bal.day ? trial.v11Bal.assets[i].allocation : undefined,
      })),
      recent: trial.recent,
    };
  }
}
