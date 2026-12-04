import { randomUUID } from 'crypto';
import { Request, Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db';
import type { PoolClient } from 'pg';
import { lockProjectWrites, renameEntityReferences, type EntityTable } from '../services/entityReferences';
import {
  mapActivityRow,
  mapActivityTagRow,
  mapNamedCodeRow,
  mapRoomRow,
  mapStudentRow,
  mapTeacherRow,
} from '../services/projectService';
import {
  asyncHandler,
  buildQueryFilters,
  parseBody,
  parseUuidParam,
  QueryFilterSpec,
  registerProjectDeleteRoute,
  requireProject,
  withTransaction,
} from './utils';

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

const NamedCodeBodySchema = z.object({
  name: z.string().min(1),
  longName: z.string().default(''),
  code: z.string().default(''),
  comments: z.string().default(''),
});

const RoomBodySchema = NamedCodeBodySchema.extend({
  buildingName: z.string().default(''),
  capacity: z.number().int().positive().default(30),
  virtual: z.boolean().default(false),
  setsOfRealRooms: z.array(z.array(z.string().min(1)).min(1)).default([]),
});

const ActivityTagBodySchema = z.object({
  name: z.string().min(1),
  longName: z.string().default(''),
  printable: z.boolean().default(true),
  comments: z.string().default(''),
});

const TeacherBodySchema = NamedCodeBodySchema.extend({
  targetNumberOfHours: z.number().int().min(0).default(0),
  qualifiedSubjects: z.array(z.string().min(1)).default([]),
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

// --- ORDERED LISTS (DAYS & HOURS) ---
function registerOrderedListRoutes(
  segment: 'days' | 'hours',
  table: 'project_days' | 'project_hours'
) {
  entitiesRouter.get(
    `/api/projects/:projectId/${segment}`,
    asyncHandler(async (req, res) => {
      const project = await requireProject(req, res);
      if (!project) return;
      const { rows } = await pool.query(
        `SELECT id, sort_order, name, long_name FROM ${table} WHERE project_id = $1 ORDER BY sort_order ASC`,
        [project.id]
      );
      return res.json({
        projectId: project.id,
        count: rows.length,
        [segment]: rows.map((row) => ({
          id: row.id,
          sortOrder: row.sort_order,
          name: row.name,
          longName: row.long_name,
        })),
      });
    })
  );

  entitiesRouter.put(
    `/api/projects/:projectId/${segment}`,
    asyncHandler(async (req, res) => {
      const project = await requireProject(req, res);
      if (!project) return;
      const body = parseBody(OrderedNamesSchema, req.body, res);
      if (!body) return;

      const created = await withTransaction(async (client) => {
        await client.query(`DELETE FROM ${table} WHERE project_id = $1`, [project.id]);
        const inserted = [];
        for (let i = 0; i < body.items.length; i++) {
          const item = body.items[i];
          const name = typeof item === 'string' ? item : item.name;
          const longName = typeof item === 'string' ? '' : item.longName ?? '';
          const id = randomUUID();
          await client.query(
            `INSERT INTO ${table} (id, project_id, sort_order, name, long_name) VALUES ($1, $2, $3, $4, $5)`,
            [id, project.id, i, name, longName]
          );
          inserted.push({ id, sortOrder: i, name, longName });
        }
        return inserted;
      });

      return res.json({ projectId: project.id, count: created.length, [segment]: created });
    })
  );
}

registerOrderedListRoutes('days', 'project_days');
registerOrderedListRoutes('hours', 'project_hours');

// --- GENERIC ENTITY CRUD FACTORY ---
interface ColumnPair {
  column: string;
  value: unknown;
}

interface EntityCrudConfig<TCreate extends z.ZodRawShape> {
  segment: string;
  table: EntityTable;
  responseKey: string;
  idParam: string;
  label: string;
  orderBy?: string;
  createSchema: z.ZodObject<TCreate>;
  listFilters?: (req: Request) => QueryFilterSpec[];
  formatRow: (row: any) => Record<string, unknown>;
  extraListFields?: (rows: any[]) => Record<string, unknown>;
  buildInsert: (projectId: string, body: z.infer<z.ZodObject<TCreate>>) => Promise<ColumnPair[]> | ColumnPair[];
  formatCreated?: (row: any) => unknown;
  buildUpdate: (body: Partial<z.infer<z.ZodObject<TCreate>>>) => ColumnPair[];
}

function registerEntityCrudRoutes<TCreate extends z.ZodRawShape>(cfg: EntityCrudConfig<TCreate>) {
  const basePath = `/api/projects/:projectId/${cfg.segment}`;

  entitiesRouter.get(
    basePath,
    asyncHandler(async (req, res) => {
      const project = await requireProject(req, res);
      if (!project) return;
      const filters = cfg.listFilters ? cfg.listFilters(req) : [];
      const { whereSql, params } = buildQueryFilters('project_id', project.id, filters);
      const { rows } = await pool.query(
        `SELECT * FROM ${cfg.table} WHERE ${whereSql} ORDER BY ${cfg.orderBy ?? 'name ASC'}`,
        params
      );
      return res.json({
        projectId: project.id,
        count: rows.length,
        [cfg.responseKey]: rows.map(cfg.formatRow),
        ...(cfg.extraListFields ? cfg.extraListFields(rows) : {}),
      });
    })
  );

  entitiesRouter.post(
    basePath,
    asyncHandler(async (req, res) => {
      const project = await requireProject(req, res);
      if (!project) return;
      const body = parseBody(cfg.createSchema, req.body, res);
      if (!body) return;

      const pairs = await cfg.buildInsert(project.id, body);
      const columns = ['id', 'project_id', ...pairs.map((p) => p.column)];
      const values = [randomUUID(), project.id, ...pairs.map((p) => p.value)];
      const placeholders = values.map((_, idx) => `$${idx + 1}`).join(', ');
      const { rows } = await pool.query(
        `INSERT INTO ${cfg.table} (${columns.join(', ')}) VALUES (${placeholders}) RETURNING *`,
        values
      );
      return res.status(201).json(cfg.formatCreated ? cfg.formatCreated(rows[0]) : rows[0]);
    })
  );

  entitiesRouter.patch(
    `${basePath}/:${cfg.idParam}`,
    asyncHandler(async (req, res) => {
      const project = await requireProject(req, res);
      if (!project) return;
      const entityId = parseUuidParam(req.params[cfg.idParam], cfg.idParam, res);
      if (!entityId) return;
      const body = parseBody(cfg.createSchema.partial(), req.body, res);
      if (!body) return;

      const pairs = cfg.buildUpdate(body);
      const setSql = pairs.map((p, idx) => `${p.column} = COALESCE($${idx + 1}, ${p.column})`).join(', ');
      const values = [...pairs.map((p) => p.value), entityId, project.id];
      const row = await withTransaction(async (client) => {
        await lockProjectWrites(client, project.id);
        const previous = await client.query<{ name: string }>(
          `SELECT name FROM ${cfg.table} WHERE id = $1 AND project_id = $2 FOR UPDATE`,
          [entityId, project.id]
        );
        if (!previous.rows[0]) return undefined;

        const { rows } = await client.query(
          `UPDATE ${cfg.table} SET ${setSql} WHERE id = $${pairs.length + 1} AND project_id = $${pairs.length + 2} RETURNING *`,
          values
        );
        const updated = rows[0];
        const oldName = previous.rows[0].name;
        if (oldName !== updated.name) {
          await renameEntityReferences(client, project.id, cfg.table, oldName, updated.name);
        }
        return updated;
      });
      if (!row) return res.status(404).json({ error: `${cfg.label} not found` });
      return res.json(row);
    })
  );

  registerProjectDeleteRoute(entitiesRouter, cfg);
}

const namedCodePairs = (b: Partial<z.infer<typeof NamedCodeBodySchema>>): ColumnPair[] => [
  { column: 'name', value: b.name ?? null },
  { column: 'long_name', value: b.longName ?? null },
  { column: 'code', value: b.code ?? null },
  { column: 'comments', value: b.comments ?? null },
];

function buildStudentTree(rows: any[]) {
  const byId = new Map<string, any>();
  for (const row of rows) {
    byId.set(row.id, { ...mapStudentRow(row), groups: [], subgroups: [] });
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
  return tree;
}

registerEntityCrudRoutes({
  segment: 'buildings',
  table: 'buildings',
  responseKey: 'buildings',
  idParam: 'buildingId',
  label: 'Building',
  createSchema: NamedCodeBodySchema,
  formatRow: mapNamedCodeRow,
  formatCreated: mapNamedCodeRow,
  buildInsert: (_pid, b) => namedCodePairs(b),
  buildUpdate: namedCodePairs,
});

registerEntityCrudRoutes({
  segment: 'subjects',
  table: 'subjects',
  responseKey: 'subjects',
  idParam: 'subjectId',
  label: 'Subject',
  createSchema: NamedCodeBodySchema,
  formatRow: mapNamedCodeRow,
  buildInsert: (_pid, s) => namedCodePairs(s),
  buildUpdate: namedCodePairs,
});

registerEntityCrudRoutes({
  segment: 'rooms',
  table: 'rooms',
  responseKey: 'rooms',
  idParam: 'roomId',
  label: 'Room',
  createSchema: RoomBodySchema,
  formatRow: mapRoomRow,
  listFilters: (req) => [
    { column: 'building_name', value: req.query.building ? String(req.query.building) : undefined },
    {
      column: 'is_virtual',
      value: req.query.virtual === undefined ? undefined : String(req.query.virtual).toLowerCase() === 'true',
    },
  ],
  buildInsert: async (projectId, r) => {
    let buildingId: string | null = null;
    if (r.buildingName) {
      const bRes = await pool.query(
        `SELECT id FROM buildings WHERE project_id = $1 AND name = $2`,
        [projectId, r.buildingName]
      );
      buildingId = bRes.rows[0]?.id ?? null;
    }
    return [
      { column: 'building_id', value: buildingId },
      { column: 'building_name', value: r.buildingName },
      ...namedCodePairs(r),
      { column: 'capacity', value: r.capacity },
      { column: 'is_virtual', value: r.virtual },
      { column: 'sets_of_real_rooms', value: JSON.stringify(r.setsOfRealRooms) },
    ];
  },
  buildUpdate: (r) => [
    { column: 'name', value: r.name ?? null },
    { column: 'building_name', value: r.buildingName ?? null },
    { column: 'capacity', value: r.capacity ?? null },
    { column: 'is_virtual', value: r.virtual ?? null },
    { column: 'sets_of_real_rooms', value: r.setsOfRealRooms ? JSON.stringify(r.setsOfRealRooms) : null },
    { column: 'comments', value: r.comments ?? null },
  ],
});

registerEntityCrudRoutes({
  segment: 'activity-tags',
  table: 'activity_tags',
  responseKey: 'activityTags',
  idParam: 'tagId',
  label: 'Activity tag',
  createSchema: ActivityTagBodySchema,
  formatRow: mapActivityTagRow,
  buildInsert: (_pid, t) => [
    { column: 'name', value: t.name },
    { column: 'long_name', value: t.longName },
    { column: 'printable', value: t.printable },
    { column: 'comments', value: t.comments },
  ],
  buildUpdate: (t) => [
    { column: 'name', value: t.name ?? null },
    { column: 'long_name', value: t.longName ?? null },
    { column: 'printable', value: t.printable ?? null },
    { column: 'comments', value: t.comments ?? null },
  ],
});

registerEntityCrudRoutes({
  segment: 'teachers',
  table: 'teachers',
  responseKey: 'teachers',
  idParam: 'teacherId',
  label: 'Teacher',
  createSchema: TeacherBodySchema,
  formatRow: mapTeacherRow,
  buildInsert: (_pid, t) => [
    ...namedCodePairs(t),
    { column: 'target_number_of_hours', value: t.targetNumberOfHours },
    { column: 'qualified_subjects', value: JSON.stringify(t.qualifiedSubjects) },
  ],
  buildUpdate: (t) => [
    ...namedCodePairs(t),
    { column: 'target_number_of_hours', value: t.targetNumberOfHours ?? null },
    { column: 'qualified_subjects', value: t.qualifiedSubjects ? JSON.stringify(t.qualifiedSubjects) : null },
  ],
});

registerEntityCrudRoutes({
  segment: 'students',
  table: 'student_sets',
  responseKey: 'studentSets',
  idParam: 'studentSetId',
  label: 'Student set',
  orderBy: 'level ASC, name ASC',
  createSchema: StudentSetBodySchema,
  formatRow: mapStudentRow,
  extraListFields: (rows) => ({ tree: buildStudentTree(rows) }),
  buildInsert: (_pid, s) => [
    { column: 'parent_id', value: s.parentId ?? null },
    { column: 'level', value: s.level },
    { column: 'name', value: s.name },
    { column: 'long_name', value: s.longName },
    { column: 'number_of_students', value: s.numberOfStudents },
    { column: 'comments', value: s.comments },
  ],
  buildUpdate: (s) => [
    { column: 'name', value: s.name ?? null },
    { column: 'long_name', value: s.longName ?? null },
    { column: 'number_of_students', value: s.numberOfStudents ?? null },
    { column: 'comments', value: s.comments ?? null },
  ],
});

// --- ACTIVITIES & SPLIT SUBACTIVITIES ---
entitiesRouter.get(
  '/api/projects/:projectId/activities',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;

    const { whereSql, params } = buildQueryFilters('project_id', project.id, [
      { column: 'subject_name', value: req.query.subject ? String(req.query.subject) : undefined },
      { column: 'teachers', value: req.query.teacher, mode: 'jsonb-array' },
      { column: 'students', value: req.query.student, mode: 'jsonb-array' },
      { column: 'activity_tags', value: req.query.tag, mode: 'jsonb-array' },
      {
        column: 'active',
        value: req.query.active === undefined ? undefined : String(req.query.active).toLowerCase() === 'true',
      },
      {
        column: 'activity_group_id',
        value: req.query.activityGroupId === undefined ? undefined : Number(req.query.activityGroupId),
      },
    ]);

    const { rows } = await pool.query(
      `SELECT * FROM activities WHERE ${whereSql} ORDER BY fet_activity_id ASC`,
      params
    );

    return res.json({
      projectId: project.id,
      count: rows.length,
      activities: rows.map(mapActivityRow),
    });
  })
);

// Create single activity OR split into subactivities (like FET GUI Add Activity dialog)
entitiesRouter.post(
  '/api/projects/:projectId/activities',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;
    const body = parseBody(ActivityCreateSchema, req.body, res);
    if (!body) return;

    const result = await withTransaction(async (client) => {
      await lockProjectWrites(client, project.id);
      const maxRes = await client.query(
        `SELECT COALESCE(MAX(fet_activity_id), 0)::int AS max_id FROM activities WHERE project_id = $1`,
        [project.id]
      );
      let nextFetId = (maxRes.rows[0].max_id as number) + 1;

      const durations = body.splitDurations ?? [body.duration];
      const totalDuration = durations.reduce((sum, d) => sum + d, 0);
      const groupId = durations.length > 1 ? nextFetId : 0;

      const created = [];
      const createdFetIds: number[] = [];

      for (const dur of durations) {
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
            randomUUID(),
            project.id,
            fetId,
            groupId,
            body.subject,
            JSON.stringify(body.teachers),
            JSON.stringify(body.students),
            JSON.stringify(body.activityTags),
            dur,
            totalDuration,
            body.numberOfStudents ?? null,
            body.active,
            body.comments,
          ]
        );
        created.push(rows[0]);
      }

      if (durations.length > 1 && body.minDaysBetween) {
        await client.query(
          `INSERT INTO constraints (id, project_id, category, constraint_type, weight_percentage, active, payload, comments)
           VALUES ($1, $2, 'TIME', 'ConstraintMinDaysBetweenActivities', $3, true, $4, 'Auto-created from split activity')`,
          [
            randomUUID(),
            project.id,
            body.minDaysWeight,
            JSON.stringify({
              Consecutive_If_Same_Day: false,
              Number_of_Activities: createdFetIds.length,
              Activity_Id: createdFetIds,
              MinDays: body.minDaysBetween,
            }),
          ]
        );
      }

      return { groupId, created };
    });

    return res.status(201).json({
      projectId: project.id,
      count: result.created.length,
      activityGroupId: result.groupId,
      activities: result.created,
    });
  })
);

