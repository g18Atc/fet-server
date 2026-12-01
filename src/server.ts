import 'dotenv/config';
import express, { NextFunction, Request, RequestHandler, Response } from 'express';
import cors from 'cors';
import { randomUUID } from 'crypto';
import { initDb, pool } from './config/db';
import { isRedisReady, redis, withTimeout } from './config/redis';
import { JobIdParamSchema, JobStatusSchema, TimetablePayloadSchema } from './xml/schema';
import { buildFetXml } from './xml/fetSerializer';
import { fetQueue, startFetWorker } from './worker/fetWorker';
import { healthRouter } from './routes/health';

const app = express();
app.disable('x-powered-by');
app.use(cors());

// Normalize accidental double slashes from client baseUrl trailing slashes
app.use((req, _res, next) => {
  if (req.url.includes('//')) {
    req.url = req.url.replace(/\/{2,}/g, '/');
  }
  next();
});

app.use(express.json({ limit: '2mb' }));
app.use(express.text({ type: ['application/xml', 'text/xml', 'text/plain'], limit: '2mb' }));

class QueueUnavailableError extends Error {
  constructor(message = 'Job queue is unavailable (Redis not connected)') {
    super(message);
    this.name = 'QueueUnavailableError';
  }
}

// Root API directory
app.get('/', (_req, res) => {
  res.json({
    name: 'fet-timetabling-api',
    version: '1.0.0',
    status: 'ok',
    endpoints: [
      { method: 'GET', path: '/health', summary: 'Liveness probe' },
      { method: 'GET', path: '/health/ready', summary: 'Deep readiness probe' },
      { method: 'POST', path: '/api/timetables/validate', summary: 'Validate JSON payload & preview XML' },
      { method: 'POST', path: '/api/timetables/generate', summary: 'Enqueue JSON timetable job' },
      { method: 'POST', path: '/api/debug/raw-xml', summary: 'Enqueue raw .fet XML job' },
      { method: 'GET', path: '/api/jobs', summary: 'List recent jobs' },
      { method: 'GET', path: '/api/jobs/:jobId', summary: 'Get job status and result' },
      { method: 'DELETE', path: '/api/jobs/:jobId', summary: 'Delete job record and cache' },
    ],
  });
});

// Mount health endpoints (/health, /health/ready)
app.use(healthRouter);

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

