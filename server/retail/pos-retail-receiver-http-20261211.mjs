// Default-off receiver HTTP adapter. Explicit tenant-bound operator configuration;
// no production credentials or actual chart of accounts included.
import {authenticateRetail,receiveFinance,receiveMarketing,FINANCE_SCHEMA,MARKETING_SCHEMA} from './pos-retail-receiver-candidate-v2-20261211.mjs';
const id=v=>typeof v==='string'&&/^[A-Za-z0-9:._@-]{1,180}$/.test(v);
const validSecret=v=>typeof v==='string'&&v.length>=32&&!/change[-_ ]?me|replace[-_ ]?with/i.test(v);
const need=(v,m)=>{if(!v)throw Error(m)};
function configFor(env,recipient){
 const prefix=recipient==='ffpro-retail'?'V79_FFPRO_RETAIL':'V79_MARKETING_RETAIL';
 const enabled=env[prefix+'_ENABLED']==='1';
 if(!enabled)return null;
 const rows=JSON.parse(env[prefix+'_CREDENTIALS_JSON']||'[]');
 need(Array.isArray(rows)&&rows.length>0,'Retail receiver credential configuration required');
 const tenants=new Map(),orgs=new Set(),secrets=new Set();
 for(const row of rows){
  need(row&&id(row.tenantId)&&id(row.organizationId)&&id(row.scopedUserId)&&validSecret(row.secret)&&row.enabled===true,'Invalid retail receiver mapping');
  need(!tenants.has(row.tenantId)&&!orgs.has(row.organizationId)&&!secrets.has(row.secret),'Duplicate retail receiver mapping');
  need(![env.V79_PLATFORM_SHARED_SECRET,env.V79_FFPRO_LAUNCH_SECRET,env.V79_MARKETING_LAUNCH_SECRET,env.V79_MARKETING_WORKSPACE_SEARCH_SECRET,env.V79_FFPRO_WORKSPACE_SEARCH_SECRET].includes(row.secret),'Retail signing secret must be separate');
  tenants.set(row.tenantId,{tenantId:row.tenantId,organizationId:row.organizationId,scopedUserId:row.scopedUserId,secret:row.secret,enabled:true,recipient});
  orgs.add(row.organizationId);secrets.add(row.secret);
 }
 const policies=new Map();
 if(recipient==='ffpro-retail'){
  const list=JSON.parse(env.V79_FFPRO_RETAIL_APPROVED_POLICIES_JSON||'[]');
  need(Array.isArray(list)&&list.length>0,'Approved retail accounting policies required');
  for(const policy of list){
   const row=tenants.get(policy?.tenantId);
   need(row&&row.organizationId===policy.organizationId&&policy.approved===true&&id(policy.version)&&['XCD','USD'].includes(policy.currency),'Invalid approved policy identity');
   const k=JSON.stringify([policy.tenantId,policy.currency]);
   need(!policies.has(k),'Duplicate accounting policy');policies.set(k,policy);
  }
 }
 return {credentialFor:(tenant,r)=>r===recipient?tenants.get(tenant):null,policyFor:async(_db,org,tenant,currency)=>{const x=policies.get(JSON.stringify([tenant,currency]));return x?.organizationId===org?x:null}};
}
export async function installFinanceRetail({pool,env=process.env,checkEntitlement}){
 const c=configFor(env,'ffpro-retail');
 if(!c)return null;
 need(pool&&typeof checkEntitlement==='function','Retail finance requires PostgreSQL and signed Hub entitlement checks');
 const db=await pool.connect();
 try{await db.query('BEGIN');await db.query(FINANCE_SCHEMA);await db.query('COMMIT')}catch(e){try{await db.query('ROLLBACK')}catch{}throw e}finally{db.release()}
 async function ownerExists(db,org,owner){const rows=(await db.query('SELECT id FROM users WHERE hub_organization_id=$1 AND hub_user_id=$2 AND hub_finance_owner=TRUE LIMIT 2',[org,owner])).rows;return rows.length===1}
 return createHandler({recipient:'ffpro-retail',config:c,checkEntitlement,
  checkLocalOwner:({organizationId,scopedUserId})=>ownerExists(pool,organizationId,scopedUserId),
  receive:({raw,signature},identity)=>receiveFinance(pool,{raw,signature,...c,organizationExists:(tx,org)=>ownerExists(tx,org,identity.scopedUserId)})});
}
export function installMarketingRetail({db,env=process.env,checkEntitlement}){
 const c=configFor(env,'marketing-retail');
 if(!c)return null;
 need(db&&typeof checkEntitlement==='function','Retail Marketing requires SQLite and signed Hub entitlement checks');
 db.exec('BEGIN IMMEDIATE');try{db.exec(MARKETING_SCHEMA);db.exec('COMMIT')}catch(e){try{db.exec('ROLLBACK')}catch{}throw e}
 return createHandler({recipient:'marketing-retail',config:c,checkEntitlement,
  checkLocalOwner:({organizationId,scopedUserId})=>db.prepare("SELECT u.id FROM users u JOIN businesses b ON b.id=u.business_id WHERE b.hub_organization_id=? AND u.hub_user_id=? AND u.role='BUSINESS_OWNER' LIMIT 2").all(organizationId,scopedUserId).length===1,
  receive:({raw,signature})=>receiveMarketing(db,{raw,signature,...c})});
}
function createHandler({recipient,config,checkEntitlement,checkLocalOwner,receive}){
 return async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  const raw=Buffer.isBuffer(req.body)?req.body.toString('utf8'):Buffer.isBuffer(req.rawBody)?req.rawBody.toString('utf8'):'';
  const signature=req.get('x-v79-signature');
  let auth;
  try{
   auth=authenticateRetail(raw,signature,config.credentialFor,recipient);
   need(req.get('x-v79-event-id')===auth.e.eventId,'Wrong event header');
  }catch{return res.status(401).json({error:'Invalid retail event.'})}
  try{
   const identity={organizationId:auth.c.organizationId,scopedUserId:auth.c.scopedUserId};
   if(!await checkLocalOwner(identity)||await checkEntitlement(identity)!==true)return res.status(403).json({error:'Retail destination unavailable.'});
   const result=await receive({raw,signature},identity);
   res.setHeader('x-v79-retail-ack-signature',result.signature);
   return res.status(result.body.disposition==='duplicate'?200:201).json(result.body);
  }catch{return res.status(503).json({error:'Retail event requires retry or reconciliation.'})}
 }
}
