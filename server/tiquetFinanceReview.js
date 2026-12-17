import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import {Router} from './http.js';
import {PlanningContractError} from './tiquetPlanningContract.js';

const PATH='/api/gateway/webhooks/tiquet/finance-review';
const clean=(v,n)=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=n&&!/[\x00-\x1f\x7f]/.test(v);
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
function keyFromSecret(secret){
  if(typeof secret!=='string'||secret.length<32)throw new Error('Finance review secret unavailable');
  return crypto.createHmac('sha256',secret).update('v79:tiquet-finance-review:v1').digest();
}
export function signTiquetFinanceEvent(secret,{timestamp,eventId,body}){
  const canonical=['POST',PATH,String(timestamp),eventId,sha(body)].join('\n');
  return crypto.createHmac('sha256',keyFromSecret(secret)).update(canonical).digest('hex');
}
export function verifyTiquetFinanceEvent(secret,{timestamp,eventId,body,signature,now=Date.now()}){
  if(!/^\d{13}$/.test(String(timestamp))||Math.abs(now-Number(timestamp))>300000||
    !/^[A-Za-z0-9._:-]{12,180}$/.test(String(eventId))||! /^[a-f0-9]{64}$/.test(String(signature)))return false;
  let expected;try{expected=signTiquetFinanceEvent(secret,{timestamp,eventId,body});}catch{return false;}
  const a=Buffer.from(expected,'hex'),b=Buffer.from(signature,'hex');
  return a.length===b.length&&crypto.timingSafeEqual(a,b);
}
export function parseTiquetFinanceEvent(body,headerEventId){
  if(!body||typeof body!=='object'||Array.isArray(body))throw new PlanningContractError('INVALID','Invalid finance review event.');
  const {eventId,revision,organizationId,jobId,projectId,status,reason,occurredAt,source}=body;
  const time=Date.parse(occurredAt);
  if(!clean(eventId,180)||eventId!==headerEventId||!Number.isSafeInteger(revision)||revision<1||
    !clean(organizationId,180)||!clean(jobId,160)||! /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(projectId||'')||
    !['review_required','resolved'].includes(status)||!clean(reason,700)||
    !Number.isFinite(time)||Math.abs(Date.now()-time)>365*86400000||source!=='tiquet')
    throw new PlanningContractError('INVALID','Invalid finance review event.');
  return {...body,occurredAt:new Date(time).toISOString(),fingerprint:sha(JSON.stringify(body))};
}

export async function initTiquetFinanceReviewSchema(pool){
  await pool.query("ALTER TABLE tiquet_planning_links ADD COLUMN IF NOT EXISTS finance_review_status TEXT NOT NULL DEFAULT 'clear'");
  await pool.query('ALTER TABLE tiquet_planning_links ADD COLUMN IF NOT EXISTS finance_review_revision BIGINT NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE tiquet_planning_links ADD COLUMN IF NOT EXISTS finance_review_reason TEXT');
  await pool.query('ALTER TABLE tiquet_planning_links ADD COLUMN IF NOT EXISTS finance_review_event_id TEXT');
  await pool.query('ALTER TABLE tiquet_planning_links ADD COLUMN IF NOT EXISTS finance_review_occurred_at TIMESTAMPTZ');
  await pool.query("CREATE TABLE IF NOT EXISTS tiquet_finance_review_events (event_id TEXT PRIMARY KEY,organization_id TEXT NOT NULL,tiquet_job_id TEXT NOT NULL,project_id UUID NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,revision BIGINT NOT NULL,status TEXT NOT NULL CHECK(status IN ('review_required','resolved')),fingerprint TEXT NOT NULL,received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),stale BOOLEAN NOT NULL DEFAULT FALSE,UNIQUE(organization_id,tiquet_job_id,revision))");
}

