'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createHmac } = require('crypto');
const Module = require('node:module');
const test = require('node:test');
const { pool } = require('../dist/config/db');

function stubModule(modulePath, exports) {
  const stub = new Module(modulePath);
  stub.filename = modulePath;
  stub.loaded = true;
  stub.exports = exports;
  require.cache[modulePath] = stub;
}

// Load dotenv (JWT_SECRET) before signing tokens, then stub external clients
// before requiring dist/server so the server module uses stubs (no ioredis handles).
require('dotenv/config');
process.env.JWT_SECRET = process.env.JWT_SECRET?.trim() || 'fet-303-test-secret';

stubModule(require.resolve('../dist/config/redis'), {
  isRedisReady: () => false,
  withTimeout: (promise) => promise,
});
stubModule(require.resolve('../dist/worker/fetWorker'), {
  fetQueue: { add: async () => ({}), getJob: async () => null, close: async () => {} },
  startFetWorker: () => ({ close: async () => {} }),
  reconcileOrphanedRunningJobs: async () => 0,
});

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
let connectHandler;
const originalQuery = pool.query.bind(pool);
const originalConnect = pool.connect.bind(pool);

pool.query = async (sql, params) => queryHandler(String(sql), params || []);
pool.connect = async () => {
  const client = {
    query: async (sql, params) => {
      return connectHandler ? connectHandler(String(sql), params || []) : { rows: [], rowCount: 0 };
    },
    release: async () => {},
  };
  return client;
};

let server;
let baseUrl;

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use(apiApp);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  try { server.closeAllConnections?.(); } catch {}
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  pool.query = originalQuery;
  pool.connect = originalConnect;
  await pool.end().catch(() => {});
});

