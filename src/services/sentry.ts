import * as Sentry from '@sentry/react';

const APP_ENVIRONMENT = (import.meta.env?.MODE as string) || 'production';
const APP_RELEASE = 'crypto-technical-reading@1.2.0';

// Session ID for current user browser session
export const SENTRY_SESSION_ID = `sess_${Math.random().toString(36).substring(2, 9)}_${Date.now().toString(36)}`;

let isInitialized = false;
let transportEnabled = false;
let activeDsn: string | null = null;
let capturedEventCount = 0;
const capturedSentryEvents: Array<{ id: string; message: string; timestamp: Date; level: string }> = [];

/**
 * Accept only an explicit, well-formed HTTPS Sentry DSN.
 * Empty, placeholder, or malformed values disable network transport.
 */
export function resolveConfiguredSentryDsn(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const dsn = raw.trim();
  if (!dsn) return null;
  if (/MY_|YOUR_|CHANGEME|placeholder|example/i.test(dsn)) return null;
  try {
    const url = new URL(dsn);
    if (url.protocol !== 'https:') return null;
    if (!url.username || url.username.length < 8) return null;
    const projectId = url.pathname.replace(/^\//, '').split('/')[0];
    if (!projectId || !/^\d+$/.test(projectId)) return null;
    if (!url.hostname || url.hostname === 'localhost') return null;
    return dsn;
  } catch {
    return null;
  }
}

function readEnvDsn(): string | null {
  try {
    return resolveConfiguredSentryDsn(import.meta.env?.VITE_SENTRY_DSN);
  } catch {
    return null;
  }
}

export function initSentry(): void {
  if (isInitialized) return;

  const dsn = readEnvDsn();
  activeDsn = dsn;
  transportEnabled = Boolean(dsn);

  if (!dsn) {
    isInitialized = true;
    console.info('[Sentry] Transport disabled: no explicit valid VITE_SENTRY_DSN configured.');
    return;
  }

  try {
    Sentry.init({
      dsn,
      environment: APP_ENVIRONMENT,
      release: APP_RELEASE,
      tracesSampleRate: 1.0,
      initialScope: {
        tags: {
          platform: 'crypto_technical_reading',
          session_id: SENTRY_SESSION_ID,
        },
      },
      beforeSend(event) {
        capturedEventCount++;
        if (event.event_id) {
          const msg =
            event.message ||
            event.exception?.values?.[0]?.value ||
            'Sentry Event';
          capturedSentryEvents.unshift({
            id: event.event_id,
            message: msg,
            timestamp: new Date(),
            level: event.level || 'error',
          });
          if (capturedSentryEvents.length > 50) {
            capturedSentryEvents.pop();
          }
        }
        return event;
      },
    });

    isInitialized = true;
    console.info(`[Sentry] Initialized successfully in ${APP_ENVIRONMENT} mode (Session: ${SENTRY_SESSION_ID})`);
  } catch (err) {
    console.warn('[Sentry] Initialization fallback warning:', err);
    isInitialized = true;
    transportEnabled = false;
  }
}

/**
 * Capture an exception in Sentry and return the event ID
 */
export function captureException(error: unknown, context?: Record<string, any>): string {
  if (!isInitialized) initSentry();

  if (!transportEnabled) {
    capturedEventCount++;
    return `local_${Date.now()}`;
  }

  try {
    const eventId = Sentry.captureException(error, {
      extra: context,
    });
    capturedEventCount++;
    return eventId || `ev_${Math.random().toString(36).substring(2, 9)}`;
  } catch (err) {
    console.error('[Sentry] Failed to capture exception:', err);
    return `local_${Date.now()}`;
  }
}

/**
 * Capture a message in Sentry
 */
export function captureMessage(message: string, level: Sentry.SeverityLevel = 'info', context?: Record<string, any>): string {
  if (!isInitialized) initSentry();

  if (!transportEnabled) {
    capturedEventCount++;
    return `local_${Date.now()}`;
  }

  try {
    const eventId = Sentry.captureMessage(message, {
      level,
      extra: context,
    });
    capturedEventCount++;
    return eventId || `ev_${Math.random().toString(36).substring(2, 9)}`;
  } catch (err) {
    console.error('[Sentry] Failed to capture message:', err);
    return `local_${Date.now()}`;
  }
}

/**
 * Add breadcrumb for telemetry
 */
export function addBreadcrumb(breadcrumb: {
  category: string;
  message: string;
  level?: Sentry.SeverityLevel;
  data?: Record<string, any>;
}): void {
  if (!transportEnabled) return;
  try {
    Sentry.addBreadcrumb({
      category: breadcrumb.category,
      message: breadcrumb.message,
      level: breadcrumb.level || 'info',
      data: breadcrumb.data,
      timestamp: Date.now() / 1000,
    });
  } catch {
    // Ignore breadcrumb errors
  }
}

/**
 * Send an intentional test error to Sentry to verify the error tracking pipeline
 */
export function triggerTestSentryError(): { eventId: string; message: string; timestamp: Date } {
  const timestamp = new Date();
  const testMessage = `[Sentry Verification] اختبار تتبع الأخطاء اليدوي بنجاح في ${timestamp.toLocaleTimeString('ar-EG')}`;

  try {
    addBreadcrumb({
      category: 'test_trigger',
      message: 'User clicked "Trigger Test Sentry Error" button in UI',
      level: 'warning',
    });

    const testError = new Error(testMessage);
    testError.name = 'SentryVerificationError';

    const eventId = captureException(testError, {
      trigger: 'manual_verification_button',
      component: 'ErrorLogModal',
      tested_at: timestamp.toISOString(),
      session: SENTRY_SESSION_ID,
    });

    return {
      eventId,
      message: testMessage,
      timestamp,
    };
  } catch (err: any) {
    const fallbackId = `test_${Date.now()}`;
    return {
      eventId: fallbackId,
      message: testMessage,
      timestamp,
    };
  }
}

/**
 * Return current status of the Sentry integration
 */
export function getSentryStatus() {
  return {
    isInitialized,
    transportEnabled,
    dsnConfigured: Boolean(activeDsn),
    dsnMasked: activeDsn ? activeDsn.replace(/:\w+@/, ':****@') : 'غير متوفر — النقل الشبكي معطّل',
    environment: APP_ENVIRONMENT,
    release: APP_RELEASE,
    sessionId: SENTRY_SESSION_ID,
    capturedEventCount,
    recentEvents: capturedSentryEvents,
  };
}

export { Sentry };
