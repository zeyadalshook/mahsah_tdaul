import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Volume2,
  VolumeX,
  Send,
  Copy,
  Check,
  Download,
  Upload,
  Trash2,
  Bell,
  ShieldCheck,
  AlertTriangle,
} from 'lucide-react';
import {
  BrainAlert,
  BrainAutopilotSettings,
  BackupImportValidationResult,
  getBrainAlerts,
  clearAllAlerts,
  exportFullLocalBackup,
  validateBackupSnapshot,
  importFullLocalBackup,
} from '../../lib/brain/brainStorage';
import { playSmartAlertSound, SoundAlertKind } from '../../utils/soundAlertEngine';
import { MasterConfluenceResult } from '../../utils/masterConfluenceEngine';

interface ChannelStatusResponse {
  telegramConfigured: boolean;
  webhookConfigured: boolean;
  slackConfigured?: boolean;
  discordConfigured?: boolean;
  emailConfigured?: boolean;
  webhookHostHint: string | null;
  recentReceipts: Array<{
    id: string;
    timestamp?: string;
    sentAt?: string;
    symbol?: string;
    titleAr?: string;
    title?: string;
    results?: Array<{ channel: string; ok: boolean; messageAr: string }>;
  }>;
}

interface SqliteStats {
  dbPath: string;
  journalMode: string;
  settingsCount: number;
  positionsCount: number;
  journalCount: number;
  signalReceiptsCount: number;
  backtestsCount: number;
  lastMigratedAt: string | null;
}

interface AlertsExportBackupTabProps {
  settings: BrainAutopilotSettings;
  currentSymbol: string;
  currentPrice: number;
  confluenceResult: MasterConfluenceResult;
  onUpdateSettings: (partial: Partial<BrainAutopilotSettings>) => void;
  onBackupRestored: (favorites: string[]) => void;
}

