// Paired circular block bootstrap on daily log returns. Keep the exact same
// sampled dates for all accounts and truncate the final block to the horizon.
export function pairedRanges(daily:Record<string,number[]>, target='v6', repetitions=2000, block=28) {
  const n=daily[target]?.length;
  if (!n || block<1 || repetitions<2 || !Number.isInteger(block) || !Number.isInteger(repetitions))
    throw Error('Invalid sampling parameters');
  let seed=20261226;
  const draws=Array.from({length:repetitions},()=>Array.from({length:Math.ceil(n/block)},()=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return Math.floor(n*seed/4294967296);
  }));
  const sampled = (values:number[])=>{
    if(values.length!==n || values.some(x=>!Number.isFinite(x))) throw Error('Unpaired daily observations');
    const cumulative=[0];
    for(let i=0;i<n+Math.min(n,block);i++) cumulative.push(cumulative[i]+values[i%n]);
    return draws.map(starts=>100*Math.expm1(starts.reduce((sum,first,j)=>{
      const length=Math.min(block,n-block*j);
      return sum+(cumulative[first+length]-cumulative[first]);
    },0)));
  };
  const reference=sampled(daily[target]);
  return Object.fromEntries(Object.entries(daily).map(([id,series])=>{
    const diffs=sampled(series).map((v,i)=>reference[i]-v).sort((a,b)=>a-b);
    const quantile=(q:number)=>Number(diffs[Math.floor((repetitions-1)*q)].toFixed(2));
    return [id,{low:quantile(.025),high:quantile(.975)}];
  }));
}
