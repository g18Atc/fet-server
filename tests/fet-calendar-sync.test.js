'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const Module = require('node:module');
const test = require('node:test');
const express = require('express');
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

const { entitiesRouter } = require('../dist/routes/entities');
const { projectsRouter } = require('../dist/routes/projects');

const projectId = '11111111-2222-4333-8444-555555555555';

const app = express();
app.use(express.json());
app.use(entitiesRouter);
app.use(projectsRouter);

let server;
let baseUrl;
let dbState;
const originalQuery = pool.query.bind(pool);
const originalConnect = pool.connect.bind(pool);

function resetDbState() {
  dbState = {
    project: {
      id: projectId,
      slug: 'calendar-test',
      name: 'Baseline Academy',
      mode: 'Official',
      fet_version: '7.14.0',
      comments: 'Initial',
      source: 'api-empty',
      created_at: new Date(0),
      updated_at: new Date(0),
    },
    days: [
      { name: 'Mon', long_name: 'Monday', sort_order: 0 },
      { name: 'Tue', long_name: 'Tuesday', sort_order: 1 },
      { name: 'Wed', long_name: 'Wednesday', sort_order: 2 },
      { name: 'Thu', long_name: 'Thursday', sort_order: 3 },
      { name: 'Fri', long_name: 'Friday', sort_order: 4 },
    ],
    hours: [
      { name: '08:00', long_name: 'First Period', sort_order: 0 },
      { name: '09:00', long_name: 'Second Period', sort_order: 1 },
      { name: '10:00', long_name: '', sort_order: 2 },
      { name: '11:00', long_name: '', sort_order: 3 },
      { name: '12:00', long_name: '', sort_order: 4 },
      { name: '13:00', long_name: '', sort_order: 5 },
    ],
    maxActiveDuration: 2,
    constraints: [],
    allocations: [],
  };
}

async function handleMockQuery(sql, params = []) {
  const text = String(sql);

  if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
    return { rows: [] };
  }
  if (text.includes('SELECT * FROM projects WHERE id = $1')) {
    return { rows: [dbState.project] };
  }
  if (text.includes('SELECT id FROM projects WHERE id = $1 FOR UPDATE')) {
    return { rows: [{ id: projectId }] };
  }
  if (text.includes('UPDATE projects') && text.includes('RETURNING *')) {
    dbState.project = {
      ...dbState.project,
      name: params[0] ?? dbState.project.name,
      mode: params[1] ?? dbState.project.mode,
      comments: params[2] ?? dbState.project.comments,
    };
    return { rows: [dbState.project] };
  }
  if (text.includes('UPDATE projects SET updated_at = NOW()')) {
    return { rows: [] };
  }
  if (text.includes('FROM project_days') && text.includes('SELECT name, long_name')) {
    return {
      rows: [...dbState.days].sort((a, b) => a.sort_order - b.sort_order),
    };
  }
  if (text.includes('FROM project_hours') && text.includes('SELECT name, long_name')) {
    return {
      rows: [...dbState.hours].sort((a, b) => a.sort_order - b.sort_order),
    };
  }
  if (text.includes('MAX(duration)') && text.includes('FROM activities')) {
    return { rows: [{ max_duration: dbState.maxActiveDuration }] };
  }
  if (text.includes('SELECT id, constraint_type, active, payload') && text.includes('FROM constraints')) {
    return { rows: dbState.constraints };
  }
  if (text.includes('UPDATE constraints SET payload = $1 WHERE id = $2')) {
    const [payloadJson, id] = params;
    dbState.constraints = dbState.constraints.map((c) =>
      c.id === id ? { ...c, payload: JSON.parse(payloadJson) } : c
    );
    return { rows: [] };
  }
  if (text.includes('DELETE FROM constraints WHERE project_id = $1 AND id = ANY')) {
    const ids = new Set(params[1] || []);
    dbState.constraints = dbState.constraints.filter((c) => !ids.has(c.id));
    return { rows: [] };
  }
  if (text.includes('UPDATE timetable_allocations')) {
    const [newName, , oldName] = params;
    const col = text.includes('SET day_name') ? 'day_name' : 'hour_name';
    dbState.allocations = dbState.allocations.map((a) =>
      a[col] === oldName ? { ...a, [col]: newName } : a
    );
    return { rows: [] };
  }
  if (text.includes('DELETE FROM timetable_allocations') && text.includes('ANY($2::text[])')) {
    const removed = new Set(params[1] || []);
    const col = text.includes('day_name = ANY') ? 'day_name' : 'hour_name';
    dbState.allocations = dbState.allocations.filter((a) => !removed.has(a[col]));
    return { rows: [] };
  }
  if (text.includes('DELETE FROM timetable_allocations') && text.includes('duration > $3')) {
    const [, hourName, maxFit] = params;
    dbState.allocations = dbState.allocations.filter(
      (a) => !(a.hour_name === hourName && a.duration > maxFit)
    );
    return { rows: [] };
  }
  if (text.includes('DELETE FROM project_days WHERE project_id = $1')) {
    dbState.days = [];
    return { rows: [] };
  }
  if (text.includes('DELETE FROM project_hours WHERE project_id = $1')) {
    dbState.hours = [];
    return { rows: [] };
  }
  if (text.includes('INSERT INTO project_days')) {
    const [id, , sortOrder, name, longName] = params;
    dbState.days.push({ id, sort_order: sortOrder, name, long_name: longName });
    return { rows: [] };
  }
  if (text.includes('INSERT INTO project_hours')) {
    const [id, , sortOrder, name, longName] = params;
    dbState.hours.push({ id, sort_order: sortOrder, name, long_name: longName });
    return { rows: [] };
  }

  throw new Error(`Unhandled SQL in calendar sync test: ${text}`);
}

