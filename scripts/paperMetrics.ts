import { PAPER_BUDGET, PAPER_DAY_MS, type EntryPlan, type PaperEvent, type PaperSymbol } from '../shared/paperAccount';
import { initialAccount, observe, totals, type Policy } from '../server/paper/portfolio';
import type { Market } from '../server/paper/market';

const round = (n: number) => Number(n.toFixed(2));
const change = (value: number, prior: number) => round(100 * (value / prior - 1));
const mean = (x: number[]) => x.reduce((s,v) => s + v, 0) / x.length;
const empty = () => ({ closed: 0, pnl: 0 });

export function tracker(symbols: readonly PaperSymbol[], policy: Policy, onEvent?: (e:PaperEvent)=>void,
                        onMark?: (equity:number, cash:number, dailyClose:boolean)=>void) {
  const account = initialAccount(symbols);
  account.systemState = 'PAPER';
  const returns: number[] = [];
  const months: number[] = [PAPER_BUDGET];
  const annual: Record<string, number> = {};
  const plans: Record<EntryPlan, ReturnType<typeof empty>> = {
    trend: empty(), breakout: empty(), reversion: empty(),
  };
  let prev = PAPER_BUDGET, priorYear = PAPER_BUDGET, wins = 0, locks = 0, invested = 0;
  function log(e: PaperEvent) {
    onEvent?.(e);
    if (e.action === 'RISK') locks++;
    if (e.action !== 'SELL') return;
    const tradePnl = e.tradePnl ?? e.pnl!;
    if (tradePnl > 0) wins++;
    const stats = plans[e.plan ?? 'breakout'];
    stats.closed++;
    stats.pnl += tradePnl;
  }
  return {
    tick(open: Market, close: Market, start: number, intermediate: Market[] = []) {
      for (const m of [open,...intermediate,close]) {
        observe(account, m, m[symbols[0]]!.at, log, policy);
        if (account.unavailable.length) throw Error('Incomplete history');
        if (onMark) {
          const mark = totals(account,policy.cost);
          onMark(mark.equity,mark.cash,m===close);
        }
      }
      const {equity, cash} = totals(account, policy.cost);
      returns.push(equity / prev - 1);
      invested += 1 - cash / equity;
      prev = equity;
      const next = new Date(start + PAPER_DAY_MS);
      if (next.getUTCDate() === 1) {
        months.push(round(equity));
        if (next.getUTCMonth() === 0) {
          annual[next.getUTCFullYear()-1] = change(equity,priorYear);
          priorYear = equity;
        }
      }
    },
    route: () => account.dailyRoute,
    timingSummary: () => {
      const allocations = account.assets.filter(a=>a.allocation?.day===account.day).map(a=>a.allocation!);
      return {
        weakBreakout: allocations.filter(a=>a.rejection==='weakBreakout').length,
        trendFiltered: allocations.filter(a=>a.rejection==='trendFollowThrough').length,
        weakTrend: allocations.filter(a=>a.rejection==='weakTrend').length,
        expired: allocations.filter(a=>a.timing?.status==='expired').length,
        cancelled: allocations.filter(a=>a.timing?.status==='cancelled').length,
        limited: allocations.filter(a=>a.planScale!=null && a.planScale<1).length,
      };
    },
    regimes: () => account.assets.map(a => a.selection!.regime),
    equity: () => prev,
    report() {
      const avg = mean(returns);
      const sd = Math.sqrt(returns.reduce((s,r) => s+(r-avg)**2,0)/(returns.length-1));
      for (const stats of Object.values(plans)) stats.pnl = round(stats.pnl);
      return {
        total: change(prev, PAPER_BUDGET), maxDrawdown: round(account.maxDrawdownPct),
        sharpe: sd > 0 ? round(avg / sd * Math.sqrt(365.25)) : 0,
        closed: account.closed, open: account.assets.filter(a=>a.position).length,
        winPct: account.closed ? round(100*wins/account.closed) : 0,
        costs: round(account.costs), exposure: round(100*invested/returns.length), locks,
        annual, plans, months,
      };
    },
  };
}

// Post-hoc diagnostic only. A passive 50% cash reserve with half of V3's
// exact fills. No rebalancing or feedback into any trial or ranking.
export function halfSizeControl() {
  let peak=PAPER_BUDGET, passiveValue=PAPER_BUDGET, drawdown=0, exposed=0, days=0;
  function passiveMark(equity:number,cash:number,dailyClose:boolean) {
    passiveValue=(PAPER_BUDGET+equity)/2;
    peak=Math.max(peak,passiveValue);
    drawdown=Math.max(drawdown,1-passiveValue/peak);
    if (dailyClose) {
      exposed+=(equity-cash)/2/passiveValue;
      days++;
    }
  }
  function report(expectedDays: number) {
    if (days !== expectedDays) throw Error('Missing diagnostics');
    return {
      net:round(passiveValue-PAPER_BUDGET), total:round(100*(passiveValue/PAPER_BUDGET-1)),
      exposure:round(100*exposed/days), maxDrawdown:round(100*drawdown),
    };
  }
  return {mark:passiveMark, report};
}
