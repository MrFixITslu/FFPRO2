import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

const path='/api/platform/workspace-search';
const id=v=>typeof v==='string'&&/^[A-Za-z0-9._:@-]{1,180}$/.test(v);
const lineage=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function createWorkspaceSearch({db,secret,checkSession,checkEntitlement,now=Date.now}){
  return async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(typeof secret!=='string'||secret.length<32||!checkSession||!checkEntitlement)
      return res.status(503).json({error:'Search unavailable'});
    const time=req.get('x-v79-timestamp'),sig=req.get('x-v79-signature');
    if(req.method!=='POST'||req.originalUrl!==path||req.get('x-v79-service-id')!=='v79-hub-search'||
       !Buffer.isBuffer(req.rawBody)||req.rawBody.length>4096||!/^\d{13}$/.test(time||'')||
       Math.abs(now()-Number(time))>30000||!lineage(sig))return res.status(401).json({error:'Search unavailable'});
    const canonical=['POST',path,time,createHash('sha256').update(req.rawBody).digest('hex')].join('\n');
    if(!timingSafeEqual(createHmac('sha256',secret).update(canonical).digest(),Buffer.from(sig,'hex')))
      return res.status(401).json({error:'Search unavailable'});
    try{
      const b=JSON.parse(req.rawBody.toString('utf8'));
      if(!b||Object.keys(b).sort().join('|')!=='hubSessionId|organizationId|query|requestId|scopedUserId'||
        !id(b.organizationId)||!id(b.scopedUserId)||!id(b.requestId)||!lineage(b.hubSessionId)||
        typeof b.query!=='string'||b.query.trim().length<2||b.query.length>100||/[\x00-\x1f\x7f]/.test(b.query))
        return res.status(400).json({error:'Search unavailable'});
      const identity={organizationId:b.organizationId,scopedUserId:b.scopedUserId,hubSessionId:b.hubSessionId};
      const live=async()=>await checkEntitlement(identity)===true&&await checkSession(identity)===true;
      if(!await live())return res.status(403).json({error:'Search unavailable'});
      const readActor=async()=>{
        const rows=(await db.query("SELECT id FROM users WHERE hub_organization_id=$1 AND hub_user_id=$2 LIMIT 2",[b.organizationId,b.scopedUserId])).rows;
        return rows.length===1?rows[0]:null;
      };
      const actor=await readActor();
      if(!actor)return res.status(403).json({error:'Search unavailable'});
      // Membership AND owner's organisation must match. No user_data decryption,
      // balances, costs or financial fields are exposed by this endpoint.
      const q=b.query.trim();
      const search=async()=> (await db.query(
        "SELECT p.id,p.name FROM projects p JOIN project_members m ON m.project_id=p.id JOIN users o ON o.id=p.owner_id WHERE m.user_id=$1 AND m.role IN ('owner','editor','viewer') AND o.hub_organization_id=$2 AND o.hub_user_id IS NOT NULL AND (lower(p.id::text)=lower($3) OR strpos(lower(p.name),lower($3))>0) ORDER BY p.updated_at DESC,p.id LIMIT 10",
        [actor.id,b.organizationId,q])).rows;
      const initial=await search();
      const current=await readActor();
      if(!current||current.id!==actor.id||!await live())return res.status(403).json({error:'Search unavailable'});
      // Re-read membership after remote checks rather than returning stale shares.
      const rows=await search();
      const seen=new Set(initial.map(p=>String(p.id)));
      return res.json({requestId:b.requestId,tenantId:b.organizationId,scopedUserId:b.scopedUserId,
        results:rows.filter(p=>seen.has(String(p.id))).map(p=>({type:'project',id:String(p.id),label:String(p.name).slice(0,500),reference:String(p.id)}))});
    }catch{return res.status(503).json({error:'Search unavailable'});}
  };
}
