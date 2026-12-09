import crypto from "node:crypto";
// Only the authoritative linked PostgreSQL project can emit task observations.
// Never include task text, financial fields, notes, customer contact or file IDs.
export async function queueLinkedProjectProgress(client,project){
 const link=(await client.query(
  "SELECT l.organization_id,l.tiquet_job_id,l.finance_owner_id,l.event_id,u.hub_organization_id FROM tiquet_planning_links l JOIN users u ON u.id=l.finance_owner_id WHERE l.project_id=$1 AND l.finance_owner_id=$2",
  [project.id,project.owner_id])).rows[0];
 if(!link||link.organization_id!==link.hub_organization_id||!Number.isSafeInteger(project.version)||project.version<1)return;
 const tasks=project.data?.tasks;
 const valid=Array.isArray(tasks)&&tasks.length<=2000&&tasks.every(t=>typeof t?.id==="string"&&t.id.length>0&&t.id.length<=180&&typeof t.text==="string"&&t.text.length<=4000&&typeof t.completed==="boolean")&&new Set(tasks.map(t=>t.id)).size===tasks.length;
 const scopeDigest=valid?crypto.createHash("sha256").update(JSON.stringify(tasks.map(t=>[t.id,t.text]).sort((a,b)=>a[0].localeCompare(b[0])))).digest("hex"):"0".repeat(64);
 const payload={projectId:project.id,jobId:link.tiquet_job_id,approvalId:link.event_id,revision:project.version,scopeDigest,valid,taskCount:valid?tasks.length:0,completedCount:valid?tasks.filter(t=>t.completed).length:0};
 const observedAt=new Date(project.updated_at).toISOString(),eventId="project.progress:"+project.id+":"+project.version;
 await client.query("INSERT INTO platform_event_outbox (id,user_id,event_type,occurred_at,payload_json,status,attempts,next_attempt_at,created_at,hub_organization_id) VALUES ($1,$2,'project.progress',$3,$4::jsonb,'pending',0,$3,$3,$5) ON CONFLICT(id) DO NOTHING",[eventId,link.finance_owner_id,observedAt,JSON.stringify(payload),link.organization_id]);
}
