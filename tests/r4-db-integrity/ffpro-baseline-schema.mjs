import {waitForDatabaseConnection} from "../../server/database-startup-readiness.mjs";
export async function initializeBaseline(realPool){
let databaseReady;
  // Initialize tables asynchronously
  databaseReady = waitForDatabaseConnection(realPool).then(() => realPool.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto;`)).then(() => {
    return realPool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email VARCHAR(255) UNIQUE NOT NULL,
      username VARCHAR(255),
      password_hash VARCHAR(255),
      display_name VARCHAR(255),
      avatar_url VARCHAR(255),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      last_login_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `).then(() => {
    return realPool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS hub_user_id TEXT,
        ADD COLUMN IF NOT EXISTS hub_organization_id TEXT,
        ADD COLUMN IF NOT EXISTS hub_finance_owner BOOLEAN NOT NULL DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS hub_role TEXT;
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key;
      DROP INDEX IF EXISTS idx_users_hub_user;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_legacy_email
        ON users(email) WHERE hub_organization_id IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_hub_org_email
        ON users(hub_organization_id, email) WHERE hub_organization_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_hub_org_user
        ON users(hub_organization_id, hub_user_id)
        WHERE hub_organization_id IS NOT NULL AND hub_user_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_hub_finance_owner
        ON users(hub_organization_id) WHERE hub_organization_id IS NOT NULL AND hub_finance_owner=TRUE;
    `);
  }).then(() => {
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS oauth_accounts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider VARCHAR(50) NOT NULL,
        provider_user_id VARCHAR(255) NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(provider, provider_user_id)
      );
    `);
  }).then(() => {
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash VARCHAR(64) UNIQUE NOT NULL,
        expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
        used_at TIMESTAMP WITH TIME ZONE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);
  }).then(() => {
    return realPool.query(`CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user ON password_reset_tokens(user_id);`);
  }).then(() => {
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS user_data (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        ciphertext BYTEA NOT NULL,
        iv BYTEA NOT NULL,
        auth_tag BYTEA NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);
  }).then(() => {
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS external_finance_events (
        event_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        external_reference TEXT,
        amount NUMERIC NOT NULL,
        currency TEXT NOT NULL,
        occurred_at TIMESTAMP WITH TIME ZONE NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_external_finance_events_user
        ON external_finance_events(user_id, occurred_at DESC);
    `);
  }).then(() => {
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS platform_event_outbox (
        id TEXT PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        occurred_at TIMESTAMP WITH TIME ZONE NOT NULL,
        payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TIMESTAMP WITH TIME ZONE,
        last_error TEXT,
        sent_at TIMESTAMP WITH TIME ZONE,
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      );
    `);
  }).then(() => {
    return realPool.query(`ALTER TABLE platform_event_outbox ADD COLUMN IF NOT EXISTS hub_organization_id TEXT; CREATE INDEX IF NOT EXISTS idx_platform_event_outbox_pending ON platform_event_outbox(status, next_attempt_at, created_at);`);
  }).then(() => {
    // Shared, multi-user projects (Planning Hub plans that have been shared
    // with collaborators). Kept separate from the per-user encrypted blob
    // above because more than one account needs to read/write this data.
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS projects (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        project_type VARCHAR(50) NOT NULL DEFAULT 'event',
        data JSONB NOT NULL DEFAULT '{}'::jsonb,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);
  }).then(() => {
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS project_members (
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role VARCHAR(20) NOT NULL DEFAULT 'viewer',
        added_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (project_id, user_id)
      );
    `);
  }).then(() => {
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS project_invites (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        email VARCHAR(255) NOT NULL,
        role VARCHAR(20) NOT NULL DEFAULT 'editor',
        invited_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token VARCHAR(64) UNIQUE NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        accepted_at TIMESTAMP WITH TIME ZONE
      );
    `);
  }).then(() => {
    return realPool.query(`
      ALTER TABLE project_invites ADD COLUMN IF NOT EXISTS token_hash VARCHAR(64);
      UPDATE project_invites
         SET token_hash = encode(digest(token, 'sha256'), 'hex')
       WHERE token_hash IS NULL AND token IS NOT NULL;
      UPDATE project_invites
         SET token = token_hash
       WHERE token_hash IS NOT NULL AND token IS DISTINCT FROM token_hash;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_project_invites_token_hash
        ON project_invites(token_hash) WHERE token_hash IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_project_invites_email ON project_invites(LOWER(email));
    `);
  }).then(() => {
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS project_messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        sender_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);
  }).then(() => {
    return realPool.query(`CREATE INDEX IF NOT EXISTS idx_project_messages_project_created ON project_messages(project_id, created_at);`);
  }).then(() => {
    // Encrypted Google OAuth tokens (access + refresh), captured when a user
    // logs in with Google, so features like Gmail Planning Notifications can
    // use the server's own stored grant instead of asking the browser for a
    // second, separate consent every session.
    return realPool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS google_gmail_ciphertext BYTEA,
        ADD COLUMN IF NOT EXISTS google_gmail_iv BYTEA,
        ADD COLUMN IF NOT EXISTS google_gmail_auth_tag BYTEA,
        ADD COLUMN IF NOT EXISTS google_gmail_token_expiry TIMESTAMP WITH TIME ZONE;
    `);
  }).then(() => {
    // Per-user list of permanently dismissed Gmail message IDs, stored as a
    // JSONB array so cross-device sync doesn't need a separate table.
    return realPool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS gmail_dismissed_ids JSONB DEFAULT '[]'::jsonb;
    `);
  }).then(() => {
    // --- Funding Finder ---------------------------------------------------
    // Verified funding/grant opportunities. Written ONLY by the research
    // pipeline (server/services/fundingResearch.js) after AI-extracted data
    // has passed strict schema validation — never from raw model output.
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS funding_opportunities (
        id SERIAL PRIMARY KEY,
        source_url TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        title TEXT NOT NULL,
        funder_name TEXT,
        description TEXT,
        amount_min NUMERIC,
        amount_max NUMERIC,
        currency TEXT,
        deadline DATE,
        eligibility_summary TEXT,
        category TEXT,
        tags JSONB DEFAULT '[]'::jsonb,
        status TEXT NOT NULL DEFAULT 'active',
        first_seen_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        last_verified_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        last_changed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        UNIQUE(content_hash)
      );
    `);
  }).then(() => {
    return realPool.query(`CREATE INDEX IF NOT EXISTS idx_funding_opportunities_status ON funding_opportunities(status);`);
  }).then(() => {
    return realPool.query(`CREATE INDEX IF NOT EXISTS idx_funding_opportunities_deadline ON funding_opportunities(deadline);`);
  }).then(() => {
    return realPool.query(`CREATE INDEX IF NOT EXISTS idx_funding_opportunities_category ON funding_opportunities(category);`);
  }).then(() => {
    // Research job queue — one row per candidate URL discovered by the
    // search/fetch layer, tracked through analysis so failures retry later
    // instead of taking down the main app, and so restarts don't lose work.
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS funding_research_jobs (
        id SERIAL PRIMARY KEY,
        source_url TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        last_error TEXT,
        content_hash TEXT,
        raw_excerpt TEXT,
        next_attempt_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        UNIQUE(source_url)
      );
    `);
  }).then(() => {
    return realPool.query(`CREATE INDEX IF NOT EXISTS idx_funding_jobs_status_next ON funding_research_jobs(status, next_attempt_at);`);
  }).then(() => {
    // System database table for uploaded project documents, receipts, files, and spreadsheets
    return realPool.query(`
      CREATE TABLE IF NOT EXISTS system_files (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        project_id VARCHAR(255),
        file_name VARCHAR(255) NOT NULL,
        file_type VARCHAR(120) NOT NULL,
        file_size BIGINT NOT NULL,
        file_data BYTEA NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);
  }).then(() => {
    return realPool.query(`
      ALTER TABLE system_files ADD COLUMN IF NOT EXISTS storage_version SMALLINT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS file_iv BYTEA,
        ADD COLUMN IF NOT EXISTS file_auth_tag BYTEA;
      CREATE INDEX IF NOT EXISTS idx_system_files_user ON system_files(user_id);
    `);
  }).then(() => {
    return realPool.query(`CREATE INDEX IF NOT EXISTS idx_system_files_project ON system_files(project_id);`);
  }).then(() => {
    console.log('PostgreSQL database tables initialized successfully.');
  }).catch(err => {
    throw err;
  });
  });
return databaseReady;
}
