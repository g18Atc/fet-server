import { redis, withTimeout } from '../config/redis';
import { pool } from '../config/db';

export const cancellationKey = (jobId: string) => `fet:job:${jobId}:cancel`;

// A durable request survives a subscriber reconnect or a worker restart.
export async function requestWorkerCancellation(jobId: string, choice: 'current' | 'highest' = 'highest'): Promise<string> {
  await withTimeout(redis.set(cancellationKey(jobId), 'stop:' + choice, 'EX', 86_400), 1500, 'Request cancellation');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { rows } = await pool.query('SELECT status FROM timetable_jobs WHERE id = $1', [jobId]);
    const status = rows[0]?.status;
    if (status && status !== 'RUNNING' && status !== 'PENDING') return status;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return 'RUNNING';
}
