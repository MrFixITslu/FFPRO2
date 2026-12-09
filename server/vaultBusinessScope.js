const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const vaultCategories=Object.freeze(['proposals-contracts','planning-design','technical-documentation','materials-expenses','delivery-acceptance','invoices-payments','unclassified']);
const denied=()=>Object.assign(new Error('Project vault access denied'),{status:403});
export async function businessVaultScope(db,projectId,userId,{write=false,lock=false}={}){
 if(!db||typeof projectId!=='string'||!UUID.test(projectId))return null;
 const link=(await db.query('SELECT organization_id,state FROM tiquet_planning_links WHERE project_id=$1'+(lock?' FOR SHARE':''),[projectId])).rows[0];
 if(!link)return null;
 const member=(await db.query('SELECT m.role,u.hub_organization_id FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=$1 AND m.user_id=$2'+(lock?' FOR SHARE OF m,u':''),[projectId,userId])).rows[0];
 if(!member||member.hub_organization_id!==link.organization_id||!['owner','editor','viewer'].includes(member.role))throw denied();
 if(write&&(!['owner','editor'].includes(member.role)||link.state==='closed'))throw denied();
 return {organizationId:link.organization_id,role:member.role,state:link.state};
}
export function validatedVaultCategory(category){
 const value=category??'unclassified';
 if(!vaultCategories.includes(value))throw Object.assign(new Error('Invalid vault category'),{status:400,publicMessage:'Select a valid project document category.'});
 return value;
}
export function organizationQuota(env=process.env){
 const n=Number(env.MAX_ORGANIZATION_VAULT_BYTES??250*1024*1024);
 if(!Number.isSafeInteger(n)||n<=0)throw Object.assign(new Error('Organisation vault quota configuration invalid'),{status:503});
 return n;
}
export async function reserveOrganizationVaultQuota(client,scope,bytes,env=process.env){
 if(!Number.isSafeInteger(bytes)||bytes<0)throw Error('Invalid file size');
 // All writers for an organisation use the same transaction-scoped lock.
 await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['vault-org:'+scope.organizationId]);
 // Include legacy files and every retained version, regardless of uploader.
 const used=BigInt((await client.query('SELECT COALESCE(SUM(s.file_size),0) AS bytes FROM system_files s JOIN tiquet_planning_links l ON s.project_id=l.project_id::text WHERE l.organization_id=$1',[scope.organizationId])).rows[0].bytes);
 if(used<0n||used+BigInt(bytes)>BigInt(organizationQuota(env)))throw Object.assign(new Error('Organisation vault quota exceeded'),{status:413,publicMessage:'Your organisation vault quota is full.'});
}
export async function ensureBusinessVaultSchema(db){
 await db.query(`
 ALTER TABLE system_files ADD COLUMN IF NOT EXISTS vault_organization_id TEXT,
 ADD COLUMN IF NOT EXISTS vault_uploaded_by UUID,
 ADD COLUMN IF NOT EXISTS vault_category TEXT NOT NULL DEFAULT 'unclassified',
 ADD COLUMN IF NOT EXISTS vault_version INTEGER NOT NULL DEFAULT 1,
 ADD COLUMN IF NOT EXISTS vault_previous_file_id UUID REFERENCES system_files(id) ON DELETE RESTRICT;
 CREATE UNIQUE INDEX IF NOT EXISTS idx_vault_single_successor ON system_files(vault_previous_file_id) WHERE vault_previous_file_id IS NOT NULL;
 CREATE INDEX IF NOT EXISTS idx_system_files_vault_org ON system_files(vault_organization_id);
 `);
}

export async function nextBusinessFileVersion(client,{scope,projectId,previousFileId,category}){
 if(!previousFileId)return {version:1,previousFileId:null,category:validatedVaultCategory(category)};
 if(!scope||!UUID.test(previousFileId))throw Object.assign(new Error('Invalid previous document version'),{status:400});
 const previous=(await client.query('SELECT id,project_id,vault_organization_id,vault_category,vault_version FROM system_files WHERE id=$1 FOR UPDATE',[previousFileId])).rows[0];
 if(!previous||previous.project_id!==projectId||(previous.vault_organization_id&&previous.vault_organization_id!==scope.organizationId))throw denied();
 const successor=(await client.query('SELECT id FROM system_files WHERE vault_previous_file_id=$1',[previousFileId])).rows[0];
 if(successor)throw Object.assign(new Error('A newer document version already exists'),{status:409,publicMessage:'A newer document version exists. Reopen it before editing.'});
 const version=Number(previous.vault_version);
 if(!Number.isInteger(version)||version<1||version>=2147483647)throw Error('Invalid document version');
 return {version:version+1,previousFileId,category:validatedVaultCategory(previous.vault_category)};
}
