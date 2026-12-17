import test from 'node:test';
import assert from 'node:assert/strict';
import {signTiquetFinanceEvent,verifyTiquetFinanceEvent,parseTiquetFinanceEvent,applyTiquetFinanceEvent} from '../server/tiquetFinanceReview.js';

const secret='shared-planning-secret-for-test-only-0123456789';
function event(patch={}){return {eventId:'tiquet-finance-12345678',revision:1,organizationId:'org-saint-lucia-001',
  jobId:'job-12345',projectId:'123e4567-e89b-42d3-a456-426614174000',status:'review_required',
  reason:'Approved adjustment reduced the deposit below policy.',occurredAt:new Date().toISOString(),source:'tiquet',...patch};}

test('signed finance review event verifies only for the exact method, path, timestamp, event and body',()=>{
  const body=JSON.stringify(event()),timestamp=String(Date.now()),eventId=event().eventId;
  const signature=signTiquetFinanceEvent(secret,{timestamp,eventId,body});
  assert.equal(verifyTiquetFinanceEvent(secret,{timestamp,eventId,body,signature}),true);
  assert.equal(verifyTiquetFinanceEvent(secret,{timestamp,eventId,body:body+' ',signature}),false);
  assert.equal(verifyTiquetFinanceEvent(secret,{timestamp,eventId,body,signature:'0'.repeat(64)}),false);
  assert.equal(verifyTiquetFinanceEvent(secret,{timestamp:String(Date.now()-400000),eventId,body,signature}),false);
  assert.equal(verifyTiquetFinanceEvent('short',{timestamp,eventId,body,signature}),false);
});

test('event parser binds header identity, tenant, project, monotonic revision and supported states',()=>{
  const e=parseTiquetFinanceEvent(event(),event().eventId);
  assert.equal(e.status,'review_required');assert.equal(e.revision,1);assert.match(e.fingerprint,/^[a-f0-9]{64}$/);
  for(const patch of [{eventId:'other-event-12345'},{revision:0},{organizationId:''},{projectId:'not-a-uuid'},
    {status:'clear'},{reason:''},{source:'ffpro'}])
    assert.throws(()=>parseTiquetFinanceEvent({...event(),...patch},event().eventId));
});

test('database event application is tenant/project bound, idempotent and ignores stale revisions',async()=>{
  let revision=0,status='clear',projectData={tiquet:{organizationId:'org-saint-lucia-001',jobId:'job-12345'}};
  const seen=new Map();let commits=0,rollbacks=0;
  const client={async query(sql,args=[]){
    if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'){if(sql==='COMMIT')commits++;if(sql==='ROLLBACK')rollbacks++;return {rows:[]};}
    if(sql.includes('SELECT fingerprint FROM tiquet_finance_review_events'))return {rows:seen.has(args[0])?[{fingerprint:seen.get(args[0]).fingerprint}]:[]};
    if(sql.includes('SELECT finance_review_revision,finance_review_status'))return {rows:[{finance_review_revision:revision,finance_review_status:status}]};
    if(sql.includes('SELECT event_id FROM tiquet_finance_review_events'))return {rows:[...seen.values()].filter(x=>x.revision===args[2]).map(x=>({event_id:x.eventId}))};
    if(sql.includes('INSERT INTO tiquet_finance_review_events')){seen.set(args[0],{eventId:args[0],fingerprint:args[6],revision:args[4],stale:args[7]});return {rows:[]};}
    if(sql.includes('UPDATE tiquet_planning_links SET finance_review_status')){status=args[0];revision=args[1];return {rows:[]};}
    if(sql.includes('UPDATE projects SET data=jsonb_set')){projectData.tiquet={...projectData.tiquet,...JSON.parse(args[0])};return {rows:[]};}
    throw Error('Unexpected SQL '+sql);
  },release(){}};
  const pool={connect:async()=>client};
  const first=parseTiquetFinanceEvent(event(),event().eventId);
  assert.deepEqual(await applyTiquetFinanceEvent(pool,first),{duplicate:false,stale:false,revision:1,status:'review_required'});
  assert.equal(projectData.tiquet.financeReviewStatus,'review_required');
  assert.deepEqual(await applyTiquetFinanceEvent(pool,first),{duplicate:true,stale:false});
  const later=parseTiquetFinanceEvent(event({eventId:'tiquet-finance-22345678',revision:3,status:'resolved'}),'tiquet-finance-22345678');
  assert.deepEqual(await applyTiquetFinanceEvent(pool,later),{duplicate:false,stale:false,revision:3,status:'resolved'});
  const stale=parseTiquetFinanceEvent(event({eventId:'tiquet-finance-32345678',revision:2}),'tiquet-finance-32345678');
  assert.deepEqual(await applyTiquetFinanceEvent(pool,stale),{duplicate:false,stale:true,revision:3,status:'resolved'});
  assert.equal(status,'resolved');assert.equal(revision,3);assert.equal(commits,4);assert.equal(rollbacks,0);
});
