import { controlKey } from './worker/solverControl';
import { promotionProblem } from './worker/promotionValidation';
import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { z } from 'zod';
import { initDb, pool } from './config/db';
import {
  extractCorrelationIds,
  logError,
  logInfo,
  logWarn,
  requestLoggerMiddleware,
} from './config/logger';
import { isRedisReady, redis, withTimeout } from './config/redis';
import { JobIdParamSchema, JobStatusSchema, RandomSeedSchema, TimetablePayloadSchema } from './xml/schema';
import { buildFetXml } from './xml/fetSerializer';
import { parseFetInputXml } from './xml/fetImporter';
import { fetQueue, RandomSeedConfig } from './worker/queue';
import { cancelActiveFetProcess } from './worker/processControl';
import { requestWorkerCancellation, cancellationKey } from './worker/cancellation';
import { drainWorker } from './worker/lifecycle';
import {
  getLatestJobProgress,
  publishJobEvent,
  subscribeJobEvents,
} from './worker/jobProgressBus';
import {
  isTerminalJobStatus,
  type SolveJobStreamStatus,
  type SolveStreamEventType,
  type SolverProgressEvent,
} from './worker/solverProgress';
import { healthRouter } from './routes/health';
import { fetCatalogRouter } from './routes/fetCatalog';
import { projectsRouter } from './routes/projects';
import { entitiesRouter } from './routes/entities';
import { constraintsRouter } from './routes/constraints';
import { webhooksRouter } from './routes/webhooks';
import { authRouter } from './routes/auth';
import {
  authenticate,
  authorize,
  enforceProjectMembership,
  Roles,
} from './middleware/auth';
import { generateRateLimiter, importFetRateLimiter } from './middleware/rateLimit';
import { rejectUnsafeXmlBody } from './xml/xmlSecurity';
import {
  applyAllocationMove,
  loadJobMoveContext,
  validateAllocationMove,
} from './services/moveService';
import { recommendSubstitutions } from './services/substitutionService';
import {
  ExportGroupBy,
  renderTimetableExcelXml,
  renderTimetableHtml,
} from './services/exportService';
import {
  compileProjectToFetXml,
  ExtraFetConstraint,
  resolveProject,
} from './services/projectService';
import {
  computeRoomOccupancy,
  computeStudentGaps,
  computeTeacherWorkload,
  computeTimetableQualityIndex,
} from './services/portfolioService';
import {
  asyncHandler,
  buildQueryFilters,
  enqueueJob,
  parseBody,
  parseOptionalPagination,
  parseUuidParam,
  QueueUnavailableError,
  runPaginatedQuery,
  withTransaction,
} from './routes/utils';

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY_HOPS === '2' ? 2 : 1);

const DEFAULT_CORS_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
  'https://fet-frontend-dev.ronaldgossoservices.workers.dev',
  'https://fet-frontend.ronaldgossoservices.workers.dev',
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
  credentials: true,
  methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'X-Request-Id'],
};

app.use(helmet());
app.use(cors(corsOptions));
app.use(requestLoggerMiddleware);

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

const OFFICIAL_XML_EXAMPLES: ReadonlyArray<readonly [string, string, string, string, number]> = [
  ['official-anna-university', 'Anna University Chennai', 'Official FET dataset (54 subjects, 26 teachers, 12 cohorts, 16 rooms, 164 activities, 125 constraints).', 'anna-university-chennai.fet', 60],
  ['official-batna-university', 'Batna University Mechanical Dept', 'Official FET dataset with full Year/Group/Subgroup hierarchy, buildings, tags, and 215 constraints (298 activities).', 'batna-university-mechanical.fet', 90],
  ['official-german-virtual-rooms', 'German Secondary School (Virtual Rooms)', 'Official FET dataset featuring virtual rooms, 33 teachers, 38 rooms, 589 activities, and 216 constraints.', 'german-secondary-virtual-rooms.fet', 90],
  ['official-sharif-university', 'Sharif University', 'Official FET dataset (35 teachers, 9 rooms, 7 activity tags, 136 activities, 189 constraints).', 'sharif-university.fet', 60],
  ['official-argentina-isj', 'Instituto San Jose (Argentina)', 'Official FET dataset (17 teachers, 6 rooms, 116 activities, 157 constraints).', 'argentina-horario-isj.fet', 60],
];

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
  ...OFFICIAL_XML_EXAMPLES.map(
    ([id, name, description, xmlFile, defaultTimeLimitSeconds]): ExampleEntry => ({
      id,
      name: `Official FET Example — ${name}`,
      description,
      format: 'xml',
      xmlPath: `examples/official-fet/${xmlFile}`,
      defaultTimeLimitSeconds,
    })
  ),
];

const API_DIRECTORY_ENDPOINTS = `
GET | /health | Liveness probe
GET | /health/ready | Deep readiness probe
GET | /metrics | Prometheus operational metrics
GET | /api/fet/catalog | FET 7.14.0 engine limits, modes & constraint catalog
GET | /api/projects | List all timetable projects in Neon DB
POST | /api/projects | Create project or ingest JSON payload into Neon DB
POST | /api/projects/import-fet | Import raw .fet XML directly into Neon DB
GET | /api/projects/:projectId | Get project metadata and entity counts (UUID or slug)
PATCH | /api/projects/:projectId | Update project institution name, mode, or comments
DELETE | /api/projects/:projectId | Delete project and all related records
GET | /api/projects/:projectId/export/fet | Compile Neon DB project into FET 7.14.0 .fet XML
GET | /api/projects/:projectId/export/json | Export complete project snapshot as JSON
GET | /api/projects/:projectId/export/csv/:entity | Export teachers|students|subjects|rooms|activities|timetable as CSV
POST | /api/projects/:projectId/import/csv/:entity | Import CSV into subjects|activity-tags|teachers|rooms|students
GET | /api/projects/:projectId/statistics | FET Statistics (workload, qualification audit, feasibility checks)
GET | /api/projects/:projectId/diagnostics | Pre-solve feasibility diagnostics (hard blockers & warnings)
POST | /api/projects/:projectId/diagnose | Automated infeasibility diagnosis with conflict clusters and relaxation candidates
POST | /api/projects/:projectId/generate | Generate single or multiple timetable variants from Neon DB
GET | /api/projects/:projectId/jobs | List solver jobs for a project
GET | /api/projects/:projectId/jobs/compare | Compare completed portfolio variants side-by-side by Timetable Quality Index
GET | /api/projects/:projectId/timetable/latest | Get latest solved timetable for a project
GET | /api/projects/:projectId/revisions | List project revision snapshots
POST | /api/projects/:projectId/revisions/:revId/restore | Restore a project revision atomically
POST | /api/projects/:projectId/clone | Clone project carrying over selected master data
GET | /api/projects/:id/calendar/:type/:name.ics | Signed read-only iCalendar feed (teacher|student|room|group)
GET/PUT | /api/projects/:projectId/days | List or replace ordered days
GET/PUT | /api/projects/:projectId/hours | List or replace ordered hours
CRUD | /api/projects/:projectId/buildings | Manage campus buildings
CRUD | /api/projects/:projectId/rooms | Manage real and virtual rooms
CRUD | /api/projects/:projectId/subjects | Manage subjects
CRUD | /api/projects/:projectId/activity-tags | Manage activity tags
CRUD | /api/projects/:projectId/teachers | Manage teachers & qualifiedSubjects
CRUD | /api/projects/:projectId/students | Manage 3-level Years -> Groups -> Subgroups
CRUD | /api/projects/:projectId/activities | Manage activities & split subactivities
POST | /api/projects/:projectId/activities/bulk | Transactional bulk create, update, or delete activities
CRUD | /api/projects/:projectId/constraints | Manage all FET time & space constraints
CRUD | /api/projects/:projectId/webhooks | Manage signed outgoing HTTPS webhooks per project
POST | /api/projects/:projectId/constraints/bulk | Transactional bulk create, toggle/reweight, or delete constraints
GET/POST | /api/projects/:projectId/constraints/presets | List and expand high-level constraint policy presets
POST | /api/timetables/validate | Stateless JSON validation & .fet XML preview
POST | /api/timetables/generate | Stateless JSON -> .fet XML -> queued solver job
POST | /api/timetables/import-fet | Stateless .fet XML -> JSON reverse-engineering parser
POST | /api/debug/raw-xml | Enqueue raw .fet XML directly
GET | /api/examples | List built-in & official FET test datasets
GET | /api/examples/:exampleId | Inspect built-in example payload & stats
POST | /api/examples/:exampleId/run | Run built-in example dataset through FET solver
GET | /api/jobs | List recent jobs
GET | /api/jobs/:jobId | Get job status and enriched multi-view result
GET | /api/jobs/:jobId/stream | Stream real-time SSE solver progress and timeout diagnostics
GET | /api/jobs/:jobId/views/:viewType | Get FET perspective view (teachers|students|rooms|days|conflicts)
GET | /api/jobs/:jobId/allocations | Query normalized solved placements from PostgreSQL
GET | /api/jobs/:jobId/analytics | Timetable quality KPIs and Timetable Quality Index (0-100)
GET | /api/jobs/:jobId/export/html | Export printable branded HTML timetable grid
GET | /api/jobs/:jobId/export/xlsx | Export multi-sheet Excel SpreadsheetML workbook
POST | /api/jobs/:jobId/lock | Lock solved activities in time/space (FET Lock)
POST | /api/jobs/:jobId/unlock | Unlock locked activities (FET Unlock)
POST | /api/jobs/:jobId/promote | Promote a completed solver job/variant to the project's Active Timetable
POST | /api/jobs/:jobId/allocations/:allocationId/validate-move | Validate interactive move across all 6 clash categories
POST | /api/jobs/:jobId/allocations/:allocationId/move | Commit validated move or swap and invalidate Redis cache
POST | /api/jobs/:jobId/resolve-subset | Re-solve unlocked activities while keeping locked allocations pinned
POST | /api/jobs/:jobId/substitutions | Recommend free qualified substitute teachers and replacement rooms
DELETE | /api/jobs/:jobId | Delete job record and cache
`
  .trim()
  .split('\n')
  .map((line) => {
    const [method, endpointPath, summary] = line.split(' | ');
    return { method, path: endpointPath, summary };
  });

