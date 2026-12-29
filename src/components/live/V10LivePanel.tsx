import React, { useCallback, useState } from 'react';
import { Activity, ArrowDownToLine, RefreshCw, ShieldAlert, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import {
  PAPER_BUDGET,
  PAPER_SYMBOLS,
  V10_LIVE_ENGINES,
  rejectionLabels,
  type PaperAsset,
  type PaperPosition,
  type PaperSnapshot,
  type V10LiveEngine,
} from '../../../shared/paperAccount';
import { saveCsv } from './trialExport';

interface DriftRecord {
  recordedAt: number;
  clientOrderId: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  paperPrice: number;
  testnetPrice: number;
  quantity: number;
  slippageBps: number;
  driftUsdt: number;
  engineId: string;
}

interface DriftSummary {
  count: number;
  avgSlippageBps: number;
  maxAbsSlippageBps: number;
  totalDriftUsdt: number;
  halted: boolean;
  haltReason: string | null;
  recent: DriftRecord[];
}

interface ReconcileSummary {
  ok: boolean;
  halted: boolean;
  maxDriftPct: number;
  checkedAt: number;
  pendingOrders: number;
  discrepancies: { asset: string; localQty: number; exchangeQty: number; driftPct: number }[];
}

const engineMeta: Record<V10LiveEngine, { title: string; subtitle: string; color: string; border: string }> = {
  v9: {
    title: 'V9 الرسمي (المرجع)',
    subtitle: 'تعرض 15% • يومي 5% • حماية متكيّفة',
    color: 'text-cyan-200',
    border: 'border-cyan-800/70',
  },
  v10Cons: {
    title: 'V10 المحافظ (CONSERVATIVE)',
    subtitle: 'تعرض 15% • يومي 5% • سقف متكيّف + حماية الثلث',
    color: 'text-emerald-300',
    border: 'border-emerald-800/70',
  },
  v10Bal: {
    title: 'V10 المتوازن (BALANCED)',
    subtitle: 'تعرض 30% • يومي 10% • سقف متكيّف + حماية الثلث',
    color: 'text-amber-300',
    border: 'border-amber-700/70',
  },
};

const strategies = { trend: 'تتبّع الاتجاه', reversion: 'ارتداد', breakout: 'اختراق', cash: 'انتظار نقدًا' };
const signals = { BUY: 'دخول', WAIT: 'انتظار', HOLD: 'احتفاظ', EXIT: 'خروج' };
const eventLabels = { BUY: 'شراء', SELL: 'بيع', PARTIAL: 'بيع جزئي', CONTROL: 'تحكّم', RISK: 'مخاطر', FEED: 'بيانات', SKIP: 'تجاوز' };
const routeNames = { v1: 'V1 مع حدود المخاطرة', v3: 'V3', defense: 'دفاع • وقف الشراء' };
const utc = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ');

function formatDecision(position: PaperPosition | undefined, signal: PaperAsset['signal'], allocation: PaperAsset['allocation']) {
  if (position?.plan) {
    const floor = position.trailingStop ? ` • حماية ${position.trailingStop.toPrecision(6)}` : '';
    return `مفتوح (${strategies[position.plan]}) @ ${position.entry.toPrecision(6)}${floor}`;
  }
  if (signal === 'EXIT') return 'خروج';
  if (allocation?.rejection) return rejectionLabels[allocation.rejection];
  const timing = allocation?.timing;
  if (timing?.status === 'cancelled') return 'أُلغي الانتظار';
  if (timing?.status === 'expired') return 'انتهت الفرصة';
  if (timing?.status === 'waiting') {
    if (timing.reason === 'breakout') return 'انتظار ثبات فوق الاختراق';
    if (timing.reason === 'missing') return 'انتظار شمعة 4h';
    if (timing.reason === 'distance') return 'خارج نطاق الدخول';
    return 'انتظار شمعة 4h صاعدة';
  }
  return signal === 'BUY' ? 'إشارة دون تنفيذ' : signal ? signals[signal] : '—';
}

export function V10LivePanel({
  state,
  stale,
  getToken,
}: {
  state: PaperSnapshot;
  stale: boolean;
  getToken: () => string;
}) {
  const trial = state.v10Comparison;
  const [testnetBusy, setTestnetBusy] = useState(false);
  const [testnetDisabled, setTestnetDisabled] = useState(false);
  const [testnetMsg, setTestnetMsg] = useState('');
  const [drift, setDrift] = useState<DriftSummary | null>(null);
  const [reconcile, setReconcile] = useState<ReconcileSummary | null>(null);

  const callTestnet = useCallback(
    async (endpoint: 'drift' | 'sync-filters' | 'reconcile') => {
      const tok = getToken();
      if (!tok || testnetBusy) return;
      setTestnetBusy(true);
      setTestnetMsg('');
      try {
        const res = await fetch('/api/execution/testnet/' + endpoint, {
          method: endpoint === 'drift' ? 'GET' : 'POST',
          headers: {
            Authorization: 'Bearer ' + tok,
            'Content-Type': 'application/json',
          },
          body: endpoint === 'sync-filters' ? JSON.stringify({ symbols: [...PAPER_SYMBOLS] }) : endpoint === 'reconcile' ? '{}' : undefined,
          cache: 'no-store',
        });
        if (res.status === 503) {
          setTestnetDisabled(true);
          setDrift(null);
          setTestnetMsg('جسر Binance Spot Testnet معطّل حالياً على الخادم (DRY_RUN=true وTESTNET_ENABLED=false).');
          return;
        }
        if (res.status === 401) {
          setTestnetMsg('رمز المشغّل غير مقبول لمسار Testnet.');
          return;
        }
        const body = await res.json();
        if (!res.ok) {
          setTestnetMsg(`تعذّر تنفيذ الطلب (${body?.error ?? res.status}).`);
          return;
        }
        setTestnetDisabled(false);
        if (endpoint === 'drift') {
          setDrift(body as DriftSummary);
          setTestnetMsg('تم تحديث قياس فجوة التنفيذ (Paper vs Testnet Drift).');
        } else if (endpoint === 'sync-filters') {
          setTestnetMsg(`تمت مزامنة فلاتر exchangeInfo بنجاح لعدد ${body?.count ?? 0} عملات من testnet.binance.vision.`);
        } else {
          setReconcile(body as ReconcileSummary);
          setTestnetMsg(body?.ok ? 'مطابقة أرصدة Testnet سليمة ضمن الحد المسموح (≤ 1%).' : 'تنبيه: رُصدت فجوة مطابقة وتم إيقاف الدخول في Testnet تلقائياً.');
        }
      } catch {
        setTestnetMsg('تعذّر الاتصال بمسار Testnet على الخادم.');
      } finally {
        setTestnetBusy(false);
      }
    },
    [getToken, testnetBusy],
  );

  const exportV10Csv = () => {
    if (!trial || !trial.marks.length) return;
    saveCsv('paper-trial-v10-live.csv', [
      'observed_utc,mode,v9_usdt,v10_conservative_usdt,v10_balanced_usdt,v10_bal_minus_v9_usdt,market_route',
      ...trial.marks.map(m =>
        [
          new Date(m.at).toISOString(),
          m.mode,
          m.v9.toFixed(2),
          m.v10Cons.toFixed(2),
          m.v10Bal.toFixed(2),
          (m.v10Bal - m.v9).toFixed(2),
          m.route,
        ].join(','),
      ),
    ]);
  };

  return (
    <section className="space-y-4 rounded-2xl border border-amber-800/60 bg-slate-950/75 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
            <Activity size={15} /> رصد ورقي حي مستقل • جدول paper_trial_v10 (دون المساس بـ paper_trial_v9)
          </div>
          <h3 className="font-bold text-base mt-1 text-white">مقارنة V10 الحية مقابل V9 (على سلة العملات السبع الكبرى)</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <a
            href="/v10"
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-lg border border-emerald-500/40 bg-emerald-950/50 px-3 py-2 font-bold text-emerald-300 hover:bg-emerald-900/50"
          >
            فتح تقرير V10 + السلة السابعة Holdout
          </a>
          {trial && trial.marks.length > 0 && (
            <button
              onClick={exportV10Csv}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-2 font-bold text-slate-200 cursor-pointer"
            >
              <ArrowDownToLine size={14} /> تنزيل CSV
            </button>
          )}
        </div>
      </div>

      <p className="text-xs leading-6 text-slate-300">
        تقارن هذه اللوحة في الوقت الحقيقي بين <strong>V9 الرسمي</strong> ونسختي <strong>V10 النظيفة</strong> (<code>adaptiveCap + fixedFloor</code> دون حد الـ 25M الجامد):
        المحافظة (<code>15%</code> تعرض) والمتوازنة (<code>30%</code> تعرض)، بدءاً من <code>10,000 USDT</code> في اللحظة نفسها، وعلى سلة العملات السبع الكبرى فقط (<code>PAPER_SYMBOLS</code>) وفق نتيجة اختبار Holdout 7.
      </p>

      {!trial ? (
        <p className="text-xs text-slate-400">تبدأ المقارنة الحية لـ V10 فور تشغيل المحاكاة ووصول أول قراءة مكتملة.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-3 text-xs text-slate-400">
            <span>البداية <bdi dir="ltr">{utc(trial.startedAt)} UTC</bdi></span>
            <span>آخر رصد <bdi dir="ltr">{utc(trial.asOf)} UTC</bdi></span>
            <span>أيام مرصودة <bdi dir="ltr">{trial.marks.length}</bdi></span>
            <span>سجل التدريب السببي <bdi dir="ltr">{trial.trainingCount}</bdi> صفقة</span>
            {trial.dailyRoute && (
              <span className="text-lime-300">
                المسار اليومي: {routeNames[trial.dailyRoute.route]} (صعود {trial.dailyRoute.rising}/{trial.dailyRoute.total})
              </span>
            )}
          </div>

          {(trial.asOf !== state.lastPoll || stale) && (
            <p role="alert" className="text-xs text-amber-300">
              تنبيه: البيانات الحالية غير مكتملة أو متأخرة؛ تعكس الأرقام آخر رصد مشترك متزامن.
            </p>
          )}

          <div className="grid gap-3 md:grid-cols-3">
            {V10_LIVE_ENGINES.map(id => {
              const stat = trial[id];
              const meta = engineMeta[id];
              const retPct = (stat.equity / PAPER_BUDGET - 1) * 100;
              const diffVsV9 = stat.equity - trial.v9.equity;
              return (
                <div key={id} className={`rounded-xl border ${meta.border} bg-slate-900/90 p-4 space-y-2`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <strong className={`block text-sm ${meta.color}`}>{meta.title}</strong>
                      <span className="text-[11px] text-slate-400">{meta.subtitle}</span>
                    </div>
                    <span className={`font-mono text-sm font-bold ${retPct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">
                      {retPct >= 0 ? '+' : ''}{retPct.toFixed(2)}%
                    </span>
                  </div>
                  <div className="text-lg font-mono font-bold text-white text-right" dir="ltr">
                    {stat.equity.toFixed(2)} USDT
                  </div>
                  <div className="text-xs text-slate-300 leading-6">
                    أقصى تراجع <bdi dir="ltr">{stat.maxDrawdownPct.toFixed(2)}%</bdi> • تكاليف <bdi dir="ltr">{stat.costs.toFixed(2)} USDT</bdi>
                    <br />
                    مراكز مفتوحة <bdi dir="ltr">{stat.positions}</bdi> • صفقات مغلقة <bdi dir="ltr">{stat.closed}</bdi>
                  </div>
                  {id !== 'v9' && (
                    <div className="text-xs font-mono text-slate-300 border-t border-slate-800 pt-2">
                      الفرق عن V9:{' '}
                      <bdi dir="ltr" className={diffVsV9 >= 0 ? 'text-emerald-300 font-bold' : 'text-rose-300 font-bold'}>
                        {diffVsV9 >= 0 ? '+' : ''}{diffVsV9.toFixed(2)} USDT
                      </bdi>
                    </div>
                  )}
                  {stat.locked && <p className="text-xs font-bold text-amber-300">⚠ قفل الخسارة فعّال</p>}
                </div>
              );
            })}
          </div>

          <details className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
            <summary className="cursor-pointer text-xs font-bold text-slate-200">
              قرارات العملات السبع الحية (V9 مقابل V10 المحافظ والمتوازن)
            </summary>
            <div className="overflow-x-auto mt-3">
              <table className="w-full text-right text-xs whitespace-nowrap">
                <thead className="bg-slate-800/80 text-slate-300">
                  <tr>
                    <th className="p-2.5">العملة</th>
                    <th className="p-2.5">V9 الرسمي</th>
                    <th className="p-2.5">V10 المحافظ (15%)</th>
                    <th className="p-2.5">V10 المتوازن (30%)</th>
                  </tr>
                </thead>
                <tbody>
                  {trial.decisions.map(d => (
                    <tr key={d.symbol} className="border-t border-slate-800">
                      <th className="p-2.5 font-mono">{d.symbol}</th>
                      <td className="p-2.5 text-cyan-200">{formatDecision(d.v9Position, d.v9Signal, d.v9Allocation)}</td>
                      <td className="p-2.5 text-emerald-200">{formatDecision(d.v10ConsPosition, d.v10ConsSignal, d.v10ConsAllocation)}</td>
                      <td className="p-2.5 text-amber-200">{formatDecision(d.v10BalPosition, d.v10BalSignal, d.v10BalAllocation)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>

          {trial.recent.length > 0 && (
            <details className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
              <summary className="cursor-pointer text-xs font-bold text-slate-200">
                آخر أحداث V10 مقابل V9 ({trial.recent.length})
              </summary>
              <div className="mt-2 divide-y divide-slate-800 text-xs">
                {trial.recent.slice(0, 20).map((e, idx) => (
                  <div key={idx} className="py-2 flex flex-wrap gap-x-3 gap-y-1">
                    <time dir="ltr" className="text-slate-400">{utc(e.at)}</time>
                    <strong className={engineMeta[e.engine].color}>{engineMeta[e.engine].title}</strong>
                    <span className="text-slate-200">{eventLabels[e.action]} {e.symbol ?? ''}</span>
                    <span className="text-slate-400">{e.message}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}

      {/* Live V12 Hybrid Champion Strip (paper_trial_v12) */}
      {state.v12Comparison && (
        <div className="rounded-xl border border-emerald-800/70 bg-slate-900/80 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong className="text-sm text-emerald-300 block">مقارنة V12 Hybrid Champion الحية (paper_trial_v12)</strong>
              <span className="text-[11px] text-slate-400">
                Crypto Vol-Targeting + HRP + Leader Focus • أيام مرصودة: {state.v12Comparison.marks.length}
              </span>
            </div>
            <a href="/v12" target="_blank" rel="noopener noreferrer" className="rounded-lg bg-emerald-500/20 border border-emerald-500/40 px-2.5 py-1.5 text-xs font-bold text-emerald-200">
              تقرير V12 + Walk-Forward
            </a>
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-2 text-xs">
            {[
              { id: 'v9', label: 'V9 المرجعي', stat: state.v12Comparison.v9, color: 'text-cyan-200' },
              { id: 'v10Bal', label: 'V10 المتوازن', stat: state.v12Comparison.v10Bal, color: 'text-amber-300' },
              { id: 'v11Bal', label: 'V11 النظيف', stat: state.v12Comparison.v11Bal, color: 'text-indigo-300' },
              { id: 'v12Cons', label: 'V12 المحافظ', stat: state.v12Comparison.v12Cons, color: 'text-emerald-200' },
              { id: 'v12Bal', label: 'V12 المتوازن', stat: state.v12Comparison.v12Bal, color: 'text-emerald-400' },
            ].map(item => {
              const ret = (item.stat.equity / PAPER_BUDGET - 1) * 100;
              return (
                <div key={item.id} className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 space-y-1">
                  <div className="flex justify-between gap-1">
                    <strong className={item.color}>{item.label}</strong>
                    <span className={`font-mono font-bold ${ret >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">
                      {ret >= 0 ? '+' : ''}{ret.toFixed(2)}%
                    </span>
                  </div>
                  <div className="font-mono text-sm text-white text-right" dir="ltr">{item.stat.equity.toFixed(2)}</div>
                  <div className="text-[11px] text-slate-400">DD {item.stat.maxDrawdownPct.toFixed(2)}% • {item.stat.positions} مفتوحة</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Live V11 All-Weather Comparison Strip (paper_trial_v11) */}
      {state.v11Comparison && (
        <div className="rounded-xl border border-indigo-800/70 bg-slate-900/80 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong className="text-sm text-indigo-300 block">مقارنة V11 All-Weather الحية (paper_trial_v11)</strong>
              <span className="text-[11px] text-slate-400">
                متعدد الأكمام (اتجاه + عرضي + حماية) مع Vol-Targeting وHRP • أيام مرصودة: {state.v11Comparison.marks.length}
              </span>
            </div>
            <div className="flex gap-2 text-xs">
              <a href="/v11" target="_blank" rel="noopener noreferrer" className="rounded-lg bg-indigo-500/20 border border-indigo-500/40 px-2.5 py-1.5 font-bold text-indigo-200">
                تقرير V11 + Holdout 8
              </a>
              <a href="/hub" className="rounded-lg bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 font-bold text-emerald-300">
                مركز القيادة المبسّط
              </a>
            </div>
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
            {[
              { id: 'v9', label: 'V9 المرجعي', stat: state.v11Comparison.v9, color: 'text-cyan-200' },
              { id: 'v10Bal', label: 'V10 المتوازن', stat: state.v11Comparison.v10Bal, color: 'text-amber-300' },
              { id: 'v11Cons', label: 'V11 المحافظ (Vol 10%)', stat: state.v11Comparison.v11Cons, color: 'text-emerald-300' },
              { id: 'v11Bal', label: 'V11 المتوازن (Vol 16%)', stat: state.v11Comparison.v11Bal, color: 'text-indigo-300' },
            ].map(item => {
              const ret = (item.stat.equity / PAPER_BUDGET - 1) * 100;
              return (
                <div key={item.id} className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-1">
                  <div className="flex justify-between gap-2">
                    <strong className={item.color}>{item.label}</strong>
                    <span className={`font-mono font-bold ${ret >= 0 ? 'text-emerald-300' : 'text-rose-300'}`} dir="ltr">
                      {ret >= 0 ? '+' : ''}{ret.toFixed(2)}%
                    </span>
                  </div>
                  <div className="font-mono text-sm text-white text-right" dir="ltr">{item.stat.equity.toFixed(2)} USDT</div>
                  <div className="text-[11px] text-slate-400">
                    DD {item.stat.maxDrawdownPct.toFixed(2)}% • مراكز {item.stat.positions} • مغلقة {item.stat.closed}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Live Binance Spot Testnet Filters, Reconcile & Paper-vs-Testnet Drift Monitor */}
      <div className="rounded-xl border border-sky-900/70 bg-slate-900/80 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-sky-300">
              <ShieldCheck size={15} /> مراقب Binance Spot Testnet (مقفول على testnet.binance.vision فقط)
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              يتتبع فلاتر البورصة (LOT_SIZE / MIN_NOTIONAL)، مطابقة الأرصدة، والانزلاق الفعلي بين الورقي وTestnet.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <button
              disabled={testnetBusy}
              onClick={() => void callTestnet('drift')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 px-3 py-2 font-bold text-white cursor-pointer"
            >
              <RefreshCw size={13} className={testnetBusy ? 'animate-spin' : ''} /> فحص الانزلاق (Drift)
            </button>
            <button
              disabled={testnetBusy}
              onClick={() => void callTestnet('sync-filters')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 px-3 py-2 font-bold text-slate-200 cursor-pointer"
            >
              <SlidersHorizontal size={13} /> مزامنة الفلاتر
            </button>
            <button
              disabled={testnetBusy}
              onClick={() => void callTestnet('reconcile')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 px-3 py-2 font-bold text-amber-200 cursor-pointer"
            >
              <ShieldAlert size={13} /> مطابقة الأرصدة
            </button>
          </div>
        </div>

        {testnetMsg && (
          <p className={`text-xs rounded-lg p-2.5 ${testnetDisabled ? 'bg-slate-800 text-slate-300' : 'bg-sky-950/60 text-sky-200'}`}>
            {testnetMsg}
          </p>
        )}

        {drift && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="rounded-lg bg-slate-950 p-2.5 border border-slate-800">
                <span className="text-slate-400">الصفقات المقاسة</span>
                <div className="font-mono text-base font-bold text-white mt-1" dir="ltr">{drift.count}</div>
              </div>
              <div className="rounded-lg bg-slate-950 p-2.5 border border-slate-800">
                <span className="text-slate-400">متوسط الانزلاق</span>
                <div className="font-mono text-base font-bold text-sky-300 mt-1" dir="ltr">{drift.avgSlippageBps.toFixed(2)} bps</div>
              </div>
              <div className="rounded-lg bg-slate-950 p-2.5 border border-slate-800">
                <span className="text-slate-400">أقصى انزلاق</span>
                <div className="font-mono text-base font-bold text-amber-300 mt-1" dir="ltr">{drift.maxAbsSlippageBps.toFixed(2)} bps</div>
              </div>
              <div className="rounded-lg bg-slate-950 p-2.5 border border-slate-800">
                <span className="text-slate-400">إجمالي الفجوة</span>
                <div className="font-mono text-base font-bold text-white mt-1" dir="ltr">{drift.totalDriftUsdt.toFixed(4)} USDT</div>
              </div>
            </div>
            {drift.halted && (
              <p className="text-xs font-bold text-rose-300 bg-rose-950/60 p-2.5 rounded-lg">
                ⚠ دخول Testnet موقوف تلقائياً: {drift.haltReason ?? 'فجوة مطابقة أو تعذّر أمر الوقف'}
              </p>
            )}
            {drift.recent.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs whitespace-nowrap font-mono">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2 pl-3">الوقت</th>
                      <th className="py-2 pl-3">الرمز</th>
                      <th className="py-2 pl-3">الاتجاه</th>
                      <th className="py-2 pl-3">سعر الورقي</th>
                      <th className="py-2 pl-3">سعر Testnet</th>
                      <th className="py-2 pl-3">الانزلاق (bps)</th>
                      <th className="py-2 pl-3">الفجوة (USDT)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drift.recent.slice(0, 10).map(r => (
                      <tr key={r.clientOrderId} className="border-t border-slate-800">
                        <td className="py-1.5 pl-3 text-slate-400" dir="ltr">{utc(r.recordedAt)}</td>
                        <td className="py-1.5 pl-3">{r.symbol}</td>
                        <td className="py-1.5 pl-3">{r.side}</td>
                        <td className="py-1.5 pl-3" dir="ltr">{r.paperPrice}</td>
                        <td className="py-1.5 pl-3" dir="ltr">{r.testnetPrice}</td>
                        <td className={`py-1.5 pl-3 ${r.slippageBps > 20 ? 'text-rose-300' : 'text-emerald-300'}`} dir="ltr">
                          {r.slippageBps.toFixed(2)}
                        </td>
                        <td className="py-1.5 pl-3" dir="ltr">{r.driftUsdt.toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {reconcile && (
          <div className="text-xs text-slate-300 border-t border-slate-800 pt-2">
            آخر مطابقة: <bdi dir="ltr">{utc(reconcile.checkedAt)} UTC</bdi> • أقصى فرق{' '}
            <bdi dir="ltr">{reconcile.maxDriftPct}%</bdi> • أوامر معلّقة <bdi dir="ltr">{reconcile.pendingOrders}</bdi> •
            فروقات مرصودة <bdi dir="ltr">{reconcile.discrepancies.length}</bdi>
          </div>
        )}
      </div>
    </section>
  );
}
