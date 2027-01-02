import { GENERATION_LIMITS, candidateValidation } from '../services/generationLimits';
import { randomUUID } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db';
import { logError } from '../config/logger';
import {
  compileProjectToFetXml,
  captureProjectRevision,
  cloneProject,
  exportProjectCsv,
  getProjectDiagnostics,
  getProjectStatistics,
  importCsvIntoProject,
  ingestFetXmlToDb,
  ingestPayloadJsonToDb,
  listProjectRevisions,
  listProjects,
  loadProjectSnapshot,
  mapProjectRow,
  resolveProject,
  restoreProjectRevision,
  slugify,
} from '../services/projectService.js';
import { ensureProjectMembership, Roles } from '../services/authService';
import { diagnoseProjectInfeasibility } from '../services/diagnoseService';
import { compareProjectVariants, computeStudentGaps } from '../services/portfolioService';
import { getSolverAdapter } from '../services/solverAdapter';
import { authorize } from '../middleware/auth';
import { generateRateLimiter, importFetRateLimiter } from '../middleware/rateLimit';
import { rejectUnsafeXmlBody } from '../xml/xmlSecurity';


import { FetModeSchema, RandomSeedSchema, TimetablePayloadSchema } from '../xml/schema';
import { asyncHandler, enqueueJob, parseBody, parseUuidParam } from './utils';

export const projectsRouter = Router();
projectsRouter.get('/api/solver/capabilities', (_req, res) => res.json({ limits: GENERATION_LIMITS }));

const CreateEmptyProjectSchema = z.object({
  name: z.string().trim().min(1).optional(),
  institutionName: z.string().trim().min(1).optional(),
  slug: z.string().min(1).optional(),
  mode: FetModeSchema.default('Official'),
  comments: z.string().default(''),
}).refine((data) => Boolean(data.name || data.institutionName), {
  message: 'Project name is required',
  path: ['name'],
});

const UpdateProjectSchema = z.object({
  name: z.string().trim().min(1).optional(),
  institutionName: z.string().trim().min(1).optional(),
  mode: FetModeSchema.optional(),
  comments: z.string().optional(),
});

const GenerateProjectSchema = z.object({
  timeLimitSeconds: z.number().int().min(GENERATION_LIMITS.minTimeLimitSeconds).max(GENERATION_LIMITS.maxTimeLimitSeconds).default(60),
  variants: z.number().int().min(GENERATION_LIMITS.minVariants).max(GENERATION_LIMITS.maxVariants).default(1),
  selectionMode: z.enum(['all', 'best']).default('all'),
  solver: z.enum(['fet-cl']).default('fet-cl'),
  randomSeed: RandomSeedSchema.optional(),
  autoAssignAnyRoomIfUnconstrained: z.boolean().default(false),
});

const ProjectPaginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  search: z.string().trim().max(200).optional(),
});

const CloneProjectSchema = z.object({
  name: z.string().min(1).optional(),
  slug: z.string().min(1).optional(),
  carryOverBuildings: z.boolean().default(true),
  carryOverRooms: z.boolean().default(true),
  carryOverTeachers: z.boolean().default(true),
  carryOverBaseRules: z.boolean().default(true),
});

function deriveVariantSeed(
  baseSeed: z.infer<typeof RandomSeedSchema> | undefined,
  variantIndex: number
): z.infer<typeof RandomSeedSchema> | undefined {
  if (!baseSeed) return undefined;
  if (variantIndex === 0) return baseSeed;
  return {
    ...baseSeed,
    s10: baseSeed.s10 + variantIndex * 97,
    s20: baseSeed.s20 + variantIndex * 131,
  };
}

// List all projects in Neon DB
projectsRouter.get(
  '/api/projects',
  asyncHandler(async (req, res) => {
    const parsed = ProjectPaginationQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid pagination parameters',
        details: parsed.error.flatten(),
      });
    }

    const paginationEnabled = ['limit', 'offset', 'search'].some(
      (key) => req.query[key] !== undefined
    );
    const pagination = {
      limit: parsed.data.limit ?? 50,
      offset: parsed.data.offset ?? 0,
      search: parsed.data.search,
    };
    const organizationId = req.user?.organizationId ?? undefined;
    const result = await listProjects(
      paginationEnabled || organizationId
        ? {
            ...(paginationEnabled ? pagination : {}),
            ...(organizationId ? { organizationId } : {}),
          }
        : undefined
    );

    return res.json({
      count: result.total,
      projects: result.projects,
      ...(paginationEnabled
        ? {
            pagination: {
              ...pagination,
              total: result.total,
            },
          }
        : {}),
    });
  })
);

