'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const express = require('express');
const http = require('node:http');
const test = require('node:test');
const { pool } = require('../dist/config/db');

// Prevent any ioredis instance from holding the event loop open during tests.
stubModule(require.resolve('../dist/config/redis'), {
  isRedisReady: () => false,
  withTimeout: (promise) => promise,
});

const { authRouter } = require('../dist/routes/auth');
const {
  createUser,
  authenticateUser,
  createSession,
  getSession,
  destroySession,
} = require('../dist/services/authService');

function stubModule(modulePath, exports) {
  const stub = new Module(modulePath);
  stub.filename = modulePath;
  stub.loaded = true;
  stub.exports = exports;
  require.cache[modulePath] = stub;
}

const scryptAsync = (password, salt, keylen) =>
  new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, derived) => {
      if (err) return reject(err);
      resolve(derived);
    });
  });

const sha256 = (input) => crypto.createHash('sha256').update(input).digest('hex');

let server;
let baseUrl;
let queryHandler;
const originalQuery = pool.query.bind(pool);

pool.query = (sql, params) => {
  return queryHandler(String(sql), params || []);
};

function setQueryHandler(handler) {
  queryHandler = handler;
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

function sqlText(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

function extractCookie(setCookieHeader) {
  if (!setCookieHeader) return undefined;
  const header = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  const match = String(header).match(/^([^=]+)=([^;]*)/);
  return match ? match[2] : undefined;
}

async function request(path, opts = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${baseUrl}${path}`);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: opts.method ?? 'GET',
        headers: {
          ...(opts.headers ?? {}),
          ...(opts.body !== undefined && { 'Content-Type': 'application/json' }),
          Connection: 'close',
        },
        agent: false,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          let parsed;
          try {
            parsed = body.length ? JSON.parse(body) : undefined;
          } catch {
            parsed = undefined;
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            json: async () => parsed,
            cookie: () => extractCookie(res.headers['set-cookie']),
          });
        });
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    if (opts.body !== undefined) {
      req.write(JSON.stringify(opts.body));
    }
    req.end();
  });
}

test.before(async () => {
  server = http.createServer(express().use(express.json()).use(authRouter));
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

test('authService.createUser stores a server-assigned VIEWER role and omits the password hash', async () => {
  const password = 'Password123!';
  setQueryHandler((sql) => {
    const text = sqlText(sql);
    if (text.includes('SELECT id FROM users WHERE email = $1')) {
      return { rows: [] };
    }
    if (text.includes('INSERT INTO users')) {
      return { rows: [{ id: 'user-id', email: 'a@example.com', name: 'Alice', role: 'VIEWER' }] };
    }
    return { rows: [] };
  });

  const user = await createUser({ email: 'a@example.com', name: 'Alice', password });
  assert.equal(user.id, 'user-id');
  assert.equal(user.email, 'a@example.com');
  assert.equal(user.name, 'Alice');
  assert.equal(user.role, 'VIEWER');
  assert.equal(Object.hasOwn(user, 'password_hash'), false);
});

test('authService.createUser rejects duplicate email', async () => {
  setQueryHandler((sql) => {
    const text = sqlText(sql);
    if (text.includes('SELECT id FROM users WHERE email = $1')) {
      return { rows: [{ id: 'existing-id' }] };
    }
    return { rows: [] };
  });
  await assert.rejects(
    createUser({ email: 'a@example.com', name: 'Alice', password: 'Password123!' }),
    /Email already registered/
  );
});

test('authService.authenticateUser verifies scrypt passwords and rejects inactive users', async () => {
  const hash = await hashPassword('Password123!');
  setQueryHandler((sql, params) => {
    const text = sqlText(sql);
    if (text.includes('FROM users WHERE email = $1')) {
      return { rows: [{ id: 'user-id', email: 'a@example.com', name: 'Alice', role: 'VIEWER', is_active: true, password_hash: hash }] };
    }
    return { rows: [] };
  });

  const user = await authenticateUser('a@example.com', 'Password123!');
  assert.ok(user);
  assert.equal(user.role, 'VIEWER');

  const wrong = await authenticateUser('a@example.com', 'WrongPassword!');
  assert.equal(wrong, null);

  setQueryHandler((sql, params) => {
    const text = sqlText(sql);
    if (text.includes('FROM users WHERE email = $1')) {
      return { rows: [{ id: 'user-id', email: 'a@example.com', name: 'Alice', role: 'VIEWER', is_active: false, password_hash: hash }] };
    }
    return { rows: [] };
  });
  const inactive = await authenticateUser('a@example.com', 'Password123!');
  assert.equal(inactive, null);
});

test('authService.createSession and getSession round-trip a hashed token', async () => {
  setQueryHandler((sql) => {
    const text = sqlText(sql);
    if (text.includes('INSERT INTO sessions')) {
      return { rows: [] };
    }
    return { rows: [] };
  });

  const token = await createSession('user-id');
  assert.equal(typeof token, 'string');
  assert.equal(token.length, 64);

  const tokenHash = sha256(token);
  setQueryHandler((sql, params) => {
    const text = sqlText(sql);
    if (text.includes('FROM sessions s JOIN users u')) {
      if (params[0] === tokenHash) {
        return { rows: [{ id: 'user-id', email: 'a@example.com', name: 'Alice', role: 'VIEWER' }] };
      }
      return { rows: [] };
    }
    return { rows: [] };
  });

  const user = await getSession(token);
  assert.ok(user);
  assert.equal(user.id, 'user-id');

  const unknown = await getSession('unknown-token');
  assert.equal(unknown, null);
});

test('authService.destroySession deletes the hashed token', async () => {
  let executedSql = '';
  let executedParams = [];
  setQueryHandler((sql, params) => {
    const text = sqlText(sql);
    if (text.includes('DELETE FROM sessions WHERE token_hash = $1')) {
      executedSql = text;
      executedParams = params;
      return { rowCount: 1 };
    }
    return { rows: [] };
  });
  await destroySession('some-token');
  assert.match(executedSql, /DELETE FROM sessions WHERE token_hash = \$1/);
  assert.equal(executedParams[0], sha256('some-token'));
});

test('POST /api/auth/register creates a user and issues a session cookie', async () => {
  const password = 'Password123!';
  setQueryHandler((sql) => {
    const text = sqlText(sql);
    if (text.includes('SELECT id FROM users WHERE email = $1')) {
      return { rows: [] };
    }
    if (text.includes('INSERT INTO users')) {
      return { rows: [{ id: 'user-id', email: 'a@example.com', name: 'Alice', role: 'VIEWER' }] };
    }
    if (text.includes('INSERT INTO sessions')) {
      return { rows: [] };
    }
    return { rows: [] };
  });

  const res = await request('/api/auth/register', {
    method: 'POST',
    body: { email: 'a@example.com', name: 'Alice', password },
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.user.email, 'a@example.com');
  assert.equal(body.user.role, 'VIEWER');
  assert.equal(Object.hasOwn(body.user, 'password_hash'), false);
  assert.ok(res.cookie(), 'session cookie should be issued');
});

test('POST /api/auth/register returns 409 for duplicate email and 400 for short password', async () => {
  setQueryHandler((sql) => {
    const text = sqlText(sql);
    if (text.includes('SELECT id FROM users WHERE email = $1')) {
      return { rows: [{ id: 'existing-id' }] };
    }
    return { rows: [] };
  });

  const dup = await request('/api/auth/register', {
    method: 'POST',
    body: { email: 'a@example.com', name: 'Alice', password: 'Password123!' },
  });
  assert.equal(dup.status, 409);

  const short = await request('/api/auth/register', {
    method: 'POST',
    body: { email: 'b@example.com', name: 'Bob', password: 'short' },
  });
  assert.equal(short.status, 400);
});

test('POST /api/auth/login issues a session cookie for valid credentials', async () => {
  const hash = await hashPassword('Password123!');
  setQueryHandler((sql, params) => {
    const text = sqlText(sql);
    if (text.includes('FROM users WHERE email = $1')) {
      return { rows: [{ id: 'user-id', email: 'a@example.com', name: 'Alice', role: 'VIEWER', is_active: true, password_hash: hash }] };
    }
    if (text.includes('INSERT INTO sessions')) {
      return { rows: [] };
    }
    return { rows: [] };
  });

  const res = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'a@example.com', password: 'Password123!' },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.user.email, 'a@example.com');
  assert.ok(res.cookie(), 'session cookie should be issued');
});

test('POST /api/auth/login rejects invalid credentials', async () => {
  setQueryHandler((sql) => {
    const text = sqlText(sql);
    if (text.includes('FROM users WHERE email = $1')) {
      return { rows: [] };
    }
    return { rows: [] };
  });

  const res = await request('/api/auth/login', {
    method: 'POST',
    body: { email: 'a@example.com', password: 'WrongPassword!' },
  });
  assert.equal(res.status, 401);
});

test('GET /api/auth/session requires a valid session cookie', async () => {
  const token = 'fixed-test-token';
  const tokenHash = sha256(token);
  setQueryHandler((sql, params) => {
    const text = sqlText(sql);
    if (text.includes('FROM sessions s JOIN users u')) {
      if (params[0] === tokenHash) {
        return { rows: [{ id: 'user-id', email: 'a@example.com', name: 'Alice', role: 'VIEWER' }] };
      }
      return { rows: [] };
    }
    return { rows: [] };
  });

  const noCookie = await request('/api/auth/session');
  assert.equal(noCookie.status, 401);

  const badCookie = await request('/api/auth/session', {
    headers: { Cookie: 'fet.session=wrong-token' },
  });
  assert.equal(badCookie.status, 401);

  const goodCookie = await request('/api/auth/session', {
    headers: { Cookie: `fet.session=${token}` },
  });
  assert.equal(goodCookie.status, 200);
  const body = await goodCookie.json();
  assert.equal(body.user.email, 'a@example.com');
});

test('POST /api/auth/logout clears the session', async () => {
  const tokenHash = sha256('fixed-test-token');
  setQueryHandler((sql, params) => {
    const text = sqlText(sql);
    if (text.includes('FROM sessions s JOIN users u')) {
      if (params[0] === tokenHash) {
        return { rows: [{ id: 'user-id', email: 'a@example.com', name: 'Alice', role: 'VIEWER' }] };
      }
      return { rows: [] };
    }
    if (text.includes('DELETE FROM sessions WHERE token_hash = $1')) {
      return { rowCount: 1 };
    }
    return { rows: [] };
  });

  const res = await request('/api/auth/logout', {
    method: 'POST',
    headers: { Cookie: 'fet.session=fixed-test-token' },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});
