import assert from 'node:assert/strict';
import {initializeBaseline} from './ffpro-baseline-schema.mjs';
import {initializeDatabaseSchema} from '../../server/database-schema-startup.mjs';
function simulator({failAt=0,failCommit=false,failRollback=false,failReady=false,failConnect=false}={}){
 let committed=[],pending=[],statements=[],calls=[],tx=false,n=0,released=[];
 const failure=Error('synthetic schema statement failed');
 const client={async query(sql){
  calls.push(sql);
  if(sql==='BEGIN'){tx=true;return {}}
  if(sql==='ROLLBACK'){if(failRollback)throw Error('synthetic rollback failure');pending=[];tx=false;return {}}
  if(sql==='COMMIT'){if(failCommit)throw Error('synthetic commit failure');committed.push(...pending);pending=[];tx=false;return {}}
  statements.push(sql);
  if(++n===failAt)throw failure;
  (tx?pending:committed).push(sql);
  return {};
 },release(error){released.push(error)}};
 const pool={async query(sql){if(sql==='SELECT 1'){calls.push(sql);if(failReady)throw Object.assign(Error('synthetic readiness denied'),{code:'42501'});return {}}return client.query(sql)},async connect(){calls.push('CONNECT');if(failConnect)throw Error('synthetic checkout failure');return client}};
 return {pool,statements,calls,released,failure,get committed(){return committed}};
}
const baseline=simulator({failAt:13});
await assert.rejects(initializeBaseline(baseline.pool),/synthetic schema/);
assert.equal(baseline.committed.length,12);
console.log('BASELINE_PARTIAL_COMMIT=12/27');
const fixed=simulator({failAt:13});
await assert.rejects(initializeDatabaseSchema(fixed.pool),/synthetic schema/);
assert.equal(fixed.committed.length,0);
assert.equal(fixed.calls.at(-1),'ROLLBACK');
assert.equal(fixed.released.length,1);
console.log('MID_MIGRATION_ROLLBACK=PASS');
const oldOK=simulator(),newOK=simulator();
await initializeBaseline(oldOK.pool);await initializeDatabaseSchema(newOK.pool);
assert.equal(newOK.committed.length,27);
assert.deepEqual(newOK.committed,oldOK.committed);
assert.equal(newOK.calls.filter(x=>x==='BEGIN').length,1);
assert.equal(newOK.calls.filter(x=>x==='COMMIT').length,1);
assert.equal(newOK.released.length,1);
console.log('EXACT_STATEMENT_ORDER_AND_COMMIT=PASS');
for(const failAt of [1,27]){
 const x=simulator({failAt});await assert.rejects(initializeDatabaseSchema(x.pool));
 assert.equal(x.committed.length,0);assert.equal(x.calls.at(-1),'ROLLBACK');
 assert.equal(x.released.length,1);
 console.log('FAIL_AT_'+failAt+'_ROLLBACK=PASS');
}
const c=simulator({failCommit:true});await assert.rejects(initializeDatabaseSchema(c.pool),/commit failure/);assert.equal(c.committed.length,0);assert.equal(c.calls.at(-1),'ROLLBACK');console.log('COMMIT_FAILURE_HANDLED=PASS');
const r=simulator({failAt:3,failRollback:true});await assert.rejects(initializeDatabaseSchema(r.pool),e=>e===r.failure);assert.match(r.released[0].message,/rollback failure/);console.log('ROLLBACK_FAILURE_DISCARDS_CLIENT=PASS');
const u=simulator({failReady:true});await assert.rejects(initializeDatabaseSchema(u.pool),{code:'42501'});assert.deepEqual(u.calls,['SELECT 1']);console.log('READINESS_FAILURE_NO_SCHEMA_WRITE=PASS');
const v=simulator({failConnect:true});await assert.rejects(initializeDatabaseSchema(v.pool),/checkout failure/);assert.deepEqual(v.calls,['SELECT 1','CONNECT']);console.log('CHECKOUT_FAILURE_NO_SCHEMA_WRITE=PASS');
console.log('FFPRO_CORE_SCHEMA_REGRESSION=8/8 PASS');
