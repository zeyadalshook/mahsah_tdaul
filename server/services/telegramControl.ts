import { timingSafeEqual } from 'node:crypto';

export function telegramCommand(env: NodeJS.ProcessEnv, token: string | undefined,
  message?: { text?: unknown; chat?: { type?: string; id?: number }; from?: { id?: number; is_bot?: boolean } }) {
  const secret = env.TELEGRAM_WEBHOOK_SECRET ?? '';
  const owner = env.TELEGRAM_OPERATOR_ID ?? '';
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret) || !/^[1-9]\d*$/.test(owner)) return 'disabled';
  const supplied = Buffer.from(token ?? '');
  const expected = Buffer.from(secret);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return 'forbidden';
  // Acknowledge unrelated updates so Telegram does not retry them.
  if (message?.chat?.type !== 'private' || message.from?.is_bot !== false ||
      !Number.isSafeInteger(message.from.id) || message.from.id !== message.chat.id ||
      String(message.from.id) !== owner || typeof message.text !== 'string') return 'ignore';
  const command = message.text.trim().toLowerCase();
  return command === '/halt' || command === '/heartbeat' || command === '/status' ? command : 'ignore';
}
