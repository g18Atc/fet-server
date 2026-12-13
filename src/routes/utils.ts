import { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../config/db';
import { logError } from '../config/logger';
import { isRedisReady, withTimeout } from '../config/redis';
import { resolveProject } from '../services/projectService';
import { fetQueue, RandomSeedConfig } from '../worker/fetWorker';
import { JobIdParamSchema } from '../xml/schema';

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

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function requireProject(req: Request, res: Response) {
  const project = await resolveProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return null;
  }
  return project;
}

export function parseUuidParam(
  raw: string | undefined,
  paramName: string,
  res: Response
): string | null {
  const parsed = JobIdParamSchema.safeParse(raw);
  if (!parsed.success) {
    res.status(400).json({ error: `Invalid ${paramName} UUID` });
    return null;
  }
  return parsed.data;
}

export function parseBody<S extends z.ZodTypeAny>(
  schema: S,
  body: unknown,
  res: Response
): z.infer<S> | null {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return null;
  }
  return parsed.data;
}

const OptionalPaginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  search: z.string().trim().max(200).optional(),
});

export interface OptionalPagination {
  enabled: boolean;
  limit: number;
  offset: number;
  search?: string;
}

export function parseOptionalPagination(req: Request, res: Response): OptionalPagination | null {
  const parsed = OptionalPaginationSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid pagination parameters',
      details: parsed.error.flatten(),
    });
    return null;
  }
  const enabled = ['limit', 'offset', 'search'].some((key) => req.query[key] !== undefined);
  return {
    enabled,
    limit: parsed.data.limit ?? 50,
    offset: parsed.data.offset ?? 0,
    search: parsed.data.search,
  };
}

export async function runPaginatedQuery(opts: {
  table: string;
  whereSql: string;
  params: unknown[];
  orderBy: string;
  pagination: OptionalPagination;
}) {
  const { table, whereSql, params, orderBy, pagination } = opts;
  let total = 0;
  let pageSql = '';
  const pageParams = [...params];

  if (pagination.enabled) {
    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM ${table} WHERE ${whereSql}`,
      params
    );
    total = Number(countRes.rows[0]?.total ?? 0);
    pageParams.push(pagination.limit, pagination.offset);
    pageSql = ` LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}`;
  }

  const { rows } = await pool.query(
    `SELECT * FROM ${table} WHERE ${whereSql} ORDER BY ${orderBy}${pageSql}`,
    pageParams
  );

  if (!pagination.enabled) {
    total = rows.length;
  }

  return {
    rows,
    total,
    paginationField: pagination.enabled
      ? {
          pagination: {
            limit: pagination.limit,
            offset: pagination.offset,
            total,
          },
        }
      : {},
  };
}

export interface QueryFilterSpec {
  column: string;
  value: unknown;
  mode?: 'eq' | 'jsonb-array';
}

export function buildQueryFilters(
  baseColumn: string,
  baseValue: unknown,
  specs: QueryFilterSpec[]
): { whereSql: string; params: unknown[] } {
  const clauses: string[] = [`${baseColumn} = $1`];
  const params: unknown[] = [baseValue];

  for (const spec of specs) {
    if (spec.value === undefined || spec.value === null || spec.value === '') continue;
    if (spec.mode === 'jsonb-array') {
      params.push(JSON.stringify([String(spec.value)]));
      clauses.push(`${spec.column} @> $${params.length}::jsonb`);
    } else {
      params.push(spec.value);
      clauses.push(`${spec.column} = $${params.length}`);
    }
  }

  return { whereSql: clauses.join(' AND '), params };
}

export function registerProjectDeleteRoute(
  router: Router,
  opts: { segment: string; table: string; idParam: string; label: string }
) {
  router.delete(
    `/api/projects/:projectId/${opts.segment}/:${opts.idParam}`,
    asyncHandler(async (req, res) => {
      const project = await requireProject(req, res);
      if (!project) return;
      const entityId = parseUuidParam(req.params[opts.idParam], opts.idParam, res);
      if (!entityId) return;

      const { rows } = await pool.query(
        `DELETE FROM ${opts.table} WHERE id = $1 AND project_id = $2 RETURNING id`,
        [entityId, project.id]
      );
      if (rows.length === 0) return res.status(404).json({ error: `${opts.label} not found` });
      return res.json({ deleted: true, [opts.idParam]: entityId });
    })
  );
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
      .catch((dbErr) =>
        logError('job_mark_failed_error', {
          jobId,
          projectId: projectId ?? null,
          error: dbErr instanceof Error ? dbErr.message : String(dbErr),
        })
      );
    throw new QueueUnavailableError(`Failed to enqueue job: ${err.message || 'Queue unavailable'}`);
  }
}
