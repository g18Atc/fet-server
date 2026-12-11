const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');

const { validateAllocationMove } = require('../dist/services/moveService');
const { app } = require('../dist/server');
const { pool } = require('../dist/config/db');
const { redis } = require('../dist/config/redis');
const { fetQueue } = require('../dist/worker/fetWorker');
const { Roles } = require('../dist/middleware/auth');
const { signAccessToken } = require('../dist/services/authService');

function makeSnapshot() {
  return {
    project: {
      id: randomUUID(),
      name: 'FET-301 Test School',
      fetVersion: '7.14.0',
      mode: 'Official',
      comments: '',
    },
    days: [
      { id: 'd1', name: 'Mon', longName: 'Monday' },
      { id: 'd2', name: 'Tue', longName: 'Tuesday' },
    ],
    hours: [
      { id: 'h1', name: '08:00', longName: '08:00' },
      { id: 'h2', name: '09:00', longName: '09:00' },
      { id: 'h3', name: '10:00', longName: '10:00' },
    ],
    buildings: [{ id: 'b1', name: 'Main', longName: 'Main', code: 'M', comments: '' }],
    rooms: [
      {
        id: 'r1',
        name: 'R101',
        buildingId: 'b1',
        buildingName: 'Main',
        capacity: 40,
        virtual: false,
        setsOfRealRooms: [],
      },
      {
        id: 'r2',
        name: 'R102',
        buildingId: 'b1',
        buildingName: 'Main',
        capacity: 20,
        virtual: false,
        setsOfRealRooms: [],
      },
      {
        id: 'r3',
        name: 'R103',
        buildingId: 'b1',
        buildingName: 'Main',
        capacity: 50,
        virtual: false,
        setsOfRealRooms: [],
      },
      {
        id: 'rv1',
        name: 'VLab',
        buildingId: null,
        buildingName: null,
        capacity: 0,
        virtual: true,
        setsOfRealRooms: [['R101', 'R102']],
      },
    ],
    subjects: [
      { id: 's1', name: 'Math', longName: 'Math', code: 'M1', comments: '' },
      { id: 's2', name: 'Physics', longName: 'Physics', code: 'P1', comments: '' },
    ],
    activityTags: [],
    teachers: [
      { id: 't1', name: 'Alice', longName: 'Alice', targetNumberOfHours: 10, qualifiedSubjects: [] },
      { id: 't2', name: 'Bob', longName: 'Bob', targetNumberOfHours: 10, qualifiedSubjects: [] },
    ],
    studentSets: [
      { id: 'st-y1', parentId: null, level: 'YEAR', name: 'Y1', numberOfStudents: 60 },
      { id: 'st-g1', parentId: 'st-y1', level: 'GROUP', name: 'Y1-G1', numberOfStudents: 30 },
      { id: 'st-sg1', parentId: 'st-g1', level: 'SUBGROUP', name: 'Y1-G1-A', numberOfStudents: 15 },
      { id: 'st-g2', parentId: 'st-y1', level: 'GROUP', name: 'Y1-G2', numberOfStudents: 30 },
    ],
    activities: [
      {
        id: 'act-1',
        fetActivityId: 1,
        activityGroupId: 1,
        subject: 'Math',
        duration: 1,
        totalDuration: 1,
        active: true,
        numberOfStudents: 30,
        teachers: ['Alice'],
        students: ['Y1-G1'],
        activityTags: [],
        comments: '',
      },
      {
        id: 'act-2',
        fetActivityId: 2,
        activityGroupId: 2,
        subject: 'Physics',
        duration: 1,
        totalDuration: 1,
        active: true,
        numberOfStudents: 15,
        teachers: ['Bob'],
        students: ['Y1-G1-A'],
        activityTags: [],
        comments: '',
      },
      {
        id: 'act-3',
        fetActivityId: 3,
        activityGroupId: 3,
        subject: 'Math',
        duration: 1,
        totalDuration: 1,
        active: true,
        numberOfStudents: 30,
        teachers: ['Bob'],
        students: ['Y1-G2'],
        activityTags: [],
        comments: '',
      },
    ],
    constraints: [
      {
        id: 'c-break',
        category: 'TIME',
        constraintType: 'ConstraintBreakTimes',
        weightPercentage: 100,
        active: true,
        comments: '',
        payload: { Break_Time: [{ Day: 'Tue', Hour: '10:00' }] },
      },
      {
        id: 'c-t1-unavail',
        category: 'TIME',
        constraintType: 'ConstraintTeacherNotAvailableTimes',
        weightPercentage: 100,
        active: true,
        comments: '',
        payload: { Teacher: 'Alice', Not_Available_Time: [{ Day: 'Tue', Hour: '09:00' }] },
      },
    ],
  };
}

