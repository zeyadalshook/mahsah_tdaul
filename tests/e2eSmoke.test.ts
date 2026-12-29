import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import Database from 'better-sqlite3';
import {
  correlationIdMiddleware,
  validateRuntimeEnv,
} from '../server/middleware/observability';
import {
  createApiAuthMiddleware,
  restrictedCors,
  securityHeaders,
} from '../server/middleware/security';
import { PaperEngine } from '../server/paper/engine';
import { paperRouter } from '../server/paper/routes';
import { evaluatePromotionGates } from '../server/paper/promotionGates';
import { TestnetService, testnetRouter } from '../server/execution/testnetService';

const OP_TOKEN = 'E2E_OPERATOR_TOKEN_1234567890_ABCDEF';

test('E2E Smoke: SPA routes, /api/health/full, security headers, auth fail-closed, and dist bundle hygiene', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-smoke-'));
  const dbPath = join(dir, 'smoke.db');
  const distDir = resolve('dist');
  const hasDist = existsSync(join(distDir, 'index.html'));

  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    DRY_RUN: 'true',
    PAPER_OPERATOR_TOKEN: OP_TOKEN,
    TESTNET_ENABLED: 'false',
    AUTH_MODE: 'local_operator',
    ALLOWED_ORIGINS: 'http://127.0.0.1:3000',
  };

  const paper = new PaperEngine(dbPath, async () => ({}));
  const testDb = new Database(dbPath);
  const testnet = new TestnetService(testDb, env);
  const paperApi = paperRouter(paper, env, {
    getDriftSummary: () => null,
    getPromotionGates: () =>
      evaluatePromotionGates({
        db: testDb,
        snapshot: paper.snapshot(),
        testnetEnabled: testnet.isEnabled(),
        testnetHalted: testnet.isHalted().halted,
        drift: null,
      }),
    bridgeEngine: 'v10Bal',
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(correlationIdMiddleware());
  app.use(securityHeaders(env));
  app.use(restrictedCors(env));
  app.use(express.json());
  app.use(createApiAuthMiddleware({ env }));

  app.use('/api/execution/testnet', testnetRouter(testnet, env));
  app.use('/api/execution', paperApi.router);
  app.get('/api/health/full', (_req, res) => {
    const envReport = validateRuntimeEnv(env);
    const dbCheck = String(testDb.pragma('quick_check', { simple: true }));
    res.json({
      ok: envReport.ok && dbCheck === 'ok',
      dbQuickCheck: dbCheck,
      safety: { dryRunEnforced: envReport.dryRunEnforced, testnetEnabled: envReport.testnetEnabled },
    });
  });

  if (hasDist) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => res.sendFile(join(distDir, 'index.html')));
  } else {
    app.get('*', (_req, res) => res.type('html').send('<!doctype html><div id="root"></div>'));
  }

  const server = app.listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    paper.close();
    testDb.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  // 1) Verify every SPA entry route responds 200 HTML with security headers + X-Request-Id
  for (const route of ['/', '/classic', '/hub', '/strategies', '/execution', '/lab', '/paper', '/v10', '/v11', '/v12']) {
    const res = await fetch(base + route);
    assert.equal(res.status, 200, `Route ${route} should return 200`);
    assert.ok(res.headers.get('x-request-id'), `Route ${route} missing X-Request-Id`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('content-security-policy'), `Route ${route} missing CSP`);
    const html = await res.text();
    assert.match(html, /id="root"/);
  }

  // 2) Verify /api/health/full
  const healthRes = await fetch(`${base}/api/health/full`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json() as any;
  assert.equal(health.ok, true);
  assert.equal(health.dbQuickCheck, 'ok');
  assert.equal(health.safety.dryRunEnforced, true);

  // 3) Verify operator endpoints fail closed without token (401) and Testnet disabled (503)
  assert.equal((await fetch(`${base}/api/execution/state`)).status, 401);
  assert.equal((await fetch(`${base}/api/execution/gates`)).status, 401);
  assert.equal((await fetch(`${base}/api/execution/testnet/drift`)).status, 503);

  // 4) Verify authenticated /gates and /digest/weekly-preview work cleanly
  const auth = { Authorization: `Bearer ${OP_TOKEN}` };
  const gatesRes = await fetch(`${base}/api/execution/gates`, { headers: auth });
  assert.equal(gatesRes.status, 200);
  const gates = await gatesRes.json() as any;
  assert.equal(gates.overallStatus, 'LOCKED_IN_PROOF');
  assert.equal(gates.paperGate.criteria.length, 4);
  assert.equal(gates.testnetGate.criteria.length, 4);

  const weeklyRes = await fetch(`${base}/api/execution/digest/weekly-preview`, { headers: auth });
  assert.equal(weeklyRes.status, 200);
  const weekly = await weeklyRes.json() as any;
  assert.match(weekly.messageAr, /DRY_RUN=true/);

  // 5) If production build exists in dist/, verify zero secret leaks & strict bundle size budgets (< 60 kB)
  if (hasDist && existsSync(join(distDir, 'assets'))) {
    const files = readdirSync(join(distDir, 'assets')).filter(f => f.endsWith('.js'));
    for (const f of files) {
      const full = join(distDir, 'assets', f);
      const kb = statSync(full).size / 1024;
      if (/^(CommandHub|V7Panel|V8Panel|V9Panel|V10Panel|V11Panel|V12Panel)-/.test(f)) {
        assert.ok(kb < 60, `Chunk ${f} (${kb.toFixed(1)} kB) exceeds 60 kB budget`);
      }
      if (/^(CommandHub|V12Panel)-/.test(f)) {
        const src = readFileSync(full, 'utf8');
        assert.equal(src.includes(OP_TOKEN), false);
      }
    }
  }
});
