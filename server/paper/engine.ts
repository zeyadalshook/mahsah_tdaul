import Database from 'better-sqlite3';
import { PaperComparisonStore } from './comparison';
import { V10LiveComparisonStore, type PaperComparisonEvent } from './v10Comparison';
import { V11LiveComparisonStore, type V11LiveEvent } from './v11Comparison';
import { V12LiveComparisonStore, type V12LiveEvent } from './v12Comparison';
import { PAPER_POLL_MS, type PaperAccount, type PaperEvent, type PaperMark, type PaperSnapshot } from '../../shared/paperAccount';
import { publicSpotReader, type Market, type MarketReader } from './market';
import { expire, initialAccount, observe, totals } from './portfolio';

type Action = 'resume' | 'kill-switch' | 'heartbeat';
type Update = (account: PaperAccount, now: number, log: (event: PaperEvent) => void) => void;

export class PaperEngine {
  private readonly db: Database.Database;
  private readonly comparison: PaperComparisonStore;
  private readonly v10Comparison: V10LiveComparisonStore;
  private readonly v11Comparison: V11LiveComparisonStore;
  private readonly v12Comparison: V12LiveComparisonStore;
  private timer?: ReturnType<typeof setInterval>;
  private polling = false;
  private closed = false;

  constructor(
    path: string,
    private read: MarketReader = publicSpotReader(),
    private clock = Date.now,
    private onEvent?: (event: PaperEvent) => void,
    private onV10Event?: (event: PaperComparisonEvent) => void,
    private onPollComplete?: (snapshot: PaperSnapshot) => void,
    private onV11Event?: (event: V11LiveEvent) => void,
    private onV12Event?: (event: V12LiveEvent) => void,
  ) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.comparison = new PaperComparisonStore(this.db);
    this.v10Comparison = new V10LiveComparisonStore(this.db);
    this.v11Comparison = new V11LiveComparisonStore(this.db);
    this.v12Comparison = new V12LiveComparisonStore(this.db);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS paper_account_v1 (
        id INTEGER PRIMARY KEY CHECK(id = 1), state TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS paper_events_v1 (
        id INTEGER PRIMARY KEY, recorded_at INTEGER NOT NULL, event TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS paper_hourly_v1 (
        hour INTEGER PRIMARY KEY, at INTEGER NOT NULL, equity REAL NOT NULL,
        reference REAL NOT NULL, cash REAL NOT NULL
      );
    `);
    this.db.prepare('INSERT OR IGNORE INTO paper_account_v1 (id,state) VALUES (1,?)')
      .run(JSON.stringify(initialAccount()));
  }

  // Always re-read under a write lock after async I/O. State and its fills commit together.
  private transaction(change?: Update, withSnapshot = false) {
    const emitted: PaperEvent[] = [];
    const result = this.db.transaction(() => {
      const now = this.clock();
      const { state } = this.db.prepare('SELECT state FROM paper_account_v1 WHERE id=1').get() as { state: string };
      const account: PaperAccount = JSON.parse(state);
      const log = (event: PaperEvent) => {
        this.db.prepare('INSERT INTO paper_events_v1(recorded_at,event) VALUES (?,?)')
          .run(event.at, JSON.stringify(event));
        emitted.push(event);
      };
      const previous = account.lastComplete;
      expire(account, now, log);
      change?.(account, now, log);
      const next = JSON.stringify(account);
      if (next !== state) this.db.prepare('UPDATE paper_account_v1 SET state=? WHERE id=1').run(next);
      const balances = totals(account);
      // Keep the last complete mark per UTC hour. Never plot stale quotes as new observations.
      if (account.lastComplete !== previous && balances.referenceEquity !== null) {
        this.db.prepare('INSERT OR REPLACE INTO paper_hourly_v1(hour,at,equity,reference,cash) VALUES (?,?,?,?,?)')
          .run(Math.floor(now / 3600000), now, balances.equity, balances.referenceEquity, balances.cash);
      }
      const history = withSnapshot
        ? this.db.prepare('SELECT at,equity,reference,cash FROM paper_hourly_v1 WHERE hour > ? ORDER BY hour')
          .all(Math.floor(now / 3600000) - 720) as PaperMark[]
        : [];
      const events = withSnapshot
        ? this.db.prepare('SELECT event FROM paper_events_v1 ORDER BY id DESC LIMIT 50').all() as { event: string }[]
        : [];
      let comparison;
      let v10Comparison;
      let v11Comparison;
      let v12Comparison;
      if (withSnapshot) {
        try { comparison = this.comparison.snapshot(account.haltEpoch); }
        catch { console.error('Paper trial results unavailable'); }
        try { v10Comparison = this.v10Comparison.snapshot(account.haltEpoch); }
        catch { console.error('Paper V10 live comparison unavailable'); }
        try { v11Comparison = this.v11Comparison.snapshot(account.haltEpoch); }
        catch { console.error('Paper V11 live comparison unavailable'); }
        try { v12Comparison = this.v12Comparison.snapshot(account.haltEpoch); }
        catch { console.error('Paper V12 live comparison unavailable'); }
      }
      return { ...account, comparison, v10Comparison, v11Comparison, v12Comparison, timestamp: now, ...balances, history, events: events.map(row => JSON.parse(row.event) as PaperEvent) };
    }).immediate();
    if (this.onEvent && emitted.length > 0) {
      for (const e of emitted) {
        try { this.onEvent(e); }
        catch { console.error('Paper event listener failed; committed paper state preserved.'); }
      }
    }
    return result;
  }

  snapshot(): PaperSnapshot {
    return this.transaction(undefined, true);
  }

  control(action: Action, source: 'panel' | 'telegram' = 'panel'): PaperSnapshot {
    return this.transaction((a, now, log) => {
      if (action === 'kill-switch') {
        if (a.systemState !== 'PAPER') return;
        a.systemState = 'HALT';
        a.haltEpoch = (a.haltEpoch??0)+1;
        a.haltReason = source === 'telegram' ? 'إيقاف الدخول عبر Telegram' : 'إيقاف الدخول من لوحة المشغّل';
        log({ at: now, action: 'CONTROL', message: a.haltReason });
        return;
      }
      if (action === 'resume') {
        a.systemState = 'PAPER';
        a.haltReason = null;
      }
      a.lastHeartbeatTime = now;
      log({ at: now, action: 'CONTROL', message: action === 'resume'
        ? 'تشغيل المحاكاة الورقية' : 'تأكيد حضور المشغّل' });
    }, true);
  }

  async poll() {
    if (this.polling || this.closed) return;
    this.polling = true;
    try {
      const before = this.transaction();
      if (before.systemState === 'OFF') return;
      let market: Market;
      try { market = await this.read(before.timestamp); }
      catch { market = {}; }
      if (this.closed) return;
      const state = this.transaction((a, now, log) => observe(a, market, now, log));
      // A selector or trial storage failure cannot roll back a protective exit.
      try { this.comparison.step(market, state.timestamp, state.systemState, state.haltEpoch); }
      catch { console.error('Paper trial update skipped; main account preserved.'); }
      try { this.v10Comparison.step(market, state.timestamp, state.systemState, state.haltEpoch, this.onV10Event); }
      catch { console.error('Paper V10 live comparison skipped; main account preserved.'); }
      try { this.v11Comparison.step(market, state.timestamp, state.systemState, state.haltEpoch, this.onV11Event); }
      catch { console.error('Paper V11 live comparison skipped; main account preserved.'); }
      try { this.v12Comparison.step(market, state.timestamp, state.systemState, state.haltEpoch, this.onV12Event); }
      catch { console.error('Paper V12 live comparison skipped; main account preserved.'); }
      if (this.onPollComplete) {
        try { this.onPollComplete(this.snapshot()); }
        catch { console.error('Paper poll completion hook failed; account preserved.'); }
      }
    } finally {
      this.polling = false;
    }
  }

  wake() {
    void this.poll().catch(() => console.error('Paper portfolio update failed; check SQLite availability.'));
  }

  start() {
    if (this.timer || this.closed) return;
    this.timer = setInterval(() => this.wake(), PAPER_POLL_MS);
    this.timer.unref();
    this.wake();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.db.close();
  }
}