export const AlertsExportBackupTab: React.FC<AlertsExportBackupTabProps> = ({
  settings,
  currentSymbol,
  currentPrice,
  confluenceResult,
  onUpdateSettings,
  onBackupRestored,
}) => {
  const [alerts, setAlerts] = useState<BrainAlert[]>(() => getBrainAlerts());
  const [channels, setChannels] = useState<ChannelStatusResponse | null>(null);
  const [isSendingTest, setIsSendingTest] = useState<boolean>(false);
  const [copiedPreview, setCopiedPreview] = useState<boolean>(false);
  const [dispatchFeedback, setDispatchFeedback] = useState<string | null>(null);

  // Backup import preview state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingImportRaw, setPendingImportRaw] = useState<string | null>(null);
  const [importValidation, setImportValidation] = useState<BackupImportValidationResult | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<{ text: string; ok: boolean } | null>(null);
  const [sqliteStats, setSqliteStats] = useState<SqliteStats | null>(null);
  const [isMigratingSqlite, setIsMigratingSqlite] = useState<boolean>(false);
  const [sqliteFeedback, setSqliteFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  const loadChannels = useCallback(async () => {
    try {
      const [chRes, dbRes] = await Promise.all([
        fetch('/api/signals/channels'),
        fetch('/api/db/state'),
      ]);
      if (chRes.ok) {
        const json: ChannelStatusResponse = await chRes.json();
        setChannels(json);
      }
      if (dbRes.ok) {
        const dbJson = await dbRes.json();
        if (dbJson?.stats) setSqliteStats(dbJson.stats);
      }
    } catch {
      // keep silent offline resilience
    }
  }, []);

  useEffect(() => {
    loadChannels();
    const id = setInterval(() => {
      setAlerts(getBrainAlerts());
    }, 3000);
    return () => clearInterval(id);
  }, [loadChannels]);

  const previewSignalText = `📊 [${currentSymbol}/USDT] إشارة توافق وتداول آلي\n• السعر الحي: $${currentPrice}\n• نقاط التوافق الشامل: ${confluenceResult.netConfluenceScore >= 0 ? '+' : ''}${confluenceResult.netConfluenceScore.toFixed(1)} (${confluenceResult.decisionLabelAr})\n• القوة الشرائية: ${confluenceResult.buyPowerPct}% | المحرك القيادي: ${confluenceResult.leadingSector.titleAr}\n• الأوامر الذكية: وقف متحرك ${settings.trailingStopEnabled ? `${settings.trailingCallbackPct}%` : 'متوقف'} · جني أرباح ${settings.multiTierTpEnabled ? `${settings.tp1ClosePct}/${settings.tp2ClosePct}/${settings.tp3ClosePct}%` : '50/50%'}`;

  const handleTestSound = (kind: SoundAlertKind) => {
    playSmartAlertSound(kind, true);
  };

  const handleCopyPreview = async () => {
    try {
      await navigator.clipboard.writeText(previewSignalText);
      setCopiedPreview(true);
      setTimeout(() => setCopiedPreview(false), 2500);
    } catch {
      setDispatchFeedback('تعذّر النسخ التلقائي للحافظة؛ يمكنك تحديد النص ونسخه يدوياً.');
    }
  };

  const handleSendTestSignal = async () => {
    setIsSendingTest(true);
    setDispatchFeedback(null);
    try {
      const res = await fetch('/api/signals/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: currentSymbol,
          eventType: 'TEST_SIGNAL',
          isTest: true,
          titleAr: `تنبيه تجريبي ${currentSymbol} (${confluenceResult.decisionLabelAr})`,
          messageAr: previewSignalText,
          confluenceScore: confluenceResult.netConfluenceScore,
          price: currentPrice,
          channels: {
            slack: settings.slackDispatchEnabled || Boolean(channels?.slackConfigured),
            discord: settings.discordDispatchEnabled || Boolean(channels?.discordConfigured),
            email: settings.emailDispatchEnabled || Boolean(channels?.emailConfigured),
            telegram: settings.telegramDispatchEnabled || Boolean(channels?.telegramConfigured),
            webhook: settings.webhookDispatchEnabled || Boolean(channels?.webhookConfigured),
          },
        }),
      });
      const json = await res.json();
      if (res.ok && Array.isArray(json?.results)) {
        const summary = json.results
          .map((r: { channel: string; ok: boolean; messageAr: string }) => `${r.ok ? '✅' : 'ℹ️'} ${r.channel.toUpperCase()}: ${r.messageAr}`)
          .join(' · ');
        setDispatchFeedback(summary || 'لم يتم تفعيل أي قناة إرسال على الخادم بعد.');
        playSmartAlertSound('trade_entry', settings.soundAlertsEnabled);
        loadChannels();
      } else {
        setDispatchFeedback(json?.error || 'تعذّر إرسال إشارة الاختبار.');
      }
    } catch {
      setDispatchFeedback('تعذّر الاتصال بخادم إرسال الإشارات.');
    } finally {
      setIsSendingTest(false);
    }
  };

  const handleMigrateToSqlite = async () => {
    setIsMigratingSqlite(true);
    setSqliteFeedback(null);
    try {
      const snap = exportFullLocalBackup();
      let journalEntries: unknown[] = [];
      let backtestResults: unknown[] = [];
      try {
        const rawJ = localStorage.getItem('trading_journal_entries');
        if (rawJ) journalEntries = JSON.parse(rawJ);
      } catch {}
      try {
        const rawB = localStorage.getItem('backtest_history_v1');
        if (rawB) backtestResults = JSON.parse(rawB);
      } catch {}

      const res = await fetch('/api/db/migrate-localstorage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: snap.settings,
          favorites: snap.favorites,
          traderState: snap.traderState,
          paperBalance: snap.paperBalance,
          initialCapital: snap.initialCapital,
          positions: snap.positions,
          activityLog: snap.activityLog,
          alerts: snap.alerts,
          journalEntries: Array.isArray(journalEntries) ? journalEntries : [],
          backtestResults: Array.isArray(backtestResults) ? backtestResults : [],
        }),
      });
      const json = await res.json();
      if (res.ok && json?.summary) {
        if (json.stats) setSqliteStats(json.stats);
        setSqliteFeedback({
          ok: true,
          text: `تم الترحيل إلى SQLite (WAL) بنجاح بدون فقدان بيانات: ${json.summary.importedPositions} صفقة · ${json.summary.importedSettings} مجموعة إعدادات · ${json.summary.importedJournalEntries} سجل يومية.`,
        });
        playSmartAlertSound('profit_tp', settings.soundAlertsEnabled);
      } else {
        setSqliteFeedback({
          ok: false,
          text: json?.error || 'تعذّر إتمام الترحيل إلى SQLite.',
        });
      }
    } catch {
      setSqliteFeedback({
        ok: false,
        text: 'تعذّر الاتصال بخادم قاعدة البيانات SQLite.',
      });
    } finally {
      setIsMigratingSqlite(false);
    }
  };

  const handleExportJson = () => {
    const snap = exportFullLocalBackup();
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `smart-trading-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setBackupFeedback({
      text: `تم تصدير النسخة الاحتياطية الكاملة (${snap.positions.length} صفقة · ${snap.favorites.length} مفضلات).`,
      ok: true,
    });
  };

  const handleSelectBackupFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const check = validateBackupSnapshot(text);
      setImportValidation(check);
      setPendingImportRaw(check.valid ? text : null);
      setBackupFeedback(null);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleConfirmImport = () => {
    if (!pendingImportRaw) return;
    const result = importFullLocalBackup(pendingImportRaw);
    if (result.valid && result.snapshot) {
      setAlerts(getBrainAlerts());
      onBackupRestored(result.snapshot.favorites);
      setPendingImportRaw(null);
      setImportValidation(null);
      setBackupFeedback({
        text: `تمت استعادة النسخة الاحتياطية بنجاح (${result.summary?.positionsCount || 0} صفقة · رصيد $${result.summary?.capitalUsdt.toLocaleString()}).`,
        ok: true,
      });
      playSmartAlertSound('profit_tp', settings.soundAlertsEnabled);
    } else {
      setBackupFeedback({ text: result.errorAr || 'فشل استيراد الملف.', ok: false });
    }
  };

  const handleClearAlerts = () => {
    clearAllAlerts();
    setAlerts([]);
  };

  return (
    <div className="space-y-5" dir="rtl">
      {/* Row 1: Sound Alerts + Server Signal Dispatcher */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Column 1: Audio & Visual Alerts Control + Live Feed */}
        <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-800">
            <div>
              <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                {settings.soundAlertsEnabled ? (
                  <Volume2 className="w-4 h-4 text-emerald-400" />
                ) : (
                  <VolumeX className="w-4 h-4 text-slate-400" />
                )}
                <span>التنبيهات الصوتية والمرئية الفورية</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                نغمات مميزة لكل حدث (دخول صفقة، جني أرباح، وقف متحرك، حجب توافق، نشاط حيتان).
              </p>
            </div>
            <button
              type="button"
              onClick={() => onUpdateSettings({ soundAlertsEnabled: !settings.soundAlertsEnabled })}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                settings.soundAlertsEnabled
                  ? 'bg-emerald-600/20 text-emerald-300 border-emerald-500/40'
                  : 'bg-slate-800 text-slate-400 border-slate-700'
              }`}
            >
              {settings.soundAlertsEnabled ? 'الصوت مفعّل' : 'مكتوم'}
            </button>
          </div>

          {/* Distinct Sound Test Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { kind: 'trade_entry', label: 'نغمة دخول صفقة' },
                { kind: 'profit_tp', label: 'نغمة جني أرباح' },
                { kind: 'trailing_sl', label: 'نغمة وقف متحرك' },
                { kind: 'whale_alert', label: 'نغمة رادار الحيتان' },
                { kind: 'warning_veto', label: 'نغمة تحذير/فيتو' },
              ] as const
            ).map((btn) => (
              <button
                key={btn.kind}
                type="button"
                onClick={() => handleTestSound(btn.kind)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-800 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {btn.label}
              </button>
            ))}
          </div>

          {/* Live Alert Feed */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-200 flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 text-sky-400" />
                <span>سجل التنبيهات الأخيرة ({alerts.length})</span>
              </span>
              {alerts.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearAlerts}
                  className="text-[11px] text-slate-400 hover:text-rose-400 flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>مسح السجل</span>
                </button>
              )}
            </div>

            <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/70 border border-slate-800 rounded-lg bg-slate-900/50">
              {alerts.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-400">
                  لا توجد تنبيهات مسجلة بعد؛ ستظهر هنا تلقائياً عند فتح الصفقات أو تحقق الأهداف أو تنبيهات الحيتان.
                </div>
              ) : (
                alerts.slice(0, 12).map((a) => (
                  <div key={a.id} className="p-2.5 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-bold ${
                          a.severity === 'success'
                            ? 'text-emerald-400'
                            : a.severity === 'danger'
                            ? 'text-rose-400'
                            : a.severity === 'warning'
                            ? 'text-amber-300'
                            : 'text-sky-300'
                        }`}
                      >
                        {a.titleAr}
                      </span>
                      <span className="font-mono tabular-nums text-[10px] text-slate-500">
                        {new Date(a.timestamp).toLocaleTimeString('ar-EG')}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">{a.messageAr}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Column 2: Secure Server-Side Telegram & Webhook Dispatcher */}
        <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-4">
          <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-800">
            <div>
              <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                <Send className="w-4 h-4 text-sky-400" />
                <span>قنوات التنبيهات البديلة الآمنة (Slack / Discord / Email / Webhook / Telegram)</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                جميع الروابط والمفاتيح محفوظة في متغيرات الخادم فقط — تعمل بسلاسة في العراق حتى عند حجب تليجرام.
              </p>
            </div>
          </div>

          {/* Server Readiness Status (5 channels, ZERO secrets in UI) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            {(
              [
                {
                  key: 'slack',
                  title: 'Slack Incoming Webhook',
                  configured: Boolean(channels?.slackConfigured),
                  hint: 'SLACK_WEBHOOK_URL (خادم فقط)',
                  enabled: Boolean(settings.slackDispatchEnabled),
                  toggle: () => onUpdateSettings({ slackDispatchEnabled: !settings.slackDispatchEnabled }),
                },
                {
                  key: 'discord',
                  title: 'Discord Webhook',
                  configured: Boolean(channels?.discordConfigured),
                  hint: 'DISCORD_WEBHOOK_URL (خادم فقط)',
                  enabled: Boolean(settings.discordDispatchEnabled),
                  toggle: () => onUpdateSettings({ discordDispatchEnabled: !settings.discordDispatchEnabled }),
                },
                {
                  key: 'email',
                  title: 'البريد الإلكتروني (SMTP)',
                  configured: Boolean(channels?.emailConfigured),
                  hint: 'SMTP_HOST / ALERT_EMAIL_TO',
                  enabled: Boolean(settings.emailDispatchEnabled),
                  toggle: () => onUpdateSettings({ emailDispatchEnabled: !settings.emailDispatchEnabled }),
                },
                {
                  key: 'webhook',
                  title: 'HTTPS Webhook عام',
                  configured: Boolean(channels?.webhookConfigured),
                  hint: channels?.webhookHostHint || 'SIGNAL_WEBHOOK_URL (خادم فقط)',
                  enabled: Boolean(settings.webhookDispatchEnabled),
                  toggle: () => onUpdateSettings({ webhookDispatchEnabled: !settings.webhookDispatchEnabled }),
                },
                {
                  key: 'telegram',
                  title: 'Telegram Bot (اختياري)',
                  configured: Boolean(channels?.telegramConfigured),
                  hint: 'TELEGRAM_BOT_TOKEN (خادم فقط)',
                  enabled: Boolean(settings.telegramDispatchEnabled),
                  toggle: () => onUpdateSettings({ telegramDispatchEnabled: !settings.telegramDispatchEnabled }),
                },
              ] as const
            ).map((ch) => (
              <div
                key={ch.key}
                className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="font-bold text-slate-200 flex items-center gap-1.5">
                    <span>{ch.configured ? '🟢' : '⚪'}</span>
                    <span className="truncate">{ch.title}</span>
                  </div>
                  <div className="text-[10px] text-slate-400 truncate mt-0.5 font-mono">
                    {ch.configured ? 'جاهز على الخادم' : ch.hint}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={ch.toggle}
                  className={`px-2.5 py-1 rounded text-[11px] font-bold border cursor-pointer whitespace-nowrap shrink-0 ${
                    ch.enabled
                      ? 'bg-emerald-600/20 text-emerald-300 border-emerald-500/40'
                      : 'bg-slate-800 text-slate-400 border-slate-700'
                  }`}
                >
                  {ch.enabled ? 'نشط' : 'متوقف'}
                </button>
              </div>
            ))}
          </div>

          {/* Live Formatted Signal Preview */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-300">معاينة رسالة الإشارة الفورية</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyPreview}
                  className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] flex items-center gap-1 cursor-pointer"
                >
                  {copiedPreview ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedPreview ? 'تم النسخ' : 'نسخ الرسالة'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleSendTestSignal}
                  disabled={isSendingTest}
                  className="px-3 py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-white font-bold text-[11px] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3 h-3" />
                  <span>{isSendingTest ? 'جاري الإرسال...' : 'إرسال تنبيه تجريبي'}</span>
                </button>
              </div>
            </div>

            <pre className="p-3 rounded-lg bg-slate-900 border border-slate-800 text-[11px] text-slate-200 whitespace-pre-wrap leading-relaxed font-mono">
              {previewSignalText}
            </pre>

            {dispatchFeedback && (
              <div className="p-2.5 rounded-lg bg-sky-950/50 border border-sky-500/30 text-xs text-sky-200">
                {dispatchFeedback}
              </div>
            )}
          </div>

          {/* Recent Delivery Receipts */}
          {channels && channels.recentReceipts.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-slate-800">
              <div className="text-[11px] font-bold text-slate-400">
                آخر إيصالات البث المحفوظة في SQLite ({channels.recentReceipts.length})
              </div>
              <div className="max-h-28 overflow-y-auto divide-y divide-slate-800/60 text-[11px]">
                {channels.recentReceipts.slice(0, 5).map((r) => (
                  <div key={r.id} className="py-1.5 flex items-center justify-between gap-2">
                    <span className="text-slate-200 truncate">{r.titleAr || r.title}</span>
                    <span className="font-mono tabular-nums text-slate-400 whitespace-nowrap">
                      {new Date(r.sentAt || r.timestamp || Date.now()).toLocaleTimeString('ar-EG')}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Row 1.5: Local SQLite (WAL Mode) One-Click Migration Panel */}
      <div className="p-4 rounded-xl bg-slate-950/70 border border-emerald-500/30 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>قاعدة البيانات المحلية الدائمة (SQLite — WAL Mode) والترحيل بضغطة واحدة</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              انقل جميع الصفقات الافتراضية، إعدادات المخاطر، وضع السبوت، اليوميات وإيصالات التنبيهات من المتصفح إلى ملف SQLite محلي آمن دون فقدان أي بيانات.
            </p>
          </div>
          <button
            type="button"
            onClick={handleMigrateToSqlite}
            disabled={isMigratingSqlite}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {isMigratingSqlite ? 'جاري الترحيل...' : 'ترحيل بيانات المتصفح إلى SQLite (One-Click Import)'}
          </button>
        </div>

        {sqliteStats && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] font-mono tabular-nums">
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-400 font-sans text-[10px]">الوضع</div>
              <div className="text-emerald-400 font-bold">{sqliteStats.journalMode}</div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-400 font-sans text-[10px]">الصفقات</div>
              <div className="text-slate-100 font-bold">{sqliteStats.positionsCount}</div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-400 font-sans text-[10px]">الإعدادات</div>
              <div className="text-slate-100 font-bold">{sqliteStats.settingsCount}</div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-400 font-sans text-[10px]">اليوميات</div>
              <div className="text-slate-100 font-bold">{sqliteStats.journalCount}</div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-400 font-sans text-[10px]">إيصالات التنبيه</div>
              <div className="text-slate-100 font-bold">{sqliteStats.signalReceiptsCount}</div>
            </div>
          </div>
        )}

        {sqliteFeedback && (
          <div
            className={`p-2.5 rounded-lg border text-xs ${
              sqliteFeedback.ok
                ? 'bg-emerald-950/40 border-emerald-500/35 text-emerald-200'
                : 'bg-rose-950/40 border-rose-500/35 text-rose-200'
            }`}
          >
            {sqliteFeedback.text}
          </div>
        )}
      </div>

      {/* Row 2: Full Local JSON Backup Export / Validated Import */}
      <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>النسخ الاحتياطي المحلي الشامل (تصدير واستيراد JSON)</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              احفظ جميع إعدادات بوابة التوافق، الأوامر الذكية، المحفظة الافتراضية، الصفقات، المفضلات وسجل التنبيهات في ملف محلي واستعدها في أي وقت.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleExportJson}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>تصدير نسخة احتياطية (JSON)</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleSelectBackupFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-medium text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-sky-400" />
              <span>استيراد ملف JSON</span>
            </button>
          </div>
        </div>

        {/* Import Validation Preview */}
        {importValidation && (
          <div
            className={`p-3 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-3 ${
              importValidation.valid
                ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
                : 'bg-rose-950/30 border-rose-500/30 text-rose-200'
            }`}
          >
            {importValidation.valid && importValidation.summary ? (
              <>
                <div className="space-y-0.5">
                  <div className="font-bold">تم التحقق من سلامة ملف النسخة الاحتياطية بنجاح:</div>
                  <div className="font-mono tabular-nums text-[11px] text-slate-300">
                    الصفقات: {importValidation.summary.positionsCount} · المفضلات: {importValidation.summary.favoritesCount} · التنبيهات: {importValidation.summary.alertsCount} · الرصيد: ${importValidation.summary.capitalUsdt.toLocaleString()}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleConfirmImport}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer"
                  >
                    تأكيد الاستعادة الآن
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setImportValidation(null);
                      setPendingImportRaw(null);
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs cursor-pointer"
                  >
                    إلغاء
                  </button>
                </div>
              </>
            ) : (
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{importValidation.errorAr}</span>
              </div>
            )}
          </div>
        )}

        {backupFeedback && (
          <div
            className={`text-xs font-medium ${
              backupFeedback.ok ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {backupFeedback.text}
          </div>
        )}
      </div>
    </div>
  );
};
