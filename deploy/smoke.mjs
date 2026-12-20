// For the disposable CI stack only: registers/promotes an account and creates jobs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

assert.equal(process.env.FET_SMOKE_ALLOW_WRITE, 'yes', 'This smoke test writes test users/jobs; use only on disposable stacks');
const composeArgs = ['compose', '--env-file', '.env.vps', '-p', 'fet'];
const dockerBinary = existsSync('/usr/bin/docker') ? '/usr/bin/docker' : '/usr/local/bin/docker';
const docker = (...args) => execFileSync(dockerBinary, args, { encoding: 'utf8' }).trim();
const dc = (...args) => docker(...composeArgs, ...args);
const base = process.env.FET_SMOKE_URL || 'http://127.0.0.1:8080/fet';
let token;
async function request(endpoint, body) {
  const response = await fetch(`${base}${endpoint}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json();
  assert.ok(response.ok, `${endpoint}: ${response.status} ${JSON.stringify(result)}`);
  return result;
}
async function until(fn, label, timeout = 90_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out: ${label}`);
}

assert.equal((await request('/api')).name, 'fet-timetabling-api');
assert.equal((await request('/health/ready')).status, 'ready');
const redirect = await fetch(base, { redirect: 'manual' });
assert.equal(redirect.status, 308);
assert.equal(new URL(redirect.headers.get('location'), base).pathname, '/fet/');
for (const endpoint of ['/', '/workspace/projects/test', '/auth/sign-in']) {
  const page = await fetch(`${base}${endpoint}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /FET frontend smoke/);
}
assert.equal((await fetch(`${base}/assets/smoke.js`)).status, 200);
assert.equal((await fetch(`${base}/assets/missing.js`)).status, 404);
const docsRedirect = await fetch(`${base}/api/docs`, { redirect: 'manual' });
assert.equal(docsRedirect.status, 308);
assert.equal(new URL(docsRedirect.headers.get('location'), base).pathname, '/fet/api/docs/');
const docsPage = await fetch(`${base}/api/docs/`);
assert.equal(docsPage.status, 200);
assert.match(await docsPage.text(), /FET Swagger docs smoke/);
assert.equal((await fetch(`${base}/api/docs/missing.js`)).status, 404);
const missingApi = await fetch(`${base}/api/missing`);
assert.ok(missingApi.status >= 400);
assert.doesNotMatch(await missingApi.text(), /FET frontend smoke/);
assert.equal(dc('ps', '-q', 'worker').split('\n').length, 2);
const email = 'vps-smoke@example.invalid';
const password = randomBytes(24).toString('hex');
await request('/api/auth/register', { email, password, name: 'VPS Smoke' });
dc('exec', '-T', 'postgres', 'psql', '-U', 'fet', '-d', 'fet', '-c', `UPDATE users SET role = 'ADMIN' WHERE email = '${email}'`);
token = (await request('/api/auth/login', { email, password })).accessToken;
assert.ok(token);
const payload = JSON.parse(await readFile('examples/small-quick-test.json', 'utf8'));
const jobs = await Promise.all(Array.from({ length: 4 }, () => request('/api/timetables/generate', payload)));
for (const { jobId } of jobs) {
  await until(async () => {
    const job = await request(`/api/jobs/${jobId}`);
    assert.ok(!['FAILED', 'TIMEOUT'].includes(job.status), JSON.stringify(job));
    return job.status === 'DONE' && job;
  }, `real FET solve ${jobId}`);
}

// Stop real workers, then run a deliberately slow solver in a separate container.
dc('stop', 'worker');
const fixture = `${path.resolve('deploy/fixtures/waiting-solver.js')}:/tmp/waiting-solver:ro`;
try {
  dc('run', '-d', '--no-deps', '--name', 'fet-cancel-smoke', '-e', 'FET_CL_PATH=/tmp/waiting-solver', '-v', fixture, 'worker');
  const { jobId } = await request('/api/timetables/generate', { ...payload, timeLimitSeconds: 60 });
  await until(async () => (await request(`/api/jobs/${jobId}`)).status === 'RUNNING', 'remote worker started');
  const stream = await fetch(`${base}/api/jobs/${jobId}/stream`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000),
  });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  const reader = stream.body.getReader();
  let received = '';
  while (!received.includes('smoke-solver')) {
    const { value, done } = await reader.read();
    assert.equal(done, false, 'SSE ended before remote solver progress arrived');
    received += new TextDecoder().decode(value);
  }
  const cancellation = await request(`/api/jobs/${jobId}/cancel`, {});
  assert.ok(['CANCELLED', 'RUNNING'].includes(cancellation.status));
  await until(async () => (await request(`/api/jobs/${jobId}`)).status === 'CANCELLED', 'cross-process cancellation', 10_000);
  await reader.cancel();
} finally {
  docker('rm', '-f', 'fet-cancel-smoke');
  dc('up', '-d', '--wait', '--scale', 'worker=2', 'worker');
}

// Restart app containers; durable DB results and Redis queue must survive.
dc('restart', 'api', 'worker');
await until(async () => {
  try { return (await request('/health/ready')).status === 'ready'; } catch { return false; }
}, 'restart readiness');
assert.equal((await request(`/api/jobs/${jobs[0].jobId}`)).status, 'DONE');
const counts = dc('exec', '-T', 'redis', 'redis-cli', 'DBSIZE');
assert.ok(Number(counts) > 0, 'Redis persisted queue/cache state');
console.log('VPS smoke passed: frontend prefix/deep links/assets, API routing, auth, two workers, real FET solves, SSE, remote cancellation, restart persistence.');
