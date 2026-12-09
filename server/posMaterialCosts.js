import crypto from 'node:crypto';
import {PlanningContractError as E} from './tiquetPlanningContract.js';
import {insertAuthoritativeMaterial} from './tiquetProjectCosts.js';
import {requireAuthoritativeTerms} from './financeAuthority.js';
const ident={test:value=>typeof value==='string' && /^[A-Za-z0-9:._-]{1,180}$/.test(value)};
function fail(code,message,status=400){throw new E(code,message,status)}
function decimal(value){
 if(typeof value!=='string'||!/^\d{1,12}(\.\d{1,4})?$/.test(value))fail('INVALID_COST','Invalid recorded cost or quantity.');
 const [a,b='']=value.split('.');return BigInt(a)*10000n+BigInt(b.padEnd(4,'0'));
}
export function parseMaterialEvent(raw){
 let e;try{e=JSON.parse(raw)}catch{fail('INVALID','Invalid event JSON.')}
 if(!e||!ident.test(e.id||'')||!ident.test(e.tenantId||'')||e.eventType!=='technician.stock_used'||e.aggregateType!=='TechnicianUsage'||!ident.test(e.aggregateId||'')||!Number.isFinite(Date.parse(e.occurredAt)))fail('INVALID','Invalid material event.');
 const d=e.data;
 if(!d||!ident.test(d.jobReference||'')||!ident.test(d.productVariantId||'')||!['XCD','USD'].includes(d.currency))fail('INVALID','Invalid material identity or currency.');
 const quantity=decimal(d.quantity),unitCost=decimal(d.unitCost);
 if(quantity<=0n)fail('INVALID_COST','Quantity must be positive.');
 if(d.costBasis!=='recorded-fifo-v1'||!Array.isArray(d.costLayers)||!d.costLayers.length||d.costLayers.length>100)fail('INVALID_COST','Complete recorded FIFO cost evidence is required.');
 const layerIds=new Set();let layerQuantity=0n,layerTotal=0n;
 for(const layer of d.costLayers){
  if(!layer||!ident.test(layer.layerId)||!ident.test(layer.sourceId)||!ident.test(layer.sourceType)||layerIds.has(layer.layerId))fail('INVALID_COST','Invalid or repeated cost layer.');
  layerIds.add(layer.layerId);
  const q=decimal(layer.quantity),u=decimal(layer.unitCost);
  if(q<=0n)fail('INVALID_COST','Cost layer quantity must be positive.');
  layerQuantity+=q;layerTotal+=q*u;
 }
 if(layerQuantity!==quantity||unitCost!==(layerTotal+quantity/2n)/quantity)fail('INVALID_COST','Recorded FIFO cost layers do not reconcile.');
 const minor=(layerTotal+500000n)/1000000n;
 if(typeof d.totalCostMinor!=='string'||!/^\d{1,12}$/.test(d.totalCostMinor)||minor!==BigInt(d.totalCostMinor)||minor>100000000000n)fail('INVALID_COST','Recorded material cost does not reconcile.');
 if(!Array.isArray(d.serialNumberIds)||d.serialNumberIds.length>100||d.serialNumberIds.some(x=>!ident.test(x))||new Set(d.serialNumberIds).size!==d.serialNumberIds.length||!Array.isArray(d.lotAllocations)||d.lotAllocations.length>100)fail('INVALID_ALLOCATION','Invalid material traceability.');
 if(d.serialNumberIds.length&&BigInt(d.serialNumberIds.length)*10000n!==quantity)fail('INVALID_ALLOCATION','Serial quantity does not reconcile.');
 const lotIds=new Set();let lotQuantity=0n;
 for(const lot of d.lotAllocations){if(!ident.test(lot.lotId||'')||lotIds.has(lot.lotId))fail('INVALID_ALLOCATION','Duplicate or invalid lot.');lotIds.add(lot.lotId);const q=decimal(lot.quantity);if(q<=0n)fail('INVALID_ALLOCATION','Invalid lot quantity.');lotQuantity+=q}
 if(d.lotAllocations.length&&lotQuantity!==quantity)fail('INVALID_ALLOCATION','Lot quantity does not reconcile.');
 const digest=crypto.createHash('sha256').update(raw).digest('hex');
 const hex=crypto.createHash('sha256').update('pos-material:'+e.tenantId+':'+e.id).digest('hex');
 const eventId=hex.slice(0,8)+'-'+hex.slice(8,12)+'-4'+hex.slice(13,16)+'-8'+hex.slice(17,20)+'-'+hex.slice(20,32);
 return {event:e,digest,command:{type:'cost',eventId,currency:d.currency,category:'materials',amountMinor:Number(minor),reference:'pos:'+e.aggregateId,description:'POS recorded usage '+e.aggregateId+'; source SHA256 '+digest}};
}
export function verifyMaterialSignature(raw,signature,secret){
 if(typeof secret!=='string'||secret.length<32||typeof signature!=='string'||! /^[0-9a-f]{64}$/i.test(signature))return false;
 const expected=crypto.createHmac('sha256',secret).update(raw).digest();return crypto.timingSafeEqual(expected,Buffer.from(signature,'hex'));
}
function materialCredential(env,tenantId,organizationId){
 let credentials;
 try{
  credentials=JSON.parse(env.POS_JOB_COST_TENANT_CREDENTIALS_JSON||'{}');
  if(!credentials||typeof credentials!=='object'||Array.isArray(credentials))throw Error('invalid');
  const rows=Object.entries(credentials);
  if(rows.some(([tenant,c])=>!ident.test(tenant)||!c||!ident.test(c.organizationId)||typeof c.secret!=='string'||c.secret.length<32)||new Set(rows.map(([,c])=>c.secret)).size!==rows.length)throw Error('invalid');
 }catch{fail('CONFIGURATION','Material tenant credentials unavailable.',503)}
 const credential=ident.test(tenantId)&&Object.hasOwn(credentials,tenantId)?credentials[tenantId]:null;
 return credential&&(!organizationId||credential.organizationId===organizationId)?credential:null;
}
export async function recordMaterialEvent(pool,{raw,organizationId,signature,env=process.env}){
 if(!pool)fail('DATABASE_REQUIRED','PostgreSQL required.',503);
 if(!ident.test(organizationId||''))fail('TENANT_MISMATCH','POS organisation is not configured.',403);
 const {event,digest,command}=parseMaterialEvent(raw);
 const credential=materialCredential(env,event.tenantId,organizationId);
 if(!credential||!verifyMaterialSignature(raw,signature,credential.secret))fail('INVALID_SIGNATURE','POS receipt signature or tenant mismatch.',403);
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const rows=(await client.query("SELECT p.id,p.data,l.state,l.tiquet_job_id FROM projects p JOIN tiquet_planning_links l ON l.project_id=p.id WHERE l.organization_id=$1 AND (l.tiquet_job_id=$2 OR p.data->'tiquet'->>'ticketNumber'=$2) FOR UPDATE OF p,l",[organizationId,event.data.jobReference])).rows;
  if(rows.length!==1)fail('JOB_NOT_FOUND','Job link is missing or ambiguous.',409);
  const row=rows[0],data=typeof row.data==='string'?JSON.parse(row.data):row.data;
  if(data?.tiquet?.organizationId!==organizationId)fail('TENANT_MISMATCH','Project organisation does not match.',403);
  const terms=requireAuthoritativeTerms(data);
  if(terms.currency!==command.currency)fail('CURRENCY_MISMATCH','Material currency does not match approved project.',409);
  const result=await insertAuthoritativeMaterial(client,{projectId:row.id,organizationId,jobId:row.tiquet_job_id,sourceId:event.aggregateId,currency:command.currency,amountMinor:command.amountMinor,fingerprint:digest,evidence:{event,raw,signature},closed:row.state==='closed'});
  await client.query('COMMIT');return {projectId:row.id,...result};

 }catch(e){try{await client.query('ROLLBACK')}catch{}throw e}finally{client.release()}
}
export function createMaterialReceiver({pool,env=process.env}){
 return async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  const raw=Buffer.isBuffer(req.body)?req.body.toString('utf8'):'';
  if(!raw)return res.status(401).json({error:'Invalid POS event signature.'});
  try{
   let identity;
   try{identity=JSON.parse(raw)?.tenantId}catch{}
   const credential=materialCredential(env,identity);
   if(!credential||!verifyMaterialSignature(raw,req.get('x-v79-signature'),credential.secret))return res.status(401).json({error:'Invalid POS event signature.'});
   const parsed=parseMaterialEvent(raw);
   if(req.get('x-v79-event-id')!==parsed.event.id)fail('INVALID','Event header does not match.');
   const organizationId=credential.organizationId;
   const result=await recordMaterialEvent(pool,{raw,organizationId,signature:req.get('x-v79-signature'),env});return res.status(result.duplicate?200:201).json({ok:true,...result});
  }catch(e){if(e instanceof E)return res.status(e.status).json({error:e.message,code:e.code});console.error('[pos-material]',e?.code||e?.name);return res.status(503).json({error:'Material receipt temporarily unavailable.'})}
 };
}

