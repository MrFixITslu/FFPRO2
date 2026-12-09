import {PlanningContractError} from './tiquetPlanningContract.js';
export function requireAuthoritativeTerms(data){
 const terms=data?.tiquet?.finance;
 if(data?.jobFinancials!=null)throw new PlanningContractError('LEGACY_RECONCILIATION','Legacy financial records require reconciliation before using the new ledger.',409);
 if(!terms||!['XCD','USD'].includes(terms.currency)||!Number.isSafeInteger(terms.agreedValueMinor)||terms.agreedValueMinor<0)throw new PlanningContractError('TERMS_REQUIRED','Approved commercial terms require reconciliation.',409);
 return terms;
}

export async function assertAuthoritativeCostEvidence(db,{projectId,organizationId,jobId}){
 const bad=(await db.query("SELECT COUNT(*)::int AS n FROM tiquet_project_cost_receipts c LEFT JOIN project_finance_cost_evidence e ON e.organization_id=c.organization_id AND e.source_system=c.source_system AND e.source_id=c.source_id WHERE c.project_id=$1 AND (c.organization_id<>$2 OR c.job_id<>$3 OR (c.source_system='pos' AND (c.evidence_payload IS NULL OR jsonb_typeof(c.evidence_payload->'raw') IS DISTINCT FROM 'string' OR jsonb_typeof(c.evidence_payload->'signature') IS DISTINCT FROM 'string' OR c.category<>'materials')) OR (c.source_system='reviewed' AND (e.source_id IS NULL OR c.category NOT IN ('labour','contractors','expenses','overheads') OR (c.source_id LIKE 'tiquet-labour-%' AND (c.category<>'labour' OR c.currency<>'XCD' OR c.evidence_payload->>'type' IS DISTINCT FROM 'tiquet-reviewed-labour-v1' OR jsonb_typeof(c.evidence_payload->'proof') IS DISTINCT FROM 'string' OR c.evidence_payload->'snapshot'->>'sourceId' IS DISTINCT FROM c.source_id OR c.evidence_payload->'snapshot'->>'organizationId' IS DISTINCT FROM c.organization_id OR c.evidence_payload->'snapshot'->>'jobId' IS DISTINCT FROM c.job_id OR c.evidence_payload->'snapshot'->>'projectId' IS DISTINCT FROM c.project_id::text OR c.evidence_payload->'snapshot'->>'amountMinor' IS DISTINCT FROM c.amount_minor::text)))) OR c.source_system NOT IN ('pos','reviewed'))",[projectId,organizationId,jobId])).rows[0];
 if(Number(bad.n)!==0)throw new PlanningContractError('COST_EVIDENCE_REQUIRED','Unverified legacy cost receipts require reconciliation.',409);
}
