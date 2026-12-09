import test from 'node:test';
import assert from 'node:assert/strict';
import {applyFinancialCommand as apply,financialSummary,parseFinancialCommand,projectFinancials} from '../server/jobFinancials.js';
const actorId='11111111-1111-4111-8111-111111111111';
let seq=0;const id=()=> '22222222-2222-4222-8222-'+String(++seq).padStart(12,'0');
const budget=()=>({eventId:id(),type:'budget',currency:'XCD',budgetMinor:100000,agreedValueMinor:150000,depositMinor:30000});
const cost=(category,amountMinor,reference=id())=>({eventId:id(),type:'cost',currency:'XCD',category,amountMinor,reference,description:'Approved source'});
test('unconfigured is unknown, not a fabricated zero',()=>assert.equal(financialSummary().actualCostMinor,null));
test('all five cost categories, profit, budget variance and 20% deposit',()=>{
 let ledger=apply(null,budget(),{actorId}).ledger;
 for(const k of ['materials','labour','contractor','expense','overhead'])ledger=apply(ledger,cost(k,10000),{actorId}).ledger;
 const s=financialSummary(ledger); assert.equal(s.actualCostMinor,50000);assert.equal(s.profitMinor,100000);assert.equal(s.varianceMinor,50000);assert.equal(s.depositMinor,30000);assert.equal(s.marginPercent,66.67);
});
test('exact event replay is a no-op; changed replay fails',()=>{
 const c=budget(),a=apply(null,c,{actorId}); assert.equal(apply(a.ledger,c,{actorId}).duplicate,true);
 assert.throws(()=>apply(a.ledger,{...c,budgetMinor:1},{actorId}),{code:'REPLAY_CONFLICT'});
});
test('duplicate source with a fresh event is denied',()=>{
 let l=apply(null,budget(),{actorId}).ledger;l=apply(l,cost('expense',100,'invoice-001'),{actorId}).ledger;
 assert.throws(()=>apply(l,cost('expense',100,'invoice-001'),{actorId}),{code:'DUPLICATE_SOURCE'});
});
test('negative, fractional, overflow and string amounts fail',()=>{
 for(const n of [-1,0.5,Number.MAX_SAFE_INTEGER,'100',NaN,Infinity])assert.throws(()=>parseFinancialCommand({...budget(),budgetMinor:n}),{code:'INVALID_AMOUNT'});
});
test('mixed currency and excessive deposit fail',()=>{
 const l=apply(null,budget(),{actorId}).ledger;assert.throws(()=>apply(l,{...cost('labour',10),currency:'USD'},{actorId}),{code:'CURRENCY_MISMATCH'});
 assert.throws(()=>parseFinancialCommand({...budget(),depositMinor:150001}),{code:'INVALID_DEPOSIT'});
});
test('costs require an approved budget and reject client-supplied actor',()=>{
 assert.throws(()=>apply(null,cost('labour',10),{actorId}),{code:'BUDGET_REQUIRED'});
 assert.throws(()=>parseFinancialCommand({...cost('labour',10),recordedBy:actorId}),{code:'INVALID'});
});
test('zero revenue has no invented profit margin',()=>assert.equal(apply(null,{...budget(),agreedValueMinor:0,depositMinor:0},{actorId}).summary.marginPercent,null));
test('budget changes preserve cost entries and immutable audit history',()=>{
 let l=apply(null,budget(),{actorId}).ledger;l=apply(l,cost('contractor',120000),{actorId}).ledger;const old=structuredClone(l);
 const out=apply(l,{...budget(),budgetMinor:90000},{actorId});assert.deepEqual(l,old);assert.equal(out.summary.varianceMinor,-30000);assert.equal(out.ledger.events.length,3);
});
test('legacy JSON financial transactions are disabled before any database access',async()=>{
 let touched=false;
 const p={connect:async()=>{touched=true;throw Error('must not be used')}};
 await assert.rejects(projectFinancials(p,{projectId:actorId,userId:actorId,command:budget()}),e=>e.code==='LEGACY_DISABLED');
 assert.equal(touched,false);
});

import {preserveServerFinancials} from '../server/jobFinancials.js';
test('generic project save cannot forge, erase or replace a financial ledger or Tiquet linkage',()=>{
const stored={jobFinancials:{entries:[{amountMinor:10}]},tiquet:{organizationId:'real'}};
const out=preserveServerFinancials({jobFinancials:{entries:[]},tiquet:{organizationId:'fake'},notes:['ok']},stored);
assert.deepEqual(out.jobFinancials,stored.jobFinancials);assert.deepEqual(out.tiquet,stored.tiquet);assert.deepEqual(out.notes,['ok']);assert.equal(preserveServerFinancials({jobFinancials:{}},{}).jobFinancials,undefined);
});