export async function applyTiquetFinanceEvent(pool,event){
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const prior=(await client.query('SELECT fingerprint FROM tiquet_finance_review_events WHERE event_id=$1',[event.eventId])).rows[0];
    if(prior){
      if(prior.fingerprint!==event.fingerprint)throw new PlanningContractError('REPLAY_CONFLICT','Conflicting finance event replay.',409);
      await client.query('COMMIT');return {duplicate:true,stale:false};
    }
    const link=(await client.query('SELECT finance_review_revision,finance_review_status FROM tiquet_planning_links WHERE organization_id=$1 AND tiquet_job_id=$2 AND project_id=$3 FOR UPDATE',
      [event.organizationId,event.jobId,event.projectId])).rows[0];
    if(!link)throw new PlanningContractError('NOT_FOUND','Linked Tiquet project not found.',404);
    const current=Number(link.finance_review_revision||0),stale=event.revision<=current;
    const revisionEvent=(await client.query('SELECT event_id FROM tiquet_finance_review_events WHERE organization_id=$1 AND tiquet_job_id=$2 AND revision=$3',[event.organizationId,event.jobId,event.revision])).rows[0];
    if(revisionEvent&&revisionEvent.event_id!==event.eventId)throw new PlanningContractError('REVISION_CONFLICT','Finance review revision already used.',409);
    await client.query('INSERT INTO tiquet_finance_review_events(event_id,organization_id,tiquet_job_id,project_id,revision,status,fingerprint,stale) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [event.eventId,event.organizationId,event.jobId,event.projectId,event.revision,event.status,event.fingerprint,stale]);
    if(stale){await client.query('COMMIT');return {duplicate:false,stale:true,revision:current,status:link.finance_review_status};}
    await client.query('UPDATE tiquet_planning_links SET finance_review_status=$1,finance_review_revision=$2,finance_review_reason=$3,finance_review_event_id=$4,finance_review_occurred_at=$5,updated_at=NOW() WHERE organization_id=$6 AND tiquet_job_id=$7 AND project_id=$8',
      [event.status,event.revision,event.reason,event.eventId,event.occurredAt,event.organizationId,event.jobId,event.projectId]);
    const metadata={financeReviewStatus:event.status,financeReviewRevision:event.revision,
      financeReviewReason:event.reason,financeReviewEventId:event.eventId,financeReviewOccurredAt:event.occurredAt};
    await client.query("UPDATE projects SET data=jsonb_set(COALESCE(data,'{}'::jsonb),'{tiquet}',COALESCE(data->'tiquet','{}'::jsonb)||$1::jsonb,true),version=version+1,updated_at=NOW() WHERE id=$2",
      [JSON.stringify(metadata),event.projectId]);
    await client.query('COMMIT');
    return {duplicate:false,stale:false,revision:event.revision,status:event.status};
  }catch(error){try{await client.query('ROLLBACK')}catch{}throw error;}
  finally{client.release();}
}

export function createTiquetFinanceReviewRouter({pool,secret}){
  const router=Router();
  const limiter=rateLimit({windowMs:60000,max:30,standardHeaders:true,legacyHeaders:false});
  router.post('/tiquet/finance-review',limiter,async(req,res)=>{
    const timestamp=req.get('X-Tiquet-Finance-Timestamp');
    const eventId=req.get('X-Tiquet-Finance-Event');
    const signature=req.get('X-Tiquet-Finance-Signature');
    const body=JSON.stringify(req.body||{});
    if(!verifyTiquetFinanceEvent(secret,{timestamp,eventId,body,signature}))
      return res.status(401).json({error:'Unauthorised finance review event.'});
    try{
      const event=parseTiquetFinanceEvent(req.body,eventId);
      const result=await applyTiquetFinanceEvent(pool,event);
      return res.status(200).json({ok:true,...result});
    }catch(error){
      if(error instanceof PlanningContractError)return res.status(error.status).json({error:error.code});
      console.error('[FFPRO Tiquet Finance Review] event failed:',error?.code||error?.name||'unknown');
      return res.status(503).json({error:'Finance review event unavailable.'});
    }
  });
  return router;
}
