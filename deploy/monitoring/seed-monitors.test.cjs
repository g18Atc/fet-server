const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { seedMonitors } = require('./seed-monitors.cjs');

const preset = { name: 'Test API', type: 'http', url: 'https://example.com/health', accepted_statuscodes: ['200'] };
class Kuma extends EventEmitter {
  constructor(monitors = [], login = { ok: true }) {
    super();
    this.monitors = monitors;
    this.login = login;
    this.added = [];
  }
  timeout() { return this; }
  emit(event, ...args) {
    const ack = args.at(-1);
    if (event === 'login') return ack(null, this.login);
    if (event === 'getMonitorList') {
      super.emit('monitorList', this.monitors);
      return ack(null, { ok: true });
    }
    if (event === 'add') {
      this.added.push(args[0]);
      return ack(null, { ok: true });
    }
    return super.emit(event, ...args);
  }
}
test('seed creates HTTPS monitors with TLS checks and retry policy', async () => {
  const socket = new Kuma();
  await seedMonitors(socket, {}, [preset], () => {});
  assert.equal(socket.added.length, 1);
  assert.equal(socket.added[0].ignoreTls, false);
  assert.equal(socket.added[0].interval, 60);
  assert.equal(socket.added[0].maxretries, 2);
  assert.deepEqual(socket.added[0].accepted_statuscodes, ['200']);
});
test('seed preserves existing notification and timing settings without duplicates', async () => {
  const existing = { ...preset, interval: 120, notificationIDList: { 1: true } };
  const socket = new Kuma([existing]);
  await seedMonitors(socket, {}, [preset], () => {});
  assert.equal(socket.added.length, 0);
  assert.equal(existing.interval, 120);
  assert.deepEqual(existing.notificationIDList, { 1: true });
});
test('seed refuses to replace a same-name monitor with a different target', async () => {
  const socket = new Kuma([{ ...preset, url: 'https://example.org/health' }]);
  await assert.rejects(seedMonitors(socket, {}, [preset], () => {}), /Existing monitor differs/);
  assert.equal(socket.added.length, 0);
});
test('seed rejects unsuccessful authentication before creating monitors', async () => {
  const socket = new Kuma([], { ok: false, msg: 'authIncorrectCreds' });
  await assert.rejects(seedMonitors(socket, {}, [preset]), /authIncorrectCreds/);
  assert.equal(socket.added.length, 0);
});
test('seed requires a 2FA code when enabled', async () => {
  const socket = new Kuma([], { tokenRequired: true });
  await assert.rejects(seedMonitors(socket, {}, [preset]), /2FA/);
  assert.equal(socket.added.length, 0);
});

test('only the short-lived Woodpecker IP certificate suppresses expiry notices', async () => {
  const presets = require('./monitors.json');
  const socket = new Kuma();
  await seedMonitors(socket, {}, presets, () => {});
  for (const monitor of socket.added) {
    assert.equal(monitor.ignoreTls, false);
    assert.equal(monitor.expiryNotification, monitor.url !== 'https://161.97.151.84/healthz');
  }
});
