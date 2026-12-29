import type Database from 'better-sqlite3';
import { PAPER_BUDGET, type PaperSnapshot } from '../../shared/paperAccount';
import type { TestnetDriftSummary } from '../execution/testnetService';
import type { BridgeSourceEngine } from '../execution/paperTestnetBridge';

export type DigestFetcher = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number }>;

const routeLabels: Record<string, string> = {
  v1: 'V1 (اتساع صاعد ≥5 عملات)',
  v3: 'V3 (سوق متوازن)',
  defense: 'دفاع (إيقاف الشراء ≥4 عملات تحت الضغط)',
};

const pct = (equity: number) => {
  const v = (equity / PAPER_BUDGET - 1) * 100;
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
};

const signedUsdt = (diff: number) => `${diff >= 0 ? '+' : ''}${diff.toFixed(2)} USDT`;

export function formatDailyDigestArabic(
  snapshot: PaperSnapshot,
  drift?: TestnetDriftSummary | null,
  bridgeEngine: BridgeSourceEngine = 'paper',
): string {
  const day = new Date(snapshot.timestamp).toISOString().slice(0, 10);
  const lines: string[] = [
    `📊 التقرير الورقي اليومي (${day} UTC) • DRY_RUN=true`,
    `الحالة: ${snapshot.systemState}${snapshot.haltReason ? ` (${snapshot.haltReason})` : ''}`,
    `• المحفظة الأساسية: ${snapshot.equity.toFixed(2)} USDT (${pct(snapshot.equity)} | DD ${snapshot.maxDrawdownPct.toFixed(2)}% | مغلقة ${snapshot.closed})`,
  ];

  const v10 = snapshot.v10Comparison;
  if (v10) {
    if (v10.dailyRoute) {
      lines.push(
        `• مسار السوق: ${routeLabels[v10.dailyRoute.route] ?? v10.dailyRoute.route} (صعود ${v10.dailyRoute.rising}/${v10.dailyRoute.total})`,
      );
    }
    lines.push('--- مقارنة V10 الحية مقابل V9 (paper_trial_v10) ---');
    lines.push(
      `• V9 الرسمي: ${v10.v9.equity.toFixed(2)} USDT (${pct(v10.v9.equity)} | DD ${v10.v9.maxDrawdownPct.toFixed(2)}% | مفتوحة ${v10.v9.positions})`,
    );
    lines.push(
      `• V10 المحافظ (15%): ${v10.v10Cons.equity.toFixed(2)} USDT (${pct(v10.v10Cons.equity)} | فرق عن V9: ${signedUsdt(v10.v10Cons.equity - v10.v9.equity)} | DD ${v10.v10Cons.maxDrawdownPct.toFixed(2)}%)`,
    );
    lines.push(
      `• V10 المتوازن (30%): ${v10.v10Bal.equity.toFixed(2)} USDT (${pct(v10.v10Bal.equity)} | فرق عن V9: ${signedUsdt(v10.v10Bal.equity - v10.v9.equity)} | DD ${v10.v10Bal.maxDrawdownPct.toFixed(2)}%)`,
    );
  }

  const v11 = snapshot.v11Comparison;
  if (v11) {
    lines.push('--- مقارنة V11 All-Weather الحية (paper_trial_v11) ---');
    lines.push(
      `• V11 المحافظ (Vol 10%): ${v11.v11Cons.equity.toFixed(2)} USDT (${pct(v11.v11Cons.equity)} | فرق عن V9: ${signedUsdt(v11.v11Cons.equity - v11.v9.equity)} | DD ${v11.v11Cons.maxDrawdownPct.toFixed(2)}%)`,
    );
    lines.push(
      `• V11 المتوازن (Vol 16%): ${v11.v11Bal.equity.toFixed(2)} USDT (${pct(v11.v11Bal.equity)} | فرق عن V9: ${signedUsdt(v11.v11Bal.equity - v11.v9.equity)} | DD ${v11.v11Bal.maxDrawdownPct.toFixed(2)}%)`,
    );
  }

  const v12 = snapshot.v12Comparison;
  if (v12) {
    lines.push('--- مقارنة V12 Hybrid Champion الحية (paper_trial_v12) ---');
    lines.push(
      `• V12 المحافظ (Vol 24%): ${v12.v12Cons.equity.toFixed(2)} USDT (${pct(v12.v12Cons.equity)} | فرق عن V9: ${signedUsdt(v12.v12Cons.equity - v12.v9.equity)} | DD ${v12.v12Cons.maxDrawdownPct.toFixed(2)}%)`,
    );
    lines.push(
      `• V12 المتوازن (Vol 36%): ${v12.v12Bal.equity.toFixed(2)} USDT (${pct(v12.v12Bal.equity)} | فرق عن V9: ${signedUsdt(v12.v12Bal.equity - v12.v9.equity)} | DD ${v12.v12Bal.maxDrawdownPct.toFixed(2)}%)`,
    );
  }

  if (drift) {
    lines.push('--- حالة جسر Binance Spot Testnet ---');
    lines.push(
      `• المحرك المربوط: ${bridgeEngine} | صفقات مقاسة: ${drift.count} | متوسط الانزلاق: ${drift.avgSlippageBps.toFixed(2)} bps | إجمالي الفجوة: ${drift.totalDriftUsdt.toFixed(4)} USDT`,
    );
    if (drift.halted) {
      lines.push(`⚠️ دخول Testnet موقوف تلقائياً: ${drift.haltReason ?? 'فجوة مطابقة أو تعذّر أمر الوقف'}`);
    }
  }

  lines.push('🔒 تنبيه: تداول ورقي / Testnet فقط — لا توجد أموال حقيقية.');
  return lines.join('\n');
}

