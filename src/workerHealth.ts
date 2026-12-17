import { readFile } from 'fs/promises';
import { pool } from './config/db';
import { redis, withTimeout } from './config/redis';

async function check() {
  const stamp = Number(await readFile(process.env.WORKER_HEARTBEAT_PATH || '/app/run/worker-ready', 'utf8'));
  if (!Number.isFinite(stamp) || Date.now() - stamp > 45_000) throw new Error('Worker heartbeat expired');
  await withTimeout(Promise.all([pool.query('SELECT 1'), redis.ping()]), 3000, 'Worker dependencies');
}

check().then(() => process.exit(0), () => process.exit(1));
