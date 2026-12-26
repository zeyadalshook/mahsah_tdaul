import { TrialPanel } from './TrialPanel';
import { V10LivePanel } from './V10LivePanel';
import { PaperHistory } from './PaperHistory';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ArrowLeft, CirclePause, KeyRound, Play, RefreshCw, ShieldCheck } from 'lucide-react';
import { PAPER_BUDGET, PAPER_DAY_MS, PAPER_ENTRY_MS, PAPER_MAX_AGE_MS, type PaperSnapshot } from '../../../shared/paperAccount';

const signalLabels = { BUY: 'اختراق', EXIT: 'خروج', HOLD: 'احتفاظ', WAIT: 'انتظار' };
const eventLabels = { BUY: 'شراء', SELL: 'بيع', PARTIAL: 'بيع جزئي', CONTROL: 'تحكّم', RISK: 'مخاطر', FEED: 'بيانات', SKIP: 'تجاوز' };
const button = 'inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-bold transition disabled:opacity-50 cursor-pointer';
const money = (v: number) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const price = (v: number | null) => v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 8 });
const time = (ms: number | null) => ms ? new Date(ms).toISOString().slice(0,19).replace('T', ' ') : '—';
const pct = (v: number, base: number) => ((v / base - 1) * 100).toFixed(2) + '%';
type Action = 'state' | 'heartbeat' | 'resume' | 'kill-switch';