export class DailyDigestScheduler {
  constructor(
    private readonly db: Database.Database,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetcher: DigestFetcher = (url, init) => fetch(url, init),
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS paper_digest_v1 (
        day TEXT PRIMARY KEY,
        sent_at INTEGER NOT NULL,
        channel TEXT NOT NULL
      );
    `);
  }

  public isEnabled(): boolean {
    return (
      this.env.TELEGRAM_DAILY_DIGEST === 'true' &&
      !!this.env.TELEGRAM_BOT_TOKEN?.trim() &&
      !!this.env.TELEGRAM_CHAT_ID?.trim()
    );
  }

  public wasSent(utcDay: string): boolean {
    const row = this.db.prepare('SELECT day FROM paper_digest_v1 WHERE day=?').get(utcDay);
    return !!row;
  }

  // Sends at most once per UTC day after a complete paper observation. Never throws back to PaperEngine.
  public async maybeSend(
    snapshot: PaperSnapshot,
    drift?: TestnetDriftSummary | null,
    bridgeEngine: BridgeSourceEngine = 'paper',
  ): Promise<{ sent: boolean; reason?: string; day: string }> {
    const utcDay = new Date(snapshot.timestamp).toISOString().slice(0, 10);
    if (!this.isEnabled()) return { sent: false, reason: 'DIGEST_DISABLED', day: utcDay };
    if (snapshot.systemState === 'OFF' || !snapshot.lastComplete) {
      return { sent: false, reason: 'NO_COMPLETE_OBSERVATION', day: utcDay };
    }
    if (this.wasSent(utcDay)) return { sent: false, reason: 'ALREADY_SENT_TODAY', day: utcDay };

    const text = formatDailyDigestArabic(snapshot, drift, bridgeEngine);
    const token = this.env.TELEGRAM_BOT_TOKEN!.trim();
    const chatId = this.env.TELEGRAM_CHAT_ID!.trim();
    const url = `https://api.telegram.org/bot${token}/sendMessage`;

    try {
      const res = await this.fetcher(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      });
      if (!res.ok) return { sent: false, reason: `TELEGRAM_HTTP_${res.status}`, day: utcDay };
      this.db
        .prepare('INSERT OR IGNORE INTO paper_digest_v1(day, sent_at, channel) VALUES (?,?,?)')
        .run(utcDay, Date.now(), 'telegram');
      return { sent: true, day: utcDay };
    } catch (err: any) {
      console.error('[DailyDigestScheduler] Telegram dispatch failed:', err?.message ?? err);
      return { sent: false, reason: String(err?.message ?? 'TELEGRAM_ERROR'), day: utcDay };
    }
  }
}

