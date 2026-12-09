import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {encryptVaultFile,readVaultFile} from '../server/vaultFileCrypto.js';
import {approvePlanningFiles,getApprovedPlanningFile} from '../server/tiquetPlanningSharedFiles.js';
const env={VAULT_FILE_ENCRYPTION_KEY:crypto.randomBytes(32).toString('base64')};
const bytes=Buffer.from('private synthetic document');
const row={id:'123e4567-e89b-42d3-a456-426614174010',project_id:'123e4567-e89b-42d3-a456-426614174000',file_name:'private.pdf',file_type:'application/pdf',file_size:bytes.length};
test('encrypts bytes using unique IV and decrypts exactly',()=>{
 const a=encryptVaultFile(row,bytes,env),b=encryptVaultFile(row,bytes,env);
 assert.notDeepEqual(a.file_data,bytes);assert.notDeepEqual(a.file_iv,b.file_iv);
 assert.deepEqual(readVaultFile({...row,...a},env),bytes);
});
test('rejects missing keys, wrong keys and unsupported versions',()=>{
 const a=encryptVaultFile(row,bytes,env);
 assert.throws(()=>encryptVaultFile(row,bytes,{}));
 assert.throws(()=>readVaultFile({...row,...a},{}));
 assert.throws(()=>readVaultFile({...row,...a},{VAULT_FILE_ENCRYPTION_KEY:crypto.randomBytes(32).toString('base64')}));
 assert.throws(()=>readVaultFile({...row,...a,storage_version:2},env));
 assert.throws(()=>readVaultFile({...row,...a,storage_version:0},env));
});
test('rejects substituted ciphertext, IV, tag, identity, metadata or size',()=>{
 const a=encryptVaultFile(row,bytes,env);
 for(const change of [{file_data:Buffer.alloc(bytes.length)},{file_iv:Buffer.alloc(12)},{file_auth_tag:Buffer.alloc(16)},{id:'123e4567-e89b-42d3-a456-426614174011'},{project_id:'other'},{file_name:'other.pdf'},{file_type:'text/plain'},{file_size:bytes.length+1}])assert.throws(()=>readVaultFile({...row,...a,...change},env));
});
test('explicit legacy rows remain readable but invalid legacy metadata is denied',()=>{
 assert.deepEqual(readVaultFile({...row,file_data:bytes,storage_version:0},env),bytes);
 assert.throws(()=>readVaultFile({...row,file_data:bytes,storage_version:0,file_iv:Buffer.alloc(12)},env));
 assert.throws(()=>readVaultFile({...row,file_data:bytes,storage_version:undefined},env));
});
test('client approval fingerprints the plaintext, not the ciphertext; tampered file fails closed',async()=>{
 const prior=process.env.VAULT_FILE_ENCRYPTION_KEY;process.env.VAULT_FILE_ENCRYPTION_KEY=env.VAULT_FILE_ENCRYPTION_KEY;
 try{
  const encrypted={...row,...encryptVaultFile(row,bytes,env)};let approved;
  const client={query:async(sql,params)=>sql.includes('SELECT id,')?{rows:[encrypted]}:(approved=params,{rows:[]})};
  await approvePlanningFiles(client,{projectId:row.project_id,selectedFileIds:['ui'],projectData:{files:[{id:'ui',systemFileId:row.id}]}});
  assert.equal(approved[5],crypto.createHash('sha256').update(bytes).digest('hex'));
  const scope={projectId:row.project_id,organizationId:'org-testing-123',jobId:'job-1',fileId:row.id};
  const record={...encrypted,approved_name:row.file_name,approved_size:bytes.length,approved_sha256:approved[5]};
  const pool={query:async()=>({rows:[record]})};
  assert.deepEqual((await getApprovedPlanningFile(pool,scope)).data,bytes);
  record.file_data=Buffer.alloc(bytes.length);
  await assert.rejects(getApprovedPlanningFile(pool,scope),e=>e.code==='FILE_CHANGED');
 }finally{if(prior===undefined)delete process.env.VAULT_FILE_ENCRYPTION_KEY;else process.env.VAULT_FILE_ENCRYPTION_KEY=prior}
});
