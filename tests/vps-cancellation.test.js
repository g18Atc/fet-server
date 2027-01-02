'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let writes;
let states;
let unavailable;
function stub(relativePath, exports) {
  const id = require.resolve(relativePath);
  const module = new Module(id);
  module.loaded = true;
  module.exports = exports;
  require.cache[id] = module;
}
stub('../dist/config/redis', {
  redis: { set: async (...args) => {
    if (unavailable) throw new Error('Redis unavailable');
    writes.push(args);
    return 'OK';
  } },
  withTimeout: (promise) => promise,
});
stub('../dist/config/db', {
  pool: { query: async () => ({ rows: [{ status: states.shift() || 'CANCELLED' }] }) },
});
const { cancellationKey, requestWorkerCancellation } = require('../dist/worker/cancellation');
test.beforeEach(() => { writes = []; states = []; unavailable = false; });

test('remote cancellation persists a request until the worker confirms termination', async () => {
  states = ['RUNNING', 'CANCELLED'];
  assert.equal(await requestWorkerCancellation('job-1'), 'CANCELLED');
  assert.deepEqual(writes, [[cancellationKey('job-1'), 'stop:highest', 'EX', 86_400]]);
});

test('a completion racing cancellation is reported as DONE rather than overwritten', async () => {
  states = ['DONE'];
  assert.equal(await requestWorkerCancellation('job-2'), 'DONE');
});

test('remote cancellation does not report acceptance when Redis is unavailable', async () => {
  unavailable = true;
  await assert.rejects(requestWorkerCancellation('job-3'), /Redis unavailable/);
});