export function PaperMonitor() {
  const token = useRef('');
  const pending = useRef<AbortController | null>(null);
  const [state, setState] = useState<PaperSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const connected = state !== null;
  const disconnect = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    token.current = '';
    setState(null);
    setError('');
    setBusy(false);
  }, []);

  const request = useCallback(async (action: Action) => {
    if (pending.current || !token.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      const response = await fetch('/api/execution/' + action, {
        method: action === 'state' ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + token.current },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]),
        redirect: 'error', cache: 'no-store',
      });
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 503) {
        disconnect();
        setError(response.status === 401 ? 'رمز المشغّل غير صحيح.' : 'المحرك غير مهيأ. اضبط PAPER_OPERATOR_TOKEN على الخادم وأعد تشغيله.');
        return;
      }
      if (!response.ok) throw Error();
      const next: PaperSnapshot = await response.json();
      if (controller.signal.aborted) return;
      if (!Array.isArray(next.assets) || !Array.isArray(next.events)) throw Error();
      setState(next);
      setError('');
    } catch {
      if (!controller.signal.aborted) {
        setError('تعذّر تأكيد حالة الخادم. قد تكون البيانات قديمة. حدّث الحالة قبل إعادة أي أمر.');
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, [disconnect]);

  useEffect(() => {
    if (!connected) return;
    const timer = setInterval(() => void request('state'), 15_000);
    return () => clearInterval(timer);
  }, [connected, request]);
  useEffect(() => () => { pending.current?.abort(); token.current = ''; }, []);

  const alert = error && <p role="alert" className="rounded-lg bg-rose-950 p-3 text-rose-200 text-sm">{error}</p>;
  if (!state) return (
    <section dir="rtl" className="mx-auto my-5 max-w-xl rounded-2xl border border-emerald-900/60 bg-slate-950 p-5 sm:p-8 space-y-5">
      <div className="flex items-center gap-2 text-xs font-bold text-emerald-300"><ShieldCheck size={19} /> محاكاة تداول فوري من دون أموال حقيقية</div>
      <h2 className="text-2xl font-bold">محفظة التداول الورقي</h2>
      <p className="text-sm leading-7 text-slate-300">يتابع الخادم سبع عملات حتى بعد إغلاق الصفحة. راقب قرارات الدخول والخروج، وقارن أداء المحفظة بالاحتفاظ بالعملات.</p>
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem('operator') as HTMLInputElement;
        token.current = input.value.trim();
        input.value = '';
        void request('state');
      }}>
        <label className="block text-sm font-semibold" htmlFor="paper-operator">رمز مشغّل المحاكاة</label>
        <input id="paper-operator" type="password" name="operator" dir="ltr" required autoComplete="off" pattern="[A-Za-z0-9_\-]{32,128}"
          className="w-full rounded-lg bg-slate-900 p-3 border border-slate-700 focus:border-emerald-400" />
        <p className="text-xs text-slate-400 leading-6">استخدم رمز الخادم المخصص للمحاكاة فقط. لا تُدخل مفتاح البورصة. لا يحفظ التطبيق الرمز بعد إغلاق اللوحة.</p>
        <button disabled={busy} className={button+' w-full bg-emerald-400 text-slate-950 hover:bg-emerald-300'}><KeyRound size={16}/>فتح المحفظة</button>
      </form>
      {alert}
      <details className="text-xs text-slate-400 leading-6">
        <summary className="cursor-pointer text-slate-300">إعداد المشغّل لأول مرة</summary>
        أنشئ رمزًا مستقلًا بواسطة <code dir="ltr">openssl rand -hex 32</code> وضعه في <code>PAPER_OPERATOR_TOKEN</code> بملف <code>.env</code> على الخادم ثم أعد تشغيله. افتح الصفحة عبر اتصال محلي أو HTTPS.
      </details>
    </section>
  );

  const s = state;
  const off = s.systemState === 'OFF';
  const running = s.systemState === 'PAPER';
  const stale = !s.lastComplete || s.timestamp - s.lastComplete > PAPER_MAX_AGE_MS || !!s.unavailable.length;
  const outside = s.timestamp % PAPER_DAY_MS >= PAPER_ENTRY_MS;
  const held = s.assets.filter(a => a.position).length;
  const message = off ? 'ابدأ المحاكاة لتشغيل المتابعة على الخادم.'
    : s.haltReason ?? (stale ? 'الأسعار غير مكتملة. عُلّق الدخول حتى وصول بيانات حديثة.'
    : s.weeklyLock || s.dailyLock ? 'عُلّق الدخول بسبب حد الخسارة.'
    : outside ? 'انتهت نافذة الدخول لليوم. تستمر متابعة المخارج.' :
      s.decisionDay === time(s.timestamp).slice(0,10) ? 'اكتمل فحص الدخول اليومي.' : 'بانتظار فحص الدخول اليومي.');
  const stats = [
    ['قيمة المحفظة', money(s.equity), pct(s.equity,PAPER_BUDGET) + ' منذ البداية'],
    ['الرصيد النقدي', money(s.cash), held + ' مراكز مفتوحة'],
    ['الربح المحقق', money(s.realized), s.closed + ' صفقات مغلقة'],
    ['أقصى تراجع', s.maxDrawdownPct.toFixed(2)+'%', 'التكاليف ' + money(s.costs)],
  ];
  return (
    <section dir="rtl" className="space-y-5 text-sm text-slate-200">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-emerald-300 flex gap-2 items-center"><Activity size={16}/> محاكاة على الخادم • USDT</div>
          <h2 className="text-xl sm:text-2xl font-bold mt-2">محفظة اختراق النطاق</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} onClick={() => request('state')} aria-label="تحديث المحفظة" className={button+' bg-slate-800'}><RefreshCw size={16} className={busy?'animate-spin':''}/></button>
          <button onClick={disconnect} className={button+' bg-slate-800'}>خروج من اللوحة<ArrowLeft size={15}/></button>
        </div>
      </header>
      {alert}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-700 bg-slate-950/80 p-4">
        <div className="space-y-1.5">
          <strong className={running && !stale && !s.dailyLock && !s.weeklyLock ? 'text-emerald-300' : 'text-amber-300'}>
            {off ? 'لم تبدأ المحاكاة' : running ? 'المحاكاة تعمل' : 'الدخول متوقف'}
          </strong>
          <p role="status">{message}</p>
          {!off && <p className="text-xs text-slate-400">تستمر مراقبة المخارج أثناء إيقاف الدخول. تسجيل الخروج لا يوقف المحرك.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {running ? <>
            <button disabled={busy} className={button+' bg-rose-600 text-white'} onClick={() => request('kill-switch')}><CirclePause size={16}/>إيقاف الدخول</button>
            <button disabled={busy || !!error} className={button+' bg-slate-800'} onClick={() => request('heartbeat')}>تجديد التأكيد 24 ساعة</button>
          </> : <button disabled={busy || !!error} className={button+' bg-emerald-400 text-slate-950'} onClick={() => request('resume')}>
            <Play size={16}/>{off?'بدء التداول الورقي':'استئناف المحاكاة'}</button>}
        </div>
      </div>
      {!off && stale && <p className="text-amber-300" role="alert">القيم تقديرية بآخر أسعار معروفة. قد يتأخر وقف الخسارة عند فقدان السعر. <bdi>{s.unavailable.join(', ')}</bdi></p>}
      <div className="grid grid-cols-2 gap-2 sm:gap-4 lg:grid-cols-4">
        {stats.map(([label, value, note]) => <div key={label} className="rounded-xl border border-slate-800 bg-slate-950 p-3 sm:p-4">
          <span className="text-slate-400">{label}</span>
          <div className="my-2 text-lg sm:text-2xl font-mono text-white text-right" dir="ltr">{value}</div>
          <span className="text-xs text-slate-400">{note}</span>
        </div>)}
      </div>
      <div className="grid sm:grid-cols-2 gap-3 text-xs leading-6 text-slate-300">
        <div className="border-r-2 border-emerald-500 pr-3">
          <div>تغيّر اليوم <bdi dir="ltr">{pct(s.equity,s.dayBase)}</bdi> {s.dailyLock && '• قفل يومي'}　 تغيّر الأسبوع <bdi dir="ltr">{pct(s.equity,s.weekBase)}</bdi> {s.weeklyLock && '• قفل أسبوعي'}</div>
          <div>عائد الاحتفاظ بنسبة أولية 20% <bdi dir="ltr">{s.referenceEquity === null?'—':pct(s.referenceEquity,PAPER_BUDGET)}</bdi></div>
        </div>
        <div className="border-r-2 border-slate-600 pr-3">
          <div>آخر بيانات مكتملة <bdi dir="ltr">{time(s.lastComplete)} UTC</bdi></div>
          <div>انتهاء تأكيد المشغّل <bdi dir="ltr">{running && s.lastHeartbeatTime ? time(s.lastHeartbeatTime + PAPER_DAY_MS)+' UTC' : '—'}</bdi></div>
        </div>
      </div>
      <PaperHistory rows={s.history} />
      <V10LivePanel state={s} stale={stale} getToken={() => token.current} />
      <TrialPanel state={s} stale={stale} />
      <details className="text-xs text-slate-300 leading-6 rounded-lg bg-slate-800/60 p-3" open={off}>
        <summary className="cursor-pointer font-bold">قواعد المحاكاة وحدود الخسارة</summary>
        <p>يبدأ الحساب بـ 10,000 USDT افتراضية موزعة بالتساوي. يستخدم كل دخول 20% من حصة العملة مع تكلفة 0.15% لكل جهة. يُفحص اختراق أعلى سعر في 20 يومًا مرة واحدة بين 00:00 و00:15 UTC، بسعر حديث بعد إغلاق اليوم.</p>
        <p>الخروج عند إغلاق تحت أدنى 10 أيام أو رصد خسارة 5% من سعر الدخول. تُفحص الأسعار كل دقيقة وقد تتجاوز الخسارة 5%. يُعلّق الدخول عند خسارة يومية 2% أو أسبوعية 5%، أو بعد 24 ساعة بلا تأكيد من المشغّل.</p>
      </details>
      <div className="overflow-x-auto rounded-xl border border-slate-800">
        <table className="w-full text-right whitespace-nowrap text-xs tabular-nums">
          <caption className="p-3 text-right font-bold text-sm">الأسعار والمراكز • إشارة الاختراق لا تعني تنفيذ صفقة</caption>
          <thead className="bg-slate-800 text-slate-300"><tr>{['العملة','آخر سعر','الإشارة','الكمية','سعر الدخول','الربح غير المحقق'].map(h => <th key={h} className="p-3">{h}</th>)}</tr></thead>
          <tbody>{s.assets.map(a => <tr key={a.symbol} className="border-t border-slate-800">
            <th className="p-3">{a.symbol}</th>
            <td className="p-3">{price(a.price)} {s.unavailable.includes(a.symbol) && '⚠'}</td>
            <td className="p-3">{a.signal ? signalLabels[a.signal] : '—'}</td>
            <td className="p-3">{price(a.position?.quantity ?? null)}</td>
            <td className="p-3">{price(a.position?.entry ?? null)}</td>
            <td className="p-3"><bdi dir="ltr">{a.position && a.price ? money(a.position.quantity*a.price - a.position.cost) : '—'}</bdi></td>
          </tr>)}</tbody>
        </table>
      </div>
      <div>
        <h3 className="font-bold">سجل المحفظة • آخر 50 حدثًا بتوقيت UTC</h3>
        {!s.events.length && <p className="text-slate-400 mt-2">لم تُسجّل أحداث بعد.</p>}
        {s.events.map((e,i) => <div key={i} className="flex flex-wrap gap-x-3 gap-y-1 py-3 border-b border-slate-800 text-xs">
          <time dir="ltr" className="text-slate-400">{time(e.at)}</time>
          <strong className="text-emerald-300">{eventLabels[e.action]} {e.symbol}</strong>
          <span>{e.message}</span>
          {e.price != null && <bdi dir="ltr">{price(e.quantity ?? null)} × {price(e.price)}</bdi>}
          {e.pnl != null && <span>الصافي <bdi dir="ltr">{money(e.pnl)} USDT</bdi></span>}
        </div>)}
      </div>
    </section>
  );
}