export function formatWeeklyDigestArabic(
  snapshot: PaperSnapshot,
  drift?: TestnetDriftSummary | null,
  bridgeEngine: BridgeSourceEngine = 'paper',
): string {
  const date = new Date(snapshot.timestamp).toISOString().slice(0, 10);
  const v12 = snapshot.v12Comparison;
  const v10 = snapshot.v10Comparison;
  const lines = [
    `📅 الملخص الأسبوعي للنظام (الأحد ${date} UTC) • DRY_RUN=true`,
    `• المحفظة الأساسية: ${snapshot.equity.toFixed(2)} USDT (${pct(snapshot.equity)} | أقصى تراجع ${snapshot.maxDrawdownPct.toFixed(2)}%)`,
  ];
  if (v12) {
    lines.push('--- ترتيب الأداء الحي (paper_trial_v12) ---');
    lines.push(`• V9 الرسمي: ${v12.v9.equity.toFixed(2)} USDT (${pct(v12.v9.equity)} | DD ${v12.v9.maxDrawdownPct.toFixed(2)}%)`);
    lines.push(`• V10 المتوازن: ${v12.v10Bal.equity.toFixed(2)} USDT (${pct(v12.v10Bal.equity)} | DD ${v12.v10Bal.maxDrawdownPct.toFixed(2)}%)`);
    lines.push(`• V11 المتوازن (دون RSI2): ${v12.v11Bal.equity.toFixed(2)} USDT (${pct(v12.v11Bal.equity)} | DD ${v12.v11Bal.maxDrawdownPct.toFixed(2)}%)`);
    lines.push(`• V12 المتوازن الهجين: ${v12.v12Bal.equity.toFixed(2)} USDT (${pct(v12.v12Bal.equity)} | DD ${v12.v12Bal.maxDrawdownPct.toFixed(2)}%)`);
    lines.push(`• أيام الرصد المسجّلة: ${v12.marks.length}`);
  } else if (v10) {
    lines.push(`• V9: ${v10.v9.equity.toFixed(2)} USDT | V10 المتوازن: ${v10.v10Bal.equity.toFixed(2)} USDT`);
  }
  if (drift) {
    lines.push(
      `• Testnet (${bridgeEngine}): ${drift.count} صفقات | متوسط الانزلاق ${drift.avgSlippageBps.toFixed(2)} bps | الإيقاف: ${drift.halted ? 'مفعّل ⚠️' : 'سليم'}`,
    );
  }
  lines.push('🔒 تداول ورقي / Testnet فقط — بوابات الترقية مفعّلة.');
  return lines.join('\n');
}

// Dispatches one weekly Sunday (>= 00:05 UTC) Telegram summary per UTC week, persisted across restarts.
export class WeeklyDigestScheduler {
  constructor(
    private readonly db: Database.Database,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetcher: DigestFetcher = (url, init) => fetch(url, init),
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS paper_weekly_digest_v1 (
        week_key TEXT PRIMARY KEY,
        sent_at INTEGER NOT NULL,
        channel TEXT NOT NULL
      );
    `);
  }

  public isEnabled(): boolean {
    return (
      this.env.TELEGRAM_DAILY_DIGEST === 'true' &&
      !!this.env.TELEGRAM_BOT_TOKEN?.trim() &&
      !!this.env.TELEGRAM_CHAT_ID?.trim()
    );
  }

  public isSundayDispatchWindow(timestampMs: number): boolean {
    const d = new Date(timestampMs);
    return d.getUTCDay() === 0 && (d.getUTCHours() > 0 || d.getUTCMinutes() >= 5);
  }

  public weekKey(timestampMs: number): string {
    return new Date(timestampMs).toISOString().slice(0, 10);
  }

  public async maybeSend(
    snapshot: PaperSnapshot,
    drift?: TestnetDriftSummary | null,
    bridgeEngine: BridgeSourceEngine = 'paper',
  ): Promise<{ sent: boolean; reason?: string; weekKey: string }> {
    const wk = this.weekKey(snapshot.timestamp);
    if (!this.isEnabled()) return { sent: false, reason: 'DIGEST_DISABLED', weekKey: wk };
    if (!this.isSundayDispatchWindow(snapshot.timestamp)) {
      return { sent: false, reason: 'NOT_SUNDAY_WINDOW', weekKey: wk };
    }
    if (snapshot.systemState === 'OFF' || !snapshot.lastComplete) {
      return { sent: false, reason: 'NO_COMPLETE_OBSERVATION', weekKey: wk };
    }
    const existing = this.db.prepare('SELECT week_key FROM paper_weekly_digest_v1 WHERE week_key=?').get(wk);
    if (existing) return { sent: false, reason: 'ALREADY_SENT_THIS_WEEK', weekKey: wk };

    const text = formatWeeklyDigestArabic(snapshot, drift, bridgeEngine);
    const token = this.env.TELEGRAM_BOT_TOKEN!.trim();
    const chatId = this.env.TELEGRAM_CHAT_ID!.trim();
    try {
      const res = await this.fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      });
      if (!res.ok) return { sent: false, reason: `TELEGRAM_HTTP_${res.status}`, weekKey: wk };
      this.db
        .prepare('INSERT OR IGNORE INTO paper_weekly_digest_v1(week_key, sent_at, channel) VALUES (?,?,?)')
        .run(wk, Date.now(), 'telegram');
      return { sent: true, weekKey: wk };
    } catch (err: any) {
      return { sent: false, reason: String(err?.message ?? 'TELEGRAM_ERROR'), weekKey: wk };
    }
  }
}