// Create empty project OR ingest a complete TimetablePayload JSON directly into Neon DB
projectsRouter.post(
  '/api/projects',
  asyncHandler(async (req, res) => {
    if (req.body && Array.isArray(req.body.activities)) {
      const parsedPayload = TimetablePayloadSchema.safeParse(req.body);
      if (!parsedPayload.success) {
        return res
          .status(400)
          .json({ error: 'Validation failed', details: parsedPayload.error.flatten() });
      }
      const slug = typeof req.body.slug === 'string' ? req.body.slug : undefined;
      const overwrite = req.query.overwrite === 'true';
      const created = await ingestPayloadJsonToDb({
        payload: parsedPayload.data,
        slug,
        source: 'api-json',
        overwriteBySlug: overwrite,
        organizationId: req.user?.organizationId ?? null,
        createdBy: req.user?.id ?? null,
      });

      const { rows: projectRows } = await pool.query(
        `SELECT * FROM projects WHERE id = $1`,
        [created.projectId]
      );

      if (projectRows.length === 0) {
        throw new Error('Imported project could not be retrieved');
      }

      return res.status(201).json({
        ...mapProjectRow(projectRows[0]),
        stats: created.stats,
        constraintSummary: created.constraintSummary,
      });
    }

    const parsed = CreateEmptyProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const projectName = (parsed.data.name ?? parsed.data.institutionName)!;
    const id = randomUUID();
    const baseSlug = slugify(parsed.data.slug ?? projectName);
    const existing = await pool.query(`SELECT id FROM projects WHERE slug = $1`, [baseSlug]);
    const finalSlug = existing.rows.length > 0 ? `${baseSlug}-${id.slice(0, 6)}` : baseSlug;

    const { rows } = await pool.query(
      `INSERT INTO projects (id, slug, name, mode, comments, source, organization_id)
       VALUES ($1, $2, $3, $4, $5, 'api-empty', $6)
       RETURNING *`,
      [
        id,
        finalSlug,
        projectName,
        parsed.data.mode,
        parsed.data.comments,
        req.user?.organizationId ?? null,
      ]
    );

    if (req.user) {
      const client = await pool.connect();
      try {
        await ensureProjectMembership(client, id, req.user.id, Roles.ADMIN);
      } catch (err: any) {
        logError('project_membership_seed_failed', { projectId: id, error: err.message });
      } finally {
        client.release();
      }
    }

    return res.status(201).json(mapProjectRow(rows[0]));
  })
);

// Ingest / import any raw .fet XML file directly into Neon DB
projectsRouter.post(
  '/api/projects/import-fet',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  importFetRateLimiter,
  rejectUnsafeXmlBody,
  asyncHandler(async (req, res) => {
    const rawXml = typeof req.body === 'string' ? req.body : req.body?.xml;
    if (typeof rawXml !== 'string' || !rawXml.includes('<fet')) {
      return res.status(400).json({ error: 'Provide raw .fet XML in request body' });
    }

    const slug =
      (req.query.slug ? String(req.query.slug) : undefined) ??
      (typeof req.body === 'object' && req.body?.slug ? String(req.body.slug) : undefined);
    const name =
      (req.query.name ? String(req.query.name) : undefined) ??
      (typeof req.body === 'object' && req.body?.name ? String(req.body.name) : undefined);
    const overwriteBySlug = req.query.overwrite === 'true';

    try {
      const result = await ingestFetXmlToDb({
        fetXml: rawXml,
        slug,
        name,
        source: 'fet-xml-import',
        overwriteBySlug,
        organizationId: req.user?.organizationId ?? null,
        createdBy: req.user?.id ?? null,
      });

      const { rows: projectRows } = await pool.query(
        `SELECT * FROM projects WHERE id = $1`,
        [result.projectId]
      );

      if (projectRows.length === 0) {
        throw new Error('Imported project could not be retrieved');
      }

      return res.status(201).json({
        ...mapProjectRow(projectRows[0]),
        stats: result.stats,
        constraintSummary: result.constraintSummary,
      });
    } catch (err: any) {
      return res.status(400).json({ error: err.message || 'Failed to import .fet XML' });
    }
  })
);

