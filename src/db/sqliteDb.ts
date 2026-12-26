import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import {
  CircuitBreakerAuditEvent,
  CircuitBreakerState,
  ThreeTraderRulesConfig,
  createInitialCircuitBreakerState,
  manualResetCircuitBreaker,
  normalizeCircuitBreakerForClock,
  normalizeThreeTraderRulesConfig,
  recordRealizedPnlForCircuitBreaker,
} from '../../shared/lossCapCircuitBreaker';

export interface SqliteDbStats {
  dbPath: string;
  journalMode: string;
  settingsCount: number;
  positionsCount: number;
  journalCount: number;
  signalReceiptsCount: number;
  backtestsCount: number;
  lastMigratedAt: string | null;
}

export interface StoredSignalReceipt {
  id: string;
  sentAt: string;
  title: string;
  symbol?: string;
  side?: string;
  confluenceScore?: number;
  message: string;
  results: Array<{
    channel: string;
    ok: boolean;
    statusCode?: number;
    messageAr: string;
  }>;
}

export interface LocalStorageMigrationPayload {
  settings?: Record<string, unknown> | null;
  favorites?: string[];
  traderState?: Record<string, unknown> | null;
  paperBalance?: string | number | null;
  initialCapital?: string | number | null;
  positions?: Array<Record<string, unknown>>;
  journalEntries?: Array<Record<string, unknown>>;
  backtestResults?: Array<Record<string, unknown>>;
  activityLog?: Array<Record<string, unknown>>;
  alerts?: Array<Record<string, unknown>>;
}

export interface MigrationSummary {
  importedSettings: number;
  importedPositions: number;
  importedJournalEntries: number;
  importedBacktests: number;
  migratedAt: string;
}

export interface GraduationTradeRecord {
  pnlUsdt?: number;
  realizedPnlUsdt?: number;
  feeUsdt?: number;
  signalPrice?: number;
  entryPrice?: number;
  fillPrice?: number;
  strategyId?: string;
  initialEquity?: number;
}

export interface StrategyGraduationCheck {
  id: 'closed_trades' | 'profit_factor' | 'max_drawdown' | 'expectancy';
  labelAr: string;
  requiredText: string;
  actualValue: number;
  actualText: string;
  passed: boolean;
}

export interface StrategyGraduationReport {
  strategyId: string;
  closedTrades: number;
  winningTrades: number;
  losingTrades: number;
  profitFactor: number;
  maxDrawdownPct: number;
  expectancyNetUsdt: number;
  executionSlippageDriftPct: number;
  eligible: boolean;
  status: 'ELIGIBLE' | 'LOCKED';
  statusLabelAr: string;
  checks: StrategyGraduationCheck[];
  missingConditionsAr: string[];
  evaluatedAt: string;
}

