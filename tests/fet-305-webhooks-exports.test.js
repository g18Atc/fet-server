const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');

const {
  maskSigningKey,
  signWebhookPayload,
  validateWebhookUrl,
} = require('../dist/services/webhookService');
const {
  escapeHtml,
  escapeXml,
  renderTimetableExcelXml,
  renderTimetableHtml,
} = require('../dist/services/exportService');

function sendHttpRequest(port, options) {
  return new Promise((resolve, reject) => {
    const rawBody = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const headers = { Connection: 'close', ...(options.cookie ? { Cookie: options.cookie } : {}) };
    if (rawBody !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(rawBody);
    }
    const req = http.request({ host: '127.0.0.1', port, path: options.path, method: options.method, headers }, (res) => {
      const buf = [];
      res.on('data', (chunk) => buf.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(buf).toString('utf8');
        const ctype = String(res.headers['content-type'] || '');
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text,
          json: ctype.includes('application/json') && text ? JSON.parse(text) : null,
        });
      });
    });
    req.on('error', reject);
    if (rawBody !== undefined) req.write(rawBody);
    req.end();
  });
}

function createServerWithDbMocks(queryResponder) {
  const distRoot = path.resolve(__dirname, '../dist');
  const stubModule = (rel, exportsValue) => {
    const abs = require.resolve(path.join(distRoot, rel));
    require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exportsValue };
  };

  stubModule('config/redis.js', {
    redis: { status: 'ready', get: async () => null, set: async () => 'OK', del: async () => 1, quit: async () => 'OK' },
    isRedisReady: () => false,
    withTimeout: async (promise) => promise,
  });
  stubModule('worker/fetWorker.js', {
    fetQueue: { add: async () => ({}), getJob: async () => null, close: async () => {}, waitUntilReady: async () => {} },
    startFetWorker: () => ({ close: async () => {} }),
    reconcileOrphanedRunningJobs: async () => 0,
  });
  stubModule('config/db.js', {
    pool: {
      query: async (sql, params = []) => queryResponder(sql, params),
      connect: async () => ({ query: queryResponder, release: () => {} }),
    },
    initDb: async () => {},
  });

  const serverEntry = require.resolve(path.join(distRoot, 'server.js'));
  delete require.cache[serverEntry];
  return require(serverEntry).app;
}

test('validateWebhookUrl enforces HTTPS and rejects local/private/metadata targets', () => {
  assert.equal(validateWebhookUrl('https://hooks.example.edu/fet').ok, true);
  assert.equal(validateWebhookUrl('http://hooks.example.edu/fet').ok, false);
  assert.equal(validateWebhookUrl('https://localhost/hook').ok, false);
  assert.equal(validateWebhookUrl('https://127.0.0.1/hook').ok, false);
  assert.equal(validateWebhookUrl('https://10.0.0.5/hook').ok, false);
  assert.equal(validateWebhookUrl('https://172.16.4.2/hook').ok, false);
  assert.equal(validateWebhookUrl('https://192.168.1.10/hook').ok, false);
  assert.equal(validateWebhookUrl('https://169.254.169.254/latest/meta-data').ok, false);
  assert.equal(validateWebhookUrl('https://[::1]/hook').ok, false);
  assert.equal(validateWebhookUrl('not-a-url').ok, false);
});

test('signWebhookPayload produces verifiable HMAC-SHA256 digests and maskSigningKey hides middle bytes', () => {
  const sampleKey = crypto.randomBytes(16).toString('hex');
  const payload = JSON.stringify({ event: 'job.completed', jobId: 'job-1' });
  const expected = `sha256=${crypto.createHmac('sha256', sampleKey).update(payload).digest('hex')}`;
  assert.equal(signWebhookPayload(payload, sampleKey), expected);
  assert.equal(maskSigningKey(sampleKey).includes('...'), true);
  assert.equal(maskSigningKey('short'), '****');
});

test('exportService safely escapes HTML/XML and renders grouped HTML & 4-sheet Excel workbooks', () => {
  assert.equal(escapeHtml('<script>'), '&lt;script&gt;');
  assert.equal(escapeXml('A & B'), 'A &amp; B');

  const input = {
    jobId: 'job-123',
    projectName: 'Engineering <Fall>',
    days: ['Monday'],
    hours: ['08:00'],
    allocations: [
      {
        fetActivityId: 7,
        dayName: 'Monday',
        hourName: '08:00',
        subjectName: 'CS101 & Labs',
        teachers: ['Prof. Hopper'],
        students: ['Y1-CS'],
        activityTags: ['Lecture'],
        roomName: 'AUD-1',
        realRooms: [],
        buildingName: 'Main',
        duration: 1,
      },
    ],
  };

  const html = renderTimetableHtml({ ...input, groupBy: 'teacher', accentColor: '#2563eb' });
  assert.equal(html.includes('@media print'), true);
  assert.equal(html.includes('Engineering &lt;Fall&gt;'), true);
  assert.equal(html.includes('Prof. Hopper'), true);

  const xml = renderTimetableExcelXml(input);
  assert.equal(xml.includes('ss:Name="Master"'), true);
  assert.equal(xml.includes('ss:Name="By Teacher"'), true);
  assert.equal(xml.includes('ss:Name="By Students"'), true);
  assert.equal(xml.includes('ss:Name="By Room"'), true);
  assert.equal(xml.includes('CS101 &amp; Labs'), true);
});