// Get project details & counts (supports UUID or slug)
projectsRouter.get(
  '/api/projects/:projectId',
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.slug,
         p.name,
         p.mode,
         p.fet_version,
         p.comments,
         p.source,
         p.organization_id,
         p.created_at,
         p.updated_at,

         (SELECT COUNT(*)::int
          FROM project_days d
          WHERE d.project_id = p.id) AS days_count,

         (SELECT COUNT(*)::int
          FROM project_hours h
          WHERE h.project_id = p.id) AS hours_count,

         (SELECT COUNT(*)::int
          FROM buildings b
          WHERE b.project_id = p.id) AS buildings_count,

         (SELECT COUNT(*)::int
          FROM rooms r
          WHERE r.project_id = p.id) AS rooms_count,

         (SELECT COUNT(*)::int
          FROM rooms r
          WHERE r.project_id = p.id
            AND r.is_virtual = TRUE) AS virtual_rooms_count,

         (SELECT COUNT(*)::int
          FROM subjects s
          WHERE s.project_id = p.id) AS subjects_count,

         (SELECT COUNT(*)::int
          FROM activity_tags t
          WHERE t.project_id = p.id) AS activity_tags_count,

         (SELECT COUNT(*)::int
          FROM teachers tc
          WHERE tc.project_id = p.id) AS teachers_count,

         (SELECT COUNT(*)::int
          FROM student_sets ss
          WHERE ss.project_id = p.id) AS student_sets_count,

         (SELECT COUNT(*)::int
          FROM activities a
          WHERE a.project_id = p.id) AS activities_count,

         (SELECT COUNT(*)::int
          FROM constraints c
          WHERE c.project_id = p.id
            AND c.category = 'TIME') AS time_constraints_count,

         (SELECT COUNT(*)::int
          FROM constraints c
          WHERE c.project_id = p.id
            AND c.category = 'SPACE') AS space_constraints_count

       FROM projects p
       WHERE
         p.id = CASE
           WHEN $1 ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           THEN $1::uuid
           ELSE NULL
         END
         OR p.slug = $1
       LIMIT 1`,
      [req.params.projectId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Project not found' });
    }

    const row = rows[0];

    return res.json({
      id: row.id,
      slug: row.slug,
      name: row.name,
      mode: row.mode,
      fetVersion: row.fet_version,
      comments: row.comments,
      source: row.source,
      organizationId: row.organization_id ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      counts: {
        days: row.days_count,
        hours: row.hours_count,
        buildings: row.buildings_count,
        rooms: row.rooms_count,
        virtualRooms: row.virtual_rooms_count,
        subjects: row.subjects_count,
        activityTags: row.activity_tags_count,
        teachers: row.teachers_count,
        studentSets: row.student_sets_count,
        activities: row.activities_count,
        timeConstraints: row.time_constraints_count,
        spaceConstraints: row.space_constraints_count,
      },
    });
  })
);

// Update project metadata
projectsRouter.patch(
  '/api/projects/:projectId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const parsed = UpdateProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const resolvedName = parsed.data.name ?? parsed.data.institutionName ?? null;
    const { rows } = await pool.query(
      `UPDATE projects
       SET name = COALESCE($1, name),
           mode = COALESCE($2, mode),
           comments = COALESCE($3, comments),
           updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [resolvedName, parsed.data.mode ?? null, parsed.data.comments ?? null, project.id]
    );

    return res.json(mapProjectRow(rows[0]));
  })
);

// Delete project (cascades to all entities, constraints, allocations)
projectsRouter.delete(
  '/api/projects/:projectId',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    await pool.query(`DELETE FROM projects WHERE id = $1`, [project.id]);
    return res.json({ deleted: true, projectId: project.id, slug: project.slug });
  })
);

// Export full project snapshot as JSON
projectsRouter.get(
  '/api/projects/:projectId/export/json',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const snap = await loadProjectSnapshot(project.id);
    return res.json(snap);
  })
);

// Export project compiled into a FET 7.14.0 .fet XML file
projectsRouter.get(
  '/api/projects/:projectId/export/fet',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const xml = await compileProjectToFetXml(project.id);
    if (!xml) return res.status(404).json({ error: 'Project not found' });

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${project.slug}.fet"`);
    return res.send(xml);
  })
);

