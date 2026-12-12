'use strict';

const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const http = require('node:http');
const Module = require('node:module');
const test = require('node:test');

require('dotenv/config');
process.env.JWT_SECRET = process.env.JWT_SECRET?.trim() || 'fet-303-test-secret';

const { pool } = require('../dist/config/db');

function installTestStubs() {
  const stubs = [
    ['../dist/config/redis', { isRedisReady: () => false, withTimeout: (p) => p }],
    [
      '../dist/worker/fetWorker',
      {
        fetQueue: { add: async () => ({}), getJob: async () => null, close: async () => {} },
        startFetWorker: () => ({ close: async () => {} }),
        reconcileOrphanedRunningJobs: async () => 0,
      },
    ],
  ];
  for (const [relPath, exportsObj] of stubs) {
    const resolved = require.resolve(relPath);
    const mod = new Module(resolved);
    mod.filename = resolved;
    mod.loaded = true;
    mod.exports = exportsObj;
    require.cache[resolved] = mod;
  }
}

installTestStubs();

const { app: apiApp } = require('../dist/server');
const { signAccessToken, Roles } = require('../dist/services/authService');

const adminBearer = {
  Authorization: `Bearer ${signAccessToken({
    id: '00000000-0000-4000-8000-000000000001',
    email: 'admin@test.local',
    name: 'Test Admin',
    role: Roles.ADMIN,
  })}`,
};

const jobId = '50000000-0000-4000-8000-000000000002';
const projectId = '10000000-0000-4000-8000-000000000001';

let queryHandler;
const originalQuery = pool.query.bind(pool);
const originalConnect = pool.connect.bind(pool);

pool.query = async (sql, params) => queryHandler(String(sql), params || []);
pool.connect = async () => ({
  query: async () => ({ rows: [], rowCount: 0 }),
  release: async () => {},
});

let httpServer;
let origin;

