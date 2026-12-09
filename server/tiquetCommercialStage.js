import {createHash} from 'node:crypto';
import {PlanningContractError} from './tiquetPlanningContract.js';
import {requireAuthoritativeTerms} from './financeAuthority.js';
const stages=['Approved','In Progress','Awaiting Acceptance','Invoiced','Paid'];
const id=/^[A-Za-z0-9:_-]{1,180}$/;
const minor=n=>Number.isSafeInteger(n)&&n>=0;
const instant=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&Date.parse(x)<=Date.now()+60000;
const reject=(message,status=409)=>{throw new PlanningContractError('COMMERCIAL_STAGE',message,status)};
// The Tiquet planning service is the trusted source of approved adjustment
// evidence. Verify the cumulative arithmetic and prevent receipt regression.
export function checkedSettlement(value,agreed,paid){
 if(value===undefined)return null;
 if(!value||typeof value!=='object'||Array.isArray(value))reject('Invalid settlement evidence',422);
 const {grossMinor,refundMinor,creditMinor,adjustmentRevision,paidMinor,invoiceMinor,overpaidMinor,outstandingMinor,status}=value;
 if(![grossMinor,refundMinor,creditMinor,adjustmentRevision,paidMinor,invoiceMinor,overpaidMinor,outstandingMinor].every(minor)||refundMinor>grossMinor||creditMinor>agreed||paidMinor!==paid||paidMinor!==grossMinor-refundMinor||invoiceMinor!==agreed-creditMinor||overpaidMinor!==Math.max(0,paidMinor-invoiceMinor)||outstandingMinor!==Math.max(0,invoiceMinor-paidMinor)||status!==(paidMinor===invoiceMinor?'settled':paidMinor>invoiceMinor?'overpayment':'outstanding')||((refundMinor>0||creditMinor>0)!==(adjustmentRevision>0)))reject('Settlement evidence does not reconcile',422);
 return {grossMinor,refundMinor,creditMinor,adjustmentRevision,paidMinor,invoiceMinor,overpaidMinor,outstandingMinor,status};
}
export function settledRevenue(payload,agreed){
 if(payload?.stage!=='Paid')return null;
 if(payload.settlement)return payload.settlement.status==='settled'?payload.settlement.invoiceMinor:null;
 // Preserve legacy exact settlements, not unreviewed overpayments.
 return payload.paidMinor===agreed?agreed:null;
}
export async function initCommercialStage(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS tiquet_project_commercial_stage(
   project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE RESTRICT,
   organization_id TEXT NOT NULL,job_id TEXT NOT NULL,revision BIGINT NOT NULL,
   fingerprint TEXT NOT NULL,payload JSONB NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
}
export async function recordCommercialStage(pool,body){
 const {organizationId,jobId,projectId,approvalId,stage,currency,agreedValueMinor,paidMinor,depositPolicy,depositMinor,acceptedAt,invoiceIssuedAt,revision}=body||{};
 const settlement=checkedSettlement(body?.settlement,agreedValueMinor,paidMinor);
 if(![organizationId,jobId,projectId,approvalId].every(v=>typeof v==='string'&&id.test(v))||
  !stages.includes(stage)||!['XCD','USD'].includes(currency)||!minor(agreedValueMinor)||!minor(paidMinor)||!Number.isSafeInteger(revision)||revision<1||
  !['review_pending','twenty_percent','waived'].includes(depositPolicy)||
  (depositPolicy==='review_pending'?depositMinor!==null:depositMinor!==(depositPolicy==='waived'?0:Math.round(agreedValueMinor/5)))||
  (acceptedAt!==null&&!instant(acceptedAt))||(invoiceIssuedAt!==null&&!instant(invoiceIssuedAt))||
  (['Invoiced','Paid'].includes(stage)&&(!instant(acceptedAt)||(agreedValueMinor>0&&!instant(invoiceIssuedAt))))||
  (['Invoiced','Paid'].includes(stage)&&depositPolicy==='review_pending')||(stage==='Paid'&&(settlement?settlement.status==='outstanding'&&settlement.adjustmentRevision===0:paidMinor<agreedValueMinor)))reject('Unverified commercial stage',422);
 const payload={organizationId,jobId,projectId,approvalId,stage,currency,agreedValueMinor,paidMinor,depositPolicy,depositMinor,acceptedAt,invoiceIssuedAt,...(settlement?{settlement}: {})};
 const fp=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
 const tx=await pool.connect();
 try{
  await tx.query('BEGIN');
  const l=(await tx.query("SELECT l.event_id,l.state,p.data FROM tiquet_planning_links l JOIN projects p ON p.id=l.project_id WHERE l.project_id=$1 AND l.organization_id=$2 AND l.tiquet_job_id=$3 FOR UPDATE OF l,p",[projectId,organizationId,jobId])).rows[0];
  if(!l||l.event_id!==approvalId)reject('Project approval scope mismatch',403);
  const finance=requireAuthoritativeTerms(l.data);
  if(finance.currency!==currency||finance.agreedValueMinor!==agreedValueMinor||(finance.depositPolicy!=='review_pending'&&(finance.depositPolicy!==depositPolicy||finance.depositMinor!==depositMinor)))reject('Project terms require reconciliation');
  const prior=(await tx.query("SELECT revision,fingerprint,payload FROM tiquet_project_commercial_stage WHERE project_id=$1",[projectId])).rows[0];
  if(prior){
   if(Number(prior.revision)>revision)reject('Stale revision');
   if(Number(prior.revision)===revision){if(prior.fingerprint!==fp)reject('Revision conflict');await tx.query('COMMIT');return {projectId,revision,duplicate:true};}
   if(prior.payload.depositPolicy!=='review_pending'&&(prior.payload.depositPolicy!==depositPolicy||prior.payload.depositMinor!==depositMinor))reject('Approved deposit decision cannot change');
   if(prior.payload.acceptedAt&&prior.payload.acceptedAt!==acceptedAt)reject('Acceptance evidence changed');
   if(prior.payload.invoiceIssuedAt&&prior.payload.invoiceIssuedAt!==invoiceIssuedAt)reject('Invoice evidence changed');
   if(stages.indexOf(stage)<stages.indexOf(prior.payload.stage))reject('Commercial reversal requires reconciliation');
   if(settlement){
    const a=prior.payload.settlement||{grossMinor:prior.payload.paidMinor,refundMinor:0,creditMinor:0,adjustmentRevision:0};
    if(settlement.grossMinor<a.grossMinor||settlement.refundMinor<a.refundMinor||settlement.creditMinor<a.creditMinor||settlement.adjustmentRevision<a.adjustmentRevision||((settlement.refundMinor!==a.refundMinor||settlement.creditMinor!==a.creditMinor)&&settlement.adjustmentRevision<=a.adjustmentRevision))reject('Settlement history cannot regress');
   }else if(prior.payload.settlement||paidMinor<prior.payload.paidMinor)reject('Commercial reversal requires reconciliation');
  }
  if(l.state==='closed'&&(!settlement||prior?.payload.stage!=='Paid'||stage!=='Paid'))reject('Closed project operational evidence is locked');
  await tx.query("INSERT INTO tiquet_project_commercial_stage(project_id,organization_id,job_id,revision,fingerprint,payload) VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(project_id) DO UPDATE SET revision=EXCLUDED.revision,fingerprint=EXCLUDED.fingerprint,payload=EXCLUDED.payload,updated_at=NOW()",[projectId,organizationId,jobId,revision,fp,JSON.stringify(payload)]);
  await tx.query('COMMIT');return {projectId,revision};
 }catch(e){try{await tx.query('ROLLBACK')}catch{}throw e}finally{tx.release()}
}
