import React, {useEffect,useState} from 'react';

type Category='materials'|'labour'|'contractor'|'expense'|'overhead';
type Summary={configured:boolean;currency:'XCD'|'USD'|null;budgetMinor:number|null;agreedValueMinor:number|null;depositMinor:number|null;actualCostMinor:number|null;profitMinor:number|null;marginPercent:number|null;varianceMinor:number|null;byCategory:Record<Category,number>|null};
type ReviewCategory='materials'|'labour'|'contractors'|'expenses'|'overheads';
type Review={state:string;canReview:boolean;commercialStage:string|null;budgetRevision:number;coverageDigests:Record<ReviewCategory,string>;completeCategories:ReviewCategory[];costReferences:{sourceSystem:string;sourceId:string;category:ReviewCategory;amountMinor:number;fingerprint:string}[];paidMinor:number|null;settlement?:{status:string;invoiceMinor:number;grossMinor:number;refundMinor:number;creditMinor:number;paidMinor:number;overpaidMinor:number;outstandingMinor:number}|null};
type Result={summary:Summary;review:Review};
const reviewCategories:ReviewCategory[]=['materials','labour','contractors','expenses','overheads'];
const categories:Category[]=['materials','labour','contractor','expense','overhead'];
const labels:Record<Category,string>={materials:'Materials',labour:'Labour',contractor:'Contractors',expense:'Expenses',overhead:'Overheads'};
const money=(n:number|null,c:string|null)=>n===null||!c?'Not verified':new Intl.NumberFormat('en-GB',{style:'currency',currency:c,currencyDisplay:'code'}).format(n/100);

