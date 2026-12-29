import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  CirclePause,
  FlaskConical,
  KeyRound,
  LayoutDashboard,
  Lock,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import { PAPER_BUDGET, PAPER_SYMBOLS, type PaperSnapshot, type PromotionGateReport } from '../../../shared/paperAccount';

const V12Panel = React.lazy(() => import('../live/V12Panel').then(m => ({ default: m.V12Panel })));
const V11Panel = React.lazy(() => import('../live/V11Panel').then(m => ({ default: m.V11Panel })));
const V10Panel = React.lazy(() => import('../live/V10Panel').then(m => ({ default: m.V10Panel })));
const LiveEquityComparisonChart = React.lazy(() =>
  import('./LiveCharts').then(m => ({ default: m.LiveEquityComparisonChart })),
);
const DriftBarChart = React.lazy(() => import('./LiveCharts').then(m => ({ default: m.DriftBarChart })));

export type HubPillar = 'command' | 'strategies' | 'execution' | 'lab';

interface HealthFull {
  ok: boolean;
  timestamp: string;
  uptimeSec: number;
  memoryMb: number;
  dbQuickCheck: string;
  safety: {
    dryRunEnforced: boolean;
    authMode: string;
    testnetEnabled: boolean;
    testnetAutoBridge: boolean;
    bridgeEngine: string;
  };
  paper: {
    systemState: string;
    lastComplete: number | null;
    unavailableCount: number;
    hasV10Live: boolean;
    hasV11Live: boolean;
    hasV12Live?: boolean;
  };
  testnet: {
    enabled: boolean;
    halted: boolean;
    haltReason: string | null;
    driftCount: number;
    avgSlippageBps: number;
  };
  backup?: { enabled: boolean; lastBackupDay: string | null; lastError: string | null };
  warnings: string[];
  errors: string[];
}

interface DriftSummary {
  count: number;
  avgSlippageBps: number;
  maxAbsSlippageBps: number;
  totalDriftUsdt: number;
  halted: boolean;
  haltReason: string | null;
  recent: {
    recordedAt: number;
    clientOrderId: string;
    symbol: string;
    side: string;
    paperPrice: number;
    testnetPrice: number;
    slippageBps: number;
    driftUsdt: number;
  }[];
}

const riskTiers = {
  conservative: {
    label: 'محافظ (DD ≤ 6%)',
    engine: 'V10 / V12 المحافظ',
    targetVol: '24% كريبتو',
    maxExposure: '15%–20%',
    desc: 'أولوية قصوى لحماية رأس المال مع نمو منضبط على العملات الكبرى عالية السيولة.',
  },
  balanced: {
    label: 'متوازن (DD ≤ 12%)',
    engine: 'V10 / V12 المتوازن',
    targetVol: '36% كريبتو',
    maxExposure: '30%–36%',
    desc: 'التوازن الأمثل المثبت بين العائد المركّب وأقصى هبوط مع حماية الثلث وتشديد الانهيارات.',
  },
  active: {
    label: 'نشط (DD ≤ 18%)',
    engine: 'V10 / V12 النشط',
    targetVol: '48% كريبتو',
    maxExposure: '45%–52%',
    desc: 'أعلى كفاءة لرأس المال وتذبذب أسبوعي أعلى؛ مخصص حصراً لسلة Top-10 Liquid.',
  },
} as const;

