import type data from './v7Results.json';

type Report = typeof data[number];

export function comparisonRows(reports: Report[]) {
  return [
    'scenario,from_utc,through_utc,cost_bps_per_side,engine,net_usdt,return_pct,max_drawdown_pct,sharpe,closed,open,win_pct,costs_usdt,exposure_pct,delayed_entries,expired,examined_breakouts,failed_breakouts,failure_pct,weak_breakouts,weak_trends,capped_buys,breakout_pnl_usdt,trend_pnl_usdt,reversion_pnl_usdt,gross_wins_usdt,top5_usdt,top5_pct_of_wins,rest_usdt,v7_minus_engine_low_pp,v7_minus_engine_high_pp',
    ...reports.flatMap(r =>
      r.results.map(x =>
        [
          r.scenario, r.start, r.end, r.bps, x.id, x.net, x.total, x.maxDrawdown, x.sharpe,
          x.closed, x.open, x.winPct, x.costs, x.exposure, x.delayed, x.expired, x.examined, x.failed,
          x.failurePct, x.weakBreakout, x.weakTrend, x.capped,
          x.plans.breakout.pnl, x.plans.trend.pnl, x.plans.reversion.pnl,
          x.grossWins, x.top, x.share, x.rest, x.range.low, x.range.high,
        ].join(','),
      ),
    ),
  ];
}

export function fillRows(reports: Report[]) {
  return [
    'scenario,cost_bps_per_side,timestamp_utc,symbol,plan,action,price,quantity,fee_usdt,net_pnl_usdt,entry_day,entry_route,rising,stressed,prior_close,breakout_level,sample_size,expected_fraction,downside_fraction,edge_factor,cap_scale',
    ...reports.flatMap(r =>
      r.fills.map(f =>
        [
          r.scenario, r.bps, f.at, f.symbol, f.plan, f.action, f.price, f.quantity, f.fee, f.pnl,
          f.day, f.route, f.rising, f.stressed, f.reference, f.level, f.sample, f.expected,
          f.downside, f.factor, f.capScale,
        ].join(','),
      ),
    ),
  ];
}
