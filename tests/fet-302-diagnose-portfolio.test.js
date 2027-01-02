'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const Module = require('node:module');
const test = require('node:test');

require('dotenv/config');
process.env.JWT_SECRET = process.env.JWT_SECRET?.trim() || 'fet-302-diagnose-harness-key';

const { pool } = require('../dist/config/db');
const { getSolverAdapter, polishScheduleRoomFit } = require('../dist/services/solverAdapter');
const { diagnoseProjectInfeasibility } = require('../dist/services/diagnoseService');
const { compareProjectVariants } = require('../dist/services/portfolioService');

function stubExternal(rel, api) {
  const resolved = require.resolve(rel);
  const m = new Module(resolved);
  m.filename = resolved;
  m.loaded = true;
  m.exports = api;
  require.cache[resolved] = m;
}

stubExternal('../dist/config/redis', {
  isRedisReady: () => false,
  withTimeout: (p) => p,
  redis: { status: 'end', ping: async () => 'PONG', quit: async () => 'OK' },
});

stubExternal('../dist/worker/fetWorker', {
  fetQueue: { add: async () => ({}), getJob: async () => null, close: async () => {} },
  startFetWorker: () => ({ close: async () => {} }),
  reconcileOrphanedRunningJobs: async () => 0,
  resolveWorkerConcurrency: () => 1,
});

const { app } = require('../dist/server');
const { signAccessToken, Roles } = require('../dist/services/authService');

const bearer = {
  Authorization: `Bearer ${signAccessToken({
    id: '00000000-0000-4000-8000-000000000302',
    email: 'planner302@test.local',
    name: 'Planner 302',
    role: Roles.ADMIN,
  })}`,
};

const pid = '30200000-0000-4000-8000-000000000001';
const jobA = '30200000-0000-4000-8000-000000000010';
const jobB = '30200000-0000-4000-8000-000000000011';

let dbHandler;
const origQuery = pool.query.bind(pool);
pool.query = async (sql, params) => dbHandler(String(sql), params || []);

let httpSrv;
let rootUrl;

test.before(async () => {
  httpSrv = http.createServer(app);
  await new Promise((ok) => httpSrv.listen(0, '127.0.0.1', ok));
  rootUrl = `http://127.0.0.1:${httpSrv.address().port}`;
});

test.after(async () => {
  httpSrv.closeAllConnections?.();
  await new Promise((ok, fail) => httpSrv.close((e) => (e ? fail(e) : ok())));
  pool.query = origQuery;
  await pool.end().catch(() => {});
});

function sendJson(method, route, payload, headers = {}) {
  return new Promise((resolve, reject) => {
    const raw = payload === undefined ? undefined : JSON.stringify(payload);
    const req = http.request(
      `${rootUrl}${route}`,
      {
        method,
        headers: {
          ...headers,
          Connection: 'close',
          ...(raw ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) } : {}),
        },
      },
      (res) => {
        let out = '';
        res.on('data', (c) => {
          out += c;
        });
        res.on('end', () => resolve({ status: res.statusCode, json: out ? JSON.parse(out) : {} }));
      }
    );
    req.on('error', reject);
    if (raw) req.write(raw);
    req.end();
  });
}

test('getSolverAdapter and polishScheduleRoomFit tighten oversized room assignments', () => {
  const caps = getSolverAdapter('fet-cl').describeCapabilities();
  assert.equal(caps.name, 'fet-cl');
  assert.equal(caps.supportsStreamingProgress, true);

  const result = polishScheduleRoomFit(
    [{ activityId: 1, day: 'Mon', hour: '08:00', room: 'Auditorium' }],
    [
      { name: 'Auditorium', capacity: 200, virtual: false },
      { name: 'Seminar-30', capacity: 30, virtual: false },
      { name: 'Tiny-10', capacity: 10, virtual: false },
    ],
    [{ fetActivityId: 1, numberOfStudents: 25 }]
  );

  assert.equal(result.improvements.length, 1);
  assert.equal(result.improvements[0].toRoom, 'Seminar-30');
  assert.equal(result.schedule[0].room, 'Seminar-30');
});

