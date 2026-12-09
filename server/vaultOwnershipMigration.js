export async function migrateVaultOwnership(pool,{write=false,env=process.env}={}){
 if(write!==true&&write!==false)throw Error('Explicit migration mode required');
 if(write&&env.VAULT_MIGRATION_WRITE_APPROVED!=='yes')throw Error('Vault ownership migration writes not authorised');
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query("SET LOCAL lock_timeout = '5s'");
  const mismatched=(await client.query('SELECT count(*)::int AS n FROM system_files s JOIN tiquet_planning_links l ON s.project_id=l.project_id::text LEFT JOIN users u ON u.id=s.user_id WHERE (s.user_id IS NOT NULL AND u.hub_organization_id IS DISTINCT FROM l.organization_id) OR (s.vault_organization_id IS NOT NULL AND s.vault_organization_id IS DISTINCT FROM l.organization_id)')).rows[0].n;
  if(Number(mismatched)!==0)throw Error('Unverified vault ownership; reconciliation required');
  const pending=(await client.query('SELECT count(*)::int AS n FROM system_files s JOIN tiquet_planning_links l ON s.project_id=l.project_id::text WHERE s.user_id IS NOT NULL OR s.vault_organization_id IS NULL')).rows[0].n;
  let migrated=0;
  if(write){
   const result=await client.query('UPDATE system_files s SET vault_organization_id=l.organization_id,vault_uploaded_by=COALESCE(s.vault_uploaded_by,s.user_id),user_id=NULL FROM tiquet_planning_links l WHERE s.project_id=l.project_id::text AND (s.user_id IS NOT NULL OR s.vault_organization_id IS NULL) AND (s.user_id IS NULL OR EXISTS (SELECT 1 FROM users u WHERE u.id=s.user_id AND u.hub_organization_id=l.organization_id)) AND (s.vault_organization_id IS NULL OR s.vault_organization_id=l.organization_id)');
   migrated=result.rowCount;
   if(migrated!==Number(pending))throw Error('Vault ownership changed; migration rolled back');
  }
  await client.query(write?'COMMIT':'ROLLBACK');
  return {pending:Number(pending),migrated};
 }catch(e){try{await client.query('ROLLBACK')}catch{}throw e}finally{client.release()}
}