// Root API directory
app.get(['/', '/api'], (_req, res) => {
  res.json({
    name: 'fet-timetabling-api',
    version: '2.0.0',
    status: 'ok',
    endpoints: API_DIRECTORY_ENDPOINTS,
  });
});

// Mount modular routers
app.use(healthRouter);
app.use(authRouter);

// 14. Signed read-only calendar feeds (.ics) for Google/Outlook/Apple subscription
app.get(
  '/api/projects/:id/calendar/:type/:name.ics',
  asyncHandler(async (req, res) => {
    const { id: projectIdOrSlug, type, name } = req.params;
    const calendarType = String(type);
    let calendarName: string;
    try {
      calendarName = decodeURIComponent(String(name));
    } catch {
      return res.status(400).json({ error: 'Invalid calendar name encoding' });
    }

    const validTypes = new Set(['teacher', 'student', 'room', 'group']);
    if (!validTypes.has(calendarType)) {
      return res.status(400).json({ error: `Invalid calendar type '${calendarType}'` });
    }

    const exp = req.query.exp ? Number(req.query.exp) : Number.NaN;
    const token = req.query.token ? String(req.query.token) : undefined;
    const secret = process.env.JWT_SECRET?.trim();
    const nowSec = Math.floor(Date.now() / 1000);

    if (!secret || !token || !Number.isInteger(exp) || exp <= nowSec) {
      return res.status(401).json({ error: 'Missing or expired calendar feed token' });
    }

    const message = `${projectIdOrSlug}:${calendarType}:${calendarName}:${exp}`;
    const expected = createHmac('sha256', secret).update(message).digest('base64url');
    if (expected.length !== token.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(token))) {
      return res.status(401).json({ error: 'Invalid calendar feed token' });
    }

    const project = await resolveProject(projectIdOrSlug);
    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }

    const jobRes = await pool.query(
      `SELECT id FROM timetable_jobs WHERE project_id = $1 AND status = 'DONE' ORDER BY is_active DESC, promoted_at DESC NULLS LAST, updated_at DESC LIMIT 1`,
      [project.id]
    );
    let allocations: any[] = [];
    if (jobRes.rows.length > 0) {
      const { rows } = await pool.query(
        `SELECT id, fet_activity_id, day_name, hour_name, room_name, subject_name, teachers, students, activity_tags, duration FROM timetable_allocations WHERE job_id = $1 ORDER BY day_name, hour_name, fet_activity_id`,
        [jobRes.rows[0].id]
      );
      allocations = rows;
    }

    const ics = buildIcsFeed(project, calendarType, calendarName, allocations);

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="FET-${calendarType}-${calendarName}.ics"`
    );
    res.setHeader('Cache-Control', 'private, no-cache');
    return res.send(ics);
  })
);

app.use(authenticate);
app.use(enforceProjectMembership);

function icsEscape(text: string): string {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function icsDateTime(d: Date): string {
  return (
    d.getUTCFullYear() +
    pad2(d.getUTCMonth() + 1) +
    pad2(d.getUTCDate()) +
    'T' +
    pad2(d.getUTCHours()) +
    pad2(d.getUTCMinutes()) +
    pad2(d.getUTCSeconds()) +
    'Z'
  );
}

function parseHourStart(hourName: string | undefined): { hour: number; minute: number } {
  const match = String(hourName).match(/(\d{1,2}):(\d{2})/);
  if (!match) return { hour: 8, minute: 0 };
  return { hour: Number.parseInt(match[1], 10), minute: Number.parseInt(match[2], 10) };
}

const WEEKDAY_OFFSET: Record<string, number> = {
  monday: 0,
  tuesday: 1,
  wednesday: 2,
  thursday: 3,
  friday: 4,
  saturday: 5,
  sunday: 6,
};

const CALENDAR_FEED_RECURRENCE_COUNT = 8;

interface CalendarAllocation {
  id?: string;
  fet_activity_id?: number;
  day_name?: string;
  hour_name?: string;
  room_name?: string;
  subject_name?: string;
  teachers?: string[];
  students?: string[];
  duration?: number;
}

function buildIcsFeed(
  project: { id: string; name: string; slug: string },
  calendarType: string,
  calendarName: string,
  allocations: CalendarAllocation[]
): string {
  const now = new Date();
  const nowStamp = icsDateTime(now);

  // Base date: most recent Monday 00:00 UTC (week containing now)
  const base = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const baseWeekday = base.getUTCDay() === 0 ? 6 : base.getUTCDay() - 1; // Monday=0..Sunday=6
  base.setUTCDate(base.getUTCDate() - baseWeekday);
  base.setUTCHours(0, 0, 0, 0);

  const events: string[] = [];
  for (const a of allocations) {
    let include = false;
    if (calendarType === 'teacher') {
      include = Array.isArray(a.teachers) && a.teachers.includes(calendarName);
    } else if (calendarType === 'student' || calendarType === 'group') {
      include = Array.isArray(a.students) && a.students.includes(calendarName);
    } else if (calendarType === 'room') {
      include = a.room_name === calendarName;
    }
    if (!include) continue;

    const start = parseHourStart(a.hour_name);
    const offset = WEEKDAY_OFFSET[String(a.day_name).toLowerCase()] ?? 0;
    const startDt = new Date(base);
    startDt.setUTCDate(base.getUTCDate() + offset);
    startDt.setUTCHours(start.hour, start.minute, 0, 0);
    const duration = Math.max(Number(a.duration ?? 1), 1);
    const endDt = new Date(startDt.getTime() + duration * 60 * 60 * 1000);

    const subject = icsEscape(a.subject_name || 'Activity');
    const teachers = Array.isArray(a.teachers) ? a.teachers.join(', ') : '';
    const students = Array.isArray(a.students) ? a.students.join(', ') : '';
    const location = icsEscape(a.room_name || '');
    const description = icsEscape(
      `Subject: ${subject}\nTeacher(s): ${teachers}\nStudent(s): ${students}\nActivity: ${a.fet_activity_id}`
    );
    const uidSeed = `${project.id}:${a.id ?? a.fet_activity_id ?? calendarName}:${calendarType}:${calendarName}`;
    const uid = createHash('sha256').update(uidSeed).digest('hex');

    events.push(
      [
        'BEGIN:VEVENT',
        `UID:${uid}@fet-server`,
        `DTSTAMP:${nowStamp}`,
        `DTSTART:${icsDateTime(startDt)}`,
        `DTEND:${icsDateTime(endDt)}`,
        `RRULE:FREQ=WEEKLY;COUNT=${CALENDAR_FEED_RECURRENCE_COUNT}`,
        `SUMMARY:${subject}`,
        location ? `LOCATION:${location}` : '',
        `DESCRIPTION:${description}`,
        'END:VEVENT',
      ].filter(Boolean).join('\n')
    );
  }

  const calName = icsEscape(`${project.name} (${calendarType}: ${calendarName})`);
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//FET Timetabling//Calendar Feed//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:' + calName,
    'X-WR-TIMEZONE:UTC',
    ...events,
    'END:VCALENDAR',
  ].join('\n') + '\n';
}

app.use(fetCatalogRouter);
app.use(projectsRouter);
app.use(entitiesRouter);
app.use(constraintsRouter);
app.use(webhooksRouter);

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
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  generateRateLimiter,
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
app.post(
  '/api/timetables/import-fet',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  importFetRateLimiter,
  rejectUnsafeXmlBody,
  (req, res) => {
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
  }
);

// 4. Direct Raw .fet XML Test Endpoint
app.post(
  '/api/debug/raw-xml',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  importFetRateLimiter,
  rejectUnsafeXmlBody,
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
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  generateRateLimiter,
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
      logWarn('redis_cache_read_failed', { jobId, error: cacheErr.message });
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
    ).catch((err) => logWarn('redis_cache_backfill_failed', { jobId, error: err.message }));
  }

  const resultObj =
    row.result && typeof row.result === 'object' ? (row.result as Record<string, unknown>) : null;

  return {
    jobId: row.id as string,
    projectId: row.project_id as string | null,
    status: row.status as string,
    source: 'postgres' as const,
    result: row.result,
    error: row.error as string | null,
    softConflictWeight: row.soft_conflict_weight !== null ? Number(row.soft_conflict_weight) : null,
    isLocked: Boolean(row.is_locked),
    ...(resultObj?.recoverySnapshots !== undefined ? { recoverySnapshots: resultObj.recoverySnapshots as Record<string, unknown>, selectedSnapshot: resultObj.selectedSnapshot as string | null } : {}),
    ...(Array.isArray(resultObj?.initialActivityOrder) ? { initialActivityOrder: resultObj.initialActivityOrder as SolverProgressEvent["initialActivityOrder"] } : {}),
    ...(resultObj?.partialSchedule !== undefined
      ? { partialSchedule: resultObj.partialSchedule }
      : {}),
    ...(Array.isArray(resultObj?.unplacedActivityIds)
      ? { unplacedActivityIds: resultObj.unplacedActivityIds }
      : {}),
    ...(Array.isArray(resultObj?.unplacedActivities)
      ? { unplacedActivities: resultObj.unplacedActivities }
      : {}),
    ...(typeof resultObj?.highestStage === 'number'
      ? { highestStage: resultObj.highestStage }
      : {}),
    ...(typeof resultObj?.placedActivities === 'number'
      ? { placedActivities: resultObj.placedActivities }
      : {}),
    ...(typeof resultObj?.totalActivities === 'number'
      ? { totalActivities: resultObj.totalActivities }
      : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function eventTypeForStatus(status: string): SolveStreamEventType {
  switch (status) {
    case 'DONE':
      return 'complete';
    case 'TIMEOUT':
      return 'timeout';
    case 'FAILED':
      return 'error';
    case 'CANCELLED':
      return 'status';
    default:
      return 'progress';
  }
}

function buildStreamSnapshotFromRecord(
  record: NonNullable<Awaited<ReturnType<typeof fetchJobRecord>>>,
  cachedProgress: SolverProgressEvent | null
): SolverProgressEvent {
  if (cachedProgress && cachedProgress.status === record.status) {
    return cachedProgress;
  }

  const resultObj =
    record.result && typeof record.result === 'object'
      ? (record.result as Record<string, unknown>)
      : null;
  const createdMs =
    'createdAt' in record && record.createdAt ? new Date(record.createdAt).getTime() : Date.now();
  const updatedMs =
    'updatedAt' in record && record.updatedAt ? new Date(record.updatedAt).getTime() : Date.now();
  const elapsedMs = Math.max(0, updatedMs - createdMs);
  const status = record.status as SolveJobStreamStatus;

  return {
    type: eventTypeForStatus(status),
    jobId: record.jobId,
    status,
    placedActivities:
      typeof resultObj?.placedActivities === 'number'
        ? resultObj.placedActivities
        : cachedProgress?.placedActivities ?? 0,
    totalActivities:
      typeof resultObj?.totalActivities === 'number'
        ? resultObj.totalActivities
        : cachedProgress?.totalActivities ?? 0,
    highestStage:
      typeof resultObj?.highestStage === 'number'
        ? resultObj.highestStage
        : cachedProgress?.highestStage ?? 0,
    elapsedMs,
    elapsedSeconds: Number((elapsedMs / 1000).toFixed(2)),
    updatedAt: new Date(updatedMs).toISOString(),
    softConflictWeight: 'softConflictWeight' in record ? record.softConflictWeight : null,
    error: record.error ?? null,
    ...(resultObj?.recoverySnapshots !== undefined ? { recoverySnapshots: resultObj.recoverySnapshots as Record<string, unknown>, selectedSnapshot: resultObj.selectedSnapshot as string | null } : {}),
    ...(Array.isArray(resultObj?.initialActivityOrder) ? { initialActivityOrder: resultObj.initialActivityOrder as SolverProgressEvent["initialActivityOrder"] } : {}),
    ...(resultObj?.partialSchedule !== undefined
      ? { partialSchedule: resultObj.partialSchedule as SolverProgressEvent['partialSchedule'] }
      : {}),
    ...(Array.isArray(resultObj?.unplacedActivityIds)
      ? { unplacedActivityIds: resultObj.unplacedActivityIds as number[] }
      : {}),
    ...(Array.isArray(resultObj?.unplacedActivities)
      ? {
          unplacedActivities:
            resultObj.unplacedActivities as SolverProgressEvent['unplacedActivities'],
        }
      : {}),
    ...(Array.isArray(resultObj?.structuredLogs)
      ? { logs: resultObj.structuredLogs as SolverProgressEvent['logs'] }
      : Array.isArray(resultObj?.logs)
        ? { logs: resultObj.logs as SolverProgressEvent['logs'] }
        : cachedProgress?.logs
          ? { logs: cachedProgress.logs }
          : { logs: [] }),
  };
}

function writeSseFrame(res: Response, event: SolverProgressEvent) {
  res.write(`event: ${event.type}\n`);
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

// 9a. Server-Sent Events stream for real-time solver progress (500ms cadence)
app.get(
  '/api/jobs/:jobId/stream',
  asyncHandler(async (req, res) => {
    const parsedId = JobIdParamSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      return res.status(400).json({ error: 'Invalid jobId format (expected UUID)' });
    }

    const jobId = parsedId.data;
    const record = await fetchJobRecord(jobId);
    if (!record) {
      return res.status(404).json({ error: 'Job not found' });
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const cachedProgress = await getLatestJobProgress(jobId);
    let latestEvent = buildStreamSnapshotFromRecord(record, cachedProgress);
    let closed = false;
    let interval: NodeJS.Timeout | null = null;
    let unsubscribe: (() => void) | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      if (!res.writableEnded) {
        res.end();
      }
    };

    writeSseFrame(res, latestEvent);
    if (isTerminalJobStatus(latestEvent.status)) {
      cleanup();
      return;
    }

    unsubscribe = subscribeJobEvents(jobId, (incoming) => {
      if (closed) return;
      latestEvent = incoming;
      writeSseFrame(res, incoming);
      if (isTerminalJobStatus(incoming.status)) {
        cleanup();
      }
    });

    interval = setInterval(() => {
      if (closed) return;
      const frame: SolverProgressEvent = {
        ...latestEvent,
        type: 'progress',
        updatedAt: new Date().toISOString(),
      };
      writeSseFrame(res, frame);
    }, 500);

    req.on('close', cleanup);
  })
);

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

    if (record.status === 'RUNNING') {
      const progress = await getLatestJobProgress(parsedId.data);
      if (progress?.status === 'RUNNING') return res.json({...record, ...progress, progress});
    }
    return res.json(record);
  })
);

app.post('/api/jobs/:jobId/control', authorize(Roles.ADMIN, Roles.SCHEDULER), asyncHandler(async (req, res) => {
  const jobId = parseUuidParam(req.params.jobId, 'jobId', res);
  if (!jobId) return;
  const body = z.object({ action: z.enum(['pause', 'resume', 'stop']),
    choice: z.enum(['current', 'highest']).default('highest') }).safeParse(req.body);
  if (!body.success) return res.status(400).json({error:'Invalid solver control request'});
  const { rows } = await pool.query('SELECT status FROM timetable_jobs WHERE id = $1', [jobId]);
  if (!rows.length) return res.status(404).json({error:'Job not found'});
  if (rows[0].status !== 'RUNNING') return res.status(409).json({error:'Only running jobs support controls'});
  if (!isRedisReady()) return res.status(503).json({error:'Worker control unavailable'});
  const {action, choice} = body.data;
  if (action !== 'stop' && process.platform === 'win32') {
    return res.status(409).json({error:'Pause and resume require a POSIX worker'});
  }
  if (action === 'stop') {
    await withTimeout(redis.set(cancellationKey(jobId), 'stop:' + choice, 'EX', 86400), 1500, 'Request stop');
  } else {
    await withTimeout(redis.set(controlKey(jobId), action === 'pause' ? 'paused' : 'running', 'EX', 86400), 1500, 'Request control');
  }
  return res.status(202).json({jobId, action, choice, requested:true});
}));

app.post(
  '/api/jobs/:jobId/cancel',
  asyncHandler(async (req, res) => {
    const parsedId = JobIdParamSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      return res.status(400).json({ error: 'Invalid jobId format (expected UUID)' });
    }

    const jobId = parsedId.data;
    const { rows } = await pool.query(
      `SELECT status FROM timetable_jobs WHERE id = $1`,
      [jobId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Job not found' });
    }

    let status = rows[0].status as string;
    if (status !== 'PENDING' && status !== 'RUNNING') {
      return res.status(409).json({
        error: `Job cannot be cancelled while ${status}`,
        status,
      });
    }

    if (status === 'PENDING') {
      const queuedJob = await fetQueue.getJob(jobId);
      if (queuedJob) {
        const queueState = await queuedJob.getState();
        if (queueState === 'active') {
          status = 'RUNNING';
        } else if (
          ['waiting', 'waiting-children', 'delayed', 'prioritized', 'paused'].includes(
            queueState
          )
        ) {
          try {
            await queuedJob.remove();
          } catch (error) {
            if ((await queuedJob.getState()) !== 'active') throw error;
            status = 'RUNNING';
          }
        } else {
          return res.status(409).json({
            error: `Job cannot be cancelled while queue state is ${queueState}`,
            status: queueState,
          });
        }
      }

      if (status === 'PENDING') {
        await pool.query(
          `UPDATE timetable_jobs
           SET status = 'CANCELLED', error = 'Cancelled before execution', updated_at = NOW()
           WHERE id = $1 AND status = 'PENDING'`,
          [jobId]
        );
        await publishJobEvent(jobId, {
          type: 'status',
          jobId,
          status: 'CANCELLED',
          placedActivities: 0,
          totalActivities: 0,
          highestStage: 0,
          elapsedMs: 0,
          elapsedSeconds: 0,
          updatedAt: new Date().toISOString(),
          error: 'Cancelled before execution',
        });
        return res.json({ jobId, status: 'CANCELLED' });
      }
    }

    const terminated = await cancelActiveFetProcess(jobId);
    if (!terminated) {
      if (isRedisReady()) {
        const remoteStatus = await requestWorkerCancellation(jobId);
        return res.status(remoteStatus === 'RUNNING' ? 202 : 200).json({
          jobId,
          status: remoteStatus,
          cancellationRequested: true,
        });
      }
      return res.status(409).json({
        error: 'Job is active but no local fet-cl process is available to cancel',
        status: 'RUNNING',
      });
    }

    const workDir = path.join(os.tmpdir(), 'fet_jobs', jobId);
    await fs.rm(workDir, { recursive: true, force: true });
    await pool.query(
      `UPDATE timetable_jobs
       SET status = 'CANCELLED', error = 'Cancelled by request', updated_at = NOW()
       WHERE id = $1 AND status = 'RUNNING'`,
      [jobId]
    );
    const { rows: finalRows } = await pool.query(
      `SELECT status FROM timetable_jobs WHERE id = $1`,
      [jobId]
    );
    const finalStatus = (finalRows[0]?.status ?? 'CANCELLED') as SolveJobStreamStatus;
    if (finalStatus === 'CANCELLED') {
      await publishJobEvent(jobId, {
        type: 'status',
        jobId,
        status: 'CANCELLED',
        placedActivities: 0,
        totalActivities: 0,
        highestStage: 0,
        elapsedMs: 0,
        elapsedSeconds: 0,
        updatedAt: new Date().toISOString(),
        error: 'Cancelled by request',
      });
    }
    return res.json({ jobId, status: finalStatus });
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
        softConflicts: record.result.softConflicts ?? { totalWeight: null, totalConflicts: null, brokenConstraintCount: null, violations: [], raw: '', lines: [] },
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

    const pagination = parseOptionalPagination(req, res);
    if (!pagination) return;

    const { whereSql: baseWhereSql, params: baseParams } = buildQueryFilters('job_id', parsedId.data, [
      { column: 'day_name', value: req.query.day ? String(req.query.day) : undefined },
      { column: 'room_name', value: req.query.room ? String(req.query.room) : undefined },
      { column: 'building_name', value: req.query.building ? String(req.query.building) : undefined },
      { column: 'subject_name', value: req.query.subject ? String(req.query.subject) : undefined },
      { column: 'teachers', value: req.query.teacher, mode: 'jsonb-array' },
      { column: 'students', value: req.query.student, mode: 'jsonb-array' },
    ]);

    const params = [...baseParams];
    let whereSql = baseWhereSql;
    if (pagination.search) {
      params.push(`%${pagination.search}%`);
      whereSql = `${baseWhereSql} AND (subject_name ILIKE $${params.length} OR COALESCE(room_name, '') ILIKE $${params.length} OR COALESCE(building_name, '') ILIKE $${params.length})`;
    }

    const { rows, total, paginationField } = await runPaginatedQuery({
      table: 'timetable_allocations',
      whereSql,
      params,
      orderBy: 'day_name, hour_name, fet_activity_id',
      pagination,
    });

    return res.json({
      jobId: parsedId.data,
      count: total,
      ...paginationField,
      allocations: rows.map((r) => ({
        id: r.id,
        activityId: r.fet_activity_id,
        day: r.day_name,
        hour: r.hour_name,
        room: r.room_name,
        realRooms: r.real_rooms ?? [],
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

// 13. Timetable quality analytics for a solved job
app.get(
  '/api/jobs/:jobId/analytics',
  asyncHandler(async (req, res) => {
    const parsedId = JobIdParamSchema.safeParse(req.params.jobId);
    if (!parsedId.success) {
      return res.status(400).json({ error: 'Invalid jobId format (expected UUID)' });
    }
    const jobId = parsedId.data;

    const jobRes = await pool.query(
      `SELECT id, project_id, status, soft_conflict_weight FROM timetable_jobs WHERE id = $1`,
      [jobId]
    );
    if (jobRes.rows.length === 0) {
      return res.status(404).json({ error: 'Job not found' });
    }
    const job = jobRes.rows[0];

    const { rows: allocations } = await pool.query(
      `SELECT id, fet_activity_id, day_name, hour_name, room_name, building_name, subject_name, teachers, students, duration FROM timetable_allocations WHERE job_id = $1 ORDER BY day_name, hour_name, fet_activity_id`,
      [jobId]
    );

    if (!job.project_id) {
      return res.status(400).json({ error: 'Job is not linked to a persisted Neon DB project' });
    }

    const projectId = job.project_id;

    const [daysRes, hoursRes, roomsRes, teachersRes, setsRes] = await Promise.all([
      pool.query(`SELECT * FROM project_days WHERE project_id = $1 ORDER BY sort_order`, [projectId]),
      pool.query(`SELECT * FROM project_hours WHERE project_id = $1 ORDER BY sort_order`, [projectId]),
      pool.query(`SELECT * FROM rooms WHERE project_id = $1 ORDER BY name`, [projectId]),
      pool.query(`SELECT * FROM teachers WHERE project_id = $1 ORDER BY name`, [projectId]),
      pool.query(`SELECT * FROM student_sets WHERE project_id = $1 ORDER BY level, name`, [projectId]),
    ]);

    const days = daysRes.rows.map((r) => r.name);
    const hours = hoursRes.rows.map((r) => r.name);
    const hourIndex: Record<string, number> = {};
    hours.forEach((h, i) => (hourIndex[h] = i));

    const teachers = teachersRes.rows.map((r) => r.name);
    const studentSets = setsRes.rows.map((r) => r.name);

    const allocs = allocations.map((r) => ({
      id: r.id,
      activityId: r.fet_activity_id,
      day: r.day_name,
      hour: r.hour_name,
      room: r.room_name,
      duration: Number(r.duration ?? 1),
      subject: r.subject_name,
      teachers: Array.isArray(r.teachers) ? (r.teachers as string[]) : [],
      students: Array.isArray(r.students) ? (r.students as string[]) : [],
      building: r.building_name,
    }));

    const occupancy = computeRoomOccupancy(allocs, days, hours, roomsRes.rows.length);
    const workload = computeTeacherWorkload(allocs, teachers);
    const gaps = computeStudentGaps(allocs, studentSets, days, hourIndex);
    const qualityIndex = computeTimetableQualityIndex(occupancy.utilizationPercent, workload.equityScore, gaps.totalGaps, gaps.averageGap);

    return res.json({
      jobId,
      projectId,
      status: job.status,
      computedAt: new Date().toISOString(),
      roomOccupancy: {
        days,
        hours,
        matrix: occupancy.matrix,
        totalSlots: occupancy.totalSlots,
        usedSlots: occupancy.usedCount,
        unusedSlots: occupancy.unusedSlots,
        utilizationPercent: Math.round(occupancy.utilizationPercent * 100) / 100,
      },
      teacherWorkload: {
        perTeacher: workload.perTeacher,
        teacherCount: workload.teacherCount,
        meanWorkload: Math.round(workload.meanWorkload * 100) / 100,
        varianceWorkload: Math.round(workload.varianceWorkload * 100) / 100,
        stdDevWorkload: Math.round(workload.stdDevWorkload * 100) / 100,
        coefficientOfVariation: Math.round(workload.cv * 100) / 100,
        equityScore: Math.round(workload.equityScore * 100) / 100,
      },
      studentGaps: {
        gapHistogram: gaps.gapHistogram,
        totalGaps: gaps.totalGaps,
        averageGap: Math.round(gaps.averageGap * 100) / 100,
      },
      qualityIndex,
    });
  })
);

const LockBodySchema = z.object({
  activityIds: z.array(z.number().int().positive()).optional(),
  lockTime: z.boolean().default(true),
  lockSpace: z.boolean().default(true),
});

async function insertLockConstraint(
  client: import('pg').PoolClient,
  projectId: string,
  category: 'TIME' | 'SPACE',
  constraintType: string,
  payload: Record<string, unknown>,
  jobId: string
) {
  await client.query(
    `INSERT INTO constraints (id, project_id, category, constraint_type, weight_percentage, active, payload, comments)
     VALUES ($1, $2, $3, $4, 100, true, $5, $6)`,
    [randomUUID(), projectId, category, constraintType, JSON.stringify(payload), `Locked from job ${jobId}`]
  );
}

// 12. Lock solved placements into project constraints (mirrors FET Timetable -> Lock)
app.post(
  '/api/jobs/:jobId/lock',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const jobId = parseUuidParam(req.params.jobId, 'jobId', res);
    if (!jobId) return;
    const body = parseBody(LockBodySchema, req.body ?? {}, res);
    if (!body) return;

    const jobRes = await pool.query(
      `SELECT id, project_id, status FROM timetable_jobs WHERE id = $1`,
      [jobId]
    );
    if (jobRes.rows.length === 0) return res.status(404).json({ error: 'Job not found' });
    const job = jobRes.rows[0];
    if (job.status !== 'DONE') {
      return res.status(409).json({ error: `Cannot lock job in status ${job.status}` });
    }
    if (!job.project_id) {
      return res.status(400).json({ error: 'Job is not linked to a persisted Neon DB project' });
    }

    const filterIds = body.activityIds;
    const allocRes = await pool.query(
      filterIds && filterIds.length > 0
        ? `SELECT * FROM timetable_allocations WHERE job_id = $1 AND fet_activity_id = ANY($2::int[])`
        : `SELECT * FROM timetable_allocations WHERE job_id = $1`,
      filterIds && filterIds.length > 0 ? [job.id, filterIds] : [job.id]
    );

    const lockedCount = await withTransaction(async (client) => {
      let count = 0;
      for (const row of allocRes.rows) {
        if (body.lockTime) {
          await insertLockConstraint(
            client,
            job.project_id,
            'TIME',
            'ConstraintActivityPreferredStartingTime',
            {
              Activity_Id: row.fet_activity_id,
              Preferred_Day: row.day_name,
              Preferred_Hour: row.hour_name,
              Permanently_Locked: true,
            },
            job.id
          );
        }
        if (body.lockSpace && row.room_name) {
          await insertLockConstraint(
            client,
            job.project_id,
            'SPACE',
            'ConstraintActivityPreferredRoom',
            {
              Activity_Id: row.fet_activity_id,
              Room: row.room_name,
              Permanently_Locked: true,
            },
            job.id
          );
        }
        await client.query(
          `UPDATE timetable_allocations
           SET is_time_locked = is_time_locked OR $1,
               is_space_locked = is_space_locked OR $2
           WHERE id = $3`,
          [body.lockTime, body.lockSpace && Boolean(row.room_name), row.id]
        );
        count += 1;
      }

      await client.query(`UPDATE timetable_jobs SET is_locked = true, updated_at = NOW() WHERE id = $1`, [job.id]);
      return count;
    });

    return res.json({ jobId: job.id, projectId: job.project_id, lockedActivities: lockedCount });
  })
);

const PromoteJobBodySchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  variantIndex: z.coerce.number().int().min(1).max(10).optional(),
});

async function canAccessProjectForUser(
  projectId: string,
  user: NonNullable<Request['user']>
): Promise<boolean> {
  const projRes = await pool.query(`SELECT id, organization_id FROM projects WHERE id = $1`, [projectId]);
  const projectOrgId = (projRes.rows[0] as { organization_id?: string | null } | undefined)?.organization_id ?? null;

  if (projectOrgId) {
    if (user.organizationId && user.organizationId === projectOrgId) {
      return true;
    }
    const orgMember = await pool.query(
      `SELECT role FROM organization_members WHERE organization_id = $1 AND user_id = $2`,
      [projectOrgId, user.id]
    );
    return orgMember.rows.length > 0;
  }

  if (user.role === Roles.ADMIN) {
    return true;
  }

  const membership = await pool.query(
    `SELECT id FROM project_memberships WHERE project_id = $1 AND user_id = $2`,
    [projectId, user.id]
  );
  return membership.rows.length > 0;
}

// 12b. Promote a solved job/variant to the project's Active Timetable
app.post(
  '/api/jobs/:jobId/promote',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const jobId = parseUuidParam(req.params.jobId, 'jobId', res);
    if (!jobId) return;
    const body = parseBody(PromoteJobBodySchema, req.body ?? {}, res);
    if (!body) return;

    const jobRes = await pool.query(
      `SELECT id, project_id, status, is_active, promoted_at FROM timetable_jobs WHERE id = $1`,
      [jobId]
    );
    if (jobRes.rows.length === 0) return res.status(404).json({ error: 'Job not found' });
    const job = jobRes.rows[0];

    if (!job.project_id) {
      return res.status(400).json({ error: 'Job is not linked to a persisted project' });
    }

    if (body.projectId) {
      const resolved = await resolveProject(body.projectId);
      if (!resolved || resolved.id !== job.project_id) {
        return res.status(409).json({ error: 'Job does not belong to the specified project' });
      }
    }

    if (req.user && !(await canAccessProjectForUser(job.project_id, req.user))) {
      return res.status(403).json({ error: 'Forbidden: cross-tenant access denied' });
    }

    if (job.status !== 'DONE') {
      return res.status(409).json({
        error: `Cannot promote job in status ${job.status}; only DONE timetables can be promoted`,
      });
    }

    const promotedAt = await withTransaction(async (client) => {
      // Serialize promotions for the project and re-read the candidate under lock.
      await client.query('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [job.project_id]);
      const locked = await client.query(
        'SELECT status, project_id, result FROM timetable_jobs WHERE id = $1 FOR UPDATE', [jobId]
      );
      const candidate = locked.rows[0];
      if (!candidate || candidate.project_id !== job.project_id || candidate.status !== 'DONE') {
        return { problem: 'The candidate changed. Refresh and try again.' };
      }
      const problem = promotionProblem(candidate.result);
      if (problem) return { problem };
      await client.query(
        `UPDATE timetable_jobs SET is_active = FALSE WHERE project_id = $1 AND is_active = TRUE AND id <> $2`,
        [job.project_id, job.id]
      );
      const updated = await client.query(
        `UPDATE timetable_jobs SET is_active = TRUE, promoted_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING promoted_at`,
        [job.id]
      );
      return { date: updated.rows[0]?.promoted_at ?? new Date() };
    });
    if ('problem' in promotedAt) return res.status(409).json({ code: 'INVALID_TIMETABLE', error: promotedAt.problem });
    const promotionDate = promotedAt.date;

    return res.json({
      projectId: job.project_id,
      activeJobId: job.id,
      ...(body.variantIndex !== undefined ? { activeVariantIndex: body.variantIndex } : {}),
      promotedAt: promotionDate instanceof Date ? promotionDate.toISOString() : String(promotionDate),
    });
  })
);

// 13. Unlock locked constraints generated from a job (mirrors FET Timetable -> Unlock)
app.post(
  '/api/jobs/:jobId/unlock',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const jobId = parseUuidParam(req.params.jobId, 'jobId', res);
    if (!jobId) return;

    const jobRes = await pool.query(`SELECT id, project_id FROM timetable_jobs WHERE id = $1`, [jobId]);
    if (jobRes.rows.length === 0) return res.status(404).json({ error: 'Job not found' });
    const job = jobRes.rows[0];

    const removedConstraints = await withTransaction(async (client) => {
      let removed = 0;
      if (job.project_id) {
        const delRes = await client.query(
          `DELETE FROM constraints WHERE project_id = $1 AND comments = $2`,
          [job.project_id, `Locked from job ${job.id}`]
        );
        removed = delRes.rowCount ?? 0;
      }
      await client.query(
        `UPDATE timetable_allocations SET is_time_locked = false, is_space_locked = false WHERE job_id = $1`,
        [job.id]
      );
      await client.query(`UPDATE timetable_jobs SET is_locked = false, updated_at = NOW() WHERE id = $1`, [job.id]);
      return removed;
    });

    return res.json({ jobId: job.id, unlocked: true, removedConstraints });
  })
);

const ValidateMoveBodySchema = z.object({
  targetDay: z.string().trim().min(1),
  targetHour: z.string().trim().min(1),
  targetRoom: z.string().trim().min(1).nullable().optional(),
  targetRealRooms: z.array(z.string().trim().min(1)).optional(),
});

const CommitMoveBodySchema = ValidateMoveBodySchema.extend({
  swapWithAllocationId: z.string().uuid().optional(),
});

const ResolveSubsetBodySchema = z.object({
  unlockActivityIds: z.array(z.number().int().positive()).optional(),
  timeLimitSeconds: z.number().int().min(1).max(300).optional(),
  randomSeed: RandomSeedSchema.optional(),
});

// 13b. Validate an interactive allocation move across 6 clash categories (< 15ms p95)
app.post(
  '/api/jobs/:jobId/allocations/:allocationId/validate-move',
  asyncHandler(async (req, res) => {
    const jobId = parseUuidParam(req.params.jobId, 'jobId', res);
    if (!jobId) return;
    const allocationId = parseUuidParam(req.params.allocationId, 'allocationId', res);
    if (!allocationId) return;
    const body = parseBody(ValidateMoveBodySchema, req.body, res);
    if (!body) return;

    const ctx = await loadJobMoveContext(jobId, allocationId);
    if ('error' in ctx) {
      return res.status(ctx.status ?? 500).json({ error: ctx.error });
    }

    const result = validateAllocationMove({
      snapshot: ctx.snapshot,
      allocations: ctx.allocations,
      sourceAllocation: ctx.sourceAllocation,
      targetDay: body.targetDay,
      targetHour: body.targetHour,
      targetRoom: body.targetRoom,
      targetRealRooms: body.targetRealRooms,
    });

    return res.json(result);
  })
);

// 13c. Commit a validated allocation move (or atomic 2-way swap) and invalidate Redis cache
app.post(
  '/api/jobs/:jobId/allocations/:allocationId/move',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const jobId = parseUuidParam(req.params.jobId, 'jobId', res);
    if (!jobId) return;
    const allocationId = parseUuidParam(req.params.allocationId, 'allocationId', res);
    if (!allocationId) return;
    const body = parseBody(CommitMoveBodySchema, req.body, res);
    if (!body) return;

    const ctx = await loadJobMoveContext(jobId, allocationId);
    if ('error' in ctx) {
      return res.status(ctx.status ?? 500).json({ error: ctx.error });
    }

    let swapAllocation = undefined;
    const ignoreIds = new Set<string>();
    if (body.swapWithAllocationId) {
      swapAllocation = ctx.allocations.find((a) => a.id === body.swapWithAllocationId);
      if (!swapAllocation) {
        return res.status(404).json({ error: 'Swap target allocation not found' });
      }
      ignoreIds.add(swapAllocation.id);
    }

    const validation = validateAllocationMove({
      snapshot: ctx.snapshot,
      allocations: ctx.allocations,
      sourceAllocation: ctx.sourceAllocation,
      targetDay: body.targetDay,
      targetHour: body.targetHour,
      targetRoom: body.targetRoom,
      targetRealRooms: body.targetRealRooms,
      ignoreAllocationIds: ignoreIds.size > 0 ? ignoreIds : undefined,
      includeSuggestions: !body.swapWithAllocationId,
    });

    if (!validation.valid) {
      return res.status(409).json({
        error: 'Move violates scheduling constraints',
        ...validation,
      });
    }

    if (swapAllocation) {
      const swapCheck = validateAllocationMove({
        snapshot: ctx.snapshot,
        allocations: ctx.allocations,
        sourceAllocation: swapAllocation,
        targetDay: ctx.sourceAllocation.day_name,
        targetHour: ctx.sourceAllocation.hour_name,
        targetRoom: ctx.sourceAllocation.room_name,
        targetRealRooms: Array.isArray(ctx.sourceAllocation.real_rooms)
          ? ctx.sourceAllocation.real_rooms
          : [],
        ignoreAllocationIds: new Set([ctx.sourceAllocation.id]),
        includeSuggestions: false,
      });
      if (!swapCheck.valid) {
        return res.status(409).json({
          error: 'Swap target violates scheduling constraints in source slot',
          ...swapCheck,
        });
      }
    }

    const applied = await applyAllocationMove({
      jobId: ctx.job.id,
      snapshot: ctx.snapshot,
      sourceAllocation: ctx.sourceAllocation,
      targetDay: body.targetDay,
      targetHour: body.targetHour,
      resolvedRoom: validation.resolvedRoom,
      resolvedRealRooms: validation.resolvedRealRooms,
      resolvedBuilding: validation.resolvedBuilding,
      swapAllocation,
    });

    return res.json({
      moved: true,
      jobId: ctx.job.id,
      allocation: applied.allocation,
      swappedAllocation: applied.swappedAllocation,
      cacheInvalidated: true,
    });
  })
);

// 13d. Re-solve unlocked subset while pinning locked allocations as temporary FET constraints
app.post(
  '/api/jobs/:jobId/resolve-subset',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  generateRateLimiter,
  asyncHandler(async (req, res) => {
    const jobId = parseUuidParam(req.params.jobId, 'jobId', res);
    if (!jobId) return;
    const body = parseBody(ResolveSubsetBodySchema, req.body ?? {}, res);
    if (!body) return;

    const jobRes = await pool.query<{ id: string; project_id: string | null; status: string }>(
      `SELECT id, project_id, status FROM timetable_jobs WHERE id = $1`,
      [jobId]
    );
    if (jobRes.rows.length === 0) return res.status(404).json({ error: 'Job not found' });
    const job = jobRes.rows[0];
    if (!job.project_id) {
      return res.status(400).json({ error: 'Job is not linked to a persisted project' });
    }

    const { rows: allocRows } = await pool.query<{
      fet_activity_id: number;
      day_name: string;
      hour_name: string;
      room_name: string | null;
      is_time_locked: boolean;
      is_space_locked: boolean;
    }>(
      `SELECT fet_activity_id, day_name, hour_name, room_name, is_time_locked, is_space_locked
       FROM timetable_allocations
       WHERE job_id = $1
       ORDER BY fet_activity_id ASC`,
      [job.id]
    );

    const unlockSet = body.unlockActivityIds?.length ? new Set(body.unlockActivityIds) : null;
    const extraConstraints: ExtraFetConstraint[] = [];
    let pinnedCount = 0;
    let unlockedCount = 0;

    for (const row of allocRows) {
      const isPinnedTime = unlockSet ? !unlockSet.has(row.fet_activity_id) : row.is_time_locked;
      const isPinnedSpace = unlockSet
        ? !unlockSet.has(row.fet_activity_id) && Boolean(row.room_name)
        : row.is_space_locked && Boolean(row.room_name);

      if (isPinnedTime || isPinnedSpace) {
        pinnedCount += 1;
      } else {
        unlockedCount += 1;
      }

      if (isPinnedTime) {
        extraConstraints.push({
          category: 'TIME',
          constraintType: 'ConstraintActivityPreferredStartingTime',
          payload: {
            Activity_Id: row.fet_activity_id,
            Preferred_Day: row.day_name,
            Preferred_Hour: row.hour_name,
            Permanently_Locked: true,
          },
          comments: `Subset resolve pin from job ${job.id}`,
        });
      }
      if (isPinnedSpace && row.room_name) {
        extraConstraints.push({
          category: 'SPACE',
          constraintType: 'ConstraintActivityPreferredRoom',
          payload: {
            Activity_Id: row.fet_activity_id,
            Room: row.room_name,
            Permanently_Locked: true,
          },
          comments: `Subset resolve pin from job ${job.id}`,
        });
      }
    }

    const rawXml = await compileProjectToFetXml(job.project_id, {
      autoAssignAnyRoomIfUnconstrained: true,
      extraConstraints,
    });
    if (!rawXml) {
      return res.status(404).json({ error: 'Project not found' });
    }

    const newJobId = randomUUID();
    await enqueueJob({
      jobId: newJobId,
      rawXml,
      projectId: job.project_id,
      timeLimitSeconds: body.timeLimitSeconds ?? 45,
      randomSeed: body.randomSeed,
    });

    return res.status(202).json({
      jobId: newJobId,
      sourceJobId: job.id,
      projectId: job.project_id,
      status: 'PENDING',
      pinnedCount,
      unlockedCount,
    });
  })
);

async function loadJobExportContext(jobId: string, res: Response) {
  const jobRes = await pool.query<{ id: string; project_id: string | null }>(
    `SELECT id, project_id FROM timetable_jobs WHERE id = $1`,
    [jobId]
  );
  if (jobRes.rows.length === 0) {
    res.status(404).json({ error: 'Job not found' });
    return null;
  }
  const job = jobRes.rows[0];
  let projectName = `Timetable ${job.id.slice(0, 8)}`;
  let days: string[] = [];
  let hours: string[] = [];

  if (job.project_id) {
    const [projRes, dayRes, hourRes] = await Promise.all([
      pool.query<{ name: string }>(`SELECT name FROM projects WHERE id = $1`, [job.project_id]),
      pool.query<{ name: string }>(
        `SELECT name FROM project_days WHERE project_id = $1 ORDER BY sort_order ASC`,
        [job.project_id]
      ),
      pool.query<{ name: string }>(
        `SELECT name FROM project_hours WHERE project_id = $1 ORDER BY sort_order ASC`,
        [job.project_id]
      ),
    ]);
    if (projRes.rows[0]?.name) projectName = projRes.rows[0].name;
    days = dayRes.rows.map((r) => r.name);
    hours = hourRes.rows.map((r) => r.name);
  }

  const { rows: allocRows } = await pool.query(
    `SELECT fet_activity_id, day_name, hour_name, subject_name, teachers, students,
            activity_tags, room_name, real_rooms, building_name, duration
     FROM timetable_allocations
     WHERE job_id = $1
     ORDER BY day_name ASC, hour_name ASC, fet_activity_id ASC`,
    [job.id]
  );

  return {
    jobId: job.id,
    projectName,
    days,
    hours,
    allocations: allocRows.map((r) => ({
      fetActivityId: Number(r.fet_activity_id),
      dayName: r.day_name,
      hourName: r.hour_name,
      subjectName: r.subject_name,
      teachers: Array.isArray(r.teachers) ? r.teachers : [],
      students: Array.isArray(r.students) ? r.students : [],
      activityTags: Array.isArray(r.activity_tags) ? r.activity_tags : [],
      roomName: r.room_name ?? null,
      realRooms: Array.isArray(r.real_rooms) ? r.real_rooms : [],
      buildingName: r.building_name ?? '',
      duration: Number(r.duration ?? 1),
    })),
  };
}

const VALID_EXPORT_GROUPS = new Set<ExportGroupBy>(['master', 'teacher', 'students', 'room']);

app.get(
  '/api/jobs/:jobId/export/html',
  asyncHandler(async (req, res) => {
    const jobId = parseUuidParam(req.params.jobId, 'jobId', res);
    if (!jobId) return;
    const rawGroup = String(req.query.groupBy ?? 'master') as ExportGroupBy;
    if (!VALID_EXPORT_GROUPS.has(rawGroup)) {
      return res.status(400).json({ error: 'groupBy must be master, teacher, students, or room' });
    }
    const ctx = await loadJobExportContext(jobId, res);
    if (!ctx) return;

    const html = renderTimetableHtml({
      ...ctx,
      groupBy: rawGroup,
      title: typeof req.query.title === 'string' ? req.query.title : undefined,
      accentColor: typeof req.query.accentColor === 'string' ? req.query.accentColor : undefined,
    });
    return res.type('text/html; charset=utf-8').send(html);
  })
);

app.get(
  '/api/jobs/:jobId/export/xlsx',
  asyncHandler(async (req, res) => {
    const jobId = parseUuidParam(req.params.jobId, 'jobId', res);
    if (!jobId) return;
    const ctx = await loadJobExportContext(jobId, res);
    if (!ctx) return;

    const workbookXml = renderTimetableExcelXml(ctx);
    res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="timetable-${jobId}.xls"`);
    return res.send(workbookXml);
  })
);

