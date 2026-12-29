import { elapsedTrialDays, exportTrial } from './trialExport';
import React from 'react';
import { TRIAL_ENGINES, PAPER_BUDGET, rejectionLabels, type PaperSnapshot, type PaperPosition, type PaperAsset } from '../../../shared/paperAccount';

const regimes = { TRENDING_BULL:'صاعد', TRENDING_BEAR:'هابط', HIGH_VOL_CRASH:'تقلب حاد', RANGING_CHOP:'عرضي أو انتقالي' };
const strategies = { trend:'تتبّع الاتجاه', reversion:'ارتداد', breakout:'اختراق', cash:'انتظار نقدًا' };
const signals = { BUY:'دخول', WAIT:'انتظار', HOLD:'احتفاظ', EXIT:'خروج' };
const engines = {fixed:'الاختراق الثابت', adaptive:'المتكيّف الأول', v2:'المتكيّف الثاني',v3:'المتكيّف الثالث',v4:'المتكيّف الرابع',v5:'المتكيّف الخامس',v6:'المتكيّف السادس',v7:'المتكيّف السابع',trend:'V6 مع قاعدة الاتجاه',v8:'المتكيّف الثامن',v9:'المتكيّف التاسع',fixedFloor:'V9 بحماية الثلث'};
const routeNames = {v1:'V1 مع حدود المخاطرة',v3:'V3',defense:'دفاع • وقف الشراء'};
const utc = (at: number) => new Date(at).toISOString().slice(0,16).replace('T',' ');

function timedSignal(position:PaperPosition|undefined, signal:PaperAsset['signal'], allocation:PaperAsset['allocation']) {
  if (position?.plan) return 'مركز مفتوح بخطة '+strategies[position.plan];
  if (signal==='EXIT') return 'خروج';
  if (allocation?.rejection) return rejectionLabels[allocation.rejection];
  const timing=allocation?.timing;
  if (timing?.status==='cancelled') return 'أُلغي الانتظار';
  if (timing?.status==='expired') return 'انتهت الفرصة';
  if (timing?.status==='waiting') {
    if (timing.reason==='breakout') return 'بانتظار ثبات السعر فوق مستوى الاختراق';
    if (timing.reason==='missing') return 'بانتظار بيانات الأربع ساعات';
    if (timing.reason==='distance') return 'السعر خارج نطاق الدخول';
    return 'بانتظار شمعة صاعدة لأربع ساعات';
  }
  return signal==='BUY' ? 'إشارة دون تنفيذ' : signal ? signals[signal] : 'بيانات ناقصة';
}