// Export project entity or latest solved timetable as CSV (FET File -> Export CSV)
projectsRouter.get(
  '/api/projects/:projectId/export/csv/:entity',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const entity = String(req.params.entity).toLowerCase();
    const csv = await exportProjectCsv(project.id, entity);
    if (csv === null) {
      return res.status(400).json({
        error: 'Unsupported CSV export entity',
        allowed: [
          'buildings',
          'rooms',
          'subjects',
          'activity-tags',
          'teachers',
          'students',
          'activities',
          'timetable',
        ],
      });
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${project.slug}-${entity}.csv"`);
    return res.send(csv);
  })
);

// Import CSV rows into a project (FET File -> Import CSV)
projectsRouter.post(
  '/api/projects/:projectId/import/csv/:entity',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const csvText = typeof req.body === 'string' ? req.body : req.body?.csv;
    if (typeof csvText !== 'string' || csvText.trim().length === 0) {
      return res.status(400).json({ error: 'Provide CSV content in request body (text/plain or { csv })' });
    }

    const entity = String(req.params.entity).toLowerCase();
    try {
      const result = await importCsvIntoProject(project.id, entity, csvText);
      return res.status(201).json({ projectId: project.id, ...result });
    } catch (err: any) {
      return res.status(400).json({
        error: err.message,
        allowed: [
          'buildings',
          'rooms',
          'subjects',
          'activity-tags',
          'teachers',
          'students',
          'activities',
        ],
      });
    }
  })
);

// FET Statistics menu (workload, target hours, qualification audit, feasibility checks)
projectsRouter.get(
  '/api/projects/:projectId/statistics',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const stats = await getProjectStatistics(project.id);
    return res.json(stats);
  })
);

// Pre-solve feasibility diagnostics (hard blockers & warnings)
projectsRouter.get(
  '/api/projects/:projectId/diagnostics',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const diagnostics = await getProjectDiagnostics(project.id);
    return res.json(diagnostics);
  })
);

const DiagnoseBodySchema = z.object({
  jobId: z.string().uuid().optional(),
});

// Automated infeasibility diagnosis (constraint conflict clustering & relaxation candidates)
projectsRouter.post(
  '/api/projects/:projectId/diagnose',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const body = parseBody(DiagnoseBodySchema, req.body ?? {}, res);
    if (!body) return;

    const snap = await loadProjectSnapshot(project.id);
    if (!snap) return res.status(404).json({ error: 'Project not found' });

    const jobQuery = body.jobId
      ? await pool.query<{ result: any }>(
          `SELECT result FROM timetable_jobs WHERE id = $1 AND project_id = $2`,
          [body.jobId, project.id]
        )
      : await pool.query<{ result: any }>(
          `SELECT result FROM timetable_jobs WHERE project_id = $1 AND status IN ('TIMEOUT', 'FAILED') ORDER BY updated_at DESC LIMIT 1`,
          [project.id]
        );

    const rawUnplaced = jobQuery.rows[0]?.result?.unplacedActivityIds;
    const unplacedActivityIds = Array.isArray(rawUnplaced)
      ? rawUnplaced.filter((id: unknown): id is number => typeof id === 'number')
      : [];

    return res.json(diagnoseProjectInfeasibility(snap, { unplacedActivityIds }));
  })
);

// Generate Single or Multiple timetable variants directly from Neon DB state
projectsRouter.post(
  '/api/projects/:projectId/generate',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  generateRateLimiter,
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const parsed = GenerateProjectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const rawXml = await compileProjectToFetXml(project.id, {
      autoAssignAnyRoomIfUnconstrained:
        parsed.data.autoAssignAnyRoomIfUnconstrained,
    });
    if (!rawXml) return res.status(404).json({ error: 'Project not found' });

    await captureProjectRevision(project.id, {
      reason: 'pre-solve',
      createdBy: req.user?.id ?? null,
    });

    const jobIds: string[] = [];
    for (let i = 0; i < parsed.data.variants; i++) {
      const jobId = randomUUID();
      const seed = deriveVariantSeed(parsed.data.randomSeed, i);

      await enqueueJob({
        jobId,
        rawXml,
        projectId: project.id,
        timeLimitSeconds: parsed.data.timeLimitSeconds,
        randomSeed: seed,
      });
      jobIds.push(jobId);
    }

    const adapter = getSolverAdapter(parsed.data.solver);

    return res.status(202).json({
      projectId: project.id,
      slug: project.slug,
      status: 'PENDING',
      jobId: jobIds[0],
      jobIds,
      variants: jobIds.length,
      selectionMode: parsed.data.selectionMode,
      solver: adapter.describeCapabilities(),
      timeLimitSeconds: parsed.data.timeLimitSeconds,
    });
  })
);

