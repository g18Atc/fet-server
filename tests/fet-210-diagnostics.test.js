'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const Module = require('node:module');
const test = require('node:test');

const { pool } = require('../dist/config/db');
const { runProjectDiagnostics } = require('../dist/services/diagnosticsService');

function stubModule(modulePath, exports) {
  const stub = new Module(modulePath);
  stub.filename = modulePath;
  stub.loaded = true;
  stub.exports = exports;
  require.cache[modulePath] = stub;
}

stubModule(require.resolve('../dist/config/redis'), {
  buildRedisOptions: () => ({}),
  isRedisReady: () => false,
  withTimeout: (promise) => promise,
  redis: {
    get: async () => null,
    set: async () => 'OK',
    publish: async () => 0,
  },
});

stubModule(require.resolve('../dist/worker/fetWorker'), {
  fetQueue: {
    add: async () => ({}),
    getJob: async () => null,
    getJobs: async () => [],
    close: async () => {},
  },
  startFetWorker: () => ({ close: async () => {} }),
  reconcileOrphanedRunningJobs: async () => 0,
});

const { signAccessToken } = require('../dist/services/authService');
const { app } = require('../dist/server');

function baseSnapshot(overrides = {}) {
  return {
    project: { id: 'proj-210', slug: 'proj-210', name: 'FET-210 Test Project' },
    days: [{ name: 'Mon' }, { name: 'Tue' }],
    hours: [{ name: '08:00' }, { name: '09:00' }, { name: '10:00' }],
    buildings: [{ name: 'Main' }],
    rooms: [
      { name: 'R1', capacity: 40, virtual: false, setsOfRealRooms: [] },
      { name: 'R2', capacity: 20, virtual: false, setsOfRealRooms: [] },
    ],
    subjects: [{ name: 'Math' }, { name: 'Physics' }, { name: 'Lab' }],
    activityTags: [{ name: 'Practical' }],
    teachers: [
      { name: 'Dr. A', targetNumberOfHours: 4, qualifiedSubjects: ['Math', 'Physics'] },
    ],
    studentSets: [
      { id: 'y1', parentId: null, level: 'YEAR', name: 'Y1', numberOfStudents: 50 },
      { id: 'g1', parentId: 'y1', level: 'GROUP', name: 'Y1-G1', numberOfStudents: 25 },
      { id: 's1', parentId: 'g1', level: 'SUBGROUP', name: 'Y1-G1-S1', numberOfStudents: 12 },
    ],
    activities: [],
    constraints: [],
    ...overrides,
  };
}

test('FET-210: propagates parent Year hours down to child Subgroups and flags over-booking', () => {
  const snap = baseSnapshot({
    activities: [
      { fetActivityId: 1, subject: 'Math', teachers: ['Dr. A'], students: ['Y1'], duration: 3, active: true },
      { fetActivityId: 2, subject: 'Physics', teachers: ['Dr. A'], students: ['Y1-G1-S1'], duration: 2, active: true },
    ],
    constraints: [
      {
        category: 'TIME',
        constraintType: 'ConstraintBreakTimes',
        weightPercentage: 100,
        active: true,
        payload: { Break_Time: [{ Day: 'Mon', Hour: '10:00' }, { Day: 'Tue', Hour: '10:00' }] },
      },
    ],
  });

  const diag = runProjectDiagnostics(snap);
  // 2 days * 3 hours = 6 slots, minus 2 break slots = 4 effective slots.
  assert.equal(diag.summary.effectiveGlobalSlots, 4);

  const sub = diag.students.find((s) => s.name === 'Y1-G1-S1');
  assert.equal(sub.directHours, 2);
  assert.equal(sub.inheritedHours, 3);
  assert.equal(sub.assignedHours, 5);
  assert.deepEqual(sub.inheritedFrom, ['Y1']);

  const subOverbook = diag.errors.find(
    (e) => e.code === 'STUDENT_OVERBOOKED' && e.entityName === 'Y1-G1-S1'
  );
  assert.ok(subOverbook, 'Expected STUDENT_OVERBOOKED error for Y1-G1-S1');
  assert.equal(subOverbook.details.inheritedHours, 3);
  assert.ok(diag.computedInMs < 150, `Expected < 150ms, got ${diag.computedInMs}ms`);
});

test('FET-210: flags room-pool saturation and cohort size exceeding eligible room capacity', () => {
  const snap = baseSnapshot({
    rooms: [{ name: 'SmallRoom', capacity: 15, virtual: false, setsOfRealRooms: [] }],
    activities: [
      {
        fetActivityId: 1,
        subject: 'Math',
        teachers: ['Dr. A'],
        students: ['Y1-G1'],
        duration: 4,
        numberOfStudents: 25,
        active: true,
      },
      {
        fetActivityId: 2,
        subject: 'Physics',
        teachers: ['Dr. A'],
        students: ['Y1-G1-S1'],
        duration: 3,
        numberOfStudents: 10,
        active: true,
      },
    ],
  });

  const diag = runProjectDiagnostics(snap);
  assert.equal(diag.ready, false);
  assert.ok(diag.errors.some((e) => e.code === 'ROOM_POOL_SATURATED'));
  assert.ok(
    diag.errors.some((e) => e.code === 'ROOM_CAPACITY_EXCEEDED' && e.activityId === 1)
  );
});

