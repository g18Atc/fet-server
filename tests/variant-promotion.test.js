'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const Module = require('node:module');
const test = require('node:test');

require('dotenv/config');
process.env.JWT_SECRET = process.env.JWT_SECRET?.trim() || 'fet-variant-promote-test-key';

const { pool } = require('../dist/config/db');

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

function authHeader(role, orgId = '11111111-1111-4111-8111-111111111111', id = '00000000-0000-4000-8000-000000000901') {
  return {
    Authorization: `Bearer ${signAccessToken({
      id,
      email: `${role.toLowerCase()}@promote.test`,
      name: `User ${role}`,
      role,
      organizationId: orgId,
    })}`,
  };
}

const orgA = '11111111-1111-4111-8111-111111111111';
const orgB = '22222222-2222-4222-8222-222222222222';
const projectId = '40100000-0000-4000-8000-000000000001';
const otherProjectId = '40100000-0000-4000-8000-000000000099';
const job1 = '40100000-0000-4000-8000-000000000010';
const job2 = '40100000-0000-4000-8000-000000000011';
const runningJob = '40100000-0000-4000-8000-000000000012';
const orphanJob = '40100000-0000-4000-8000-000000000013';

let dbHandler;
const origQuery = pool.query.bind(pool);
const origConnect = pool.connect.bind(pool);
pool.query = async (sql, params) => dbHandler(String(sql), params || []);
pool.connect = async () => ({
  query: async (sql, params) => dbHandler(String(sql), params || []),
  release: () => {},
});

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  pool.query = origQuery;
  pool.connect = origConnect;
  await pool.end().catch(() => {});
});

