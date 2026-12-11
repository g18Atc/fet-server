'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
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

function stubModule(modulePath, exports) {
  const stub = new Module(modulePath);
  stub.filename = modulePath;
  stub.loaded = true;
  stub.exports = exports;
  require.cache[modulePath] = stub;
}

// Stub Redis + BullMQ so no external connections are attempted during tests.
stubModule(require.resolve('../dist/config/redis'), {
  isRedisReady: () => false,
  withTimeout: (promise) => promise,
});
stubModule(require.resolve('../dist/worker/fetWorker'), {
  fetQueue: { add: async () => ({}), getJob: async () => null, close: async () => {} },
  startFetWorker: () => ({ close: async () => {} }),
  reconcileOrphanedRunningJobs: async () => 0,
});

// dist/server now loads stubbed Redis/BullMQ; dotenv already loaded above.
const { app: apiApp } = require('../dist/server');

const { signAccessToken, Roles } = require('../dist/services/authService');
const {
  listProjectRevisions,
  restoreProjectRevision,
  cloneProject,
  getProjectRevision,
} = require('../dist/services/projectService');

const adminBearer = {
  Authorization: `Bearer ${signAccessToken({
    id: '00000000-0000-4000-8000-000000000001',
    email: 'admin@test.local',
    name: 'Test Admin',
    role: Roles.ADMIN,
  })}`,
};

const projectId = '10000000-0000-4000-8000-000000000001';
const revId = '40000000-0000-4000-8000-000000000001';

const projectRow = {
  id: projectId,
  slug: 'fall-2026-cs',
  name: 'Fall 2026 CS',
  mode: 'Official',
  fet_version: '7.14.0',
  comments: '',
  source: 'api',
  organization_id: null,
  created_at: new Date(),
  updated_at: new Date(),
};

const snapshot = {
  project: { id: projectId, slug: 'fall-2026-cs', name: 'Fall 2026 CS', mode: 'Official', fetVersion: '7.14.0', comments: '', source: 'api', createdAt: new Date(), updatedAt: new Date() },
  days: [{ id: 'd1', projectId, sortOrder: 0, name: 'Monday', longName: '' }],
  hours: [{ id: 'h1', projectId, sortOrder: 0, name: '08:00', longName: '' }],
  buildings: [{ id: 'b1', projectId, name: 'Main', longName: 'Main Building', code: 'MN', comments: '' }],
  rooms: [{ id: 'r1', projectId, buildingId: 'b1', buildingName: 'Main', name: 'Room 101', longName: '', code: '', capacity: 30, virtual: false, setsOfRealRooms: [], comments: '' }],
  subjects: [{ id: 's1', projectId, name: 'Math', longName: '', code: '', comments: '' }],
  activityTags: [{ id: 'tg1', projectId, name: 'Lab', longName: 'Laboratory', printable: true, comments: '' }],
  teachers: [{ id: 't1', projectId, name: 'Ada', longName: '', code: '', targetNumberOfHours: 0, qualifiedSubjects: [], comments: '' }],
  studentSets: [{ id: 'ss1', projectId, parentId: null, level: 'YEAR', name: 'Year 1', longName: '', numberOfStudents: 30, comments: '' }],
  activities: [{ id: 'a1', projectId, fetActivityId: 1, activityGroupId: 0, subject: 'Math', teachers: [], students: [], activityTags: [], duration: 1, totalDuration: 1, numberOfStudents: null, active: true, comments: '' }],
  constraints: [{ id: 'c1', projectId, category: 'TIME', constraintType: 'ConstraintBasicCompulsoryTime', weightPercentage: 100, active: true, payload: {}, comments: '' }],
};

let queryHandler;
let connectHandler;
let capturedClient;
const originalQuery = pool.query.bind(pool);
const originalConnect = pool.connect.bind(pool);

