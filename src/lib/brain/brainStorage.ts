// Persistent Storage & History Aggregator for Autonomous Trading Brain
// Manages Append-Only Activity Log, Daily Summaries, In-App Alerts, and User Settings

import { BrainDecision, BrainDecisionType } from './decisionTypes';

export function getLocalDateString(d: Date = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export interface BrainActivityEntry {
  id: string;
  timestamp: number;
  dateStr: string;
  coin: string;
  decision: BrainDecisionType;
  confidence: number;
  action:
    | 'ANALYSIS'
    | 'ENTER_LONG'
    | 'ENTER_SHORT'
    | 'MOVE_SL_BREAKEVEN'
    | 'TRAILING_SL'
    | 'PARTIAL_TP'
    | 'TP2_PARTIAL'
    | 'CONFLUENCE_VETO'
    | 'EXIT'
    | 'HALT'
    | 'MANUAL_CLOSE';
  reasoningAr: string;
  entryPrice?: number;
  exitPrice?: number;
  pnlR?: number;
  pnlUsdt?: number;
  feeUsdt?: number;
  netPnlUsdt?: number;
  confluenceCount?: number;
  confluenceGroups?: string[];
}

export interface BrainDailySummary {
  dateStr: string;
  totalAnalyses: number;
  decisionsBreakdown: {
    ENTER_LONG: number;
    ENTER_SHORT: number;
    EXIT: number;
    STAY_OUT: number;
  };
  tradesCount: number;
  winningTradesCount: number;
  losingTradesCount: number;
  winRatePct: number;
  totalPnlR: number;
  totalPnlUsdt: number;
  biggestWinnerR: number;
  biggestLoserR: number;
  riskGuardHaltsCount: number;
}

export interface BrainAlert {
  id: string;
  timestamp: number;
  coin: string;
  type:
    | 'SIGNAL_ENTER'
    | 'SIGNAL_EXIT'
    | 'TRADE_OPENED'
    | 'TRADE_CLOSED'
    | 'SL_BREAKEVEN'
    | 'TRAILING_SL'
    | 'CONFLUENCE_VETO'
    | 'WHALE_ALERT'
    | 'RISK_HALT'
    | 'KILL_SWITCH';
  titleAr: string;
  messageAr: string;
  severity: 'info' | 'success' | 'warning' | 'danger';
  read: boolean;
}

export interface BrainAutopilotSettings {
  autopilotEnabled: boolean;          // Default: false (OFF)
  riskPerTradePct: number;            // Default: 1.0%
  maxLeverage: number;                // Default: 3x (1x to 20x)
  maxDailyLossPct: number;            // Default: 3.0%
  maxConsecutiveLosses: number;       // Default: 3
  maxNotionalEquityPct: number;       // Default: 300.0%
  minConfidence: number;              // Default: 60
  moveSlToBreakevenAtR: number;       // Default: 1.0 R
  takePartialProfitAtTp1: boolean;    // Default: true
  roundTripFeePct: number;            // Default: 0.25% (round-trip friction & fee)
  browserNotificationsEnabled: boolean;
  // --- New Smart Suite Settings ---
  confluenceGateEnabled: boolean;     // Require Master Confluence agreement before auto-entry
  minConfluenceLongScore: number;     // Minimum netConfluenceScore for Long (e.g. +15)
  maxConfluenceShortScore: number;    // Maximum netConfluenceScore for Short (e.g. -15)
  vetoOnLeverageConflict: boolean;    // Block Long entries when critical leverage conflict exists
  trailingStopEnabled: boolean;       // Dynamic Trailing Stop-Loss
  trailingActivationR: number;        // Activate trailing SL after reaching +X R (e.g. 1.0R)
  trailingCallbackPct: number;        // Trail distance % behind peak price (e.g. 1.2%)
  multiTierTpEnabled: boolean;        // 3-Tier Partial Take-Profit (TP1 / TP2 / TP3)
  tp1ClosePct: number;                // Default: 40%
  tp2ClosePct: number;                // Default: 35%
  tp3ClosePct: number;                // Default: 25%
  tp3RMultiple: number;               // Default: 3.5R
  soundAlertsEnabled: boolean;        // Web Audio instant sound chimes
  telegramDispatchEnabled: boolean;   // Dispatch alerts via server Telegram channel
  webhookDispatchEnabled: boolean;    // Dispatch alerts via server Webhook channel
  slackDispatchEnabled: boolean;      // Dispatch alerts via server Slack Incoming Webhook
  discordDispatchEnabled: boolean;    // Dispatch alerts via server Discord Webhook
  emailDispatchEnabled: boolean;      // Dispatch alerts via server SMTP Email
  whaleAlertThresholdUsd: number;     // Whale radar threshold (e.g. $100,000)
  // --- v2 Spot & Data Integrity Settings ---
  spotOnlyMode: boolean;              // Locks leverage to 1x, blocks Short, disables funding/liquidation
  allowLowCoverageAutoTrade: boolean; // Explicit user override when Live Data Coverage < 50%
}

export const DEFAULT_BRAIN_SETTINGS: BrainAutopilotSettings = {
  autopilotEnabled: false,
  riskPerTradePct: 1.0,
  maxLeverage: 3,
  maxDailyLossPct: 3.0,
  maxConsecutiveLosses: 3,
  maxNotionalEquityPct: 300.0,
  minConfidence: 60,
  moveSlToBreakevenAtR: 1.0,
  takePartialProfitAtTp1: true,
  roundTripFeePct: 0.25,
  browserNotificationsEnabled: false,
  confluenceGateEnabled: true,
  minConfluenceLongScore: 15,
  maxConfluenceShortScore: -15,
  vetoOnLeverageConflict: true,
  trailingStopEnabled: true,
  trailingActivationR: 1.0,
  trailingCallbackPct: 1.2,
  multiTierTpEnabled: true,
  tp1ClosePct: 40,
  tp2ClosePct: 35,
  tp3ClosePct: 25,
  tp3RMultiple: 3.5,
  soundAlertsEnabled: true,
  telegramDispatchEnabled: false,
  webhookDispatchEnabled: false,
  slackDispatchEnabled: false,
  discordDispatchEnabled: false,
  emailDispatchEnabled: false,
  whaleAlertThresholdUsd: 100000,
  spotOnlyMode: true,
  allowLowCoverageAutoTrade: false,
};

const STORAGE_KEYS = {
  ACTIVITY_LOG: 'brain_activity_log_v1',
  ALERTS: 'brain_alerts_v1',
  SETTINGS: 'brain_settings_v1',
  POSITIONS: 'brain_paper_positions_v1',
  DAILY_STATE: 'brain_daily_state_v1',
  TRADER_STATE: 'brain_trader_state_v1',
  PAPER_BALANCE: 'ctr_paper_balance',
  INITIAL_CAPITAL: 'ctr_paper_initial_capital',
  FAVORITES: 'crypto_user_favorites',
  SMART_ALERTS: 'crypto_smart_alerts',
};

// --- SETTINGS ---
export function loadBrainSettings(): BrainAutopilotSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (raw) return { ...DEFAULT_BRAIN_SETTINGS, ...JSON.parse(raw) };
  } catch {}
  return DEFAULT_BRAIN_SETTINGS;
}

