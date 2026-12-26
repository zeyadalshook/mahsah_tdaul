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
