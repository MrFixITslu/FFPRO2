import {PlanningContractError as E} from './tiquetPlanningContract.js';
import crypto from 'node:crypto';
const kinds=['materials','labour','contractor','expense','overhead'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function fail(code,message,status=400){throw new E(code,message,status)}
function money(n){if(!Number.isSafeInteger(n)||n<0||n>100000000000)fail('INVALID_AMOUNT','Use a non-negative amount in minor currency units.');return n}
function total(values){const n=values.reduce((a,b)=>a+b,0);if(!Number.isSafeInteger(n))fail('AMOUNT_OVERFLOW','Amount exceeds supported range.');return n}
export function parseFinancialCommand(input){
 if(!input||typeof input!=='object'||Array.isArray(input))fail('INVALID','Invalid financial command.');
 if(!uuid.test(input.eventId||''))fail('INVALID','A unique event ID is required.');
 if(!['XCD','USD'].includes(input.currency))fail('INVALID_CURRENCY','Choose XCD or USD.');
 if(input.type==='budget'){
  if(Object.keys(input).some(k=>!['type','eventId','currency','budgetMinor','agreedValueMinor','depositMinor'].includes(k)))fail('INVALID','Unknown financial field.');
  const c={type:'budget',eventId:input.eventId,currency:input.currency,budgetMinor:money(input.budgetMinor),agreedValueMinor:money(input.agreedValueMinor),depositMinor:money(input.depositMinor)};
  if(c.depositMinor>c.agreedValueMinor)fail('INVALID_DEPOSIT','Deposit exceeds agreed value.');
  return c;
 }
 if(input.type!=='cost'||!kinds.includes(input.category))fail('INVALID','Invalid cost category.');
 if(Object.keys(input).some(k=>!['type','eventId','currency','category','amountMinor','reference','description'].includes(k)))fail('INVALID','Unknown cost field.');
 if(typeof input.reference!=='string'||!input.reference.trim()||input.reference.length>180||typeof input.description!=='string'||!input.description.trim()||input.description.length>1000)fail('INVALID','Provide the source reference and cost description.');
 return {type:'cost',eventId:input.eventId,currency:input.currency,category:input.category,amountMinor:money(input.amountMinor),reference:input.reference.trim(),description:input.description.trim()};
}
export function financialSummary(ledger){
 if(!ledger)return {configured:false,currency:null,budgetMinor:null,agreedValueMinor:null,depositMinor:null,actualCostMinor:null,profitMinor:null,marginPercent:null,varianceMinor:null,byCategory:null};
 const byCategory=Object.fromEntries(kinds.map(k=>[k,total(ledger.entries.filter(x=>x.category===k).map(x=>money(x.amountMinor)))]));
 const actualCostMinor=total(Object.values(byCategory));
 return {configured:true,currency:ledger.currency,budgetMinor:ledger.budgetMinor,agreedValueMinor:ledger.agreedValueMinor,depositMinor:ledger.depositMinor,actualCostMinor,profitMinor:ledger.agreedValueMinor-actualCostMinor,marginPercent:ledger.agreedValueMinor===0?null:Math.round((ledger.agreedValueMinor-actualCostMinor)/ledger.agreedValueMinor*10000)/100,varianceMinor:ledger.budgetMinor-actualCostMinor,byCategory};
}
export function applyFinancialCommand(previous,command,{actorId,at=new Date().toISOString()}){
 const c=parseFinancialCommand(command), fingerprint=crypto.createHash('sha256').update(JSON.stringify(c)).digest('hex');
 const old=previous?.events.find(x=>x.id===c.eventId);
 if(old){if(old.fingerprint!==fingerprint)fail('REPLAY_CONFLICT','Event ID already used with different values.',409);return {ledger:previous,duplicate:true,summary:financialSummary(previous)}}
 if(previous&&previous.currency!==c.currency)fail('CURRENCY_MISMATCH','Convert costs to the project currency before recording.',409);
 if(!previous&&c.type!=='budget')fail('BUDGET_REQUIRED','Set an approved budget before recording costs.',409);
 const ledger=previous?structuredClone(previous):{version:1,currency:c.currency,entries:[],events:[]};
 if(ledger.events.length>=10000)fail('LEDGER_LIMIT','Project ledger requires archiving.',409);
 if(c.type==='budget')Object.assign(ledger,{budgetMinor:c.budgetMinor,agreedValueMinor:c.agreedValueMinor,depositMinor:c.depositMinor});
 else{
  if(ledger.entries.some(x=>x.category===c.category&&x.reference===c.reference))fail('DUPLICATE_SOURCE','This cost source has already been recorded.',409);
  ledger.entries.push({...c,recordedBy:actorId,recordedAt:at});
 }
 ledger.events.push({id:c.eventId,fingerprint,actorId,at,type:c.type,...(c.type==='budget'?{budgetMinor:c.budgetMinor,agreedValueMinor:c.agreedValueMinor,depositMinor:c.depositMinor}: {})});
 return {ledger,duplicate:false,summary:financialSummary(ledger)};
}
export async function projectFinancials(){
 fail('LEGACY_DISABLED','Legacy JSON ledger is read-only; use the authoritative SQL finance review.',409);
}

export function preserveServerFinancials(incoming,stored){
 const clean={...incoming};delete clean.jobFinancials;
 if(stored?.jobFinancials)clean.jobFinancials=structuredClone(stored.jobFinancials);
 if(stored?.tiquet)clean.tiquet=structuredClone(stored.tiquet);
 return clean;
}
