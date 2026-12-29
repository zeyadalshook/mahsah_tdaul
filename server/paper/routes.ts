import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { telegramCommand } from '../services/telegramControl';
import { PaperEngine } from './engine';
import { formatDailyDigestArabic, formatWeeklyDigestArabic } from './dailyDigest';
import type { PromotionGateReport } from '../../shared/paperAccount';
import type { TestnetDriftSummary } from '../execution/testnetService';
import type { BridgeSourceEngine } from '../execution/paperTestnetBridge';

export interface PaperRouterExtras {
  getDriftSummary?: () => TestnetDriftSummary | null;
  getPromotionGates?: () => PromotionGateReport;
  bridgeEngine?: BridgeSourceEngine;
}

export function paperRouter(engine: PaperEngine, env: NodeJS.ProcessEnv, extras: PaperRouterExtras = {}) {
  const router = Router();
  const token = env.PAPER_OPERATOR_TOKEN ?? '';
  const enabled = /^[a-zA-Z0-9_-]{32,128}$/.test(token);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!enabled) return res.status(503).json({ error: 'PAPER_DISABLED' });
    next();
  });

  router.post('/telegram/webhook', (req, res) => {
    const command = telegramCommand(env, req.get('X-Telegram-Bot-Api-Secret-Token'), req.body?.message);
    if (command === 'disabled') return res.sendStatus(503);
    if (command === 'forbidden') return res.sendStatus(403);
    if (command === 'ignore') return res.json({ ok: true });
    const a = command === '/status' ? engine.snapshot()
      : engine.control(command === '/halt' ? 'kill-switch' : 'heartbeat', 'telegram');
    const text = [
      'محاكاة الخادم • ' + a.systemState,
      'حقوق المحفظة التقديرية ' + a.equity.toFixed(2) + ' USDT',
      a.haltReason, a.weeklyLock || a.dailyLock ? 'قيد خسارة فعّال' : null,
      a.unavailable.length ? 'بيانات غير مكتملة' : null,
      a.lastHeartbeatTime ? 'آخر تأكيد ' + new Date(a.lastHeartbeatTime).toISOString() : null,
    ].filter(Boolean).join('\n');
    return res.json({ method: 'sendMessage', chat_id: env.TELEGRAM_OPERATOR_ID, text });
  });

  router.use((req, res, next) => {
    const supplied = Buffer.from(req.get('Authorization') ?? '');
    const expected = Buffer.from('Bearer ' + token);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return res.status(401).json({ error: 'OPERATOR_REQUIRED' });
    }
    next();
  });
  router.get('/state', (_req, res) => res.json({ ...engine.snapshot(), pendingOrdersCount: 0 }));
  router.get('/digest/preview', (_req, res) => {
    const snap = engine.snapshot();
    const drift = extras.getDriftSummary ? extras.getDriftSummary() : null;
    const bridgeEngine = extras.bridgeEngine ?? 'paper';
    res.json({
      utcDay: new Date(snap.timestamp).toISOString().slice(0, 10),
      bridgeEngine,
      messageAr: formatDailyDigestArabic(snap, drift, bridgeEngine),
    });
  });
  router.get('/digest/weekly-preview', (_req, res) => {
    const snap = engine.snapshot();
    const drift = extras.getDriftSummary ? extras.getDriftSummary() : null;
    const bridgeEngine = extras.bridgeEngine ?? 'paper';
    res.json({
      utcDay: new Date(snap.timestamp).toISOString().slice(0, 10),
      bridgeEngine,
      messageAr: formatWeeklyDigestArabic(snap, drift, bridgeEngine),
    });
  });
  router.get('/gates', (_req, res) => {
    if (!extras.getPromotionGates) return res.status(503).json({ error: 'GATES_UNAVAILABLE' });
    res.json(extras.getPromotionGates());
  });
  for (const action of ['kill-switch', 'resume', 'heartbeat'] as const) {
    router.post('/' + action, (req, res) => {
      if (req.body?.phase != null && req.body.phase !== 'PAPER')
        return res.status(400).json({ error: 'PAPER only' });
      const state = engine.control(action);
      if (action === 'resume') engine.wake();
      return res.json({ ...state, status: state.systemState, success: true });
    });
  }
  router.use((_req, res) => res.status(404).json({ error: 'PAPER only' }));
  return { router, enabled };
}
