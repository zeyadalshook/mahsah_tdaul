import nodemailer from 'nodemailer';

export type SignalChannelName = 'telegram' | 'webhook' | 'slack' | 'discord' | 'email';

export interface SignalDispatchPayload {
  title: string;
  symbol?: string;
  side?: string;
  confluenceScore?: number;
  message: string;
  price?: number;
  stopLoss?: number;
  tp1?: number;
  tp2?: number;
  isTest?: boolean;
}

export interface ChannelDispatchResult {
  channel: SignalChannelName;
  ok: boolean;
  statusCode?: number;
  messageAr: string;
}

export interface ChannelReadinessMap {
  telegram: { configured: boolean; labelAr: string };
  webhook: { configured: boolean; labelAr: string };
  slack: { configured: boolean; labelAr: string };
  discord: { configured: boolean; labelAr: string };
  email: { configured: boolean; labelAr: string };
}

export interface SignalDispatchEnv {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  SIGNAL_WEBHOOK_URL?: string;
  SLACK_WEBHOOK_URL?: string;
  DISCORD_WEBHOOK_URL?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  ALERT_EMAIL_TO?: string;
}

/**
 * Validates outbound webhook URLs strictly:
 * - Only HTTPS scheme allowed
 * - Blocks localhost, loopback, link-local, metadata, and private RFC1918/IPv6 ranges
 * - Optional host allowlist suffix verification (e.g. hooks.slack.com, discord.com)
 */
export function isSafeExternalHttpsUrl(
  rawUrl: string,
  allowedHostSuffixes?: string[]
): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return false;

    const blockedExact = new Set([
      'localhost',
      '0.0.0.0',
      '127.0.0.1',
      '::1',
      '169.254.169.254',
      'metadata.google.internal',
    ]);
    if (blockedExact.has(host)) return false;

    // Block private IPv4 and loopback/link-local ranges
    if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) {
      return false;
    }
    // Block unique local / link-local IPv6
    if (/^(fc|fd|fe80:)/i.test(host)) {
      return false;
    }
    // Reject bare numeric decimal/hex IP encodings
    if (/^\d+$/.test(host) || /^0x/i.test(host)) {
      return false;
    }

    if (allowedHostSuffixes && allowedHostSuffixes.length > 0) {
      const okSuffix = allowedHostSuffixes.some(
        (suffix) => host === suffix || host.endsWith(`.${suffix}`)
      );
      if (!okSuffix) return false;
    }

    return true;
  } catch {
    return false;
  }
}

export function getChannelReadiness(env: SignalDispatchEnv = process.env): ChannelReadinessMap {
  return {
    telegram: {
      configured: Boolean(env.TELEGRAM_BOT_TOKEN?.trim() && env.TELEGRAM_CHAT_ID?.trim()),
      labelAr: 'Telegram Bot',
    },
    webhook: {
      configured: Boolean(
        env.SIGNAL_WEBHOOK_URL?.trim() && isSafeExternalHttpsUrl(env.SIGNAL_WEBHOOK_URL)
      ),
      labelAr: 'Generic HTTPS Webhook',
    },
    slack: {
      configured: Boolean(
        env.SLACK_WEBHOOK_URL?.trim() &&
          isSafeExternalHttpsUrl(env.SLACK_WEBHOOK_URL, ['hooks.slack.com', 'slack.com'])
      ),
      labelAr: 'Slack Incoming Webhook',
    },
    discord: {
      configured: Boolean(
        env.DISCORD_WEBHOOK_URL?.trim() &&
          isSafeExternalHttpsUrl(env.DISCORD_WEBHOOK_URL, ['discord.com', 'discordapp.com'])
      ),
      labelAr: 'Discord Webhook',
    },
    email: {
      configured: Boolean(
        env.SMTP_HOST?.trim() &&
          env.SMTP_USER?.trim() &&
          env.SMTP_PASS?.trim() &&
          env.ALERT_EMAIL_TO?.trim()
      ),
      labelAr: 'البريد الإلكتروني (SMTP)',
    },
  };
}

function buildMetricsSummaryLine(payload: SignalDispatchPayload): string {
  const parts: string[] = [];
  if (payload.symbol) parts.push(`العملة: ${payload.symbol}`);
  if (payload.side) parts.push(`الاتجاه: ${payload.side}`);
  if (typeof payload.confluenceScore === 'number') {
    parts.push(`التوافق: ${payload.confluenceScore >= 0 ? '+' : ''}${payload.confluenceScore.toFixed(1)}`);
  }
  if (typeof payload.price === 'number' && payload.price > 0) parts.push(`السعر: $${payload.price}`);
  if (typeof payload.stopLoss === 'number' && payload.stopLoss > 0) parts.push(`الوقف: $${payload.stopLoss}`);
  if (typeof payload.tp1 === 'number' && payload.tp1 > 0) parts.push(`TP1: $${payload.tp1}`);
  if (typeof payload.tp2 === 'number' && payload.tp2 > 0) parts.push(`TP2: $${payload.tp2}`);
  return parts.join(' | ');
}

