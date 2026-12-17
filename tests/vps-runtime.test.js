'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { drainWorker } = require('../dist/worker/lifecycle');

test('worker drain preserves Redis and PostgreSQL until the active job and queue close', async () => {
  const calls = [];
  let finishJob;
  const job = new Promise((resolve) => { finishJob = resolve; });
  const drain = drainWorker(
    { close: async () => { calls.push('drain'); await job; calls.push('job persisted'); } },
    { close: async () => { calls.push('queue closed'); } },
    { quit: async () => { calls.push('redis closed'); } },
    { end: async () => { calls.push('postgres closed'); } }
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['drain']);
  finishJob();
  await drain;
  assert.deepEqual(calls, ['drain', 'job persisted', 'queue closed', 'redis closed', 'postgres closed']);
});

test('a drain failure keeps dependencies open rather than discarding active results', async () => {
  let closed = false;
  await assert.rejects(drainWorker(
    { close: async () => { throw new Error('drain failed'); } },
    { close: async () => { closed = true; } },
    { quit: async () => { closed = true; } },
    { end: async () => { closed = true; } }
  ), /drain failed/);
  assert.equal(closed, false);
});