function makeAllocations(jobId, projectId) {
  return [
    {
      id: '11111111-1111-4111-8111-111111111111',
      job_id: jobId,
      project_id: projectId,
      fet_activity_id: 1,
      day_name: 'Mon',
      hour_name: '08:00',
      room_name: 'R101',
      real_rooms: [],
      building_name: 'Main',
      subject_name: 'Math',
      teachers: ['Alice'],
      students: ['Y1-G1'],
      activity_tags: [],
      duration: 1,
      is_time_locked: false,
      is_space_locked: false,
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      job_id: jobId,
      project_id: projectId,
      fet_activity_id: 2,
      day_name: 'Mon',
      hour_name: '09:00',
      room_name: 'VLab',
      real_rooms: ['R101', 'R102'],
      building_name: null,
      subject_name: 'Physics',
      teachers: ['Bob'],
      students: ['Y1-G1-A'],
      activity_tags: [],
      duration: 1,
      is_time_locked: false,
      is_space_locked: false,
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      job_id: jobId,
      project_id: projectId,
      fet_activity_id: 3,
      day_name: 'Tue',
      hour_name: '08:00',
      room_name: 'R103',
      real_rooms: [],
      building_name: 'Main',
      subject_name: 'Math',
      teachers: ['Bob'],
      students: ['Y1-G2'],
      activity_tags: [],
      duration: 1,
      is_time_locked: false,
      is_space_locked: false,
    },
  ];
}

