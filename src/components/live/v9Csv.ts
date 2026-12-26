import type data from './v9Results.json';

type Report = typeof data[number];

export function comparisonRows(reports: Report[]) {
  return [
    'scenario,from_utc,through_utc,cost_bps_per_side,depth_fraction,engine,net_usdt,return_pct,max_drawdown_pct,sharpe,closed,open,win_pct,fees_usdt,slippage_usdt,exposure_pct,delayed_entries,expired,weak_trends,trend_filtered,rank_up,rank_down,size_limited,liquidity_limited,protected_exits,protected_pnl_usdt,avg_buy_vs_signal_bps,breakout_pnl_usdt,trend_pnl_usdt,reversion_pnl_usdt,gross_wins_usdt,top5_usdt,top5_pct_of_wins,rest_usdt,v9_minus_engine_low_pp,v9_minus_engine_high_pp',
    ...reports.flatMap(r => r.results.map(x => [
      r.scenario, r.start, r.end, r.bps, r.depth, x.id, x.net, x.total, x.maxDrawdown, x.sharpe,
      x.closed, x.open, x.winPct, x.costs, x.slippage, x.exposure, x.delayed, x.expired, x.weakTrend, x.trendFiltered,
      x.promoted, x.reducedByRank, x.sizeLimited, x.liquidityLimited, x.protectedExits, x.protectedPnl,
      x.avgGapBps, x.plans.breakout.pnl, x.plans.trend.pnl, x.plans.reversion.pnl,
      x.grossWins, x.top, x.share, x.rest, x.range.low, x.range.high,
    ].join(','))),
  ];
}

export function fillRows(reports: Report[]) {
  return [
    'scenario,cost_bps_per_side,depth_fraction,timestamp_utc,symbol,plan,action,quote,fill_price,quantity,fee_usdt,slippage_usdt,net_pnl_usdt,entry_day,entry_route,rising,stressed,prior_close,sample_size,nominal_weight,size_multiplier,priority,rank_weight,size_limited,liquidity_limited,buy_vs_signal_bps,profit_protection_exit,stop_price,peak_price',
    ...reports.flatMap(r => r.fills.map(f => [
      r.scenario, r.bps, r.depth, f.at, f.symbol, f.plan, f.action, f.quote, f.price, f.quantity, f.fee, f.slippage,
      f.pnl, f.day, f.route, f.rising, f.stressed, f.reference, f.sample, f.nominalWeight, f.quality,
      f.priority, f.rankWeight, f.sizeLimited, f.liquidityLimited, f.gapBps, f.trailing, f.stopPrice, f.highWater,
    ].join(','))),
  ];
}
