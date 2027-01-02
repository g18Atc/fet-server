const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');

const { app } = require('../dist/server');
const { pool } = require('../dist/config/db');
const { Roles } = require('../dist/middleware/auth');
const { signAccessToken } = require('../dist/services/authService');
const { validateConstraintPayload, FET_CONSTRAINT_CATALOG } = require('../dist/services/constraintCatalog');
const { exportProjectCsv, importCsvIntoProject } = require('../dist/services/projectService');

function sendJson(baseUrl, path, method = 'GET', headers = {}, body = undefined) {
  return new Promise((resolve, reject) => {
    const raw = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(`${baseUrl}${path}`, {
      method,
      headers: {
        Connection: 'close',
        ...(raw ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) } : {}),
        ...headers,
      },
    }, (res) => {
      const buf = [];
      res.on('data', (d) => buf.push(d));
      res.on('end', () => {
        const text = Buffer.concat(buf).toString('utf8');
        resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null });
      });
    });
    req.on('error', reject);
    if (raw) req.write(raw);
    req.end();
  });
}

test('FET-211: constraint catalog includes 50+ constraints across 4 modes and rejects wrong XML keys', () => {
  assert.ok(FET_CONSTRAINT_CATALOG.length >= 50, `Expected >=50 constraints, got ${FET_CONSTRAINT_CATALOG.length}`);
  for (const mode of ['Official', 'Mornings-Afternoons', 'Block-Planning', 'Terms']) {
    assert.ok(
      FET_CONSTRAINT_CATALOG.some((c) => c.modes.includes(mode)),
      `Expected constraints for mode ${mode}`
    );
  }

  // Wrong key: Teacher instead of Teacher_Name
  const bad = validateConstraintPayload('ConstraintTeacherMaxHoursDaily', 'TIME', {
    Teacher: 'Alice',
    Maximum_Hours_Daily: 4,
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.expectedFields.includes('Teacher_Name'));

  // Valid key: Teacher_Name
  const good = validateConstraintPayload('ConstraintTeacherMaxHoursDaily', 'TIME', {
    Teacher_Name: 'Alice',
    Maximum_Hours_Daily: 4,
  });
  assert.equal(good.ok, true);
});

test('FET-211: GET /api/fet/catalog, POST /constraints validation, and POST /students/divide-year', async () => {
  const orgId = randomUUID();
  const userId = randomUUID();
  const projectId = randomUUID();
  const yearId = randomUUID();
  const token = signAccessToken({
    id: userId,
    email: 'admin@fet.local',
    name: 'Admin User',
    role: Roles.ADMIN,
  });

  const origPoolQuery = pool.query.bind(pool);
  const origPoolConnect = pool.connect.bind(pool);
  const insertedStudentRows = [];

  pool.query = async (sql, params = []) => {
    const q = String(sql);
    if (q.includes('FROM organization_members')) {
      return { rows: [{ role: Roles.ADMIN }], rowCount: 1 };
    }
    if (q.includes('FROM projects') && q.includes('organization_id')) {
      return { rows: [{ id: projectId, organization_id: orgId, slug: 'test', name: 'Test' }], rowCount: 1 };
    }
    if (q.includes('FROM projects WHERE')) {
      return { rows: [{ id: projectId, organization_id: orgId, slug: 'test', name: 'Test' }], rowCount: 1 };
    }
    if (q.includes('INSERT INTO constraints')) {
      return {
        rows: [
          {
            id: params[0],
            project_id: params[1],
            category: params[2],
            constraint_type: params[3],
            weight_percentage: params[4],
            active: params[5],
            payload: JSON.parse(params[6]),
            comments: params[7],
            created_at: new Date().toISOString(),
          },
        ],
        rowCount: 1,
      };
    }
    if (q.includes('FROM student_sets WHERE project_id = $1') && q.includes("level = 'YEAR'")) {
      return {
        rows: [
          {
            id: yearId,
            project_id: projectId,
            parent_id: null,
            level: 'YEAR',
            name: 'Y1',
            long_name: '',
            number_of_students: 120,
            comments: '',
          },
        ],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 0 };
  };

  pool.connect = async () => ({
    query: async (sql, params = []) => {
      const q = String(sql);
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rows: [] };
      if (q.includes('INSERT INTO student_sets')) {
        const row = {
          id: params[0],
          project_id: params[1],
          parent_id: params[2],
          level: q.includes("'GROUP'") ? 'GROUP' : 'SUBGROUP',
          name: params[3],
          long_name: params[4],
          number_of_students: params[5],
          comments: params[6],
        };
        insertedStudentRows.push(row);
        return { rows: [row], rowCount: 1 };
      }
      if (q.includes('SELECT * FROM student_sets WHERE project_id')) {
        return {
          rows: [
            {
              id: yearId,
              project_id: projectId,
              parent_id: null,
              level: 'YEAR',
              name: 'Y1',
              long_name: '',
              number_of_students: 120,
              comments: '',
            },
            ...insertedStudentRows,
          ],
          rowCount: 1 + insertedStudentRows.length,
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => {},
  });

  const server = app.listen(0);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const authHeader = { Authorization: `Bearer ${token}` };

  try {
    // 1. GET /api/fet/catalog
    const catRes = await sendJson(baseUrl, '/api/fet/catalog', 'GET', authHeader);
    assert.equal(catRes.status, 200);
    assert.ok(catRes.json.constraintCount >= 50);
    assert.ok(catRes.json.csvEntities.import.includes('buildings'));
    assert.ok(catRes.json.csvEntities.import.includes('activities'));
    const maxHoursMeta = catRes.json.constraints.time.find(
      (c) => c.type === 'ConstraintTeacherMaxHoursDaily'
    );
    assert.ok(maxHoursMeta);
    assert.ok(Array.isArray(maxHoursMeta.fields));
    assert.ok(maxHoursMeta.fields.some((f) => f.name === 'Teacher_Name'));

    // 2. POST /constraints rejects wrong XML key with 400
    const badConstraint = await sendJson(baseUrl, `/api/projects/${projectId}/constraints`, 'POST', authHeader, {
      category: 'TIME',
      constraintType: 'ConstraintTeacherMaxHoursDaily',
      payload: { Teacher: 'Alice', Maximum_Hours_Daily: 5 },
    });
    assert.equal(badConstraint.status, 400);
    assert.ok(badConstraint.json.expectedFields.includes('Teacher_Name'));

    // 3. POST /constraints accepts valid XML key with 201
    const goodConstraint = await sendJson(baseUrl, `/api/projects/${projectId}/constraints`, 'POST', authHeader, {
      category: 'TIME',
      constraintType: 'ConstraintTeacherMaxHoursDaily',
      payload: { Teacher_Name: 'Alice', Maximum_Hours_Daily: 5 },
    });
    assert.equal(goodConstraint.status, 201);

    // 4. POST /students/divide-year creates 2x2 groups + subgroups
    const divRes = await sendJson(baseUrl, `/api/projects/${projectId}/students/divide-year`, 'POST', authHeader, {
      yearId,
      categories: [{ divisions: ['A', 'B'] }, { divisions: ['Sci', 'Arts'] }],
    });
    assert.equal(divRes.status, 201);
    assert.equal(divRes.json.createdGroupCount, 4);
    assert.equal(divRes.json.createdSubgroupCount, 4);
    assert.equal(divRes.json.tree.length, 1);
    assert.equal(divRes.json.tree[0].groups.length, 4);
  } finally {
    pool.query = origPoolQuery;
    pool.connect = origPoolConnect;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('FET-211: all 7 FET CSV entity types round-trip cleanly between exportProjectCsv and importCsvIntoProject', async () => {
  const projectId = randomUUID();
  const bId = randomUUID();
  const y1Id = randomUUID();
  const g1Id = randomUUID();
  const sg1Id = randomUUID();
  const s1Id = randomUUID();

  const origPoolQuery = pool.query.bind(pool);
  const origPoolConnect = pool.connect.bind(pool);
  const capturedInserts = new Map();

  pool.query = async (sql) => {
    const q = String(sql);
    if (q.includes('FROM projects WHERE id = $1')) {
      return { rows: [{ id: projectId, slug: 'csv', name: 'CSV School', mode: 'Official', fet_version: '7.14.0', comments: '', source: 'json', created_at: new Date(), updated_at: new Date() }] };
    }
    if (q.includes('FROM project_days')) return { rows: [{ id: 'd1', project_id: projectId, sort_order: 0, name: 'Mon', long_name: 'Monday' }] };
    if (q.includes('FROM project_hours')) return { rows: [{ id: 'h1', project_id: projectId, sort_order: 0, name: '08:00', long_name: '08:00' }] };
    if (q.includes('FROM buildings')) return { rows: [{ id: bId, project_id: projectId, name: 'Main', long_name: 'Main Building', code: 'M1', comments: 'North' }] };
    if (q.includes('FROM rooms')) return { rows: [{ id: randomUUID(), project_id: projectId, building_id: bId, building_name: 'Main', name: 'R101', long_name: '', code: '', capacity: 40, is_virtual: false, sets_of_real_rooms: [], comments: 'Lab' }] };
    if (q.includes('FROM subjects')) return { rows: [{ id: s1Id, project_id: projectId, name: 'Math', long_name: 'Mathematics', code: 'M101', comments: '' }] };
    if (q.includes('FROM activity_tags')) return { rows: [{ id: randomUUID(), project_id: projectId, name: 'Lecture', long_name: 'Lecture', printable: true, comments: '' }] };
    if (q.includes('FROM teachers')) return { rows: [{ id: randomUUID(), project_id: projectId, name: 'Alice', long_name: '', code: 'T1', target_number_of_hours: 12, qualified_subjects: ['Math'], comments: '' }] };
    if (q.includes('FROM student_sets')) {
      return {
        rows: [
          { id: y1Id, project_id: projectId, parent_id: null, level: 'YEAR', name: 'Y1', long_name: '', number_of_students: 60, comments: '' },
          { id: g1Id, project_id: projectId, parent_id: y1Id, level: 'GROUP', name: 'Y1-A', long_name: '', number_of_students: 30, comments: '' },
          { id: sg1Id, project_id: projectId, parent_id: g1Id, level: 'SUBGROUP', name: 'Y1-A-Sci', long_name: '', number_of_students: 15, comments: '' },
        ],
      };
    }
    if (q.includes('FROM activities')) {
      return {
        rows: [
          { id: randomUUID(), project_id: projectId, fet_activity_id: 1, activity_group_id: 1, subject_name: 'Math', duration: 2, total_duration: 2, active: true, number_of_students: 30, comments: '', teachers: ['Alice'], students: ['Y1-A'], activity_tags: ['Lecture'] },
        ],
      };
    }
    if (q.includes('FROM constraints')) return { rows: [] };
    return { rows: [] };
  };

  pool.connect = async () => ({
    query: async (sql, params = []) => {
      const q = String(sql);
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rows: [] };
      if (q.includes('SELECT id, name FROM buildings')) return { rows: [{ id: bId, name: 'Main' }] };
      if (q.includes('SELECT id, name FROM student_sets')) return { rows: [] };
      if (q.includes('SELECT id, name FROM subjects')) return { rows: [{ id: s1Id, name: 'Math' }] };
      if (q.includes('SELECT COALESCE(MAX(fet_activity_id)')) return { rows: [{ max_id: 1 }] };
      const match = q.match(/INSERT INTO (\w+)/);
      if (match) {
        const table = match[1];
        if (table === 'activities') {
          const columnMatch = q.match(/INSERT INTO activities \(([^)]+)\)/);
          assert.ok(columnMatch, 'Expected activities INSERT column list');
          const schemaColumns = new Set([
            'id', 'project_id', 'fet_activity_id', 'activity_group_id', 'subject_name',
            'teachers', 'students', 'activity_tags', 'duration', 'total_duration',
            'number_of_students', 'active', 'comments',
          ]);
          const columns = columnMatch[1].split(',').map((column) => column.trim());
          assert.ok(columns.includes('subject_name'), 'Expected subject_name from the activities schema');
          assert.ok(!columns.includes('subject_id'), 'activities schema does not define subject_id');
          assert.ok(columns.every((column) => schemaColumns.has(column)), 'Activities INSERT must use schema columns');
        }
        const prev = capturedInserts.get(table) ?? [];
        prev.push({ sql: q, params });
        capturedInserts.set(table, prev);
      }
      return { rows: [] };
    },
    release: () => {},
  });

  try {
    const entities = ['buildings', 'rooms', 'subjects', 'activity-tags', 'teachers', 'students', 'activities'];
    for (const entity of entities) {
      const csv = await exportProjectCsv(projectId, entity);
      assert.ok(typeof csv === 'string' && csv.length > 0, `Expected non-empty CSV for ${entity}`);
      const res = await importCsvIntoProject(projectId, entity, csv);
      assert.ok(res.rowsProcessed >= 1, `Expected rowsProcessed >= 1 for ${entity}`);
    }

    // Verify rooms linked building_id FK
    const roomInsert = capturedInserts.get('rooms')?.[0];
    assert.ok(roomInsert, 'Expected rooms INSERT');
    assert.ok(roomInsert.params.includes(bId), 'Expected rooms.building_id FK to be linked to Main building');

    // Verify students inserted all 3 levels (YEAR, GROUP, SUBGROUP)
    const studentInserts = capturedInserts.get('student_sets') ?? [];
    assert.equal(studentInserts.length, 3);

    // Verify split duration import ("1+2") creates 2 subactivities
    const splitRes = await importCsvIntoProject(
      projectId,
      'activities',
      'Id,Activity_Group_Id,Teachers,Subject,Activity_Tags,Students,Duration,Total_Duration,Active,Comments\n,10,Alice,Math,Lecture,Y1-A,1+2,3,true,split\n'
    );
    assert.equal(splitRes.rowsProcessed, 2);

    const activityInserts = capturedInserts.get('activities') ?? [];
    assert.ok(activityInserts.length >= 2, 'Expected activities INSERT statements');
    assert.ok(activityInserts.every((item) => item.params[4] === 'Math'),
      'Expected the CSV Subject value in activities.subject_name');
  } finally {
    pool.query = origPoolQuery;
    pool.connect = origPoolConnect;
    await pool.end().catch(() => {});
  }
});
