import { Pool } from 'pg';

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  max: 5, // Keep pool small for free-tier Postgres limits
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on('error', (err) => {
  console.error('Unexpected Postgres pool error:', err);
});

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS timetable_jobs (
      id UUID PRIMARY KEY,
      status VARCHAR(20) NOT NULL,
      result JSONB,
      error TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_timetable_jobs_created_at
    ON timetable_jobs (created_at DESC);
  `);
}
