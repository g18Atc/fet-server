import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { z } from 'zod';
import { initDb, pool } from './config/db';
import { isRedisReady, redis, withTimeout } from './config/redis';
import { JobIdParamSchema, JobStatusSchema, TimetablePayloadSchema } from './xml/schema';
import { buildFetXml } from './xml/fetSerializer';
import { parseFetInputXml } from './xml/fetImporter';
import { fetQueue, RandomSeedConfig, startFetWorker } from './worker/fetWorker';
import { healthRouter } from './routes/health';
import { fetCatalogRouter } from './routes/fetCatalog';
import { projectsRouter } from './routes/projects';
import { entitiesRouter } from './routes/entities';
import { constraintsRouter } from './routes/constraints';
import { asyncHandler, enqueueJob, QueueUnavailableError } from './routes/utils';

export const app = express();
app.disable('x-powered-by');

const DEFAULT_CORS_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
];

function parseAllowedCorsOrigins(raw?: string): string[] {
  if (!raw) return DEFAULT_CORS_ORIGINS;
  const parsed: string[] = [];
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const url = new URL(trimmed);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        parsed.push(url.origin);
      }
    } catch {
      // Ignore malformed origin entries
    }
  }
  return parsed.length > 0 ? parsed : DEFAULT_CORS_ORIGINS;
}

