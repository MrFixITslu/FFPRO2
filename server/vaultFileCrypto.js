import crypto from 'node:crypto';

const VERSION=1;
const failure=()=>Object.assign(new Error('Vault file integrity or key verification failed'),{status:503});
function keyFor(id,env){
 const raw=env.VAULT_FILE_ENCRYPTION_KEY;
 if(typeof raw!=='string'||! /^[A-Za-z0-9+/]{43}=$/.test(raw))throw failure();
 const key=Buffer.from(raw,'base64');
 if(key.length!==32||key.toString('base64')!==raw)throw failure();
 if(typeof id!=='string'||! /^[0-9a-f-]{36}$/i.test(id))throw failure();
 return Buffer.from(crypto.hkdfSync('sha256',key,Buffer.from('v79-ffpro-vault-v1'),Buffer.from(id),32));
}
function aad({id,project_id,file_name,file_type,file_size}){
 const size=Number(file_size);
 if(!Number.isSafeInteger(size)||size<0||typeof file_name!=='string'||typeof file_type!=='string')throw failure();
 return Buffer.from(JSON.stringify([VERSION,id,project_id??null,file_name,file_type,size]));
}
export function encryptVaultFile(row,bytes,env=process.env){
 if(!Buffer.isBuffer(bytes)||bytes.length!==Number(row.file_size))throw failure();
 const iv=crypto.randomBytes(12);
 const cipher=crypto.createCipheriv('aes-256-gcm',keyFor(row.id,env),iv);
 cipher.setAAD(aad(row));
 const file_data=Buffer.concat([cipher.update(bytes),cipher.final()]);
 return {file_data,storage_version:VERSION,file_iv:iv,file_auth_tag:cipher.getAuthTag()};
}
export function readVaultFile(row,env=process.env){
 if(!Buffer.isBuffer(row.file_data))throw failure();
 // Transitional compatibility: existing rows are explicitly version 0.
 // Migration must be completed and legacy support retired before release.
 if(row.storage_version===0){
  if(row.file_iv!=null||row.file_auth_tag!=null||row.file_data.length!==Number(row.file_size))throw failure();
  return row.file_data;
 }
 if(row.storage_version!==VERSION||!Buffer.isBuffer(row.file_iv)||row.file_iv.length!==12||!Buffer.isBuffer(row.file_auth_tag)||row.file_auth_tag.length!==16)throw failure();
 try{
  const decipher=crypto.createDecipheriv('aes-256-gcm',keyFor(row.id,env),row.file_iv);
  decipher.setAAD(aad(row));decipher.setAuthTag(row.file_auth_tag);
  const bytes=Buffer.concat([decipher.update(row.file_data),decipher.final()]);
  if(bytes.length!==Number(row.file_size))throw failure();
  return bytes;
 }catch{throw failure();}
}