entitiesRouter.patch(
  '/api/projects/:projectId/activities/:activityId',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;
    const activityId = parseUuidParam(req.params.activityId, 'activityId', res);
    if (!activityId) return;
    const body = parseBody(ActivityPatchSchema, req.body, res);
    if (!body) return;

    const row = await withTransaction(async (client) => {
      await lockProjectWrites(client, project.id);
      const { rows } = await client.query(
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
          body.subject ?? null,
          body.teachers ? JSON.stringify(body.teachers) : null,
          body.students ? JSON.stringify(body.students) : null,
          body.activityTags ? JSON.stringify(body.activityTags) : null,
          body.duration ?? null,
          body.active ?? null,
          body.comments ?? null,
          activityId,
          project.id,
        ]
      );
      const updated = rows[0];
      if (!updated || body.duration === undefined) return updated;
      if (updated.activity_group_id === 0) {
        const result = await client.query(
          'UPDATE activities SET total_duration = duration WHERE project_id = $1 AND id = $2 RETURNING *',
          [project.id, activityId]
        );
        return result.rows[0];
      }
      const siblings = await syncSplitDuration(client, project.id, updated.activity_group_id);
      return siblings.find((sibling) => sibling.id === activityId);
    });
    if (!row) return res.status(404).json({ error: 'Activity not found' });
    return res.json(row);
  })
);

async function syncSplitDuration(client: PoolClient, projectId: string, groupId: number) {
  const { rows } = await client.query(
    `UPDATE activities
     SET total_duration = (
       SELECT SUM(duration)::int FROM activities WHERE project_id = $1 AND activity_group_id = $2
     )
     WHERE project_id = $1 AND activity_group_id = $2
     RETURNING *`,
    [projectId, groupId]
  );
  return rows;
}

entitiesRouter.delete(
  '/api/projects/:projectId/activities/:activityId',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;
    const activityId = parseUuidParam(req.params.activityId, 'activityId', res);
    if (!activityId) return;

    const deleted = await withTransaction(async (client) => {
      await lockProjectWrites(client, project.id);
      const { rows } = await client.query<{ activity_group_id: number }>(
        'DELETE FROM activities WHERE id = $1 AND project_id = $2 RETURNING activity_group_id',
        [activityId, project.id]
      );
      if (!rows[0]) return false;
      if (rows[0].activity_group_id !== 0) {
        await syncSplitDuration(client, project.id, rows[0].activity_group_id);
      }
      return true;
    });
    if (!deleted) return res.status(404).json({ error: 'Activity not found' });
    return res.json({ deleted: true, activityId });
  })
);
