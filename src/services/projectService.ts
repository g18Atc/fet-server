import { randomUUID } from 'crypto';
import { XMLBuilder } from 'fast-xml-parser';
import { PoolClient } from 'pg';
import { pool } from '../config/db';
import { runProjectDiagnostics } from './diagnosticsService';
import { parseFetInputXml } from '../xml/fetImporter';
import { assertFetReferences } from '../xml/fetReferences';
import type { ScheduledSlot } from '../xml/fetParser';
import { buildFetXml } from '../xml/fetSerializer';
import type { TimetablePayload } from '../xml/schema';

const xmlBuilder = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  format: true,
});

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function slugify(input: string): string {
  const normalized = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-');
  let start = 0;
  let end = normalized.length;
  while (start < end && normalized.charCodeAt(start) === 45) {
    start += 1;
  }
  while (end > start && normalized.charCodeAt(end - 1) === 45) {
    end -= 1;
  }
  const base = normalized.slice(start, end).slice(0, 90);
  return base || `project-${randomUUID().slice(0, 8)}`;
}

async function bulkInsert(
  client: PoolClient,
  table: string,
  columns: string[],
  rows: unknown[][],
  conflictClause = ''
) {
  if (rows.length === 0) return;
  const chunkSize = Math.max(1, Math.floor(2000 / columns.length));
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize);
    const values: unknown[] = [];
    const placeholders = chunk
      .map((row, rowIdx) => {
        const base = rowIdx * columns.length;
        row.forEach((v) => values.push(v));
        return `(${columns.map((_, colIdx) => `$${base + colIdx + 1}`).join(', ')})`;
      })
      .join(', ');
    await client.query(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${placeholders} ${conflictClause}`,
      values
    );
  }
}

export async function resolveProject(idOrSlug: string) {
  const isUuid = UUID_REGEX.test(idOrSlug);
  const { rows } = await pool.query(
    isUuid ? `SELECT * FROM projects WHERE id = $1` : `SELECT * FROM projects WHERE slug = $1`,
    [idOrSlug]
  );
  return rows[0] ?? null;
}
export function mapProjectRow(r: {
  id: string;
  slug: string;
  name: string;
  mode: string;
  fet_version: string;
  comments: string;
  source: string;
  organization_id?: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}) {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    mode: r.mode,
    fetVersion: r.fet_version,
    comments: r.comments,
    source: r.source,
    ...(r.organization_id ? { organizationId: r.organization_id } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listProjects(options?: {
  limit?: number;
  offset?: number;
  search?: string;
  organizationId?: string | null;
}) {
  const search = options?.search ? `%${options.search}%` : null;
  const orgId = options?.organizationId ?? null;
  const hasPagination = options?.limit !== undefined || options?.offset !== undefined || search !== null;
  const whereClauses: string[] = [];
  const countParams: unknown[] = [];

  if (search !== null || hasPagination) {
    countParams.push(search);
    whereClauses.push(`($${countParams.length}::text IS NULL OR p.name ILIKE $${countParams.length} OR p.slug ILIKE $${countParams.length})`);
  }
  if (orgId) {
    countParams.push(orgId);
    whereClauses.push(`p.organization_id = $${countParams.length}`);
  }
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const countResult = hasPagination
    ? await pool.query(`SELECT COUNT(*)::int AS total FROM projects p ${whereSql}`, countParams)
    : null;

  const listParams = [...countParams];
  let limitClause = '';
  if (hasPagination) {
    listParams.push(options?.limit ?? 50, options?.offset ?? 0);
    limitClause = `LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`;
  }

  const { rows } = await pool.query(
    `
    SELECT
      p.*,
      (SELECT COUNT(*)::int FROM project_days d WHERE d.project_id = p.id) AS days_count,
      (SELECT COUNT(*)::int FROM project_hours h WHERE h.project_id = p.id) AS hours_count,
      (SELECT COUNT(*)::int FROM buildings b WHERE b.project_id = p.id) AS buildings_count,
      (SELECT COUNT(*)::int FROM rooms r WHERE r.project_id = p.id) AS rooms_count,
      (SELECT COUNT(*)::int FROM subjects s WHERE s.project_id = p.id) AS subjects_count,
      (SELECT COUNT(*)::int FROM activity_tags t WHERE t.project_id = p.id) AS activity_tags_count,
      (SELECT COUNT(*)::int FROM teachers tc WHERE tc.project_id = p.id) AS teachers_count,
      (SELECT COUNT(*)::int FROM student_sets ss WHERE ss.project_id = p.id) AS student_sets_count,
      (SELECT COUNT(*)::int FROM activities a WHERE a.project_id = p.id) AS activities_count,
      (SELECT COUNT(*)::int FROM constraints c WHERE c.project_id = p.id AND c.category = 'TIME') AS time_constraints_count,
      (SELECT COUNT(*)::int FROM constraints c WHERE c.project_id = p.id AND c.category = 'SPACE') AS space_constraints_count,
      (SELECT COUNT(*)::int FROM timetable_jobs j WHERE j.project_id = p.id) AS jobs_count
    FROM projects p
    ${whereSql}
    ORDER BY p.created_at DESC
    ${limitClause}
  `,
    listParams
  );

  return {
    projects: mapProjectListRows(rows),
    total: Number(countResult?.rows[0]?.total ?? rows.length),
  };
}

function mapProjectListRows(rows: any[]) {
  return rows.map((r) => ({
    ...mapProjectRow(r),
    counts: {
      days: r.days_count,
      hours: r.hours_count,
      buildings: r.buildings_count,
      rooms: r.rooms_count,
      subjects: r.subjects_count,
      activityTags: r.activity_tags_count,
      teachers: r.teachers_count,
      studentSets: r.student_sets_count,
      activities: r.activities_count,
      timeConstraints: r.time_constraints_count,
      spaceConstraints: r.space_constraints_count,
      jobs: r.jobs_count,
    },
  }));
}

export async function ingestFetXmlToDb(params: {
  fetXml: string;
  slug?: string;
  name?: string;
  source?: string;
  overwriteBySlug?: boolean;
  organizationId?: string | null;
  createdBy?: string | null;
}) {
  const imported = parseFetInputXml(params.fetXml);
  assertFetReferences(imported);
  const projectName = params.name || imported.institutionName || 'Untitled FET Institution';
  const baseSlug = params.slug ? slugify(params.slug) : slugify(projectName);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let projectId = randomUUID();
    let finalSlug = baseSlug;

    const existing = await client.query(`SELECT id FROM projects WHERE slug = $1`, [baseSlug]);
    if (existing.rows.length > 0) {
      if (params.overwriteBySlug) {
        projectId = existing.rows[0].id;
        await captureProjectRevision(projectId, {
          reason: 'pre-import',
          createdBy: params.createdBy ?? null,
        });
        await client.query(`DELETE FROM project_days WHERE project_id = $1`, [projectId]);
        await client.query(`DELETE FROM project_hours WHERE project_id = $1`, [projectId]);
        await client.query(`DELETE FROM rooms WHERE project_id = $1`, [projectId]);
        await client.query(`DELETE FROM buildings WHERE project_id = $1`, [projectId]);
        await client.query(`DELETE FROM subjects WHERE project_id = $1`, [projectId]);
        await client.query(`DELETE FROM activity_tags WHERE project_id = $1`, [projectId]);
        await client.query(`DELETE FROM teachers WHERE project_id = $1`, [projectId]);
        await client.query(`DELETE FROM student_sets WHERE project_id = $1`, [projectId]);
        await client.query(`DELETE FROM activities WHERE project_id = $1`, [projectId]);
        await client.query(`DELETE FROM constraints WHERE project_id = $1`, [projectId]);
        await client.query(
          `UPDATE projects SET name = $1, mode = $2, fet_version = $3, comments = $4, source = $5, updated_at = NOW() WHERE id = $6`,
          [
            projectName,
            imported.mode || 'Official',
            imported.version || '7.14.0',
            imported.comments || '',
            params.source || 'fet-import',
            projectId,
          ]
        );
      } else {
        finalSlug = `${baseSlug}-${randomUUID().slice(0, 6)}`;
        await client.query(
          `INSERT INTO projects (id, slug, name, mode, fet_version, comments, source, organization_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            projectId,
            finalSlug,
            projectName,
            imported.mode || 'Official',
            imported.version || '7.14.0',
            imported.comments || '',
            params.source || 'fet-import',
            params.organizationId ?? null,
          ]
        );
      }
    } else {
      await client.query(
        `INSERT INTO projects (id, slug, name, mode, fet_version, comments, source, organization_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          projectId,
          finalSlug,
          projectName,
          imported.mode || 'Official',
          imported.version || '7.14.0',
          imported.comments || '',
          params.source || 'fet-import',
          params.organizationId ?? null,
        ]
      );
    }

    // Days & Hours
    await bulkInsert(
      client,
      'project_days',
      ['id', 'project_id', 'sort_order', 'name', 'long_name'],
      imported.days.map((d, idx) => [randomUUID(), projectId, idx, d.name, d.longName ?? '']),
      'ON CONFLICT (project_id, name) DO NOTHING'
    );

    await bulkInsert(
      client,
      'project_hours',
      ['id', 'project_id', 'sort_order', 'name', 'long_name'],
      imported.hours.map((h, idx) => [randomUUID(), projectId, idx, h.name, h.longName ?? '']),
      'ON CONFLICT (project_id, name) DO NOTHING'
    );

    // Buildings
    const buildingIdByName = new Map<string, string>();
    const buildingRows: unknown[][] = [];
    for (const b of imported.buildings) {
      if (!b.name || buildingIdByName.has(b.name)) continue;
      const bid = randomUUID();
      buildingIdByName.set(b.name, bid);
      buildingRows.push([bid, projectId, b.name, b.longName ?? '', b.code ?? '', b.comments ?? '']);
    }
    await bulkInsert(
      client,
      'buildings',
      ['id', 'project_id', 'name', 'long_name', 'code', 'comments'],
      buildingRows,
      'ON CONFLICT (project_id, name) DO NOTHING'
    );

    // Rooms
    const seenRooms = new Set<string>();
    const roomRows: unknown[][] = [];
    for (const r of imported.rooms) {
      if (!r.name || seenRooms.has(r.name)) continue;
      seenRooms.add(r.name);
      roomRows.push([
        randomUUID(),
        projectId,
        r.building ? buildingIdByName.get(r.building) ?? null : null,
        r.building ?? '',
        r.name,
        r.longName ?? '',
        r.code ?? '',
        r.capacity,
        r.virtual,
        JSON.stringify(r.setsOfRealRooms ?? []),
        r.comments ?? '',
      ]);
    }
    await bulkInsert(
      client,
      'rooms',
      [
        'id',
        'project_id',
        'building_id',
        'building_name',
        'name',
        'long_name',
        'code',
        'capacity',
        'is_virtual',
        'sets_of_real_rooms',
        'comments',
      ],
      roomRows,
      'ON CONFLICT (project_id, name) DO NOTHING'
    );

    // Subjects
    const seenSubjects = new Set<string>();
    const subjectRows: unknown[][] = [];
    for (const s of imported.subjects) {
      if (!s.name || seenSubjects.has(s.name)) continue;
      seenSubjects.add(s.name);
      subjectRows.push([randomUUID(), projectId, s.name, s.longName ?? '', s.code ?? '', s.comments ?? '']);
    }
    await bulkInsert(
      client,
      'subjects',
      ['id', 'project_id', 'name', 'long_name', 'code', 'comments'],
      subjectRows,
      'ON CONFLICT (project_id, name) DO NOTHING'
    );

    // Activity Tags
    const seenTags = new Set<string>();
    const tagRows: unknown[][] = [];
    for (const t of imported.activityTags) {
      if (!t.name || seenTags.has(t.name)) continue;
      seenTags.add(t.name);
      tagRows.push([randomUUID(), projectId, t.name, t.longName ?? '', t.printable, t.comments ?? '']);
    }
    await bulkInsert(
      client,
      'activity_tags',
      ['id', 'project_id', 'name', 'long_name', 'printable', 'comments'],
      tagRows,
      'ON CONFLICT (project_id, name) DO NOTHING'
    );

    // Teachers
    const seenTeachers = new Set<string>();
    const teacherRows: unknown[][] = [];
    for (const t of imported.teachers) {
      if (!t.name || seenTeachers.has(t.name)) continue;
      seenTeachers.add(t.name);
      teacherRows.push([
        randomUUID(),
        projectId,
        t.name,
        t.longName ?? '',
        t.code ?? '',
        t.targetNumberOfHours || 0,
        JSON.stringify(t.qualifiedSubjects ?? []),
        t.comments ?? '',
      ]);
    }
    await bulkInsert(
      client,
      'teachers',
      [
        'id',
        'project_id',
        'name',
        'long_name',
        'code',
        'target_number_of_hours',
        'qualified_subjects',
        'comments',
      ],
      teacherRows,
      'ON CONFLICT (project_id, name) DO NOTHING'
    );

    // Student Sets (3 levels inserted in order so parent_id FKs always resolve)
    const seenStudentNames = new Set<string>();
    const yearRows: unknown[][] = [];
    const groupRows: unknown[][] = [];
    const subgroupRows: unknown[][] = [];

    for (const yr of imported.years) {
      if (!yr.name || seenStudentNames.has(yr.name)) continue;
      const yrId = randomUUID();
      seenStudentNames.add(yr.name);
      yearRows.push([
        yrId,
        projectId,
        null,
        'YEAR',
        yr.name,
        yr.longName ?? '',
        yr.numberOfStudents || 0,
        yr.comments ?? '',
      ]);

      for (const grp of yr.groups) {
        if (!grp.name || seenStudentNames.has(grp.name)) continue;
        const grpId = randomUUID();
        seenStudentNames.add(grp.name);
        groupRows.push([
          grpId,
          projectId,
          yrId,
          'GROUP',
          grp.name,
          grp.longName ?? '',
          grp.numberOfStudents || 0,
          grp.comments ?? '',
        ]);

        for (const sub of grp.subgroups) {
          if (!sub.name || seenStudentNames.has(sub.name)) continue;
          seenStudentNames.add(sub.name);
          subgroupRows.push([
            randomUUID(),
            projectId,
            grpId,
            'SUBGROUP',
            sub.name,
            sub.longName ?? '',
            sub.numberOfStudents || 0,
            sub.comments ?? '',
          ]);
        }
      }
    }

    const studentCols = [
      'id',
      'project_id',
      'parent_id',
      'level',
      'name',
      'long_name',
      'number_of_students',
      'comments',
    ];
    await bulkInsert(client, 'student_sets', studentCols, yearRows, 'ON CONFLICT (project_id, name) DO NOTHING');
    await bulkInsert(client, 'student_sets', studentCols, groupRows, 'ON CONFLICT (project_id, name) DO NOTHING');
    await bulkInsert(client, 'student_sets', studentCols, subgroupRows, 'ON CONFLICT (project_id, name) DO NOTHING');

    // Activities
    const seenActIds = new Set<number>();
    const actRows: unknown[][] = [];
    for (const a of imported.activities) {
      if (!a.id || seenActIds.has(a.id)) continue;
      seenActIds.add(a.id);
      actRows.push([
        randomUUID(),
        projectId,
        a.id,
        a.activityGroupId || 0,
        a.subject,
        JSON.stringify(a.teachers ?? []),
        JSON.stringify(a.students ?? []),
        JSON.stringify(a.activityTags ?? []),
        a.duration || 1,
        a.totalDuration || a.duration || 1,
        a.numberOfStudents ?? null,
        a.active,
        a.comments ?? '',
      ]);
    }
    await bulkInsert(
      client,
      'activities',
      [
        'id',
        'project_id',
        'fet_activity_id',
        'activity_group_id',
        'subject_name',
        'teachers',
        'students',
        'activity_tags',
        'duration',
        'total_duration',
        'number_of_students',
        'active',
        'comments',
      ],
      actRows,
      'ON CONFLICT (project_id, fet_activity_id) DO NOTHING'
    );

    // Constraints (all Time & Space constraints losslessly)
    const allConstraints = [...imported.rawConstraints.time, ...imported.rawConstraints.space];
    await bulkInsert(
      client,
      'constraints',
      [
        'id',
        'project_id',
        'category',
        'constraint_type',
        'weight_percentage',
        'active',
        'payload',
        'comments',
      ],
      allConstraints.map((c) => [
        randomUUID(),
        projectId,
        c.category,
        c.constraintType,
        c.weightPercentage,
        c.active,
        JSON.stringify(c.payload ?? {}),
        c.comments ?? '',
      ])
    );

    await client.query('COMMIT');

    return {
      projectId,
      slug: finalSlug,
      name: projectName,
      mode: imported.mode,
      stats: imported.stats,
      constraintSummary: imported.constraintSummary,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function ingestPayloadJsonToDb(params: {
  payload: TimetablePayload;
  slug?: string;
  source?: string;
  overwriteBySlug?: boolean;
  organizationId?: string | null;
  createdBy?: string | null;
}) {
  const fetXml = buildFetXml(params.payload);
  return ingestFetXmlToDb({
    fetXml,
    slug: params.slug,
    name: params.payload.institutionName,
    source: params.source ?? 'json-api',
    overwriteBySlug: params.overwriteBySlug,
    organizationId: params.organizationId ?? null,
    createdBy: params.createdBy ?? null,
  });
}

export async function loadProjectSnapshot(projectId: string) {
  const [
    projRes,
    daysRes,
    hoursRes,
    buildingsRes,
    roomsRes,
    subjectsRes,
    tagsRes,
    teachersRes,
    studentsRes,
    activitiesRes,
    constraintsRes,
  ] = await Promise.all([
    pool.query(`SELECT * FROM projects WHERE id = $1`, [projectId]),
    pool.query(`SELECT * FROM project_days WHERE project_id = $1 ORDER BY sort_order ASC`, [projectId]),
    pool.query(`SELECT * FROM project_hours WHERE project_id = $1 ORDER BY sort_order ASC`, [projectId]),
    pool.query(`SELECT * FROM buildings WHERE project_id = $1 ORDER BY name ASC`, [projectId]),
    pool.query(`SELECT * FROM rooms WHERE project_id = $1 ORDER BY name ASC`, [projectId]),
    pool.query(`SELECT * FROM subjects WHERE project_id = $1 ORDER BY name ASC`, [projectId]),
    pool.query(`SELECT * FROM activity_tags WHERE project_id = $1 ORDER BY name ASC`, [projectId]),
    pool.query(`SELECT * FROM teachers WHERE project_id = $1 ORDER BY name ASC`, [projectId]),
    pool.query(`SELECT * FROM student_sets WHERE project_id = $1 ORDER BY level ASC, name ASC`, [projectId]),
    pool.query(`SELECT * FROM activities WHERE project_id = $1 ORDER BY fet_activity_id ASC`, [projectId]),
    pool.query(`SELECT * FROM constraints WHERE project_id = $1 ORDER BY category ASC, constraint_type ASC, created_at ASC`, [projectId]),
  ]);

  const project = projRes.rows[0];
  if (!project) return null;

  // Build 3-level tree from flat student_sets
  const byId = new Map<string, any>();
  for (const row of studentsRes.rows) {
    byId.set(row.id, {
      id: row.id,
      projectId: row.project_id,
      parentId: row.parent_id,
      level: row.level,
      name: row.name,
      longName: row.long_name,
      numberOfStudents: row.number_of_students,
      comments: row.comments,
      groups: [],
      subgroups: [],
    });
  }
  const yearsTree: any[] = [];
  for (const node of byId.values()) {
    if (node.level === 'YEAR') {
      yearsTree.push(node);
    } else if (node.level === 'GROUP' && node.parentId && byId.has(node.parentId)) {
      byId.get(node.parentId).groups.push(node);
    } else if (node.level === 'SUBGROUP' && node.parentId && byId.has(node.parentId)) {
      byId.get(node.parentId).subgroups.push(node);
    }
  }

  return {
    project: {
      id: project.id,
      slug: project.slug,
      name: project.name,
      mode: project.mode,
      fetVersion: project.fet_version,
      comments: project.comments,
      source: project.source,
      createdAt: project.created_at,
      updatedAt: project.updated_at,
    },
    days: daysRes.rows.map((d) => ({
      id: d.id,
      projectId: d.project_id,
      sortOrder: d.sort_order,
      name: d.name,
      longName: d.long_name,
    })),
    hours: hoursRes.rows.map((h) => ({
      id: h.id,
      projectId: h.project_id,
      sortOrder: h.sort_order,
      name: h.name,
      longName: h.long_name,
    })),
    buildings: buildingsRes.rows.map((row) => mapNamedCodeRow(row)),
    rooms: roomsRes.rows.map((row) => mapRoomRow(row)),
    subjects: subjectsRes.rows.map((row) => mapNamedCodeRow(row)),
    activityTags: tagsRes.rows.map((row) => mapActivityTagRow(row)),
    teachers: teachersRes.rows.map((row) => mapTeacherRow(row)),
    studentSets: studentsRes.rows.map((row) => mapStudentRow(row)),
    studentTree: yearsTree,
    activities: activitiesRes.rows.map((row) => mapActivityRow(row)),
    constraints: constraintsRes.rows.map((c) => mapConstraintRow(c, true)),
  };
}

export function mapNamedCodeRow(row: any, includeProjectId = true) {
  return {
    id: row.id,
    ...(includeProjectId ? { projectId: row.project_id } : {}),
    name: row.name,
    longName: row.long_name,
    code: row.code,
    comments: row.comments,
  };
}

export function mapRoomRow(r: any, includeProjectId = true) {
  return {
    id: r.id,
    ...(includeProjectId ? { projectId: r.project_id } : {}),
    buildingId: r.building_id,
    buildingName: r.building_name,
    name: r.name,
    longName: r.long_name,
    code: r.code,
    capacity: r.capacity,
    virtual: r.is_virtual,
    setsOfRealRooms: r.sets_of_real_rooms,
    comments: r.comments,
  };
}

export function mapActivityTagRow(t: any, includeProjectId = true) {
  return {
    id: t.id,
    ...(includeProjectId ? { projectId: t.project_id } : {}),
    name: t.name,
    longName: t.long_name,
    printable: t.printable,
    comments: t.comments,
  };
}

export function mapTeacherRow(t: any, includeProjectId = true) {
  return {
    id: t.id,
    ...(includeProjectId ? { projectId: t.project_id } : {}),
    name: t.name,
    longName: t.long_name,
    code: t.code,
    targetNumberOfHours: t.target_number_of_hours,
    qualifiedSubjects: t.qualified_subjects,
    comments: t.comments,
  };
}

export function mapStudentRow(s: any, includeProjectId = true) {
  return {
    id: s.id,
    ...(includeProjectId ? { projectId: s.project_id } : {}),
    parentId: s.parent_id,
    level: s.level,
    name: s.name,
    longName: s.long_name,
    numberOfStudents: s.number_of_students,
    comments: s.comments,
  };
}

export function mapActivityRow(a: any, includeProjectId = true) {
  return {
    id: a.id,
    ...(includeProjectId ? { projectId: a.project_id } : {}),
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
  };
}

export function mapConstraintRow(c: any, includeCreatedAt = true) {
  const base = {
    id: c.id,
    projectId: c.project_id,
    category: c.category as 'TIME' | 'SPACE',
    constraintType: c.constraint_type,
    weightPercentage: Number(c.weight_percentage),
    active: c.active,
    payload: c.payload,
    comments: c.comments,
  };
  return includeCreatedAt ? { ...base, createdAt: c.created_at } : base;
}

export type ProjectSnapshot = NonNullable<Awaited<ReturnType<typeof loadProjectSnapshot>>>;

export interface ExtraFetConstraint {
  category: 'TIME' | 'SPACE';
  constraintType: string;
  payload: Record<string, unknown>;
  weightPercentage?: number;
  active?: boolean;
  comments?: string;
}

export async function compileProjectToFetXml(
  projectId: string,
  options: {
    autoAssignAnyRoomIfUnconstrained?: boolean;
    extraConstraints?: ExtraFetConstraint[];
  } = {}
): Promise<string | null> {
  const snap = await loadProjectSnapshot(projectId);
  if (!snap) return null;
  return buildProjectFetXml(snap, options);
}

export function buildProjectFetXml(
  snap: NonNullable<Awaited<ReturnType<typeof loadProjectSnapshot>>>,
  options: { autoAssignAnyRoomIfUnconstrained?: boolean; extraConstraints?: ExtraFetConstraint[] } = {}
): string {
  const timeList: Record<string, unknown[]> = {};
  const spaceList: Record<string, unknown[]> = {};

  let hasCompulsoryTime = false;
  let hasCompulsorySpace = false;

  const allConstraints = [
    ...snap.constraints,
    ...(options.extraConstraints ?? []).map((c) => ({
      category: c.category,
      constraintType: c.constraintType,
      weightPercentage: c.weightPercentage ?? 100,
      payload: c.payload,
      active: c.active ?? true,
      comments: c.comments ?? '',
    })),
  ];

  for (const c of allConstraints) {
    const entry = {
      Weight_Percentage: c.weightPercentage,
      ...(c.payload && typeof c.payload === 'object' ? c.payload : {}),
      Active: c.active,
      Comments: c.comments ?? '',
    };
    if (c.category === 'TIME') {
      if (c.constraintType === 'ConstraintBasicCompulsoryTime') hasCompulsoryTime = true;
      (timeList[c.constraintType] ??= []).push(entry);
    } else {
      if (c.constraintType === 'ConstraintBasicCompulsorySpace') hasCompulsorySpace = true;
      (spaceList[c.constraintType] ??= []).push(entry);
    }
  }

  const hasActiveSpaceConstraints = snap.constraints.some(
    (constraint) =>
      constraint.category === 'SPACE' &&
      constraint.active &&
      constraint.constraintType !== 'ConstraintBasicCompulsorySpace'
  );
  if (
    options.autoAssignAnyRoomIfUnconstrained &&
    !hasActiveSpaceConstraints &&
    snap.rooms.length > 0
  ) {
    spaceList.ConstraintActivityPreferredRooms = snap.activities.map((activity) => ({
      Weight_Percentage: 100,
      Activity_Id: activity.fetActivityId,
      Number_of_Preferred_Rooms: snap.rooms.length,
      Preferred_Room: snap.rooms.map((room) => room.name),
      Active: true,
      Comments: 'Automatically allow any room when no active space constraints exist',
    }));
  }

  if (!hasCompulsoryTime) {
    timeList.ConstraintBasicCompulsoryTime = [{ Weight_Percentage: 100, Active: true }];
  }
  if (!hasCompulsorySpace) {
    spaceList.ConstraintBasicCompulsorySpace = [{ Weight_Percentage: 100, Active: true }];
  }

  const fetObject = {
    '?xml': { '@_version': '1.0', '@_encoding': 'UTF-8' },
    fet: {
      '@_version': snap.project.fetVersion || '7.14.0',
      Mode: snap.project.mode || 'Official',
      Institution_Name: snap.project.name,
      Comments: snap.project.comments ?? '',
      Days_List: {
        Number_of_Days: snap.days.length,
        Day: snap.days.map((d) => ({
          Name: d.name,
          ...(d.longName ? { Long_Name: d.longName } : {}),
        })),
      },
      Hours_List: {
        Number_of_Hours: snap.hours.length,
        Hour: snap.hours.map((h) => ({
          Name: h.name,
          ...(h.longName ? { Long_Name: h.longName } : {}),
        })),
      },
      Subjects_List: {
        Subject: snap.subjects.map((s) => ({
          Name: s.name,
          ...(s.longName ? { Long_Name: s.longName } : {}),
          ...(s.code ? { Code: s.code } : {}),
          Comments: s.comments ?? '',
        })),
      },
      Activity_Tags_List:
        snap.activityTags.length > 0
          ? {
              Activity_Tag: snap.activityTags.map((t) => ({
                Name: t.name,
                ...(t.longName ? { Long_Name: t.longName } : {}),
                Printable: t.printable,
                Comments: t.comments ?? '',
              })),
            }
          : '',
      Teachers_List: {
        Teacher: snap.teachers.map((t) => ({
          Name: t.name,
          ...(t.longName ? { Long_Name: t.longName } : {}),
          ...(t.code ? { Code: t.code } : {}),
          Target_Number_of_Hours: t.targetNumberOfHours,
          Qualified_Subjects:
            Array.isArray(t.qualifiedSubjects) && t.qualifiedSubjects.length > 0
              ? { Qualified_Subject: t.qualifiedSubjects }
              : '',
          Comments: t.comments ?? '',
        })),
      },
      Students_List: {
        Year: snap.studentTree.map((yr: any) => ({
          Name: yr.name,
          ...(yr.longName ? { Long_Name: yr.longName } : {}),
          Number_of_Students: yr.numberOfStudents,
          Comments: yr.comments ?? '',
          ...(yr.groups.length > 0
            ? {
                Group: yr.groups.map((grp: any) => ({
                  Name: grp.name,
                  ...(grp.longName ? { Long_Name: grp.longName } : {}),
                  Number_of_Students: grp.numberOfStudents,
                  Comments: grp.comments ?? '',
                  ...(grp.subgroups.length > 0
                    ? {
                        Subgroup: grp.subgroups.map((sub: any) => ({
                          Name: sub.name,
                          ...(sub.longName ? { Long_Name: sub.longName } : {}),
                          Number_of_Students: sub.numberOfStudents,
                          Comments: sub.comments ?? '',
                        })),
                      }
                    : {}),
                })),
              }
            : {}),
        })),
      },
      Activities_List: {
        Activity: snap.activities.map((a) => ({
          Teacher:
            Array.isArray(a.teachers) && a.teachers.length === 1 ? a.teachers[0] : a.teachers,
          Subject: a.subject,
          ...(Array.isArray(a.activityTags) && a.activityTags.length > 0
            ? {
                Activity_Tag:
                  a.activityTags.length === 1 ? a.activityTags[0] : a.activityTags,
              }
            : {}),
          Students:
            Array.isArray(a.students) && a.students.length === 1 ? a.students[0] : a.students,
          Duration: a.duration,
          Total_Duration: a.totalDuration,
          Id: a.fetActivityId,
          Activity_Group_Id: a.activityGroupId,
          ...(a.numberOfStudents !== null && a.numberOfStudents !== undefined
            ? { Number_of_Students: a.numberOfStudents }
            : {}),
          Active: a.active,
          Comments: a.comments ?? '',
        })),
      },
      Buildings_List:
        snap.buildings.length > 0
          ? {
              Building: snap.buildings.map((b) => ({
                Name: b.name,
                ...(b.longName ? { Long_Name: b.longName } : {}),
                ...(b.code ? { Code: b.code } : {}),
                Comments: b.comments ?? '',
              })),
            }
          : '',
      Rooms_List: {
        Room: snap.rooms.map((r) => ({
          Name: r.name,
          ...(r.longName ? { Long_Name: r.longName } : {}),
          ...(r.code ? { Code: r.code } : {}),
          Building: r.buildingName ?? '',
          Capacity: r.capacity,
          Virtual: r.virtual,
          ...(r.virtual && Array.isArray(r.setsOfRealRooms) && r.setsOfRealRooms.length > 0
            ? {
                Number_of_Sets_of_Real_Rooms: r.setsOfRealRooms.length,
                Set_of_Real_Rooms: r.setsOfRealRooms.map((set: string[]) => ({
                  Number_of_Real_Rooms: set.length,
                  Real_Room: set,
                })),
              }
            : {}),
          Comments: r.comments ?? '',
        })),
      },
      Time_Constraints_List: timeList,
      Space_Constraints_List: spaceList,
    },
  };

  const xml = xmlBuilder.build(fetObject);
  assertFetReferences(parseFetInputXml(xml));
  return xml;
}

export async function getProjectDiagnostics(projectId: string) {
  const snap = await loadProjectSnapshot(projectId);
  if (!snap) return null;
  return runProjectDiagnostics(snap);
}

export async function getProjectStatistics(projectId: string) {
  const snap = await loadProjectSnapshot(projectId);
  if (!snap) return null;

  const diagnostics = runProjectDiagnostics(snap);
  const activeActivities = snap.activities.filter((a) => a.active);
  const subjectHours = new Map<string, { hours: number; activities: number }>();

  for (const s of snap.subjects) {
    subjectHours.set(s.name, { hours: 0, activities: 0 });
  }
  for (const act of activeActivities) {
    const sh = subjectHours.get(act.subject) ?? { hours: 0, activities: 0 };
    sh.hours += act.duration;
    sh.activities += 1;
    subjectHours.set(act.subject, sh);
  }

  const subjectStats = Array.from(subjectHours.entries()).map(([name, s]) => ({
    name,
    totalHours: s.hours,
    activitiesCount: s.activities,
  }));

  const realRooms = snap.rooms.filter((r) => !r.virtual);
  const virtualRooms = snap.rooms.filter((r) => r.virtual);

  return {
    projectId: snap.project.id,
    slug: snap.project.slug,
    name: snap.project.name,
    weeklySlotCapacity: diagnostics.weeklySlotCapacity,
    effectiveGlobalSlots: diagnostics.summary.effectiveGlobalSlots,
    computedInMs: diagnostics.computedInMs,
    totals: {
      days: snap.days.length,
      hours: snap.hours.length,
      buildings: snap.buildings.length,
      realRooms: realRooms.length,
      virtualRooms: virtualRooms.length,
      teachers: snap.teachers.length,
      subjects: snap.subjects.length,
      activityTags: snap.activityTags.length,
      studentSets: snap.studentSets.length,
      activities: snap.activities.length,
      activeActivities: activeActivities.length,
      totalTeachingHours: diagnostics.summary.totalTeachingHours,
      totalRoomSlotCapacity: diagnostics.summary.totalRoomSlotCapacity,
      roomPoolUtilizationPercent: diagnostics.summary.roomPoolUtilizationPercent,
      timeConstraints: snap.constraints.filter((c) => c.category === 'TIME').length,
      spaceConstraints: snap.constraints.filter((c) => c.category === 'SPACE').length,
    },
    teachers: diagnostics.teachers,
    students: diagnostics.students,
    subjects: subjectStats,
    qualificationAudit: diagnostics.qualificationAudit,
    feasibilityWarnings: diagnostics.feasibilityWarnings,
    errors: diagnostics.errors,
    warnings: diagnostics.warnings,
  };
}

function escapeCsvCell(val: unknown): string {
  const str = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return lines.join('\n') + '\n';
}

export async function exportProjectCsv(projectId: string, entity: string): Promise<string | null> {
  const snap = await loadProjectSnapshot(projectId);
  if (!snap) return null;

  switch (entity) {
    case 'buildings':
      return toCsv(
        ['Name', 'Long_Name', 'Code', 'Comments'],
        snap.buildings.map((b) => [b.name, b.longName, b.code, b.comments])
      );
    case 'teachers':
      return toCsv(
        ['Name', 'Code', 'Target_Number_of_Hours', 'Qualified_Subjects', 'Comments'],
        snap.teachers.map((t) => [
          t.name,
          t.code,
          t.targetNumberOfHours,
          Array.isArray(t.qualifiedSubjects) ? t.qualifiedSubjects.join('+') : '',
          t.comments,
        ])
      );
    case 'subjects':
      return toCsv(
        ['Name', 'Long_Name', 'Code', 'Comments'],
        snap.subjects.map((s) => [s.name, s.longName, s.code, s.comments])
      );
    case 'activity-tags':
      return toCsv(
        ['Name', 'Long_Name', 'Printable', 'Comments'],
        snap.activityTags.map((t) => [t.name, t.longName, t.printable, t.comments])
      );
    case 'rooms':
      return toCsv(
        ['Name', 'Building', 'Capacity', 'Virtual', 'Sets_of_Real_Rooms', 'Comments'],
        snap.rooms.map((r) => [
          r.name,
          r.buildingName,
          r.capacity,
          r.virtual,
          JSON.stringify(r.setsOfRealRooms),
          r.comments,
        ])
      );
    case 'students': {
      const nameById = new Map(snap.studentSets.map((s) => [s.id, s.name]));
      return toCsv(
        ['Level', 'Name', 'Parent', 'Number_of_Students', 'Comments'],
        snap.studentSets.map((s) => [
          s.level,
          s.name,
          s.parentId ? nameById.get(s.parentId) ?? '' : '',
          s.numberOfStudents,
          s.comments,
        ])
      );
    }
    case 'activities':
      return toCsv(
        ['Id', 'Activity_Group_Id', 'Teachers', 'Subject', 'Activity_Tags', 'Students', 'Duration', 'Total_Duration', 'Active', 'Comments'],
        snap.activities.map((a) => [
          a.fetActivityId,
          a.activityGroupId,
          (a.teachers as string[]).join('+'),
          a.subject,
          (a.activityTags as string[]).join('+'),
          (a.students as string[]).join('+'),
          a.duration,
          a.totalDuration,
          a.active,
          a.comments,
        ])
      );
    case 'timetable': {
      const { rows } = await pool.query(
        `SELECT a.*
         FROM timetable_allocations a
         JOIN timetable_jobs j ON j.id = a.job_id
         WHERE a.project_id = $1 AND j.status = 'DONE'
         AND j.id = (
           SELECT id FROM timetable_jobs
           WHERE project_id = $1 AND status = 'DONE'
           ORDER BY is_active DESC, promoted_at DESC NULLS LAST, updated_at DESC LIMIT 1
         )
         ORDER BY a.day_name, a.hour_name, a.fet_activity_id`,
        [projectId]
      );
      return toCsv(
        ['Activity_Id', 'Day', 'Hour', 'Room', 'Building', 'Subject', 'Teachers', 'Students', 'Activity_Tags', 'Duration'],
        rows.map((r) => [
          r.fet_activity_id,
          r.day_name,
          r.hour_name,
          r.room_name ?? '',
          r.building_name ?? '',
          r.subject_name,
          (r.teachers as string[]).join('+'),
          (r.students as string[]).join('+'),
          (r.activity_tags as string[]).join('+'),
          r.duration,
        ])
      );
    }
    default:
      return null;
  }
}

export function parseCsvLines(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"' && csvText[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csvText[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

async function ensureMissingNamedEntities(
  client: import('pg').PoolClient,
  table: 'buildings' | 'subjects',
  projectId: string,
  names: string[]
): Promise<Map<string, string>> {
  const existing = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM ${table} WHERE project_id = $1`,
    [projectId]
  );
  const idByName = new Map(existing.rows.map((row) => [row.name, row.id]));
  const missing = new Map<string, string>();

  for (const rawName of names) {
    const trimmed = rawName.trim();
    if (trimmed && !idByName.has(trimmed) && !missing.has(trimmed)) {
      const id = randomUUID();
      missing.set(trimmed, id);
      idByName.set(trimmed, id);
    }
  }
  if (missing.size > 0) {
    await bulkInsert(
      client,
      table,
      ['id', 'project_id', 'name', 'long_name', 'code', 'comments'],
      Array.from(missing.entries()).map(([name, id]) => [id, projectId, name, '', '', '']),
      'ON CONFLICT (project_id, name) DO NOTHING'
    );
  }
  return idByName;
}