const corsOptions: cors.CorsOptions = {
  origin: parseAllowedCorsOrigins(process.env.CORS_ORIGINS),
  methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

app.use(cors(corsOptions));

// Normalize accidental double slashes from client baseUrl trailing slashes
app.use((req, _res, next) => {
  if (req.url.includes('//')) {
    req.url = req.url.replace(/\/{2,}/g, '/');
  }
  next();
});

app.use(express.json({ limit: '10mb' }));
app.use(
  express.text({
    type: ['application/xml', 'text/xml', 'text/plain', 'text/csv'],
    limit: '10mb',
  })
);

interface ExampleEntry {
  id: string;
  name: string;
  description: string;
  format: 'json' | 'json+xml' | 'xml';
  jsonPath?: string;
  xmlPath?: string;
  defaultTimeLimitSeconds: number;
}

export const EXAMPLES_REGISTRY: ExampleEntry[] = [
  {
    id: 'small-quick-test',
    name: 'Quick Smoke Test',
    description: 'Minimal 2-day, 3-activity JSON payload for fast end-to-end verification.',
    format: 'json',
    jsonPath: 'examples/small-quick-test.json',
    defaultTimeLimitSeconds: 30,
  },
  {
    id: 'university-timetable',
    name: 'CS Department Weekly Timetable',
    description:
      '5-day, 6-hour university CS schedule (6 teachers, 7 subjects, 4 cohorts, 5 rooms, 18 activities).',
    format: 'json',
    jsonPath: 'examples/university-timetable.json',
    defaultTimeLimitSeconds: 45,
  },
  {
    id: 'full-university-ingestion',
    name: 'Full FET 7.14.0 Master Ingestion Dataset',
    description:
      'Complete FET schema payload exercising buildings, real + virtual rooms, activity tags, qualifiedSubjects, 3-level Year/Group/Subgroup hierarchy, co-taught/split activities, and 22 time/space constraint types.',
    format: 'json+xml',
    jsonPath: 'examples/full-university-ingestion.json',
    xmlPath: 'examples/full-university-ingestion.fet',
    defaultTimeLimitSeconds: 60,
  },
  {
    id: 'official-anna-university',
    name: 'Official FET Example — Anna University Chennai',
    description:
      'Official FET dataset (54 subjects, 26 teachers, 12 cohorts, 16 rooms, 164 activities, 125 constraints).',
    format: 'xml',
    xmlPath: 'examples/official-fet/anna-university-chennai.fet',
    defaultTimeLimitSeconds: 60,
  },
  {
    id: 'official-batna-university',
    name: 'Official FET Example — Batna University Mechanical Dept',
    description:
      'Official FET dataset with full Year/Group/Subgroup hierarchy, buildings, tags, and 215 constraints (298 activities).',
    format: 'xml',
    xmlPath: 'examples/official-fet/batna-university-mechanical.fet',
    defaultTimeLimitSeconds: 90,
  },
  {
    id: 'official-german-virtual-rooms',
    name: 'Official FET Example — German Secondary School (Virtual Rooms)',
    description:
      'Official FET dataset featuring virtual rooms, 33 teachers, 38 rooms, 589 activities, and 216 constraints.',
    format: 'xml',
    xmlPath: 'examples/official-fet/german-secondary-virtual-rooms.fet',
    defaultTimeLimitSeconds: 90,
  },
  {
    id: 'official-sharif-university',
    name: 'Official FET Example — Sharif University',
    description:
      'Official FET dataset (35 teachers, 9 rooms, 7 activity tags, 136 activities, 189 constraints).',
    format: 'xml',
    xmlPath: 'examples/official-fet/sharif-university.fet',
    defaultTimeLimitSeconds: 60,
  },
  {
    id: 'official-argentina-isj',
    name: 'Official FET Example — Instituto San Jose (Argentina)',
    description:
      'Official FET dataset (17 teachers, 6 rooms, 116 activities, 157 constraints).',
    format: 'xml',
    xmlPath: 'examples/official-fet/argentina-horario-isj.fet',
    defaultTimeLimitSeconds: 60,
  },
];

// Root API directory
app.get('/', (_req, res) => {
  res.json({
    name: 'fet-timetabling-api',
    version: '2.0.0',
    status: 'ok',
    endpoints: [
      { method: 'GET', path: '/health', summary: 'Liveness probe' },
      { method: 'GET', path: '/health/ready', summary: 'Deep readiness probe' },
      { method: 'GET', path: '/api/fet/catalog', summary: 'FET 7.14.0 engine limits, modes & constraint catalog' },
      { method: 'GET', path: '/api/projects', summary: 'List all timetable projects in Neon DB' },
      { method: 'POST', path: '/api/projects', summary: 'Create project or ingest JSON payload into Neon DB' },
      { method: 'POST', path: '/api/projects/import-fet', summary: 'Import raw .fet XML directly into Neon DB' },
      { method: 'GET', path: '/api/projects/:projectId', summary: 'Get project metadata and entity counts (UUID or slug)' },
      { method: 'PATCH', path: '/api/projects/:projectId', summary: 'Update project institution name, mode, or comments' },
      { method: 'DELETE', path: '/api/projects/:projectId', summary: 'Delete project and all related records' },
      { method: 'GET', path: '/api/projects/:projectId/export/fet', summary: 'Compile Neon DB project into FET 7.14.0 .fet XML' },
      { method: 'GET', path: '/api/projects/:projectId/export/json', summary: 'Export complete project snapshot as JSON' },
      { method: 'GET', path: '/api/projects/:projectId/export/csv/:entity', summary: 'Export teachers|students|subjects|rooms|activities|timetable as CSV' },
      { method: 'POST', path: '/api/projects/:projectId/import/csv/:entity', summary: 'Import CSV into subjects|activity-tags|teachers|rooms|students' },
      { method: 'GET', path: '/api/projects/:projectId/statistics', summary: 'FET Statistics (workload, qualification audit, feasibility checks)' },
      { method: 'POST', path: '/api/projects/:projectId/generate', summary: 'Generate single or multiple timetable variants from Neon DB' },
      { method: 'GET', path: '/api/projects/:projectId/jobs', summary: 'List solver jobs for a project' },
      { method: 'GET', path: '/api/projects/:projectId/timetable/latest', summary: 'Get latest solved timetable for a project' },
      { method: 'GET/PUT', path: '/api/projects/:projectId/days', summary: 'List or replace ordered days' },
      { method: 'GET/PUT', path: '/api/projects/:projectId/hours', summary: 'List or replace ordered hours' },
      { method: 'CRUD', path: '/api/projects/:projectId/buildings', summary: 'Manage campus buildings' },
      { method: 'CRUD', path: '/api/projects/:projectId/rooms', summary: 'Manage real and virtual rooms' },
      { method: 'CRUD', path: '/api/projects/:projectId/subjects', summary: 'Manage subjects' },
      { method: 'CRUD', path: '/api/projects/:projectId/activity-tags', summary: 'Manage activity tags' },
      { method: 'CRUD', path: '/api/projects/:projectId/teachers', summary: 'Manage teachers & qualifiedSubjects' },
      { method: 'CRUD', path: '/api/projects/:projectId/students', summary: 'Manage 3-level Years -> Groups -> Subgroups' },
      { method: 'CRUD', path: '/api/projects/:projectId/activities', summary: 'Manage activities & split subactivities' },
      { method: 'CRUD', path: '/api/projects/:projectId/constraints', summary: 'Manage all FET time & space constraints' },
      { method: 'POST', path: '/api/timetables/validate', summary: 'Stateless JSON validation & .fet XML preview' },
      { method: 'POST', path: '/api/timetables/generate', summary: 'Stateless JSON -> .fet XML -> queued solver job' },
      { method: 'POST', path: '/api/timetables/import-fet', summary: 'Stateless .fet XML -> JSON reverse-engineering parser' },
      { method: 'POST', path: '/api/debug/raw-xml', summary: 'Enqueue raw .fet XML directly' },
      { method: 'GET', path: '/api/examples', summary: 'List built-in & official FET test datasets' },
      { method: 'GET', path: '/api/examples/:exampleId', summary: 'Inspect built-in example payload & stats' },
      { method: 'POST', path: '/api/examples/:exampleId/run', summary: 'Run built-in example dataset through FET solver' },
      { method: 'GET', path: '/api/jobs', summary: 'List recent jobs' },
      { method: 'GET', path: '/api/jobs/:jobId', summary: 'Get job status and enriched multi-view result' },
      { method: 'GET', path: '/api/jobs/:jobId/views/:viewType', summary: 'Get FET perspective view (teachers|students|rooms|days|conflicts)' },
      { method: 'GET', path: '/api/jobs/:jobId/allocations', summary: 'Query normalized solved placements from PostgreSQL' },
      { method: 'POST', path: '/api/jobs/:jobId/lock', summary: 'Lock solved activities in time/space (FET Lock)' },
      { method: 'POST', path: '/api/jobs/:jobId/unlock', summary: 'Unlock locked activities (FET Unlock)' },
      { method: 'DELETE', path: '/api/jobs/:jobId', summary: 'Delete job record and cache' },
    ],
  });
});

// Mount modular routers
app.use(healthRouter);
app.use(fetCatalogRouter);
app.use(projectsRouter);
app.use(entitiesRouter);
app.use(constraintsRouter);

async function loadExampleData(entry: ExampleEntry) {
  let jsonPayload: unknown = null;
  let fetXml = '';

  if (entry.jsonPath) {
    const rawJson = await fs.readFile(path.resolve(process.cwd(), entry.jsonPath), 'utf8');
    jsonPayload = JSON.parse(rawJson);
  }

  if (entry.xmlPath) {
    fetXml = await fs.readFile(path.resolve(process.cwd(), entry.xmlPath), 'utf8');
  } else if (jsonPayload) {
    const parsed = TimetablePayloadSchema.parse(jsonPayload);
    fetXml = buildFetXml(parsed);
  }

  const imported = parseFetInputXml(fetXml);
  return { jsonPayload, fetXml, imported };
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

    await enqueueJob({
      jobId,
      rawXml,
      timeLimitSeconds: parsed.data.timeLimitSeconds,
      randomSeed: parsed.data.randomSeed,
    });

    return res.status(202).json({
      jobId,
      status: 'PENDING',
      generatedInputXml: rawXml,
    });
  })
);