function requestJson(baseUrl, path, { method = 'POST', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(
      `${baseUrl}${path}`,
      {
        method,
        headers: {
          Connection: 'close',
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, json: raw ? JSON.parse(raw) : null });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('validateAllocationMove detects all 6 clash categories and suggests valid swaps in < 15ms', () => {
  const snapshot = makeSnapshot();
  const jobId = randomUUID();
  const allocations = makeAllocations(jobId, snapshot.project.id);
  const act1 = allocations[0];
  const act3 = allocations[2];

  // 1. Hierarchical student clash (Y1-G1 vs child Y1-G1-A) + virtual real-room clash (R101 in VLab)
  const resStudentRoom = validateAllocationMove({
    snapshot,
    allocations,
    sourceAllocation: act1,
    targetDay: 'Mon',
    targetHour: '09:00',
    targetRoom: 'R101',
  });
  assert.equal(resStudentRoom.valid, false);
  assert.ok(resStudentRoom.computedInMs < 15, `Expected <15ms, got ${resStudentRoom.computedInMs}ms`);
  assert.ok(resStudentRoom.violations.some((v) => v.category === 'STUDENT_CLASH'));
  assert.ok(resStudentRoom.violations.some((v) => v.category === 'ROOM_CLASH'));

  // 2. Teacher clash (Alice also assigned on another slot)
  const extraTeacherClash = [
    ...allocations,
    {
      ...act3,
      id: '44444444-4444-4444-8444-444444444444',
      fet_activity_id: 4,
      day_name: 'Mon',
      hour_name: '10:00',
      room_name: 'R103',
      teachers: ['Alice'],
      students: ['Y1-G2'],
    },
  ];
  const resTeacher = validateAllocationMove({
    snapshot,
    allocations: extraTeacherClash,
    sourceAllocation: act1,
    targetDay: 'Mon',
    targetHour: '10:00',
    targetRoom: 'R101',
  });
  assert.equal(resTeacher.valid, false);
  assert.ok(resTeacher.violations.some((v) => v.category === 'TEACHER_CLASH'));

  // 3. Room capacity violation (cohort 30 > R102 capacity 20)
  const resCapacity = validateAllocationMove({
    snapshot,
    allocations,
    sourceAllocation: act1,
    targetDay: 'Mon',
    targetHour: '10:00',
    targetRoom: 'R102',
  });
  assert.equal(resCapacity.valid, false);
  assert.ok(resCapacity.violations.some((v) => v.category === 'ROOM_CAPACITY'));

  // 4. Unavailability (global break Tue 10:00 & Alice unavailable Tue 09:00)
  const resBreak = validateAllocationMove({
    snapshot,
    allocations,
    sourceAllocation: act1,
    targetDay: 'Tue',
    targetHour: '10:00',
    targetRoom: 'R101',
  });
  assert.equal(resBreak.valid, false);
  assert.ok(resBreak.violations.some((v) => v.category === 'UNAVAILABILITY'));

  const resTeacherUnavail = validateAllocationMove({
    snapshot,
    allocations,
    sourceAllocation: act1,
    targetDay: 'Tue',
    targetHour: '09:00',
    targetRoom: 'R101',
  });
  assert.equal(resTeacherUnavail.valid, false);
  assert.ok(resTeacherUnavail.violations.some((v) => v.category === 'UNAVAILABILITY'));

  // 5. Invalid or locked slot
  const resLocked = validateAllocationMove({
    snapshot,
    allocations,
    sourceAllocation: { ...act1, is_time_locked: true },
    targetDay: 'InvalidDay',
    targetHour: '08:00',
    targetRoom: 'R101',
  });
  assert.equal(resLocked.valid, false);
  assert.ok(resLocked.violations.some((v) => v.category === 'INVALID_OR_LOCKED_SLOT'));

  // 6. Suggested SWAP chain when moving act1 onto act3's room R103 at Tue 08:00
  const resSwap = validateAllocationMove({
    snapshot,
    allocations,
    sourceAllocation: act1,
    targetDay: 'Tue',
    targetHour: '08:00',
    targetRoom: 'R103',
  });
  assert.equal(resSwap.valid, false);
  assert.ok(
    resSwap.suggestedSwaps.some((s) => s.type === 'SWAP' && s.swapWithAllocationId === act3.id),
    'Expected 1-step SWAP suggestion with act3'
  );

  // Latency p95 check across 20 runs
  const timings = [];
  for (let i = 0; i < 20; i += 1) {
    const r = validateAllocationMove({
      snapshot,
      allocations,
      sourceAllocation: act1,
      targetDay: 'Mon',
      targetHour: '10:00',
      targetRoom: 'R103',
    });
    assert.equal(r.valid, true);
    timings.push(r.computedInMs);
  }
  timings.sort((a, b) => a - b);
  const p95 = timings[Math.floor(timings.length * 0.95)];
  assert.ok(p95 < 15, `Expected p95 < 15ms, got ${p95}ms`);
});

test('POST /validate-move, /move, and /resolve-subset endpoints enforce constraints, update DB, invalidate Redis, and enqueue subset', async () => {
  const snapshot = makeSnapshot();
  const orgId = randomUUID();
  const userId = randomUUID();
  const jobId = randomUUID();
  const allocations = makeAllocations(jobId, snapshot.project.id);
  const act1 = allocations[0];

  const token = signAccessToken({
    id: userId,
    email: 'scheduler@example.com',
    name: 'Scheduler User',
    role: Roles.SCHEDULER,
  });

  const origPoolQuery = pool.query.bind(pool);
  const origPoolConnect = pool.connect.bind(pool);
  const origRedisStatus = redis.status;
  const origRedisDel = redis.del.bind(redis);
  const origQueueAdd = fetQueue.add.bind(fetQueue);

  const deletedCacheKeys = [];
  const enqueuedJobs = [];
  const updatedAllocations = [];
  const updatedJobResults = [];
  let lockAct1 = false;

  // Mock PostgreSQL queries & transactions
  pool.query = async (sql, params = []) => {
    const q = String(sql);
    if (q.includes('FROM organization_members')) {
      return { rows: [{ role: Roles.SCHEDULER }], rowCount: 1 };
    }
    if (q.includes('FROM projects') && q.includes('organization_id')) {
      return { rows: [{ id: snapshot.project.id, organization_id: orgId }], rowCount: 1 };
    }
    if (q.includes('FROM timetable_jobs WHERE id = $1')) {
      return { rows: [{ id: jobId, project_id: snapshot.project.id, status: 'DONE' }], rowCount: 1 };
    }
    if (q.includes('FROM projects WHERE id = $1')) {
      return {
        rows: [
          {
            id: snapshot.project.id,
            name: snapshot.project.name,
            fet_version: snapshot.project.fetVersion,
            mode: snapshot.project.mode,
            comments: '',
            organization_id: orgId,
          },
        ],
        rowCount: 1,
      };
    }
    if (q.includes('FROM project_days WHERE project_id')) {
      return { rows: snapshot.days.map((d) => ({ id: d.id, name: d.name, long_name: d.longName })) };
    }
    if (q.includes('FROM project_hours WHERE project_id')) {
      return { rows: snapshot.hours.map((h) => ({ id: h.id, name: h.name, long_name: h.longName })) };
    }
    if (q.includes('FROM buildings WHERE project_id')) {
      return { rows: snapshot.buildings.map((b) => ({ id: b.id, name: b.name, long_name: b.longName, code: b.code, comments: '' })) };
    }
    if (q.includes('FROM rooms WHERE project_id')) {
      return {
        rows: snapshot.rooms.map((r) => ({
          id: r.id,
          name: r.name,
          building_id: r.buildingId,
          building_name: r.buildingName,
          capacity: r.capacity,
          virtual: r.virtual,
          sets_of_real_rooms: r.setsOfRealRooms,
        })),
      };
    }
    if (q.includes('FROM subjects WHERE project_id')) {
      return { rows: snapshot.subjects.map((s) => ({ id: s.id, name: s.name, long_name: s.longName, code: s.code, comments: '' })) };
    }
    if (q.includes('FROM activity_tags WHERE project_id')) return { rows: [] };
    if (q.includes('FROM teachers WHERE project_id')) {
      return {
        rows: snapshot.teachers.map((t) => ({
          id: t.id,
          name: t.name,
          long_name: t.longName,
          target_number_of_hours: t.targetNumberOfHours,
          qualified_subjects: [],
        })),
      };
    }
    if (q.includes('FROM student_sets WHERE project_id')) {
      return {
        rows: snapshot.studentSets.map((s) => ({
          id: s.id,
          parent_id: s.parentId,
          level: s.level,
          name: s.name,
          number_of_students: s.numberOfStudents,
        })),
      };
    }
    if (q.includes('FROM activities WHERE project_id')) {
      return {
        rows: snapshot.activities.map((a) => ({
          id: a.id,
          fet_activity_id: a.fetActivityId,
          activity_group_id: a.activityGroupId,
          subject_id: 's1',
          subject_name: a.subject,
          duration: a.duration,
          total_duration: a.totalDuration,
          active: a.active,
          number_of_students: a.numberOfStudents,
          comments: '',
          teachers: a.teachers,
          students: a.students,
          activity_tags: [],
        })),
      };
    }
    if (q.includes('FROM constraints WHERE project_id')) {
      return {
        rows: snapshot.constraints.map((c) => ({
          id: c.id,
          category: c.category,
          constraint_type: c.constraintType,
          weight_percentage: c.weightPercentage,
          active: c.active,
          comments: c.comments,
          payload: c.payload,
        })),
      };
    }
    if (q.includes('FROM timetable_allocations')) {
      const rows = allocations.map((a, idx) =>
        lockAct1 && idx === 0 ? { ...a, is_time_locked: true, is_space_locked: true } : a
      );
      return { rows, rowCount: rows.length };
    }
    if (q.includes('INSERT INTO timetable_jobs')) {
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };

  pool.connect = async () => ({
    query: async (sql, params = []) => {
      const q = String(sql);
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rows: [] };
      if (q.includes('UPDATE timetable_allocations')) {
        const updated = {
          ...act1,
          day_name: params[0],
          hour_name: params[1],
          room_name: params[2],
          real_rooms: JSON.parse(params[3]),
          building_name: params[4],
        };
        updatedAllocations.push(updated);
        return { rows: [updated], rowCount: 1 };
      }
      if (q.includes('SELECT * FROM timetable_allocations')) {
        return { rows: allocations, rowCount: allocations.length };
      }
      if (q.includes('SELECT result FROM timetable_jobs')) {
        return { rows: [{ result: {} }], rowCount: 1 };
      }
      if (q.includes('UPDATE timetable_jobs SET result')) {
        updatedJobResults.push(JSON.parse(params[0]));
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => {},
  });

  Object.defineProperty(redis, 'status', {
    get: () => 'ready',
    set: () => {},
    configurable: true,
  });
  redis.del = async (key) => {
    deletedCacheKeys.push(key);
    return 1;
  };
  fetQueue.add = async (name, data) => {
    enqueuedJobs.push({ name, data });
    return { id: data.jobId };
  };

  const server = app.listen(0);
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const authHeader = { Authorization: `Bearer ${token}` };

  try {
    // 1. /validate-move returns structured violations
    const vRes = await requestJson(baseUrl, `/api/jobs/${jobId}/allocations/${act1.id}/validate-move`, {
      headers: authHeader,
      body: { targetDay: 'Mon', targetHour: '09:00', targetRoom: 'R101' },
    });
    assert.equal(vRes.status, 200);
    assert.equal(vRes.json.valid, false);
    assert.ok(vRes.json.violations.length >= 2);

    // 2. /move rejects invalid move with 409
    const badMove = await requestJson(baseUrl, `/api/jobs/${jobId}/allocations/${act1.id}/move`, {
      headers: authHeader,
      body: { targetDay: 'Mon', targetHour: '09:00', targetRoom: 'R101' },
    });
    assert.equal(badMove.status, 409);

    // 3. /move succeeds on valid target slot, updates DB, and invalidates Redis cache
    const goodMove = await requestJson(baseUrl, `/api/jobs/${jobId}/allocations/${act1.id}/move`, {
      headers: authHeader,
      body: { targetDay: 'Mon', targetHour: '10:00', targetRoom: 'R103' },
    });
    assert.equal(goodMove.status, 200, JSON.stringify(goodMove.json));
    assert.equal(goodMove.json.moved, true);
    assert.equal(goodMove.json.cacheInvalidated, true);
    assert.equal(updatedAllocations.length, 1);
    assert.equal(updatedJobResults.length, 1);
    assert.deepEqual(deletedCacheKeys, [`timetable:${jobId}`]);

    // 4. /resolve-subset compiles XML with pinned locked allocation & enqueues job
    lockAct1 = true;
    const subRes = await requestJson(baseUrl, `/api/jobs/${jobId}/resolve-subset`, {
      headers: authHeader,
      body: { timeLimitSeconds: 20 },
    });
    assert.equal(subRes.status, 202);
    assert.equal(subRes.json.pinnedCount, 1);
    assert.equal(subRes.json.unlockedCount, 2);
    assert.equal(enqueuedJobs.length, 1);
    assert.ok(enqueuedJobs[0].data.rawXml.includes('ConstraintActivityPreferredStartingTime'));
    assert.ok(enqueuedJobs[0].data.rawXml.includes('ConstraintActivityPreferredRoom'));
  } finally {
    pool.query = origPoolQuery;
    pool.connect = origPoolConnect;
    delete redis.status;
    redis.del = origRedisDel;
    fetQueue.add = origQueueAdd;
    await new Promise((resolve) => server.close(resolve));
    await pool.end().catch(() => {});
  }
});
