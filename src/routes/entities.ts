
import { randomUUID } from 'crypto';
import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { pool } from '../config/db';
import { authorize, Roles } from '../middleware/auth';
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

const BulkActivitiesSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('create'),
    items: z.array(ActivityCreateSchema).min(1).max(200),
  }),
  z.object({
    operation: z.literal('update'),
    items: z.array(ActivityPatchSchema.extend({ id: z.string().uuid() })).min(1).max(200),
  }),
  z.object({
    operation: z.literal('delete'),
    ids: z.array(z.string().uuid()).min(1).max(200),
  }),
]);

type DbClient = import('pg').PoolClient;

async function insertActivitySpec(
  client: DbClient,
  projectId: string,
  startingFetId: number,
  body: z.infer<typeof ActivityCreateSchema>
) {
  let nextFetId = startingFetId;
  const durations = body.splitDurations ?? [body.duration];
  const totalDuration = durations.reduce((sum, d) => sum + d, 0);
  const groupId = durations.length > 1 ? nextFetId : 0;
  const created: Record<string, unknown>[] = [];
  const createdFetIds: number[] = [];

  for (const duration of durations) {
    const fetId = nextFetId++;
    createdFetIds.push(fetId);
    const { rows } = await client.query(
      `INSERT INTO activities (
         id, project_id, fet_activity_id, activity_group_id, subject_name,
         teachers, students, activity_tags, duration, total_duration,
         number_of_students, active, comments
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING *`,
      [
        randomUUID(),
        projectId,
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
         id, project_id, category, constraint_type, weight_percentage, active, payload, comments
       )
       VALUES ($1, $2, 'TIME', 'ConstraintMinDaysBetweenActivities', $3, true, $4, 'Auto-created from split activity')`,
      [
        randomUUID(),
        projectId,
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

  return { nextFetId, groupId, created };
}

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
  table: string;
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
      const setSql = pairs
        .map(
          (pair, index) =>
            `${pair.column} = COALESCE($${index + 1}, ${pair.column})`
        )
        .join(', ');

      const values = [
        ...pairs.map((pair) => pair.value),
        entityId,
        project.id,
      ];

      const { rows } = await pool.query(
        `UPDATE ${cfg.table}
         SET ${setSql}
         WHERE id = $${pairs.length + 1}
           AND project_id = $${pairs.length + 2}
         RETURNING *`,
        values
      );

      if (rows.length === 0) {
        return res.status(404).json({
          error: `${cfg.label} not found`,
        });
      }

      return res.json(cfg.formatRow(rows[0], true));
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

const DivideYearBodySchema = z
  .object({
    yearId: z.string().uuid().optional(),
    yearName: z.string().trim().min(1).optional(),
    categories: z
      .array(
        z.object({
          name: z.string().trim().optional(),
          divisions: z.array(z.string().trim().min(1)).min(1),
        })
      )
      .min(1)
      .max(4),
    separator: z.string().max(10).default('-'),
    replaceExisting: z.boolean().default(false),
  })
  .refine((v) => Boolean(v.yearId || v.yearName), {
    message: 'Either yearId or yearName is required',
  });

function cartesianProduct(lists: string[][]): string[][] {
  return lists.reduce<string[][]>(
    (acc, list) => acc.flatMap((prefix) => list.map((item) => [...prefix, item])),
    [[]]
  );
}

entitiesRouter.post(
  '/api/projects/:projectId/students/divide-year',
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;
    const body = parseBody(DivideYearBodySchema, req.body, res);
    if (!body) return;

    const yearRes = await pool.query(
      body.yearId
        ? `SELECT * FROM student_sets WHERE project_id = $1 AND id = $2 AND level = 'YEAR'`
        : `SELECT * FROM student_sets WHERE project_id = $1 AND name = $2 AND level = 'YEAR'`,
      [project.id, body.yearId ?? body.yearName]
    );
    if (yearRes.rows.length === 0) {
      return res.status(404).json({ error: 'Year student set not found' });
    }
    const yearRow = yearRes.rows[0];
    const totalStudents = Number(yearRow.number_of_students) || 0;
    const sep = body.separator;

    const result = await withTransaction(async (client) => {
      if (body.replaceExisting) {
        await client.query(
          `DELETE FROM student_sets
           WHERE project_id = $1
             AND level = 'SUBGROUP'
             AND parent_id IN (
               SELECT id FROM student_sets WHERE project_id = $1 AND parent_id = $2 AND level = 'GROUP'
             )`,
          [project.id, yearRow.id]
        );
        await client.query(
          `DELETE FROM student_sets WHERE project_id = $1 AND parent_id = $2 AND level = 'GROUP'`,
          [project.id, yearRow.id]
        );
      }

      const createdGroups: ReturnType<typeof mapStudentRow>[] = [];
      const createdSubgroups: ReturnType<typeof mapStudentRow>[] = [];
      const groupIdByName = new Map<string, string>();
      const seenGroupNames = new Set<string>();

      for (const category of body.categories) {
        const divCount = category.divisions.length;
        const perGroupCount = divCount > 0 ? Math.floor(totalStudents / divCount) : 0;
        for (const div of category.divisions) {
          const groupName = `${yearRow.name}${sep}${div}`;
          if (seenGroupNames.has(groupName)) continue;
          seenGroupNames.add(groupName);

          const groupId = randomUUID();
          const ins = await client.query(
            `INSERT INTO student_sets (id, project_id, parent_id, level, name, long_name, number_of_students, comments)
             VALUES ($1, $2, $3, 'GROUP', $4, $5, $6, $7)
             ON CONFLICT (project_id, name) DO NOTHING
             RETURNING *`,
            [groupId, project.id, yearRow.id, groupName, '', perGroupCount, '']
          );
          if (ins.rows.length > 0) {
            const mapped = mapStudentRow(ins.rows[0]);
            createdGroups.push(mapped);
            groupIdByName.set(groupName, ins.rows[0].id);
          } else {
            const existing = await client.query(
              `SELECT id FROM student_sets WHERE project_id = $1 AND name = $2`,
              [project.id, groupName]
            );
            if (existing.rows[0]) {
              groupIdByName.set(groupName, existing.rows[0].id);
            }
          }
        }
      }

      if (body.categories.length >= 2) {
        const combos = cartesianProduct(body.categories.map((c) => c.divisions));
        const perSubgroupCount = combos.length > 0 ? Math.floor(totalStudents / combos.length) : 0;
        for (const combo of combos) {
          const parentGroupName = `${yearRow.name}${sep}${combo[0]}`;
          const parentGroupId = groupIdByName.get(parentGroupName) ?? null;
          if (!parentGroupId) continue;

          const subgroupName = `${yearRow.name}${sep}${combo.join(sep)}`;
          const ins = await client.query(
            `INSERT INTO student_sets (id, project_id, parent_id, level, name, long_name, number_of_students, comments)
             VALUES ($1, $2, $3, 'SUBGROUP', $4, $5, $6, $7)
             ON CONFLICT (project_id, name) DO NOTHING
             RETURNING *`,
            [randomUUID(), project.id, parentGroupId, subgroupName, '', perSubgroupCount, '']
          );
          if (ins.rows.length > 0) {
            createdSubgroups.push(mapStudentRow(ins.rows[0]));
          }
        }
      }

      const allRes = await client.query(
        `SELECT * FROM student_sets WHERE project_id = $1 ORDER BY level ASC, name ASC`,
        [project.id]
      );

      return {
        createdGroups,
        createdSubgroups,
        tree: buildStudentTree(allRes.rows),
      };
    });

    return res.status(201).json({
      projectId: project.id,
      yearId: yearRow.id,
      yearName: yearRow.name,
      createdGroupCount: result.createdGroups.length,
      createdSubgroupCount: result.createdSubgroups.length,
      groups: result.createdGroups,
      subgroups: result.createdSubgroups,
      tree: result.tree,
    });
  })
);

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
      const maxResult = await client.query(
        `SELECT COALESCE(MAX(fet_activity_id), 0)::int AS max_id
         FROM activities
         WHERE project_id = $1`,
        [project.id]
      );

      const { groupId, created } = await insertActivitySpec(
        client,
        project.id,
        (maxResult.rows[0].max_id as number) + 1,
        body
      );

      return { groupId, created };
    });

    return res.status(201).json({
      projectId: project.id,
      count: result.created.length,
      activityGroupId: result.groupId,
      activities: result.created.map((row) => mapActivityRow(row, true)),
    });
  })
);

async function runBulkCreateActivities(
  client: DbClient,
  projectId: string,
  items: Array<z.infer<typeof ActivityCreateSchema>>
) {
  const maxRes = await client.query(
    `SELECT COALESCE(MAX(fet_activity_id), 0)::int AS max_id FROM activities WHERE project_id = $1`,
    [projectId]
  );
  let nextFetId = (maxRes.rows[0].max_id as number) + 1;
  const rowsOut: Record<string, unknown>[] = [];
  for (const item of items) {
    const inserted = await insertActivitySpec(client, projectId, nextFetId, item);
    nextFetId = inserted.nextFetId;
    rowsOut.push(...inserted.created);
  }
  return rowsOut;
}

async function recalculateGroupTotalDurations(
  client: DbClient,
  projectId: string,
  touchedGroups: Set<number>
) {
  for (const groupId of touchedGroups) {
    await client.query(
      `UPDATE activities
       SET total_duration = sub.sum_dur
       FROM (
         SELECT COALESCE(SUM(duration), 0)::int AS sum_dur
         FROM activities
         WHERE project_id = $1 AND activity_group_id = $2
       ) sub
       WHERE project_id = $1 AND activity_group_id = $2`,
      [projectId, groupId]
    );
  }
}

async function runBulkUpdateActivities(
  client: DbClient,
  projectId: string,
  items: Array<z.infer<typeof ActivityPatchSchema> & { id: string }>
) {
  const rowsOut: Record<string, unknown>[] = [];
  const touchedGroups = new Set<number>();
  for (const item of items) {
    const { rows } = await client.query(
      `UPDATE activities
       SET subject_name = COALESCE($1, subject_name),
           teachers = COALESCE($2, teachers),
           students = COALESCE($3, students),
           activity_tags = COALESCE($4, activity_tags),
           duration = COALESCE($5, duration),
           active = COALESCE($6, active),
           comments = COALESCE($7, comments)
       WHERE id = $8 AND project_id = $9
       RETURNING *`,
      [
        item.subject ?? null,
        item.teachers ? JSON.stringify(item.teachers) : null,
        item.students ? JSON.stringify(item.students) : null,
        item.activityTags ? JSON.stringify(item.activityTags) : null,
        item.duration ?? null,
        item.active ?? null,
        item.comments ?? null,
        item.id,
        projectId,
      ]
    );
    const updatedRow = rows[0];
    if (!updatedRow) continue;
    rowsOut.push(updatedRow);
    if (item.duration === undefined) continue;
    if (Number(updatedRow.activity_group_id) > 0) {
      touchedGroups.add(Number(updatedRow.activity_group_id));
    } else {
      await client.query(
        `UPDATE activities SET total_duration = duration WHERE id = $1 AND project_id = $2`,
        [item.id, projectId]
      );
      updatedRow.total_duration = updatedRow.duration;
    }
  }
  await recalculateGroupTotalDurations(client, projectId, touchedGroups);
  return rowsOut;
}

// Transactional bulk create/update/delete for activities
entitiesRouter.post(
  '/api/projects/:projectId/activities/bulk',
  authorize(Roles.ADMIN, Roles.SCHEDULER),
  asyncHandler(async (req, res) => {
    const project = await requireProject(req, res);
    if (!project) return;
    const body = parseBody(BulkActivitiesSchema, req.body ?? {}, res);
    if (!body) return;

    if (body.operation === 'create') {
      const created = await withTransaction((client) =>
        runBulkCreateActivities(client, project.id, body.items)
      );
      return res.status(201).json({
        projectId: project.id,
        operation: 'create',
        count: created.length,
        activities: created.map((row) => mapActivityRow(row, true)),
      });
    }

    if (body.operation === 'update') {
      const updated = await withTransaction((client) =>
        runBulkUpdateActivities(client, project.id, body.items)
      );
      return res.json({
        projectId: project.id,
        operation: 'update',
        count: updated.length,
        activities: updated.map((row) => mapActivityRow(row, true)),
      });
    }

    const deletedIds = await withTransaction(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `DELETE FROM activities WHERE project_id = $1 AND id = ANY($2::uuid[]) RETURNING id`,
        [project.id, body.ids]
      );
      return rows.map((r) => r.id);
    });

    return res.json({
      projectId: project.id,
      operation: 'delete',
      deletedCount: deletedIds.length,
      deletedIds,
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

    const { rows } = await pool.query(
      `UPDATE activities
       SET subject_name = COALESCE($1, subject_name),
           teachers = COALESCE($2, teachers),
           students = COALESCE($3, students),
           activity_tags = COALESCE($4, activity_tags),
           duration = COALESCE($5, duration),
           active = COALESCE($6, active),
           comments = COALESCE($7, comments)
       WHERE id = $8
         AND project_id = $9
       RETURNING *`,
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

    if (rows.length === 0) {
      return res.status(404).json({
        error: 'Activity not found',
      });
    }

    return res.json(mapActivityRow(rows[0], true));
  })
);

registerProjectDeleteRoute(entitiesRouter, {
  segment: 'activities',
  table: 'activities',
  idParam: 'activityId',
  label: 'Activity',
});