export async function recordReservationMaterial(pool,body,env=process.env){
 const {organizationId,jobId,projectId,approvalId,operationId,receipt}=body||{};
 if(![organizationId,jobId,projectId,approvalId,operationId].every(x=>ident.test(x))||receipt?.action!=='consume'||typeof receipt.materialEventRaw!=='string'||Buffer.byteLength(receipt.materialEventRaw)>128*1024)fail('INVALID','Verified POS reservation receipt required.',422);
 const raw=receipt.materialEventRaw;
 const parsed=parseMaterialEvent(raw);
 const {event,command,digest}=parsed;
 const credential=materialCredential(env,event.tenantId,organizationId);
 if(!credential||credential.organizationId!==organizationId||!verifyMaterialSignature(raw,receipt.materialSignature,credential.secret))fail('INVALID_SIGNATURE','POS receipt signature or tenant mismatch.',403);
 if(event.id!==operationId||event.aggregateId!==operationId||event.data.jobReference!==jobId||event.data.reservationId!==receipt.reservationId||event.data.approvalId!==approvalId||event.data.organizationId!==organizationId||event.data.currency!==receipt.currency||command.amountMinor!==receipt.costMinor||decimal(event.data.quantity)!==decimal(receipt.quantity))fail('INVALID','Reservation receipt and POS evidence do not reconcile.',422);
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  const row=(await c.query('SELECT l.event_id,l.state,p.data FROM tiquet_planning_links l JOIN projects p ON p.id=l.project_id WHERE l.project_id=$1 AND l.organization_id=$2 AND l.tiquet_job_id=$3 FOR UPDATE OF l,p',[projectId,organizationId,jobId])).rows[0];
  if(!row||row.event_id!==approvalId)fail('TENANT_MISMATCH','Approval link mismatch.',403);
  if(requireAuthoritativeTerms(row.data).currency!==command.currency)fail('CURRENCY_MISMATCH','Project currency mismatch.',409);
  const result=await insertAuthoritativeMaterial(c,{projectId,organizationId,jobId,sourceId:operationId,currency:command.currency,amountMinor:command.amountMinor,fingerprint:digest,evidence:{event,raw,signature:receipt.materialSignature},closed:row.state==='closed'});
  await c.query('COMMIT');return {projectId,operationId,recorded:true,...result};
 }catch(e){try{await c.query('ROLLBACK')}catch{}throw e}finally{c.release()}
}
