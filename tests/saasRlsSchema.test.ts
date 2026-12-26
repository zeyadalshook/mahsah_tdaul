import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('SaaS SQL schema enforces RLS on all tenant tables and idempotent webhook event_id', () => {
  const sql = readFileSync('supabase/migrations/001_saas_schema.sql', 'utf8');
  const tables = [
    'profiles',
    'plans',
    'subscriptions',
    'billing_webhook_events',
    'paper_portfolios',
    'paper_portfolio_events',
    'user_alerts',
  ];
  for (const tbl of tables) {
    assert.ok(
      sql.includes(`alter table public.${tbl} enable row level security;`),
      `Missing RLS on ${tbl}`,
    );
  }
  assert.ok(sql.includes('event_id text primary key'), 'billing_webhook_events must deduplicate by event_id');
  assert.ok(sql.includes('auth.uid() = user_id'), 'tenant tables must isolate by auth.uid()');
  assert.ok(sql.includes('billing_webhooks_service_only'), 'billing webhooks must deny authenticated users');
  const sqlWithoutComments = sql.replace(/--.*$/gm, '');
  assert.ok(!/withdrawal|api_secret|private_key/i.test(sqlWithoutComments), 'schema must not store withdrawal or live exchange secrets');
});
