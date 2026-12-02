import { randomUUID } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db';
import {
  compileProjectToFetXml,
  exportProjectCsv,
  getProjectStatistics,
  importCsvIntoProject,
  ingestFetXmlToDb,
  ingestPayloadJsonToDb,
  listProjects,
  loadProjectSnapshot,
  resolveProject,
  slugify,
} from '../services/projectService';
import { FetModeSchema, RandomSeedSchema, TimetablePayloadSchema } from '../xml/schema';
import { asyncHandler, enqueueJob } from './utils';

export const projectsRouter = Router();

const CreateEmptyProjectSchema = z.object({
  name: z.string().min(1),
  slug: z.string().min(1).optional(),
  mode: FetModeSchema.default('Official'),
  comments: z.string().default(''),
});

const UpdateProjectSchema = z.object({
  name: z.string().min(1).optional(),
  mode: FetModeSchema.optional(),
  comments: z.string().optional(),
});

const GenerateProjectSchema = z.object({
  timeLimitSeconds: z.number().int().min(5).max(600).default(60),
  variants: z.number().int().min(1).max(3).default(1),
  randomSeed: RandomSeedSchema.optional(),
});

// List all projects in Neon DB
projectsRouter.get(
  '/api/projects',
  asyncHandler(async (_req, res) => {
    const projects = await listProjects();
    return res.json({ count: projects.length, projects });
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
      });
      return res.status(201).json(created);
    }

    const parsed = CreateEmptyProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const id = randomUUID();
    const baseSlug = slugify(parsed.data.slug ?? parsed.data.name);
    const existing = await pool.query(`SELECT id FROM projects WHERE slug = $1`, [baseSlug]);
    const finalSlug = existing.rows.length > 0 ? `${baseSlug}-${id.slice(0, 6)}` : baseSlug;

    const { rows } = await pool.query(
      `INSERT INTO projects (id, slug, name, mode, comments, source)
       VALUES ($1, $2, $3, $4, $5, 'api-empty')
       RETURNING *`,
      [id, finalSlug, parsed.data.name, parsed.data.mode, parsed.data.comments]
    );

    const p = rows[0];
    return res.status(201).json({
      id: p.id,
      slug: p.slug,
      name: p.name,
      mode: p.mode,
      fetVersion: p.fet_version,
      comments: p.comments,
      source: p.source,
      createdAt: p.created_at,
    });
  })
);

// Ingest / import any raw .fet XML file directly into Neon DB
projectsRouter.post(
  '/api/projects/import-fet',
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
      });
      return res.status(201).json(result);
    } catch (err: any) {
      return res.status(400).json({ error: err.message || 'Failed to import .fet XML' });
    }
  })
);

// Get project details & counts (supports UUID or slug)
projectsRouter.get(
  '/api/projects/:projectId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const snap = await loadProjectSnapshot(project.id);
    if (!snap) return res.status(404).json({ error: 'Project not found' });

    return res.json({
      ...snap.project,
      counts: {
        days: snap.days.length,
        hours: snap.hours.length,
        buildings: snap.buildings.length,
        rooms: snap.rooms.length,
        virtualRooms: snap.rooms.filter((r) => r.virtual).length,
        subjects: snap.subjects.length,
        activityTags: snap.activityTags.length,
        teachers: snap.teachers.length,
        studentSets: snap.studentSets.length,
        activities: snap.activities.length,
        timeConstraints: snap.constraints.filter((c) => c.category === 'TIME').length,
        spaceConstraints: snap.constraints.filter((c) => c.category === 'SPACE').length,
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

    const { rows } = await pool.query(
      `UPDATE projects
       SET name = COALESCE($1, name),
           mode = COALESCE($2, mode),
           comments = COALESCE($3, comments),
           updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [parsed.data.name ?? null, parsed.data.mode ?? null, parsed.data.comments ?? null, project.id]
    );

    return res.json({
      id: rows[0].id,
      slug: rows[0].slug,
      name: rows[0].name,
      mode: rows[0].mode,
      comments: rows[0].comments,
      updatedAt: rows[0].updated_at,
    });
  })
);

// Delete project (cascades to all entities, constraints, allocations)
projectsRouter.delete(
  '/api/projects/:projectId',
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
        allowed: ['teachers', 'students', 'subjects', 'rooms', 'activities', 'timetable'],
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
        allowed: ['subjects', 'activity-tags', 'teachers', 'rooms', 'students'],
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

// Generate Single or Multiple timetable variants directly from Neon DB state
projectsRouter.post(
  '/api/projects/:projectId/generate',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const parsed = GenerateProjectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    }

    const rawXml = await compileProjectToFetXml(project.id);
    if (!rawXml) return res.status(404).json({ error: 'Project not found' });

    const jobIds: string[] = [];
    for (let i = 0; i < parsed.data.variants; i++) {
      const jobId = randomUUID();
      const seed =
        parsed.data.randomSeed && i === 0
          ? parsed.data.randomSeed
          : parsed.data.randomSeed
            ? {
                ...parsed.data.randomSeed,
                s10: parsed.data.randomSeed.s10 + i * 97,
                s20: parsed.data.randomSeed.s20 + i * 131,
              }
            : undefined;

      await enqueueJob({
        jobId,
        rawXml,
        projectId: project.id,
        timeLimitSeconds: parsed.data.timeLimitSeconds,
        randomSeed: seed,
      });
      jobIds.push(jobId);
    }

    return res.status(202).json({
      projectId: project.id,
      slug: project.slug,
      status: 'PENDING',
      jobId: jobIds[0],
      jobIds,
      variants: jobIds.length,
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
      `SELECT id, status, error, time_limit_seconds, soft_conflict_weight, is_locked, created_at, updated_at
       FROM timetable_jobs
       WHERE project_id = $1
       ORDER BY created_at DESC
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
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    });
  })
);

// Get latest completed timetable for a project
projectsRouter.get(
  '/api/projects/:projectId/timetable/latest',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const { rows } = await pool.query(
      `SELECT id, status, result, soft_conflict_weight, is_locked, created_at, updated_at
       FROM timetable_jobs
       WHERE project_id = $1 AND status = 'DONE'
       ORDER BY updated_at DESC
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
      softConflictWeight: row.soft_conflict_weight !== null ? Number(row.soft_conflict_weight) : null,
      result: row.result,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  })
);
