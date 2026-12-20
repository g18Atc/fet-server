#!/usr/bin/env node
// Uses the Socket.IO events in the pinned Kuma 2.5.13 release.
const fs = require('node:fs');
const path = require('node:path');

function monitorDefaults(preset) {
  return {
    interval: 60, retryInterval: 60, maxretries: 2, resendInterval: 0,
    active: true, method: 'GET', timeout: 20, maxredirects: 3,
    ignoreTls: false, upsideDown: false, expiryNotification: true,
    notificationIDList: {}, conditions: [], rabbitmqNodes: [],
    kafkaProducerBrokers: [], kafkaProducerSaslOptions: { mechanism: 'None' },
    ...preset,
  };
}

function rpc(socket, event, ...args) {
  return new Promise((resolve, reject) => {
    socket.timeout(20000).emit(event, ...args, (error, reply) => {
      if (error) return reject(new Error(`${event}: timed out`));
      if (reply?.tokenRequired) return reject(new Error('A current 2FA code is required'));
      if (!reply?.ok) return reject(new Error(`${event}: ${reply?.msg || 'request rejected'}`));
      resolve(reply);
    });
  });
}

async function seedMonitors(socket, credentials, presets, log = console.log) {
  await rpc(socket, 'login', credentials);
  let listener;
  let timer;
  const list = new Promise((resolve, reject) => {
    listener = (monitors) => resolve(Object.values(monitors));
    socket.once('monitorList', listener);
    timer = setTimeout(() => reject(new Error('Monitor list timed out')), 20000);
  });
  let existing;
  try {
    [, existing] = await Promise.all([rpc(socket, 'getMonitorList'), list]);
  } finally {
    clearTimeout(timer);
    socket.off('monitorList', listener);
  }
  for (const preset of presets) {
    const match = existing.find((m) => m.name === preset.name);
    if (match) {
      if (match.type !== preset.type || match.url !== preset.url) {
        throw new Error(`Existing monitor differs: ${preset.name}; inspect it in Kuma`);
      }
      log(`Preserved existing monitor: ${preset.name}`);
      continue;
    }
    await rpc(socket, 'add', monitorDefaults(preset));
    existing.push(preset);
    log(`Added monitor: ${preset.name}`);
  }
}

async function main() {
  const presets = JSON.parse(fs.readFileSync(path.join(__dirname, 'monitors.json'), 'utf8'));
  if (process.argv.includes('--dry-run')) {
    console.log(JSON.stringify(presets.map(monitorDefaults), null, 2));
    return;
  }
  const [username, password, token = ''] = fs.readFileSync(0, 'utf8').split(/\r?\n/);
  if (!username || !password) throw new Error('Supply username and password through stdin');
  // Resolve the client shipped with the pinned image, without installing extra packages.
  const { io } = require('/app/node_modules/socket.io-client');
  const socket = io('http://127.0.0.1:3001', { autoConnect: false, reconnection: false });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Kuma connection timed out')), 20000);
      socket.once('connect', () => { clearTimeout(timer); resolve(); });
      socket.once('connect_error', () => { clearTimeout(timer); reject(new Error('Cannot connect to Kuma')); });
      socket.connect();
    });
    await seedMonitors(socket, { username, password, token }, presets);
  } finally {
    socket.disconnect();
  }
}

module.exports = { monitorDefaults, seedMonitors };
if (require.main === module) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