test('diagnoseProjectInfeasibility ranks relaxation candidates and conflict clusters', () => {
  const report = diagnoseProjectInfeasibility(
    {
      project: { id: pid, slug: 'diag', name: 'Diag Proj' },
      days: [{ name: 'Mon' }],
      hours: [{ name: '08:00' }, { name: '09:00' }],
      buildings: [],
      rooms: [{ name: 'R1', capacity: 30, virtual: false }],
      subjects: [{ name: 'Math' }],
      activityTags: [],
      teachers: [{ name: 'Ada', targetNumberOfHours: 2 }],
      studentSets: [{ id: 's1', level: 'YEAR', name: 'Y1', numberOfStudents: 20 }],
      activities: [
        {
          fetActivityId: 1,
          subject: 'Math',
          teachers: ['Ada'],
          students: ['Y1'],
          duration: 3,
          active: true,
        },
      ],
      constraints: [
        {
          id: 'c-soft',
          category: 'TIME',
          constraintType: 'ConstraintTeacherMaxGapsPerWeek',
          weightPercentage: 95,
          active: true,
          payload: { Teacher_Name: 'Ada', Max_Gaps: 0 },
        },
      ],
    },
    { unplacedActivityIds: [1] }
  );

  assert.equal(report.feasibleEstimate, false);
  assert.ok(report.hardBlockers.length >= 1);
  assert.deepEqual(report.bottleneckActivityIds, [1]);
  assert.ok(report.relaxationCandidates.length >= 1);
  assert.ok(report.remediationSteps.length >= 1);
});

test('POST /api/projects/:projectId/diagnose returns feasibility report from snapshot', async () => {
  dbHandler = async (sql) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.includes('FROM projects WHERE id = $1')) {
      return { rows: [{ id: pid, slug: 'diag', name: 'Diag', mode: 'Official', fet_version: '7.14.0', comments: '' }] };
    }
    if (q.includes('FROM project_days')) return { rows: [{ id: 'd1', project_id: pid, sort_order: 0, name: 'Mon', long_name: 'Monday' }] };
    if (q.includes('FROM project_hours')) return { rows: [{ id: 'h1', project_id: pid, sort_order: 0, name: '08:00', long_name: '08:00' }] };
    if (q.includes('FROM teachers')) return { rows: [{ id: 't1', project_id: pid, name: 'Ada', long_name: '', code: '', target_number_of_hours: 2, qualified_subjects: [], comments: '' }] };
    if (q.includes('FROM student_sets')) return { rows: [{ id: 's1', project_id: pid, parent_id: null, level: 'YEAR', name: 'Y1', long_name: '', number_of_students: 20, comments: '' }] };
    if (q.includes('FROM rooms')) return { rows: [{ id: 'r1', project_id: pid, building_id: null, building_name: '', name: 'R1', long_name: '', code: '', capacity: 30, is_virtual: false, sets_of_real_rooms: [], comments: '' }] };
    if (q.includes('FROM subjects')) return { rows: [{ id: 'sub1', project_id: pid, name: 'Math', long_name: '', code: '', comments: '' }] };
    if (q.includes('FROM activities')) return { rows: [{ id: 'a1', project_id: pid, fet_activity_id: 1, activity_group_id: 0, subject_name: 'Math', teachers: ['Ada'], students: ['Y1'], activity_tags: [], duration: 1, total_duration: 1, number_of_students: 20, active: true, comments: '' }] };
    if (q.includes('FROM timetable_jobs')) return { rows: [] };
    return { rows: [] };
  };

  const resp = await sendJson('POST', `/api/projects/${pid}/diagnose`, {}, bearer);
  assert.equal(resp.status, 200);
  assert.equal(resp.json.feasibleEstimate, true);
});