// 3. Reverse-engineer any .fet XML file into structured JSON entities, constraints & stats
app.post('/api/timetables/import-fet', (req, res) => {
  const rawXml = typeof req.body === 'string' ? req.body : req.body?.xml;
  if (typeof rawXml !== 'string' || !rawXml.includes('<fet')) {
    return res.status(400).json({ error: 'Provide raw .fet XML in request body' });
  }

  try {
    const imported = parseFetInputXml(rawXml);
    return res.status(200).json(imported);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'Failed to parse .fet XML' });
  }
});

// 4. Direct Raw .fet XML Test Endpoint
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
      if (!Number.isInteger(parsedLimit) || parsedLimit < 5 || parsedLimit > 600) {
        return res
          .status(400)
          .json({ error: 'timeLimitSeconds must be an integer between 5 and 600' });
      }
      timeLimitSeconds = parsedLimit;
    }

    const jobId = randomUUID();
    await enqueueJob({ jobId, rawXml, timeLimitSeconds });

    return res.status(202).json({ jobId, status: 'PENDING' });
  })
);

// 5. List built-in & official FET example datasets
app.get(
  '/api/examples',
  asyncHandler(async (_req, res) => {
    const items = await Promise.all(
      EXAMPLES_REGISTRY.map(async (entry) => {
        try {
          const { imported } = await loadExampleData(entry);
          return {
            id: entry.id,
            name: entry.name,
            description: entry.description,
            format: entry.format,
            defaultTimeLimitSeconds: entry.defaultTimeLimitSeconds,
            stats: imported.stats,
            constraintSummary: imported.constraintSummary,
          };
        } catch {
          return {
            id: entry.id,
            name: entry.name,
            description: entry.description,
            format: entry.format,
            defaultTimeLimitSeconds: entry.defaultTimeLimitSeconds,
            stats: null,
          };
        }
      })
    );

    return res.json({ count: items.length, examples: items });
  })
);

