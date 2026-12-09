import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {businessVaultScope,ensureBusinessVaultSchema,reserveOrganizationVaultQuota,validatedVaultCategory,nextBusinessFileVersion} from '../server/vaultBusinessScope.js';
import {migrateVaultOwnership} from '../server/vaultOwnershipMigration.js';
import {migrateVaultBatch} from '../server/vaultFileMigration.js';
import {encryptVaultFile,readVaultFile} from '../server/vaultFileCrypto.js';
const require=createRequire(import.meta.url);
const {Pool}=require('pg');
// Hard guard: only the disposable loopback database, never production.
const port=Number(process.env.V79_QA_PORT);
if(!Number.isInteger(port)||port<1024||!process.env.V79_QA_PASSWORD||process.env.V79_QA_DISPOSABLE!=='yes')throw Error('Disposable QA database required');
const pool=new Pool({host:'127.0.0.1',port,database:'vaultqa',user:'vaultqa',password:process.env.V79_QA_PASSWORD,ssl:false,connectionTimeoutMillis:5000,statement_timeout:5000,max:5});
const P=crypto.randomUUID(),P2=crypto.randomUUID(),A=crypto.randomUUID(),B=crypto.randomUUID(),V=crypto.randomUUID(),F=crypto.randomUUID(),F2=crypto.randomUUID();
const org='qa-org-1',env={VAULT_FILE_ENCRYPTION_KEY:crypto.randomBytes(32).toString('base64'),MAX_ORGANIZATION_VAULT_BYTES:'100',VAULT_MIGRATION_WRITE_APPROVED:'yes'};
const bytes=Buffer.from('existing business document');
try{
 const db=(await pool.query('SELECT current_database() AS db,current_user AS username')).rows[0];
 assert.deepEqual(db,{db:'vaultqa',username:'vaultqa'});
 await pool.query(`CREATE TABLE users(id uuid PRIMARY KEY,hub_organization_id text);
 CREATE TABLE project_members(project_id uuid,user_id uuid REFERENCES users(id) ON DELETE CASCADE,role text,PRIMARY KEY(project_id,user_id));
 CREATE TABLE tiquet_planning_links(project_id uuid PRIMARY KEY,organization_id text,state text);
 CREATE TABLE system_files(id uuid PRIMARY KEY,user_id uuid REFERENCES users(id) ON DELETE CASCADE,project_id text,file_name text,file_type text,file_size bigint,file_data bytea,storage_version smallint NOT NULL DEFAULT 0,file_iv bytea,file_auth_tag bytea);
 CREATE TABLE tiquet_planning_shared_files(file_id uuid REFERENCES system_files(id) ON DELETE RESTRICT,approved_sha256 text,approved_size bigint);`);
 await ensureBusinessVaultSchema(pool);
 await ensureBusinessVaultSchema(pool);
 await pool.query('INSERT INTO users VALUES($1,$4),($2,$5),($3,$4)',[A,B,V,org,'qa-org-2']);
 await pool.query("INSERT INTO tiquet_planning_links VALUES($1,$3,'in-planning'),($2,$3,'closed')",[P,P2,org]);
 await pool.query("INSERT INTO project_members VALUES($1,$2,'editor'),($1,$3,'editor'),($1,$4,'viewer'),($5,$2,'editor')",[P,A,B,V,P2]);
 assert.equal((await businessVaultScope(pool,P,A,{write:true})).organizationId,org);
 await assert.rejects(businessVaultScope(pool,P,B),e=>e.status===403);
 await assert.rejects(businessVaultScope(pool,P,V,{write:true}),e=>e.status===403);
 await assert.rejects(businessVaultScope(pool,P2,A,{write:true}),e=>e.status===403);
 assert.equal((await businessVaultScope(pool,P,V)).role,'viewer');
 assert.equal(await businessVaultScope(pool,crypto.randomUUID(),A),null);
 assert.throws(()=>validatedVaultCategory('anything-else'));
 await pool.query('INSERT INTO system_files(id,user_id,project_id,file_name,file_type,file_size,file_data) VALUES($1,$2,$3,$4,$5,$6,$7)',[F,A,P,'evidence.txt','text/plain',bytes.length,bytes]);
 await pool.query('INSERT INTO tiquet_planning_shared_files VALUES($1,$2,$3)',[F,crypto.createHash('sha256').update(bytes).digest('hex'),bytes.length]);
 assert.deepEqual(await migrateVaultOwnership(pool,{env}),{pending:1,migrated:0});
 assert.deepEqual(await migrateVaultOwnership(pool,{write:true,env}),{pending:1,migrated:1});
 assert.deepEqual(await migrateVaultOwnership(pool,{write:true,env}),{pending:0,migrated:0});
 const owned=(await pool.query('SELECT user_id,vault_uploaded_by,vault_organization_id FROM system_files WHERE id=$1',[F])).rows[0];
 assert.deepEqual(owned,{user_id:null,vault_uploaded_by:A,vault_organization_id:org});
 assert.equal((await migrateVaultBatch(pool,{env})).checked,1);
 assert.equal((await migrateVaultBatch(pool,{write:true,env})).migrated,1);
 const migrated=(await pool.query('SELECT * FROM system_files WHERE id=$1',[F])).rows[0];
 assert.notDeepEqual(migrated.file_data,bytes);
 assert.deepEqual(readVaultFile(migrated,env),bytes);
 const run=async(id)=>{
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   const scope=await businessVaultScope(c,P,A,{write:true,lock:true});
   await reserveOrganizationVaultQuota(c,scope,50,env);
   const data=Buffer.alloc(50,1),row={id,project_id:P,file_name:'new.txt',file_type:'text/plain',file_size:50};
   const enc=encryptVaultFile(row,data,env);
   await c.query('INSERT INTO system_files(id,project_id,file_name,file_type,file_size,file_data,storage_version,file_iv,file_auth_tag,vault_organization_id,vault_uploaded_by,vault_category) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[id,P,row.file_name,row.file_type,50,enc.file_data,enc.storage_version,enc.file_iv,enc.file_auth_tag,org,A,'technical-documentation']);
   await c.query('COMMIT');return 'accepted';
  }catch(e){await c.query('ROLLBACK');if(e.status===413)return 'quota-denied';throw e}finally{c.release()}
 };
 assert.deepEqual((await Promise.all([run(F2),run(crypto.randomUUID())])).sort(),['accepted','quota-denied']);
 // Preserve a single immutable revision chain, reject unrelated predecessor and forks.
 const root=(await pool.query("SELECT id FROM system_files WHERE vault_category='technical-documentation'")).rows[0].id;
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  const scope=await businessVaultScope(c,P,A,{write:true,lock:true});
  const revision=await nextBusinessFileVersion(c,{scope,projectId:P,previousFileId:root,category:'invoices-payments'});
  assert.deepEqual(revision,{version:2,previousFileId:root,category:'technical-documentation'});
  const id=crypto.randomUUID();
  await c.query('INSERT INTO system_files(id,project_id,file_name,file_type,file_size,file_data,vault_organization_id,vault_category,vault_version,vault_previous_file_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,P,'revision.txt','text/plain',0,Buffer.alloc(0),org,revision.category,revision.version,root]);
  await assert.rejects(nextBusinessFileVersion(c,{scope,projectId:P,previousFileId:root}),e=>e.status===409);
  await assert.rejects(nextBusinessFileVersion(c,{scope,projectId:P2,previousFileId:root}),e=>e.status===403);
  await c.query('ROLLBACK');
 }finally{c.release()}
 await pool.query('DELETE FROM users WHERE id=$1',[A]);
 assert.equal(Number((await pool.query('SELECT count(*) AS n FROM system_files WHERE vault_organization_id=$1',[org])).rows[0].n),2);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM tiquet_planning_shared_files WHERE file_id=$1',[F])).rows[0].n,1);
 console.log('VAULT_POSTGRES_PASS: tenant mismatch denied, viewer/closed writes denied, organisation migration idempotent, encrypted legacy bytes and approved fingerprint preserved, concurrent quota enforced, immutable revision lineage, uploader deletion retains company files');
}finally{await pool.end()}
