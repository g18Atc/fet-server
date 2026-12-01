import { Pool } from 'pg';

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  max: 5, // Keep pool small for free-tier Postgres limits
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
}
