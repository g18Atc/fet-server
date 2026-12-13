'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

require('dotenv/config');
process.env.JWT_SECRET = process.env.JWT_SECRET?.trim() || 'fet-204-test-harness-key';

const { pool } = require('../dist/config/db');
const { renderPrometheusMetrics, recordSolveOutcome } = require('../dist/config/metrics');
const { resolveWorkerConcurrency } = require('../dist/worker/workerConfig');
const { verifyArchiveSha256 } = require('../scripts/install-fet');

function registerStub(relPath, exportsObj) {
  const id = require.resolve(relPath);
  const mod = new Module(id);
  mod.filename = id;
  mod.loaded = true;
  mod.exports = exportsObj;
  require.cache[id] = mod;
}

// Stub Redis & BullMQ before loading express server so no live sockets/handles open
registerStub('../dist/config/redis', {
  isRedisReady: () => false,
  withTimeout: (p) => p,
  redis: { status: 'end', ping: async () => 'PONG', quit: async () => 'OK' },
});

registerStub('../dist/worker/fetWorker', {
  fetQueue: {
    add: async () => ({}),
    getJob: async () => null,
    getJobCounts: async () => ({ waiting: 2, active: 1, completed: 5, failed: 0 }),
    close: async () => {},
  },
  startFetWorker: () => ({ close: async () => {} }),
  reconcileOrphanedRunningJobs: async () => 0,
  resolveWorkerConcurrency,
});

const { app: expressApp } = require('../dist/server');
const { signAccessToken, Roles } = require('../dist/services/authService');

const adminHeader = {
  Authorization: `Bearer ${signAccessToken({
    id: '00000000-0000-4000-8000-000000000204',
    email: 'ops@test.local',
    name: 'Ops Admin',
    role: Roles.ADMIN,
  })}`,
};

const sampleProjectId = '20400000-0000-4000-8000-000000000001';
const sampleJobId = '20400000-0000-4000-8000-000000000002';

const SAMPLE_CONSTRAINT_ROW = {
  id: 'c1',
  project_id: sampleProjectId,
  category: 'TIME',
  constraint_type: 'ConstraintTeacherMaxHoursDaily',
  weight_percentage: '100',
  active: true,
  payload: { Teacher_Name: 'Ada', Maximum_Hours_Daily: 4 },
  comments: 'Faculty cap',
  created_at: new Date().toISOString(),
};

const SAMPLE_ALLOC_ROW = {
  id: 'al1',
  fet_activity_id: 10,
  day_name: 'Tuesday',
  hour_name: '10:00',
  room_name: 'Lab-2',
  real_rooms: [],
  building_name: 'CS',
  subject_name: 'Networks Lab',
  teachers: ['Bob'],
  students: ['Y3'],
  activity_tags: ['Lab'],
  duration: 2,
  is_time_locked: false,
  is_space_locked: false,
};

let sqlResponder;
const realPoolQuery = pool.query.bind(pool);
pool.query = async (sql, params) => sqlResponder(String(sql), params || []);

let srv;
let base;

test.before(async () => {
  srv = http.createServer(expressApp);
  await new Promise((done) => srv.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${srv.address().port}`;
});

test.after(async () => {
  srv.closeAllConnections?.();
  await new Promise((done, fail) => srv.close((e) => (e ? fail(e) : done())));
  pool.query = realPoolQuery;
  await pool.end().catch(() => {});
});

function getJsonOrText(routePath, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${base}${routePath}`,
      { method: 'GET', headers: { ...extraHeaders, Connection: 'close' } },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, body });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('resolveWorkerConcurrency clamps invalid and out-of-range values safely', () => {
  assert.equal(resolveWorkerConcurrency(undefined), 1);
  assert.equal(resolveWorkerConcurrency('invalid'), 1);
  assert.equal(resolveWorkerConcurrency('0'), 1);
  assert.equal(resolveWorkerConcurrency('999'), Math.max(1, os.cpus().length));
});

test('GET /api/projects/:projectId/constraints supports optional pagination and search', async () => {
  const captured = [];
  sqlResponder = async (sql, params) => {
    const clean = sql.replace(/\s+/g, ' ').trim();
    captured.push({ clean, params });
    if (clean.includes('FROM projects WHERE id = $1')) {
      return {
        rows: [{ id: sampleProjectId, slug: 'ops-proj', name: 'Ops Project', mode: 'Official' }],
      };
    }
    if (clean.includes('COUNT(*)::int AS total FROM constraints')) {
      return { rows: [{ total: 3 }] };
    }
    if (clean.includes('FROM constraints WHERE')) {
      return { rows: [SAMPLE_CONSTRAINT_ROW] };
    }
    throw new Error(`Unexpected SQL: ${clean}`);
  };

  const resp = await getJsonOrText(
    `/api/projects/${sampleProjectId}/constraints?limit=1&offset=1&search=Teacher`,
    adminHeader
  );
  assert.equal(resp.status, 200);
  const payload = JSON.parse(resp.body);
  assert.equal(payload.count, 3);
  assert.deepEqual(payload.pagination, { limit: 1, offset: 1, total: 3 });
  assert.equal(payload.constraints.length, 1);
  assert.ok(captured.some((c) => c.clean.includes('LIMIT $3 OFFSET $4')));
});

test('GET /api/jobs/:jobId/allocations supports optional pagination and search', async () => {
  sqlResponder = async (sql) => {
    const clean = sql.replace(/\s+/g, ' ').trim();
    if (clean.includes('COUNT(*)::int AS total FROM timetable_allocations')) {
      return { rows: [{ total: 4 }] };
    }
    if (clean.includes('FROM timetable_allocations WHERE')) {
      return { rows: [SAMPLE_ALLOC_ROW] };
    }
    throw new Error(`Unexpected SQL: ${clean}`);
  };

  const resp = await getJsonOrText(
    `/api/jobs/${sampleJobId}/allocations?limit=1&offset=0&search=Lab`,
    adminHeader
  );
  assert.equal(resp.status, 200);
  const payload = JSON.parse(resp.body);
  assert.equal(payload.count, 4);
  assert.deepEqual(payload.pagination, { limit: 1, offset: 0, total: 4 });
  assert.equal(payload.allocations[0].room, 'Lab-2');
});

test('GET /metrics exposes Prometheus counters and X-Request-Id header', async () => {
  recordSolveOutcome('DONE', 2.5, 0);
  const metricsText = renderPrometheusMetrics({ waiting: 2, active: 1, completed: 5, failed: 0 });
  assert.ok(metricsText.includes('fet_jobs_completed_total{status="DONE"}'));
  assert.ok(metricsText.includes('fet_queue_depth{state="waiting"} 2'));

  const resp = await getJsonOrText('/metrics');
  assert.equal(resp.status, 200);
  assert.ok(String(resp.headers['content-type']).includes('text/plain'));
  assert.ok(resp.headers['x-request-id']);
  assert.ok(resp.body.includes('fet_http_requests_total'));
});

test('verifyArchiveSha256 validates matching checksum and rejects mismatches', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fet-sha-'));
  const file = path.join(dir, 'sample.tar.xz');
  try {
    const data = Buffer.from('deterministic-fet-binary-content');
    await fs.writeFile(file, data);
    const digest = createHash('sha256').update(data).digest('hex');

    await verifyArchiveSha256(file, digest);
    await assert.rejects(() => verifyArchiveSha256(file, 'a'.repeat(64)), /SHA-256 mismatch/);
    await assert.rejects(() => verifyArchiveSha256(file, 'not-hex'), /valid 64-character hex/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