export function formatSlackPayload(payload: SignalDispatchPayload): Record<string, unknown> {
  const summary = buildMetricsSummaryLine(payload);
  const tag = payload.isTest ? '🧪 [اختبار]' : '📊 [إشارة]';
  const blocks: Record<string, unknown>[] = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `${tag} ${payload.title}`.slice(0, 150),
        emoji: true,
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: [payload.message, summary ? `\`${summary}\`` : ''].filter(Boolean).join('\n'),
      },
    },
  ];
  return {
    text: `${tag} ${payload.title} — ${payload.message}`,
    blocks,
  };
}

export function formatDiscordPayload(payload: SignalDispatchPayload): Record<string, unknown> {
  const summary = buildMetricsSummaryLine(payload);
  const isBull = (payload.confluenceScore ?? 0) >= 0;
  const color = payload.isTest ? 0x3b82f6 : isBull ? 0x10b981 : 0xf43f5e;
  const fields: Array<{ name: string; value: string; inline: boolean }> = [];
  if (payload.symbol) fields.push({ name: 'العملة', value: payload.symbol, inline: true });
  if (payload.side) fields.push({ name: 'الاتجاه', value: payload.side, inline: true });
  if (typeof payload.confluenceScore === 'number') {
    fields.push({
      name: 'نقاط التوافق',
      value: `${payload.confluenceScore >= 0 ? '+' : ''}${payload.confluenceScore.toFixed(1)}`,
      inline: true,
    });
  }
  if (typeof payload.price === 'number' && payload.price > 0) {
    fields.push({ name: 'السعر', value: `$${payload.price}`, inline: true });
  }
  if (typeof payload.stopLoss === 'number' && payload.stopLoss > 0) {
    fields.push({ name: 'وقف الخسارة', value: `$${payload.stopLoss}`, inline: true });
  }
  if (typeof payload.tp1 === 'number' && payload.tp1 > 0) {
    fields.push({ name: 'TP1 / TP2', value: `$${payload.tp1}${payload.tp2 ? ` / $${payload.tp2}` : ''}`, inline: true });
  }

  return {
    content: payload.isTest
      ? `🧪 تنبيه تجريبي: ${payload.title}`
      : `📊 ${payload.title}${summary ? ` — ${summary}` : ''}`,
    embeds: [
      {
        title: payload.title.slice(0, 240),
        description: payload.message.slice(0, 1800),
        color,
        fields,
        timestamp: new Date().toISOString(),
        footer: { text: 'منصة القراءة الفنية والأساسية — Paper Trading Only' },
      },
    ],
  };
}

export function formatEmailPayload(
  payload: SignalDispatchPayload,
  fromAddress: string,
  toAddress: string
): {
  from: string;
  to: string;
  subject: string;
  text: string;
} {
  const prefix = payload.isTest ? '[اختبار] ' : '[إشارة تداول] ';
  const summary = buildMetricsSummaryLine(payload);
  const lines = [
    payload.title,
    '',
    payload.message,
    summary ? `\nالتفاصيل: ${summary}` : '',
    `\nالوقت: ${new Date().toISOString()}`,
    'ملاحظة: جميع الصفقات افتراضية (Paper Trading) للأغراض التحليلية.',
  ].filter((l) => l !== '');

  return {
    from: fromAddress,
    to: toAddress,
    subject: `${prefix}${payload.title}`.slice(0, 180),
    text: lines.join('\n'),
  };
}

export interface DispatchDependencies {
  fetchFn?: typeof fetch;
  createSmtpTransport?: (config: {
    host: string;
    port: number;
    secure: boolean;
    auth: { user: string; pass: string };
  }) => { sendMail: (mail: { from: string; to: string; subject: string; text: string }) => Promise<{ messageId?: string }> };
}

