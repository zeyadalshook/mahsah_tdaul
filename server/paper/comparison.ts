import type Database from 'better-sqlite3';
import type { Outcome, PaperAccount, PaperComparison, TrialMark, TrialStats } from '../../shared/paperAccount';
import type { Market } from './market';
import { V6 } from './v6';
import { V5, cancelEntries } from './v5';
import { V4 } from './v4';
import { trainingWindow } from './allocation';
import { initialAccount, observe, totals } from './portfolio';

type Trial = {
  startedAt: number;
  fixed: PaperAccount;
  adaptive: PaperAccount;
  v2: PaperAccount;
  v3: PaperAccount;
  v4: PaperAccount;
  v5: PaperAccount;
  v6: PaperAccount;
  evidence: Outcome[];
  recent: PaperComparison['recent'];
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

// All simulated portfolios start flat at the same time, even on upgraded installations.
// A new selector version must start a new trial instead of mixing experimental results.
export class PaperComparisonStore {
  constructor(private db: Database.Database) {
    db.exec('CREATE TABLE IF NOT EXISTS paper_trial_v6 (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL)');
    db.exec(`CREATE TABLE IF NOT EXISTS paper_trial_days_v6 (
      day TEXT PRIMARY KEY, at INTEGER NOT NULL, mode TEXT NOT NULL,
      fixed REAL NOT NULL, adaptive REAL NOT NULL, v2 REAL NOT NULL, v3 REAL NOT NULL, v4 REAL NOT NULL, v5 REAL NOT NULL,
      v6 REAL NOT NULL, route TEXT NOT NULL
    )`);
  }

  private read(): Trial | undefined {
    const row = this.db.prepare('SELECT state FROM paper_trial_v6 WHERE id=1').get() as {state:string} | undefined;
    if (row) return JSON.parse(row.state);
  }

  step(market: Market, now: number, mode: PaperAccount['systemState'], haltEpoch=0) {
    if (mode === 'OFF') return;
    this.db.transaction(() => {
      const trial: Trial = this.read() ?? {
        startedAt: now, fixed: initialAccount(), adaptive: initialAccount(), v2: initialAccount(), v3: initialAccount(), v4: initialAccount(), v5: initialAccount(), v6: initialAccount(), evidence: [], recent: [],
      };
      if ((trial.fixed.lastPoll ?? 0) >= now) return;
      // A halt followed by a resume between polls must still invalidate
      // outstanding confirmations, even across process restarts.
      for(const account of [trial.v5,trial.v6]) {
        if ((account.haltEpoch??0)!==haltEpoch) cancelEntries(account);
        account.haltEpoch=haltEpoch;
      }
      const { from } = trainingWindow(now);
      trial.evidence = trial.evidence.filter(e=>e.at>=from);
      for (const engine of ['fixed','adaptive','v2','v3','v4','v5','v6'] as const) {
        const account = trial[engine];
        // Use the operator's halt/heartbeat state, but independent risk locks, positions and cash.
        account.systemState = mode;
        observe(account, market, now, event => {
          if (engine === 'adaptive' && event.outcome) trial.evidence.push(event.outcome);
          trial.recent.unshift({ ...event, engine });
        }, {
          adaptive: engine !== 'fixed',
          evidence: engine !== 'fixed' && engine !== 'adaptive' ? trial.evidence : undefined,
          sizingMode: engine === 'v3' || engine === 'v4' || engine === 'v5' || engine === 'v6' ? 'v3' : undefined,
          v6: engine === 'v6' ? V6 : undefined,
          v5: engine === 'v5' ? V5 : undefined,
          v4: engine === 'v4' ? V4 : undefined,
        });
      }
      // Only store comparable prices. Outages leave the last good observation intact.
      if ([trial.fixed,trial.adaptive,trial.v2,trial.v3,trial.v4,trial.v5,trial.v6].every(a=>a.lastComplete === now)) {
        this.db.prepare('INSERT OR REPLACE INTO paper_trial_days_v6(day,at,mode,fixed,adaptive,v2,v3,v4,v5,v6,route) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
          .run(trial.fixed.day, now, mode, totals(trial.fixed).equity, totals(trial.adaptive).equity,
            totals(trial.v2).equity, totals(trial.v3).equity, totals(trial.v4).equity, totals(trial.v5).equity,
            totals(trial.v6).equity, trial.v6.dailyRoute!.route);
      }
      trial.recent.length = Math.min(trial.recent.length, 60);
      this.db.prepare('INSERT OR REPLACE INTO paper_trial_v6(id,state) VALUES (1,?)').run(JSON.stringify(trial));
    }).immediate();
  }

  snapshot(haltEpoch=0): PaperComparison | undefined {
    const trial = this.read();
    if (!trial) return;
    for(const account of [trial.v5,trial.v6]) if ((account.haltEpoch??0)!==haltEpoch) cancelEntries(account);
    const {until} = trainingWindow(trial.fixed.lastPoll!);
    return {
      marks: (this.db.prepare('SELECT at,mode,fixed,adaptive,v2,v3,v4,v5,v6,route FROM paper_trial_days_v6 ORDER BY day DESC LIMIT 366')
        .all() as TrialMark[]).reverse(),
      startedAt: trial.startedAt, asOf: trial.fixed.lastPoll!,
      fixed: summarize(trial.fixed), adaptive: summarize(trial.adaptive),
      v2: summarize(trial.v2), v3: summarize(trial.v3), v4: summarize(trial.v4), v5: summarize(trial.v5),
      v6: summarize(trial.v6), dailyRoute: trial.v6.dailyRoute,
      planBudgets: trial.v5.planBudgets??[],
      trainingCount: trial.evidence.filter(e=>e.at<until).length,
      decisions: trial.adaptive.assets.map((asset,i) => ({
        symbol: asset.symbol, selection: asset.selection, openPlan: asset.position?.plan,
        fixedSignal: trial.fixed.assets[i].signal,
        v6Signal: trial.v6.assets[i].signal,
        v6Position: trial.v6.assets[i].position ?? undefined,
        v6Allocation: trial.v6.assets[i].allocation?.day === trial.v6.day ? trial.v6.assets[i].allocation : undefined,
        v5Signal: trial.v5.assets[i].signal,
        v5Position: trial.v5.assets[i].position ?? undefined,
        v5Allocation: trial.v5.assets[i].allocation?.day === trial.v5.day ? trial.v5.assets[i].allocation : undefined,
        v4Signal: trial.v4.assets[i].signal,
        v4Position: trial.v4.assets[i].position ?? undefined,
        v4Allocation: trial.v4.assets[i].allocation?.day === trial.v4.day ? trial.v4.assets[i].allocation : undefined,
        strength: trial.v4.assets[i].strength?.day === trial.v4.day ? trial.v4.assets[i].strength : undefined,
        v3Signal: trial.v3.assets[i].signal,
        v3Position: trial.v3.assets[i].position?.plan,
        v3Allocation: trial.v3.assets[i].allocation?.day === trial.v3.day ? trial.v3.assets[i].allocation : undefined,
        v2Signal: trial.v2.assets[i].signal,
        v2Position: trial.v2.assets[i].position?.plan,
        v2Allocation: trial.v2.assets[i].allocation?.day === trial.v2.day ? trial.v2.assets[i].allocation : undefined,
      })),
      recent: trial.recent,
    };
  }
}
