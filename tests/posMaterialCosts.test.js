import test from 'node:test';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {parseMaterialEvent,verifyMaterialSignature,createMaterialReceiver} from '../server/posMaterialCosts.js';
const event=()=>({id:'outbox-12345',tenantId:'pos-tenant',eventType:'technician.stock_used',aggregateType:'TechnicianUsage',aggregateId:'usage-12345',occurredAt:'2026-11-25T10:00:00Z',data:{jobReference:'TI-12345',productVariantId:'variant-12345',quantity:'2',unitCost:'10.125',costBasis:'recorded-fifo-v1',costLayers:[{layerId:'layer-1',sourceId:'receipt-1',sourceType:'GOODS_RECEIPT',quantity:'2',unitCost:'10.125'}],totalCostMinor:'2025',currency:'XCD',serialNumberIds:['serial-1','serial-2'],lotAllocations:[]}});
test('recorded unit cost and serial provenance reconcile exactly',()=>{const p=parseMaterialEvent(JSON.stringify(event()));assert.equal(p.command.amountMinor,2025);assert.equal(p.command.category,'materials')});
test('rounded fractional lot costing uses integer decimal arithmetic',()=>{const e=event();Object.assign(e.data,{quantity:'0.0001',unitCost:'50',costLayers:[{layerId:'layer-1',sourceId:'receipt-1',sourceType:'GOODS_RECEIPT',quantity:'0.0001',unitCost:'50'}],totalCostMinor:'1',serialNumberIds:[],lotAllocations:[{lotId:'lot-1',quantity:'0.0001'}]});assert.equal(parseMaterialEvent(JSON.stringify(e)).command.amountMinor,1)});
test('rejects cost inflation, negative quantities, mismatched or duplicate serials',()=>{for(const change of [{totalCostMinor:'9999'},{quantity:'-1'},{serialNumberIds:['serial-1']},{serialNumberIds:['serial-1','serial-1']}]){const e=event();Object.assign(e.data,change);assert.throws(()=>parseMaterialEvent(JSON.stringify(e)))}});
test('rejects mismatched, negative and duplicate lot allocations',()=>{for(const lots of [[{lotId:'lot1',quantity:'1'}],[{lotId:'lot1',quantity:'-2'}],[{lotId:'lot1',quantity:'1'},{lotId:'lot1',quantity:'1'}]]){const e=event();e.data.serialNumberIds=[];e.data.lotAllocations=lots;assert.throws(()=>parseMaterialEvent(JSON.stringify(e)))}});
test('HMAC covers original bytes, refuses missing/short secrets and tampered content',()=>{const raw=JSON.stringify(event()),secret='x'.repeat(40),sig=crypto.createHmac('sha256',secret).update(raw).digest('hex');assert.ok(verifyMaterialSignature(raw,sig,secret));assert.ok(!verifyMaterialSignature(raw+' ',sig,secret));assert.ok(!verifyMaterialSignature(raw,sig,'x'));assert.ok(!verifyMaterialSignature(raw,'garbage',secret))});
test('unmapped tenant is denied before any database access',async()=>{const raw=JSON.stringify(event()),secret='x'.repeat(40),sig=crypto.createHmac('sha256',secret).update(raw).digest('hex');let status;const res={setHeader(){},status(n){status=n;return this},json(){return this}};await createMaterialReceiver({pool:{connect(){throw Error('must not access DB')}},env:{POS_JOB_COST_TENANT_CREDENTIALS_JSON:'{}'}})({body:Buffer.from(raw),get:n=>n==='x-v79-signature'?sig:'outbox-12345'},res);assert.equal(status,401)});

test('tenant A signing key cannot authenticate tenant B or share a signing key',async()=>{
 const a='a'.repeat(40),b='b'.repeat(40),e=event();e.tenantId='tenant-b';
 const raw=JSON.stringify(e),sig=crypto.createHmac('sha256',a).update(raw).digest('hex');
 let status,accessed=false;
 const res={setHeader(){},status(n){status=n;return this},json(){return this}};
 const pool={connect(){accessed=true;throw Error('must not access DB')}};
 const request={body:Buffer.from(raw),get:n=>n==='x-v79-signature'?sig:e.id};
 const mapping={'tenant-a':{organizationId:'org-a',secret:a},'tenant-b':{organizationId:'org-b',secret:b}};
 await createMaterialReceiver({pool,env:{POS_JOB_COST_TENANT_CREDENTIALS_JSON:JSON.stringify(mapping)}})(request,res);
 assert.equal(status,401);assert.equal(accessed,false);
 mapping['tenant-b'].secret=a;
 await createMaterialReceiver({pool,env:{POS_JOB_COST_TENANT_CREDENTIALS_JSON:JSON.stringify(mapping)}})(request,res);
 assert.equal(status,503);assert.equal(accessed,false);
});

test('mixed FIFO layers reconcile exact cost, not rounded weighted unit cost',()=>{
 const e=event();
 Object.assign(e.data,{quantity:'3',unitCost:'1.0033',totalCostMinor:'301',serialNumberIds:[],costLayers:[{layerId:'a',sourceId:'r1',sourceType:'GOODS_RECEIPT',quantity:'1',unitCost:'1.01'},{layerId:'b',sourceId:'r2',sourceType:'GOODS_RECEIPT',quantity:'2',unitCost:'1'}]});
 assert.equal(parseMaterialEvent(JSON.stringify(e)).command.amountMinor,301);
 for(const change of [{costBasis:'catalogue-fallback'},{costLayers:[]},{unitCost:'1.0034'},{costLayers:[e.data.costLayers[0],e.data.costLayers[0]]}]){
  assert.throws(()=>parseMaterialEvent(JSON.stringify({...e,data:{...e.data,...change}})));
 }
});
