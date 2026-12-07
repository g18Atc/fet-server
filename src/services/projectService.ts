import { randomUUID } from 'crypto';
import { XMLBuilder } from 'fast-xml-parser';
import { PoolClient } from 'pg';
import { pool } from '../config/db';
import { parseFetInputXml } from '../xml/fetImporter';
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
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90);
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
}) {
  const imported = parseFetInputXml(params.fetXml);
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
        r.capacity || 30,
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
}) {
  const fetXml = buildFetXml(params.payload);
  return ingestFetXmlToDb({
    fetXml,
    slug: params.slug,
    name: params.payload.institutionName,
    source: params.source ?? 'json-api',
    overwriteBySlug: params.overwriteBySlug,
    organizationId: params.organizationId ?? null,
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

export async function compileProjectToFetXml(
  projectId: string,
  options: { autoAssignAnyRoomIfUnconstrained?: boolean } = {}
): Promise<string | null> {
  const snap = await loadProjectSnapshot(projectId);
  if (!snap) return null;

  const timeList: Record<string, unknown[]> = {};
  const spaceList: Record<string, unknown[]> = {};

  let hasCompulsoryTime = false;
  let hasCompulsorySpace = false;

  for (const c of snap.constraints) {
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

  return xmlBuilder.build(fetObject);
}

export async function getProjectStatistics(projectId: string) {
  const snap = await loadProjectSnapshot(projectId);
  if (!snap) return null;

  const totalWeeklySlots = snap.days.length * snap.hours.length;
  const activeActivities = snap.activities.filter((a) => a.active);

  const teacherHours = new Map<string, { hours: number; activities: number; subjects: Set<string> }>();
  const subjectHours = new Map<string, { hours: number; activities: number }>();
  const studentHours = new Map<string, { hours: number; activities: number }>();

  for (const t of snap.teachers) {
    teacherHours.set(t.name, { hours: 0, activities: 0, subjects: new Set() });
  }
  for (const s of snap.subjects) {
    subjectHours.set(s.name, { hours: 0, activities: 0 });
  }
  for (const st of snap.studentSets) {
    studentHours.set(st.name, { hours: 0, activities: 0 });
  }

  for (const act of activeActivities) {
    const sh = subjectHours.get(act.subject) ?? { hours: 0, activities: 0 };
    sh.hours += act.duration;
    sh.activities += 1;
    subjectHours.set(act.subject, sh);

    for (const tName of act.teachers as string[]) {
      const th = teacherHours.get(tName) ?? { hours: 0, activities: 0, subjects: new Set<string>() };
      th.hours += act.duration;
      th.activities += 1;
      th.subjects.add(act.subject);
      teacherHours.set(tName, th);
    }

    for (const stName of act.students as string[]) {
      const sth = studentHours.get(stName) ?? { hours: 0, activities: 0 };
      sth.hours += act.duration;
      sth.activities += 1;
      studentHours.set(stName, sth);
    }
  }

  const feasibilityWarnings: string[] = [];
  if (snap.days.length === 0) feasibilityWarnings.push('No days defined');
  if (snap.hours.length === 0) feasibilityWarnings.push('No hours defined');
  if (snap.rooms.length === 0) feasibilityWarnings.push('No rooms defined');
  if (activeActivities.length === 0) feasibilityWarnings.push('No active activities defined');

  const qualificationAudit: { teacher: string; unqualifiedSubject: string }[] = [];
  const teacherStats = snap.teachers.map((t) => {
    const stat = teacherHours.get(t.name) ?? { hours: 0, activities: 0, subjects: new Set<string>() };
    const qualSet = new Set<string>(Array.isArray(t.qualifiedSubjects) ? t.qualifiedSubjects : []);
    if (qualSet.size > 0) {
      for (const subj of stat.subjects) {
        if (!qualSet.has(subj)) {
          qualificationAudit.push({ teacher: t.name, unqualifiedSubject: subj });
        }
      }
    }
    if (totalWeeklySlots > 0 && stat.hours > totalWeeklySlots) {
      feasibilityWarnings.push(
        `Teacher "${t.name}" assigned ${stat.hours}h > ${totalWeeklySlots} total weekly slots`
      );
    }
    return {
      name: t.name,
      assignedHours: stat.hours,
      targetNumberOfHours: t.targetNumberOfHours,
      deltaFromTarget: t.targetNumberOfHours > 0 ? stat.hours - t.targetNumberOfHours : null,
      activitiesCount: stat.activities,
    };
  });

  const studentStats = snap.studentSets.map((st) => {
    const stat = studentHours.get(st.name) ?? { hours: 0, activities: 0 };
    if (totalWeeklySlots > 0 && stat.hours > totalWeeklySlots) {
      feasibilityWarnings.push(
        `Student set "${st.name}" assigned ${stat.hours}h > ${totalWeeklySlots} total weekly slots`
      );
    }
    return {
      name: st.name,
      level: st.level,
      numberOfStudents: st.numberOfStudents,
      assignedHours: stat.hours,
      activitiesCount: stat.activities,
    };
  });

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
    weeklySlotCapacity: totalWeeklySlots,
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
      totalTeachingHours: activeActivities.reduce((sum, a) => sum + a.duration, 0),
      timeConstraints: snap.constraints.filter((c) => c.category === 'TIME').length,
      spaceConstraints: snap.constraints.filter((c) => c.category === 'SPACE').length,
    },
    teachers: teacherStats,
    students: studentStats,
    subjects: subjectStats,
    qualificationAudit,
    feasibilityWarnings,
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
    case 'students':
      return toCsv(
        ['Level', 'Name', 'Number_of_Students', 'Comments'],
        snap.studentSets.map((s) => [s.level, s.name, s.numberOfStudents, s.comments])
      );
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
           ORDER BY updated_at DESC LIMIT 1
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

    if (entity === 'subjects') {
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
      const toInsert = dataRows
        .filter((r) => r[0])
        .map((r) => [
          randomUUID(),
          projectId,
          null,
          r[1] || '',
          r[0],
          '',
          '',
          Number(r[2]) || 30,
          (r[3] || 'false').toLowerCase() === 'true',
          '[]',
          r[4] || '',
        ]);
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
