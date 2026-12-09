import assert from 'node:assert/strict';
import {initTiquetPlanningSchema,ensureBusinessVaultSchema} from './ffpro-baseline-integration-schema.mjs';
import {initializeIntegrationSchema} from '../../server/database-schema-startup.mjs';
function simulate(fail=0){
 let n=0,active=false,committed=[],pending=[],releaseCount=0,order=[];
 const client={async query(sql){
 if(sql==='BEGIN'){active=true;return {}}
 if(sql==='ROLLBACK'){pending=[];active=false;return {}}
 if(sql==='COMMIT'){committed.push(...pending);pending=[];active=false;return {}}
 order.push(sql);if(++n===fail)throw Error('synthetic integration DDL failure');
 (active?pending:committed).push(sql);return {};
 },release(){releaseCount++}};
 return {pool:{query:(...a)=>client.query(...a),connect:async()=>client},get committed(){return committed},get released(){return releaseCount},order};
}
const runOriginal=async pool=>{await initTiquetPlanningSchema(pool);await ensureBusinessVaultSchema(pool)};
const runCandidate=pool=>initializeIntegrationSchema(pool,initTiquetPlanningSchema,ensureBusinessVaultSchema);
const before=simulate(5);await assert.rejects(runOriginal(before.pool));assert.equal(before.committed.length,4);console.log('BASELINE_PARTIAL_COMMIT=4/7');
const after=simulate(5);await assert.rejects(runCandidate(after.pool));assert.equal(after.committed.length,0);assert.equal(after.released,1);console.log('MID_GROUP_ROLLBACK=PASS');
const good=simulate(),old=simulate();await runCandidate(good.pool);await runOriginal(old.pool);assert.equal(good.committed.length,7);assert.deepEqual(good.committed,old.committed);assert.equal(good.released,1);console.log('SEVEN_ORIGINAL_QUERY_BATCHES_AND_ORDER=PASS');
for(const i of [1,7]){const x=simulate(i);await assert.rejects(runCandidate(x.pool));assert.equal(x.committed.length,0);assert.equal(x.released,1);console.log('FAIL_AT_'+i+'_ROLLBACK=PASS')}
console.log('FFPRO_INTEGRATION_SCHEMA_REGRESSION=4/4 PASS');
