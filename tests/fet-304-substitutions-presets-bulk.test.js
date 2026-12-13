const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const path = require('node:path');

const { recommendSubstitutions } = require('../dist/services/substitutionService');
const {
  CONSTRAINT_PRESETS,
  expandConstraintPreset,
} = require('../dist/services/constraintPresets');

function invokeEndpoint(server, method, urlPath, body, sessionCookie) {
  return new Promise((resolve, reject) => {
    const serialized = body !== undefined ? JSON.stringify(body) : undefined;
    const reqHeaders = { Connection: 'close', ...(sessionCookie ? { Cookie: sessionCookie } : {}) };
    if (serialized) {
      Object.assign(reqHeaders, {
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(serialized)),
      });
    }
    const { port } = server.address();
    const clientReq = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (part) => { text += part; });
      res.on('end', () => resolve({ status: res.statusCode, json: text.length ? JSON.parse(text) : null }));
    });
    clientReq.on('error', reject);
    if (serialized) clientReq.write(serialized);
    clientReq.end();
  });
}

function makeFakePool(state) {
  return {
    query: async (sql, params = []) => state.handleQuery(sql, params),
    connect: async () => ({
      query: async (sql, params = []) => {
        if (/^(BEGIN|COMMIT|ROLLBACK)/i.test(sql.trim())) return { rows: [], rowCount: 0 };
        return state.handleQuery(sql, params);
      },
      release: () => {},
    }),
  };
}

function loadStubbedServer(state) {
  const distDir = path.resolve(__dirname, '../dist');
  const setStub = (relPath, exportsObj) => {
    const resolved = require.resolve(path.join(distDir, relPath));
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj };
  };

  setStub('config/redis.js', {
    redis: { status: 'ready', get: async () => null, set: async () => 'OK', del: async () => 1, quit: async () => 'OK' },
    isRedisReady: () => false,
    withTimeout: async (p) => p,
  });
  setStub('worker/fetWorker.js', {
    fetQueue: { add: async () => ({}), getJob: async () => null, close: async () => {}, waitUntilReady: async () => {} },
    startFetWorker: () => ({ close: async () => {} }),
    reconcileOrphanedRunningJobs: async () => 0,
  });
  setStub('config/db.js', {
    pool: makeFakePool(state),
    initDb: async () => {},
  });

  const serverPath = require.resolve(path.join(distDir, 'server.js'));
  delete require.cache[serverPath];
  return require(serverPath).app;
}

test('recommendSubstitutions ranks qualified free teachers and fitting rooms while excluding busy/virtual resources', () => {
  const result = recommendSubstitutions({
    day: 'Monday',
    absentTeacher: 'Dr. Absent',
    unavailableRoom: 'LAB-1',
    limit: 3,
    teachers: [
      { name: 'Dr. Absent', qualifiedSubjects: ['Algorithms'], targetNumberOfHours: 12 },
      { name: 'Prof. Busy', qualifiedSubjects: ['Algorithms'], targetNumberOfHours: 4 },
      { name: 'Prof. Ada', qualifiedSubjects: ['Algorithms'], targetNumberOfHours: 6 },
      { name: 'Mr. Bio', qualifiedSubjects: ['Biology'], targetNumberOfHours: 2 },
    ],
    rooms: [
      { name: 'LAB-1', buildingName: 'CS', capacity: 40, isVirtual: false },
      { name: 'VIRTUAL-X', buildingName: 'CS', capacity: 90, isVirtual: true },
      { name: 'CS-202', buildingName: 'CS', capacity: 45, isVirtual: false },
      { name: 'HALL-99', buildingName: 'Art', capacity: 120, isVirtual: false },
    ],
    allocations: [
      {
        id: 'alloc-target',
        fetActivityId: 101,
        dayName: 'Monday',
        hourName: '09:00',
        subjectName: 'Algorithms',
        teachers: ['Dr. Absent'],
        students: ['Y2-CS'],
        activityTags: ['Lab'],
        roomName: 'VIRTUAL-MAIN',
        realRooms: ['LAB-1'],
        buildingName: 'CS',
        duration: 2,
        numberOfStudents: 38,
      },
      {
        id: 'alloc-busy',
        fetActivityId: 102,
        dayName: 'Monday',
        hourName: '09:00',
        subjectName: 'Calculus',
        teachers: ['Prof. Busy'],
        students: ['Y1-CS'],
        activityTags: [],
        roomName: 'HALL-99',
        realRooms: [],
        buildingName: 'Art',
        duration: 1,
        numberOfStudents: 50,
      },
    ],
  });

  assert.equal(result.impactedCount, 1);
  const rec = result.recommendations[0];
  assert.equal(rec.needsTeacherReplacement, true);
  assert.equal(rec.needsRoomReplacement, true);
  assert.deepEqual(rec.teacherCandidates.map((c) => c.teacher), ['Prof. Ada', 'Mr. Bio']);
  assert.equal(rec.teacherCandidates[0].qualifiedForSubject, true);
  assert.deepEqual(rec.roomCandidates.map((c) => c.room), ['CS-202']);
});