test('webhook CRUD and HTML/XLSX export endpoints respond accurately', async () => {
  const projectId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const hooks = [];

  const app = createServerWithDbMocks(async (sql, params) => {
    if (sql.includes('FROM sessions s')) {
      return {
        rows: [{
          session_id: sessionId,
          user_id: crypto.randomUUID(),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          email: 'sched@test.local',
          name: 'Scheduler',
          role: 'SCHEDULER',
        }],
        rowCount: 1,
      };
    }
    if (sql.includes('FROM project_memberships')) return { rows: [{ role: 'SCHEDULER' }], rowCount: 1 };
    if (sql.includes('FROM projects WHERE id = $1')) {
      return { rows: [{ id: projectId, slug: 'fall', name: 'Fall Term', mode: 'Official', fet_version: '7.14.0', comments: '' }], rowCount: 1 };
    }
    if (sql.includes('SELECT id, project_id, url, signing_key')) {
      return { rows: hooks, rowCount: hooks.length };
    }
    if (sql.startsWith('INSERT INTO project_webhooks')) {
      const row = {
        id: params[0],
        project_id: params[1],
        url: params[2],
        signing_key: params[3],
        events: JSON.parse(params[4]),
        active: params[5],
        description: params[6],
        last_status_code: null,
        last_triggered_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      hooks.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE project_webhooks')) {
      if (hooks.length === 0) return { rows: [], rowCount: 0 };
      hooks[0] = { ...hooks[0], active: params[2] ?? hooks[0].active };
      return { rows: [hooks[0]], rowCount: 1 };
    }
    if (sql.startsWith('DELETE FROM project_webhooks')) {
      return { rows: [], rowCount: hooks.length ? 1 : 0 };
    }
    if (sql.includes('FROM timetable_jobs WHERE id = $1')) {
      return { rows: [{ id: jobId, project_id: projectId }], rowCount: 1 };
    }
    if (sql.includes('SELECT name FROM projects')) return { rows: [{ name: 'Fall Term' }], rowCount: 1 };
    if (sql.includes('FROM project_days')) return { rows: [{ name: 'Mon' }], rowCount: 1 };
    if (sql.includes('FROM project_hours')) return { rows: [{ name: '09:00' }], rowCount: 1 };
    if (sql.includes('FROM timetable_allocations')) {
      return {
        rows: [{
          fet_activity_id: 1,
          day_name: 'Mon',
          hour_name: '09:00',
          subject_name: 'Discrete Math',
          teachers: ['Prof. Euler'],
          students: ['Y1-CS'],
          activity_tags: [],
          room_name: 'B-101',
          real_rooms: [],
          building_name: 'North',
          duration: 1,
        }],
        rowCount: 1,
      };
    }
    return { rows: [], rowCount: 0 };
  });

  const server = app.listen(0);
  const { port } = server.address();
  const cookie = `fet.session=${sessionId}`;

  try {
    const badHook = await sendHttpRequest(port, {
      method: 'POST',
      path: `/api/projects/${projectId}/webhooks`,
      cookie,
      body: { url: 'http://127.0.0.1:8080/hook' },
    });
    assert.equal(badHook.status, 400);

    const createdHook = await sendHttpRequest(port, {
      method: 'POST',
      path: `/api/projects/${projectId}/webhooks`,
      cookie,
      body: { url: 'https://sis.university.edu/hooks/fet', events: ['job.completed'] },
    });
    assert.equal(createdHook.status, 201);
    assert.ok(createdHook.json.signingKey);
    const webhookId = createdHook.json.id;

    const listHooks = await sendHttpRequest(port, {
      method: 'GET',
      path: `/api/projects/${projectId}/webhooks`,
      cookie,
    });
    assert.equal(listHooks.status, 200);
    assert.equal(listHooks.json.count, 1);
    assert.equal(listHooks.json.webhooks[0].signingKey, undefined);

    const patchHook = await sendHttpRequest(port, {
      method: 'PATCH',
      path: `/api/projects/${projectId}/webhooks/${webhookId}`,
      cookie,
      body: { active: false },
    });
    assert.equal(patchHook.status, 200);
    assert.equal(patchHook.json.active, false);

    const htmlRes = await sendHttpRequest(port, {
      method: 'GET',
      path: `/api/jobs/${jobId}/export/html?groupBy=room`,
      cookie,
    });
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.text.includes('Discrete Math'), true);

    const xlsxRes = await sendHttpRequest(port, {
      method: 'GET',
      path: `/api/jobs/${jobId}/export/xlsx`,
      cookie,
    });
    assert.equal(xlsxRes.status, 200);
    assert.equal(xlsxRes.text.includes('ss:Name="By Room"'), true);

    const delHook = await sendHttpRequest(port, {
      method: 'DELETE',
      path: `/api/projects/${projectId}/webhooks/${webhookId}`,
      cookie,
    });
    assert.equal(delHook.status, 200);
    assert.equal(delHook.json.deleted, true);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
