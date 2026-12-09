import {createHash} from 'node:crypto';
import {verifyLabourReceipt} from './actual-labour-receipt.mjs';
import {PlanningContractError} from './tiquetPlanningContract.js';
import {requireAuthoritativeTerms,assertAuthoritativeCostEvidence} from './financeAuthority.js';
export const COST_CATEGORIES=['materials','labour','contractors','expenses','overheads'];
const manual=COST_CATEGORIES.slice(1);
const reject=(message,status=409)=>{throw new PlanningContractError('FINANCE_REVIEW',message,status)};
const minor=v=>Number.isSafeInteger(v)&&v>=0;
const bounded=(v,n)=>typeof v==='string'&&v.trim().length>0&&v.length<=n;
const exact=(b,keys)=>b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).sort().join(',')===keys.slice().sort().join(',');
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function validateFinanceAction(b){
 if(!b||!['budget','cost','coverage','linked-labour'].includes(b.action)||!bounded(b.evidence,500)||!['XCD','USD'].includes(b.currency))reject('Evidence, currency and valid finance action required',422);
 if(b.action==='linked-labour'){
  if(!exact(b,['action','evidence','currency','receipt'])||b.currency!=='XCD'||!bounded(b.receipt,4096))reject('Signed reviewed labour receipt required',422);
 }else if(b.action==='budget'){
  if(!exact(b,['action','evidence','currency','amountMinor','expectedRevision'])||!minor(b.amountMinor)||!minor(b.expectedRevision))reject('Invalid budget review',422);
 }else if(b.action==='cost'){
  if(!exact(b,['action','evidence','currency','amountMinor','category','sourceId'])||!minor(b.amountMinor)||b.amountMinor===0||!manual.includes(b.category)||!bounded(b.sourceId,180)||!/^[A-Za-z0-9:_-]+$/.test(b.sourceId)||b.sourceId.startsWith('tiquet-labour-'))reject('Unique documented non-material cost required',422);
 }else if(!exact(b,['action','evidence','currency','category','expectedDigest'])||!COST_CATEGORIES.includes(b.category)||!/^[a-f0-9]{64}$/.test(b.expectedDigest||''))reject('Review current category costs before attesting coverage',422);
 return b;
}
export function costCoverageDigests(rows){
 return Object.fromEntries(COST_CATEGORIES.map(category=>[category,digest(rows.filter(r=>r.category===category).map(r=>[r.source_system,r.source_id,String(r.amount_minor),r.currency,r.fingerprint]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))]));
}
export async function initFinanceReview(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS project_finance_budget_reviews(
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,revision BIGINT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK(amount_minor>=0),currency TEXT NOT NULL,evidence TEXT NOT NULL,
  reviewed_by UUID NOT NULL REFERENCES users(id),reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(project_id,revision));
 CREATE TABLE IF NOT EXISTS project_finance_cost_evidence(
  organization_id TEXT NOT NULL,source_system TEXT NOT NULL,source_id TEXT NOT NULL,
  evidence TEXT NOT NULL,reviewed_by UUID NOT NULL REFERENCES users(id),reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(organization_id,source_system,source_id),
  FOREIGN KEY(organization_id,source_system,source_id) REFERENCES tiquet_project_cost_receipts(organization_id,source_system,source_id) ON DELETE RESTRICT);
 CREATE TABLE IF NOT EXISTS project_finance_coverage(
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,category TEXT NOT NULL,
  cost_digest TEXT NOT NULL,evidence TEXT NOT NULL,reviewed_by UUID NOT NULL REFERENCES users(id),
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),PRIMARY KEY(project_id,category));
 `);
}
export async function reviewProjectFinance(pool,{projectId,userId,body,labourReceiptSecret=process.env.V79_ACTUAL_LABOUR_RECEIPT_SECRET,now=()=>Date.now()}){
 const b=validateFinanceAction(body),tx=await pool.connect();
 try{
  await tx.query('BEGIN');
  const l=(await tx.query(("SELECT l.organization_id,l.tiquet_job_id,l.state,p.data"+(b.action==='linked-labour'?",l.event_id,l.finance_owner_id,u.hub_user_id":"")+" FROM tiquet_planning_links l JOIN projects p ON p.id=l.project_id JOIN project_members m ON m.project_id=p.id JOIN users u ON u.id=m.user_id WHERE p.id=$1 AND m.user_id=$2 AND m.role='owner' AND u.hub_finance_owner=TRUE AND u.hub_organization_id=l.organization_id FOR UPDATE OF l,p FOR SHARE OF m,u"),[projectId,userId])).rows[0];
  if(!l)reject('Authorised project finance owner required',403);
  if(l.state==='closed')reject('Closed project financials are locked');
  if(requireAuthoritativeTerms(l.data).currency!==b.currency)reject('Project currency mismatch');
  if(b.action==='budget'){
   if(l.state==='closed')reject('Closed project budget is locked');
   const prior=(await tx.query("SELECT revision FROM project_finance_budget_reviews WHERE project_id=$1 ORDER BY revision DESC LIMIT 1",[projectId])).rows[0];
   const revision=Number(prior?.revision||0);
   if(revision!==b.expectedRevision)reject('Budget changed; review again');
   await tx.query("INSERT INTO project_finance_budget_reviews(project_id,revision,amount_minor,currency,evidence,reviewed_by) VALUES($1,$2,$3,$4,$5,$6)",[projectId,revision+1,b.amountMinor,b.currency,b.evidence.trim(),userId]);
  }else if(b.action==='linked-labour'){
   let receipt;try{receipt=verifyLabourReceipt(b.receipt,labourReceiptSecret,now());}catch{reject('Linked labour receipt unavailable, invalid or expired',403);}
   if(receipt.organizationId!==l.organization_id||receipt.jobId!==l.tiquet_job_id||receipt.projectId!==projectId||receipt.approvalId!==l.event_id||receipt.ownerHubUserId!==l.hub_user_id||l.finance_owner_id!==userId)reject('Linked labour receipt does not match the authorised project owner',403);
   const fp=digest([projectId,l.tiquet_job_id,'labour',receipt.amountMinor,'XCD',receipt.sourceId,receipt,b.evidence.trim()]);
   const prior=(await tx.query("SELECT fingerprint FROM tiquet_project_cost_receipts WHERE organization_id=$1 AND source_system='reviewed' AND source_id=$2",[l.organization_id,receipt.sourceId])).rows[0];
   if(prior&&prior.fingerprint!==fp)reject('Cost reference already used with different details');
   if(!prior){
    await tx.query("INSERT INTO tiquet_project_cost_receipts(project_id,organization_id,job_id,source_system,source_id,category,currency,amount_minor,fingerprint,evidence_payload) VALUES($1,$2,$3,'reviewed',$4,'labour','XCD',$5,$6,$7::jsonb)",[projectId,l.organization_id,l.tiquet_job_id,receipt.sourceId,receipt.amountMinor,fp,JSON.stringify({type:'tiquet-reviewed-labour-v1',snapshot:receipt,proof:b.receipt})]);
    await tx.query("INSERT INTO project_finance_cost_evidence(organization_id,source_system,source_id,evidence,reviewed_by) VALUES($1,'reviewed',$2,$3,$4)",[l.organization_id,receipt.sourceId,b.evidence.trim(),userId]);
   }
  }else if(b.action==='cost'){
   const fp=digest([projectId,l.tiquet_job_id,b.category,b.amountMinor,b.currency,b.sourceId,b.evidence.trim()]);
   const prior=(await tx.query("SELECT fingerprint FROM tiquet_project_cost_receipts WHERE organization_id=$1 AND source_system='reviewed' AND source_id=$2",[l.organization_id,b.sourceId])).rows[0];
   if(prior&&prior.fingerprint!==fp)reject('Cost reference already used with different details');
   if(!prior){
    await tx.query("INSERT INTO tiquet_project_cost_receipts(project_id,organization_id,job_id,source_system,source_id,category,currency,amount_minor,fingerprint) VALUES($1,$2,$3,'reviewed',$4,$5,$6,$7,$8)",[projectId,l.organization_id,l.tiquet_job_id,b.sourceId,b.category,b.currency,b.amountMinor,fp]);
    await tx.query("INSERT INTO project_finance_cost_evidence(organization_id,source_system,source_id,evidence,reviewed_by) VALUES($1,'reviewed',$2,$3,$4)",[l.organization_id,b.sourceId,b.evidence.trim(),userId]);
   }
  }else{
   const stage=(await tx.query("SELECT payload FROM tiquet_project_commercial_stage WHERE project_id=$1 AND organization_id=$2 AND job_id=$3",[projectId,l.organization_id,l.tiquet_job_id])).rows[0]?.payload;
   if(stage?.stage!=='Paid')reject('Final cost coverage requires accepted delivery and full settlement');
   await assertAuthoritativeCostEvidence(tx,{projectId,organizationId:l.organization_id,jobId:l.tiquet_job_id});
   const rows=(await tx.query("SELECT source_system,source_id,category,currency,amount_minor,fingerprint FROM tiquet_project_cost_receipts WHERE project_id=$1 AND organization_id=$2 AND job_id=$3",[projectId,l.organization_id,l.tiquet_job_id])).rows;
   if(costCoverageDigests(rows)[b.category]!==b.expectedDigest)reject('Cost records changed; refresh and review');
   await tx.query("INSERT INTO project_finance_coverage(project_id,category,cost_digest,evidence,reviewed_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(project_id,category) DO UPDATE SET cost_digest=EXCLUDED.cost_digest,evidence=EXCLUDED.evidence,reviewed_by=EXCLUDED.reviewed_by,reviewed_at=NOW()",[projectId,b.category,b.expectedDigest,b.evidence.trim(),userId]);
  }
  await tx.query('COMMIT');return {recorded:true};
 }catch(e){try{await tx.query('ROLLBACK')}catch{}throw e}finally{tx.release()}
}