test('expandConstraintPreset validates and expands all 5 presets accurately', () => {
  assert.equal(CONSTRAINT_PRESETS.length, 5);

  const dayFree = expandConstraintPreset(
    'keep-day-free-for-students',
    { students: 'Y4-CS', day: 'Friday' },
    { projectHours: ['08:00', '10:00'] }
  );
  assert.equal(dayFree.ok, true);
  assert.equal(dayFree.constraints[0].constraintType, 'ConstraintStudentsSetNotAvailableTimes');
  assert.equal(dayFree.constraints[0].payload.Number_of_Not_Available_Times, 2);

  const buildings = expandConstraintPreset('no-back-to-back-building-changes', {
    teachers: ['Prof. Ada'],
    studentSets: ['Y1-CS'],
    maxChangesPerDay: 1,
  });
  assert.equal(buildings.ok, true);
  assert.equal(buildings.constraints.length, 2);

  const missing = expandConstraintPreset('unknown-preset', {});
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 404);
});

test('routes handle substitutions, constraint presets, and transactional bulk endpoints', async () => {
  const projectId = randomUUID();
  const jobId = randomUUID();
  const userId = randomUUID();
  const insertedConstraints = [];
  const insertedActivities = [];

  const sessionUser = {
    session_id: randomUUID(),
    user_id: userId,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    email: 'admin@test.local',
    name: 'Admin',
    role: 'ADMIN',
  };

  const state = {
    handleQuery: async (sql, params) => {
      if (sql.includes('FROM sessions s')) return { rows: [sessionUser], rowCount: 1 };
      if (sql.includes('FROM project_memberships')) return { rows: [{ role: 'ADMIN' }], rowCount: 1 };
      if (sql.includes('FROM projects WHERE id = $1')) {
        return { rows: [{ id: projectId, slug: 'demo', name: 'Demo', mode: 'Official', fet_version: '7.14.0', comments: '' }], rowCount: 1 };
      }
      if (sql.includes('FROM timetable_jobs WHERE id = $1')) {
        return { rows: [{ id: jobId, project_id: projectId, status: 'DONE' }], rowCount: 1 };
      }
      if (sql.includes('FROM timetable_allocations')) {
        return {
          rows: [{
            id: 'a-1',
            fet_activity_id: 1,
            day_name: 'Mon',
            hour_name: '09:00',
            subject_name: 'Math',
            teachers: ['Dr. Leave'],
            students: ['Y1'],
            activity_tags: [],
            room_name: 'R-1',
            real_rooms: [],
            building_name: 'Main',
            duration: 1,
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM teachers WHERE project_id = $1')) {
        return {
          rows: [
            { name: 'Dr. Leave', qualified_subjects: ['Math'], target_number_of_hours: 10 },
            { name: 'Dr. Sub', qualified_subjects: ['Math'], target_number_of_hours: 4 },
          ],
          rowCount: 2,
        };
      }
      if (sql.includes('FROM rooms WHERE project_id = $1')) {
        return { rows: [{ name: 'R-1', building_name: 'Main', capacity: 35, is_virtual: false }], rowCount: 1 };
      }
      if (sql.includes('SELECT fet_activity_id, number_of_students FROM activities')) {
        return { rows: [{ fet_activity_id: 1, number_of_students: 25 }], rowCount: 1 };
      }
      if (sql.includes('FROM project_hours WHERE project_id = $1')) {
        return { rows: [{ name: '08:00' }, { name: '09:00' }], rowCount: 2 };
      }
      if (sql.includes('COALESCE(MAX(fet_activity_id), 0)')) {
        return { rows: [{ max_id: insertedActivities.length }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO constraints')) {
        const row = {
          id: params[0],
          project_id: params[1],
          category: params[2],
          constraint_type: params[3],
          weight_percentage: params[4],
          active: params.length === 8 ? params[5] : true,
          payload: JSON.parse(params[params.length - 2]),
          comments: params[params.length - 1],
          created_at: new Date().toISOString(),
        };
        insertedConstraints.push(row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE constraints')) {
        return { rows: insertedConstraints.slice(0, 1), rowCount: insertedConstraints.length ? 1 : 0 };
      }
      if (sql.startsWith('INSERT INTO activities')) {
        const row = {
          id: params[0],
          project_id: params[1],
          fet_activity_id: params[2],
          activity_group_id: params[3],
          subject_name: params[4],
          teachers: JSON.parse(params[5]),
          students: JSON.parse(params[6]),
          activity_tags: JSON.parse(params[7]),
          duration: params[8],
          total_duration: params[9],
          number_of_students: params[10],
          active: params[11],
          comments: params[12],
        };
        insertedActivities.push(row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM constraints') || sql.startsWith('DELETE FROM activities')) {
        return { rows: [{ id: params[1][0] }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  const app = loadStubbedServer(state);
  const server = app.listen(0);
  const cookie = `fet.session=${sessionUser.session_id}`;

  try {
    const subRes = await invokeEndpoint(
      server,
      'POST',
      `/api/jobs/${jobId}/substitutions`,
      { day: 'Mon', absentTeacher: 'Dr. Leave' },
      cookie
    );
    assert.equal(subRes.status, 200);
    assert.equal(subRes.json.impactedCount, 1);
    assert.equal(subRes.json.recommendations[0].teacherCandidates[0].teacher, 'Dr. Sub');

    const presetList = await invokeEndpoint(
      server,
      'GET',
      `/api/projects/${projectId}/constraints/presets`,
      undefined,
      cookie
    );
    assert.equal(presetList.status, 200);
    assert.equal(presetList.json.count, 5);

    const presetApply = await invokeEndpoint(
      server,
      'POST',
      `/api/projects/${projectId}/constraints/presets`,
      { presetId: 'teacher-max-daily-hours', params: { maxHoursDaily: 5 } },
      cookie
    );
    assert.equal(presetApply.status, 201);
    assert.equal(presetApply.json.constraints[0].constraintType, 'ConstraintTeachersMaxHoursDaily');

    const bulkActs = await invokeEndpoint(
      server,
      'POST',
      `/api/projects/${projectId}/activities/bulk`,
      {
        operation: 'create',
        items: [
          { subject: 'Math', teachers: ['Dr. Sub'], students: ['Y1'], duration: 1 },
          { subject: 'Physics', teachers: ['Dr. Sub'], students: ['Y1'], duration: 2 },
        ],
      },
      cookie
    );
    assert.equal(bulkActs.status, 201);
    assert.equal(bulkActs.json.count, 2);

    const bulkConsToggle = await invokeEndpoint(
      server,
      'POST',
      `/api/projects/${projectId}/constraints/bulk`,
      { operation: 'update', ids: [randomUUID()], active: false, weightPercentage: 85 },
      cookie
    );
    assert.equal(bulkConsToggle.status, 200);
    assert.equal(bulkConsToggle.json.operation, 'update');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
