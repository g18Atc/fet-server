import { NextFunction, Request, RequestHandler, Response } from 'express';
import { pool } from '../config/db';
import { isRedisReady, withTimeout } from '../config/redis';
import { fetQueue, RandomSeedConfig } from '../worker/fetWorker';

export class QueueUnavailableError extends Error {
  constructor(message = 'Job queue is unavailable (Redis not connected)') {
    super(message);
    this.name = 'QueueUnavailableError';
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export async function enqueueJob(params: {
  jobId: string;
  rawXml: string;
  projectId?: string | null;
  timeLimitSeconds?: number;
  randomSeed?: RandomSeedConfig;
}) {
  const { jobId, rawXml, projectId = null, timeLimitSeconds = 45, randomSeed } = params;

  if (!isRedisReady()) {
    throw new QueueUnavailableError(
      'Job queue is unavailable: Redis is not connected (check REDIS_URL)'
    );
  }

  await pool.query(
    `INSERT INTO timetable_jobs (id, project_id, status, random_seed, time_limit_seconds)
     VALUES ($1, $2, 'PENDING', $3, $4)`,
    [jobId, projectId, randomSeed ? JSON.stringify(randomSeed) : null, timeLimitSeconds]
  );

  try {
    await withTimeout(
      fetQueue.add(
        'solve-timetable',
        { jobId, projectId: projectId ?? undefined, rawXml, timeLimitSeconds, randomSeed },
        { jobId }
      ),
      5000,
      'BullMQ enqueue'
    );
  } catch (err: any) {
    await pool
      .query(
        `UPDATE timetable_jobs SET status = 'FAILED', error = $1, updated_at = NOW() WHERE id = $2`,
        [`Failed to enqueue job: ${err.message || 'Queue error'}`, jobId]
      )
      .catch((dbErr) => console.error('Failed to mark unqueued job as FAILED:', dbErr));
    throw new QueueUnavailableError(`Failed to enqueue job: ${err.message || 'Queue unavailable'}`);
  }
}