// 6. Inspect a built-in example dataset
app.get(
  '/api/examples/:exampleId',
  asyncHandler(async (req, res) => {
    const entry = EXAMPLES_REGISTRY.find((e) => e.id === req.params.exampleId);
    if (!entry) {
      return res.status(404).json({
        error: 'Example dataset not found',
        available: EXAMPLES_REGISTRY.map((e) => e.id),
      });
    }

    const { jsonPayload, fetXml, imported } = await loadExampleData(entry);
    return res.json({
      id: entry.id,
      name: entry.name,
      description: entry.description,
      format: entry.format,
      jsonPayload,
      fetXml,
      imported,
    });
  })
);

// 7. Run a built-in example dataset through fet-cl
app.post(
  '/api/examples/:exampleId/run',
  asyncHandler(async (req, res) => {
    const entry = EXAMPLES_REGISTRY.find((e) => e.id === req.params.exampleId);
    if (!entry) {
      return res.status(404).json({
        error: 'Example dataset not found',
        available: EXAMPLES_REGISTRY.map((e) => e.id),
      });
    }

    let timeLimitSeconds = entry.defaultTimeLimitSeconds;
    if (req.query.timeLimitSeconds !== undefined) {
      const parsedLimit = Number(req.query.timeLimitSeconds);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 5 || parsedLimit > 600) {
        return res
          .status(400)
          .json({ error: 'timeLimitSeconds must be an integer between 5 and 600' });
      }
      timeLimitSeconds = parsedLimit;
    }

    const { jsonPayload, fetXml } = await loadExampleData(entry);
    const randomSeed =
      jsonPayload && typeof jsonPayload === 'object' && 'randomSeed' in jsonPayload
        ? (jsonPayload as { randomSeed?: RandomSeedConfig }).randomSeed
        : undefined;

    const projRes = await pool.query(`SELECT id FROM projects WHERE slug = $1`, [entry.id]);
    const projectId = projRes.rows[0]?.id ?? null;

    const jobId = randomUUID();
    await enqueueJob({ jobId, rawXml: fetXml, projectId, timeLimitSeconds, randomSeed });

    return res.status(202).json({
      jobId,
      exampleId: entry.id,
      projectId,
      status: 'PENDING',
      timeLimitSeconds,
    });
  })
);

