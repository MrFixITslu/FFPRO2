const categories=['materials','labour','contractors','expenses','overheads'];
const money=v=>Number.isSafeInteger(v)&&v>=0;
export function projectProfitability({organizationId,jobId,currency,agreedValueMinor,recognizedRevenueMinor,costs,completeCategories=[]}){
 if(!organizationId||!jobId||!['XCD','USD'].includes(currency)||!money(agreedValueMinor)||!(recognizedRevenueMinor===null||money(recognizedRevenueMinor))||!Array.isArray(costs))throw Error('Invalid project finance context');
 const totals=Object.fromEntries(categories.map(k=>[k,0])),seen=new Map();
 for(const c of costs){
  if(c.organizationId!==organizationId||c.jobId!==jobId||c.currency!==currency||!categories.includes(c.category)||!money(c.amountMinor)||c.approved!==true||typeof c.sourceId!=='string'||!c.sourceId||typeof c.sourceSystem!=='string'||!c.sourceSystem)throw Error('Unverified or incompatible cost receipt');
  const id=JSON.stringify([c.sourceSystem,c.sourceId]),fingerprint=JSON.stringify([c.category,c.amountMinor,c.currency]);
  if(seen.has(id)){if(seen.get(id)!==fingerprint)throw Error('Conflicting cost receipt');continue;}
  seen.set(id,fingerprint);totals[c.category]+=c.amountMinor;
  if(!money(totals[c.category]))throw Error('Cost exceeds supported range');
 }
 const missing=categories.filter(k=>!completeCategories.includes(k));
 const actualCostMinor=Object.values(totals).reduce((a,b)=>a+b,0);
 if(!money(actualCostMinor))throw Error('Cost exceeds supported range');
 return {currency,agreedValueMinor,recognizedRevenueMinor,actualCostMinor,totals,missing,
  marginMinor:missing.length||recognizedRevenueMinor===null?null:recognizedRevenueMinor-actualCostMinor,
  marginPercent:missing.length||!recognizedRevenueMinor?null:100*(recognizedRevenueMinor-actualCostMinor)/recognizedRevenueMinor};
}
