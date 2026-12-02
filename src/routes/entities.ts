import { randomUUID } from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db';
import { resolveProject } from '../services/projectService';
import { JobIdParamSchema } from '../xml/schema';
import { asyncHandler } from './utils';

export const entitiesRouter = Router();

const OrderedNamesSchema = z.object({
  items: z
    .array(
      z.union([
        z.string().min(1),
        z.object({ name: z.string().min(1), longName: z.string().optional() }),
      ])
    )
    .min(1),
});

const BuildingBodySchema = z.object({
  name: z.string().min(1),
  longName: z.string().default(''),
  code: z.string().default(''),
  comments: z.string().default(''),
});

const RoomBodySchema = z.object({
  name: z.string().min(1),
  longName: z.string().default(''),
  code: z.string().default(''),
  buildingName: z.string().default(''),
  capacity: z.number().int().positive().default(30),
  virtual: z.boolean().default(false),
  setsOfRealRooms: z.array(z.array(z.string().min(1)).min(1)).default([]),
  comments: z.string().default(''),
});

const SubjectBodySchema = z.object({
  name: z.string().min(1),
  longName: z.string().default(''),
  code: z.string().default(''),
  comments: z.string().default(''),
});

const ActivityTagBodySchema = z.object({
  name: z.string().min(1),
  longName: z.string().default(''),
  printable: z.boolean().default(true),
  comments: z.string().default(''),
});

const TeacherBodySchema = z.object({
  name: z.string().min(1),
  longName: z.string().default(''),
  code: z.string().default(''),
  targetNumberOfHours: z.number().int().min(0).default(0),
  qualifiedSubjects: z.array(z.string().min(1)).default([]),
  comments: z.string().default(''),
});

const StudentSetBodySchema = z.object({
  level: z.enum(['YEAR', 'GROUP', 'SUBGROUP']),
  parentId: z.string().uuid().nullable().optional(),
  name: z.string().min(1),
  longName: z.string().default(''),
  numberOfStudents: z.number().int().nonnegative().default(0),
  comments: z.string().default(''),
});

const ActivityCreateSchema = z.object({
  subject: z.string().min(1),
  teachers: z.array(z.string().min(1)).min(1),
  students: z.array(z.string().min(1)).min(1),
  activityTags: z.array(z.string().min(1)).default([]),
  duration: z.number().int().positive().default(1),
  splitDurations: z.array(z.number().int().positive()).min(2).optional(),
  minDaysBetween: z.number().int().positive().optional(),
  minDaysWeight: z.number().min(0).max(100).default(100),
  numberOfStudents: z.number().int().nonnegative().nullable().optional(),
  active: z.boolean().default(true),
  comments: z.string().default(''),
});

const ActivityPatchSchema = z.object({
  subject: z.string().min(1).optional(),
  teachers: z.array(z.string().min(1)).min(1).optional(),
  students: z.array(z.string().min(1)).min(1).optional(),
  activityTags: z.array(z.string().min(1)).optional(),
  duration: z.number().int().positive().optional(),
  active: z.boolean().optional(),
  comments: z.string().optional(),
});

// --- DAYS & HOURS ---
entitiesRouter.get(
  '/api/projects/:projectId/days',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const { rows } = await pool.query(
      `SELECT id, sort_order, name, long_name FROM project_days WHERE project_id = $1 ORDER BY sort_order ASC`,
      [project.id]
    );
    return res.json({
      projectId: project.id,
      count: rows.length,
      days: rows.map((d) => ({ id: d.id, sortOrder: d.sort_order, name: d.name, longName: d.long_name })),
    });
  })
);

