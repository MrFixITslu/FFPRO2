import React from 'react';
import {createRoot} from 'react-dom/client';
import JobFinancialPanel from '../src/components/JobFinancialPanel';
const categories=['materials','labour','contractors','expenses','overheads'];
const saved:string[]=[];
const calls:any[]=[];
const digest='a'.repeat(64);
let failOnce=new URLSearchParams(location.search).has('partial');
const fixtureProject='00000000-0000-4000-8000-000000000001';
window.fetch=async(input,options)=>{
 const url=String(input);
 if(url==='/api/projects/'+fixtureProject+'/job-financials'){
  return new Response(JSON.stringify({ok:true,summary:{configured:true,currency:'XCD',budgetMinor:15000,agreedValueMinor:27000,depositMinor:0,actualCostMinor:10700,profitMinor:null,marginPercent:null,varianceMinor:4300,byCategory:{materials:4000,labour:3100,contractor:1200,expense:1400,overhead:1000}},review:{state:'partial',canReview:true,commercialStage:'Paid',budgetRevision:1,coverageDigests:Object.fromEntries(categories.map(c=>[c,digest])),completeCategories:[...saved],costReferences:categories.map((c,i)=>({sourceSystem:'fixture',sourceId:c,category:c,amountMinor:[4000,3100,1200,1400,1000][i],fingerprint:digest})),paidMinor:27000}}));
 }
 if(url==='/api/projects/'+fixtureProject+'/finance-review'){
  const b=JSON.parse(String(options?.body));calls.push(b);
  if(b.action!=='coverage'||b.expectedDigest!==digest||b.currency!=='XCD'||b.evidence!=='Synthetic evidence checked'||!categories.includes(b.category)||saved.includes(b.category))return new Response(JSON.stringify({error:'Invalid fixture review'}),{status:422});
  if(failOnce&&b.category==='labour'){failOnce=false;return new Response(JSON.stringify({error:'Synthetic stale digest'}),{status:409})}
  saved.push(b.category);return new Response(JSON.stringify({recorded:true}));
 }
 throw Error('Unexpected fixture network request');
};
const root=document.getElementById('root')!;
createRoot(root).render(<JobFinancialPanel projectId={fixtureProject}/>);
const wait=async(fn:()=>boolean)=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,30))}throw Error('Timed out')};
const box=()=>document.querySelector<HTMLElement>('section[aria-label="Final cost verification"]')!;
const submit=()=>Array.from(box().querySelectorAll('button')).find(b=>b.textContent?.includes('Verify selected cost categories'))!;
const note=()=>box().querySelector('textarea')!;
async function selectAndSubmit(list:string[]){
 for(const c of list){const e=box().querySelector<HTMLInputElement>('input[aria-label="Verify '+c+'"]')!;if(!e.checked)e.click()}
 const el=note();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(el,'Synthetic evidence checked');el.dispatchEvent(new Event('input',{bubbles:true}));
 await wait(()=>!submit().disabled);submit().click();
}
(async()=>{
 await wait(()=>Boolean(box()&&submit()));
 if(!submit().disabled)throw Error('Unconfirmed submit enabled');
 await selectAndSubmit(categories);
 if(new URLSearchParams(location.search).has('partial')){
  await wait(()=>Boolean(box()?.textContent?.includes('1/5 verified')&&box()?.textContent?.includes('Synthetic stale digest')));
  await selectAndSubmit(categories.slice(1));
 }
 await wait(()=>Boolean(box()?.textContent?.includes('5/5 verified')));
 if(saved.length!==5||calls.some(b=>b.action!=='coverage'))throw Error('Wrong writes');
 document.getElementById('result')!.textContent='PASS '+saved.length+' verified; '+calls.length+' requests';
})().catch(e=>document.getElementById('result')!.textContent='FAIL '+e.message);