async function enqueueJob(jobId: string, rawXml: string, timeLimitSeconds = 45) {
  if (!isRedisReady()) {
    throw new QueueUnavailableError(
      'Job queue is unavailable: Redis is not connected (check REDIS_URL)'
    );
  }

  await pool.query(
    `INSERT INTO timetable_jobs (id, status) VALUES ($1, 'PENDING')`,
    [jobId]
  );

  try {
    await withTimeout(
      fetQueue.add('solve-timetable', { jobId, rawXml, timeLimitSeconds }, { jobId }),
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

// 1. Validate structured JSON and preview generated .fet XML without enqueueing
app.post('/api/timetables/validate', (req, res) => {
  const parsed = TimetablePayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
  }

  return res.status(200).json({
    valid: true,
    generatedInputXml: buildFetXml(parsed.data),
  });
});

// 2. Structured JSON -> .fet XML -> BullMQ Job
app.post(
  '/api/timetables/generate',
  asyncHandler(async (req, res) => {
    const parsed = TimetablePayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const jobId = randomUUID();
    const rawXml = buildFetXml(parsed.data);

    await enqueueJob(jobId, rawXml, parsed.data.timeLimitSeconds);

    return res.status(202).json({
      jobId,
      status: 'PENDING',
      generatedInputXml: rawXml,
    });
  })
);

// 3. Direct Raw .fet XML Test Endpoint (Great for observing XML outputs on Render)
app.post(
  '/api/debug/raw-xml',
  asyncHandler(async (req, res) => {
    const rawXml = typeof req.body === 'string' ? req.body : req.body?.xml;
    if (typeof rawXml !== 'string' || !rawXml.includes('<fet')) {
      return res.status(400).json({ error: 'Provide raw .fet XML in request body' });
    }

    const rawLimit =
      req.query.timeLimitSeconds ??
      (typeof req.body === 'object' ? req.body?.timeLimitSeconds : undefined);
    let timeLimitSeconds = 45;
    if (rawLimit !== undefined) {
      const parsedLimit = Number(rawLimit);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 5 || parsedLimit > 300) {
        return res
          .status(400)
          .json({ error: 'timeLimitSeconds must be an integer between 5 and 300' });
      }
      timeLimitSeconds = parsedLimit;
    }

    const jobId = randomUUID();
    await enqueueJob(jobId, rawXml, timeLimitSeconds);

    return res.status(202).json({ jobId, status: 'PENDING' });
  })
);

// 4. List recent jobs (supports ?limit=20&status=DONE)
app.get(
  '/api/jobs',
  asyncHandler(async (req, res) => {
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 20;
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 20;

    let statusFilter: string | undefined;
    if (req.query.status !== undefined) {
      const parsedStatus = JobStatusSchema.safeParse(String(req.query.status).toUpperCase());
      if (!parsedStatus.success) {
        return res.status(400).json({
          error: 'Invalid status filter',
          allowed: JobStatusSchema.options,
        });
      }
      statusFilter = parsedStatus.data;
    }

    const queryText = statusFilter
      ? `SELECT id, status, error, created_at, updated_at
         FROM timetable_jobs
         WHERE status = $1
         ORDER BY created_at DESC
         LIMIT $2`
      : `SELECT id, status, error, created_at, updated_at
         FROM timetable_jobs
         ORDER BY created_at DESC
         LIMIT $1`;

    const queryParams = statusFilter ? [statusFilter, limit] : [limit];
    const { rows } = await pool.query(queryText, queryParams);

    return res.json({
      count: rows.length,
      jobs: rows.map((row) => ({
        jobId: row.id,
        status: row.status,
        error: row.error,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    });
  })
);

// 5. Check Job Status & Retrieve Parsed Output (Non-blocking Redis Cache -> Postgres Fallback)
app.get(
  '/api/jobs/:jobId',
  asyncHandler(async (req, res) => {
    const parsedId = JobIdParamSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      return res.status(400).json({ error: 'Invalid jobId format (expected UUID)' });
    }
    const jobId = parsedId.data;

    if (isRedisReady()) {
      try {
        const cached = await withTimeout(
          redis.get(`timetable:${jobId}`),
          1500,
          'Redis cache read'
        );
        if (cached) {
          return res.json({
            jobId,
            status: 'DONE',
            source: 'redis-cache',
            result: JSON.parse(cached),
            error: null,
          });
        }
      } catch (cacheErr: any) {
        console.warn(`Redis cache read failed for job ${jobId}:`, cacheErr.message);
      }
    }

    const { rows } = await pool.query(
      `SELECT id, status, result, error, created_at, updated_at FROM timetable_jobs WHERE id = $1`,
      [jobId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Job not found' });
    }

    const row = rows[0];

    if (row.status === 'DONE' && row.result && isRedisReady()) {
      withTimeout(
        redis.set(`timetable:${jobId}`, JSON.stringify(row.result), 'EX', 86400),
        1500,
        'Redis cache backfill'
      ).catch((err) => console.warn(`Redis cache backfill failed for job ${jobId}:`, err.message));
    }

    return res.json({
      jobId: row.id,
      status: row.status,
      source: 'postgres',
      result: row.result,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  })
);

// 6. Delete a job record and its cached output
app.delete(
  '/api/jobs/:jobId',
  asyncHandler(async (req, res) => {
    const parsedId = JobIdParamSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      return res.status(400).json({ error: 'Invalid jobId format (expected UUID)' });
    }
    const jobId = parsedId.data;

    const { rows } = await pool.query(
      `DELETE FROM timetable_jobs WHERE id = $1 RETURNING id`,
      [jobId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Job not found' });
    }

    if (isRedisReady()) {
      await Promise.allSettled([
        withTimeout(redis.del(`timetable:${jobId}`), 1500, 'Redis cache delete'),
        withTimeout(
          fetQueue.getJob(jobId).then((job) => job?.remove()),
          1500,
          'BullMQ job remove'
        ),
      ]);
    }

    return res.json({ deleted: true, jobId });
  })
);

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: 'Route not found',
    method: req.method,
    path: req.path,
  });
});

// Centralized error handler
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON request body' });
  }
  if (err instanceof QueueUnavailableError) {
    return res.status(503).json({ error: err.message });
  }
  console.error('Unhandled API error:', err);
  return res.status(500).json({ error: 'Internal server error' });
});

const PORT = Number(process.env.PORT) || 3000;

async function bootstrap() {
  await initDb();
  const worker = startFetWorker();
  const server = app.listen(PORT, () => {
    console.log(`FET API + BullMQ Worker running on port ${PORT}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down gracefully...`);

    server.close(async () => {
      await Promise.allSettled([
        worker.close(),
        fetQueue.close(),
        redis.quit(),
        pool.end(),
      ]);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('Startup failed:', err);
  process.exit(1);
});
