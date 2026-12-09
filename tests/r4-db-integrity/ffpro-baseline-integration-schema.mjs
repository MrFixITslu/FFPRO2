// Exact schema initializer function bodies from ec22868; synthetic query-only harness.
export async function initTiquetPlanningSchema(pool) {
  if (!pool) throw new PlanningContractError('DATABASE_REQUIRED','PostgreSQL required.',503);
  await pool.query(
    'CREATE TABLE IF NOT EXISTS tiquet_planning_links ('+
    'organization_id TEXT NOT NULL, tiquet_job_id TEXT NOT NULL, event_id TEXT NOT NULL UNIQUE,'+
    'fingerprint TEXT NOT NULL, project_id UUID NOT NULL UNIQUE REFERENCES projects(id) ON DELETE RESTRICT,'+
    'finance_owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,'+
    "state TEXT NOT NULL DEFAULT 'in-planning',"+
    'created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),'+
    'PRIMARY KEY(organization_id,tiquet_job_id),'+
    "CONSTRAINT chk_tiquet_plan_state CHECK (state IN ('in-planning','review-ready','closed'))"+
    '); CREATE INDEX IF NOT EXISTS idx_tiquet_planning_owner ON tiquet_planning_links(finance_owner_id,state);'
  );
  await pool.query(
    'CREATE TABLE IF NOT EXISTS tiquet_planning_callbacks ('+
    'project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE RESTRICT,'+
    'organization_id TEXT NOT NULL,tiquet_job_id TEXT NOT NULL,'+
    'event_id TEXT NOT NULL UNIQUE,'+
    "status TEXT NOT NULL DEFAULT 'pending',"+
    'attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at TIMESTAMPTZ,'+
    'lease_until TIMESTAMPTZ, delivered_at TIMESTAMPTZ,last_error TEXT,'+
    'created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),'+
    "CONSTRAINT chk_tiquet_callback_status CHECK (status IN ('pending','sending','retry','sent','permanent'))"+
    ');'
  );
  await ensurePlanningFileGrantsSchema(pool);
  await initProjectCosts(pool);
  await initCommercialStage(pool);
}

export async function ensurePlanningFileGrantsSchema(pool){
  if(!pool)throw new PlanningContractError('DATABASE_REQUIRED','PostgreSQL required.',503);
  await pool.query(
    'CREATE TABLE IF NOT EXISTS tiquet_planning_shared_files ('+
    'project_id UUID NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,'+
    'file_id UUID NOT NULL REFERENCES system_files(id) ON DELETE RESTRICT,'+
    'approved_name TEXT NOT NULL,approved_type TEXT NOT NULL,'+
    'approved_size BIGINT NOT NULL,approved_sha256 TEXT NOT NULL,'+
    'approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),'+
    'PRIMARY KEY(project_id,file_id))'
  );
}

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

export async function initCommercialStage(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS tiquet_project_commercial_stage(
   project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE RESTRICT,
   organization_id TEXT NOT NULL,job_id TEXT NOT NULL,revision BIGINT NOT NULL,
   fingerprint TEXT NOT NULL,payload JSONB NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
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