entitiesRouter.put(
  '/api/projects/:projectId/days',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsed = OrderedNamesSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM project_days WHERE project_id = $1`, [project.id]);
      const created = [];
      for (let i = 0; i < parsed.data.items.length; i++) {
        const item = parsed.data.items[i];
        const name = typeof item === 'string' ? item : item.name;
        const longName = typeof item === 'string' ? '' : item.longName ?? '';
        const id = randomUUID();
        await client.query(
          `INSERT INTO project_days (id, project_id, sort_order, name, long_name) VALUES ($1, $2, $3, $4, $5)`,
          [id, project.id, i, name, longName]
        );
        created.push({ id, sortOrder: i, name, longName });
      }
      await client.query('COMMIT');
      return res.json({ projectId: project.id, count: created.length, days: created });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

entitiesRouter.get(
  '/api/projects/:projectId/hours',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const { rows } = await pool.query(
      `SELECT id, sort_order, name, long_name FROM project_hours WHERE project_id = $1 ORDER BY sort_order ASC`,
      [project.id]
    );
    return res.json({
      projectId: project.id,
      count: rows.length,
      hours: rows.map((h) => ({ id: h.id, sortOrder: h.sort_order, name: h.name, longName: h.long_name })),
    });
  })
);

entitiesRouter.put(
  '/api/projects/:projectId/hours',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsed = OrderedNamesSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM project_hours WHERE project_id = $1`, [project.id]);
      const created = [];
      for (let i = 0; i < parsed.data.items.length; i++) {
        const item = parsed.data.items[i];
        const name = typeof item === 'string' ? item : item.name;
        const longName = typeof item === 'string' ? '' : item.longName ?? '';
        const id = randomUUID();
        await client.query(
          `INSERT INTO project_hours (id, project_id, sort_order, name, long_name) VALUES ($1, $2, $3, $4, $5)`,
          [id, project.id, i, name, longName]
        );
        created.push({ id, sortOrder: i, name, longName });
      }
      await client.query('COMMIT');
      return res.json({ projectId: project.id, count: created.length, hours: created });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

// --- BUILDINGS ---
entitiesRouter.get(
  '/api/projects/:projectId/buildings',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const { rows } = await pool.query(
      `SELECT * FROM buildings WHERE project_id = $1 ORDER BY name ASC`,
      [project.id]
    );
    return res.json({
      projectId: project.id,
      count: rows.length,
      buildings: rows.map((b) => ({ id: b.id, name: b.name, longName: b.long_name, code: b.code, comments: b.comments })),
    });
  })
);

entitiesRouter.post(
  '/api/projects/:projectId/buildings',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsed = BuildingBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const id = randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO buildings (id, project_id, name, long_name, code, comments)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [id, project.id, parsed.data.name, parsed.data.longName, parsed.data.code, parsed.data.comments]
    );
    const b = rows[0];
    return res.status(201).json({ id: b.id, name: b.name, longName: b.long_name, code: b.code, comments: b.comments });
  })
);

entitiesRouter.patch(
  '/api/projects/:projectId/buildings/:buildingId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.buildingId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid buildingId UUID' });
    const parsed = BuildingBodySchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const { rows } = await pool.query(
      `UPDATE buildings
       SET name = COALESCE($1, name), long_name = COALESCE($2, long_name),
           code = COALESCE($3, code), comments = COALESCE($4, comments)
       WHERE id = $5 AND project_id = $6 RETURNING *`,
      [parsed.data.name ?? null, parsed.data.longName ?? null, parsed.data.code ?? null, parsed.data.comments ?? null, parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Building not found' });
    return res.json(rows[0]);
  })
);

entitiesRouter.delete(
  '/api/projects/:projectId/buildings/:buildingId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.buildingId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid buildingId UUID' });
    const { rows } = await pool.query(
      `DELETE FROM buildings WHERE id = $1 AND project_id = $2 RETURNING id`,
      [parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Building not found' });
    return res.json({ deleted: true, buildingId: parsedId.data });
  })
);

// --- ROOMS ---
entitiesRouter.get(
  '/api/projects/:projectId/rooms',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const clauses = ['project_id = $1'];
    const params: unknown[] = [project.id];
    if (req.query.building) {
      params.push(String(req.query.building));
      clauses.push(`building_name = $${params.length}`);
    }
    if (req.query.virtual !== undefined) {
      params.push(String(req.query.virtual).toLowerCase() === 'true');
      clauses.push(`is_virtual = $${params.length}`);
    }
    const { rows } = await pool.query(
      `SELECT * FROM rooms WHERE ${clauses.join(' AND ')} ORDER BY name ASC`,
      params
    );
    return res.json({
      projectId: project.id,
      count: rows.length,
      rooms: rows.map((r) => ({
        id: r.id,
        buildingId: r.building_id,
        buildingName: r.building_name,
        name: r.name,
        longName: r.long_name,
        code: r.code,
        capacity: r.capacity,
        virtual: r.is_virtual,
        setsOfRealRooms: r.sets_of_real_rooms,
        comments: r.comments,
      })),
    });
  })
);