export function saveBrainSettings(settings: BrainAutopilotSettings): void {
  try {
    localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
  } catch {}
}

// --- ACTIVITY LOG (APPEND-ONLY) ---
export function getBrainActivityLog(): BrainActivityEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.ACTIVITY_LOG);
    if (raw) return JSON.parse(raw);
  } catch {}
  return [];
}

export function appendBrainActivity(entry: Omit<BrainActivityEntry, 'id' | 'timestamp' | 'dateStr'>): BrainActivityEntry {
  const fullEntry: BrainActivityEntry = {
    ...entry,
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: Date.now(),
    dateStr: getLocalDateString(),
  };

  try {
    const list = getBrainActivityLog();
    // Keep last 1,000 log entries
    const updated = [fullEntry, ...list].slice(0, 1000);
    localStorage.setItem(STORAGE_KEYS.ACTIVITY_LOG, JSON.stringify(updated));
  } catch {}

  return fullEntry;
}

// --- DAILY SUMMARY CALCULATION ---
export function calculateDailySummary(dateStr: string = getLocalDateString()): BrainDailySummary {
  const allLogs = getBrainActivityLog();
  const dayLogs = allLogs.filter((l) => l.dateStr === dateStr);

  let totalAnalyses = 0;
  const breakdown = { ENTER_LONG: 0, ENTER_SHORT: 0, EXIT: 0, STAY_OUT: 0 };
  let tradesCount = 0;
  let winningTradesCount = 0;
  let losingTradesCount = 0;
  let totalPnlR = 0;
  let totalPnlUsdt = 0;
  let biggestWinnerR = 0;
  let biggestLoserR = 0;
  let riskGuardHaltsCount = 0;

  for (const log of dayLogs) {
    if (log.action === 'ANALYSIS') {
      totalAnalyses++;
      if (log.decision in breakdown) {
        breakdown[log.decision]++;
      }
    } else if (log.action === 'EXIT' || log.action === 'MANUAL_CLOSE') {
      tradesCount++;
      const pnlR = log.pnlR || 0;
      const pnlUsdt = log.pnlUsdt || 0;
      totalPnlR += pnlR;
      totalPnlUsdt += pnlUsdt;

      if (pnlR > 0) {
        winningTradesCount++;
        if (pnlR > biggestWinnerR) biggestWinnerR = pnlR;
      } else if (pnlR < 0) {
        losingTradesCount++;
        if (pnlR < biggestLoserR) biggestLoserR = pnlR;
      }
    } else if (log.action === 'HALT') {
      riskGuardHaltsCount++;
    }
  }

  const winRatePct =
    tradesCount > 0 ? Number(((winningTradesCount / tradesCount) * 100).toFixed(1)) : 0;

  return {
    dateStr,
    totalAnalyses,
    decisionsBreakdown: breakdown,
    tradesCount,
    winningTradesCount,
    losingTradesCount,
    winRatePct,
    totalPnlR: Number(totalPnlR.toFixed(2)),
    totalPnlUsdt: Number(totalPnlUsdt.toFixed(2)),
    biggestWinnerR: Number(biggestWinnerR.toFixed(2)),
    biggestLoserR: Number(biggestLoserR.toFixed(2)),
    riskGuardHaltsCount,
  };
}