const regimeBadge: Record<string, { label: string; cls: string }> = {
  TRENDING_BULL: { label: 'صاعد (Bull)', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' },
  RANGING_CHOP: { label: 'عرضي (Sideways)', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40' },
  TRENDING_BEAR: { label: 'هابط (Bear)', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40' },
  HIGH_VOL_CRASH: { label: 'انهيار / تقلب حاد', cls: 'bg-rose-600/25 text-rose-200 border-rose-500/60' },
};

const pct = (equity: number) => `${equity >= PAPER_BUDGET ? '+' : ''}${((equity / PAPER_BUDGET - 1) * 100).toFixed(2)}%`;

export function CommandHub({ initialPillar = 'command' }: { initialPillar?: HubPillar }) {
  const [pillar, setPillar] = useState<HubPillar>(initialPillar);
  const [tier, setTier] = useState<keyof typeof riskTiers>('balanced');
  const [reportView, setReportView] = useState<'v12' | 'v11' | 'v10'>('v12');
  const [health, setHealth] = useState<HealthFull | null>(null);
  const [paper, setPaper] = useState<PaperSnapshot | null>(null);
  const [gates, setGates] = useState<PromotionGateReport | null>(null);
  const [drift, setDrift] = useState<DriftSummary | null>(null);
  const [digestPreview, setDigestPreview] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const tokenRef = useRef('');

  const loadHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/health/full', { cache: 'no-store' });
      if (res.ok || res.status === 503) setHealth(await res.json());
    } catch {
      setStatusMsg('تعذّر الوصول إلى نقطة صحة الخادم /api/health/full.');
    }
  }, []);

  useEffect(() => {
    void loadHealth();
    const t = setInterval(() => void loadHealth(), 30_000);
    return () => clearInterval(t);
  }, [loadHealth]);

  const callOperator = useCallback(async (path: string, method: 'GET' | 'POST' = 'GET', body?: unknown) => {
    if (!tokenRef.current) {
      setStatusMsg('أدخل رمز المشغّل PAPER_OPERATOR_TOKEN أولاً للاتصال بالمحرك الحي.');
      return null;
    }
    setBusy(true);
    try {
      const res = await fetch(path, {
        method,
        headers: {
          Authorization: 'Bearer ' + tokenRef.current,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
      if (res.status === 401) { setStatusMsg('رمز المشغّل غير صحيح.'); return null; }
      if (res.status === 503) { setStatusMsg('الميزة معطّلة حالياً على الخادم (راجع .env).'); return null; }
      const json = await res.json();
      if (!res.ok) { setStatusMsg(`خطأ الخادم: ${json?.error ?? res.status}`); return null; }
      return json;
    } catch {
      setStatusMsg('تعذّر الاتصال بالخادم.');
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const refreshLiveAll = useCallback(async () => {
    const [stateData, gatesData] = await Promise.all([
      callOperator('/api/execution/state', 'GET'),
      callOperator('/api/execution/gates', 'GET'),
    ]);
    if (stateData && Array.isArray(stateData.assets)) {
      setPaper(stateData as PaperSnapshot);
      setStatusMsg('تم تحديث حالة المحفظة الحية وبوابات الجاهزية بنجاح.');
    }
    if (gatesData && gatesData.paperGate) {
      setGates(gatesData as PromotionGateReport);
    }
  }, [callOperator]);

  const controlPaper = async (action: 'resume' | 'kill-switch' | 'heartbeat') => {
    const data = await callOperator('/api/execution/' + action, 'POST', { phase: 'PAPER' });
    if (data && Array.isArray(data.assets)) {
      setPaper(data as PaperSnapshot);
      setStatusMsg(action === 'kill-switch' ? 'تم تفعيل الإيقاف الطارئ للدخول فوراً.' : 'تم تنفيذ أمر المشغّل بنجاح.');
      void loadHealth();
    }
  };

  const top3Setups = paper
    ? [...paper.assets]
        .sort((a, b) => Number(!!b.position) - Number(!!a.position) || Number(b.signal === 'BUY') - Number(a.signal === 'BUY'))
        .slice(0, 3)
    : [];

  const activeRegimeKey =
    paper?.v12Comparison?.decisions?.[0]?.selection?.regime ??
    paper?.v11Comparison?.decisions?.[0]?.selection?.regime ??
    paper?.comparison?.decisions?.[0]?.selection?.regime ??
    'RANGING_CHOP';
  const activeRegime = regimeBadge[activeRegimeKey] ?? regimeBadge.RANGING_CHOP;

  const statusDot = !health
    ? 'bg-slate-500'
    : health.ok
      ? 'bg-emerald-400'
      : health.testnet.halted || !health.safety.dryRunEnforced
        ? 'bg-rose-500'
        : 'bg-amber-400';

  const pillars: { id: HubPillar; label: string; href: string; icon: React.ComponentType<{ size?: number }> }[] = [
    { id: 'command', label: 'مركز القيادة', href: '/hub', icon: LayoutDashboard },
    { id: 'strategies', label: 'المحركات والإثبات', href: '/strategies', icon: TrendingUp },
    { id: 'execution', label: 'التنفيذ وبوابات الجاهزية', href: '/execution', icon: ShieldCheck },
    { id: 'lab', label: 'المختبر والأرشيف', href: '/lab', icon: FlaskConical },
  ];

  return (
    <div dir="rtl" className="min-h-screen bg-[#070b11] text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#070b11]/95 backdrop-blur-md">
        <div className="mx-auto max-w-6xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className={`w-2.5 h-2.5 rounded-full ${statusDot} ring-4 ring-slate-800`} />
            <div>
              <strong className="text-sm sm:text-base font-extrabold tracking-tight text-white">
                محصة تداول • مركز القيادة المبسّط
              </strong>
              <span className="block text-[11px] text-slate-400">
                DRY_RUN=true • العملات الكبرى عالية السيولة فقط • V9 / V10 / V11 / V12
              </span>
            </div>
          </div>

          <nav className="flex flex-wrap items-center gap-1.5 text-xs">
            {pillars.map(p => {
              const Icon = p.icon;
              const active = pillar === p.id;
              return (
                <button
                  key={p.id}
                  onClick={() => {
                    setPillar(p.id);
                    window.history.replaceState(null, '', p.href);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 font-bold cursor-pointer transition ${
                    active
                      ? 'bg-emerald-400 text-slate-950'
                      : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
                  }`}
                >
                  <Icon size={14} /> {p.label}
                </button>
              );
            })}
            <a
              href="/classic"
              className="rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 px-2.5 py-2 text-slate-300 font-semibold"
              title="التبديل إلى محطة التحليل الكلاسيكية الكاملة"
            >
              المحطة الكلاسيكية ↗
            </a>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 space-y-6">
        <section className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`px-2.5 py-1 rounded-full border font-bold ${activeRegime.cls}`}>
              النظام السوقي: {activeRegime.label}
            </span>
            <span className="px-2.5 py-1 rounded-full border border-slate-700 bg-slate-900 text-slate-300">
              SQLite: <strong dir="ltr">{health?.dbQuickCheck ?? '—'}</strong>
            </span>
            <span className="px-2.5 py-1 rounded-full border border-slate-700 bg-slate-900 text-slate-300">
              Drift: <strong dir="ltr">{health ? `${health.testnet.avgSlippageBps.toFixed(2)} bps` : '—'}</strong>
            </span>
            {health?.backup?.lastBackupDay && (
              <span className="px-2.5 py-1 rounded-full border border-slate-700 bg-slate-900 text-slate-300">
                آخر نسخة احتياطية: <strong dir="ltr">{health.backup.lastBackupDay}</strong>
              </span>
            )}
          </div>

          <form
            className="flex items-center gap-2"
            onSubmit={e => {
              e.preventDefault();
              const input = e.currentTarget.elements.namedItem('hub-tok') as HTMLInputElement;
              tokenRef.current = input.value.trim();
              input.value = '';
              void refreshLiveAll();
            }}
          >
            <input
              name="hub-tok"
              type="password"
              dir="ltr"
              placeholder="PAPER_OPERATOR_TOKEN"
              autoComplete="off"
              className="rounded-lg bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs w-48 focus:border-emerald-400 outline-none"
            />
            <button
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-3 py-1.5 cursor-pointer disabled:opacity-50"
            >
              <KeyRound size={13} /> {paper ? 'تحديث' : 'ربط حي'}
            </button>
          </form>
        </section>

        {statusMsg && (
          <p role="status" className="rounded-lg border border-sky-800/70 bg-sky-950/40 px-3.5 py-2 text-xs text-sky-200">
            {statusMsg}
          </p>
        )}

        {/* PILLAR 1: COMMAND CENTER */}
        {pillar === 'command' && (
          <div className="space-y-6">
            <section className="rounded-2xl border border-slate-800 bg-slate-950 p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-xl sm:text-2xl font-extrabold text-white">نظرة واحدة على الأداء والمخاطر</h1>
                  <p className="text-xs text-slate-400 mt-1">
                    يعرض المقاييس الحاسمة، منحنى الأداء الحي، وأبرز 3 فرص نشطة فقط.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {paper?.systemState === 'PAPER' ? (
                    <button
                      disabled={busy}
                      onClick={() => void controlPaper('kill-switch')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2.5 text-xs font-extrabold text-white cursor-pointer"
                    >
                      <CirclePause size={15} /> إيقاف طارئ (Kill-Switch)
                    </button>
                  ) : (
                    <button
                      disabled={busy || !paper}
                      onClick={() => void controlPaper('resume')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 px-4 py-2.5 text-xs font-extrabold text-slate-950 cursor-pointer"
                    >
                      <Play size={15} /> تشغيل / استئناف الورقي
                    </button>
                  )}
                  <button
                    onClick={() => void loadHealth()}
                    className="inline-flex items-center gap-1 rounded-xl bg-slate-800 hover:bg-slate-700 px-3 py-2.5 text-xs font-bold cursor-pointer"
                  >
                    <RefreshCw size={14} />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl border border-emerald-800/60 bg-slate-900/70 p-4">
                  <span className="text-xs text-slate-400">V12 المتوازن الهجين (حي)</span>
                  <div className="text-xl font-mono font-extrabold text-emerald-300 mt-1.5" dir="ltr">
                    {paper?.v12Comparison ? `${paper.v12Comparison.v12Bal.equity.toFixed(2)} USDT` : '10,000.00 USDT'}
                  </div>
                  <span className="text-xs text-slate-300 font-mono" dir="ltr">
                    {paper?.v12Comparison ? `${pct(paper.v12Comparison.v12Bal.equity)} • DD ${paper.v12Comparison.v12Bal.maxDrawdownPct.toFixed(2)}%` : 'paper_trial_v12'}
                  </span>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                  <span className="text-xs text-slate-400">V10 المتوازن (حي)</span>
                  <div className="text-xl font-mono font-extrabold text-amber-300 mt-1.5" dir="ltr">
                    {paper?.v12Comparison ? `${paper.v12Comparison.v10Bal.equity.toFixed(2)} USDT` : paper?.v10Comparison ? `${paper.v10Comparison.v10Bal.equity.toFixed(2)} USDT` : '—'}
                  </div>
                  <span className="text-xs text-slate-400">
                    {paper?.v10Comparison ? `DD ${paper.v10Comparison.v10Bal.maxDrawdownPct.toFixed(2)}%` : 'paper_trial_v10'}
                  </span>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                  <span className="text-xs text-slate-400">V9 الرسمي (مرجع حي)</span>
                  <div className="text-xl font-mono font-extrabold text-cyan-300 mt-1.5" dir="ltr">
                    {paper?.v12Comparison ? `${paper.v12Comparison.v9.equity.toFixed(2)} USDT` : '—'}
                  </div>
                  <span className="text-xs text-slate-400">
                    {paper?.v12Comparison ? `مراكز مفتوحة: ${paper.v12Comparison.v9.positions}` : 'paper_trial_v9'}
                  </span>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                  <span className="text-xs text-slate-400">جسر التنفيذ والحماية</span>
                  <div className="text-base font-bold text-white mt-1.5">
                    {health?.testnet.halted ? '⚠️ Testnet موقوف' : health?.testnet.enabled ? 'Testnet مفعّل' : 'ورقي فقط (آمن)'}
                  </div>
                  <span className="text-xs text-slate-400">
                    المحرك: <bdi dir="ltr">{health?.safety.bridgeEngine ?? 'v10Bal'}</bdi>
                  </span>
                </div>
              </div>

              {paper?.v12Comparison && (
                <React.Suspense fallback={<p className="text-xs text-slate-400">جاري تحميل منحنى الأداء الحي…</p>}>
                  <LiveEquityComparisonChart marks={paper.v12Comparison.marks} />
                </React.Suspense>
              )}

              <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-xs text-slate-200">مستوى المخاطرة المستهدف (3 خيارات واضحة فقط)</strong>
                  <span className="text-xs text-slate-400">تقلب مستهدف: {riskTiers[tier].targetVol} • أقصى تعرض: {riskTiers[tier].maxExposure}</span>
                </div>
                <div className="grid sm:grid-cols-3 gap-2">
                  {(Object.keys(riskTiers) as (keyof typeof riskTiers)[]).map(k => (
                    <button
                      key={k}
                      onClick={() => setTier(k)}
                      className={`rounded-xl border p-3 text-right cursor-pointer transition ${
                        tier === k
                          ? 'border-emerald-400 bg-emerald-950/40 text-white'
                          : 'border-slate-800 bg-slate-950 text-slate-400 hover:border-slate-700'
                      }`}
                    >
                      <div className="font-bold text-xs">{riskTiers[k].label}</div>
                      <div className="text-[11px] text-slate-400 mt-1">{riskTiers[k].engine}</div>
                    </button>
                  ))}
                </div>
                <p className="text-xs text-slate-300">{riskTiers[tier].desc}</p>
              </div>
            </section>

            <section className="rounded-2xl border border-slate-800 bg-slate-950 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-bold text-base text-white flex items-center gap-2">
                  <Activity size={16} className="text-emerald-400" /> أبرز 3 فرص / مراكز نشطة الآن
                </h2>
                <a href="/paper" className="text-xs text-emerald-300 underline">عرض كامل السلة السبع ↗</a>
              </div>
              {!top3Setups.length ? (
                <p className="text-xs text-slate-400">
                  اربط رمز المشغّل أعلاه لعرض أبرز 3 مراكز وإشارات حية من سلة العملات السبع الكبرى (`BTC, ETH, BNB, SOL, LTC, ADA, XRP`).
                </p>
              ) : (
                <div className="grid sm:grid-cols-3 gap-3 text-xs">
                  {top3Setups.map(a => (
                    <div key={a.symbol} className="rounded-xl border border-slate-800 bg-slate-900/80 p-3.5 space-y-1.5">
                      <div className="flex justify-between items-center">
                        <strong className="font-mono text-sm text-white">{a.symbol}</strong>
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          a.position ? 'bg-emerald-500/20 text-emerald-300' : a.signal === 'BUY' ? 'bg-amber-500/20 text-amber-300' : 'bg-slate-800 text-slate-400'
                        }`}>
                          {a.position ? 'مركز مفتوح' : a.signal ?? 'انتظار'}
                        </span>
                      </div>
                      <div className="font-mono text-slate-300" dir="ltr">
                        السعر: {a.price != null ? a.price.toLocaleString('en-US', { maximumFractionDigits: 6 }) : '—'}
                      </div>
                      {a.position && a.price != null && (
                        <div className="font-mono text-emerald-300" dir="ltr">
                          غير المحقق: {(a.position.quantity * a.price - a.position.cost).toFixed(2)} USDT
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* PILLAR 2: STRATEGIES & PROOF */}
        {pillar === 'strategies' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950 p-4">
              <div className="text-xs text-slate-300">
                <strong className="text-white text-sm block mb-0.5">لوحة الإثبات الشفاف (بحث تاريخي + Walk-Forward + Holdout)</strong>
                قارن بصدق بين V12 الهجين وV11 All-Weather وV10 المتوازن وV9 الرسمي مع فواصل الثقة وPBO وMonte Carlo.
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <button
                  onClick={() => setReportView('v12')}
                  className={`rounded-lg px-3 py-2 font-bold cursor-pointer ${reportView === 'v12' ? 'bg-emerald-400 text-slate-950' : 'bg-slate-800 text-slate-300'}`}
                >
                  V12 Hybrid + Walk-Forward
                </button>
                <button
                  onClick={() => setReportView('v11')}
                  className={`rounded-lg px-3 py-2 font-bold cursor-pointer ${reportView === 'v11' ? 'bg-indigo-400 text-slate-950' : 'bg-slate-800 text-slate-300'}`}
                >
                  V11 + Holdout 8
                </button>
                <button
                  onClick={() => setReportView('v10')}
                  className={`rounded-lg px-3 py-2 font-bold cursor-pointer ${reportView === 'v10' ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-slate-300'}`}
                >
                  V10 + Holdout 7
                </button>
              </div>
            </div>
            <React.Suspense fallback={<p className="text-xs text-slate-400 p-4">جاري تحميل التقرير…</p>}>
              {reportView === 'v12' ? <V12Panel /> : reportView === 'v11' ? <V11Panel /> : <V10Panel />}
            </React.Suspense>
          </div>
        )}

        {/* PILLAR 3: EXECUTION, DRIFT & PROMOTION GATES */}
        {pillar === 'execution' && (
          <div className="space-y-5">
            {/* Live Promotion Gate Tracker */}
            <section className="rounded-2xl border border-amber-800/60 bg-slate-950 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-white flex items-center gap-2">
                    <Lock size={17} className="text-amber-400" /> لوحة بوابات الجاهزية الحية (Promotion Gate Tracker)
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    تقيس التقدم الفعلي من SQLite تلقائياً — تبقى «مقفلة» حتى استيفاء جميع شروط الورقي وTestnet بنسبة 100%.
                  </p>
                </div>
                <button
                  disabled={busy}
                  onClick={async () => {
                    const g = await callOperator('/api/execution/gates', 'GET');
                    if (g?.paperGate) { setGates(g as PromotionGateReport); setStatusMsg('تم تحديث بوابات الجاهزية من SQLite.'); }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold px-3 py-2 text-xs cursor-pointer"
                >
                  <RefreshCw size={13} /> تحديث البوابات الآن
                </button>
              </div>

              {!gates ? (
                <p className="text-xs text-slate-400">أدخل رمز المشغّل أعلاه ثم اضغط «تحديث البوابات الآن» لقراءة التقدم الحقيقي من قاعدة البيانات.</p>
              ) : (
                <div className="space-y-4">
                  <div className={`rounded-xl border p-3 text-xs font-bold flex items-center gap-2 ${
                    gates.overallStatus === 'CANARY_REVIEW_READY'
                      ? 'border-emerald-500/50 bg-emerald-950/40 text-emerald-200'
                      : 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                  }`}>
                    {gates.overallStatus === 'CANARY_REVIEW_READY' ? <CheckCircle2 size={16} /> : <Lock size={16} />}
                    <span>الحالة التلقائية: {gates.statusLabelAr}</span>
                  </div>

                  <div className="grid md:grid-cols-2 gap-4">
                    {[
                      { title: `بوابة الورقي الحي (${gates.paperGate.engineTracked})`, gate: gates.paperGate },
                      { title: 'بوابة Binance Spot Testnet', gate: gates.testnetGate },
                    ].map(({ title, gate }) => (
                      <div key={title} className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3 text-xs">
                        <div className="flex items-center justify-between">
                          <strong className="text-white text-sm">{title}</strong>
                          <span className={`px-2 py-0.5 rounded-full font-bold ${gate.passed ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-amber-300'}`}>
                            {gate.passed ? 'مكتملة ✓' : 'قيد الإثبات'}
                          </span>
                        </div>
                        <div className="space-y-2.5">
                          {gate.criteria.map(c => (
                            <div key={c.key} className="space-y-1">
                              <div className="flex justify-between gap-2">
                                <span className="text-slate-300">{c.labelAr}</span>
                                <span className="font-mono text-slate-200" dir="ltr">{c.current} / {c.target}</span>
                              </div>
                              <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${c.passed ? 'bg-emerald-400' : 'bg-amber-400'}`}
                                  style={{ width: `${c.progressPct}%` }}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Testnet Cockpit & Drift Chart */}
            <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-950 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-white flex items-center gap-2">
                    <ShieldCheck size={18} className="text-sky-400" /> غرفة التنفيذ والانزلاق (Binance Spot Testnet + Telegram)
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    مقفل برمجياً على <code>https://testnet.binance.vision</code> مع <code>DRY_RUN=true</code> وأوامر وقف خسارة حقيقية.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  <button
                    disabled={busy}
                    onClick={async () => {
                      const r = await callOperator('/api/execution/testnet/sync-filters', 'POST', { symbols: [...PAPER_SYMBOLS] });
                      if (r) setStatusMsg(`تمت مزامنة فلاتر exchangeInfo لعدد ${r.count} عملات بنجاح.`);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2 font-bold cursor-pointer"
                  >
                    <SlidersHorizontal size={13} /> مزامنة الفلاتر
                  </button>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      const r = await callOperator('/api/execution/testnet/drift', 'GET');
                      if (r) { setDrift(r as DriftSummary); setStatusMsg('تم تحديث قياس الانزلاق.'); }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 px-3 py-2 font-bold text-white cursor-pointer"
                  >
                    <RefreshCw size={13} /> فحص الانزلاق Drift
                  </button>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      const r = await callOperator('/api/execution/testnet/reconcile', 'POST', {});
                      if (r) setStatusMsg(r.ok ? 'مطابقة الأرصدة سليمة (≤ 1%).' : 'تنبيه: فجوة مطابقة — أُوقف الدخول تلقائياً.');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 px-3 py-2 font-bold text-amber-200 cursor-pointer"
                  >
                    <ShieldAlert size={13} /> مطابقة الأرصدة
                  </button>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      const r = await callOperator('/api/execution/digest/preview', 'GET');
                      if (r?.messageAr) setDigestPreview(r.messageAr);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 px-3 py-2 font-bold text-emerald-200 cursor-pointer"
                  >
                    <Send size={13} /> ملخص يومي
                  </button>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      const r = await callOperator('/api/execution/digest/weekly-preview', 'GET');
                      if (r?.messageAr) setDigestPreview(r.messageAr);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500/20 border border-indigo-500/40 px-3 py-2 font-bold text-indigo-200 cursor-pointer"
                  >
                    <Send size={13} /> ملخص الأحد الأسبوعي
                  </button>
                </div>
              </div>

              {drift && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="rounded-xl bg-slate-900 p-3 border border-slate-800">
                      <span className="text-slate-400">صفقات مقاسة</span>
                      <div className="font-mono text-lg font-bold mt-1" dir="ltr">{drift.count}</div>
                    </div>
                    <div className="rounded-xl bg-slate-900 p-3 border border-slate-800">
                      <span className="text-slate-400">متوسط الانزلاق</span>
                      <div className="font-mono text-lg font-bold text-sky-300 mt-1" dir="ltr">{drift.avgSlippageBps.toFixed(2)} bps</div>
                    </div>
                    <div className="rounded-xl bg-slate-900 p-3 border border-slate-800">
                      <span className="text-slate-400">أقصى انزلاق</span>
                      <div className="font-mono text-lg font-bold text-amber-300 mt-1" dir="ltr">{drift.maxAbsSlippageBps.toFixed(2)} bps</div>
                    </div>
                    <div className="rounded-xl bg-slate-900 p-3 border border-slate-800">
                      <span className="text-slate-400">إجمالي الفجوة</span>
                      <div className="font-mono text-lg font-bold mt-1" dir="ltr">{drift.totalDriftUsdt.toFixed(4)} USDT</div>
                    </div>
                  </div>
                  <React.Suspense fallback={null}>
                    <DriftBarChart records={drift.recent} />
                  </React.Suspense>
                </div>
              )}

              {digestPreview && (
                <pre className="rounded-xl border border-slate-800 bg-slate-900 p-4 text-xs leading-6 text-slate-200 whitespace-pre-wrap font-sans">
                  {digestPreview}
                </pre>
              )}
            </section>
          </div>
        )}

        {/* PILLAR 4: RESEARCH LAB & ARCHIVE */}
        {pillar === 'lab' && (
          <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-950 p-5">
            <h2 className="text-lg font-bold text-white">المختبر البحثي والأرشيف الكامل (للمحترفين)</h2>
            <p className="text-xs text-slate-400">
              جميع مسارات الأرشيف البحثي والتقارير التاريخية والماسحات المتقدمة متاحة هنا دون تشتيت مركز القيادة اليومي.
            </p>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              {[
                { title: 'محطة التحليل الفني والأساسي الكلاسيكية (/classic)', href: '/classic', tag: 'الواجهة الكاملة + الماسحات' },
                { title: 'محفظة التداول الورقي الكاملة (/paper)', href: '/paper', tag: 'paper_trial_v9..v12' },
                { title: 'تقرير V12 Hybrid + Walk-Forward', href: '/v12', tag: 'Crypto Vol-Target + HRP + Maker' },
                { title: 'تقرير V11 All-Weather + Holdout 8', href: '/v11', tag: 'أسبوعي + CSCV + MC' },
                { title: 'تقرير V10 + Holdout 7', href: '/v10', tag: '3 مستويات + 14.65 سنة' },
                { title: 'تقرير الإصدار التاسع الرسمي (V9)', href: '/v9', tag: 'المرجع المنشور' },
                { title: 'أرشيف الإصدارات V3 إلى V8', href: '/v8', tag: '/v3 .. /v8' },
                { title: 'الاختبار الزمني Walk-Forward', href: '/walk-forward', tag: 'مقارنة ربعية' },
                { title: 'مقارنة المحركين الأساسيين', href: '/compare', tag: 'fixed vs V1' },
              ].map(item => (
                <a
                  key={item.href}
                  href={item.href}
                  className="rounded-xl border border-slate-800 bg-slate-900/70 hover:border-emerald-500/50 p-4 block transition"
                >
                  <strong className="text-sm text-white block">{item.title}</strong>
                  <span className="text-[11px] text-emerald-300 mt-1 block">{item.tag}</span>
                </a>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