const SubstitutionRequestSchema = z
  .object({
    day: z.string().trim().min(1),
    hour: z.string().trim().min(1).optional(),
    absentTeacher: z.string().trim().min(1).optional(),
    unavailableRoom: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(20).default(5),
  })
  .refine((v) => Boolean(v.absentTeacher || v.unavailableRoom), {
    message: 'Either absentTeacher or unavailableRoom must be provided',
  });

// 13e. Recommend substitute teachers and replacement rooms for an absent teacher or unavailable room
app.post(
  '/api/jobs/:jobId/substitutions',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const jobId = parseUuidParam(req.params.jobId, 'jobId', res);
    if (!jobId) return;
    const body = parseBody(SubstitutionRequestSchema, req.body ?? {}, res);
    if (!body) return;

    const jobRes = await pool.query<{ id: string; project_id: string | null; status: string }>(
      `SELECT id, project_id, status FROM timetable_jobs WHERE id = $1`,
      [jobId]
    );
    if (jobRes.rows.length === 0) return res.status(404).json({ error: 'Job not found' });
    const job = jobRes.rows[0];
    if (!job.project_id) {
      return res.status(400).json({ error: 'Job is not linked to a persisted project' });
    }

    const [allocRes, teacherRes, roomRes, actRes] = await Promise.all([
      pool.query(
        `SELECT id, fet_activity_id, day_name, hour_name, subject_name, teachers, students,
                activity_tags, room_name, real_rooms, building_name, duration
         FROM timetable_allocations
         WHERE job_id = $1
         ORDER BY day_name ASC, hour_name ASC, fet_activity_id ASC`,
        [job.id]
      ),
      pool.query(
        `SELECT name, qualified_subjects, target_number_of_hours FROM teachers WHERE project_id = $1`,
        [job.project_id]
      ),
      pool.query(
        `SELECT name, building_name, capacity, is_virtual FROM rooms WHERE project_id = $1`,
        [job.project_id]
      ),
      pool.query(
        `SELECT fet_activity_id, number_of_students FROM activities WHERE project_id = $1`,
        [job.project_id]
      ),
    ]);

    const cohortSizeByActivity = new Map<number, number>();
    for (const a of actRes.rows) {
      cohortSizeByActivity.set(Number(a.fet_activity_id), Number(a.number_of_students ?? 0));
    }

    const result = recommendSubstitutions({
      allocations: allocRes.rows.map((r) => ({
        id: r.id,
        fetActivityId: Number(r.fet_activity_id),
        dayName: r.day_name,
        hourName: r.hour_name,
        subjectName: r.subject_name,
        teachers: Array.isArray(r.teachers) ? r.teachers : [],
        students: Array.isArray(r.students) ? r.students : [],
        activityTags: Array.isArray(r.activity_tags) ? r.activity_tags : [],
        roomName: r.room_name ?? null,
        realRooms: Array.isArray(r.real_rooms) ? r.real_rooms : [],
        buildingName: r.building_name ?? '',
        duration: Number(r.duration ?? 1),
        numberOfStudents: cohortSizeByActivity.get(Number(r.fet_activity_id)) ?? 0,
      })),
      teachers: teacherRes.rows.map((t) => ({
        name: t.name,
        qualifiedSubjects: Array.isArray(t.qualified_subjects) ? t.qualified_subjects : [],
        targetNumberOfHours: Number(t.target_number_of_hours ?? 0),
      })),
      rooms: roomRes.rows.map((r) => ({
        name: r.name,
        buildingName: r.building_name ?? '',
        capacity: Number(r.capacity ?? 30),
        isVirtual: Boolean(r.is_virtual),
      })),
      day: body.day,
      hour: body.hour,
      absentTeacher: body.absentTeacher,
      unavailableRoom: body.unavailableRoom,
      limit: body.limit,
    });

    return res.json({
      jobId: job.id,
      projectId: job.project_id,
      day: body.day,
      hour: body.hour ?? null,
      absentTeacher: body.absentTeacher ?? null,
      unavailableRoom: body.unavailableRoom ?? null,
      ...result,
    });
  })
);