export default function JobFinancialPanel({projectId}:{projectId:string;key?:string}){
 const [result,setResult]=useState<Result|null>(null);
 const [error,setError]=useState('');
 const [refresh,setRefresh]=useState(0);
 const [action,setAction]=useState<'budget'|'cost'>('cost');
 const [category,setCategory]=useState<ReviewCategory>('labour');
 const [amount,setAmount]=useState('');
 const [source,setSource]=useState('');
 const [evidence,setEvidence]=useState('');
 const [saving,setSaving]=useState(false);
 const [feedback,setFeedback]=useState('');
 const [coverageSelected,setCoverageSelected]=useState<ReviewCategory[]>([]);
 const [coverageEvidence,setCoverageEvidence]=useState('');
 const [coverageFeedback,setCoverageFeedback]=useState('');
 const [coverageErrors,setCoverageErrors]=useState(false);
 const [coverageSaving,setCoverageSaving]=useState(false);

 useEffect(()=>{
  const controller=new AbortController();
  setResult(null);setError('');
  fetch('/api/projects/'+encodeURIComponent(projectId)+'/job-financials',{credentials:'same-origin',cache:'no-store',signal:controller.signal})
   .then(async response=>{const body=await response.json();if(!response.ok||body.ok!==true||!body.summary)throw new Error(body.error||'Financial records unavailable.');if(!controller.signal.aborted)setResult(body);})
   .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Financial records unavailable.');});
  return ()=>controller.abort();
 },[projectId,refresh]);
 const s=result?.summary;
 const review=result?.review;
 async function submitReview(e:React.FormEvent){
  e.preventDefault();if(!review?.canReview||!s?.currency||saving||coverageSaving)return;
  setSaving(true);setFeedback('');
  try{
   const body:Record<string,unknown>={action,currency:s.currency,evidence:evidence.trim()};
   {
    if(!/^\d{1,10}(\.\d{1,2})?$/.test(amount))throw new Error('Enter a valid amount with at most two decimals.');
    const [whole,fraction='']=amount.split('.');
    body.amountMinor=Number(whole)*100+Number(fraction.padEnd(2,'0'));
    if(action==='budget')body.expectedRevision=review.budgetRevision;
    else{if(category==='materials')throw new Error('Materials must originate in POS.');body.category=category;body.sourceId=source.trim();}
   }
   const res=await fetch('/api/projects/'+encodeURIComponent(projectId)+'/finance-review',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
   const data=await res.json();if(!res.ok||data.recorded!==true)throw new Error(data.error||'Finance review failed.');
   setEvidence('');setSource('');setAmount('');setFeedback(action==='budget'?'Budget approval saved.':'Actual cost saved. Final verification is separate.');setCoverageSelected([]);setRefresh(x=>x+1);
  }catch(err){setFeedback(err instanceof Error?err.message:'Finance review failed.');}finally{setSaving(false);}
 }

 async function verifySelected(){
  if(!review?.canReview||review.commercialStage!=='Paid'||!s?.currency||coverageSaving||saving)return;
  const selected=reviewCategories.filter(c=>coverageSelected.includes(c)&&!review.completeCategories.includes(c));
  const notes=coverageEvidence.trim();
  if(!selected.length||!notes)return;
  setCoverageSaving(true);setCoverageFeedback('');setCoverageErrors(false);
  let saved=0;
  try{
   for(const category of selected){
    const response=await fetch('/api/projects/'+encodeURIComponent(projectId)+'/finance-review',{
     method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({action:'coverage',currency:s.currency,category,evidence:notes,expectedDigest:review.coverageDigests[category]})
    });
    const data=await response.json();
    if(!response.ok||data.recorded!==true)throw Error(category+': '+(data.error||'Verification failed'));
    saved++;
   }
   setCoverageFeedback(saved+' category verification'+(saved===1?'':'s')+' saved. Refreshing authoritative records.');
   setCoverageEvidence('');
  }catch(err){
   setCoverageErrors(true);
   setCoverageFeedback(saved+' saved before the error. '+(err instanceof Error?err.message:'Verification failed.'));
  }finally{
   setCoverageSelected([]);setCoverageSaving(false);setRefresh(x=>x+1);
  }
 }

 return <section className="bg-white rounded-xl border border-stone-200 p-4 sm:p-5 space-y-4" aria-label="Linked job financials">
  <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-bold text-stone-800">Linked job financials</h2><button type="button" disabled={saving||coverageSaving} onClick={()=>{setCoverageSelected([]);setRefresh(r=>r+1)}} className="text-xs font-semibold text-indigo-700">Refresh</button></div>
  {error?<p role="alert" className="text-sm text-red-700">{error}</p>:!s?<p role="status" className="text-sm text-stone-600">Loading verified records…</p>:!s.configured?<p className="text-sm text-stone-600">Approved budget and commercial terms have not been configured. Cost and profit remain unverified.</p>:<>
   <p className="text-xs text-amber-800" role="status">{review?.state==='verified'?'Verified settlement and all cost categories reviewed.':'Provisional: recorded costs only. Missing entries are not evidence of zero cost.'}</p>
   {review?.settlement&&<div className="rounded-lg border border-stone-200 p-3 text-xs space-y-1">
     <p className="font-bold">Payment reconciliation: {review.settlement.status}</p>
     <p>Net invoice: {money(review.settlement.invoiceMinor,s.currency)} · Net receipts: {money(review.settlement.paidMinor,s.currency)}</p>
     <p>Approved credit notes: {money(review.settlement.creditMinor,s.currency)} · Refunds: {money(review.settlement.refundMinor,s.currency)}</p>
     {review.settlement.overpaidMinor>0&&<p role="alert">Overpayment for review: {money(review.settlement.overpaidMinor,s.currency)}</p>}
     {review.settlement.outstandingMinor>0&&<p>Outstanding: {money(review.settlement.outstandingMinor,s.currency)}</p>}
   </div>}
   <dl className="grid grid-cols-2 lg:grid-cols-3 gap-3">
    {([['Recorded agreed value',s.agreedValueMinor],['Recorded budget',s.budgetMinor],['Recorded deposit terms',s.depositMinor],['Recorded costs',s.actualCostMinor],['Provisional budget variance',s.varianceMinor],['Verified profit',s.profitMinor]] as [string,number|null][]).map(([label,value])=><div key={label} className="rounded-lg bg-stone-50 p-3"><dt className="text-xs text-stone-600">{label}</dt><dd className="text-sm font-bold tabular-nums text-stone-800">{money(value,s.currency)}</dd></div>)}
   </dl>
   <dl className="divide-y divide-stone-100">{categories.map(c=><div className="flex justify-between gap-3 py-2 text-sm" key={c}><dt>{labels[c]}</dt><dd className="tabular-nums">{s.byCategory&&s.byCategory[c]>0?money(s.byCategory[c],s.currency):'No recorded cost'}</dd></div>)}</dl>
   <p className="text-xs text-stone-500">Commercial stage: {review?.commercialStage||'Awaiting verified status'} · Paid: {money(review?.paidMinor??null,s.currency)} · Final margin: {s.marginPercent===null?'Not verified':s.marginPercent.toFixed(2)+'%'}</p>
   <div className="text-xs text-stone-600">Coverage: {review?.completeCategories.length||0}/5 categories verified</div>
   {!!review?.costReferences.length&&<div className="overflow-x-auto"><table className="w-full text-xs text-left"><caption className="text-left font-semibold mb-2">Authoritative cost receipts</caption><thead><tr><th className="p-2">Category</th><th className="p-2">Source / reference</th><th className="p-2">Amount</th></tr></thead><tbody>{review.costReferences.map(row=><tr key={row.sourceSystem+':'+row.sourceId} className="border-t border-stone-100"><td className="p-2">{row.category}</td><td className="p-2 break-all">{row.sourceSystem}: {row.sourceId}</td><td className="p-2">{money(row.amountMinor,s.currency)}</td></tr>)}</tbody></table></div>}
   <section className="rounded-xl border border-stone-200 p-4 space-y-3" aria-label="Final cost verification">
    <h3 className="font-semibold text-sm">Final cost verification</h3>
    <p className="text-xs text-stone-600">Review the recorded evidence and confirm that each selected category is complete. This does not add costs.</p>
    <p className="font-semibold text-sm" role="status">{review?.completeCategories.length||0}/5 verified</p>
    {reviewCategories.map(c=>{
     const verified=Boolean(review?.completeCategories.includes(c));
     const rows=review?.costReferences.filter(r=>r.category===c)||[];
     const total=rows.reduce((n,r)=>n+r.amountMinor,0);
     return <label key={c} className="flex items-center gap-3 p-3 rounded-lg border border-stone-200">
      <input type="checkbox" aria-label={'Verify '+c} checked={verified||coverageSelected.includes(c)} disabled={verified||!review?.canReview||review.commercialStage!=='Paid'||coverageSaving||saving} onChange={e=>setCoverageSelected(old=>e.target.checked?[...old,c]:old.filter(x=>x!==c))}/>
      <span className="flex-1 capitalize font-medium text-sm">{c}</span>
      <span className="text-xs">{rows.length?money(total,s.currency):'No recorded cost'}</span>
      <span className="text-xs font-semibold">{verified?'Verified':'Pending'}</span>
     </label>;
    })}
    {review?.canReview&&review.commercialStage==='Paid'&&review.completeCategories.length<5&&<>
     <label className="block text-sm">Evidence / review notes<textarea maxLength={500} value={coverageEvidence} disabled={coverageSaving||saving} onChange={e=>setCoverageEvidence(e.target.value)} className="block border rounded p-2 w-full" placeholder="Confirm the selected categories against their supporting records."/></label>
     <button type="button" disabled={coverageSaving||saving||!coverageSelected.length||!coverageEvidence.trim()} onClick={verifySelected} className="text-sm font-semibold rounded bg-indigo-700 text-white px-3 py-2 disabled:opacity-50">{coverageSaving?'Saving verification…':'Verify selected cost categories'}</button>
    </>}
    {review?.canReview&&review.commercialStage!=='Paid'&&<p className="text-xs">Final verification becomes available after verified settlement.</p>}
    {coverageFeedback&&<p role={coverageErrors?'alert':'status'} className="text-sm">{coverageFeedback}</p>}
   </section>
   {review?.canReview&&<form onSubmit={submitReview} className="space-y-3 border-t border-stone-200 pt-3">
    <h3 className="font-semibold text-sm">Budget and actual cost entry</h3>
    <label className="block text-xs">Action<select className="block border rounded p-2 w-full" value={action} onChange={e=>{const next=e.target.value as typeof action;setAction(next);if(next==='cost'&&category==='materials')setCategory('labour')}}><option value="cost">Record documented actual cost</option><option value="budget">Approve budget revision</option></select></label>
    {action!=='budget'&&<label className="block text-xs">Category<select className="block border rounded p-2 w-full" value={category} onChange={e=>setCategory(e.target.value as ReviewCategory)}>{reviewCategories.filter(c=>c!=='materials').map(c=><option key={c} value={c}>{c}</option>)}</select></label>}
    {<label className="block text-xs">Amount ({s.currency})<input required inputMode="decimal" className="block border rounded p-2 w-full" value={amount} onChange={e=>setAmount(e.target.value)}/></label>}
    {action==='cost'&&<label className="block text-xs">Unique source reference<input required maxLength={180} className="block border rounded p-2 w-full" value={source} onChange={e=>setSource(e.target.value)}/></label>}
    <label className="block text-xs">Evidence reference / review notes<textarea required maxLength={500} className="block border rounded p-2 w-full" value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>
    <button disabled={saving||coverageSaving} className="text-xs font-semibold rounded bg-indigo-700 text-white px-3 py-2 disabled:opacity-50">{saving?'Recording…':action==='budget'?'Approve budget':'Record actual cost'}</button>
    {feedback&&<p role="status" className="text-xs">{feedback}</p>}
   </form>}

  </>}
 </section>;
}