test('GET /api/projects/:projectId/jobs/compare ranks variants by TQI and softConflictWeight', async () => {
  const pure = compareProjectVariants({
    days: ['Mon'],
    hours: ['08:00', '09:00', '10:00'],
    roomCount: 2,
    teachers: ['Ada'],
    studentSets: ['Y1'],
    variants: [
      {
        jobId: jobA,
        softConflictWeight: 12,
        isLocked: false,
        createdAt: '2026-12-12T00:00:00Z',
        allocations: [
          { day: 'Mon', hour: '08:00', room: 'R1', teachers: ['Ada'], students: ['Y1'], duration: 1 },
          { day: 'Mon', hour: '10:00', room: 'R1', teachers: ['Ada'], students: ['Y1'], duration: 1 },
        ],
      },
      {
        jobId: jobB,
        softConflictWeight: 0,
        isLocked: false,
        createdAt: '2026-12-12T01:00:00Z',
        allocations: [
          { day: 'Mon', hour: '08:00', room: 'R1', teachers: ['Ada'], students: ['Y1'], duration: 1 },
          { day: 'Mon', hour: '09:00', room: 'R2', teachers: ['Ada'], students: ['Y1'], duration: 1 },
        ],
      },
    ],
  });
  assert.equal(pure.recommendedJobId, jobB);
  assert.equal(pure.variants[0].rank, 1);

  dbHandler = async (sql) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.includes('FROM projects WHERE id = $1')) {
      return { rows: [{ id: pid, slug: 'cmp', name: 'Compare', mode: 'Official' }] };
    }
    if (q.includes('FROM timetable_jobs')) {
      return {
        rows: [
          { id: jobA, result: { totalActivities: 2, schedule: [{ activityId: 1, day: 'Mon', hour: '08:00' }, { activityId: 2, day: 'Mon', hour: '09:00' }], softConflicts: { raw: 'validated', violations: [] } }, soft_conflict_weight: '12', is_locked: false, created_at: '2026-12-12T00:00:00Z' },
          { id: jobB, result: { totalActivities: 2, schedule: [{ activityId: 1, day: 'Mon', hour: '08:00' }, { activityId: 2, day: 'Mon', hour: '09:00' }], softConflicts: { raw: 'validated', violations: [] } }, soft_conflict_weight: '0', is_locked: false, created_at: '2026-12-12T01:00:00Z' },
        ],
      };
    }
    if (q.includes('FROM timetable_allocations')) {
      return {
        rows: [
          { job_id: jobA, day_name: 'Mon', hour_name: '08:00', room_name: 'R1', teachers: ['Ada'], students: ['Y1'], duration: 1 },
          { job_id: jobA, day_name: 'Mon', hour_name: '10:00', room_name: 'R1', teachers: ['Ada'], students: ['Y1'], duration: 1 },
          { job_id: jobB, day_name: 'Mon', hour_name: '08:00', room_name: 'R1', teachers: ['Ada'], students: ['Y1'], duration: 1 },
          { job_id: jobB, day_name: 'Mon', hour_name: '09:00', room_name: 'R2', teachers: ['Ada'], students: ['Y1'], duration: 1 },
        ],
      };
    }
    if (q.includes('FROM project_days')) return { rows: [{ name: 'Mon' }] };
    if (q.includes('FROM project_hours')) return { rows: [{ name: '08:00' }, { name: '09:00' }, { name: '10:00' }] };
    if (q.includes('FROM rooms')) return { rows: [{ name: 'R1' }, { name: 'R2' }] };
    if (q.includes('FROM teachers')) return { rows: [{ name: 'Ada' }] };
    if (q.includes('FROM student_sets')) return { rows: [{ name: 'Y1' }] };
    return { rows: [] };
  };

  const resp = await sendJson('GET', `/api/projects/${pid}/jobs/compare`, undefined, bearer);
  assert.equal(resp.status, 200);
  assert.equal(resp.json.recommendedJobId, jobB);
  assert.equal(resp.json.count, 2);
});
