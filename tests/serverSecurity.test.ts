import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import {
  createApiAuthMiddleware,
  createRateLimiter,
  resolveDefaultHost,
  restrictedCors,
  securityHeaders,
  verifySupabaseJwtHs256,
} from '../server/middleware/security';

function makeHs256Jwt(payload: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

async function startTestApp(app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('No port');
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test('default host resolves to 127.0.0.1 unless overridden by --host or HOST env', () => {
  assert.equal(resolveDefaultHost(undefined, {}), '127.0.0.1');
  assert.equal(resolveDefaultHost(undefined, { HOST: '0.0.0.0' }), '0.0.0.0');
  assert.equal(resolveDefaultHost('10.0.0.5', { HOST: '0.0.0.0' }), '10.0.0.5');
});

test('security headers and restricted CORS enforce localhost default and block foreign origins', async t => {
  const app = express();
  app.use(securityHeaders({ NODE_ENV: 'production' }));
  app.use(restrictedCors({ ALLOWED_ORIGINS: 'http://127.0.0.1:3000' }));
  app.get('/api/health/sources', (_req, res) => res.json({ ok: true }));

  const { server, baseUrl } = await startTestApp(app);
  t.after(() => server.close());

  const ok = await fetch(`${baseUrl}/api/health/sources`, { headers: { Origin: 'http://127.0.0.1:3000' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(ok.headers.get('x-frame-options'), 'DENY');
  assert.equal(ok.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.ok(ok.headers.get('strict-transport-security')?.includes('max-age='));
  assert.equal(ok.headers.get('access-control-allow-origin'), 'http://127.0.0.1:3000');

  const blocked = await fetch(`${baseUrl}/api/health/sources`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error, 'CORS_ORIGIN_FORBIDDEN');
});

test('rate limiter returns 429 with Retry-After once IP quota is exceeded', async t => {
  const app = express();
  let clock = 1_700_000_000_000;
  app.use('/api/ai', createRateLimiter({ name: 'ai', windowMs: 60_000, max: 2, now: () => clock }));
  app.get('/api/ai/ping', (_req, res) => res.json({ ok: true }));

  const { server, baseUrl } = await startTestApp(app);
  t.after(() => server.close());

  const r1 = await fetch(`${baseUrl}/api/ai/ping`);
  const r2 = await fetch(`${baseUrl}/api/ai/ping`);
  const r3 = await fetch(`${baseUrl}/api/ai/ping`);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('x-ratelimit-remaining'), '0');
  assert.equal(r3.status, 429);
  assert.ok(Number(r3.headers.get('retry-after')) >= 1);

  clock += 61_000;
  const r4 = await fetch(`${baseUrl}/api/ai/ping`);
  assert.equal(r4.status, 200);
});

test('production auth fails closed on sensitive routes in local_operator mode', async t => {
  const token = 'A'.repeat(40);
  const unconfiguredApp = express();
  unconfiguredApp.use(createApiAuthMiddleware({ env: { NODE_ENV: 'production', AUTH_MODE: 'local_operator' } }));
  unconfiguredApp.get('/api/db/state', (_req, res) => res.json({ ok: true }));
  unconfiguredApp.get('/api/fear-greed', (_req, res) => res.json({ ok: true }));
  const u = await startTestApp(unconfiguredApp);
  t.after(() => u.server.close());
  assert.equal((await fetch(`${u.baseUrl}/api/db/state`)).status, 503);
  assert.equal((await fetch(`${u.baseUrl}/api/fear-greed`)).status, 200);

  const app = express();
  app.use(createApiAuthMiddleware({ env: { NODE_ENV: 'production', AUTH_MODE: 'local_operator', PAPER_OPERATOR_TOKEN: token } }));
  app.get('/api/db/state', (_req, res) => res.json({ ok: true }));
  app.post('/api/ai/chat', (_req, res) => res.json({ ok: true }));
  app.post('/api/signals/dispatch', (_req, res) => res.json({ ok: true }));
  app.post('/api/confluence/webhook', (_req, res) => res.json({ ok: true }));
  const s = await startTestApp(app);
  t.after(() => s.server.close());

  for (const [method, path] of [
    ['GET', '/api/db/state'],
    ['POST', '/api/ai/chat'],
    ['POST', '/api/signals/dispatch'],
    ['POST', '/api/confluence/webhook'],
  ] as const) {
    assert.equal((await fetch(`${s.baseUrl}${path}`, { method })).status, 401);
    assert.equal(
      (await fetch(`${s.baseUrl}${path}`, { method, headers: { Authorization: 'Bearer wrong-token' } })).status,
      401,
    );
    assert.equal(
      (await fetch(`${s.baseUrl}${path}`, { method, headers: { Authorization: `Bearer ${token}` } })).status,
      200,
    );
  }
});

test('supabase auth mode verifies HS256 JWT signature and expiration', async t => {
  const secret = 'supabase-test-jwt-secret-key-2026';
  const nowSec = Math.floor(Date.now() / 1000);
  const validJwt = makeHs256Jwt({ sub: 'user-123', exp: nowSec + 300 }, secret);
  const expiredJwt = makeHs256Jwt({ sub: 'user-123', exp: nowSec - 10 }, secret);
  const badSigJwt = makeHs256Jwt({ sub: 'user-123', exp: nowSec + 300 }, 'wrong-secret-key-123456');

  assert.deepEqual(verifySupabaseJwtHs256(validJwt, secret, nowSec), { userId: 'user-123' });
  assert.equal(verifySupabaseJwtHs256(expiredJwt, secret, nowSec), null);
  assert.equal(verifySupabaseJwtHs256(badSigJwt, secret, nowSec), null);

  const app = express();
  app.use(createApiAuthMiddleware({ env: { NODE_ENV: 'production', AUTH_MODE: 'supabase', SUPABASE_JWT_SECRET: secret } }));
  app.get('/api/rules/three-traders/status', (req, res) => {
    res.json({ userId: (req as express.Request & { authUserId?: string }).authUserId });
  });
  const s = await startTestApp(app);
  t.after(() => s.server.close());

  assert.equal((await fetch(`${s.baseUrl}/api/rules/three-traders/status`)).status, 401);
  assert.equal(
    (await fetch(`${s.baseUrl}/api/rules/three-traders/status`, { headers: { Authorization: `Bearer ${expiredJwt}` } })).status,
    401,
  );
  const ok = await fetch(`${s.baseUrl}/api/rules/three-traders/status`, {
    headers: { Authorization: `Bearer ${validJwt}` },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { userId: 'user-123' });
});
