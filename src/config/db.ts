import { Pool, PoolConfig } from 'pg';
import { logError } from './logger';

export function buildDatabasePoolConfig(
  rawUrl?: string,
  env: NodeJS.ProcessEnv = process.env
): PoolConfig {
  const dbUrl = (rawUrl ?? env.DATABASE_URL ?? '').trim();
  const baseConfig: PoolConfig = {
    max: 5, // Keep pool small for free-tier Postgres / Neon limits
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  };

  if (!dbUrl) {
    return {
      ...baseConfig,
      connectionString: undefined,
      ssl: false,
    };
  }

  const parsed = new URL(dbUrl);
  const hostname = parsed.hostname.toLowerCase();
  const isNeon = hostname.endsWith('.neon.tech');
  const isProd = env.NODE_ENV === 'production';
  const sslmode = (parsed.searchParams.get('sslmode') || env.PGSSLMODE || '').trim().toLowerCase();

  if (isNeon && sslmode === 'disable') {
    throw new Error('Refusing insecure sslmode=disable for Neon PostgreSQL host');
  }

  const useTls = sslmode !== 'disable' && (isNeon || isProd || sslmode.length > 0);
  if (!useTls) {
    return {
      ...baseConfig,
      connectionString: parsed.toString(),
      ssl: false,
    };
  }

  parsed.searchParams.set('sslmode', 'verify-full');
  const caCert = env.DATABASE_CA_CERT ? env.DATABASE_CA_CERT.replace(/\\n/g, '\n') : undefined;

  return {
    ...baseConfig,
    connectionString: parsed.toString(),
    ssl: {
      rejectUnauthorized: true,
      servername: parsed.hostname,
      ...(caCert ? { ca: caCert } : {}),
    },
  };
}

export const pool = new Pool(buildDatabasePoolConfig());