entitiesRouter.post(
  '/api/projects/:projectId/rooms',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsed = RoomBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    let buildingId: string | null = null;
    if (parsed.data.buildingName) {
      const bRes = await pool.query(
        `SELECT id FROM buildings WHERE project_id = $1 AND name = $2`,
        [project.id, parsed.data.buildingName]
      );
      buildingId = bRes.rows[0]?.id ?? null;
    }

    const id = randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO rooms (id, project_id, building_id, building_name, name, long_name, code, capacity, is_virtual, sets_of_real_rooms, comments)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [
        id,
        project.id,
        buildingId,
        parsed.data.buildingName,
        parsed.data.name,
        parsed.data.longName,
        parsed.data.code,
        parsed.data.capacity,
        parsed.data.virtual,
        JSON.stringify(parsed.data.setsOfRealRooms),
        parsed.data.comments,
      ]
    );
    return res.status(201).json(rows[0]);
  })
);

entitiesRouter.patch(
  '/api/projects/:projectId/rooms/:roomId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.roomId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid roomId UUID' });
    const parsed = RoomBodySchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const { rows } = await pool.query(
      `UPDATE rooms
       SET name = COALESCE($1, name), building_name = COALESCE($2, building_name),
           capacity = COALESCE($3, capacity), is_virtual = COALESCE($4, is_virtual),
           sets_of_real_rooms = COALESCE($5, sets_of_real_rooms), comments = COALESCE($6, comments)
       WHERE id = $7 AND project_id = $8 RETURNING *`,
      [
        parsed.data.name ?? null,
        parsed.data.buildingName ?? null,
        parsed.data.capacity ?? null,
        parsed.data.virtual ?? null,
        parsed.data.setsOfRealRooms ? JSON.stringify(parsed.data.setsOfRealRooms) : null,
        parsed.data.comments ?? null,
        parsedId.data,
        project.id,
      ]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Room not found' });
    return res.json(rows[0]);
  })
);

entitiesRouter.delete(
  '/api/projects/:projectId/rooms/:roomId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.roomId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid roomId UUID' });
    const { rows } = await pool.query(
      `DELETE FROM rooms WHERE id = $1 AND project_id = $2 RETURNING id`,
      [parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Room not found' });
    return res.json({ deleted: true, roomId: parsedId.data });
  })
);

// --- SUBJECTS ---
entitiesRouter.get(
  '/api/projects/:projectId/subjects',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const { rows } = await pool.query(
      `SELECT * FROM subjects WHERE project_id = $1 ORDER BY name ASC`,
      [project.id]
    );
    return res.json({
      projectId: project.id,
      count: rows.length,
      subjects: rows.map((s) => ({ id: s.id, name: s.name, longName: s.long_name, code: s.code, comments: s.comments })),
    });
  })
);

entitiesRouter.post(
  '/api/projects/:projectId/subjects',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsed = SubjectBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const id = randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO subjects (id, project_id, name, long_name, code, comments)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [id, project.id, parsed.data.name, parsed.data.longName, parsed.data.code, parsed.data.comments]
    );
    return res.status(201).json(rows[0]);
  })
);

entitiesRouter.patch(
  '/api/projects/:projectId/subjects/:subjectId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.subjectId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid subjectId UUID' });
    const parsed = SubjectBodySchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const { rows } = await pool.query(
      `UPDATE subjects
       SET name = COALESCE($1, name), long_name = COALESCE($2, long_name),
           code = COALESCE($3, code), comments = COALESCE($4, comments)
       WHERE id = $5 AND project_id = $6 RETURNING *`,
      [parsed.data.name ?? null, parsed.data.longName ?? null, parsed.data.code ?? null, parsed.data.comments ?? null, parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Subject not found' });
    return res.json(rows[0]);
  })
);

entitiesRouter.delete(
  '/api/projects/:projectId/subjects/:subjectId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.subjectId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid subjectId UUID' });
    const { rows } = await pool.query(
      `DELETE FROM subjects WHERE id = $1 AND project_id = $2 RETURNING id`,
      [parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Subject not found' });
    return res.json({ deleted: true, subjectId: parsedId.data });
  })
);