export async function importCsvIntoProject(projectId: string, entity: string, csvText: string) {
  const rows = parseCsvLines(csvText);
  if (rows.length < 2) {
    throw new Error('CSV must include a header row and at least one data row');
  }
  const dataRows = rows.slice(1);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    let inserted = 0;

    if (entity === 'buildings') {
      const toInsert = dataRows
        .filter((r) => r[0])
        .map((r) => [randomUUID(), projectId, r[0], r[1] || '', r[2] || '', r[3] || '']);
      await bulkInsert(
        client,
        'buildings',
        ['id', 'project_id', 'name', 'long_name', 'code', 'comments'],
        toInsert,
        'ON CONFLICT (project_id, name) DO NOTHING'
      );
      inserted = toInsert.length;
    } else if (entity === 'subjects') {
      const toInsert = dataRows
        .filter((r) => r[0])
        .map((r) => [randomUUID(), projectId, r[0], r[1] || '', r[2] || '', r[3] || '']);
      await bulkInsert(
        client,
        'subjects',
        ['id', 'project_id', 'name', 'long_name', 'code', 'comments'],
        toInsert,
        'ON CONFLICT (project_id, name) DO NOTHING'
      );
      inserted = toInsert.length;
    } else if (entity === 'activity-tags') {
      const toInsert = dataRows
        .filter((r) => r[0])
        .map((r) => [
          randomUUID(),
          projectId,
          r[0],
          r[1] || '',
          (r[2] || 'true').toLowerCase() !== 'false',
          r[3] || '',
        ]);
      await bulkInsert(
        client,
        'activity_tags',
        ['id', 'project_id', 'name', 'long_name', 'printable', 'comments'],
        toInsert,
        'ON CONFLICT (project_id, name) DO NOTHING'
      );
      inserted = toInsert.length;
    } else if (entity === 'teachers') {
      const toInsert = dataRows
        .filter((r) => r[0])
        .map((r) => [
          randomUUID(),
          projectId,
          r[0],
          '',
          r[1] || '',
          Number(r[2]) || 0,
          JSON.stringify(r[3] ? r[3].split('+').map((s) => s.trim()).filter(Boolean) : []),
          r[4] || '',
        ]);
      await bulkInsert(
        client,
        'teachers',
        [
          'id',
          'project_id',
          'name',
          'long_name',
          'code',
          'target_number_of_hours',
          'qualified_subjects',
          'comments',
        ],
        toInsert,
        'ON CONFLICT (project_id, name) DO NOTHING'
      );
      inserted = toInsert.length;
    } else if (entity === 'rooms') {
      const buildingIdByName = await ensureMissingNamedEntities(
        client,
        'buildings',
        projectId,
        dataRows.map((r) => r[1] || '')
      );

      const headerHasRealRooms = rows[0]?.some((h) => h.toLowerCase() === 'sets_of_real_rooms');
      const toInsert = dataRows
        .filter((r) => r[0])
        .map((r) => {
          const buildingName = (r[1] || '').trim();
          const buildingId = buildingName ? buildingIdByName.get(buildingName) ?? null : null;
          let setsOfRealRooms = '[]';
          let comments = r[4] || '';
          if (headerHasRealRooms || (r[4] && r[4].trim().startsWith('['))) {
            try {
              const parsed = JSON.parse(r[4] || '[]');
              if (Array.isArray(parsed)) setsOfRealRooms = JSON.stringify(parsed);
            } catch {
              setsOfRealRooms = '[]';
            }
            comments = r[5] || '';
          }
          return [
            randomUUID(),
            projectId,
            buildingId,
            buildingName,
            r[0],
            '',
            '',
            Number(r[2]) || 30,
            (r[3] || 'false').toLowerCase() === 'true',
            setsOfRealRooms,
            comments,
          ];
        });
      await bulkInsert(
        client,
        'rooms',
        [
          'id',
          'project_id',
          'building_id',
          'building_name',
          'name',
          'long_name',
          'code',
          'capacity',
          'is_virtual',
          'sets_of_real_rooms',
          'comments',
        ],
        toInsert,
        'ON CONFLICT (project_id, name) DO NOTHING'
      );
      inserted = toInsert.length;
    } else if (entity === 'students') {
      const existingStudents = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM student_sets WHERE project_id = $1`,
        [projectId]
      );
      const studentIdByName = new Map(existingStudents.rows.map((s) => [s.name, s.id]));

      const isHierarchyCsv =
        rows[0]?.[0]?.toLowerCase() === 'level' ||
        dataRows.some((r) => ['YEAR', 'GROUP', 'SUBGROUP'].includes((r[0] || '').toUpperCase()));

      if (!isHierarchyCsv) {
        const toInsert = dataRows
          .filter((r) => r[0])
          .map((r) => [
            randomUUID(),
            projectId,
            null,
            'YEAR',
            r[0],
            '',
            Number(r[1]) || 0,
            r[2] || '',
          ]);
        await bulkInsert(
          client,
          'student_sets',
          ['id', 'project_id', 'parent_id', 'level', 'name', 'long_name', 'number_of_students', 'comments'],
          toInsert,
          'ON CONFLICT (project_id, name) DO NOTHING'
        );
        inserted = toInsert.length;
      } else {
        const hasParentCol =
          rows[0]?.some((h) => h.toLowerCase() === 'parent') ||
          dataRows.some((r) => r.length >= 5);

        const normalized = dataRows
          .filter((r) => r[1])
          .map((r) => {
            const level = (r[0] || 'YEAR').toUpperCase();
            const name = r[1];
            const parentName = hasParentCol ? (r[2] || '').trim() : '';
            const count = hasParentCol ? Number(r[3]) || 0 : Number(r[2]) || 0;
            const comments = hasParentCol ? r[4] || '' : r[3] || '';
            return { level, name, parentName, count, comments };
          });

        for (const targetLevel of ['YEAR', 'GROUP', 'SUBGROUP'] as const) {
          const batch = normalized.filter((item) => item.level === targetLevel);
          if (batch.length === 0) continue;
          const rowsToInsert = batch.map((item) => {
            const id = studentIdByName.get(item.name) ?? randomUUID();
            studentIdByName.set(item.name, id);
            const parentId = item.parentName ? studentIdByName.get(item.parentName) ?? null : null;
            return [
              id,
              projectId,
              parentId,
              item.level,
              item.name,
              '',
              item.count,
              item.comments,
            ];
          });
          await bulkInsert(
            client,
            'student_sets',
            ['id', 'project_id', 'parent_id', 'level', 'name', 'long_name', 'number_of_students', 'comments'],
            rowsToInsert,
            'ON CONFLICT (project_id, name) DO NOTHING'
          );
          inserted += rowsToInsert.length;
        }
      }
    } else if (entity === 'activities') {
      const subjectIdByName = await ensureMissingNamedEntities(
        client,
        'subjects',
        projectId,
        dataRows.map((r) => r[3] || '')
      );
      const maxRes = await client.query<{ max_id: number }>(
        `SELECT COALESCE(MAX(fet_activity_id), 0)::int AS max_id FROM activities WHERE project_id = $1`,
        [projectId]
      );
      let nextFetId = (maxRes.rows[0]?.max_id ?? 0) + 1;

      const toInsert: unknown[][] = [];
      for (const r of dataRows) {
        const subjectName = (r[3] || '').trim();
        if (!subjectName) continue;
        const subjectId = subjectIdByName.get(subjectName) ?? null;
        const teachers = r[2] ? r[2].split('+').map((s) => s.trim()).filter(Boolean) : [];
        const activityTags = r[4] ? r[4].split('+').map((s) => s.trim()).filter(Boolean) : [];
        const students = r[5] ? r[5].split('+').map((s) => s.trim()).filter(Boolean) : [];
        const rawDuration = (r[6] || '1').trim();
        const splitDurations = rawDuration.includes('+')
          ? rawDuration.split('+').map((d) => Math.max(1, Number(d.trim()) || 1))
          : [Math.max(1, Number(rawDuration) || 1)];
        const totalDuration =
          Number(r[7]) || splitDurations.reduce((acc, val) => acc + val, 0);
        const active = (r[8] || 'true').toLowerCase() !== 'false';
        const comments = r[9] || '';

        const explicitId = Number(r[0]);
        const baseGroupId =
          Number(r[1]) || (Number.isInteger(explicitId) && explicitId > 0 ? explicitId : nextFetId);

        for (let idx = 0; idx < splitDurations.length; idx += 1) {
          const fetId =
            idx === 0 && Number.isInteger(explicitId) && explicitId > 0
              ? explicitId
              : nextFetId++;
          if (fetId >= nextFetId) nextFetId = fetId + 1;

          toInsert.push([
            randomUUID(),
            projectId,
            fetId,
            baseGroupId,
            subjectId,
            subjectName,
            splitDurations[idx],
            totalDuration,
            active,
            null,
            comments,
            JSON.stringify(teachers),
            JSON.stringify(students),
            JSON.stringify(activityTags),
          ]);
        }
      }

      await bulkInsert(
        client,
        'activities',
        [
          'id',
          'project_id',
          'fet_activity_id',
          'activity_group_id',
          'subject_id',
          'subject_name',
          'duration',
          'total_duration',
          'active',
          'number_of_students',
          'comments',
          'teachers',
          'students',
          'activity_tags',
        ],
        toInsert,
        'ON CONFLICT (project_id, fet_activity_id) DO NOTHING'
      );
      inserted = toInsert.length;
    } else {
      throw new Error(`Unsupported CSV import entity "${entity}"`);
    }

    await client.query('COMMIT');
    return { entity, rowsProcessed: inserted };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function persistSolvedAllocations(
  jobId: string,
  projectId: string | null | undefined,
  schedule: ScheduledSlot[]
) {
  if (schedule.length === 0) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM timetable_allocations WHERE job_id = $1`, [jobId]);
    await bulkInsert(
      client,
      'timetable_allocations',
      [
        'id',
        'job_id',
        'project_id',
        'fet_activity_id',
        'day_name',
        'hour_name',
        'room_name',
        'real_rooms',
        'building_name',
        'subject_name',
        'teachers',
        'students',
        'activity_tags',
        'duration',
      ],
      schedule.map((slot) => [
        randomUUID(),
        jobId,
        projectId ?? null,
        slot.activityId,
        slot.day,
        slot.hour,
        slot.room ?? null,
        JSON.stringify(slot.realRooms ?? []),
        slot.building ?? null,
        slot.subject ?? '',
        JSON.stringify(slot.teachers ?? []),
        JSON.stringify(slot.students ?? []),
        JSON.stringify(slot.activityTags ?? []),
        slot.duration ?? 1,
      ]),
      'ON CONFLICT (job_id, fet_activity_id) DO NOTHING'
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export interface ProjectRevision {
  id: string;
  projectId: string;
  revisionNumber: number;
  reason: string;
  createdBy: string | null;
  createdAt: Date;
}

export interface ProjectRevisionOpts {
  reason?: string;
  createdBy?: string | null;
}

export async function createProjectRevision(
  projectId: string,
  snapshot: ProjectSnapshot,
  opts: ProjectRevisionOpts = {}
): Promise<{ id: string; revisionNumber: number } | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: maxRows } = await client.query<{ max_rev: number }>(
      `SELECT COALESCE(MAX(revision_number), 0)::int AS max_rev FROM project_revisions WHERE project_id = $1`,
      [projectId]
    );
    const revisionNumber = (maxRows[0]?.max_rev ?? 0) + 1;
    const id = randomUUID();
    const insertRes = await client.query<{ id: string; revision_number: number }>(
      `INSERT INTO project_revisions (id, project_id, revision_number, snapshot, reason, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       RETURNING id, revision_number`,
      [id, projectId, revisionNumber, JSON.stringify(snapshot), opts.reason ?? 'manual', opts.createdBy ?? null]
    );
    await client.query('COMMIT');
    return { id: insertRes.rows[0].id, revisionNumber: insertRes.rows[0].revision_number };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function captureProjectRevision(
  projectId: string,
  opts: { reason: string; createdBy?: string | null }
): Promise<{ id: string; revisionNumber: number } | null> {
  const snap = await loadProjectSnapshot(projectId);
  if (!snap) return null;
  return createProjectRevision(projectId, snap, { reason: opts.reason, createdBy: opts.createdBy ?? null });
}

export async function listProjectRevisions(projectId: string): Promise<ProjectRevision[]> {
  const { rows } = await pool.query<ProjectRevisionRow>(
    `SELECT id, project_id, revision_number, reason, created_by, created_at
     FROM project_revisions
     WHERE project_id = $1
     ORDER BY revision_number DESC, created_at DESC`,
    [projectId]
  );
  return rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    revisionNumber: r.revision_number,
    reason: r.reason,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }));
}

