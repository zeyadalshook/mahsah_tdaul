import test from 'node:test';
import assert from 'node:assert/strict';
import { telegramCommand } from '../server/services/telegramControl.ts';

const token = 'a'.repeat(64);
const env = { TELEGRAM_WEBHOOK_SECRET: token, TELEGRAM_OPERATOR_ID: '42' };
const msg = { chat: { type: 'private', id: 42 }, from: { id: 42, is_bot: false }, text: '/halt' };

test('controls require configuration and a matching webhook secret', () => {
  assert.equal(telegramCommand({}, token, msg), 'disabled');
  for (const bad of [undefined, 'short', 'b'.repeat(64)])
    assert.equal(telegramCommand(env, bad, msg), 'forbidden');
});
test('ignore non-operator updates and malformed commands', () => {
  for (const change of [{ chat: { type: 'group', id: 42 } }, { from: { id: 7, is_bot: false } },
    { chat: { type: 'private', id: 7 } }, { text: '/halt_now' }, { text: 5 }])
    assert.equal(telegramCommand(env, token, { ...msg, ...change }), 'ignore');
});
test('operator can use the three supported commands', () => {
  for (const text of ['/halt', '/status', '/heartbeat'])
    assert.equal(telegramCommand(env, token, { ...msg, text }), text);
});