// --- ACTIVITY TAGS ---
entitiesRouter.get(
  '/api/projects/:projectId/activity-tags',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const { rows } = await pool.query(
      `SELECT * FROM activity_tags WHERE project_id = $1 ORDER BY name ASC`,
      [project.id]
    );
    return res.json({
      projectId: project.id,
      count: rows.length,
      activityTags: rows.map((t) => ({ id: t.id, name: t.name, longName: t.long_name, printable: t.printable, comments: t.comments })),
    });
  })
);

entitiesRouter.post(
  '/api/projects/:projectId/activity-tags',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsed = ActivityTagBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const id = randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO activity_tags (id, project_id, name, long_name, printable, comments)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [id, project.id, parsed.data.name, parsed.data.longName, parsed.data.printable, parsed.data.comments]
    );
    return res.status(201).json(rows[0]);
  })
);

entitiesRouter.patch(
  '/api/projects/:projectId/activity-tags/:tagId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.tagId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid tagId UUID' });
    const parsed = ActivityTagBodySchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const { rows } = await pool.query(
      `UPDATE activity_tags
       SET name = COALESCE($1, name), long_name = COALESCE($2, long_name),
           printable = COALESCE($3, printable), comments = COALESCE($4, comments)
       WHERE id = $5 AND project_id = $6 RETURNING *`,
      [parsed.data.name ?? null, parsed.data.longName ?? null, parsed.data.printable ?? null, parsed.data.comments ?? null, parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Activity tag not found' });
    return res.json(rows[0]);
  })
);

entitiesRouter.delete(
  '/api/projects/:projectId/activity-tags/:tagId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.tagId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid tagId UUID' });
    const { rows } = await pool.query(
      `DELETE FROM activity_tags WHERE id = $1 AND project_id = $2 RETURNING id`,
      [parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Activity tag not found' });
    return res.json({ deleted: true, tagId: parsedId.data });
  })
);

// --- TEACHERS ---
entitiesRouter.get(
  '/api/projects/:projectId/teachers',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const { rows } = await pool.query(
      `SELECT * FROM teachers WHERE project_id = $1 ORDER BY name ASC`,
      [project.id]
    );
    return res.json({
      projectId: project.id,
      count: rows.length,
      teachers: rows.map((t) => ({
        id: t.id,
        name: t.name,
        longName: t.long_name,
        code: t.code,
        targetNumberOfHours: t.target_number_of_hours,
        qualifiedSubjects: t.qualified_subjects,
        comments: t.comments,
      })),
    });
  })
);

entitiesRouter.post(
  '/api/projects/:projectId/teachers',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsed = TeacherBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const id = randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO teachers (id, project_id, name, long_name, code, target_number_of_hours, qualified_subjects, comments)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [
        id,
        project.id,
        parsed.data.name,
        parsed.data.longName,
        parsed.data.code,
        parsed.data.targetNumberOfHours,
        JSON.stringify(parsed.data.qualifiedSubjects),
        parsed.data.comments,
      ]
    );
    return res.status(201).json(rows[0]);
  })
);

entitiesRouter.patch(
  '/api/projects/:projectId/teachers/:teacherId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.teacherId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid teacherId UUID' });
    const parsed = TeacherBodySchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const { rows } = await pool.query(
      `UPDATE teachers
       SET name = COALESCE($1, name), long_name = COALESCE($2, long_name), code = COALESCE($3, code),
           target_number_of_hours = COALESCE($4, target_number_of_hours),
           qualified_subjects = COALESCE($5, qualified_subjects), comments = COALESCE($6, comments)
       WHERE id = $7 AND project_id = $8 RETURNING *`,
      [
        parsed.data.name ?? null,
        parsed.data.longName ?? null,
        parsed.data.code ?? null,
        parsed.data.targetNumberOfHours ?? null,
        parsed.data.qualifiedSubjects ? JSON.stringify(parsed.data.qualifiedSubjects) : null,
        parsed.data.comments ?? null,
        parsedId.data,
        project.id,
      ]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Teacher not found' });
    return res.json(rows[0]);
  })
);

entitiesRouter.delete(
  '/api/projects/:projectId/teachers/:teacherId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.teacherId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid teacherId UUID' });
    const { rows } = await pool.query(
      `DELETE FROM teachers WHERE id = $1 AND project_id = $2 RETURNING id`,
      [parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Teacher not found' });
    return res.json({ deleted: true, teacherId: parsedId.data });
  })
);