// 8. List recent jobs (supports ?limit=20&status=DONE)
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
      ? `SELECT id, project_id, status, error, soft_conflict_weight, is_locked, created_at, updated_at
         FROM timetable_jobs
         WHERE status = $1
         ORDER BY created_at DESC
         LIMIT $2`
      : `SELECT id, project_id, status, error, soft_conflict_weight, is_locked, created_at, updated_at
         FROM timetable_jobs
         ORDER BY created_at DESC
         LIMIT $1`;

    const queryParams = statusFilter ? [statusFilter, limit] : [limit];
    const { rows } = await pool.query(queryText, queryParams);

    return res.json({
      count: rows.length,
      jobs: rows.map((row) => ({
        jobId: row.id,
        projectId: row.project_id,
        status: row.status,
        error: row.error,
        softConflictWeight: row.soft_conflict_weight !== null ? Number(row.soft_conflict_weight) : null,
        isLocked: row.is_locked,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    });
  })
);

async function fetchJobRecord(jobId: string) {
  if (isRedisReady()) {
    try {
      const cached = await withTimeout(
        redis.get(`timetable:${jobId}`),
        1500,
        'Redis cache read'
      );
      if (cached) {
        return {
          jobId,
          status: 'DONE',
          source: 'redis-cache' as const,
          result: JSON.parse(cached),
          error: null as string | null,
        };
      }
    } catch (cacheErr: any) {
      console.warn(`Redis cache read failed for job ${jobId}:`, cacheErr.message);
    }
  }

  const { rows } = await pool.query(
    `SELECT id, project_id, status, result, error, soft_conflict_weight, is_locked, created_at, updated_at
     FROM timetable_jobs WHERE id = $1`,
    [jobId]
  );

  if (rows.length === 0) {
    return null;
  }

  const row = rows[0];

  if (row.status === 'DONE' && row.result && isRedisReady()) {
    withTimeout(
      redis.set(`timetable:${jobId}`, JSON.stringify(row.result), 'EX', 86400),
      1500,
      'Redis cache backfill'
    ).catch((err) => console.warn(`Redis cache backfill failed for job ${jobId}:`, err.message));
  }

  return {
    jobId: row.id as string,
    projectId: row.project_id as string | null,
    status: row.status as string,
    source: 'postgres' as const,
    result: row.result,
    error: row.error as string | null,
    softConflictWeight: row.soft_conflict_weight !== null ? Number(row.soft_conflict_weight) : null,
    isLocked: Boolean(row.is_locked),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// 9. Check Job Status & Retrieve Parsed Output
app.get(
  '/api/jobs/:jobId',
  asyncHandler(async (req, res) => {
    const parsedId = JobIdParamSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      return res.status(400).json({ error: 'Invalid jobId format (expected UUID)' });
    }

    const record = await fetchJobRecord(parsedId.data);
    if (!record) {
      return res.status(404).json({ error: 'Job not found' });
    }

    return res.json(record);
  })
);

// 10. FET-style perspective views for a completed job
app.get(
  '/api/jobs/:jobId/views/:viewType',
  asyncHandler(async (req, res) => {
    const parsedId = JobIdParamSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      return res.status(400).json({ error: 'Invalid jobId format (expected UUID)' });
    }

    const viewType = String(req.params.viewType).toLowerCase();
    const allowedViews = ['teachers', 'students', 'rooms', 'days', 'conflicts'] as const;
    if (!allowedViews.includes(viewType as (typeof allowedViews)[number])) {
      return res.status(400).json({ error: 'Invalid viewType', allowed: allowedViews });
    }

    const record = await fetchJobRecord(parsedId.data);
    if (!record) {
      return res.status(404).json({ error: 'Job not found' });
    }

    if (record.status !== 'DONE' || !record.result) {
      return res.status(409).json({
        error: `Job is currently ${record.status}; views are only available when DONE`,
        status: record.status,
      });
    }

    if (viewType === 'conflicts') {
      return res.json({
        jobId: record.jobId,
        viewType,
        softConflicts: record.result.softConflicts ?? { totalWeight: 0, lines: [] },
        summary: record.result.summary ?? null,
      });
    }

    const viewKeyMap = {
      teachers: 'byTeacher',
      students: 'byStudentSet',
      rooms: 'byRoom',
      days: 'byDay',
    } as const;

    const viewMap: Record<string, unknown> =
      record.result.views?.[viewKeyMap[viewType as keyof typeof viewKeyMap]] ?? {};

    const nameFilter = req.query.name ? String(req.query.name) : undefined;
    if (nameFilter) {
      const matched = Object.prototype.hasOwnProperty.call(viewMap, nameFilter)
        ? { [nameFilter]: viewMap[nameFilter] }
        : {};
      return res.json({ jobId: record.jobId, viewType, filter: nameFilter, data: matched });
    }

    return res.json({ jobId: record.jobId, viewType, keys: Object.keys(viewMap), data: viewMap });
  })
);