export async function dispatchMultiChannelSignal(params: {
  channels: SignalChannelName[];
  payload: SignalDispatchPayload;
  env?: SignalDispatchEnv;
  deps?: DispatchDependencies;
}): Promise<ChannelDispatchResult[]> {
  const env = params.env ?? process.env;
  const fetchFn = params.deps?.fetchFn ?? fetch;
  const createSmtpTransport =
    params.deps?.createSmtpTransport ??
    ((cfg) => nodemailer.createTransport(cfg));
  const payload = params.payload;
  const results: ChannelDispatchResult[] = [];

  for (const ch of params.channels) {
    try {
      if (ch === 'telegram') {
        const token = env.TELEGRAM_BOT_TOKEN?.trim();
        const chatId = env.TELEGRAM_CHAT_ID?.trim();
        if (!token || !chatId) {
          results.push({
            channel: 'telegram',
            ok: false,
            messageAr: 'غير مهيأ على الخادم (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID غير مضبوط).',
          });
          continue;
        }
        const summary = buildMetricsSummaryLine(payload);
        const text = `${payload.isTest ? '🧪 [اختبار]' : '📊'} ${payload.title}\n${payload.message}${summary ? `\n${summary}` : ''}`;
        const tgRes = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
          signal: AbortSignal.timeout(7000),
        });
        results.push({
          channel: 'telegram',
          ok: tgRes.ok,
          statusCode: tgRes.status,
          messageAr: tgRes.ok
            ? 'تم الإرسال إلى Telegram بنجاح.'
            : `رفض Telegram الإرسال (رمز ${tgRes.status}).`,
        });
      } else if (ch === 'webhook') {
        const url = env.SIGNAL_WEBHOOK_URL?.trim();
        if (!url) {
          results.push({
            channel: 'webhook',
            ok: false,
            messageAr: 'غير مهيأ على الخادم (SIGNAL_WEBHOOK_URL غير مضبوط).',
          });
          continue;
        }
        if (!isSafeExternalHttpsUrl(url)) {
          results.push({
            channel: 'webhook',
            ok: false,
            messageAr: 'تم رفض رابط Webhook لأنه يجب أن يكون HTTPS عاماً وآمناً.',
          });
          continue;
        }
        const whRes = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: 'crypto-analysis-platform-v2',
            ...payload,
            sentAt: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(7000),
        });
        results.push({
          channel: 'webhook',
          ok: whRes.ok,
          statusCode: whRes.status,
          messageAr: whRes.ok
            ? 'تم إرسال الإشارة إلى Webhook بنجاح.'
            : `فشل تسليم Webhook (رمز ${whRes.status}).`,
        });
      } else if (ch === 'slack') {
        const url = env.SLACK_WEBHOOK_URL?.trim();
        if (!url) {
          results.push({
            channel: 'slack',
            ok: false,
            messageAr: 'غير مهيأ على الخادم (SLACK_WEBHOOK_URL غير مضبوط).',
          });
          continue;
        }
        if (!isSafeExternalHttpsUrl(url, ['hooks.slack.com', 'slack.com'])) {
          results.push({
            channel: 'slack',
            ok: false,
            messageAr: 'تم رفض رابط Slack Webhook (يجب أن يكون HTTPS على نطاق Slack الرسمي).',
          });
          continue;
        }
        const slackRes = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(formatSlackPayload(payload)),
          signal: AbortSignal.timeout(7000),
        });
        results.push({
          channel: 'slack',
          ok: slackRes.ok,
          statusCode: slackRes.status,
          messageAr: slackRes.ok
            ? 'تم الإرسال إلى Slack بنجاح.'
            : `فشل تسليم Slack (رمز ${slackRes.status}).`,
        });
      } else if (ch === 'discord') {
        const url = env.DISCORD_WEBHOOK_URL?.trim();
        if (!url) {
          results.push({
            channel: 'discord',
            ok: false,
            messageAr: 'غير مهيأ على الخادم (DISCORD_WEBHOOK_URL غير مضبوط).',
          });
          continue;
        }
        if (!isSafeExternalHttpsUrl(url, ['discord.com', 'discordapp.com'])) {
          results.push({
            channel: 'discord',
            ok: false,
            messageAr: 'تم رفض رابط Discord Webhook (يجب أن يكون HTTPS على نطاق Discord الرسمي).',
          });
          continue;
        }
        const discRes = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(formatDiscordPayload(payload)),
          signal: AbortSignal.timeout(7000),
        });
        results.push({
          channel: 'discord',
          ok: discRes.ok,
          statusCode: discRes.status,
          messageAr: discRes.ok
            ? 'تم الإرسال إلى Discord بنجاح.'
            : `فشل تسليم Discord (رمز ${discRes.status}).`,
        });
      } else if (ch === 'email') {
        const host = env.SMTP_HOST?.trim();
        const user = env.SMTP_USER?.trim();
        const pass = env.SMTP_PASS?.trim();
        const to = env.ALERT_EMAIL_TO?.trim();
        const portNum = Math.max(1, Math.min(65535, Number(env.SMTP_PORT) || 587));
        if (!host || !user || !pass || !to) {
          results.push({
            channel: 'email',
            ok: false,
            messageAr: 'غير مهيأ على الخادم (SMTP_HOST / SMTP_USER / SMTP_PASS / ALERT_EMAIL_TO).',
          });
          continue;
        }
        const transport = createSmtpTransport({
          host,
          port: portNum,
          secure: portNum === 465,
          auth: { user, pass },
        });
        const mail = formatEmailPayload(payload, user, to);
        await transport.sendMail(mail);
        results.push({
          channel: 'email',
          ok: true,
          statusCode: 250,
          messageAr: `تم إرسال التنبيه عبر البريد الإلكتروني بنجاح إلى ${to}.`,
        });
      }
    } catch (err: any) {
      results.push({
        channel: ch,
        ok: false,
        messageAr: `تعذر الإرسال عبر ${ch}: ${err?.message || 'خطأ شبكة داخلي'}`,
      });
    }
  }

  return results;
}
