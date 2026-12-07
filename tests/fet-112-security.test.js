'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');

const { pool } = require('../dist/config/db');

function stubModule(modulePath, exports) {
  const stub = new Module(modulePath);
  stub.filename = modulePath;
  stub.loaded = true;
  stub.exports = exports;
  require.cache[modulePath] = stub;
}

let redisMockReady = false;
const redisStore = new Map();

stubModule(require.resolve('../dist/config/redis'), {
  isRedisReady: () => redisMockReady,
  withTimeout: (promise) => promise,
  redis: {
    incr: async (key) => {
      const entry = redisStore.get(key) ?? { count: 0, expiresAt: Date.now() + 60_000 };
      entry.count += 1;
      redisStore.set(key, entry);
      return entry.count;
    },
    pexpire: async (key, ttlMs) => {
      const entry = redisStore.get(key);
      if (entry) {
        entry.expiresAt = Date.now() + ttlMs;
      }
      return 1;
    },
    pttl: async (key) => {
      const entry = redisStore.get(key);
      if (!entry) return -1;
      return Math.max(1, entry.expiresAt - Date.now());
    },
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

const { app } = require('../dist/server');
const { createRateLimiter } = require('../dist/middleware/rateLimit');
const { assertSafeXmlPayload, XmlSecurityError } = require('../dist/xml/xmlSecurity');
const {
  Roles,
  signAccessToken,
} = require('../dist/services/authService');

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve(key)));
  });
  return `${salt}:${derived.toString('hex')}`;
}

const originalQuery = pool.query.bind(pool);
let queryHandler = async () => ({ rows: [] });

pool.query = (sql, params) => queryHandler(String(sql), params || []);

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
  pool.query = originalQuery;
  await pool.end();
});

test('FET-112: versioned node-pg-migrate migrations define tenant schema', () => {
  const m1 = require('../migrations/1700000000001_initial_schema.js');
  const m2 = require('../migrations/1700000000002_organizations_and_tenants.js');

  assert.equal(typeof m1.up, 'function');
  assert.equal(typeof m2.up, 'function');

  const sqlCalls = [];
  m1.up({ sql: (text) => sqlCalls.push(text) });
  assert.equal(sqlCalls.length, 1);
  assert.match(sqlCalls[0], /CREATE TABLE IF NOT EXISTS projects/i);

  const tables = [];
  const addedColumns = [];
  const indexes = [];
  m2.up({
    func: (expr) => expr,
    createTable: (name, cols) => tables.push({ name, cols }),
    addColumns: (table, cols) => addedColumns.push({ table, cols }),
    createIndex: (table, col) => indexes.push({ table, col }),
  });

  assert.ok(tables.some((t) => t.name === 'organizations'));
  const orgMembers = tables.find((t) => t.name === 'organization_members');
  assert.ok(orgMembers);
  assert.match(orgMembers.cols.role.check, /ADMIN.*SCHEDULER.*VIEWER/);
  assert.ok(addedColumns.some((c) => c.table === 'projects' && c.cols.organization_id));
  assert.equal(indexes.length, 3);
});