// --- STUDENTS (Years -> Groups -> Subgroups) ---
entitiesRouter.get(
  '/api/projects/:projectId/students',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const { rows } = await pool.query(
      `SELECT * FROM student_sets WHERE project_id = $1 ORDER BY level ASC, name ASC`,
      [project.id]
    );

    const byId = new Map<string, any>();
    for (const s of rows) {
      byId.set(s.id, {
        id: s.id,
        parentId: s.parent_id,
        level: s.level,
        name: s.name,
        longName: s.long_name,
        numberOfStudents: s.number_of_students,
        comments: s.comments,
        groups: [],
        subgroups: [],
      });
    }
    const tree: any[] = [];
    for (const node of byId.values()) {
      if (node.level === 'YEAR') tree.push(node);
      else if (node.level === 'GROUP' && node.parentId && byId.has(node.parentId)) {
        byId.get(node.parentId).groups.push(node);
      } else if (node.level === 'SUBGROUP' && node.parentId && byId.has(node.parentId)) {
        byId.get(node.parentId).subgroups.push(node);
      }
    }

    return res.json({
      projectId: project.id,
      count: rows.length,
      studentSets: rows.map((s) => ({
        id: s.id,
        parentId: s.parent_id,
        level: s.level,
        name: s.name,
        longName: s.long_name,
        numberOfStudents: s.number_of_students,
        comments: s.comments,
      })),
      tree,
    });
  })
);

entitiesRouter.post(
  '/api/projects/:projectId/students',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsed = StudentSetBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const id = randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO student_sets (id, project_id, parent_id, level, name, long_name, number_of_students, comments)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [
        id,
        project.id,
        parsed.data.parentId ?? null,
        parsed.data.level,
        parsed.data.name,
        parsed.data.longName,
        parsed.data.numberOfStudents,
        parsed.data.comments,
      ]
    );
    return res.status(201).json(rows[0]);
  })
);

entitiesRouter.patch(
  '/api/projects/:projectId/students/:studentSetId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.studentSetId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid studentSetId UUID' });
    const parsed = StudentSetBodySchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const { rows } = await pool.query(
      `UPDATE student_sets
       SET name = COALESCE($1, name), long_name = COALESCE($2, long_name),
           number_of_students = COALESCE($3, number_of_students), comments = COALESCE($4, comments)
       WHERE id = $5 AND project_id = $6 RETURNING *`,
      [
        parsed.data.name ?? null,
        parsed.data.longName ?? null,
        parsed.data.numberOfStudents ?? null,
        parsed.data.comments ?? null,
        parsedId.data,
        project.id,
      ]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Student set not found' });
    return res.json(rows[0]);
  })
);

entitiesRouter.delete(
  '/api/projects/:projectId/students/:studentSetId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.studentSetId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid studentSetId UUID' });
    const { rows } = await pool.query(
      `DELETE FROM student_sets WHERE id = $1 AND project_id = $2 RETURNING id`,
      [parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Student set not found' });
    return res.json({ deleted: true, studentSetId: parsedId.data });
  })
);

// --- ACTIVITIES & SPLIT SUBACTIVITIES ---
entitiesRouter.get(
  '/api/projects/:projectId/activities',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const clauses = ['project_id = $1'];
    const params: unknown[] = [project.id];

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
    if (req.query.tag) {
      params.push(JSON.stringify([String(req.query.tag)]));
      clauses.push(`activity_tags @> $${params.length}::jsonb`);
    }
    if (req.query.active !== undefined) {
      params.push(String(req.query.active).toLowerCase() === 'true');
      clauses.push(`active = $${params.length}`);
    }
    if (req.query.activityGroupId !== undefined) {
      params.push(Number(req.query.activityGroupId));
      clauses.push(`activity_group_id = $${params.length}`);
    }

    const { rows } = await pool.query(
      `SELECT * FROM activities WHERE ${clauses.join(' AND ')} ORDER BY fet_activity_id ASC`,
      params
    );

    return res.json({
      projectId: project.id,
      count: rows.length,
      activities: rows.map((a) => ({
        id: a.id,
        fetActivityId: a.fet_activity_id,
        activityGroupId: a.activity_group_id,
        subject: a.subject_name,
        teachers: a.teachers,
        students: a.students,
        activityTags: a.activity_tags,
        duration: a.duration,
        totalDuration: a.total_duration,
        numberOfStudents: a.number_of_students,
        active: a.active,
        comments: a.comments,
      })),
    });
  })
);