export async function getProjectRevision(revisionId: string): Promise<{
  id: string;
  projectId: string;
  revisionNumber: number;
  reason: string;
  createdBy: string | null;
  createdAt: Date;
  snapshot: ProjectSnapshot;
} | null> {
  const { rows } = await pool.query<{ snapshot: ProjectSnapshot } & ProjectRevisionRow>(
    `SELECT id, project_id, revision_number, reason, created_by, created_at, snapshot
     FROM project_revisions WHERE id = $1`,
    [revisionId]
  );
  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    id: r.id,
    projectId: r.project_id,
    revisionNumber: r.revision_number,
    reason: r.reason,
    createdBy: r.created_by,
    createdAt: r.created_at,
    snapshot: r.snapshot,
  };
}

export async function restoreProjectRevision(
  projectId: string,
  revisionId: string,
  restoredBy: string | null
): Promise<{
  revisionId: string;
  revisionNumber: number;
  replacedEntities: string[];
} | null> {
  const revision = await getProjectRevision(revisionId);
  if (!revision || revision.projectId !== projectId) return null;

  const snap: ProjectSnapshot = revision.snapshot;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`DELETE FROM constraints WHERE project_id = $1`, [projectId]);
    await client.query(`DELETE FROM activities WHERE project_id = $1`, [projectId]);
    await client.query(`DELETE FROM student_sets WHERE project_id = $1`, [projectId]);
    await client.query(`DELETE FROM teachers WHERE project_id = $1`, [projectId]);
    await client.query(`DELETE FROM activity_tags WHERE project_id = $1`, [projectId]);
    await client.query(`DELETE FROM subjects WHERE project_id = $1`, [projectId]);
    await client.query(`DELETE FROM rooms WHERE project_id = $1`, [projectId]);
    await client.query(`DELETE FROM buildings WHERE project_id = $1`, [projectId]);
    await client.query(`DELETE FROM project_hours WHERE project_id = $1`, [projectId]);
    await client.query(`DELETE FROM project_days WHERE project_id = $1`, [projectId]);

    await bulkInsert(
      client,
      'project_days',
      ['id', 'project_id', 'sort_order', 'name', 'long_name'],
      snap.days.map((d) => [d.id, projectId, d.sortOrder, d.name, d.longName ?? ''])
    );
    await bulkInsert(
      client,
      'project_hours',
      ['id', 'project_id', 'sort_order', 'name', 'long_name'],
      snap.hours.map((h) => [h.id, projectId, h.sortOrder, h.name, h.longName ?? ''])
    );
    await bulkInsert(
      client,
      'buildings',
      ['id', 'project_id', 'name', 'long_name', 'code', 'comments'],
      snap.buildings.map((b) => [b.id, projectId, b.name, b.longName ?? '', b.code ?? '', b.comments ?? ''])
    );
    await bulkInsert(
      client,
      'rooms',
      ['id', 'project_id', 'building_id', 'building_name', 'name', 'long_name', 'code', 'capacity', 'is_virtual', 'sets_of_real_rooms', 'comments'],
      snap.rooms.map((r) => [r.id, projectId, r.buildingId ?? null, r.buildingName ?? '', r.name, r.longName ?? '', r.code ?? '', r.capacity ?? 30, Boolean(r.virtual), JSON.stringify(r.setsOfRealRooms ?? []), r.comments ?? ''])
    );
    await bulkInsert(
      client,
      'subjects',
      ['id', 'project_id', 'name', 'long_name', 'code', 'comments'],
      snap.subjects.map((s) => [s.id, projectId, s.name, s.longName ?? '', s.code ?? '', s.comments ?? ''])
    );
    await bulkInsert(
      client,
      'activity_tags',
      ['id', 'project_id', 'name', 'long_name', 'printable', 'comments'],
      snap.activityTags.map((t) => [t.id, projectId, t.name, t.longName ?? '', Boolean(t.printable), t.comments ?? ''])
    );
    await bulkInsert(
      client,
      'teachers',
      ['id', 'project_id', 'name', 'long_name', 'code', 'target_number_of_hours', 'qualified_subjects', 'comments'],
      snap.teachers.map((t) => [t.id, projectId, t.name, t.longName ?? '', t.code ?? '', t.targetNumberOfHours ?? 0, JSON.stringify(t.qualifiedSubjects ?? []), t.comments ?? ''])
    );

    const studentCols = ['id', 'project_id', 'parent_id', 'level', 'name', 'long_name', 'number_of_students', 'comments'];
    const years = snap.studentSets.filter((s) => s.level === 'YEAR');
    const groups = snap.studentSets.filter((s) => s.level === 'GROUP');
    const subgroups = snap.studentSets.filter((s) => s.level === 'SUBGROUP');
    await bulkInsert(client, 'student_sets', studentCols, years.map((s) => [s.id, projectId, s.parentId ?? null, s.level, s.name, s.longName ?? '', s.numberOfStudents ?? 0, s.comments ?? '']));
    await bulkInsert(client, 'student_sets', studentCols, groups.map((s) => [s.id, projectId, s.parentId ?? null, s.level, s.name, s.longName ?? '', s.numberOfStudents ?? 0, s.comments ?? '']));
    await bulkInsert(client, 'student_sets', studentCols, subgroups.map((s) => [s.id, projectId, s.parentId ?? null, s.level, s.name, s.longName ?? '', s.numberOfStudents ?? 0, s.comments ?? '']));

    await bulkInsert(
      client,
      'activities',
      ['id', 'project_id', 'fet_activity_id', 'activity_group_id', 'subject_name', 'teachers', 'students', 'activity_tags', 'duration', 'total_duration', 'number_of_students', 'active', 'comments'],
      snap.activities.map((a) => [a.id, projectId, a.fetActivityId, a.activityGroupId ?? 0, a.subject, JSON.stringify(a.teachers ?? []), JSON.stringify(a.students ?? []), JSON.stringify(a.activityTags ?? []), a.duration ?? 1, a.totalDuration ?? a.duration ?? 1, a.numberOfStudents ?? null, Boolean(a.active ?? true), a.comments ?? ''])
    );
    await bulkInsert(
      client,
      'constraints',
      ['id', 'project_id', 'category', 'constraint_type', 'weight_percentage', 'active', 'payload', 'comments', 'created_at'],
      snap.constraints.map((c) => [c.id, projectId, c.category, c.constraintType, c.weightPercentage ?? 100, c.active ?? true, JSON.stringify(c.payload ?? {}), c.comments ?? '', (c as { createdAt?: Date }).createdAt ?? new Date()])
    );

    await client.query(`UPDATE projects SET updated_at = NOW() WHERE id = $1`, [projectId]);

    await client.query('COMMIT');
    return {
      revisionId: revision.id,
      revisionNumber: revision.revisionNumber,
      replacedEntities: ['days', 'hours', 'buildings', 'rooms', 'subjects', 'activityTags', 'teachers', 'studentSets', 'activities', 'constraints'],
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export interface CloneProjectParams {
  sourceProjectId: string;
  name: string;
  slug: string;
  organizationId: string | null;
  carryOverBuildings: boolean;
  carryOverRooms: boolean;
  carryOverTeachers: boolean;
  carryOverBaseRules: boolean;
}

export async function cloneProject(params: CloneProjectParams): Promise<{
  project: { id: string; slug: string; name: string; mode: string; fetVersion: string; comments: string; source: string; organizationId: string | null };
  copied: { buildings: number; rooms: number; teachers: number; constraints: number };
}> {
  const source = await resolveProject(params.sourceProjectId);
  if (!source) throw new Error('Source project not found');

  const newProjectId = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO projects (id, slug, name, mode, fet_version, comments, source, organization_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
       RETURNING id`,
      [newProjectId, params.slug, params.name, source.mode, source.fet_version, '', 'clone', params.organizationId]
    );

    let buildingsCount = 0;
    let roomsCount = 0;
    let teachersCount = 0;
    let constraintsCount = 0;

    const buildingIdByOldId = new Map<string, string>();

    if (params.carryOverBuildings) {
      const { rows: buildings } = await client.query<{ id: string; name: string; long_name: string; code: string; comments: string }>(
        `SELECT id, name, long_name, code, comments FROM buildings WHERE project_id = $1 ORDER BY name`,
        [params.sourceProjectId]
      );
      const rows: unknown[][] = [];
      for (const b of buildings) {
        const newId = randomUUID();
        buildingIdByOldId.set(b.id, newId);
        rows.push([newId, newProjectId, b.name, b.long_name, b.code, b.comments]);
        buildingsCount += 1;
      }
      if (rows.length > 0) {
        await bulkInsert(client, 'buildings', ['id', 'project_id', 'name', 'long_name', 'code', 'comments'], rows);
      }
    }

    if (params.carryOverRooms) {
      const { rows: rooms } = await client.query<{ id: string; building_id: string | null; building_name: string; name: string; long_name: string; code: string; capacity: number; is_virtual: boolean; sets_of_real_rooms: unknown; comments: string }>(
        `SELECT id, building_id, building_name, name, long_name, code, capacity, is_virtual, sets_of_real_rooms, comments FROM rooms WHERE project_id = $1 ORDER BY name`,
        [params.sourceProjectId]
      );
      const rows: unknown[][] = [];
      for (const r of rooms) {
        const newId = randomUUID();
        rows.push([newId, newProjectId, r.building_id ? buildingIdByOldId.get(r.building_id) ?? null : null, r.building_name, r.name, r.long_name, r.code, r.capacity ?? 30, Boolean(r.is_virtual), JSON.stringify(r.sets_of_real_rooms ?? []), r.comments]);
        roomsCount += 1;
      }
      if (rows.length > 0) {
        await bulkInsert(client, 'rooms', ['id', 'project_id', 'building_id', 'building_name', 'name', 'long_name', 'code', 'capacity', 'is_virtual', 'sets_of_real_rooms', 'comments'], rows);
      }
    }

    if (params.carryOverTeachers) {
      const { rows: teachers } = await client.query<{ id: string; name: string; long_name: string; code: string; target_number_of_hours: number; qualified_subjects: unknown; comments: string }>(
        `SELECT id, name, long_name, code, target_number_of_hours, qualified_subjects, comments FROM teachers WHERE project_id = $1 ORDER BY name`,
        [params.sourceProjectId]
      );
      const rows: unknown[][] = [];
      for (const t of teachers) {
        rows.push([randomUUID(), newProjectId, t.name, t.long_name, t.code, t.target_number_of_hours ?? 0, JSON.stringify(t.qualified_subjects ?? []), t.comments]);
        teachersCount += 1;
      }
      if (rows.length > 0) {
        await bulkInsert(client, 'teachers', ['id', 'project_id', 'name', 'long_name', 'code', 'target_number_of_hours', 'qualified_subjects', 'comments'], rows);
      }
    }

    if (params.carryOverBaseRules) {
      const { rows: constraints } = await client.query<{ id: string; category: string; constraint_type: string; weight_percentage: number; active: boolean; payload: unknown; comments: string; created_at: Date }>(
        `SELECT id, category, constraint_type, weight_percentage, active, payload, comments, created_at FROM constraints WHERE project_id = $1 ORDER BY category, constraint_type, created_at`,
        [params.sourceProjectId]
      );
      const rows: unknown[][] = [];
      for (const c of constraints) {
        rows.push([randomUUID(), newProjectId, c.category, c.constraint_type, c.weight_percentage ?? 100, c.active ?? true, JSON.stringify(c.payload ?? {}), c.comments, c.created_at ?? new Date()]);
        constraintsCount += 1;
      }
      if (rows.length > 0) {
        await bulkInsert(client, 'constraints', ['id', 'project_id', 'category', 'constraint_type', 'weight_percentage', 'active', 'payload', 'comments', 'created_at'], rows);
      }
    }

    await client.query('COMMIT');
    return {
      project: { id: newProjectId, slug: params.slug, name: params.name, mode: source.mode, fetVersion: source.fet_version, comments: '', source: 'clone', organizationId: params.organizationId },
      copied: { buildings: buildingsCount, rooms: roomsCount, teachers: teachersCount, constraints: constraintsCount },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

interface ProjectRevisionRow {
  id: string;
  project_id: string;
  revision_number: number;
  reason: string;
  created_by: string | null;
  created_at: Date;
}
