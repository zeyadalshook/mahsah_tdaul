import type Database from 'better-sqlite3';
import type { Outcome, PaperAccount, PaperComparison, TrialMark, TrialStats } from '../../shared/paperAccount';
import type { Market } from './market';
import { PAPER_SYMBOLS, TRIAL_ENGINES as engines, type TrialEngine } from '../../shared/paperAccount';
import { V9, FIXED_FLOOR } from './v9';
import { V8, TREND_ONLY } from './v8';
import { V7 } from './v7';
import { V6 } from './v6';
import { V5, cancelEntries } from './v5';
import { V4 } from './v4';
import { trainingWindow } from './allocation';
import { initialAccount, observe, totals } from './portfolio';

// Allow a complete pass across all wallets, including the feed change
// and both daily/weekly lock events, before rotating recent activity.
const recentLimit = engines.length * (PAPER_SYMBOLS.length + 3);
type Trial = Record<TrialEngine, PaperAccount> & {
  startedAt: number;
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
    db.exec('CREATE TABLE IF NOT EXISTS paper_trial_v9 (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL)');
    db.exec(`CREATE TABLE IF NOT EXISTS paper_trial_days_v9 (
      day TEXT PRIMARY KEY, at INTEGER NOT NULL, mode TEXT NOT NULL,
      fixed REAL NOT NULL, adaptive REAL NOT NULL, v2 REAL NOT NULL, v3 REAL NOT NULL, v4 REAL NOT NULL, v5 REAL NOT NULL,
      v6 REAL NOT NULL, v7 REAL NOT NULL, trend REAL NOT NULL, v8 REAL NOT NULL, v9 REAL NOT NULL, fixedFloor REAL NOT NULL, route TEXT NOT NULL
    )`);
  }

  private read(): Trial | undefined {
    const row = this.db.prepare('SELECT state FROM paper_trial_v9 WHERE id=1').get() as {state:string} | undefined;
    if (row) return JSON.parse(row.state);
  }

  step(market: Market, now: number, mode: PaperAccount['systemState'], haltEpoch=0) {
    if (mode === 'OFF') return;
    this.db.transaction(() => {
      const trial: Trial = this.read() ?? {
        startedAt: now, fixed: initialAccount(), adaptive: initialAccount(), v2: initialAccount(), v3: initialAccount(), v4: initialAccount(), v5: initialAccount(), v6: initialAccount(), v7: initialAccount(),
        trend: initialAccount(), v8: initialAccount(), v9: initialAccount(), fixedFloor: initialAccount(), evidence: [], recent: [],
      };
      if ((trial.fixed.lastPoll ?? 0) >= now) return;
      // A halt followed by a resume between polls must still invalidate
      // outstanding confirmations, even across process restarts.
      for (const account of [trial.v5, trial.v6, trial.v7, trial.trend, trial.v8, trial.v9, trial.fixedFloor]) {
        if ((account.haltEpoch??0)!==haltEpoch) cancelEntries(account);
        account.haltEpoch=haltEpoch;
      }
      const { from } = trainingWindow(now);
      trial.evidence = trial.evidence.filter(e=>e.at>=from);
      for (const engine of engines) {
        const account = trial[engine];
        // Use the operator's halt/heartbeat state, but independent risk locks, positions and cash.
        account.systemState = mode;
        observe(account, market, now, event => {
          if (engine === 'adaptive' && event.outcome) trial.evidence.push(event.outcome);
          trial.recent.unshift({ ...event, engine });
        }, {
          adaptive: engine !== 'fixed',
          evidence: engine !== 'fixed' && engine !== 'adaptive' ? trial.evidence : undefined,
          sizingMode: engine === 'fixed' || engine === 'adaptive' || engine === 'v2' ? undefined : 'v3',
          v9: engine === 'v9' ? V9 : engine === 'fixedFloor' ? FIXED_FLOOR : undefined,
          v8: engine === 'v8' ? V8 : undefined,
          v7: engine === 'v7' ? V7 : engine === 'trend' ? TREND_ONLY : undefined,
          v6: engine === 'v6' ? V6 : undefined,
          v5: engine === 'v5' ? V5 : undefined,
          v4: engine === 'v4' ? V4 : undefined,
        });
      }
      // Only store comparable prices. Outages leave the last good observation intact.
      if (engines.every(id => trial[id].lastComplete === now)) {
        // All routed accounts use the same market vote, even with different positions.
        const vote = trial.v6.dailyRoute;
        if (!vote || [trial.v7, trial.trend, trial.v8, trial.v9, trial.fixedFloor].some(a =>
          a.dailyRoute?.route !== vote.route || a.dailyRoute.day !== vote.day ||
          a.dailyRoute.rising !== vote.rising || a.dailyRoute.stressed !== vote.stressed))
          throw Error('Inconsistent market routes');
        this.db.prepare('INSERT OR REPLACE INTO paper_trial_days_v9(day,at,mode,fixed,adaptive,v2,v3,v4,v5,v6,v7,trend,v8,v9,fixedFloor,route) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(trial.fixed.day, now, mode, ...engines.map(id => totals(trial[id]).equity), vote.route);
      }
      trial.recent.length = Math.min(trial.recent.length, recentLimit);
      this.db.prepare('INSERT OR REPLACE INTO paper_trial_v9(id,state) VALUES (1,?)').run(JSON.stringify(trial));
    }).immediate();
  }

  snapshot(haltEpoch=0): PaperComparison | undefined {
    const trial = this.read();
    if (!trial) return;
    for (const account of [trial.v5, trial.v6, trial.v7, trial.trend, trial.v8, trial.v9, trial.fixedFloor]) if ((account.haltEpoch??0)!==haltEpoch) cancelEntries(account);
    const {until} = trainingWindow(trial.fixed.lastPoll!);
    return {
      marks: (this.db.prepare('SELECT at,mode,fixed,adaptive,v2,v3,v4,v5,v6,v7,trend,v8,v9,fixedFloor,route FROM paper_trial_days_v9 ORDER BY day DESC LIMIT 366')
        .all() as TrialMark[]).reverse(),
      startedAt: trial.startedAt, asOf: trial.fixed.lastPoll!,
      fixed: summarize(trial.fixed), adaptive: summarize(trial.adaptive),
      v2: summarize(trial.v2), v3: summarize(trial.v3), v4: summarize(trial.v4), v5: summarize(trial.v5),
      v6: summarize(trial.v6), v7: summarize(trial.v7),
      trend: summarize(trial.trend), v8: summarize(trial.v8), v9: summarize(trial.v9),
      fixedFloor: summarize(trial.fixedFloor), dailyRoute: trial.v9.dailyRoute,
      planBudgets: trial.v5.planBudgets??[],
      trainingCount: trial.evidence.filter(e=>e.at<until).length,
      decisions: trial.adaptive.assets.map((asset,i) => ({
        symbol: asset.symbol, selection: asset.selection, openPlan: asset.position?.plan,
        fixedSignal: trial.fixed.assets[i].signal,
        fixedFloorSignal: trial.fixedFloor.assets[i].signal,
        fixedFloorPosition: trial.fixedFloor.assets[i].position ?? undefined,
        fixedFloorAllocation: trial.fixedFloor.assets[i].allocation?.day === trial.fixedFloor.day ? trial.fixedFloor.assets[i].allocation : undefined,
        v9Signal: trial.v9.assets[i].signal,
        v9Position: trial.v9.assets[i].position ?? undefined,
        v9Allocation: trial.v9.assets[i].allocation?.day === trial.v9.day ? trial.v9.assets[i].allocation : undefined,
        v8Signal: trial.v8.assets[i].signal,
        v8Position: trial.v8.assets[i].position ?? undefined,
        v8Allocation: trial.v8.assets[i].allocation?.day === trial.v8.day ? trial.v8.assets[i].allocation : undefined,
        trendSignal: trial.trend.assets[i].signal,
        trendPosition: trial.trend.assets[i].position ?? undefined,
        trendAllocation: trial.trend.assets[i].allocation?.day === trial.trend.day ? trial.trend.assets[i].allocation : undefined,
        v7Signal: trial.v7.assets[i].signal,
        v7Position: trial.v7.assets[i].position ?? undefined,
        v7Allocation: trial.v7.assets[i].allocation?.day === trial.v7.day ? trial.v7.assets[i].allocation : undefined,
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
