import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {migrateVaultBatch} from '../server/vaultFileMigration.js';
import {readVaultFile} from '../server/vaultFileCrypto.js';
const bytes=Buffer.from('synthetic migration fixture');
const row={id:'123e4567-e89b-42d3-a456-426614174010',project_id:'123e4567-e89b-42d3-a456-426614174000',file_name:'document.txt',file_type:'text/plain',file_size:bytes.length,storage_version:0,file_data:bytes};
const env={VAULT_FILE_ENCRYPTION_KEY:crypto.randomBytes(32).toString('base64'),VAULT_MIGRATION_WRITE_APPROVED:'yes'};
function fixture({badGrant=false,changed=false}={}){
 const calls=[];let update;
 const client={release(){calls.push('RELEASE')},async query(sql,params=[]){
  calls.push(sql);
  if(sql.startsWith('SELECT id,'))return {rows:[row]};
  if(sql.startsWith('SELECT approved_'))return {rows:[{approved_sha256:badGrant?'wrong':crypto.createHash('sha256').update(bytes).digest('hex'),approved_size:bytes.length}]};
  if(sql.startsWith('UPDATE system_files')){update=params;return {rowCount:changed?0:1}}
  return {rows:[]};
 }};
 return {pool:{connect:async()=>client},calls,updated:()=>update};
}
test('default dry-run checks encryption and grants but never writes',async()=>{
 const f=fixture();
 const result=await migrateVaultBatch(f.pool,{env});
 assert.equal(result.checked,1);assert.equal(result.migrated,0);assert.equal(f.updated(),undefined);
 assert.equal(f.calls.at(-2),'ROLLBACK');
});
test('writes require explicit permission; authorised batch retains original approved bytes',async()=>{
 const f=fixture();
 await assert.rejects(migrateVaultBatch(f.pool,{write:true,env:{}}),/not authorised/);
 const result=await migrateVaultBatch(f.pool,{write:true,env});
 assert.equal(result.migrated,1);
 const [id,file_data,storage_version,file_iv,file_auth_tag]=f.updated();
 assert.deepEqual(readVaultFile({...row,id,file_data,storage_version,file_iv,file_auth_tag},env),bytes);
 assert.equal(f.calls.at(-2),'COMMIT');
});
test('mismatched grant or changed record rolls back',async()=>{
 for(const config of [{badGrant:true},{changed:true}]){
  const f=fixture(config);
  await assert.rejects(migrateVaultBatch(f.pool,{write:true,env}));
  assert.equal(f.calls.at(-2),'ROLLBACK');
 }
});
