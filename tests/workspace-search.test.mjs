import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
const secret='synthetic-search-fixture-key-not-for-production';
const now=()=>1796920000000;
const path='/api/platform/workspace-search';
const body={organizationId:'org-a',scopedUserId:'user-a',hubSessionId:'a'.repeat(64),query:'fixture',requestId:'req-a'};
function request(payload=body,signatureOverride){
 const rawBody=Buffer.from(JSON.stringify(payload)),time=String(now());
 const canonical=['POST',path,time,createHash('sha256').update(rawBody).digest('hex')].join('\n');
 const headers={'x-v79-timestamp':time,'x-v79-service-id':'v79-hub-search','x-v79-signature':signatureOverride??createHmac('sha256',secret).update(canonical).digest('hex')};
 return {method:'POST',originalUrl:path,rawBody,get:name=>headers[name]};
}
function response(){return {code:200,setHeader(){},status(code){this.code=code;return this;},json(value){this.value=value;return this;}};}
import {createWorkspaceSearch} from '../server/workspace-search.mjs';
async function invoke({active=true,entitled=true,shared=true,revoked=false,req=request()}={}){
 let reads=0,projectReads=0;
 const db={async query(sql,args){
   if(sql.startsWith('SELECT id FROM users')){reads++;assert.deepEqual(args,['org-a','user-a']);return {rows:[{id:'local-a'}]};}
   projectReads++;assert.match(sql,/m.user_id=\$1/);assert.match(sql,/o.hub_organization_id=\$2/);
   assert.deepEqual(args,['local-a','org-a','fixture']);
   return {rows:shared&&!(revoked&&projectReads>1)?[{id:'project-a',name:'fixture project'}]:[]};
 }};
 const res=response();
 await createWorkspaceSearch({db,secret,now,checkEntitlement:async()=>entitled,checkSession:async()=>active})(req,res);
 return {res,reads,projectReads};
}
test('only shared project metadata in exact owner organisation',async()=>{
 const {res}=await invoke();assert.equal(res.code,200);
 assert.deepEqual(res.value.results,[{type:'project',id:'project-a',label:'fixture project',reference:'project-a'}]);
});
test('unshared and revoked project access disclose no results',async()=>{
 for(const options of [{shared:false},{revoked:true}]){const {res}=await invoke(options);assert.deepEqual(res.value.results,[]);}
});
test('inactive session or wrong signature cannot query projects',async()=>{
 for(const options of [{active:false},{entitled:false},{req:request(body,'b'.repeat(64))}]){
  const {res,projectReads}=await invoke(options);assert.notEqual(res.code,200);assert.equal(projectReads,0);
 }
});