// List solver jobs for a project
projectsRouter.get(
  '/api/projects/:projectId/jobs',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const { rows } = await pool.query(
      `SELECT j.id, j.status, j.error, j.result, j.time_limit_seconds, j.soft_conflict_weight,
              j.is_locked, j.is_active, j.promoted_at, j.created_at, j.updated_at,
              COALESCE(a.rooms_used, 0)::int AS rooms_used,
              COALESCE(a.placed_activities, 0)::int AS placed_activities
       FROM timetable_jobs j
       LEFT JOIN (
         SELECT job_id,
                COUNT(DISTINCT NULLIF(TRIM(room_name), ''))::int AS rooms_used,
                COUNT(*)::int AS placed_activities
         FROM timetable_allocations
         GROUP BY job_id
       ) a ON a.job_id = j.id
       WHERE j.project_id = $1
       ORDER BY j.created_at DESC
       LIMIT 50`,
      [project.id]
    );

    return res.json({
      projectId: project.id,
      count: rows.length,
      jobs: rows.map((r) => ({
        jobId: r.id,
        status: r.status,
        error: r.error,
        timeLimitSeconds: r.time_limit_seconds,
        softConflictWeight: r.soft_conflict_weight !== null ? Number(r.soft_conflict_weight) : null,
        isLocked: r.is_locked,
        isActive: Boolean(r.is_active),
        promotedAt: r.promoted_at ?? null,
        ...candidateValidation(r.result),
        roomsUsed: Number(r.rooms_used ?? 0),
        placedActivities: Number(r.placed_activities ?? 0),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    });
  })
);

// Compare completed portfolio variants side-by-side by Timetable Quality Index
projectsRouter.get(
  '/api/projects/:projectId/jobs/compare',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const requestedIdsRaw = typeof req.query.ids === 'string' ? req.query.ids : '';
    const requestedIds = requestedIdsRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s))
      .slice(0, 10);

    const jobsRes =
      requestedIds.length > 0
        ? await pool.query(
            `SELECT id, result, soft_conflict_weight, is_locked, created_at
             FROM timetable_jobs
             WHERE project_id = $1 AND status = 'DONE' AND id = ANY($2::uuid[])
             ORDER BY created_at DESC`,
            [project.id, requestedIds]
          )
        : await pool.query(
            `SELECT id, result, soft_conflict_weight, is_locked, created_at
             FROM timetable_jobs
             WHERE project_id = $1 AND status = 'DONE'
             ORDER BY created_at DESC
             LIMIT 5`,
            [project.id]
          );

    if (jobsRes.rows.length === 0) {
      return res.json({
        projectId: project.id,
        recommendedJobId: null,
        count: 0,
        variants: [],
      });
    }

    const jobIds = jobsRes.rows.map((r) => r.id);
    const [allocRes, daysRes, hoursRes, roomsRes, teachersRes, setsRes] = await Promise.all([
      pool.query(
        `SELECT job_id, day_name, hour_name, room_name, teachers, students, duration
         FROM timetable_allocations WHERE job_id = ANY($1::uuid[])`,
        [jobIds]
      ),
      pool.query(`SELECT name FROM project_days WHERE project_id = $1 ORDER BY sort_order`, [project.id]),
      pool.query(`SELECT name FROM project_hours WHERE project_id = $1 ORDER BY sort_order`, [project.id]),
      pool.query(`SELECT name FROM rooms WHERE project_id = $1`, [project.id]),
      pool.query(`SELECT name FROM teachers WHERE project_id = $1`, [project.id]),
      pool.query(`SELECT name FROM student_sets WHERE project_id = $1`, [project.id]),
    ]);

    const allocsByJob = new Map<string, any[]>();
    for (const r of allocRes.rows) {
      const list = allocsByJob.get(r.job_id) ?? [];
      list.push({
        day: r.day_name,
        hour: r.hour_name,
        room: r.room_name,
        teachers: Array.isArray(r.teachers) ? r.teachers : [],
        students: Array.isArray(r.students) ? r.students : [],
        duration: Number(r.duration ?? 1),
      });
      allocsByJob.set(r.job_id, list);
    }

    const comparison = compareProjectVariants({
      variants: jobsRes.rows.map((j) => ({
        jobId: j.id,
        softConflictWeight: j.soft_conflict_weight !== null ? Number(j.soft_conflict_weight) : null,
        isLocked: Boolean(j.is_locked),
        createdAt: j.created_at,
        allocations: allocsByJob.get(j.id) ?? [],
      })),
      days: daysRes.rows.map((d) => d.name),
      hours: hoursRes.rows.map((h) => h.name),
      roomCount: roomsRes.rows.length,
      teachers: teachersRes.rows.map((t) => t.name),
      studentSets: setsRes.rows.map((s) => s.name),
    });

    const validation = new Map(jobsRes.rows.map(j => [j.id, candidateValidation(j.result)]));
    const hourIndex = Object.fromEntries(hoursRes.rows.map((h, i) => [h.name, i]));
    const variants = comparison.variants.map(v => {
      const check = validation.get(v.jobId);
      const eligible = Boolean(check?.totalActivities && check.placedActivities === check.totalActivities &&
        check.hardConflictCount === 0 && v.softConflictWeight !== null);
      const teacherGaps = computeStudentGaps(
        (allocsByJob.get(v.jobId) ?? []).map(a => ({...a, students:a.teachers})),
        teachersRes.rows.map(t => t.name), daysRes.rows.map(d => d.name), hourIndex
      );
      return {...v, ...check, eligible, teacherTotalGaps: teacherGaps.totalGaps};
    }).sort((a,b) => Number(b.eligible) - Number(a.eligible) ||
      (a.softConflictWeight ?? Infinity) - (b.softConflictWeight ?? Infinity) ||
      b.qualityIndex - a.qualityIndex || a.jobId.localeCompare(b.jobId))
      .map((v, i) => ({...v, rank:i+1}));
    return res.json({projectId: project.id, count: variants.length, variants,
      recommendedJobId: variants.find(v => v.eligible)?.jobId ?? null});

  })
);