function send(method, route, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      `${baseUrl}${route}`,
      {
        method,
        headers: {
          ...headers,
          Connection: 'close',
          ...(payload
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, json: data ? JSON.parse(data) : {} }));
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('POST /api/jobs/:jobId/promote enforces RBAC, UUID validation, and 404/409 guards', async () => {
  dbHandler = async (sql, params) => {
    if (sql.includes('FROM projects')) {
      return {
        rows:
          params[0] === projectId
            ? [{ id: projectId, slug: 'test-proj', organization_id: orgA }]
            : params[0] === otherProjectId
              ? [{ id: otherProjectId, slug: 'other-proj', organization_id: orgA }]
              : [],
      };
    }
    if (sql.includes('FROM timetable_jobs WHERE id = $1')) {
      if (params[0] === runningJob) {
        return { rows: [{ id: runningJob, project_id: projectId, status: 'RUNNING', is_active: false }] };
      }
      if (params[0] === orphanJob) {
        return { rows: [{ id: orphanJob, project_id: null, status: 'DONE', is_active: false }] };
      }
      if (params[0] === job1) {
        return { rows: [{ id: job1, project_id: projectId, status: 'DONE', is_active: false }] };
      }
      return { rows: [] };
    }
    if (sql.includes('FROM organization_members')) return { rows: [] };
    return { rows: [] };
  };

  const viewerRes = await send('POST', `/api/jobs/${job1}/promote`, {}, authHeader(Roles.VIEWER));
  assert.equal(viewerRes.status, 403);

  const badUuid = await send('POST', '/api/jobs/not-a-uuid/promote', {}, authHeader(Roles.ADMIN));
  assert.equal(badUuid.status, 400);

  const missingRes = await send(
    'POST',
    '/api/jobs/40100000-0000-4000-8000-000000000404/promote',
    {},
    authHeader(Roles.SCHEDULER)
  );
  assert.equal(missingRes.status, 404);

  const orphanRes = await send('POST', `/api/jobs/${orphanJob}/promote`, {}, authHeader(Roles.ADMIN));
  assert.equal(orphanRes.status, 400);

  const mismatchRes = await send(
    'POST',
    `/api/jobs/${job1}/promote`,
    { projectId: otherProjectId },
    authHeader(Roles.ADMIN)
  );
  assert.equal(mismatchRes.status, 409);

  const crossTenantRes = await send(
    'POST',
    `/api/jobs/${job1}/promote`,
    { projectId },
    authHeader(Roles.SCHEDULER, orgB, '00000000-0000-4000-8000-000000000999')
  );
  assert.equal(crossTenantRes.status, 403);

  const runningRes = await send('POST', `/api/jobs/${runningJob}/promote`, {}, authHeader(Roles.ADMIN));
  assert.equal(runningRes.status, 409);
});

test('POST /api/jobs/:jobId/promote atomically updates active job and jobs/latest reflect it', async () => {
  const txSteps = [];
  const jobs = new Map([
    [
      job1,
      {
        id: job1,
        project_id: projectId,
        status: 'DONE',
        error: null,
        time_limit_seconds: 60,
        soft_conflict_weight: '34.74',
        is_locked: false,
        is_active: true,
        promoted_at: new Date('2027-01-01T10:00:00.000Z'),
        rooms_used: 4,
        placed_activities: 42,
        created_at: new Date('2027-01-01T09:00:00.000Z'),
        updated_at: new Date('2027-01-01T10:00:00.000Z'),
      },
    ],
    [
      job2,
      {
        id: job2,
        project_id: projectId,
        status: 'DONE',
        error: null,
        time_limit_seconds: 60,
        soft_conflict_weight: '33.70',
        is_locked: false,
        is_active: false,
        promoted_at: null,
        rooms_used: 5,
        placed_activities: 42,
        created_at: new Date('2027-01-01T09:30:00.000Z'),
        updated_at: new Date('2027-01-01T09:45:00.000Z'),
      },
    ],
  ]);

  dbHandler = async (sql, params) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      txSteps.push(sql);
      return { rows: [] };
    }
    if (sql.includes('FROM projects')) {
      return { rows: [{ id: projectId, slug: 'test-proj', organization_id: orgA }] };
    }
    if (sql.includes('FROM timetable_jobs WHERE id = $1')) {
      const row = jobs.get(params[0]);
      return { rows: row ? [row] : [] };
    }
    if (sql.includes('SET is_active = FALSE')) {
      txSteps.push('DEACTIVATE_OTHERS');
      for (const row of jobs.values()) {
        if (row.project_id === params[0] && row.id !== params[1]) {
          row.is_active = false;
        }
      }
      return { rows: [] };
    }
    if (sql.includes('SET is_active = TRUE')) {
      txSteps.push('ACTIVATE_TARGET');
      const now = new Date('2027-01-02T09:55:00.000Z');
      const row = jobs.get(params[0]);
      row.is_active = true;
      row.promoted_at = now;
      row.updated_at = now;
      return { rows: [{ promoted_at: now }] };
    }
    if (sql.includes('COUNT(DISTINCT NULLIF(TRIM(room_name)')) {
      return { rows: Array.from(jobs.values()) };
    }
    if (sql.includes("FROM timetable_jobs") && sql.includes("status = 'DONE'") && sql.includes('LIMIT 1')) {
      assert.match(sql, /ORDER BY is_active DESC, promoted_at DESC NULLS LAST, updated_at DESC/);
      const sorted = Array.from(jobs.values()).sort((a, b) => Number(b.is_active) - Number(a.is_active));
      return { rows: sorted.slice(0, 1) };
    }
    return { rows: [] };
  };

  jobs.get(job2).result = {
    totalActivities: 42,
    schedule: Array.from({length:42}, (_, i) => ({activityId:i+1, day:'Monday', hour:'08:00'})),
    softConflicts: {raw:'Total soft conflicts: 0', violations:[]}
  };
  const complete = jobs.get(job2).result;
  jobs.get(job2).result = {...complete, totalActivities:589};
  const rejected = await send('POST', `/api/jobs/${job2}/promote`, {projectId}, authHeader(Roles.SCHEDULER));
  assert.equal(rejected.status, 409);
  assert.equal(jobs.get(job1).is_active, true);
  jobs.get(job2).result = complete;
  txSteps.length = 0;

  const promoteRes = await send(
    'POST',
    `/api/jobs/${job2}/promote`,
    { projectId, variantIndex: 2 },
    authHeader(Roles.SCHEDULER)
  );
  assert.equal(promoteRes.status, 200);
  assert.equal(promoteRes.json.projectId, projectId);
  assert.equal(promoteRes.json.activeJobId, job2);
  assert.equal(promoteRes.json.activeVariantIndex, 2);
  assert.equal(promoteRes.json.promotedAt, '2027-01-02T09:55:00.000Z');
  assert.deepEqual(txSteps, ['BEGIN', 'DEACTIVATE_OTHERS', 'ACTIVATE_TARGET', 'COMMIT']);

  const jobsRes = await send('GET', `/api/projects/${projectId}/jobs`, undefined, authHeader(Roles.VIEWER));
  assert.equal(jobsRes.status, 200);
  const v1 = jobsRes.json.jobs.find((j) => j.jobId === job1);
  const v2 = jobsRes.json.jobs.find((j) => j.jobId === job2);
  assert.equal(v1.isActive, false);
  assert.equal(v1.roomsUsed, 4);
  assert.equal(v1.placedActivities, 42);
  assert.equal(v2.isActive, true);
  assert.equal(v2.roomsUsed, 5);
  assert.equal(v2.promotedAt, '2027-01-02T09:55:00.000Z');

  const latestRes = await send(
    'GET',
    `/api/projects/${projectId}/timetable/latest`,
    undefined,
    authHeader(Roles.VIEWER)
  );
  assert.equal(latestRes.status, 200);
  assert.equal(latestRes.json.jobId, job2);
  assert.equal(latestRes.json.isActive, true);
  assert.equal(latestRes.json.promotedAt, '2027-01-02T09:55:00.000Z');
});