// 11. Query normalized PostgreSQL allocations for a solved job
app.get(
  '/api/jobs/:jobId/allocations',
  asyncHandler(async (req, res) => {
    const parsedId = JobIdParamSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      return res.status(400).json({ error: 'Invalid jobId format (expected UUID)' });
    }

    const clauses = ['job_id = $1'];
    const params: unknown[] = [parsedId.data];

    if (req.query.day) {
      params.push(String(req.query.day));
      clauses.push(`day_name = $${params.length}`);
    }
    if (req.query.room) {
      params.push(String(req.query.room));
      clauses.push(`room_name = $${params.length}`);
    }
    if (req.query.building) {
      params.push(String(req.query.building));
      clauses.push(`building_name = $${params.length}`);
    }
    if (req.query.subject) {
      params.push(String(req.query.subject));
      clauses.push(`subject_name = $${params.length}`);
    }
    if (req.query.teacher) {
      params.push(JSON.stringify([String(req.query.teacher)]));
      clauses.push(`teachers @> $${params.length}::jsonb`);
    }
    if (req.query.student) {
      params.push(JSON.stringify([String(req.query.student)]));
      clauses.push(`students @> $${params.length}::jsonb`);
    }

    const { rows } = await pool.query(
      `SELECT * FROM timetable_allocations WHERE ${clauses.join(' AND ')} ORDER BY day_name, hour_name, fet_activity_id`,
      params
    );

    return res.json({
      jobId: parsedId.data,
      count: rows.length,
      allocations: rows.map((r) => ({
        id: r.id,
        activityId: r.fet_activity_id,
        day: r.day_name,
        hour: r.hour_name,
        room: r.room_name,
        building: r.building_name,
        subject: r.subject_name,
        teachers: r.teachers,
        students: r.students,
        activityTags: r.activity_tags,
        duration: r.duration,
        isTimeLocked: r.is_time_locked,
        isSpaceLocked: r.is_space_locked,
      })),
    });
  })
);

const LockBodySchema = z.object({
  activityIds: z.array(z.number().int().positive()).optional(),
  lockTime: z.boolean().default(true),
  lockSpace: z.boolean().default(true),
});