test.before(async () => {
  httpServer = http.createServer(apiApp);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${httpServer.address().port}`;
});

test.after(async () => {
  try {
    httpServer.closeAllConnections?.();
  } catch {
    // Ignore closeAllConnections unavailability on older runtimes
  }
  await new Promise((resolve, reject) =>
    httpServer.close((err) => (err ? reject(err) : resolve()))
  );
  pool.query = originalQuery;
  pool.connect = originalConnect;
  await pool.end().catch(() => {});
});

function callApi(urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${origin}${urlPath}`,
      { method: 'GET', headers: { ...headers, Connection: 'close' } },
      (res) => {
        let text = '';
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            json: () => (text ? JSON.parse(text) : {}),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function normalizeSql(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

function makeAllocation(id, fetActivityId, hour, room, subject) {
  return {
    id,
    fet_activity_id: fetActivityId,
    day_name: 'Monday',
    hour_name: hour,
    room_name: room,
    building_name: 'Main',
    subject_name: subject,
    teachers: ['Ada'],
    students: ['Year 1'],
    activity_tags: [],
    duration: 1,
    is_time_locked: false,
    is_space_locked: false,
  };
}

function calendarUrl({
  project = projectId,
  type = 'teacher',
  name = 'Ada',
  exp = Math.floor(Date.now() / 1000) + 3600,
  token,
}) {
  const sig =
    token ??
    createHmac('sha256', process.env.JWT_SECRET)
      .update(`${project}:${type}:${name}:${exp}`)
      .digest('base64url');
  return `/api/projects/${project}/calendar/${type}/${encodeURIComponent(name)}.ics?exp=${exp}&token=${encodeURIComponent(sig)}`;
}

const calendarProject = {
  id: projectId,
  slug: 'fall-2026-cs',
  name: 'Fall 2026 CS',
  mode: 'Official',
  fet_version: '7.14.0',
  comments: '',
  source: 'api',
  organization_id: null,
};

function calendarQueryHandler(projectRows = [calendarProject]) {
  return async (sql) => {
    const text = normalizeSql(sql);
    if (text.includes('FROM projects WHERE id = $1')) return { rows: projectRows };
    if (text.includes("FROM timetable_jobs WHERE project_id = $1 AND status = 'DONE'")) {
      return { rows: [{ id: jobId }] };
    }
    if (text.includes('FROM timetable_allocations WHERE job_id = $1')) {
      return {
        rows: [makeAllocation('a1', 1, '08:00', 'Room 101', 'Math')],
      };
    }
    throw new Error(`Unexpected SQL in calendar test: ${sql}`);
  };
}

test('GET /api/jobs/:jobId/analytics returns KPIs and TQI', async () => {
  queryHandler = async (sql) => {
    const text = normalizeSql(sql);
    if (text.includes('FROM timetable_jobs WHERE id = $1')) {
      return {
        rows: [{ id: jobId, project_id: projectId, status: 'DONE', soft_conflict_weight: null }],
      };
    }
    if (text.includes('FROM timetable_allocations WHERE job_id = $1')) {
      return {
        rows: [
          makeAllocation('a1', 1, '08:00', 'Room 101', 'Math'),
          makeAllocation('a2', 2, '09:00', 'Room 102', 'Physics'),
        ],
      };
    }
    if (text.includes('FROM project_days WHERE project_id = $1')) {
      return { rows: [{ name: 'Monday', sort_order: 0 }, { name: 'Tuesday', sort_order: 1 }] };
    }
    if (text.includes('FROM project_hours WHERE project_id = $1')) {
      return { rows: [{ name: '08:00', sort_order: 0 }, { name: '09:00', sort_order: 1 }] };
    }
    if (text.includes('FROM rooms WHERE project_id = $1')) {
      return { rows: [{ name: 'Room 101' }, { name: 'Room 102' }] };
    }
    if (text.includes('FROM teachers WHERE project_id = $1')) {
      return { rows: [{ id: 't1', name: 'Ada' }, { id: 't2', name: 'Bob' }] };
    }
    if (text.includes('FROM student_sets WHERE project_id = $1')) {
      return { rows: [{ name: 'Year 1', level: 'YEAR' }] };
    }
    throw new Error(`Unexpected SQL in analytics test: ${sql}`);
  };

  const res = await callApi(`/api/jobs/${jobId}/analytics`, adminBearer);
  const body = res.json();

  assert.equal(res.status, 200);
  assert.equal(body.jobId, jobId);
  assert.equal(body.projectId, projectId);
  assert.equal(body.status, 'DONE');
  assert.ok(body.computedAt);
  assert.ok(Array.isArray(body.roomOccupancy.days));
  assert.ok(Array.isArray(body.roomOccupancy.hours));
  assert.ok(body.roomOccupancy.matrix);
  assert.equal(body.roomOccupancy.totalSlots, 8);
  assert.equal(body.roomOccupancy.usedSlots, 2);
  assert.equal(body.roomOccupancy.unusedSlots, 6);
  assert.ok(body.teacherWorkload.perTeacher);
  assert.equal(body.teacherWorkload.teacherCount, 2);
  assert.equal(body.studentGaps.totalGaps, 0);
  assert.ok(body.qualityIndex >= 0 && body.qualityIndex <= 100);
});

test('GET /api/jobs/:jobId/analytics returns 404 for missing job', async () => {
  queryHandler = async () => ({ rows: [] });
  const res = await callApi(`/api/jobs/${jobId}/analytics`, adminBearer);
  assert.equal(res.status, 404);
});

test('GET /api/projects/:id/calendar/teacher/:name.ics returns valid feed', async () => {
  queryHandler = calendarQueryHandler();

  const res = await callApi(calendarUrl({}));
  assert.equal(res.status, 200);
  assert.ok(String(res.headers['content-type']).includes('text/calendar'));
  assert.ok(res.text.startsWith('BEGIN:VCALENDAR'));
  assert.ok(res.text.includes('END:VCALENDAR'));
  assert.ok(res.text.includes('BEGIN:VEVENT'));
  assert.ok(res.text.includes('SUMMARY:Math'));
  assert.ok(res.text.includes('LOCATION:Room 101'));
  assert.ok(res.text.includes('RRULE:FREQ=WEEKLY;COUNT=8'));
});

test('GET calendar feed returns 401 for invalid token', async () => {
  const res = await callApi(calendarUrl({ token: 'invalid' }));
  assert.equal(res.status, 401);
});

test('GET calendar feed returns 401 for expired token', async () => {
  const exp = Math.floor(Date.now() / 1000) - 3600;
  const res = await callApi(calendarUrl({ exp }));
  assert.equal(res.status, 401);
});

test('GET calendar feed returns 400 for invalid type', async () => {
  const res = await callApi(calendarUrl({ type: 'bogus' }));
  assert.equal(res.status, 400);
});

test('GET calendar feed returns 404 for unknown project', async () => {
  const unknownProject = '00000000-0000-0000-0000-000000000000';
  queryHandler = async () => ({ rows: [] });
  const res = await callApi(calendarUrl({ project: unknownProject }));
  assert.equal(res.status, 404);
});