export function evaluateStrategyGraduation(
  strategyId: string,
  trades: GraduationTradeRecord[],
  options: { initialCapitalUsdt?: number } = {}
): StrategyGraduationReport {
  const safeId = String(strategyId || 'default').trim().slice(0, 80) || 'default';
  const startCap = Math.max(100, Number(options.initialCapitalUsdt) || 10000);
  const cleanTrades = Array.isArray(trades) ? trades : [];

  let wins = 0;
  let losses = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let netTotal = 0;
  let equity = startCap;
  let peak = startCap;
  let maxDdPct = 0;
  let slippageSumPct = 0;
  let slippageCount = 0;

  for (const t of cleanTrades) {
    const rawPnl = Number(t.realizedPnlUsdt ?? t.pnlUsdt ?? 0);
    const fee = Math.max(0, Number(t.feeUsdt) || 0);
    // Treat realizedPnlUsdt as net if it exists, otherwise deduct explicit fee
    const netPnl = t.realizedPnlUsdt !== undefined ? rawPnl : rawPnl - fee;

    if (netPnl > 0) {
      wins++;
      grossWin += netPnl;
    } else if (netPnl < 0) {
      losses++;
      grossLoss += Math.abs(netPnl);
    }

    netTotal += netPnl;
    equity += netPnl;
    if (equity > peak) peak = equity;
    const ddPct = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    if (ddPct > maxDdPct) maxDdPct = ddPct;

    const sigPrice = Number(t.signalPrice);
    const fillPrice = Number(t.fillPrice ?? t.entryPrice);
    if (Number.isFinite(sigPrice) && sigPrice > 0 && Number.isFinite(fillPrice) && fillPrice > 0) {
      slippageSumPct += Math.abs((fillPrice - sigPrice) / sigPrice) * 100;
      slippageCount++;
    }
  }

  const closedTrades = cleanTrades.length;
  const profitFactor =
    grossLoss > 0
      ? Math.round((grossWin / grossLoss) * 100) / 100
      : grossWin > 0
      ? 9.99
      : 0;
  const roundedDd = Math.round(maxDdPct * 100) / 100;
  const expectancyNet = closedTrades > 0 ? Math.round((netTotal / closedTrades) * 100) / 100 : 0;
  const slippageDrift =
    slippageCount > 0 ? Math.round((slippageSumPct / slippageCount) * 1000) / 1000 : 0;

  const checks: StrategyGraduationCheck[] = [
    {
      id: 'closed_trades',
      labelAr: 'عدد الصفقات الورقية المغلقة',
      requiredText: '≥ 50 صفقة',
      actualValue: closedTrades,
      actualText: `${closedTrades} صفقة`,
      passed: closedTrades >= 50,
    },
    {
      id: 'profit_factor',
      labelAr: 'معامل الربح (Profit Factor)',
      requiredText: '≥ 1.40',
      actualValue: profitFactor,
      actualText: profitFactor.toFixed(2),
      passed: profitFactor >= 1.4,
    },
    {
      id: 'max_drawdown',
      labelAr: 'أقصى تراجع (Max Drawdown)',
      requiredText: '≤ 10.0%',
      actualValue: roundedDd,
      actualText: `${roundedDd.toFixed(2)}%`,
      passed: closedTrades > 0 && roundedDd <= 10.0,
    },
    {
      id: 'expectancy',
      labelAr: 'القيمة المتوقعة الصافية (Expectancy)',
      requiredText: '> $0.00',
      actualValue: expectancyNet,
      actualText: `${expectancyNet >= 0 ? '+' : ''}$${expectancyNet.toFixed(2)}`,
      passed: expectancyNet > 0,
    },
  ];

  const missingConditionsAr = checks
    .filter((c) => !c.passed)
    .map((c) => `${c.labelAr}: الحالي ${c.actualText} (المطلوب ${c.requiredText})`);
  const eligible = checks.every((c) => c.passed);

  return {
    strategyId: safeId,
    closedTrades,
    winningTrades: wins,
    losingTrades: losses,
    profitFactor,
    maxDrawdownPct: roundedDd,
    expectancyNetUsdt: expectancyNet,
    executionSlippageDriftPct: slippageDrift,
    eligible,
    status: eligible ? 'ELIGIBLE' : 'LOCKED',
    statusLabelAr: eligible
      ? 'مؤهلة للترقية (DRY_RUN يظل افتراضياً)'
      : 'مقفولة — لم تستكمل شروط الترقية الصارمة',
    checks,
    missingConditionsAr,
    evaluatedAt: new Date().toISOString(),
  };
}

function safeJsonStringify(value: unknown, maxBytes = 250_000): string {
  const s = JSON.stringify(value ?? null);
  if (s.length > maxBytes) {
    throw new Error('حجم السجل يتجاوز الحد المسموح للحفظ.');
  }
  return s;
}