pool.query = async (sql, params) => queryHandler(String(sql), params || []);
pool.connect = async () => {
  const client = {
    calls: [],
    committed: false,
    rolledBack: false,
    query: async (sql, params) => {
      const text = String(sql);
      client.calls.push(text);
      if (text === 'BEGIN') return { rows: [], rowCount: 0 };
      if (text === 'COMMIT') { client.committed = true; return { rows: [], rowCount: 0 }; }
      if (text === 'ROLLBACK') { client.rolledBack = true; return { rows: [], rowCount: 0 }; }
      return connectHandler ? connectHandler(text, params) : { rows: [], rowCount: 0 };
    },
    release: async () => {},
  };
  capturedClient = client;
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

function normSql(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

function request(path, opts = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${baseUrl}${path}`);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: opts.method ?? 'GET',
      headers: {
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        ...opts.headers,
        Connection: 'close',
      },
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          json: async () => (data ? JSON.parse(data) : {}),
        });
      });
    });
    req.on('error', reject);
    if (opts.body) req.write(JSON.stringify(opts.body));
    req.end();
  });
}

test('GET /api/projects/:id/revisions lists revisions', async () => {
  queryHandler = async (sql) => {
    const text = normSql(sql);
    if (text.includes('FROM projects WHERE id = $1') || text.includes('FROM projects WHERE slug = $1')) {
      return { rows: [projectRow] };
    }
    if (text.includes('FROM project_revisions WHERE project_id = $1')) {
      return { rows: [{ id: revId, project_id: projectId, revision_number: 1, reason: 'pre-solve', created_by: null, created_at: new Date() }] };
    }
    throw new Error(`Unexpected SQL in revisions list test: ${sql}`);
  };

  const res = await request(`/api/projects/${projectId}/revisions`, { headers: adminBearer });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.projectId, projectId);
  assert.equal(body.count, 1);
  assert.equal(body.revisions[0].id, revId);
  assert.equal(body.revisions[0].revisionNumber, 1);
});

test('restoreProjectRevision atomically replaces entities in one transaction', async () => {
  queryHandler = async (sql) => {
    const text = normSql(sql);
    if (text.includes('FROM project_revisions WHERE id = $1')) {
      return { rows: [{ id: revId, project_id: projectId, revision_number: 3, reason: 'pre-import', created_by: null, created_at: new Date(), snapshot }] };
    }
    throw new Error(`Unexpected SQL in restore test: ${sql}`);
  };
  connectHandler = async () => ({ rows: [], rowCount: 0 });

  const restored = await restoreProjectRevision(projectId, revId, 'user-1');
  assert.ok(restored);
  assert.equal(restored.revisionId, revId);
  assert.equal(restored.revisionNumber, 3);
  assert.ok(Array.isArray(restored.replacedEntities) && restored.replacedEntities.length > 0);

  const calls = capturedClient.calls;
  assert.ok(calls.some((t) => t === 'BEGIN'), 'expected BEGIN in transaction calls');
  assert.ok(calls.some((t) => t.startsWith('DELETE FROM constraints')));
  assert.ok(calls.some((t) => t.startsWith('DELETE FROM activities')));
  assert.ok(calls.some((t) => t.startsWith('DELETE FROM student_sets')));
  assert.ok(calls.some((t) => t.startsWith('DELETE FROM project_days')));
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO project_days')));
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO project_hours')));
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO buildings')));
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO rooms')));
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO subjects')));
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO activity_tags')));
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO teachers')));
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO student_sets')));
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO activities')));
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO constraints')));
  assert.ok(calls.some((t) => t.startsWith('UPDATE projects SET updated_at')));
  assert.equal(calls.some((t) => t === 'ROLLBACK'), false);
  assert.equal(capturedClient.committed, true);
  assert.equal(capturedClient.rolledBack, false);
});

test('restoreProjectRevision returns null when revision missing or mismatched', async () => {
  queryHandler = async () => ({ rows: [] });
  connectHandler = async () => ({ rows: [], rowCount: 0 });
  assert.equal(await restoreProjectRevision(projectId, '00000000-0000-0000-0000-000000000000', null), null);
});

test('cloneProject carries over selected master data and does not copy jobs/allocations', async () => {
  queryHandler = async (sql) => {
    const text = normSql(sql);
    if (text.includes('FROM projects WHERE id = $1')) return { rows: [projectRow] };
    throw new Error(`Unexpected SQL in clone resolve test: ${sql}`);
  };
  connectHandler = async (sql) => {
    const text = normSql(sql);
    if (text.includes('FROM buildings WHERE project_id = $1')) {
      return { rows: [{ id: 'b1', name: 'Main', long_name: 'Main Building', code: 'MN', comments: '' }] };
    }
    if (text.includes('FROM rooms WHERE project_id = $1')) {
      return { rows: [{ id: 'r1', building_id: 'b1', building_name: 'Main', name: 'Room 101', long_name: '', code: '', capacity: 30, is_virtual: false, sets_of_real_rooms: '[]', comments: '' }] };
    }
    if (text.includes('FROM teachers WHERE project_id = $1')) {
      return { rows: [{ id: 't1', name: 'Ada', long_name: '', code: '', target_number_of_hours: 0, qualified_subjects: '[]', comments: '' }] };
    }
    if (text.includes('FROM constraints WHERE project_id = $1')) {
      return { rows: [{ id: 'c1', category: 'TIME', constraint_type: 'ConstraintBasicCompulsoryTime', weight_percentage: 100, active: true, payload: '{}', comments: '', created_at: new Date() }] };
    }
    return { rows: [], rowCount: 0 };
  };

  const cloned = await cloneProject({
    sourceProjectId: projectId,
    name: 'Spring 2027 CS',
    slug: 'spring-2027-cs',
    organizationId: null,
    carryOverBuildings: true,
    carryOverRooms: true,
    carryOverTeachers: true,
    carryOverBaseRules: true,
  });

  assert.equal(cloned.project.name, 'Spring 2027 CS');
  assert.equal(cloned.project.slug, 'spring-2027-cs');
  assert.equal(cloned.project.source, 'clone');
  assert.equal(cloned.copied.buildings, 1);
  assert.equal(cloned.copied.rooms, 1);
  assert.equal(cloned.copied.teachers, 1);
  assert.equal(cloned.copied.constraints, 1);

  const calls = capturedClient.calls;
  assert.ok(calls.some((t) => t.startsWith('INSERT INTO projects')));
  assert.ok(!calls.some((t) => t.includes('timetable_jobs') || t.includes('timetable_allocations')));
  assert.equal(capturedClient.committed, true);
});

test('POST /api/projects/:id/revisions/:revId/restore route returns 200', async () => {
  queryHandler = async (sql) => {
    const text = normSql(sql);
    if (text.includes('FROM projects WHERE id = $1')) return { rows: [projectRow] };
    if (text.includes('FROM project_revisions WHERE id = $1')) {
      return { rows: [{ id: revId, project_id: projectId, revision_number: 2, reason: 'manual', created_by: null, created_at: new Date(), snapshot }] };
    }
    throw new Error(`Unexpected SQL in restore route test: ${sql}`);
  };
  connectHandler = async () => ({ rows: [], rowCount: 0 });

  const res = await request(`/api/projects/${projectId}/revisions/${revId}/restore`, {
    method: 'POST',
    headers: adminBearer,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.restored, true);
  assert.equal(body.revisionId, revId);
  assert.equal(body.revisionNumber, 2);
});

test('POST /api/projects/:id/clone route returns 201', async () => {
  queryHandler = async (sql) => {
    const text = normSql(sql);
    if (text.includes('FROM projects WHERE id = $1')) return { rows: [projectRow] };
    if (text.includes('FROM buildings WHERE project_id = $1')) return { rows: [] };
    if (text.includes('FROM rooms WHERE project_id = $1')) return { rows: [] };
    if (text.includes('FROM teachers WHERE project_id = $1')) return { rows: [] };
    if (text.includes('FROM constraints WHERE project_id = $1')) return { rows: [] };
    throw new Error(`Unexpected SQL in clone route test: ${sql}`);
  };
  connectHandler = async () => ({ rows: [], rowCount: 0 });

  const res = await request(`/api/projects/${projectId}/clone`, {
    method: 'POST',
    headers: { ...adminBearer },
    body: { name: 'Spring 2027 CS', carryOverBuildings: true, carryOverRooms: false, carryOverTeachers: false, carryOverBaseRules: false },
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.name, 'Spring 2027 CS');
  assert.equal(body.source, 'clone');
  assert.equal(body.copied.buildings, 0);
});

test('listProjectRevisions service returns ordered revisions', async () => {
  queryHandler = async (sql) => {
    const text = normSql(sql);
    if (text.includes('FROM projects WHERE id = $1')) return { rows: [projectRow] };
    if (text.includes('FROM project_revisions WHERE project_id = $1')) {
      return { rows: [
        { id: revId, project_id: projectId, revision_number: 2, reason: 'manual', created_by: null, created_at: new Date() },
        { id: 'rev-1', project_id: projectId, revision_number: 1, reason: 'pre-import', created_by: null, created_at: new Date() },
      ] };
    }
    throw new Error(`Unexpected SQL in listProjectRevisions service test: ${sql}`);
  };
  const revisions = await listProjectRevisions(projectId);
  assert.equal(revisions.length, 2);
  assert.equal(revisions[0].revisionNumber, 2);
  assert.equal(revisions[1].revisionNumber, 1);
});

test('getProjectRevision returns null for missing revision', async () => {
  queryHandler = async () => ({ rows: [] });
  assert.equal(await getProjectRevision('00000000-0000-0000-0000-000000000000'), null);
});
