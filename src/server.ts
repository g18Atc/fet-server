import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { randomUUID } from 'crypto';
import { initDb, pool } from './config/db';
import { redis } from './config/redis';
import { TimetablePayloadSchema } from './xml/schema';
import { buildFetXml } from './xml/fetSerializer';
import { fetQueue, startFetWorker } from './worker/fetWorker';

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.text({ type: ['application/xml', 'text/xml'], limit: '2mb' }));

// Health check for Render
app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// 1. Structured JSON -> .fet XML -> BullMQ Job
app.post('/api/timetables/generate', async (req, res) => {
  const parsed = TimetablePayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
  }

  const jobId = randomUUID();
  const rawXml = buildFetXml(parsed.data);

  await pool.query(
    `INSERT INTO timetable_jobs (id, status) VALUES ($1, 'PENDING')`,
    [jobId]
  );

  await fetQueue.add('solve-timetable', { jobId, rawXml }, { jobId });

  return res.status(202).json({
    jobId,
    status: 'PENDING',
    generatedInputXml: rawXml, // Useful during testing to inspect what was sent to fet-cl
  });
});

// 2. Direct Raw .fet XML Test Endpoint (Great for observing XML outputs on Render)
app.post('/api/debug/raw-xml', async (req, res) => {
  const rawXml = typeof req.body === 'string' ? req.body : req.body?.xml;
  if (!rawXml || !rawXml.includes('<fet')) {
    return res.status(400).json({ error: 'Provide raw .fet XML in request body' });
  }

  const jobId = randomUUID();
  await pool.query(`INSERT INTO timetable_jobs (id, status) VALUES ($1, 'PENDING')`, [jobId]);
  await fetQueue.add('solve-timetable', { jobId, rawXml }, { jobId });

  return res.status(202).json({ jobId, status: 'PENDING' });
});

// 3. Check Job Status & Retrieve Parsed Output (Redis Cache -> Postgres Fallback)
app.get('/api/jobs/:jobId', async (req, res) => {
  const { jobId } = req.params;

  const cached = await redis.get(`timetable:${jobId}`);
  if (cached) {
    return res.json({ jobId, status: 'DONE', source: 'redis-cache', ...JSON.parse(cached) });
  }

  const { rows } = await pool.query(
    `SELECT id, status, result, error, created_at, updated_at FROM timetable_jobs WHERE id = $1`,
    [jobId]
  );

  if (rows.length === 0) {
    return res.status(404).json({ error: 'Job not found' });
  }

  return res.json({ source: 'postgres', ...rows[0] });
});

const PORT = Number(process.env.PORT) || 3000;

async function bootstrap() {
  await initDb();
  startFetWorker();
  app.listen(PORT, () => {
    console.log(`FET API + BullMQ Worker running on port ${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Startup failed:', err);
  process.exit(1);
});