// --- ALERTS ---
export function getBrainAlerts(): BrainAlert[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.ALERTS);
    if (raw) return JSON.parse(raw);
  } catch {}
  return [];
}

export function addBrainAlert(alert: Omit<BrainAlert, 'id' | 'timestamp' | 'read'>): BrainAlert {
  const fullAlert: BrainAlert = {
    ...alert,
    id: `alert_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    read: false,
  };

  try {
    const list = getBrainAlerts();
    const updated = [fullAlert, ...list].slice(0, 100);
    localStorage.setItem(STORAGE_KEYS.ALERTS, JSON.stringify(updated));
  } catch {}

  // Trigger browser notification if permitted and enabled
  try {
    const settings = loadBrainSettings();
    if (
      settings.browserNotificationsEnabled &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      new Notification(`[العقل المدبر] ${fullAlert.titleAr}`, {
        body: fullAlert.messageAr,
        icon: '/favicon.ico',
      });
    }
  } catch {}

  return fullAlert;
}

export function markAlertAsRead(id: string): void {
  try {
    const list = getBrainAlerts();
    const updated = list.map((a) => (a.id === id ? { ...a, read: true } : a));
    localStorage.setItem(STORAGE_KEYS.ALERTS, JSON.stringify(updated));
  } catch {}
}

export function clearAllAlerts(): void {
  try {
    localStorage.setItem(STORAGE_KEYS.ALERTS, JSON.stringify([]));
  } catch {}
}

// --- FULL LOCAL JSON BACKUP (EXPORT & VALIDATED IMPORT) ---
export interface LocalBackupSnapshot {
  schemaVersion: 'smart_suite_backup_v1';
  exportedAt: string;
  settings: BrainAutopilotSettings;
  traderState: Record<string, unknown> | null;
  paperBalance: string | null;
  initialCapital: string | null;
  positions: unknown[];
  activityLog: BrainActivityEntry[];
  alerts: BrainAlert[];
  favorites: string[];
  smartAlerts: unknown[];
}

export interface BackupImportValidationResult {
  valid: boolean;
  errorAr?: string;
  summary?: {
    exportedAt: string;
    positionsCount: number;
    alertsCount: number;
    activityCount: number;
    favoritesCount: number;
    capitalUsdt: number;
  };
  snapshot?: LocalBackupSnapshot;
}

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function exportFullLocalBackup(): LocalBackupSnapshot {
  const settings = loadBrainSettings();
  return {
    schemaVersion: 'smart_suite_backup_v1',
    exportedAt: new Date().toISOString(),
    settings,
    traderState: safeReadJson<Record<string, unknown> | null>(STORAGE_KEYS.TRADER_STATE, null),
    paperBalance: typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEYS.PAPER_BALANCE) : null,
    initialCapital: typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEYS.INITIAL_CAPITAL) : null,
    positions: safeReadJson<unknown[]>(STORAGE_KEYS.POSITIONS, []),
    activityLog: safeReadJson<BrainActivityEntry[]>(STORAGE_KEYS.ACTIVITY_LOG, []),
    alerts: safeReadJson<BrainAlert[]>(STORAGE_KEYS.ALERTS, []),
    favorites: safeReadJson<string[]>(STORAGE_KEYS.FAVORITES, ['BTC', 'ETH', 'SOL', 'PYTH']),
    smartAlerts: safeReadJson<unknown[]>(STORAGE_KEYS.SMART_ALERTS, []),
  };
}

export function validateBackupSnapshot(rawJsonText: string): BackupImportValidationResult {
  if (!rawJsonText || typeof rawJsonText !== 'string' || rawJsonText.length > 5_000_000) {
    return { valid: false, errorAr: 'ملف النسخة الاحتياطية فارغ أو يتجاوز الحد المسموح (5MB).' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    return { valid: false, errorAr: 'تنسيق JSON غير صالح؛ تعذّر قراءة الملف.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { valid: false, errorAr: 'بنية الملف غير متوافقة مع النسخة الاحتياطية.' };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== 'smart_suite_backup_v1') {
    return { valid: false, errorAr: 'إصدار النسخة الاحتياطية غير مدعوم (يجب أن يكون smart_suite_backup_v1).' };
  }
  if (!obj.settings || typeof obj.settings !== 'object') {
    return { valid: false, errorAr: 'ملف النسخة الاحتياطية يفتقد إعدادات النظام.' };
  }
  if (!Array.isArray(obj.positions) || !Array.isArray(obj.favorites)) {
    return { valid: false, errorAr: 'ملف النسخة الاحتياطية يفتقد قوائم الصفقات أو المفضلات.' };
  }

  const sanitizedSettings: BrainAutopilotSettings = {
    ...DEFAULT_BRAIN_SETTINGS,
    ...(obj.settings as Partial<BrainAutopilotSettings>),
  };

  const sanitizedFavorites = (obj.favorites as unknown[])
    .filter((s): s is string => typeof s === 'string' && /^[A-Za-z0-9]{2,12}$/.test(s.trim()))
    .map((s) => s.trim().toUpperCase())
    .slice(0, 40);

  const snapshot: LocalBackupSnapshot = {
    schemaVersion: 'smart_suite_backup_v1',
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
    settings: sanitizedSettings,
    traderState:
      obj.traderState && typeof obj.traderState === 'object'
        ? (obj.traderState as Record<string, unknown>)
        : null,
    paperBalance: typeof obj.paperBalance === 'string' ? obj.paperBalance : null,
    initialCapital: typeof obj.initialCapital === 'string' ? obj.initialCapital : null,
    positions: (obj.positions as unknown[]).slice(0, 250),
    activityLog: Array.isArray(obj.activityLog) ? (obj.activityLog as BrainActivityEntry[]).slice(0, 1000) : [],
    alerts: Array.isArray(obj.alerts) ? (obj.alerts as BrainAlert[]).slice(0, 100) : [],
    favorites: sanitizedFavorites.length > 0 ? sanitizedFavorites : ['BTC', 'ETH', 'SOL', 'PYTH'],
    smartAlerts: Array.isArray(obj.smartAlerts) ? (obj.smartAlerts as unknown[]).slice(0, 100) : [],
  };

  const capNum =
    Number(snapshot.paperBalance) ||
    Number(snapshot.initialCapital) ||
    10000;

  return {
    valid: true,
    snapshot,
    summary: {
      exportedAt: snapshot.exportedAt,
      positionsCount: snapshot.positions.length,
      alertsCount: snapshot.alerts.length,
      activityCount: snapshot.activityLog.length,
      favoritesCount: snapshot.favorites.length,
      capitalUsdt: Number(capNum.toFixed(2)),
    },
  };
}

export function importFullLocalBackup(rawJsonText: string): BackupImportValidationResult {
  const check = validateBackupSnapshot(rawJsonText);
  if (!check.valid || !check.snapshot) {
    return check;
  }
  const snap = check.snapshot;
  try {
    localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(snap.settings));
    localStorage.setItem(STORAGE_KEYS.POSITIONS, JSON.stringify(snap.positions));
    localStorage.setItem(STORAGE_KEYS.ACTIVITY_LOG, JSON.stringify(snap.activityLog));
    localStorage.setItem(STORAGE_KEYS.ALERTS, JSON.stringify(snap.alerts));
    localStorage.setItem(STORAGE_KEYS.FAVORITES, JSON.stringify(snap.favorites));
    localStorage.setItem(STORAGE_KEYS.SMART_ALERTS, JSON.stringify(snap.smartAlerts));
    if (snap.traderState) {
      localStorage.setItem(STORAGE_KEYS.TRADER_STATE, JSON.stringify(snap.traderState));
    }
    if (snap.paperBalance) {
      localStorage.setItem(STORAGE_KEYS.PAPER_BALANCE, snap.paperBalance);
    }
    if (snap.initialCapital) {
      localStorage.setItem(STORAGE_KEYS.INITIAL_CAPITAL, snap.initialCapital);
    }
  } catch {
    return { valid: false, errorAr: 'تعذّر حفظ البيانات المستوردة في التخزين المحلي للمتصفح.' };
  }
  return check;
}

