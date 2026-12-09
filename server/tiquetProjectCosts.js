import {settledRevenue} from './tiquetCommercialStage.js';
import {initFinanceReview,costCoverageDigests} from './projectFinanceReview.js';
import {PlanningContractError} from './tiquetPlanningContract.js';
import {projectProfitability} from './jobProfitability.js';
import {createHash} from 'node:crypto';
import {requireAuthoritativeTerms,assertAuthoritativeCostEvidence} from './financeAuthority.js';
const id=/^[A-Za-z0-9:_-]{1,180}$/;
const minor=v=>Number.isSafeInteger(v)&&v>=0;
const reject=(message,status=409)=>{throw new PlanningContractError('COST_RECONCILIATION',message,status);};
export async function initProjectCosts(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS tiquet_project_cost_receipts(
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  organization_id TEXT NOT NULL,job_id TEXT NOT NULL,source_system TEXT NOT NULL,source_id TEXT NOT NULL,
  category TEXT NOT NULL,currency TEXT NOT NULL,amount_minor BIGINT NOT NULL CHECK(amount_minor>=0),
  fingerprint TEXT NOT NULL,evidence_payload JSONB,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(organization_id,source_system,source_id)
 ); ALTER TABLE tiquet_project_cost_receipts ADD COLUMN IF NOT EXISTS evidence_payload JSONB; CREATE INDEX IF NOT EXISTS idx_tiquet_cost_project ON tiquet_project_cost_receipts(project_id)`);
 await initFinanceReview(pool);
}
// Single authoritative write path for both POS-originated and reservation receipts.
export async function insertAuthoritativeMaterial(tx,{projectId,organizationId,jobId,sourceId,currency,amountMinor,fingerprint,evidence,closed}){
 const args=[organizationId,sourceId];
 const existing=(await tx.query("SELECT project_id,job_id,fingerprint FROM tiquet_project_cost_receipts WHERE organization_id=$1 AND source_system='pos' AND source_id=$2",args)).rows[0];
 if(existing){
  if(existing.project_id!==projectId||existing.job_id!==jobId||existing.fingerprint!==fingerprint)reject('Conflicting POS receipt');
  return {duplicate:true};
 }
 if(closed)reject('Closed project cannot accept costs');
 if(!minor(amountMinor)||!['XCD','USD'].includes(currency)||!evidence)reject('Complete material evidence required',422);
 const added=await tx.query("INSERT INTO tiquet_project_cost_receipts(project_id,organization_id,job_id,source_system,source_id,category,currency,amount_minor,fingerprint,evidence_payload) VALUES($1,$2,$3,'pos',$4,'materials',$5,$6,$7,$8::jsonb) ON CONFLICT(organization_id,source_system,source_id) DO NOTHING RETURNING source_id",[projectId,organizationId,jobId,sourceId,currency,amountMinor,fingerprint,JSON.stringify(evidence)]);
 if(!added.rows.length)reject('Concurrent receipt conflict; retry for reconciliation');
 return {duplicate:false};
}
// Shared authoritative read; callers own the repeatable-read transaction.
export async function projectCostSummaryInTransaction(tx,projectId,userId){
 const row=(await tx.query("SELECT l.organization_id,l.tiquet_job_id,l.state,p.data,(m.role='owner' AND u.hub_finance_owner=TRUE AND u.hub_organization_id=l.organization_id) AS can_review FROM tiquet_planning_links l JOIN projects p ON p.id=l.project_id JOIN project_members m ON m.project_id=p.id JOIN users u ON u.id=m.user_id WHERE p.id=$1 AND m.user_id=$2 AND m.role IN ('owner','editor') AND u.hub_organization_id=l.organization_id",[projectId,userId])).rows[0];
 if(!row)reject('Project unavailable',404);
 const finance=requireAuthoritativeTerms(row.data);
 await assertAuthoritativeCostEvidence(tx,{projectId,organizationId:row.organization_id,jobId:row.tiquet_job_id});
 const costs=(await tx.query('SELECT source_system,source_id,category,currency,amount_minor,fingerprint FROM tiquet_project_cost_receipts WHERE project_id=$1 AND organization_id=$2 AND job_id=$3',[projectId,row.organization_id,row.tiquet_job_id])).rows;
 const stage=(await tx.query("SELECT payload FROM tiquet_project_commercial_stage WHERE project_id=$1 AND organization_id=$2 AND job_id=$3",[projectId,row.organization_id,row.tiquet_job_id])).rows[0]?.payload;
 const budget=(await tx.query("SELECT revision,amount_minor FROM project_finance_budget_reviews WHERE project_id=$1 ORDER BY revision DESC LIMIT 1",[projectId])).rows[0];
 const digests=costCoverageDigests(costs);
 const reviews=(await tx.query("SELECT category,cost_digest FROM project_finance_coverage WHERE project_id=$1",[projectId])).rows;
 const completeCategories=reviews.filter(r=>digests[r.category]===r.cost_digest).map(r=>r.category);
 const budgetMinor=budget?Number(budget.amount_minor):finance.budgetMinor??null;
 const recognizedRevenueMinor=settledRevenue(stage,finance.agreedValueMinor);
 const result={state:completeCategories.length===5&&recognizedRevenueMinor!==null&&budgetMinor!==null?'verified':'partial',canReview:Boolean(row.can_review&&row.state!=='closed'),budgetRevision:Number(budget?.revision||0),coverageDigests:digests,completeCategories,commercialStage:row.state==='closed'?'Closed':stage?.stage||null,paidMinor:stage?.paidMinor??null,settlement:stage?.settlement??null,depositMinor:stage?stage.depositMinor:finance.depositMinor,budgetMinor,costReferences:costs.map(c=>({sourceSystem:c.source_system,sourceId:c.source_id,category:c.category,amountMinor:Number(c.amount_minor),fingerprint:c.fingerprint})),...projectProfitability({organizationId:row.organization_id,jobId:row.tiquet_job_id,currency:finance.currency,agreedValueMinor:finance.agreedValueMinor,recognizedRevenueMinor,completeCategories:budgetMinor===null?[]:completeCategories,costs:costs.map(c=>({organizationId:row.organization_id,jobId:row.tiquet_job_id,sourceSystem:c.source_system,sourceId:c.source_id,category:c.category,currency:c.currency,amountMinor:Number(c.amount_minor),approved:true}))})};
 return result;
}

export async function projectCostSummary(pool,projectId,userId){
 const tx=await pool.connect();
 try{
  await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const result=await projectCostSummaryInTransaction(tx,projectId,userId);
  await tx.query('COMMIT');return result;
 }catch(e){try{await tx.query('ROLLBACK')}catch{}throw e}finally{tx.release()}
}
