import { structuredLog } from '../middleware/observability';

export type WatchdogFetcher = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number }>;

export interface WatchdogProbeInput {
  now: number;
  systemState: 'OFF' | 'PAPER' | 'HALT';
  lastComplete: number | null;
  dbQuickCheck: string;
  testnetHalted: boolean;
  testnetHaltReason: string | null;
  maxDriftPct?: number;
}

export interface WatchdogIncident {
  key: string;
  severity: 'warn' | 'critical';
  messageAr: string;
}

export const WATCHDOG_FEED_STALE_MS = 5 * 60_000;
export const WATCHDOG_COOLDOWN_MS = 30 * 60_000;

// Proactive SRE Watchdog with per-incident 30-minute cooldown to prevent alert storms.
export class SreWatchdog {
  private readonly lastAlerted = new Map<string, number>();
  private lastIncidents: WatchdogIncident[] = [];
  private lastCheckAt: number | null = null;

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetcher: WatchdogFetcher = (url, init) => fetch(url, init),
    private readonly cooldownMs = WATCHDOG_COOLDOWN_MS,
  ) {}

  public status() {
    return {
      lastCheckAt: this.lastCheckAt,
      activeIncidents: this.lastIncidents,
      telegramConfigured: !!(this.env.TELEGRAM_BOT_TOKEN?.trim() && this.env.TELEGRAM_CHAT_ID?.trim()),
    };
  }

  public detectIncidents(input: WatchdogProbeInput): WatchdogIncident[] {
    const incidents: WatchdogIncident[] = [];
    if (input.dbQuickCheck !== 'ok') {
      incidents.push({
        key: 'db_integrity',
        severity: 'critical',
        messageAr: `فشل فحص سلامة قاعدة البيانات SQLite (quick_check=${input.dbQuickCheck}).`,
      });
    }
    if (
      input.systemState === 'PAPER' &&
      input.lastComplete !== null &&
      input.now - input.lastComplete > WATCHDOG_FEED_STALE_MS
    ) {
      const mins = Math.round((input.now - input.lastComplete) / 60_000);
      incidents.push({
        key: 'feed_stale',
        severity: 'warn',
        messageAr: `انقطاع تغذية الأسعار الورقية منذ ${mins} دقيقة (> 5 دقائق).`,
      });
    }
    if (input.testnetHalted) {
      incidents.push({
        key: 'testnet_halted',
        severity: 'critical',
        messageAr: `تم إيقاف دخول Binance Spot Testnet تلقائياً: ${input.testnetHaltReason ?? 'سبب غير محدد'}.`,
      });
    }
    if ((input.maxDriftPct ?? 0) > 1.0) {
      incidents.push({
        key: 'drift_exceeded',
        severity: 'critical',
        messageAr: `تجاوزت فجوة مطابقة الأرصدة حد 1% (الفرق المرصود ${(input.maxDriftPct ?? 0).toFixed(2)}%).`,
      });
    }
    return incidents;
  }

  public async checkAndAlert(input: WatchdogProbeInput): Promise<{
    incidents: WatchdogIncident[];
    dispatchedKeys: string[];
    throttledKeys: string[];
  }> {
    this.lastCheckAt = input.now;
    const incidents = this.detectIncidents(input);
    this.lastIncidents = incidents;
    const dispatchedKeys: string[] = [];
    const throttledKeys: string[] = [];

    const token = this.env.TELEGRAM_BOT_TOKEN?.trim();
    const chatId = this.env.TELEGRAM_CHAT_ID?.trim();

    for (const inc of incidents) {
      const prev = this.lastAlerted.get(inc.key) ?? 0;
      if (prev > 0 && input.now - prev < this.cooldownMs) {
        throttledKeys.push(inc.key);
        continue;
      }
      structuredLog(inc.severity === 'critical' ? 'error' : 'warn', 'watchdog.incident', {
        key: inc.key,
        message: inc.messageAr,
      });

      if (token && chatId) {
        try {
          const res = await this.fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: `${inc.severity === 'critical' ? '🚨' : '⚠️'} تنبيه مراقبة SRE:\n${inc.messageAr}`,
              disable_web_page_preview: true,
            }),
          });
          if (res.ok) {
            this.lastAlerted.set(inc.key, input.now);
            dispatchedKeys.push(inc.key);
          }
        } catch {
          // Never throw back into server loop
        }
      } else {
        this.lastAlerted.set(inc.key, input.now);
        dispatchedKeys.push(inc.key);
      }
    }
    return { incidents, dispatchedKeys, throttledKeys };
  }
}
