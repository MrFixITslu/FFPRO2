import crypto from 'node:crypto';
import {encryptVaultFile,readVaultFile} from './vaultFileCrypto.js';

const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');

// A bounded transaction; callers must explicitly select a non-production
// database for rehearsal and keep the encrypted recovery backup and key.
// Never log file contents or encryption material.
export async function migrateVaultBatch(pool,{afterId=null,limit=10,write=false,env=process.env}={}){
 if(!Number.isInteger(limit)||limit<1||limit>25)throw Error('Invalid migration batch size');
 if(afterId!==null&&(typeof afterId!=='string'||! /^[0-9a-f-]{36}$/i.test(afterId)))throw Error('Invalid migration cursor');
 if(write!==true&&write!==false)throw Error('Explicit migration mode required');
 if(write&&env.VAULT_MIGRATION_WRITE_APPROVED!=='yes')throw Error('Vault migration writes not authorised');
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query("SET LOCAL lock_timeout = '5s'");
  const {rows}=await client.query(
   'SELECT id,project_id,file_name,file_type,file_size,file_data,storage_version,file_iv,file_auth_tag FROM system_files WHERE storage_version=0 AND ($1::uuid IS NULL OR id>$1::uuid) ORDER BY id LIMIT $2'+(write?' FOR UPDATE':''),[afterId,limit]);
  for(const row of rows){
   if(row.storage_version!==0)throw Error('Legacy row changed');
   const original=readVaultFile(row,env);
   const fingerprint=sha(original);
   const grants=await client.query('SELECT approved_sha256,approved_size FROM tiquet_planning_shared_files WHERE file_id=$1',[row.id]);
   if(grants.rows.some(g=>g.approved_sha256!==fingerprint||Number(g.approved_size)!==original.length))throw Error('Existing approval fingerprint mismatch; migration stopped');
   const encoded=encryptVaultFile(row,original,env);
   if(!readVaultFile({...row,...encoded},env).equals(original))throw Error('Encryption round-trip mismatch');
   if(write){
    const changed=await client.query('UPDATE system_files SET file_data=$2,storage_version=$3,file_iv=$4,file_auth_tag=$5 WHERE id=$1 AND storage_version=0',[row.id,encoded.file_data,encoded.storage_version,encoded.file_iv,encoded.file_auth_tag]);
    if(changed.rowCount!==1)throw Error('Legacy row changed during migration');
   }
  }
  await client.query(write?'COMMIT':'ROLLBACK');
  return {checked:rows.length,migrated:write?rows.length:0,nextCursor:rows.at(-1)?.id??null,mode:write?'write':'dry-run'};
 }catch(error){
  try{await client.query('ROLLBACK')}catch{}
  throw error;
 }finally{client.release()}
}