function request(path, opts = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${baseUrl}${path}`);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: opts.method ?? 'GET',
      headers: { ...opts.headers, Connection: 'close' },
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text: async () => data,
          json: async () => (data ? JSON.parse(data) : {}),
        });
      });
    });
    req.on('error', reject);
    if (opts.body) req.write(JSON.stringify(opts.body));
    req.end();
  });
}

function normSql(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

test('GET /api/jobs/:jobId/analytics returns KPIs and TQI', async () => {
  queryHandler = async (sql, params) => {
    const text = normSql(sql);
    if (text.includes('FROM timetable_jobs WHERE id = $1')) {
      return { rows: [{ id: jobId, project_id: projectId, status: 'DONE', soft_conflict_weight: null }] };
    }
    if (text.includes('FROM timetable_allocations WHERE job_id = $1')) {
      return {
        rows: [
          {
            id: 'a1',
            fet_activity_id: 1,
            day_name: 'Monday',
            hour_name: '08:00',
            room_name: 'Room 101',
            building_name: 'Main',
            subject_name: 'Math',
            teachers: ['Ada'],
            students: ['Year 1'],
            activity_tags: [],
            duration: 1,
            is_time_locked: false,
            is_space_locked: false,
          },
          {
            id: 'a2',
            fet_activity_id: 2,
            day_name: 'Monday',
            hour_name: '09:00',
            room_name: 'Room 102',
            building_name: 'Main',
            subject_name: 'Physics',
            teachers: ['Ada'],
            students: ['Year 1'],
            activity_tags: [],
            duration: 1,
            is_time_locked: false,
            is_space_locked: false,
          },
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
  connectHandler = async () => ({ rows: [], rowCount: 0 });

  const start = Date.now();
  const res = await request(`/api/jobs/${jobId}/analytics`, { headers: adminBearer });
  const elapsed = Date.now() - start;

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.jobId, jobId);
  assert.equal(body.projectId, projectId);
  assert.equal(body.status, 'DONE');
  assert.ok(body.computedAt);
  assert.ok(Array.isArray(body.roomOccupancy.days));
  assert.ok(Array.isArray(body.roomOccupancy.hours));
  assert.ok(body.roomOccupancy.matrix);
  assert.equal(body.roomOccupancy.totalSlots, 2 * 2 * 2);
  assert.equal(body.roomOccupancy.usedSlots, 2);
  assert.equal(body.roomOccupancy.unusedSlots, 6);
  assert.ok(body.teacherWorkload.perTeacher);
  assert.equal(body.teacherWorkload.teacherCount, 2);
  assert.equal(body.studentGaps.totalGaps, 0);
  assert.ok(body.qualityIndex >= 0 && body.qualityIndex <= 100);
  // Performance assertion: well under 100ms for this small set
  assert.ok(elapsed < 100, `analytics took ${elapsed}ms`);
});

test('GET /api/jobs/:jobId/analytics returns 404 for missing job', async () => {
  queryHandler = async () => ({ rows: [] });
  const res = await request(`/api/jobs/${jobId}/analytics`, { headers: adminBearer });
  assert.equal(res.status, 404);
});

test('GET /api/projects/:id/calendar/teacher/:name.ics returns valid feed', async () => {
  const name = 'Ada';
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const secret = process.env.JWT_SECRET || '';
  const message = `${projectId}:teacher:${name}:${exp}`;
  const token = createHmac('sha256', secret).update(message).digest('base64url');

  queryHandler = async (sql, params) => {
    const text = normSql(sql);
    if (text.includes('FROM projects WHERE id = $1')) {
      return { rows: [{ id: projectId, slug: 'fall-2026-cs', name: 'Fall 2026 CS', mode: 'Official', fet_version: '7.14.0', comments: '', source: 'api', organization_id: null }] };
    }
    if (text.includes('FROM timetable_jobs WHERE project_id = $1 AND status = \'DONE\'')) {
      return { rows: [{ id: jobId }] };
    }
    if (text.includes('FROM timetable_allocations WHERE job_id = $1')) {
      return {
        rows: [
          {
            id: 'a1',
            fet_activity_id: 1,
            day_name: 'Monday',
            hour_name: '08:00',
            room_name: 'Room 101',
            subject_name: 'Math',
            teachers: ['Ada'],
            students: ['Year 1'],
            activity_tags: [],
            duration: 1,
          },
        ],
      };
    }
    throw new Error(`Unexpected SQL in calendar test: ${sql}`);
  };
  connectHandler = async () => ({ rows: [], rowCount: 0 });

  const res = await request(
    `/api/projects/${projectId}/calendar/teacher/${encodeURIComponent(name)}.ics?exp=${exp}&token=${encodeURIComponent(token)}`
  );
  assert.equal(res.status, 200);
  assert.ok(String(res.headers['content-type']).includes('text/calendar'));
  const text = await res.text();
  assert.ok(text.startsWith('BEGIN:VCALENDAR'));
  assert.ok(text.includes('END:VCALENDAR'));
  assert.ok(text.includes('BEGIN:VEVENT'));
  assert.ok(text.includes('SUMMARY:Math'));
  assert.ok(text.includes('LOCATION:Room 101'));
  assert.ok(text.includes('RRULE:FREQ=WEEKLY;COUNT=8'));
});

test('GET calendar feed returns 401 for invalid token', async () => {
  const res = await request(
    `/api/projects/${projectId}/calendar/teacher/Ada.ics?exp=${Math.floor(Date.now() / 1000) + 3600}&token=invalid`
  );
  assert.equal(res.status, 401);
});

test('GET calendar feed returns 401 for expired token', async () => {
  const secret = process.env.JWT_SECRET || '';
  const exp = Math.floor(Date.now() / 1000) - 3600;
  const message = `${projectId}:teacher:Ada:${exp}`;
  const token = createHmac('sha256', secret).update(message).digest('base64url');
  const res = await request(
    `/api/projects/${projectId}/calendar/teacher/Ada.ics?exp=${exp}&token=${encodeURIComponent(token)}`
  );
  assert.equal(res.status, 401);
});

test('GET calendar feed returns 400 for invalid type', async () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const secret = process.env.JWT_SECRET || '';
  const message = `${projectId}:bogus:Ada:${exp}`;
  const token = createHmac('sha256', secret).update(message).digest('base64url');
  const res = await request(
    `/api/projects/${projectId}/calendar/bogus/Ada.ics?exp=${exp}&token=${encodeURIComponent(token)}`
  );
  assert.equal(res.status, 400);
});

test('GET calendar feed returns 404 for unknown project', async () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const secret = process.env.JWT_SECRET || '';
  const message = `00000000-0000-0000-0000-000000000000:teacher:Ada:${exp}`;
  const token = createHmac('sha256', secret).update(message).digest('base64url');
  queryHandler = async () => ({ rows: [] });
  const res = await request(
    `/api/projects/00000000-0000-0000-0000-000000000000/calendar/teacher/Ada.ics?exp=${exp}&token=${encodeURIComponent(token)}`
  );
  assert.equal(res.status, 404);
});