// 12. Lock solved placements into project constraints (mirrors FET Timetable -> Lock)
app.post(
  '/api/jobs/:jobId/lock',
  asyncHandler(async (req, res) => {
    const parsedId = JobIdParamSchema.safeParse(req.params.jobId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid jobId UUID' });

    const parsedBody = LockBodySchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsedBody.error.flatten() });
    }

    const jobRes = await pool.query(
      `SELECT id, project_id, status FROM timetable_jobs WHERE id = $1`,
      [parsedId.data]
    );
    if (jobRes.rows.length === 0) return res.status(404).json({ error: 'Job not found' });
    const job = jobRes.rows[0];
    if (job.status !== 'DONE') {
      return res.status(409).json({ error: `Cannot lock job in status ${job.status}` });
    }
    if (!job.project_id) {
      return res.status(400).json({ error: 'Job is not linked to a persisted Neon DB project' });
    }

    const filterIds = parsedBody.data.activityIds;
    const allocRes = await pool.query(
      filterIds && filterIds.length > 0
        ? `SELECT * FROM timetable_allocations WHERE job_id = $1 AND fet_activity_id = ANY($2::int[])`
        : `SELECT * FROM timetable_allocations WHERE job_id = $1`,
      filterIds && filterIds.length > 0 ? [job.id, filterIds] : [job.id]
    );

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let lockedCount = 0;
      for (const row of allocRes.rows) {
        if (parsedBody.data.lockTime) {
          await client.query(
            `INSERT INTO constraints (id, project_id, category, constraint_type, weight_percentage, active, payload, comments)
             VALUES ($1, $2, 'TIME', 'ConstraintActivityPreferredStartingTime', 100, true, $3, $4)`,
            [
              randomUUID(),
              job.project_id,
              JSON.stringify({
                Activity_Id: row.fet_activity_id,
                Preferred_Day: row.day_name,
                Preferred_Hour: row.hour_name,
                Permanently_Locked: true,
              }),
              `Locked from job ${job.id}`,
            ]
          );
        }
        if (parsedBody.data.lockSpace && row.room_name) {
          await client.query(
            `INSERT INTO constraints (id, project_id, category, constraint_type, weight_percentage, active, payload, comments)
             VALUES ($1, $2, 'SPACE', 'ConstraintActivityPreferredRoom', 100, true, $3, $4)`,
            [
              randomUUID(),
              job.project_id,
              JSON.stringify({
                Activity_Id: row.fet_activity_id,
                Room: row.room_name,
                Permanently_Locked: true,
              }),
              `Locked from job ${job.id}`,
            ]
          );
        }
        await client.query(
          `UPDATE timetable_allocations
           SET is_time_locked = is_time_locked OR $1,
               is_space_locked = is_space_locked OR $2
           WHERE id = $3`,
          [parsedBody.data.lockTime, parsedBody.data.lockSpace && Boolean(row.room_name), row.id]
        );
        lockedCount += 1;
      }

      await client.query(`UPDATE timetable_jobs SET is_locked = true, updated_at = NOW() WHERE id = $1`, [job.id]);
      await client.query('COMMIT');
      return res.json({ jobId: job.id, projectId: job.project_id, lockedActivities: lockedCount });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

// 13. Unlock locked constraints generated from a job (mirrors FET Timetable -> Unlock)
app.post(
  '/api/jobs/:jobId/unlock',
  asyncHandler(async (req, res) => {
    const parsedId = JobIdParamSchema.safeParse(req.params.jobId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid jobId UUID' });

    const jobRes = await pool.query(`SELECT id, project_id FROM timetable_jobs WHERE id = $1`, [
      parsedId.data,
    ]);
    if (jobRes.rows.length === 0) return res.status(404).json({ error: 'Job not found' });
    const job = jobRes.rows[0];

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let removedConstraints = 0;
      if (job.project_id) {
        const delRes = await client.query(
          `DELETE FROM constraints WHERE project_id = $1 AND comments = $2`,
          [job.project_id, `Locked from job ${job.id}`]
        );
        removedConstraints = delRes.rowCount ?? 0;
      }
      await client.query(
        `UPDATE timetable_allocations SET is_time_locked = false, is_space_locked = false WHERE job_id = $1`,
        [job.id]
      );
      await client.query(`UPDATE timetable_jobs SET is_locked = false, updated_at = NOW() WHERE id = $1`, [job.id]);
      await client.query('COMMIT');
      return res.json({ jobId: job.id, unlocked: true, removedConstraints });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

// 14. Delete a job record and its cached output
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
  if (err && err.code === '23505') {
    return res.status(409).json({ error: 'Duplicate resource already exists', detail: err.detail });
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

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error('Startup failed:', err);
    process.exit(1);
  });
}
