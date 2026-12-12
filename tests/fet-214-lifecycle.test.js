'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const test = require('node:test');
const supertest = require('supertest');

const { pool } = require('../dist/config/db');

function stubModule(modulePath, exports) {
  const stub = new Module(modulePath);
  stub.filename = modulePath;
  stub.loaded = true;
  stub.exports = exports;
  require.cache[modulePath] = stub;
}

stubModule(require.resolve('../dist/config/redis'), {
  isRedisReady: () => false,
  withTimeout: (promise) => promise,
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

const { signAccessToken, Roles } = require('../dist/services/authService');
const { app } = require('../dist/server');

const schedulerHeader = {
  Authorization: `Bearer ${signAccessToken({
    id: crypto.randomUUID(),
    email: 'scheduler@fet-214.local',
    name: 'FET-214 QA',
    role: Roles.SCHEDULER,
  })}`,
};

test('FET-214 lifecycle validates import, edit, diagnostics, generate, SSE, lock, unlock and clone routes', async (t) => {
  const originalQuery = pool.query.bind(pool);
  const originalConnect = pool.connect.bind(pool);
  const projectId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  let isLocked = false;

  pool.query = async (sql, params = []) => {
    const text = String(sql);
    const firstParam = params[0];

    if (text.includes('FROM projects')) {
      if (firstParam === projectId) {
        return {
          rows: [{
            id: projectId,
            slug: 'fet-214-project',
            name: 'FET-214 QA Project',
            institution_name: 'QA Institute',
            mode: 'Official',
            fet_version: '7.14.0',
            comments: '',
            source: 'import',
            organization_id: null,
          }],
        };
      }
      return { rows: [] };
    }

    if (text.includes('FROM project_memberships')) {
      return { rows: [{ id: crypto.randomUUID() }] };
    }

    if (text.includes('FROM timetable_jobs')) {
      if (text.includes('WHERE id = $1')) {
        return {
          rows: firstParam === jobId
            ? [{ id: jobId, project_id: projectId, status: 'DONE', is_locked: isLocked, result: {} }]
            : [],
        };
      }
      return { rows: [] };
    }

    if (text.includes('FROM timetable_allocations')) {
      return {
        rows: [{
          id: crypto.randomUUID(),
          job_id: jobId,
          fet_activity_id: 1,
          day_name: 'Monday',
          hour_name: '08:00',
          room_name: 'Room 101',
        }],
      };
    }

    if (/^BEGIN|^COMMIT|^ROLLBACK/i.test(text)) return { rows: [] };
    if (/^UPDATE timetable_jobs/i.test(text)) {
      isLocked = text.includes('is_locked = true') || text.includes('is_locked = false');
      if (text.includes('is_locked = false')) isLocked = false;
      if (text.includes('is_locked = true')) isLocked = true;
      return { rows: [], rowCount: 1 };
    }
    if (/^UPDATE timetable_allocations/i.test(text)) return { rows: [], rowCount: 1 };
    if (/^DELETE FROM constraints/i.test(text)) return { rows: [], rowCount: 2 };
    if (/^INSERT INTO constraints/i.test(text)) return { rows: [], rowCount: 1 };
    if (text.includes('FROM timetable_allocations')) return { rows: [] };
    return { rows: [], rowCount: 0 };
  };

  pool.connect = async () => ({
    query: async (sql, params = []) => pool.query(sql, params),
    release: () => {},
  });

  t.after(() => {
    pool.query = originalQuery;
    pool.connect = originalConnect;
  });

  await t.test('rejects unsafe or invalid import payloads', async () => {
    const response = await supertest(app)
      .post('/api/projects/import-fet')
      .set(schedulerHeader)
      .set('Content-Type', 'application/xml')
      .send('<!DOCTYPE fet [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><fet>&xxe;</fet>');
    assert.equal(response.status, 400);
  });

  await t.test('returns diagnostics for a known project', async () => {
    const response = await supertest(app)
      .get(`/api/projects/${projectId}/diagnostics`)
      .set(schedulerHeader);
    assert.equal(response.status, 200);
    assert.equal(response.body.projectId, projectId);
    assert.equal(typeof response.body.ready, 'boolean');
  });

  await t.test('rejects generate payload with invalid time limits', async () => {
    const response = await supertest(app)
      .post(`/api/projects/${projectId}/generate`)
      .set(schedulerHeader)
      .send({ variants: 1, timeLimitSeconds: 1 });
    assert.equal(response.status, 400);
  });

  await t.test('SSE validates job UUID and returns 404 for missing jobs', async () => {
    const invalid = await supertest(app)
      .get('/api/jobs/not-a-uuid/stream')
      .set(schedulerHeader);
    assert.equal(invalid.status, 400);

    const missing = await supertest(app)
      .get(`/api/jobs/${crypto.randomUUID()}/stream`)
      .set(schedulerHeader);
    assert.equal(missing.status, 404);
  });

  await t.test('lock, unlock and clone preserve lifecycle responses', async () => {
    const lock = await supertest(app)
      .post(`/api/jobs/${jobId}/lock`)
      .set(schedulerHeader)
      .send({ lockTime: true, lockSpace: true });
    assert.equal(lock.status, 200);
    assert.equal(lock.body.jobId, jobId);
    assert.equal(isLocked, true);

    const unlock = await supertest(app)
      .post(`/api/jobs/${jobId}/unlock`)
      .set(schedulerHeader);
    assert.equal(unlock.status, 200);
    assert.equal(unlock.body.unlocked, true);
    assert.equal(isLocked, false);

    const clone = await supertest(app)
      .post(`/api/projects/${projectId}/clone`)
      .set(schedulerHeader)
      .send({ name: 'FET-214 Clone', carryOverRooms: true });
    assert.equal(clone.status, 201);
    assert.equal(clone.body.name, 'FET-214 Clone');
  });
});