test.before(async () => {
  resetDbState();
  pool.query = (sql, params) => handleMockQuery(sql, params);
  pool.connect = async () => ({
    query: (sql, params) => handleMockQuery(sql, params),
    release: () => {},
  });

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
  pool.query = originalQuery;
  pool.connect = originalConnect;
  await pool.end();
});

test('PUT /days and /hours accept frontend { days } and { hours } payloads with en-dash time ranges and legacy { items }', async () => {
  resetDbState();

  const daysRes = await fetch(`${baseUrl}/api/projects/${projectId}/days`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
    }),
  });
  assert.equal(daysRes.status, 200);
  const daysBody = await daysRes.json();
  assert.equal(daysBody.count, 5);
  assert.deepEqual(
    daysBody.days.map((d) => d.name),
    ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
  );

  const hoursRes = await fetch(`${baseUrl}/api/projects/${projectId}/hours`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      hours: ['08:00–09:00', '09:00–10:00', '10:00–11:00', '11:00–12:00', '12:00–13:00'],
    }),
  });
  assert.equal(hoursRes.status, 200);
  const hoursBody = await hoursRes.json();
  assert.equal(hoursBody.count, 5);
  assert.deepEqual(
    hoursBody.hours.map((h) => h.name),
    ['08:00–09:00', '09:00–10:00', '10:00–11:00', '11:00–12:00', '12:00–13:00']
  );

  const legacyRes = await fetch(`${baseUrl}/api/projects/${projectId}/days`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [{ name: 'Mon', longName: 'Monday' }, 'Tue'],
    }),
  });
  assert.equal(legacyRes.status, 200);
  const legacyBody = await legacyRes.json();
  assert.equal(legacyBody.days[0].longName, 'Monday');
  assert.equal(legacyBody.days[1].name, 'Tue');
});