function safeJsonParse<T>(raw: string | undefined | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class TradingPlatformSqliteDb {
  private db: Database.Database;
  public readonly dbPath: string;

  constructor(customDbPath?: string) {
    const baseDir = path.resolve(process.cwd(), 'data');
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
    this.dbPath = customDbPath || path.join(baseDir, 'trading_platform.db');
    const targetDir = path.dirname(this.dbPath);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    this.db = new Database(this.dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('foreign_keys = ON');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS positions (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        status TEXT NOT NULL,
        market_type TEXT NOT NULL DEFAULT 'spot',
        leverage REAL NOT NULL DEFAULT 1,
        entry_price REAL NOT NULL DEFAULT 0,
        pnl_usdt REAL NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS journal_entries (
        id TEXT PRIMARY KEY,
        symbol TEXT,
        entry_date TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS signal_receipts (
        id TEXT PRIMARY KEY,
        sent_at TEXT NOT NULL,
        title TEXT NOT NULL,
        symbol TEXT,
        confluence_score REAL,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS backtest_results (
        id TEXT PRIMARY KEY,
        symbol TEXT,
        strategy TEXT,
        net_return_pct REAL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS strategy_graduations (
        strategy_id TEXT PRIMARY KEY,
        closed_trades INTEGER NOT NULL DEFAULT 0,
        profit_factor REAL NOT NULL DEFAULT 0,
        max_drawdown_pct REAL NOT NULL DEFAULT 0,
        expectancy_net REAL NOT NULL DEFAULT 0,
        slippage_drift_pct REAL NOT NULL DEFAULT 0,
        eligible INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'LOCKED',
        checks_json TEXT NOT NULL,
        evaluated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS loss_cap_circuit_breaker (
        scope TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        is_paused INTEGER NOT NULL DEFAULT 0,
        utc_day_key TEXT NOT NULL,
        utc_week_key TEXT NOT NULL,
        daily_pnl_usdt REAL NOT NULL DEFAULT 0,
        weekly_pnl_usdt REAL NOT NULL DEFAULT 0,
        daily_pnl_pct REAL NOT NULL DEFAULT 0,
        weekly_pnl_pct REAL NOT NULL DEFAULT 0,
        daily_base_equity_usdt REAL NOT NULL DEFAULT 10000,
        weekly_base_equity_usdt REAL NOT NULL DEFAULT 10000,
        paused_at TEXT,
        paused_reason_ar TEXT,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS three_trader_rules_audit (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        status TEXT NOT NULL,
        equity_snapshot_usdt REAL NOT NULL DEFAULT 0,
        daily_pnl_pct REAL NOT NULL DEFAULT 0,
        weekly_pnl_pct REAL NOT NULL DEFAULT 0,
        reason_ar TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_positions_status ON positions(status);
      CREATE INDEX IF NOT EXISTS idx_journal_created ON journal_entries(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_receipts_sent ON signal_receipts(sent_at DESC);
      CREATE INDEX IF NOT EXISTS idx_backtests_created ON backtest_results(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_three_traders_audit_created ON three_trader_rules_audit(created_at DESC);
    `);
  }

  public close(): void {
    this.db.close();
  }

  public getStats(): SqliteDbStats {
    const modeRow = this.db.pragma('journal_mode', { simple: true }) as string;
    const settingsCount = (this.db.prepare('SELECT COUNT(*) AS c FROM kv_settings').get() as { c: number }).c;
    const positionsCount = (this.db.prepare('SELECT COUNT(*) AS c FROM positions').get() as { c: number }).c;
    const journalCount = (this.db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get() as { c: number }).c;
    const signalReceiptsCount = (this.db.prepare('SELECT COUNT(*) AS c FROM signal_receipts').get() as { c: number }).c;
    const backtestsCount = (this.db.prepare('SELECT COUNT(*) AS c FROM backtest_results').get() as { c: number }).c;
    const migratedRow = this.db
      .prepare('SELECT value_json FROM kv_settings WHERE key = ?')
      .get('last_migrated_at') as { value_json: string } | undefined;

    return {
      dbPath: path.basename(this.dbPath),
      journalMode: String(modeRow || 'wal').toUpperCase(),
      settingsCount,
      positionsCount,
      journalCount,
      signalReceiptsCount,
      backtestsCount,
      lastMigratedAt: safeJsonParse<string | null>(migratedRow?.value_json, null),
    };
  }

  // --- KV SETTINGS ---
  public setSetting(key: string, value: unknown): void {
    if (!key || !/^[a-zA-Z0-9_.-]{1,64}$/.test(key)) {
      throw new Error('مفتاح الإعداد غير صالح.');
    }
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO kv_settings (key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value_json = excluded.value_json,
        updated_at = excluded.updated_at
    `);
    stmt.run(key, safeJsonStringify(value), now);
  }

  public getSetting<T = unknown>(key: string, fallback: T): T {
    const row = this.db
      .prepare('SELECT value_json FROM kv_settings WHERE key = ?')
      .get(key) as { value_json: string } | undefined;
    return safeJsonParse<T>(row?.value_json, fallback);
  }

  public getAllSettings(): Record<string, unknown> {
    const rows = this.db
      .prepare('SELECT key, value_json FROM kv_settings')
      .all() as Array<{ key: string; value_json: string }>;
    const out: Record<string, unknown> = {};
    for (const row of rows) {
      out[row.key] = safeJsonParse(row.value_json, null);
    }
    return out;
  }

  // --- POSITIONS ---
  public upsertPositions(positions: Array<Record<string, unknown>>): number {
    if (!Array.isArray(positions)) return 0;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO positions (id, symbol, side, status, market_type, leverage, entry_price, pnl_usdt, payload_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        market_type = excluded.market_type,
        leverage = excluded.leverage,
        pnl_usdt = excluded.pnl_usdt,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `);

    const tx = this.db.transaction((rows: Array<Record<string, unknown>>) => {
      let count = 0;
      for (const p of rows.slice(0, 500)) {
        const id = typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 120) : '';
        if (!id) continue;
        const symbol = typeof p.symbol === 'string' ? p.symbol.toUpperCase().slice(0, 20) : 'BTC';
        const side = p.side === 'short' ? 'short' : 'long';
        const status = p.status === 'CLOSED' ? 'CLOSED' : 'OPEN';
        const marketType = p.marketType === 'futures' ? 'futures' : 'spot';
        const leverage = Number.isFinite(Number(p.leverage)) ? Number(p.leverage) : 1;
        const entryPrice = Number.isFinite(Number(p.entryPrice)) ? Number(p.entryPrice) : 0;
        const pnlUsdt = Number.isFinite(Number(p.realizedPnlUsdt))
          ? Number(p.realizedPnlUsdt)
          : Number.isFinite(Number(p.unrealizedPnlUsdt))
          ? Number(p.unrealizedPnlUsdt)
          : 0;
        stmt.run(id, symbol, side, status, marketType, leverage, entryPrice, pnlUsdt, safeJsonStringify(p), now);
        count++;
      }
      return count;
    });

    return tx(positions);
  }

  public getPositions(status?: 'OPEN' | 'CLOSED'): Array<Record<string, unknown>> {
    const rows = status
      ? (this.db
          .prepare('SELECT payload_json FROM positions WHERE status = ? ORDER BY updated_at DESC LIMIT 500')
          .all(status) as Array<{ payload_json: string }>)
      : (this.db
          .prepare('SELECT payload_json FROM positions ORDER BY updated_at DESC LIMIT 500')
          .all() as Array<{ payload_json: string }>);
    return rows.map((r) => safeJsonParse<Record<string, unknown>>(r.payload_json, {}));
  }

  // --- JOURNAL ---
  public upsertJournalEntry(entry: Record<string, unknown>): string {
    const now = new Date().toISOString();
    const id =
      typeof entry.id === 'string' && entry.id.trim()
        ? entry.id.trim().slice(0, 120)
        : `jrn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const symbol = typeof entry.symbol === 'string' ? entry.symbol.toUpperCase().slice(0, 20) : null;
    const entryDate =
      typeof entry.date === 'string' && entry.date.trim()
        ? entry.date.trim().slice(0, 40)
        : now.slice(0, 10);

    const payload = { ...entry, id };
    const stmt = this.db.prepare(`
      INSERT INTO journal_entries (id, symbol, entry_date, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        symbol = excluded.symbol,
        entry_date = excluded.entry_date,
        payload_json = excluded.payload_json
    `);
    stmt.run(id, symbol, entryDate, safeJsonStringify(payload), now);
    return id;
  }

  public getJournalEntries(limit = 200): Array<Record<string, unknown>> {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT payload_json FROM journal_entries ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as Array<{ payload_json: string }>;
    return rows.map((r) => safeJsonParse<Record<string, unknown>>(r.payload_json, {}));
  }

  // --- SIGNAL RECEIPTS ---
  public saveSignalReceipt(receipt: StoredSignalReceipt): void {
    const stmt = this.db.prepare(`
      INSERT INTO signal_receipts (id, sent_at, title, symbol, confluence_score, payload_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        payload_json = excluded.payload_json
    `);
    stmt.run(
      receipt.id.slice(0, 120),
      receipt.sentAt,
      receipt.title.slice(0, 200),
      receipt.symbol ? receipt.symbol.toUpperCase().slice(0, 20) : null,
      typeof receipt.confluenceScore === 'number' ? receipt.confluenceScore : null,
      safeJsonStringify(receipt)
    );
  }

  public getSignalReceipts(limit = 50): StoredSignalReceipt[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT payload_json FROM signal_receipts ORDER BY sent_at DESC LIMIT ?')
      .all(safeLimit) as Array<{ payload_json: string }>;
    return rows
      .map((r) => safeJsonParse<StoredSignalReceipt | null>(r.payload_json, null))
      .filter((r): r is StoredSignalReceipt => r !== null);
  }

  // --- BACKTEST RESULTS ---
  public saveBacktestResult(entry: Record<string, unknown>): string {
    const now = new Date().toISOString();
    const id =
      typeof entry.id === 'string' && entry.id.trim()
        ? entry.id.trim().slice(0, 120)
        : `bt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const symbol = typeof entry.symbol === 'string' ? entry.symbol.toUpperCase().slice(0, 20) : null;
    const strategy = typeof entry.strategy === 'string' ? entry.strategy.slice(0, 80) : null;
    const netReturn = Number.isFinite(Number(entry.netReturnPct))
      ? Number(entry.netReturnPct)
      : null;
    const payload = { ...entry, id };

    this.db
      .prepare(`
        INSERT INTO backtest_results (id, symbol, strategy, net_return_pct, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          payload_json = excluded.payload_json
      `)
      .run(id, symbol, strategy, netReturn, safeJsonStringify(payload), now);
    return id;
  }

  public getBacktestResults(limit = 100): Array<Record<string, unknown>> {
    const safeLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT payload_json FROM backtest_results ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as Array<{ payload_json: string }>;
    return rows.map((r) => safeJsonParse<Record<string, unknown>>(r.payload_json, {}));
  }

  // --- TRANSACTIONAL ONE-CLICK MIGRATION FROM LOCALSTORAGE ---
  public migrateFromLocalStorage(payload: LocalStorageMigrationPayload): MigrationSummary {
    const migratedAt = new Date().toISOString();
    const tx = this.db.transaction((p: LocalStorageMigrationPayload): MigrationSummary => {
      let importedSettings = 0;
      if (p.settings && typeof p.settings === 'object') {
        this.setSetting('brain_settings', p.settings);
        importedSettings++;
      }
      if (Array.isArray(p.favorites)) {
        const cleanFavs = p.favorites
          .filter((s): s is string => typeof s === 'string' && /^[A-Za-z0-9]{2,12}$/.test(s.trim()))
          .map((s) => s.trim().toUpperCase())
          .slice(0, 50);
        this.setSetting('favorites', cleanFavs);
        importedSettings++;
      }
      if (p.traderState && typeof p.traderState === 'object') {
        this.setSetting('trader_state', p.traderState);
        importedSettings++;
      }
      if (p.paperBalance !== undefined && p.paperBalance !== null) {
        const num = Number(p.paperBalance);
        if (Number.isFinite(num) && num >= 0) {
          this.setSetting('paper_balance', num);
          importedSettings++;
        }
      }
      if (p.initialCapital !== undefined && p.initialCapital !== null) {
        const num = Number(p.initialCapital);
        if (Number.isFinite(num) && num >= 0) {
          this.setSetting('initial_capital', num);
          importedSettings++;
        }
      }
      if (Array.isArray(p.activityLog)) {
        this.setSetting('activity_log', p.activityLog.slice(0, 500));
        importedSettings++;
      }
      if (Array.isArray(p.alerts)) {
        this.setSetting('brain_alerts', p.alerts.slice(0, 100));
        importedSettings++;
      }

      const importedPositions = Array.isArray(p.positions)
        ? this.upsertPositions(p.positions)
        : 0;

      let importedJournalEntries = 0;
      if (Array.isArray(p.journalEntries)) {
        for (const j of p.journalEntries.slice(0, 500)) {
          if (j && typeof j === 'object') {
            this.upsertJournalEntry(j);
            importedJournalEntries++;
          }
        }
      }

      let importedBacktests = 0;
      if (Array.isArray(p.backtestResults)) {
        for (const b of p.backtestResults.slice(0, 200)) {
          if (b && typeof b === 'object') {
            this.saveBacktestResult(b);
            importedBacktests++;
          }
        }
      }

      this.setSetting('last_migrated_at', migratedAt);
      return {
        importedSettings,
        importedPositions,
        importedJournalEntries,
        importedBacktests,
        migratedAt,
      };
    });

    return tx(payload);
  }

  // --- PAPER-TO-LIVE GRADUATION GATE ---
  public saveStrategyGraduation(report: StrategyGraduationReport): StrategyGraduationReport {
    const stmt = this.db.prepare(`
      INSERT INTO strategy_graduations (
        strategy_id, closed_trades, profit_factor, max_drawdown_pct,
        expectancy_net, slippage_drift_pct, eligible, status, checks_json, evaluated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(strategy_id) DO UPDATE SET
        closed_trades = excluded.closed_trades,
        profit_factor = excluded.profit_factor,
        max_drawdown_pct = excluded.max_drawdown_pct,
        expectancy_net = excluded.expectancy_net,
        slippage_drift_pct = excluded.slippage_drift_pct,
        eligible = excluded.eligible,
        status = excluded.status,
        checks_json = excluded.checks_json,
        evaluated_at = excluded.evaluated_at
    `);
    stmt.run(
      report.strategyId,
      report.closedTrades,
      report.profitFactor,
      report.maxDrawdownPct,
      report.expectancyNetUsdt,
      report.executionSlippageDriftPct,
      report.eligible ? 1 : 0,
      report.status,
      safeJsonStringify({
        winningTrades: report.winningTrades,
        losingTrades: report.losingTrades,
        checks: report.checks,
        missingConditionsAr: report.missingConditionsAr,
        statusLabelAr: report.statusLabelAr,
      }),
      report.evaluatedAt
    );
    return report;
  }

  public getStrategyGraduation(strategyId: string): StrategyGraduationReport | null {
    const safeId = String(strategyId || 'default').trim().slice(0, 80) || 'default';
    const row = this.db
      .prepare('SELECT * FROM strategy_graduations WHERE strategy_id = ?')
      .get(safeId) as Record<string, any> | undefined;
    if (!row) return null;
    const meta = safeJsonParse<{
      winningTrades?: number;
      losingTrades?: number;
      checks?: StrategyGraduationCheck[];
      missingConditionsAr?: string[];
      statusLabelAr?: string;
    }>(row.checks_json, {});
    return {
      strategyId: String(row.strategy_id),
      closedTrades: Number(row.closed_trades) || 0,
      winningTrades: Number(meta.winningTrades) || 0,
      losingTrades: Number(meta.losingTrades) || 0,
      profitFactor: Number(row.profit_factor) || 0,
      maxDrawdownPct: Number(row.max_drawdown_pct) || 0,
      expectancyNetUsdt: Number(row.expectancy_net) || 0,
      executionSlippageDriftPct: Number(row.slippage_drift_pct) || 0,
      eligible: Number(row.eligible) === 1,
      status: row.status === 'ELIGIBLE' ? 'ELIGIBLE' : 'LOCKED',
      statusLabelAr:
        meta.statusLabelAr ||
        (Number(row.eligible) === 1
          ? 'مؤهلة للترقية (DRY_RUN يظل افتراضياً)'
          : 'مقفولة — لم تستكمل شروط الترقية الصارمة'),
      checks: Array.isArray(meta.checks) ? meta.checks : [],
      missingConditionsAr: Array.isArray(meta.missingConditionsAr) ? meta.missingConditionsAr : [],
      evaluatedAt: String(row.evaluated_at),
    };
  }

  public evaluateAndPersistStrategyGraduation(
    strategyId: string,
    overrideTrades?: GraduationTradeRecord[],
    options: { initialCapitalUsdt?: number } = {}
  ): StrategyGraduationReport {
    const safeId = String(strategyId || 'default').trim().slice(0, 80) || 'default';
    let trades: GraduationTradeRecord[];
    if (Array.isArray(overrideTrades) && overrideTrades.length > 0) {
      trades = overrideTrades;
    } else {
      const closedRows = this.getPositions('CLOSED');
      const filtered = closedRows.filter((p) => {
        if (safeId === 'default' || safeId === 'all' || safeId === 'ConfluenceSpotStrategy') {
          return true;
        }
        return String(p.strategyId || '').toLowerCase() === safeId.toLowerCase();
      });
      trades = filtered.map((p) => ({
        realizedPnlUsdt: Number(p.realizedPnlUsdt ?? p.pnlUsdt ?? 0),
        feeUsdt: Number(p.feeUsdt ?? 0),
        signalPrice: Number(p.signalPrice ?? p.entryPrice ?? 0),
        fillPrice: Number(p.fillPrice ?? p.entryPrice ?? 0),
        entryPrice: Number(p.entryPrice ?? 0),
      }));
    }

    const report = evaluateStrategyGraduation(safeId, trades, options);
    return this.saveStrategyGraduation(report);
  }

  // --- v6 THREE-TRADER RULES & LOSS-CAP CIRCUIT BREAKER ---
  public getThreeTraderRulesConfig(): ThreeTraderRulesConfig {
    const raw = this.getSetting<Partial<ThreeTraderRulesConfig> | null>(
      'three_trader_rules_config',
      null
    );
    return normalizeThreeTraderRulesConfig(raw);
  }

  public saveThreeTraderRulesConfig(
    raw: Partial<ThreeTraderRulesConfig>,
    reasonAr = 'تحديث عتبات طبقات القواعد الثلاث'
  ): ThreeTraderRulesConfig {
    const current = this.getThreeTraderRulesConfig();
    const merged = normalizeThreeTraderRulesConfig({ ...current, ...raw });
    this.setSetting('three_trader_rules_config', merged);
    const cb = this.getCircuitBreakerState('default');
    this.appendThreeTraderAuditEvent({
      id: `cb_cfg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      type: 'CONFIG_UPDATED',
      status: cb.status,
      equitySnapshotUsdt: cb.dailyBaseEquityUsdt,
      dailyPnlPct: cb.dailyPnlPct,
      weeklyPnlPct: cb.weeklyPnlPct,
      reasonAr: `${reasonAr} (Simons≥${merged.simonsMinConfidenceScore} · يومي -${merged.dailyLossCapPct}% · أسبوعي -${merged.weeklyLossCapPct}%)`,
    });
    return merged;
  }

  public appendThreeTraderAuditEvent(event: CircuitBreakerAuditEvent): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO three_trader_rules_audit (
          id, event_type, status, equity_snapshot_usdt, daily_pnl_pct, weekly_pnl_pct, reason_ar, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        event.id.slice(0, 120),
        event.type,
        event.status,
        Number(event.equitySnapshotUsdt) || 0,
        Number(event.dailyPnlPct) || 0,
        Number(event.weeklyPnlPct) || 0,
        String(event.reasonAr || '').slice(0, 500),
        event.timestamp
      );
  }

  public getThreeTraderAuditEvents(limit = 30): CircuitBreakerAuditEvent[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare('SELECT * FROM three_trader_rules_audit ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: String(r.id),
      timestamp: String(r.created_at),
      type: r.event_type as CircuitBreakerAuditEvent['type'],
      status: r.status as CircuitBreakerAuditEvent['status'],
      equitySnapshotUsdt: Number(r.equity_snapshot_usdt) || 0,
      dailyPnlPct: Number(r.daily_pnl_pct) || 0,
      weeklyPnlPct: Number(r.weekly_pnl_pct) || 0,
      reasonAr: String(r.reason_ar || ''),
    }));
  }

  public saveCircuitBreakerState(
    state: CircuitBreakerState,
    scope = 'default'
  ): CircuitBreakerState {
    const safeScope = String(scope || 'default').trim().slice(0, 64) || 'default';
    this.db
      .prepare(`
        INSERT INTO loss_cap_circuit_breaker (
          scope, status, is_paused, utc_day_key, utc_week_key,
          daily_pnl_usdt, weekly_pnl_usdt, daily_pnl_pct, weekly_pnl_pct,
          daily_base_equity_usdt, weekly_base_equity_usdt,
          paused_at, paused_reason_ar, state_json, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope) DO UPDATE SET
          status = excluded.status,
          is_paused = excluded.is_paused,
          utc_day_key = excluded.utc_day_key,
          utc_week_key = excluded.utc_week_key,
          daily_pnl_usdt = excluded.daily_pnl_usdt,
          weekly_pnl_usdt = excluded.weekly_pnl_usdt,
          daily_pnl_pct = excluded.daily_pnl_pct,
          weekly_pnl_pct = excluded.weekly_pnl_pct,
          daily_base_equity_usdt = excluded.daily_base_equity_usdt,
          weekly_base_equity_usdt = excluded.weekly_base_equity_usdt,
          paused_at = excluded.paused_at,
          paused_reason_ar = excluded.paused_reason_ar,
          state_json = excluded.state_json,
          updated_at = excluded.updated_at
      `)
      .run(
        safeScope,
        state.status,
        state.isPaused ? 1 : 0,
        state.utcDayKey,
        state.utcWeekKey,
        state.dailyPnlUsdt,
        state.weeklyPnlUsdt,
        state.dailyPnlPct,
        state.weeklyPnlPct,
        state.dailyBaseEquityUsdt,
        state.weeklyBaseEquityUsdt,
        state.pausedAt,
        state.pausedReasonAr,
        safeJsonStringify(state),
        state.lastUpdatedAt
      );
    return state;
  }

  public getCircuitBreakerState(
    scope = 'default',
    currentEquityUsdt = 10000,
    now: Date | number | string = new Date()
  ): CircuitBreakerState {
    const safeScope = String(scope || 'default').trim().slice(0, 64) || 'default';
    const row = this.db
      .prepare('SELECT state_json FROM loss_cap_circuit_breaker WHERE scope = ?')
      .get(safeScope) as { state_json: string } | undefined;

    const loaded = row
      ? safeJsonParse<CircuitBreakerState>(
          row.state_json,
          createInitialCircuitBreakerState(currentEquityUsdt, now)
        )
      : createInitialCircuitBreakerState(currentEquityUsdt, now);

    const normalized = normalizeCircuitBreakerForClock(loaded, currentEquityUsdt, now);
    // Persist initial state or UTC rollover transition
    if (!row || normalized.utcDayKey !== loaded.utcDayKey || normalized.utcWeekKey !== loaded.utcWeekKey) {
      this.saveCircuitBreakerState(normalized, safeScope);
      if (row && normalized.events.length > (loaded.events?.length || 0)) {
        this.appendThreeTraderAuditEvent(normalized.events[0]);
      }
    }
    return {
      ...normalized,
      events: this.getThreeTraderAuditEvents(20),
    };
  }

  public recordCircuitBreakerPnl(
    params: {
      pnlUsdt: number;
      equityUsdt: number;
      symbol?: string;
      scope?: string;
      now?: Date | number | string;
    }
  ): {
    state: CircuitBreakerState;
    tripped: boolean;
    trippedEvent: CircuitBreakerAuditEvent | null;
  } {
    const safeScope = params.scope || 'default';
    const config = this.getThreeTraderRulesConfig();
    const current = this.getCircuitBreakerState(safeScope, params.equityUsdt, params.now);
    const result = recordRealizedPnlForCircuitBreaker(current, config, {
      pnlUsdt: params.pnlUsdt,
      equityUsdt: params.equityUsdt,
      symbol: params.symbol,
      now: params.now,
    });
    this.saveCircuitBreakerState(result.nextState, safeScope);
    if (result.trippedEvent) {
      this.appendThreeTraderAuditEvent(result.trippedEvent);
    }
    return {
      state: {
        ...result.nextState,
        events: this.getThreeTraderAuditEvents(20),
      },
      tripped: result.tripped,
      trippedEvent: result.trippedEvent,
    };
  }

  public resetCircuitBreakerManually(params: {
    confirmed: boolean;
    reason: string;
    equityUsdt?: number;
    scope?: string;
    now?: Date | number | string;
  }): { ok: boolean; state: CircuitBreakerState; messageAr: string } {
    const safeScope = params.scope || 'default';
    const current = this.getCircuitBreakerState(safeScope, params.equityUsdt ?? 10000, params.now);
    const res = manualResetCircuitBreaker(current, {
      confirmed: params.confirmed,
      reason: params.reason,
      equityUsdt: params.equityUsdt,
      now: params.now,
    });
    if (res.ok) {
      this.saveCircuitBreakerState(res.nextState, safeScope);
      if (res.nextState.events.length > 0) {
        this.appendThreeTraderAuditEvent(res.nextState.events[0]);
      }
    }
    return {
      ok: res.ok,
      state: {
        ...res.nextState,
        events: this.getThreeTraderAuditEvents(20),
      },
      messageAr: res.messageAr,
    };
  }
}
