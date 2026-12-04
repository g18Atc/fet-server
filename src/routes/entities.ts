
import { randomUUID } from 'crypto';
import { Request, Response, Router } from 'express';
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

const PaginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  search: z.string().trim().max(200).optional(),
});

function parsePaginationQuery(req: Request, res: Response) {
  const parsed = PaginationQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid pagination parameters',
      details: parsed.error.flatten(),
    });
    return null;
  }

  // Preserve legacy behavior: requests without pagination parameters
  // continue receiving the complete entity collection.
  const enabled = ['limit', 'offset', 'search'].some(
    (key) => req.query[key] !== undefined
  );

  return {
    enabled,
    limit: parsed.data.limit ?? 50,
    offset: parsed.data.offset ?? 0,
    search: parsed.data.search,
  };
}

const OrderedNamesSchema = z.object({
  items: z
    .array(
      z.union([
        z.string().min(1),
        z.object({
          name: z.string().min(1),
          longName: z.string().optional(),
        }),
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

      const pagination = parsePaginationQuery(req, res);
      if (!pagination) return;

      const whereParts = ['project_id = $1'];
      const params: unknown[] = [project.id];

      if (pagination.search) {
        params.push(`%${pagination.search}%`);
        whereParts.push(
          `(name ILIKE $${params.length} OR long_name ILIKE $${params.length})`
        );
      }

      const whereSql = whereParts.join(' AND ');
      let total = 0;
      let pageSql = '';
      const pageParams = [...params];

      if (pagination.enabled) {
        const countResult = await pool.query(
          `SELECT COUNT(*)::int AS total
           FROM ${table}
           WHERE ${whereSql}`,
          params
        );

        total = Number(countResult.rows[0]?.total ?? 0);
        pageParams.push(pagination.limit, pagination.offset);
        pageSql = ` LIMIT $${pageParams.length - 1}
                    OFFSET $${pageParams.length}`;
      }

      const { rows } = await pool.query(
        `SELECT id, sort_order, name, long_name
         FROM ${table}
         WHERE ${whereSql}
         ORDER BY sort_order ASC${pageSql}`,
        pageParams
      );

      if (!pagination.enabled) {
        total = rows.length;
      }

      return res.json({
        projectId: project.id,
        count: total,
        ...(pagination.enabled
          ? {
              pagination: {
                limit: pagination.limit,
                offset: pagination.offset,
                total,
              },
            }
          : {}),
        [segment]: rows.map((row) => ({
          id: row.id,
          projectId: project.id,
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
        await client.query(
          `DELETE FROM ${table} WHERE project_id = $1`,
          [project.id]
        );

        const inserted = [];

        for (let i = 0; i < body.items.length; i++) {
          const item = body.items[i];
          const name = typeof item === 'string' ? item : item.name;
          const longName =
            typeof item === 'string' ? '' : item.longName ?? '';
          const id = randomUUID();

          await client.query(
            `INSERT INTO ${table}
             (id, project_id, sort_order, name, long_name)
             VALUES ($1, $2, $3, $4, $5)`,
            [id, project.id, i, name, longName]
          );

          inserted.push({
            id,
            projectId: project.id,
            sortOrder: i,
            name,
            longName,
          });
        }

        return inserted;
      });

      return res.json({
        projectId: project.id,
        count: created.length,
        [segment]: created,
      });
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

type EntityPatch<TCreate extends z.ZodRawShape> = z.infer<
  z.ZodObject<{
    -readonly [K in keyof TCreate]: z.ZodOptional<TCreate[K]>;
  }>
>;

interface EntityCrudConfig<TCreate extends z.ZodRawShape> {
  segment: string;
  table: EntityTable;
  responseKey: string;
  idParam: string;
  label: string;
  orderBy?: string;
  searchColumn?: string;
  createSchema: z.ZodObject<TCreate>;
  listFilters?: (req: Request) => QueryFilterSpec[];
  formatRow: (row: any, includeProjectId?: boolean) => Record<string, unknown>;
  extraListFields?: (
    rows: any[],
    projectId: string
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  buildInsert: (
    projectId: string,
    body: z.infer<z.ZodObject<TCreate>>
  ) => Promise<ColumnPair[]> | ColumnPair[];
  buildUpdate: (body: EntityPatch<TCreate>) => ColumnPair[];
}

function registerEntityCrudRoutes<TCreate extends z.ZodRawShape>(
  cfg: EntityCrudConfig<TCreate>
) {
  const basePath = `/api/projects/:projectId/${cfg.segment}`;

  entitiesRouter.get(
    basePath,
    asyncHandler(async (req, res) => {
      const project = await requireProject(req, res);
      if (!project) return;

      const pagination = parsePaginationQuery(req, res);
      if (!pagination) return;

      const filters = cfg.listFilters ? cfg.listFilters(req) : [];
      const base = buildQueryFilters('project_id', project.id, filters);
      const whereParts = [base.whereSql];
      const params = [...base.params];

      if (pagination.search) {
        params.push(`%${pagination.search}%`);
        whereParts.push(
          `${cfg.searchColumn ?? 'name'} ILIKE $${params.length}`
        );
      }

      const whereSql = whereParts.join(' AND ');
      let total = 0;
      let pageSql = '';
      const pageParams = [...params];

      if (pagination.enabled) {
        const countResult = await pool.query(
          `SELECT COUNT(*)::int AS total
           FROM ${cfg.table}
           WHERE ${whereSql}`,
          params
        );

        total = Number(countResult.rows[0]?.total ?? 0);
        pageParams.push(pagination.limit, pagination.offset);
        pageSql = ` LIMIT $${pageParams.length - 1}
                    OFFSET $${pageParams.length}`;
      }

      const { rows } = await pool.query(
        `SELECT *
         FROM ${cfg.table}
         WHERE ${whereSql}
         ORDER BY ${cfg.orderBy ?? 'name ASC'}${pageSql}`,
        pageParams
      );

      if (!pagination.enabled) {
        total = rows.length;
      }

      return res.json({
        projectId: project.id,
        count: total,
        ...(pagination.enabled
          ? {
              pagination: {
                limit: pagination.limit,
                offset: pagination.offset,
                total,
              },
            }
          : {}),
        [cfg.responseKey]: rows.map((row) => cfg.formatRow(row)),
        ...(cfg.extraListFields
          ? await cfg.extraListFields(rows, project.id)
          : {}),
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
      const columns = [
        'id',
        'project_id',
        ...pairs.map((pair) => pair.column),
      ];
      const values = [
        randomUUID(),
        project.id,
        ...pairs.map((pair) => pair.value),
      ];
      const placeholders = values
        .map((_, index) => `$${index + 1}`)
        .join(', ');

      const { rows } = await pool.query(
        `INSERT INTO ${cfg.table}
         (${columns.join(', ')})
         VALUES (${placeholders})
         RETURNING *`,
        values
      );

      return res.status(201).json(cfg.formatRow(rows[0], true));
    })
  );

  entitiesRouter.patch(
    `${basePath}/:${cfg.idParam}`,
    asyncHandler(async (req, res) => {
      const project = await requireProject(req, res);
      if (!project) return;

      const entityId = parseUuidParam(
        req.params[cfg.idParam],
        cfg.idParam,
        res
      );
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
      return res.json(cfg.formatRow(row, true));
    })
  );

  registerProjectDeleteRoute(entitiesRouter, cfg);
}

const namedCodePairs = (
  body: Partial<z.infer<typeof NamedCodeBodySchema>>
): ColumnPair[] => [
  { column: 'name', value: body.name ?? null },
  { column: 'long_name', value: body.longName ?? null },
  { column: 'code', value: body.code ?? null },
  { column: 'comments', value: body.comments ?? null },
];

function buildStudentTree(rows: any[]) {
  const byId = new Map<string, any>();

  for (const row of rows) {
    byId.set(row.id, {
      ...mapStudentRow(row),
      groups: [],
      subgroups: [],
    });
  }

  const tree: any[] = [];

  for (const node of byId.values()) {
    if (node.level === 'YEAR') {
      tree.push(node);
    } else if (
      node.level === 'GROUP' &&
      node.parentId &&
      byId.has(node.parentId)
    ) {
      byId.get(node.parentId).groups.push(node);
    } else if (
      node.level === 'SUBGROUP' &&
      node.parentId &&
      byId.has(node.parentId)
    ) {
      byId.get(node.parentId).subgroups.push(node);
    }
  }

  return tree;
}

// --- BUILDINGS ---

registerEntityCrudRoutes({
  segment: 'buildings',
  table: 'buildings',
  responseKey: 'buildings',
  idParam: 'buildingId',
  label: 'Building',
  createSchema: NamedCodeBodySchema,
  formatRow: mapNamedCodeRow,
  buildInsert: (_projectId, body) => namedCodePairs(body),
  buildUpdate: namedCodePairs,
});

// --- SUBJECTS ---

registerEntityCrudRoutes({
  segment: 'subjects',
  table: 'subjects',
  responseKey: 'subjects',
  idParam: 'subjectId',
  label: 'Subject',
  createSchema: NamedCodeBodySchema,
  formatRow: mapNamedCodeRow,
  buildInsert: (_projectId, body) => namedCodePairs(body),
  buildUpdate: namedCodePairs,
});

// --- ROOMS ---

registerEntityCrudRoutes({
  segment: 'rooms',
  table: 'rooms',
  responseKey: 'rooms',
  idParam: 'roomId',
  label: 'Room',
  createSchema: RoomBodySchema,
  formatRow: mapRoomRow,
  listFilters: (req) => [
    {
      column: 'building_name',
      value: req.query.building
        ? String(req.query.building)
        : undefined,
    },
    {
      column: 'is_virtual',
      value:
        req.query.virtual === undefined
          ? undefined
          : String(req.query.virtual).toLowerCase() === 'true',
    },
  ],
  buildInsert: async (projectId, room) => {
    let buildingId: string | null = null;

    if (room.buildingName) {
      const buildingResult = await pool.query(
        `SELECT id
         FROM buildings
         WHERE project_id = $1 AND name = $2`,
        [projectId, room.buildingName]
      );

      buildingId = buildingResult.rows[0]?.id ?? null;
    }

    return [
      { column: 'building_id', value: buildingId },
      { column: 'building_name', value: room.buildingName },
      ...namedCodePairs(room),
      { column: 'capacity', value: room.capacity },
      { column: 'is_virtual', value: room.virtual },
      {
        column: 'sets_of_real_rooms',
        value: JSON.stringify(room.setsOfRealRooms),
      },
    ];
  },
  buildUpdate: (room) => [
    { column: 'name', value: room.name ?? null },
    { column: 'building_name', value: room.buildingName ?? null },
    { column: 'capacity', value: room.capacity ?? null },
    { column: 'is_virtual', value: room.virtual ?? null },
    {
      column: 'sets_of_real_rooms',
      value: room.setsOfRealRooms
        ? JSON.stringify(room.setsOfRealRooms)
        : null,
    },
    { column: 'comments', value: room.comments ?? null },
  ],
});

// --- ACTIVITY TAGS ---

registerEntityCrudRoutes({
  segment: 'activity-tags',
  table: 'activity_tags',
  responseKey: 'activityTags',
  idParam: 'tagId',
  label: 'Activity tag',
  createSchema: ActivityTagBodySchema,
  formatRow: mapActivityTagRow,
  buildInsert: (_projectId, tag) => [
    { column: 'name', value: tag.name },
    { column: 'long_name', value: tag.longName },
    { column: 'printable', value: tag.printable },
    { column: 'comments', value: tag.comments },
  ],
  buildUpdate: (tag) => [
    { column: 'name', value: tag.name ?? null },
    { column: 'long_name', value: tag.longName ?? null },
    { column: 'printable', value: tag.printable ?? null },
    { column: 'comments', value: tag.comments ?? null },
  ],
});

// --- TEACHERS ---

registerEntityCrudRoutes({
  segment: 'teachers',
  table: 'teachers',
  responseKey: 'teachers',
  idParam: 'teacherId',
  label: 'Teacher',
  createSchema: TeacherBodySchema,
  formatRow: mapTeacherRow,
  buildInsert: (_projectId, teacher) => [
    ...namedCodePairs(teacher),
    {
      column: 'target_number_of_hours',
      value: teacher.targetNumberOfHours,
    },
    {
      column: 'qualified_subjects',
      value: JSON.stringify(teacher.qualifiedSubjects),
    },
  ],
  buildUpdate: (teacher) => [
    ...namedCodePairs(teacher),
    {
      column: 'target_number_of_hours',
      value: teacher.targetNumberOfHours ?? null,
    },
    {
      column: 'qualified_subjects',
      value: teacher.qualifiedSubjects
        ? JSON.stringify(teacher.qualifiedSubjects)
        : null,
    },
  ],
});

// --- STUDENT SETS ---

registerEntityCrudRoutes({
  segment: 'students',
  table: 'student_sets',
  responseKey: 'studentSets',
  idParam: 'studentSetId',
  label: 'Student set',
  orderBy: 'level ASC, name ASC',
  createSchema: StudentSetBodySchema,
  formatRow: mapStudentRow,
  extraListFields: async (_rows, projectId) => {
    const { rows } = await pool.query(
      `SELECT *
       FROM student_sets
       WHERE project_id = $1
       ORDER BY level ASC, name ASC`,
      [projectId]
    );

    return {
      tree: buildStudentTree(rows),
    };
  },
  buildInsert: (_projectId, student) => [
    { column: 'parent_id', value: student.parentId ?? null },
    { column: 'level', value: student.level },
    { column: 'name', value: student.name },
    { column: 'long_name', value: student.longName },
    {
      column: 'number_of_students',
      value: student.numberOfStudents,
    },
    { column: 'comments', value: student.comments },
  ],
  buildUpdate: (student) => [
    { column: 'name', value: student.name ?? null },
    { column: 'long_name', value: student.longName ?? null },
    {
      column: 'number_of_students',
      value: student.numberOfStudents ?? null,
    },
    { column: 'comments', value: student.comments ?? null },
  ],
});

// --- ACTIVITIES & SPLIT SUBACTIVITIES ---

entitiesRouter.get(
  '/api/projects/:projectId/activities',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;

    const pagination = parsePaginationQuery(req, res);
    if (!pagination) return;

    const {
      whereSql: baseWhereSql,
      params: baseParams,
    } = buildQueryFilters('project_id', project.id, [
      {
        column: 'subject_name',
        value: req.query.subject
          ? String(req.query.subject)
          : undefined,
      },
      {
        column: 'teachers',
        value: req.query.teacher,
        mode: 'jsonb-array',
      },
      {
        column: 'students',
        value: req.query.student,
        mode: 'jsonb-array',
      },
      {
        column: 'activity_tags',
        value: req.query.tag,
        mode: 'jsonb-array',
      },
      {
        column: 'active',
        value:
          req.query.active === undefined
            ? undefined
            : String(req.query.active).toLowerCase() === 'true',
      },
      {
        column: 'activity_group_id',
        value:
          req.query.activityGroupId === undefined
            ? undefined
            : Number(req.query.activityGroupId),
      },
    ]);

    const whereParts = [baseWhereSql];
    const params = [...baseParams];

    if (pagination.search) {
      params.push(`%${pagination.search}%`);
      whereParts.push(`subject_name ILIKE $${params.length}`);
    }

    const whereSql = whereParts.join(' AND ');
    let total = 0;
    let pageSql = '';
    const pageParams = [...params];

    if (pagination.enabled) {
      const countResult = await pool.query(
        `SELECT COUNT(*)::int AS total
         FROM activities
         WHERE ${whereSql}`,
        params
      );

      total = Number(countResult.rows[0]?.total ?? 0);
      pageParams.push(pagination.limit, pagination.offset);
      pageSql = ` LIMIT $${pageParams.length - 1}
                  OFFSET $${pageParams.length}`;
    }

    const { rows } = await pool.query(
      `SELECT *
       FROM activities
       WHERE ${whereSql}
       ORDER BY fet_activity_id ASC${pageSql}`,
      pageParams
    );

    if (!pagination.enabled) {
      total = rows.length;
    }

    return res.json({
      projectId: project.id,
      count: total,
      ...(pagination.enabled
        ? {
            pagination: {
              limit: pagination.limit,
              offset: pagination.offset,
              total,
            },
          }
        : {}),
      activities: rows.map((row) => mapActivityRow(row)),
    });
  })
);

// Create single activity OR split into subactivities.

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
      const totalDuration = durations.reduce(
        (sum, duration) => sum + duration,
        0
      );
      const groupId = durations.length > 1 ? nextFetId : 0;

      const created = [];
      const createdFetIds: number[] = [];

      for (const duration of durations) {
        const fetId = nextFetId++;
        createdFetIds.push(fetId);

        const { rows } = await client.query(
          `INSERT INTO activities (
             id,
             project_id,
             fet_activity_id,
             activity_group_id,
             subject_name,
             teachers,
             students,
             activity_tags,
             duration,
             total_duration,
             number_of_students,
             active,
             comments
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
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
            duration,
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
          `INSERT INTO constraints (
             id,
             project_id,
             category,
             constraint_type,
             weight_percentage,
             active,
             payload,
             comments
           )
           VALUES (
             $1, $2, 'TIME',
             'ConstraintMinDaysBetweenActivities',
             $3, true, $4,
             'Auto-created from split activity'
           )`,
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

      return {
        groupId,
        created,
      };
    });

    return res.status(201).json({
      projectId: project.id,
      count: result.created.length,
      activityGroupId: result.groupId,
      activities: result.created.map((row) => mapActivityRow(row, true)),
    });
  })
);

// Update an existing activity.

entitiesRouter.patch(
  '/api/projects/:projectId/activities/:activityId',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;

    const activityId = parseUuidParam(
      req.params.activityId,
      'activityId',
      res
    );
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
    return res.json(mapActivityRow(row, true));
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