export function TrialPanel({ state, stale }: {state:PaperSnapshot; stale:boolean}) {
  const trial = state.comparison;
  const route=trial?.dailyRoute;
  const elapsed=trial && elapsedTrialDays(trial.marks,trial.startedAt,state.timestamp);
  const last=elapsed?.last;
  return <section className="space-y-4 rounded-2xl border border-emerald-900/70 bg-slate-950/60 p-4 sm:p-5">
    <div className="flex gap-3 justify-between flex-wrap items-center">
      <h3 className="font-bold text-base">المقارنة الورقية الموازية</h3>
      <a className="text-xs underline text-emerald-300 font-bold" href="/hub">مركز القيادة المبسّط</a>
      <a className="text-xs underline text-emerald-200 font-bold" href="/v12" target="_blank" rel="noopener noreferrer">نتائج V12 الهجين</a>
      <a className="text-xs underline text-indigo-200 font-bold" href="/v11" target="_blank" rel="noopener noreferrer">نتائج V11 All-Weather</a>
      <a className="text-xs underline text-emerald-300 font-bold" href="/v10" target="_blank" rel="noopener noreferrer">نتائج V10 + Holdout 7</a>
      <a className="text-xs underline text-cyan-300" href="/v9" target="_blank" rel="noopener noreferrer">نتائج الإصدار التاسع</a>
      <a className="text-xs underline text-fuchsia-300" href="/v8" target="_blank" rel="noopener noreferrer">نتائج الإصدار الثامن</a>
      <a className="text-xs underline text-orange-300" href="/v7" target="_blank" rel="noopener noreferrer">نتائج الإصدار السابع</a>
      <a className="text-xs underline text-lime-300" href="/v6" target="_blank" rel="noopener noreferrer">نتائج الإصدار السادس</a>
      <a className="text-xs underline text-teal-300" href="/v5" target="_blank" rel="noopener noreferrer">نتائج الإصدار الخامس</a>
      <a className="text-xs underline text-violet-300" href="/v4" target="_blank" rel="noopener noreferrer">نتائج الإصدار الرابع</a>
      <a className="text-xs underline text-cyan-300" href="/v3" target="_blank" rel="noopener noreferrer">نتائج الإصدار الثالث</a>
      <a className="text-xs underline text-emerald-300" href="/walk-forward" target="_blank" rel="noopener noreferrer">نتائج المقارنة الربعية</a>
    </div>
    <p className="text-xs leading-6 text-slate-300">
      تبدأ اثنتا عشرة محفظة افتراضية بمبلغ 10,000 USDT لكل منها عند أول رصد لهذا الإصدار. تتشارك الأسعار وإيقاف المشغّل وتنفصل أرصدتها وحدود خسائرها. تبقى المحفظة الأساسية على الاختراق الثابت.
    </p>
    {!trial ? <p className="text-slate-400 text-xs">تظهر المقارنة بعد تشغيل المحاكاة ووصول أول قراءة.</p> : <>
      <div className="text-xs text-slate-400 flex flex-wrap gap-3">
        <span>البداية <bdi dir="ltr">{utc(trial.startedAt)} UTC</bdi></span>
        <span>آخر رصد <bdi dir="ltr">{utc(trial.asOf)} UTC</bdi></span>
      </div>
      {trial.marks.length > 0 && <div className="flex items-center gap-3 flex-wrap text-xs">
        <button className="bg-slate-800 hover:bg-slate-700 px-3 py-2.5 rounded-lg" onClick={()=>exportTrial(trial.marks)}>تنزيل سجل المقارنة CSV</button>
        <span className="text-slate-400">آخر قراءة مكتملة لكل يوم UTC • {trial.marks.length} يومًا من الرصد، حتى 366 يومًا</span>
      </div>}
      {(trial.asOf!==state.lastPoll || stale) && <p role="alert" className="text-xs text-amber-300">تحديث غير مكتمل. بعض القيم أو الإشارات قديمة أو غير متاحة.</p>}
      <p className="text-xs text-slate-300 leading-6">لدى الإصدارات المتكيّفة من الثاني إلى التاسع {trial.trainingCount} صفقة من الإصدار الأول في السنة المنتهية قبل الربع الحالي. تُراجع كل خطة حسب حالة السوق. يخفّض الثاني الدخول أو يعلّقه عند ضعف السجل. يعدّل الثالث الوزن تدريجيًا ويحدّ مشترياته اليومية بنسبة 5% من قيمة محفظته. يضيف الرابع تأكيدًا أسبوعيًا وترتيب الزخم والبيع الجزئي والوقف المتحرك. يستخدم الخامس ميزانية لكل خطة وينتظر تأكيد الأربع ساعات ويكيّف الوقف مع الاتجاه.</p>
      <section className="rounded-xl bg-slate-900 p-4 grid sm:grid-cols-2 gap-4 text-xs leading-6">
        <div>
          <h4 className="font-bold text-sm text-lime-200">قرار السوق المشترك من V6 إلى V9</h4>
          {route ? <>
            <p className="font-semibold">{routeNames[route.route]} • <bdi>{route.day}</bdi></p>
            <p>صعود {route.rising} من {route.total} • هبوط أو تقلب حاد {route.stressed} من {route.total}</p>
            <p className="text-slate-400">أربع عملات تحت الضغط توقف الشراء. بخلاف ذلك نستخدم حجم V1 عند صعود خمس عملات فأكثر، وV3 في باقي الحالات. يتطلب الدخول تأكيد أربع ساعات. يشترط V7 ثبات الاختراق ويفحص زخم الاتجاه ويحدّ تكلفة الشراء لكل عملة عند 1.5% من المحفظة.</p>
            <p className="text-fuchsia-200">نقيس V6 مع قاعدة الاتجاه في حساب مستقل. يضيف V8 تدرّج حجم الشراء حسب اتساع الصعود وحماية ثلث الربح السعري عند بلوغ 15% في الاتجاه والاختراق. قد يقلّ سعر البيع عن حد الحماية عند حدوث فجوة.</p>
            <p className="text-cyan-200">يرتّب V9 الفرص ويراقب استمرار الاتجاه. يحدّ الطلب عند 3% من المحفظة، والمشتريات اليومية عند 5%، والتعرّض عند القرار عند 15%. تتبدّل حماية الربح بحسب قوة الاتجاه. نراقب أيضًا نسخة تحتفظ بحماية الثلث من V8. اختبارات الانزلاق متاحة في التقرير التاريخي فقط.</p>
          </> : <p>بانتظار اكتمال بيانات اليوم</p>}
        </div>
        <div>
          <h4 className="font-bold text-sm">المقارنة منذ بدء التشغيل الورقي</h4>
          {last ? <>
            <p>فرق رصيد V9 عند <bdi dir="ltr">{utc(last.at)} UTC</bdi></p>
            <p>عن V3 <bdi dir="ltr">{(last.v9-last.v3).toFixed(2)} USDT</bdi> • عن V6 <bdi dir="ltr">{(last.v9-last.v6).toFixed(2)} USDT</bdi></p>
            <p>عن V7 <bdi dir="ltr">{(last.v9-last.v7).toFixed(2)} USDT</bdi> • عن V8 <bdi dir="ltr">{(last.v9-last.v8).toFixed(2)} USDT</bdi></p>
            <p>عن V9 بحماية الثلث <bdi dir="ltr">{(last.v9-last.fixedFloor).toFixed(2)} USDT</bdi></p>
          </> : <p>تظهر الفروق بعد انتهاء أول يوم يلي يوم البدء مع توفر رصد مشترك.</p>}
          <p className="text-slate-400">آخر 365 يومًا بعد يوم البدء، دون اليوم الجاري. أيام مرصودة {elapsed?.days} • دون رصد {elapsed?.absent} • آخر رصد خلال الإيقاف {elapsed?.halted}</p>
        </div>
      </section>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {TRIAL_ENGINES.map(engine=>{
          const r = trial[engine];
          return <div key={engine} className="rounded-xl bg-slate-900 p-4 space-y-2">
            <div className="flex flex-wrap justify-between items-center gap-2">
              <strong className={engine==='v9'?'text-cyan-200':engine==='v8'?'text-fuchsia-200':engine==='v7'?'text-orange-200':engine==='v6'?'text-lime-200':engine==='v5'?'text-teal-300':engine==='v4'?'text-violet-300':engine==='v3'?'text-cyan-300':engine==='adaptive'?'text-emerald-300':engine==='v2'?'text-amber-300':'text-sky-300'}>{engines[engine]}</strong>
              <span className="font-mono" dir="ltr">{(100*(r.equity/PAPER_BUDGET-1)).toFixed(2)}%</span>
            </div>
            <div className="text-base font-mono text-right" dir="ltr">{r.equity.toFixed(2)} USDT</div>
            <p className="text-xs text-slate-300 leading-6">أقصى تراجع {r.maxDrawdownPct.toFixed(2)}% • تكاليف {r.costs.toFixed(2)} USDT<br/>
              مراكز مفتوحة {r.positions} • صفقات مغلقة {r.closed}</p>
            {r.locked && <p className="text-amber-300 text-xs">قفل الخسارة فعّال</p>}
          </div>;
        })}
      </div>
      {trial.planBudgets.length>0 && <section className="p-4 rounded-xl bg-slate-900 space-y-3">
        <h4 className="text-sm text-teal-200 font-bold">ميزانيات الإصدار الخامس عند قرار اليوم</h4>
        <p className="text-xs leading-6 text-slate-400">توزَّع حدود فتح المراكز على الخطط بحسب صفقات السنة السابقة للربع. تبقى المشتريات الجديدة خاضعة لسقف يومي قدره 5% من المحفظة. القيم بالـ USDT.</p>
        <div className="grid sm:grid-cols-3 gap-3">
          {trial.planBudgets.map(p=><div key={p.plan} className="space-y-1 text-xs">
            <div className="flex justify-between gap-2"><strong>{strategies[p.plan]}</strong><bdi dir="ltr">{(100*p.share).toFixed(1)}%</bdi></div>
            <div className="h-1.5 rounded bg-slate-700"><div className="h-full rounded bg-teal-300" style={{width:(100*p.share)+'%'}}/></div>
            <p className="text-slate-300">السقف <bdi>{p.limit.toFixed(2)}</bdi> • المستثمر قبل الدخول <bdi>{p.invested.toFixed(2)}</bdi></p>
            <p className="text-slate-400">{p.count} صفقات سابقة {p.scale<1 && '• خُفّض الحجم للالتزام بالسقف'}</p>
          </div>)}
        </div>
      </section>}
      {trial.decisions.some(d=>d.strength) && <div className="rounded-xl bg-slate-900 p-4 space-y-3">
        <h4 className="text-sm text-violet-200 font-bold">ترتيب الزخم اليومي • الإصدار الرابع</h4>
        <p className="text-xs text-slate-400 leading-6">متوسط عائدي 20 و60 يومًا. تمثل النسبة الأسبوعية فرق آخر إغلاق أسبوعي عن متوسط الأسابيع الثمانية السابقة. يغيّر الترتيب الحجم عند توفر إشارة يومية.</p>
        <div className="grid sm:grid-cols-2 gap-x-6">
          {trial.decisions.filter(d=>d.strength).sort((a,b)=>a.strength!.rank-b.strength!.rank).map(d=>
            <div key={d.symbol} className="text-xs flex gap-3 flex-wrap justify-between border-t border-slate-800 py-2">
              <strong><bdi dir="ltr">{d.strength!.rank} • {d.symbol}</bdi></strong>
              <span>الزخم <bdi dir="ltr">{(d.strength!.momentum*100).toFixed(2)}%</bdi></span>
              <span>الأسبوع <bdi dir="ltr">{(d.strength!.weeklyGap*100).toFixed(2)}%</bdi></span>
            </div>
          )}
        </div>
      </div>}
      <details>
        <summary className="text-sm font-semibold cursor-pointer">حالة السوق وسبب الاختيار لكل عملة</summary>
        <p className="text-xs leading-6 text-slate-400 mt-2">الاختيار يصف خطة الدخول الحالية. تتبع المراكز المفتوحة خططها الأصلية. تبقى الإشارات خاضعة لوقت الدخول وحالة التوقف وحدود الخسارة.</p>
        <div className="grid gap-2 mt-3 md:grid-cols-2">
          {trial.decisions.map(d=>{
            const r = d.selection, size = d.v2Allocation, third = d.v3Allocation, fourth = d.v4Allocation, held = d.v4Position, fifth = d.v5Position, timing = d.v5Allocation?.timing;
            const seventh = d.v7Allocation;
            const eighth = d.v8Allocation;
            const ninth = d.v9Allocation;
            const sixth=d.v6Position, waiting=d.v6Allocation?.timing;
            return <div key={d.symbol} className="rounded-xl border border-slate-800 p-3 text-xs leading-6">
              <div className="flex justify-between items-center gap-2">
                <strong className="text-sm">{d.symbol}</strong>
                {r && <span className="text-emerald-300">{regimes[r.regime]} • {strategies[r.strategy]}</span>}
              </div>
              {r ? <>
                <p>{r.reason}</p>
                <p className="text-slate-400">الثابت {d.fixedSignal && signals[d.fixedSignal]} • الأول {signals[r.signal]} {d.openPlan && ' • خطة المركز '+strategies[d.openPlan]}</p>
                <p className="text-amber-200">الثاني • {d.v2Position ? 'مركز مفتوح بخطة '+strategies[d.v2Position] : size?.rejection ? rejectionLabels[size.rejection] : d.v2Signal && signals[d.v2Signal]}</p>
                {size && <p className="text-slate-300">الحجم المقترح {(100*size.fraction).toFixed(2)}% من الحصة • {size.count} صفقات مماثلة
                  {size.mean!=null && <> • متوسط الصافي <bdi dir="ltr">{(size.mean*100).toFixed(2)}%</bdi></>}
                  {size.volumeRatio!=null && <> • حجم التداول <bdi dir="ltr">{size.volumeRatio.toFixed(2)}×</bdi></>}
                  {size.correlated && ' • تخفيض بسبب الارتباط'}
                </p>}
                <p className="text-cyan-200">الثالث • {d.v3Position ? 'مركز مفتوح بخطة '+strategies[d.v3Position] : third?.rejection ? rejectionLabels[third.rejection] : d.v3Signal && signals[d.v3Signal]}</p>
                {third?.quality != null && <p className="text-slate-300">
                  الوزن <bdi dir="ltr">{(third.quality*100).toFixed(1)}%</bdi> • الحجم المقترح <bdi dir="ltr">{(third.fraction*100).toFixed(2)}%</bdi> من الحصة • {third.count} صفقات مماثلة
                  {third.adjustedMean!=null && <> • متوسط معدّل <bdi dir="ltr">{(third.adjustedMean*100).toFixed(2)}%</bdi></>}
                  {third.correlated && ' • تخفيض للارتباط'}
                  {(third.budgetScale??1)<1 && ' • تخفيض للسقف اليومي'}
                </p>}
                <p className="text-slate-400">قوة الاتجاه ADX {r.adx} • رتبة التقلّب ATR {r.atrRank}%</p>
              </> : <span className="text-amber-200">لا تتوفر بيانات كافية للتصنيف</span>}
              <p className="text-violet-200">الرابع • {held?.plan ? 'مركز مفتوح بخطة '+strategies[held.plan] : d.v4Signal==='EXIT' ? 'خروج' : fourth?.rejection ? rejectionLabels[fourth.rejection] : d.v4Signal ? signals[d.v4Signal] : 'بيانات ناقصة'}</p>
              {held && <p>المتبقي <bdi>{held.quantity.toPrecision(6)}</bdi> • {held.partial?'بِيع الثلث':'لم يُبع الثلث'} • الوقف المتحرك {held.trailingStop ? <bdi>{held.trailingStop.toPrecision(6)} USDT</bdi> : 'غير مفعّل'}</p>}
              {fourth?.quality != null && <p>الحجم المقترح <bdi dir="ltr">{(100*fourth.fraction).toFixed(2)}%</bdi> من الحصة
                {d.strength && <> • معامل الأسبوع <bdi>{d.strength.weeklyFactor}</bdi> • معامل الزخم <bdi>{d.strength.momentumFactor}</bdi></>}
              </p>}
              <p className="text-teal-200">الخامس • {timedSignal(fifth,d.v5Signal,d.v5Allocation)}</p>
              {fifth && <p>الدخول <bdi>{fifth.entry.toPrecision(6)}</bdi> • الوقف المتحرك {fifth.trailingStop ? <bdi>{fifth.trailingStop.toPrecision(6)} USDT</bdi> : 'غير مفعّل'}</p>}
              {timing?.status==='waiting' && <p>إغلاق المرجع <bdi>{timing.reference.toPrecision(6)} USDT</bdi> • لا تنتقل الفرصة إلى الغد</p>}
              <p className="text-lime-200">السادس • {timedSignal(sixth,d.v6Signal,d.v6Allocation)}</p>
              {sixth?.entryRoute && <p>مسار الدخول {routeNames[sixth.entryRoute.route]} • <bdi>{sixth.entry.toPrecision(6)} USDT</bdi></p>}
              {waiting?.status==='waiting' && <p>حجم الطلب <bdi dir="ltr">{(100*d.v6Allocation!.fraction).toFixed(2)}%</bdi> من الحصة • إغلاق المرجع <bdi>{waiting.reference.toPrecision(6)} USDT</bdi></p>}
              <p className="text-orange-200">السابع • {timedSignal(d.v7Position,d.v7Signal,seventh)}</p>
              {d.v7Position && <p>الدخول <bdi>{d.v7Position.entry.toPrecision(6)} USDT</bdi> • التكلفة <bdi>{d.v7Position.cost.toFixed(2)} USDT</bdi></p>}
              {seventh?.breakoutLevel!=null && <p>مستوى الاختراق <bdi>{seventh.breakoutLevel.toPrecision(6)} USDT</bdi></p>}
              {seventh?.edge && <p className="text-slate-300">عينة {seventh.count} • متوسط معدّل <bdi dir="ltr">{(100*seventh.edge.expected).toFixed(2)}%</bdi> • مخاطر الهبوط <bdi dir="ltr">{(100*seventh.edge.downside).toFixed(2)}%</bdi>
                <br/>معامل الحجم قبل الحدود <bdi>{seventh.edge.factor.toFixed(3)}</bdi> • الطلب <bdi dir="ltr">{(100*seventh.fraction).toFixed(2)}%</bdi> من حصة العملة
                {seventh.capScale!=null && ' • خُفّض لحد التركز'}</p>}
              <p className="text-sky-200">V6 مع الاتجاه • {timedSignal(d.trendPosition,d.trendSignal,d.trendAllocation)}</p>
              <p className="text-fuchsia-200">الثامن • {timedSignal(d.v8Position,d.v8Signal,eighth)}</p>
              {eighth?.nominalWeight!=null && <p>وزن الحجم الاسمي <bdi>{(100*eighth.nominalWeight).toFixed(1)}%</bdi> • معامل الحجم <bdi>{eighth.quality?.toFixed(3)}</bdi></p>}
              {d.v8Position && <p>دخول V8 <bdi>{d.v8Position.entry.toPrecision(6)}</bdi> • التكلفة <bdi>{d.v8Position.cost.toFixed(2)} USDT</bdi></p>}
              {d.v8Position?.trailingStop!=null && <p>حد حماية الربح <bdi>{d.v8Position.trailingStop.toPrecision(6)} USDT</bdi></p>}
              <p className="text-cyan-200">التاسع • {timedSignal(d.v9Position,d.v9Signal,ninth)}</p>
              {ninth?.priority!=null && <p>درجة الفرصة <bdi dir="ltr">{ninth.priority.toFixed(3)}</bdi> • معامل الترتيب <bdi>{ninth.rankWeight?.toFixed(2)}</bdi>
                <br/>الطلب النهائي <bdi dir="ltr">{(ninth.fraction*100).toFixed(2)}%</bdi> من حصة العملة
                {ninth.sizeLimited && ' • حد الشراء'}{ninth.liquidityLimited && ' • حد السيولة'}</p>}
              {d.v9Position && <p>دخول V9 <bdi>{d.v9Position.entry.toPrecision(6)}</bdi> • التكلفة <bdi>{d.v9Position.cost.toFixed(2)} USDT</bdi></p>}
              {d.v9Position?.trailingStop!=null && <p>حد الحماية المتكيّف <bdi>{d.v9Position.trailingStop.toPrecision(6)} USDT</bdi></p>}
              <p className="text-sky-200">V9 بحماية الثلث • {timedSignal(d.fixedFloorPosition,d.fixedFloorSignal,d.fixedFloorAllocation)}</p>
              {d.fixedFloorPosition?.trailingStop!=null && <p>حد الثلث <bdi>{d.fixedFloorPosition.trailingStop.toPrecision(6)} USDT</bdi></p>}
            </div>;
          })}
        </div>
      </details>
      <details>
        <summary className="cursor-pointer font-semibold">آخر أحداث المقارنة</summary>
        {!trial.recent.length && <p className="text-xs mt-3 text-slate-400">لا توجد أحداث بعد.</p>}
        {trial.recent.map((e,i)=><div key={i} className="text-xs py-2 border-b border-slate-800 flex flex-wrap gap-2">
          <bdi dir="ltr">{utc(e.at)} UTC</bdi><strong>{engines[e.engine]} {e.symbol}</strong>
          <span>{e.action === 'BUY' ? 'شراء' : e.action === 'SELL' ? 'بيع' : e.action === 'PARTIAL' ? 'بيع جزئي' : e.action === 'SKIP' ? 'تجاوز' : ''} {e.plan && strategies[e.plan]}</span>
          {(e.engine==='v8' || e.engine==='v9') && e.price!=null && e.allocation?.timing && <span>فرق الشراء عن إغلاق الإشارة <bdi dir="ltr">{(100*(e.price/e.allocation.timing.reference-1)).toFixed(2)}%</bdi></span>}
          <span>{e.message}</span>{e.tradePnl!=null && e.tradePnl!==e.pnl && <span>إجمالي الصفقة <bdi dir="ltr">{e.tradePnl.toFixed(2)} USDT</bdi> • آخر تنفيذ</span>}{e.pnl!=null && <bdi dir="ltr">{e.pnl.toFixed(2)} USDT</bdi>}
        </div>)}
      </details>
    </>}
  </section>;
}
