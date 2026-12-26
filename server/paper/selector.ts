import { PAPER_DAY_MS, type EntryPlan, type PaperPosition, type Selection } from '../../shared/paperAccount';
import { detectMarketRegime } from '../../shared/regimeDetector';
import { wantsPosition, type Bar } from '../../shared/spotReplay';

// Prior close below its own 20-day lower band, followed by a close back inside.
// Each endpoint has a different trailing window; neither sees the next open.
function band(bars: Bar[]) {
  const mean = bars.reduce((s, b) => s + b.close, 0) / bars.length;
  const variance = bars.reduce((s, b) => s + (b.close - mean) ** 2, 0) / bars.length;
  return { mean, lower: mean - 2 * Math.sqrt(variance) };
}

// A replay shares immutable day histories across accounts and intraday
// observations. Never cache mutable feeds or a position-dependent decision.
const regimes = new WeakMap<Bar[], ReturnType<typeof detectMarketRegime>>();

// Input is the same validated 100 closed UTC candles used by the fixed strategy.
// A plan stays attached to its position, even when today's entry policy changes.
export function selectStrategy(bars: Bar[], position: PaperPosition | null, now: number): Selection {
  const midnight = now - now % PAPER_DAY_MS;
  if (bars.length !== 100 || bars.some((b, i) => b.time * 1000 !== midnight - (100-i)*PAPER_DAY_MS ||
      ![b.open,b.close,b.high,b.low].every(n => Number.isFinite(n) && n > 0) ||
      b.low > Math.min(b.open,b.close) || b.high < Math.max(b.open,b.close))) {
    throw Error('Expected 100 consecutive closed UTC bars');
  }
  let r = regimes.get(bars);
  if (!r) {
    r = detectMarketRegime(bars, { timeframe: '1d' });
    if (Object.isFrozen(bars) && bars.every(b=>Object.isFrozen(b))) regimes.set(bars,r);
  }
  const close = bars.at(-1)!.close;
  const breakout = wantsPosition(bars, 'limited', false);
  let strategy: EntryPlan | 'cash';
  let enter = false;
  let reason: string;

  if (r.regime === 'TRENDING_BEAR') {
    strategy = 'cash';
    reason = 'اتجاه هابط، لا شراء جديد';
  } else if (r.regime === 'HIGH_VOL_CRASH') {
    strategy = 'cash';
    reason = 'تقلب حاد، تعليق الدخول';
  } else if (r.regime === 'TRENDING_BULL') {
    strategy = 'trend';
    enter = close > r.ema20 && r.plusDi14 > r.minusDi14;
    reason = enter ? 'إغلاق فوق متوسط 20 مع تأكيد الاتجاه' : 'انتظار تأكيد الزخم الصاعد';
  } else if (r.adx14 < 20 && !breakout) {
    strategy = 'reversion';
    const prior = band(bars.slice(-21,-1));
    const current = band(bars.slice(-20));
    enter = bars.at(-2)!.close < prior.lower && close >= current.lower && close < current.mean;
    reason = enter ? 'عودة داخل النطاق بعد كسر الحد السفلي' : 'انتظار ارتداد داخل النطاق';
  } else {
    strategy = 'breakout';
    enter = breakout;
    reason = enter ? 'اختراق أعلى سعر لعشرين يومًا' : 'اتجاه غير محسوم، انتظار الاختراق';
  }

  let signal: Selection['signal'] = enter ? 'BUY' : 'WAIT';
  if (position) {
    const plan = position.plan ?? 'breakout';
    const exit = r.regime === 'TRENDING_BEAR' ? 'تأكد الاتجاه الهابط'
      : r.regime === 'HIGH_VOL_CRASH' && r.minusDi14 > r.plusDi14 ? 'تقلب حاد مع ضغط بيعي'
      : plan === 'reversion' && close >= band(bars.slice(-20)).mean ? 'عودة إلى المتوسط'
      : plan === 'reversion' && now - position.openedAt >= 10*PAPER_DAY_MS ? 'انتهاء مهلة الارتداد'
      : plan === 'trend' && close < r.ema50 ? 'كسر متوسط 50'
      : plan !== 'reversion' && !wantsPosition(bars, 'limited', true) ? 'كسر أدنى سعر لعشرة أيام'
      : null;
    reason = exit ?? 'الاحتفاظ وفق خطة الدخول';
    signal = exit ? 'EXIT' : 'HOLD';
  }
  return { regime: r.regime, strategy, adx: r.adx14, atrRank: r.atrPercentile90d, atrPct: r.atrPct, signal, reason };
}