test('PUT /days and /hours reject duplicates and preserve native FET constraints, allocations, and long_name on rename or shrink', async () => {
  resetDbState();
  dbState.constraints = [
    {
      id: 'c0000000-0000-4000-8000-000000000001',
      constraint_type: 'ConstraintBreakTimes',
      active: true,
      payload: {
        Number_of_Break_Times: 2,
        Break_Time: [
          { Day: 'Mon', Hour: '08:00' },
          { Day: 'Fri', Hour: '13:00' },
        ],
      },
    },
    {
      id: 'c0000000-0000-4000-8000-000000000002',
      constraint_type: 'ConstraintTeacherMaxDaysPerWeek',
      active: true,
      payload: {
        Teacher_Name: 'Dr. Ada',
        Max_Days_Per_Week: 5,
      },
    },
    {
      id: 'c0000000-0000-4000-8000-000000000003',
      constraint_type: 'ConstraintTeacherNotAvailableTimes',
      active: true,
      payload: {
        Teacher: 'Dr. Ada',
        Number_of_Not_Available_Times: 1,
        Not_Available_Time: [{ Day: 'Fri', Hour: '13:00' }],
      },
    },
  ];
  dbState.allocations = [
    { day_name: 'Mon', hour_name: '08:00', duration: 1 },
    { day_name: 'Fri', hour_name: '13:00', duration: 1 },
  ];

  // Duplicate entries return 400
  const dupRes = await fetch(`${baseUrl}/api/projects/${projectId}/days`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ days: ['Mon', 'Mon'] }),
  });
  assert.equal(dupRes.status, 400);

  // Positional rename of 6 hours preserves long_name and remaps constraints + allocations
  const renameHoursRes = await fetch(`${baseUrl}/api/projects/${projectId}/hours`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      hours: [
        '08:00–09:00',
        '09:00–10:00',
        '10:00–11:00',
        '11:00–12:00',
        '12:00–13:00',
        '13:00–14:00',
      ],
    }),
  });
  assert.equal(renameHoursRes.status, 200);
  const renamedHours = await renameHoursRes.json();
  assert.equal(renamedHours.hours[0].longName, 'First Period');
  assert.equal(dbState.constraints[0].payload.Break_Time[0].Hour, '08:00–09:00');
  assert.equal(dbState.allocations[0].hour_name, '08:00–09:00');

  // Shrinking days from 5 to 4 prunes Fri slots, deletes emptied Fri-only constraint, and clamps Max_Days_Per_Week
  const shrinkDaysRes = await fetch(`${baseUrl}/api/projects/${projectId}/days`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ days: ['Mon', 'Tue', 'Wed', 'Thu'] }),
  });
  assert.equal(shrinkDaysRes.status, 200);
  assert.equal(dbState.constraints.length, 2);
  assert.equal(dbState.constraints[0].payload.Number_of_Break_Times, 1);
  assert.equal(dbState.constraints[1].payload.Max_Days_Per_Week, 4);
  assert.equal(dbState.allocations.length, 1);
});

test('PUT /hours blocks shrinking below active activity duration and blocks removing locked starting times; PATCH /projects accepts institutionName', async () => {
  resetDbState();
  dbState.maxActiveDuration = 3;

  const tooFewHoursRes = await fetch(`${baseUrl}/api/projects/${projectId}/hours`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hours: ['08:00–09:00', '09:00–10:00'] }),
  });
  assert.equal(tooFewHoursRes.status, 409);

  dbState.maxActiveDuration = 1;
  dbState.constraints = [
    {
      id: 'c0000000-0000-4000-8000-000000000099',
      constraint_type: 'ConstraintActivityPreferredStartingTime',
      active: true,
      payload: {
        Activity_Id: 1,
        Preferred_Day: 'Fri',
        Preferred_Hour: '08:00',
        Permanently_Locked: true,
      },
    },
  ];

  const lockedDayRes = await fetch(`${baseUrl}/api/projects/${projectId}/days`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ days: ['Mon', 'Tue', 'Wed', 'Thu'] }),
  });
  assert.equal(lockedDayRes.status, 409);

  const patchRes = await fetch(`${baseUrl}/api/projects/${projectId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      institutionName: 'Nordic Polytechnic',
      mode: 'Block-Planning',
      comments: 'Updated',
    }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.name, 'Nordic Polytechnic');
  assert.equal(patched.mode, 'Block-Planning');
});