pool.on('error', (err) => {
  logError('postgres_pool_error', { error: err.message });
});

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS projects (
      id UUID PRIMARY KEY,
      slug VARCHAR(120) UNIQUE NOT NULL,
      name VARCHAR(255) NOT NULL,
      mode VARCHAR(40) NOT NULL DEFAULT 'Official',
      fet_version VARCHAR(32) NOT NULL DEFAULT '7.14.0',
      comments TEXT NOT NULL DEFAULT '',
      source VARCHAR(64) NOT NULL DEFAULT 'api',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      name VARCHAR(255) NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      role VARCHAR(32) NOT NULL DEFAULT 'VIEWER' CHECK (role IN ('ADMIN', 'SCHEDULER', 'VIEWER', 'STUDENT')),
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS project_revisions (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      revision_number INT NOT NULL,
      snapshot JSONB NOT NULL,
      reason TEXT NOT NULL DEFAULT 'manual',
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_project_revisions_project ON project_revisions (project_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_revisions_project_rev ON project_revisions (project_id, revision_number);

    CREATE TABLE IF NOT EXISTS project_days (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      sort_order INT NOT NULL,
      name VARCHAR(120) NOT NULL,
      long_name VARCHAR(255) NOT NULL DEFAULT '',
      UNIQUE (project_id, name)
    );

    CREATE TABLE IF NOT EXISTS project_hours (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      sort_order INT NOT NULL,
      name VARCHAR(120) NOT NULL,
      long_name VARCHAR(255) NOT NULL DEFAULT '',
      UNIQUE (project_id, name)
    );

    CREATE TABLE IF NOT EXISTS buildings (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name VARCHAR(255) NOT NULL,
      long_name VARCHAR(255) NOT NULL DEFAULT '',
      code VARCHAR(64) NOT NULL DEFAULT '',
      comments TEXT NOT NULL DEFAULT '',
      UNIQUE (project_id, name)
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      building_id UUID REFERENCES buildings(id) ON DELETE SET NULL,
      building_name VARCHAR(255) NOT NULL DEFAULT '',
      name VARCHAR(255) NOT NULL,
      long_name VARCHAR(255) NOT NULL DEFAULT '',
      code VARCHAR(64) NOT NULL DEFAULT '',
      capacity INT NOT NULL DEFAULT 30,
      is_virtual BOOLEAN NOT NULL DEFAULT FALSE,
      sets_of_real_rooms JSONB NOT NULL DEFAULT '[]'::jsonb,
      comments TEXT NOT NULL DEFAULT '',
      UNIQUE (project_id, name)
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name VARCHAR(255) NOT NULL,
      long_name VARCHAR(255) NOT NULL DEFAULT '',
      code VARCHAR(64) NOT NULL DEFAULT '',
      comments TEXT NOT NULL DEFAULT '',
      UNIQUE (project_id, name)
    );

    CREATE TABLE IF NOT EXISTS activity_tags (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name VARCHAR(255) NOT NULL,
      long_name VARCHAR(255) NOT NULL DEFAULT '',
      printable BOOLEAN NOT NULL DEFAULT TRUE,
      comments TEXT NOT NULL DEFAULT '',
      UNIQUE (project_id, name)
    );

    CREATE TABLE IF NOT EXISTS teachers (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name VARCHAR(255) NOT NULL,
      long_name VARCHAR(255) NOT NULL DEFAULT '',
      code VARCHAR(64) NOT NULL DEFAULT '',
      target_number_of_hours INT NOT NULL DEFAULT 0,
      qualified_subjects JSONB NOT NULL DEFAULT '[]'::jsonb,
      comments TEXT NOT NULL DEFAULT '',
      UNIQUE (project_id, name)
    );

    CREATE TABLE IF NOT EXISTS student_sets (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      parent_id UUID REFERENCES student_sets(id) ON DELETE CASCADE,
      level VARCHAR(16) NOT NULL CHECK (level IN ('YEAR', 'GROUP', 'SUBGROUP')),
      name VARCHAR(255) NOT NULL,
      long_name VARCHAR(255) NOT NULL DEFAULT '',
      number_of_students INT NOT NULL DEFAULT 0,
      comments TEXT NOT NULL DEFAULT '',
      UNIQUE (project_id, name)
    );

    CREATE TABLE IF NOT EXISTS activities (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      fet_activity_id INT NOT NULL,
      activity_group_id INT NOT NULL DEFAULT 0,
      subject_name VARCHAR(255) NOT NULL,
      teachers JSONB NOT NULL DEFAULT '[]'::jsonb,
      students JSONB NOT NULL DEFAULT '[]'::jsonb,
      activity_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      duration INT NOT NULL DEFAULT 1,
      total_duration INT NOT NULL DEFAULT 1,
      number_of_students INT,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      comments TEXT NOT NULL DEFAULT '',
      UNIQUE (project_id, fet_activity_id)
    );

    CREATE TABLE IF NOT EXISTS constraints (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      category VARCHAR(10) NOT NULL CHECK (category IN ('TIME', 'SPACE')),
      constraint_type VARCHAR(120) NOT NULL,
      weight_percentage NUMERIC(5,2) NOT NULL DEFAULT 100.00,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      comments TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS timetable_jobs (
      id UUID PRIMARY KEY,
      status VARCHAR(20) NOT NULL,
      result JSONB,
      error TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    ALTER TABLE timetable_jobs ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES projects(id) ON DELETE SET NULL;
    ALTER TABLE timetable_jobs ADD COLUMN IF NOT EXISTS random_seed JSONB;
    ALTER TABLE timetable_jobs ADD COLUMN IF NOT EXISTS time_limit_seconds INT;
    ALTER TABLE timetable_jobs ADD COLUMN IF NOT EXISTS soft_conflict_weight NUMERIC(10,2);
    ALTER TABLE timetable_jobs ADD COLUMN IF NOT EXISTS is_locked BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE timetable_jobs ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE timetable_jobs ADD COLUMN IF NOT EXISTS promoted_at TIMESTAMPTZ;

    CREATE TABLE IF NOT EXISTS timetable_allocations (
      id UUID PRIMARY KEY,
      job_id UUID NOT NULL REFERENCES timetable_jobs(id) ON DELETE CASCADE,
      project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
      fet_activity_id INT NOT NULL,
      day_name VARCHAR(120) NOT NULL,
      hour_name VARCHAR(120) NOT NULL,
      room_name VARCHAR(255),
      real_rooms JSONB NOT NULL DEFAULT '[]'::jsonb,
      building_name VARCHAR(255),
      subject_name VARCHAR(255) NOT NULL DEFAULT '',
      teachers JSONB NOT NULL DEFAULT '[]'::jsonb,
      students JSONB NOT NULL DEFAULT '[]'::jsonb,
      activity_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      duration INT NOT NULL DEFAULT 1,
      is_time_locked BOOLEAN NOT NULL DEFAULT FALSE,
      is_space_locked BOOLEAN NOT NULL DEFAULT FALSE,
      UNIQUE (job_id, fet_activity_id)
    );

    ALTER TABLE timetable_allocations
      ADD COLUMN IF NOT EXISTS real_rooms JSONB NOT NULL DEFAULT '[]'::jsonb;

    CREATE INDEX IF NOT EXISTS idx_project_days_proj ON project_days (project_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_project_hours_proj ON project_hours (project_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_rooms_proj ON rooms (project_id);
    CREATE INDEX IF NOT EXISTS idx_student_sets_proj ON student_sets (project_id, level, parent_id);
    CREATE INDEX IF NOT EXISTS idx_activities_proj ON activities (project_id, fet_activity_id);
    CREATE INDEX IF NOT EXISTS idx_constraints_proj ON constraints (project_id, category, constraint_type);
    CREATE INDEX IF NOT EXISTS idx_timetable_jobs_created_at ON timetable_jobs (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_timetable_jobs_project ON timetable_jobs (project_id, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_timetable_jobs_active_project ON timetable_jobs (project_id) WHERE is_active = TRUE AND project_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_allocations_job ON timetable_allocations (job_id, day_name, hour_name);

    CREATE INDEX IF NOT EXISTS idx_activities_teachers_gin
      ON activities USING GIN (teachers jsonb_path_ops);

    CREATE INDEX IF NOT EXISTS idx_activities_students_gin
      ON activities USING GIN (students jsonb_path_ops);

    CREATE INDEX IF NOT EXISTS idx_activities_activity_tags_gin
      ON activities USING GIN (activity_tags jsonb_path_ops);

    CREATE INDEX IF NOT EXISTS idx_teachers_qualified_subjects_gin
      ON teachers USING GIN (qualified_subjects jsonb_path_ops);

    CREATE INDEX IF NOT EXISTS idx_rooms_sets_of_real_rooms_gin
      ON rooms USING GIN (sets_of_real_rooms jsonb_path_ops);

    CREATE INDEX IF NOT EXISTS idx_allocations_teachers_gin
      ON timetable_allocations USING GIN (teachers jsonb_path_ops);

    CREATE INDEX IF NOT EXISTS idx_allocations_students_gin
      ON timetable_allocations USING GIN (students jsonb_path_ops);

    CREATE INDEX IF NOT EXISTS idx_allocations_activity_tags_gin
      ON timetable_allocations USING GIN (activity_tags jsonb_path_ops);

    

    CREATE TABLE IF NOT EXISTS sessions (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash VARCHAR(255) NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS project_memberships (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role VARCHAR(32) NOT NULL DEFAULT 'VIEWER' CHECK (role IN ('ADMIN', 'SCHEDULER', 'VIEWER', 'STUDENT')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (project_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_project_memberships_project ON project_memberships(project_id);
    CREATE INDEX IF NOT EXISTS idx_project_memberships_user ON project_memberships(user_id);

    CREATE TABLE IF NOT EXISTS organizations (
      id UUID PRIMARY KEY,
      slug VARCHAR(120) UNIQUE NOT NULL,
      name VARCHAR(255) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS organization_members (
      id UUID PRIMARY KEY,
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role VARCHAR(32) NOT NULL DEFAULT 'VIEWER' CHECK (role IN ('ADMIN', 'SCHEDULER', 'VIEWER')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (organization_id, user_id)
    );

    ALTER TABLE projects
      ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL;

    CREATE INDEX IF NOT EXISTS idx_projects_organization_id ON projects (organization_id);
    CREATE INDEX IF NOT EXISTS idx_organization_members_org ON organization_members (organization_id);
    CREATE INDEX IF NOT EXISTS idx_organization_members_user ON organization_members (user_id);

    CREATE TABLE IF NOT EXISTS project_webhooks (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      signing_key VARCHAR(255) NOT NULL,
      events JSONB NOT NULL DEFAULT '["job.completed","job.failed"]'::jsonb,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      description TEXT NOT NULL DEFAULT '',
      last_status_code INT,
      last_triggered_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_project_webhooks_project ON project_webhooks (project_id, active);
  `);
}