// Get latest completed timetable for a project
projectsRouter.get(
  '/api/projects/:projectId/timetable/latest',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const { rows } = await pool.query(
      `SELECT id, status, result, soft_conflict_weight, is_locked, is_active, promoted_at, created_at, updated_at
       FROM timetable_jobs
       WHERE project_id = $1 AND status = 'DONE'
       ORDER BY is_active DESC, promoted_at DESC NULLS LAST, updated_at DESC
       LIMIT 1`,
      [project.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'No completed timetable found for this project yet' });
    }

    const row = rows[0];
    return res.json({
      projectId: project.id,
      slug: project.slug,
      jobId: row.id,
      status: row.status,
      isLocked: row.is_locked,
      isActive: Boolean(row.is_active),
      promotedAt: row.promoted_at ?? null,
      softConflictWeight: row.soft_conflict_weight !== null ? Number(row.soft_conflict_weight) : null,
      result: row.result,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  })
);

// List project revisions (JSON snapshots)
projectsRouter.get(
  '/api/projects/:projectId/revisions',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const revisions = await listProjectRevisions(project.id);
    return res.json({
      projectId: project.id,
      count: revisions.length,
      revisions,
    });
  })
);

// Restore a project revision atomically inside one DB transaction
projectsRouter.post(
  '/api/projects/:projectId/revisions/:revId/restore',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const revId = parseUuidParam(req.params.revId, 'revId', res);
    if (!revId) return;

    const restored = await restoreProjectRevision(project.id, revId, req.user?.id ?? null);
    if (!restored) return res.status(404).json({ error: 'Revision not found' });

    return res.json({
      restored: true,
      projectId: project.id,
      revisionId: restored.revisionId,
      revisionNumber: restored.revisionNumber,
      replacedEntities: restored.replacedEntities,
    });
  })
);

// Clone a project (term rollover) carrying over selected master data optionally
projectsRouter.post(
  '/api/projects/:projectId/clone',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const body = parseBody(CloneProjectSchema, req.body ?? {}, res);
    if (!body) return;

    const cloned = await cloneProject({
      sourceProjectId: project.id,
      name: body.name ?? `${project.name} (Clone)`,
      slug: body.slug ?? slugify(`${project.name}-clone`),
      organizationId: req.user?.organizationId ?? null,
      carryOverBuildings: body.carryOverBuildings,
      carryOverRooms: body.carryOverRooms,
      carryOverTeachers: body.carryOverTeachers,
      carryOverBaseRules: body.carryOverBaseRules,
    });

    return res.status(201).json({
      ...cloned.project,
      copied: cloned.copied,
    });
  })
);