// 14. Delete a job record and its cached output
app.delete(
  '/api/jobs/:jobId',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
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
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON request body' });
  }
  if (err instanceof QueueUnavailableError) {
    return res.status(503).json({ error: err.message });
  }
  if (err && err.code === '23505') {
    return res.status(409).json({ error: 'Duplicate resource already exists', detail: err.detail });
  }
  logError('unhandled_api_error', {
    requestId: req.requestId,
    ...extractCorrelationIds(req),
    method: req.method,
    path: req.originalUrl || req.url,
    error: err instanceof Error ? err.message : String(err),
  });
  return res.status(500).json({ error: 'Internal server error' });
});

const PORT = Number(process.env.PORT) || 3000;

async function bootstrap() {
  await initDb();
  const { reconcileOrphanedRunningJobs, startFetWorker } = await import('./worker/fetWorker');
  try {
    await withTimeout(fetQueue.waitUntilReady(), 10_000, 'BullMQ startup recovery');
    const reconciledCount = await reconcileOrphanedRunningJobs();
    logInfo('reconciled_orphaned_jobs', { reconciledCount });
  } catch (error: any) {
    logWarn('startup_reconciliation_skipped', { error: error.message });
  }
  const worker = startFetWorker();
  const server = app.listen(PORT, () => {
    logInfo('server_started', { port: PORT, role: process.env.PROCESS_ROLE || 'all' });
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo('server_shutdown_started', { signal });

    server.close(async () => {
      await drainWorker(worker, fetQueue, redis, pool);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

if (require.main === module) {
  bootstrap().catch((err) => {
    logError('server_startup_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}