test('FET-112: helmet headers applied and x-powered-by suppressed on /health', async () => {
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('FET-112: unauthenticated requests to protected routes return 401', async () => {
  const [projectsRes, catalogRes] = await Promise.all([
    fetch(`${baseUrl}/api/projects`),
    fetch(`${baseUrl}/api/fet/catalog`),
  ]);

  assert.equal(projectsRes.status, 401);
  assert.equal(catalogRes.status, 401);
});

test('FET-112: register (fullName), login, refresh, and GET /api/auth/me lifecycle', async () => {
  const passwordHash = await hashPassword('Password123!');
  const userId = '11111111-1111-4111-8111-111111111111';
  const orgId = '22222222-2222-4222-8222-222222222222';

  queryHandler = async (sql) => {
    if (sql.includes('SELECT id FROM users WHERE email = $1')) {
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO users')) {
      return {
        rows: [
          {
            id: userId,
            email: 'admin@org.test',
            name: 'Org Admin',
            role: Roles.VIEWER,
          },
        ],
      };
    }
    if (sql.includes('INSERT INTO organizations')) {
      return { rows: [{ id: orgId }] };
    }
    if (sql.includes('INSERT INTO organization_members')) {
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO sessions')) {
      return { rows: [] };
    }
    if (sql.includes('FROM users WHERE email = $1')) {
      return {
        rows: [
          {
            id: userId,
            email: 'admin@org.test',
            name: 'Org Admin',
            role: Roles.SCHEDULER,
            is_active: true,
            password_hash: passwordHash,
          },
        ],
      };
    }
    if (sql.includes('SELECT organization_id FROM organization_members')) {
      return { rows: [{ organization_id: orgId }] };
    }
    if (sql.includes('FROM users WHERE id = $1')) {
      return {
        rows: [
          {
            id: userId,
            email: 'admin@org.test',
            name: 'Org Admin',
            role: Roles.SCHEDULER,
            is_active: true,
          },
        ],
      };
    }
    return { rows: [] };
  };

  const registerRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'admin@org.test',
      fullName: 'Org Admin',
      password: 'Password123!',
    }),
  });
  assert.equal(registerRes.status, 201);
  const regBody = await registerRes.json();
  assert.equal(regBody.authenticated, true);
  assert.equal(typeof regBody.accessToken, 'string');
  assert.equal(typeof regBody.refreshToken, 'string');

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@org.test', password: 'Password123!' }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = await loginRes.json();
  assert.equal(loginBody.user.organizationId, orgId);

  const meRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${loginBody.accessToken}` },
  });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.authenticated, true);
  assert.equal(meBody.user.email, 'admin@org.test');
  assert.equal(meBody.user.organizationId, orgId);

  const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: loginBody.refreshToken }),
  });
  assert.equal(refreshRes.status, 200);
  const refreshBody = await refreshRes.json();
  assert.equal(refreshBody.authenticated, true);
  assert.equal(typeof refreshBody.accessToken, 'string');
});

test('FET-112: enforces cross-tenant isolation on /api/projects/:projectId', async () => {
  const projectId = '33333333-3333-4333-8333-333333333333';
  const orgA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const orgB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  queryHandler = async (sql) => {
    if (sql.includes('FROM projects')) {
      return {
        rows: [
          {
            id: projectId,
            slug: 'org-a-school',
            name: 'Org A School',
            mode: 'Official',
            fet_version: '7.14.0',
            comments: '',
            source: 'api-empty',
            organization_id: orgA,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            days_count: 5,
            hours_count: 6,
            teachers_count: 0,
            subjects_count: 0,
            rooms_count: 0,
            students_count: 0,
            activities_count: 0,
            constraints_count: 0,
          },
        ],
      };
    }
    if (sql.includes('SELECT role FROM organization_members')) {
      return { rows: [] };
    }
    return { rows: [] };
  };

  const crossTenantToken = signAccessToken({
    id: '99999999-9999-4999-8999-999999999999',
    email: 'other@orgb.test',
    name: 'Org B Admin',
    role: Roles.ADMIN,
    organizationId: orgB,
  });

  const deniedRes = await fetch(`${baseUrl}/api/projects/${projectId}`, {
    headers: { Authorization: `Bearer ${crossTenantToken}` },
  });
  assert.equal(deniedRes.status, 403);

  const sameTenantToken = signAccessToken({
    id: '88888888-8888-4888-8888-888888888888',
    email: 'owner@orga.test',
    name: 'Org A Scheduler',
    role: Roles.SCHEDULER,
    organizationId: orgA,
  });

  const allowedRes = await fetch(`${baseUrl}/api/projects/${projectId}`, {
    headers: { Authorization: `Bearer ${sameTenantToken}` },
  });
  assert.equal(allowedRes.status, 200);
  const projectBody = await allowedRes.json();
  assert.equal(projectBody.organizationId, orgA);
});

test('FET-112: rejects XML DOCTYPE and ENTITY payloads with 400 (anti-XXE)', async () => {
  assert.throws(
    () => assertSafeXmlPayload('<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><fet/>'),
    XmlSecurityError
  );

  const schedulerToken = signAccessToken({
    id: '77777777-7777-4777-8777-777777777777',
    email: 'sched@org.test',
    name: 'Scheduler',
    role: Roles.SCHEDULER,
  });

  const xxePayload = '<!DOCTYPE fet SYSTEM "http://evil.invalid/xxe.dtd"><fet version="7.14.0"></fet>';

  const [timetableImportRes, projectImportRes] = await Promise.all([
    fetch(`${baseUrl}/api/timetables/import-fet`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${schedulerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ xml: xxePayload }),
    }),
    fetch(`${baseUrl}/api/projects/import-fet`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${schedulerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ xml: xxePayload }),
    }),
  ]);

  assert.equal(timetableImportRes.status, 400);
  assert.equal(projectImportRes.status, 400);
  const errBody = await projectImportRes.json();
  assert.match(errBody.error, /DOCTYPE|ENTITY/i);
});

test('FET-112: rate limiter throttles with 429 in both in-memory and Redis modes', async () => {
  const invokeLimiter = async (limiter, reqHeaders = {}) => {
    const headers = {};
    let statusCode = 200;
    let jsonBody = null;
    let nextCalled = false;

    await limiter(
      {
        ip: '127.0.0.1',
        headers: reqHeaders,
        socket: { remoteAddress: '127.0.0.1' },
      },
      {
        setHeader: (k, v) => {
          headers[k] = v;
        },
        status: (code) => {
          statusCode = code;
          return {
            json: (payload) => {
              jsonBody = payload;
              return payload;
            },
          };
        },
      },
      () => {
        nextCalled = true;
      }
    );

    return { statusCode, headers, jsonBody, nextCalled };
  };

  redisMockReady = false;
  const memLimiter = createRateLimiter({
    keyPrefix: 'test-mem',
    windowMs: 60_000,
    maxRequests: 2,
  });
  assert.equal((await invokeLimiter(memLimiter)).nextCalled, true);
  assert.equal((await invokeLimiter(memLimiter)).nextCalled, true);
  const memLimited = await invokeLimiter(memLimiter);
  assert.equal(memLimited.statusCode, 429);
  assert.ok(Number(memLimited.headers['Retry-After']) >= 1);

  redisMockReady = true;
  redisStore.clear();
  const redisLimiter = createRateLimiter({
    keyPrefix: 'test-redis',
    windowMs: 60_000,
    maxRequests: 1,
  });
  assert.equal((await invokeLimiter(redisLimiter)).nextCalled, true);
  const redisLimited = await invokeLimiter(redisLimiter);
  assert.equal(redisLimited.statusCode, 429);
  assert.ok(Number(redisLimited.headers['Retry-After']) >= 1);
  redisMockReady = false;
});

test('CORS allows credentials for assigned Workers frontend URLs and rejects untrusted origins', async () => {
  const allowedOrigins = [
    'https://fet-frontend.ronaldgossoservices.workers.dev',
    'https://fet-frontend-dev.ronaldgossoservices.workers.dev',
  ];

  for (const origin of allowedOrigins) {
    const res = await fetch(`${baseUrl}/health`, { headers: { Origin: origin } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), origin);
    assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
  }

  const denied = await fetch(`${baseUrl}/health`, {
    headers: { Origin: 'https://untrusted.example.invalid' },
  });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
});

test('Caddyfile routes SSE stream, API endpoints, and both Workers frontend URLs', () => {
  const caddyfile = fs.readFileSync(path.resolve(__dirname, '../Caddyfile'), 'utf8');
  assert.match(caddyfile, /\/api\/jobs\/\*\/stream/);
  assert.match(caddyfile, /flush_interval -1/);
  assert.match(caddyfile, /path \/api\/\* \/health \/health\/\*/);
  assert.match(caddyfile, /https:\/\/fet-frontend\.ronaldgossoservices\.workers\.dev/);
  assert.match(caddyfile, /https:\/\/fet-frontend-dev\.ronaldgossoservices\.workers\.dev/);
});