test('FET-210: catches dangling entity, room, activity, and slot references', () => {
  const snap = baseSnapshot({
    rooms: [
      { name: 'R1', capacity: 40, virtual: false, setsOfRealRooms: [] },
      { name: 'Virtual1', capacity: 40, virtual: true, setsOfRealRooms: [['GhostRoom']] },
    ],
    activities: [
      {
        fetActivityId: 1,
        subject: 'MissingSubject',
        teachers: ['GhostTeacher'],
        students: ['Y1-G1-S1'],
        activityTags: ['MissingTag'],
        duration: 1,
        active: true,
      },
    ],
    constraints: [
      {
        category: 'TIME',
        constraintType: 'ConstraintTeacherNotAvailableTimes',
        weightPercentage: 100,
        active: true,
        payload: {
          Teacher: 'GhostTeacher',
          Not_Available_Time: [{ Day: 'Sun', Hour: '23:00' }],
        },
      },
      {
        category: 'SPACE',
        constraintType: 'ConstraintActivityPreferredRoom',
        weightPercentage: 100,
        active: true,
        payload: {
          Activity_Id: 999,
          Room: 'NoSuchRoom',
        },
      },
    ],
  });

  const diag = runProjectDiagnostics(snap);
  const codes = new Set(diag.errors.map((e) => e.code));
  assert.ok(codes.has('DANGLING_REAL_ROOM'));
  assert.ok(codes.has('DANGLING_ACTIVITY_SUBJECT'));
  assert.ok(codes.has('DANGLING_ACTIVITY_TEACHER'));
  assert.ok(codes.has('DANGLING_ACTIVITY_TAG'));
  assert.ok(codes.has('DANGLING_TEACHER_REF'));
  assert.ok(codes.has('DANGLING_DAY'));
  assert.ok(codes.has('DANGLING_HOUR'));
  assert.ok(codes.has('DANGLING_ACTIVITY_REF'));
  assert.ok(codes.has('DANGLING_ROOM_REF'));
});

test('FET-210: GET /api/projects/:projectId/diagnostics returns categorized errors and warnings in < 150ms', async () => {
  const originalQuery = pool.query.bind(pool);
  const projectId = crypto.randomUUID();

  pool.query = async (sql) => {
    const text = String(sql);
    if (text.includes('FROM projects')) {
      return {
        rows: [
          {
            id: projectId,
            slug: 'diag-proj',
            name: 'Diag Project',
            mode: 'Official',
            fet_version: '7.14.0',
            comments: '',
            source: 'api',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      };
    }
    if (text.includes('FROM project_days')) {
      return { rows: [{ id: 'd1', project_id: projectId, sort_order: 0, name: 'Mon', long_name: '' }] };
    }
    if (text.includes('FROM project_hours')) {
      return { rows: [{ id: 'h1', project_id: projectId, sort_order: 0, name: '08:00', long_name: '' }] };
    }
    if (text.includes('FROM rooms')) {
      return { rows: [{ id: 'r1', project_id: projectId, name: 'R1', capacity: 10, is_virtual: false, sets_of_real_rooms: [], building_name: '', long_name: '', code: '', comments: '' }] };
    }
    if (text.includes('FROM teachers')) {
      return { rows: [{ id: 't1', project_id: projectId, name: 'Dr. A', target_number_of_hours: 1, qualified_subjects: ['Math'], long_name: '', code: '', comments: '' }] };
    }
    if (text.includes('FROM subjects')) {
      return { rows: [{ id: 'sub1', project_id: projectId, name: 'Math', long_name: '', code: '', comments: '' }] };
    }
    if (text.includes('FROM student_sets')) {
      return {
        rows: [
          { id: 'y1', project_id: projectId, parent_id: null, level: 'YEAR', name: 'Y1', number_of_students: 30, long_name: '', comments: '' },
          { id: 's1', project_id: projectId, parent_id: 'y1', level: 'SUBGROUP', name: 'Y1-S1', number_of_students: 15, long_name: '', comments: '' },
        ],
      };
    }
    if (text.includes('FROM activities')) {
      return {
        rows: [
          { id: 'a1', project_id: projectId, fet_activity_id: 1, activity_group_id: 0, subject_name: 'Math', teachers: ['Dr. A'], students: ['Y1'], activity_tags: [], duration: 2, total_duration: 2, number_of_students: 30, active: true, comments: '' },
        ],
      };
    }
    return { rows: [] };
  };

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const token = signAccessToken({
      id: crypto.randomUUID(),
      email: 'admin@fet.local',
      name: 'Admin User',
      role: 'ADMIN',
    });

    const start = Date.now();
    const { status, body } = await new Promise((resolve, reject) => {
      const req = http.request(
        `http://127.0.0.1:${port}/api/projects/${projectId}/diagnostics`,
        { method: 'GET', headers: { Authorization: `Bearer ${token}`, Connection: 'close' } },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            raw += chunk;
          });
          res.on('end', () => {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          });
        }
      );
      req.on('error', reject);
      req.end();
    });
    const elapsedMs = Date.now() - start;

    assert.equal(status, 200);
    assert.equal(body.ready, false);
    assert.ok(Array.isArray(body.errors) && body.errors.length >= 2);
    assert.ok(Array.isArray(body.warnings));
    assert.ok(body.computedInMs < 150, `Expected compute < 150ms, got ${body.computedInMs}ms`);
    assert.ok(elapsedMs < 500, `Expected HTTP response < 500ms, got ${elapsedMs}ms`);
  } finally {
    pool.query = originalQuery;
    await new Promise((resolve) => server.close(resolve));
    await pool.end().catch(() => {});
  }
});