// Create single activity OR split into subactivities (like FET GUI Add Activity dialog)
entitiesRouter.post(
  '/api/projects/:projectId/activities',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const parsed = ActivityCreateSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const maxRes = await client.query(
        `SELECT COALESCE(MAX(fet_activity_id), 0)::int AS max_id FROM activities WHERE project_id = $1`,
        [project.id]
      );
      let nextFetId = (maxRes.rows[0].max_id as number) + 1;

      const durations = parsed.data.splitDurations ?? [parsed.data.duration];
      const totalDuration = durations.reduce((sum, d) => sum + d, 0);
      const groupId = durations.length > 1 ? nextFetId : 0;

      const created = [];
      const createdFetIds: number[] = [];

      for (const dur of durations) {
        const id = randomUUID();
        const fetId = nextFetId++;
        createdFetIds.push(fetId);
        const { rows } = await client.query(
          `INSERT INTO activities (
             id, project_id, fet_activity_id, activity_group_id, subject_name,
             teachers, students, activity_tags, duration, total_duration,
             number_of_students, active, comments
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           RETURNING *`,
          [
            id,
            project.id,
            fetId,
            groupId,
            parsed.data.subject,
            JSON.stringify(parsed.data.teachers),
            JSON.stringify(parsed.data.students),
            JSON.stringify(parsed.data.activityTags),
            dur,
            totalDuration,
            parsed.data.numberOfStudents ?? null,
            parsed.data.active,
            parsed.data.comments,
          ]
        );
        created.push(rows[0]);
      }

      if (durations.length > 1 && parsed.data.minDaysBetween) {
        await client.query(
          `INSERT INTO constraints (id, project_id, category, constraint_type, weight_percentage, active, payload, comments)
           VALUES ($1, $2, 'TIME', 'ConstraintMinDaysBetweenActivities', $3, true, $4, 'Auto-created from split activity')`,
          [
            randomUUID(),
            project.id,
            parsed.data.minDaysWeight,
            JSON.stringify({
              Consecutive_If_Same_Day: false,
              Number_of_Activities: createdFetIds.length,
              Activity_Id: createdFetIds,
              MinDays: parsed.data.minDaysBetween,
            }),
          ]
        );
      }

      await client.query('COMMIT');
      return res.status(201).json({
        projectId: project.id,
        count: created.length,
        activityGroupId: groupId,
        activities: created,
      });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  })
);

entitiesRouter.patch(
  '/api/projects/:projectId/activities/:activityId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.activityId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid activityId UUID' });
    const parsed = ActivityPatchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });

    const { rows } = await pool.query(
      `UPDATE activities
       SET subject_name = COALESCE($1, subject_name),
           teachers = COALESCE($2, teachers),
           students = COALESCE($3, students),
           activity_tags = COALESCE($4, activity_tags),
           duration = COALESCE($5, duration),
           active = COALESCE($6, active),
           comments = COALESCE($7, comments)
       WHERE id = $8 AND project_id = $9 RETURNING *`,
      [
        parsed.data.subject ?? null,
        parsed.data.teachers ? JSON.stringify(parsed.data.teachers) : null,
        parsed.data.students ? JSON.stringify(parsed.data.students) : null,
        parsed.data.activityTags ? JSON.stringify(parsed.data.activityTags) : null,
        parsed.data.duration ?? null,
        parsed.data.active ?? null,
        parsed.data.comments ?? null,
        parsedId.data,
        project.id,
      ]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Activity not found' });
    return res.json(rows[0]);
  })
);

entitiesRouter.delete(
  '/api/projects/:projectId/activities/:activityId',
  asyncHandler(async (req, res) => {
    const project = await resolveProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const parsedId = JobIdParamSchema.safeParse(req.params.activityId);
    if (!parsedId.success) return res.status(400).json({ error: 'Invalid activityId UUID' });
    const { rows } = await pool.query(
      `DELETE FROM activities WHERE id = $1 AND project_id = $2 RETURNING id`,
      [parsedId.data, project.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Activity not found' });
    return res.json({ deleted: true, activityId: parsedId.data });
  })
);
