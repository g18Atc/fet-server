const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Writable } = require('node:stream');
const express = require('express');

const {
  DEFAULT_FET_VERSION,
  PINNED_ARCHIVE_SHA256,
  candidateUrls,
  resolveExpectedSha256,
  verifyArchiveSha256,
} = require('../scripts/install-fet');
const { buildDatabasePoolConfig } = require('../dist/config/db');
const {
  createChildLogger,
  createLogger,
  createRequestLoggerMiddleware,
  extractCorrelationIds,
} = require('../dist/config/logger');
const { slugify } = require('../dist/services/projectService');
const { app } = require('../dist/server');

function sendHttpRequest(port, requestPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: requestPath,
        method: 'GET',
        headers: { Connection: 'close', ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            json: text ? JSON.parse(text) : null,
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('FET-310 pins FET 7.14.0 SHA-256 and supports mirrored fallback URLs', async () => {
  const archiveName = `fet-${DEFAULT_FET_VERSION}-bin.tar.xz`;
  const pinnedHash = PINNED_ARCHIVE_SHA256[archiveName];
  assert.equal(DEFAULT_FET_VERSION, '7.14.0');
  assert.match(pinnedHash, /^[a-f0-9]{64}$/);
  assert.equal(resolveExpectedSha256(archiveName, ''), pinnedHash);
  assert.equal(
    resolveExpectedSha256(archiveName, 'a'.repeat(64)),
    'a'.repeat(64)
  );

  const urls = candidateUrls(
    archiveName,
    'https://mirror-one.example.org/fet/, https://mirror-two.example.net/fet'
  );
  assert.deepEqual(urls, [
    `https://lalescu.ro/liviu/fet/download/bin/${archiveName}`,
    `https://lalescu.ro/liviu/fet/download/bin/old/${archiveName}`,
    `https://www.timetabling.de/download/fet/${archiveName}`,
    `https://mirror-one.example.org/fet/${archiveName}`,
    `https://mirror-two.example.net/fet/${archiveName}`,
  ]);

  const prevMirrorUrls = process.env.FET_MIRROR_URLS;
  process.env.FET_MIRROR_URLS = 'https://mirror.example.com///';
  try {
    const flatMappedUrls = ['fet-7.14.0-bin.tar.xz', 'fet-7.13.0-bin.tar.xz'].flatMap(
      (name) => candidateUrls(name)
    );
    assert.ok(flatMappedUrls.includes('https://mirror.example.com/fet-7.14.0-bin.tar.xz'));
    assert.ok(flatMappedUrls.includes('https://mirror.example.com/fet-7.13.0-bin.tar.xz'));
  } finally {
    if (prevMirrorUrls === undefined) delete process.env.FET_MIRROR_URLS;
    else process.env.FET_MIRROR_URLS = prevMirrorUrls;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fet-sha-'));
  const sampleFile = path.join(tmpDir, archiveName);
  try {
    const bytes = Buffer.from('synthetic-fet-archive-payload');
    fs.writeFileSync(sampleFile, bytes);
    const actualSha = crypto.createHash('sha256').update(bytes).digest('hex');

    await verifyArchiveSha256(sampleFile, actualSha);
    await assert.rejects(
      () => verifyArchiveSha256(sampleFile, 'f'.repeat(64)),
      /SHA-256 mismatch/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FET-310 multi-stage Dockerfile enforces pinned checksum, non-root node user, and split targets', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /FROM\s+node:24-bookworm-slim\s+AS\s+deps/);
  assert.match(dockerfile, /FROM\s+node:24-bookworm-slim\s+AS\s+builder/);
  assert.match(dockerfile, /FROM\s+node:24-bookworm-slim\s+AS\s+runtime-base/);
  assert.match(dockerfile, /FROM\s+runtime-base\s+AS\s+api/);
  assert.match(dockerfile, /FROM\s+runtime-base\s+AS\s+worker/);
  assert.match(dockerfile, /FROM\s+runtime-base\s+AS\s+runtime/);
  assert.match(dockerfile, /ARG\s+FET_VERSION=7\.14\.0/);
  assert.match(
    dockerfile,
    /ARG\s+FET_ARCHIVE_SHA256=b632e3301113482b0c08b793b0978f1b6b0f3d77fe296bca7725813c904e4935/
  );
  assert.match(dockerfile, /USER\s+node/);
  assert.match(dockerfile, /\/health\/ready/);
  assert.match(dockerfile, /CMD\s+\["node",\s+"dist\/api\.js"\]/);
  assert.match(dockerfile, /CMD\s+\["node",\s+"dist\/workerProcess\.js"\]/);
});

test('FET-310 buildDatabasePoolConfig enforces Neon TLS sslmode=verify-full and rejects insecure Neon disable', () => {
  const neonNoQuery = buildDatabasePoolConfig(
    'postgresql://fet_user:secret@ep-cool-rain-1234.us-east-2.aws.neon.tech/neondb',
    {}
  );
  assert.match(neonNoQuery.connectionString, /sslmode=verify-full/);
  assert.deepEqual(neonNoQuery.ssl, {
    rejectUnauthorized: true,
    servername: 'ep-cool-rain-1234.us-east-2.aws.neon.tech',
  });

  const neonRequireUpgraded = buildDatabasePoolConfig(
    'postgresql://fet_user:secret@ep-cool-rain-1234.us-east-2.aws.neon.tech/neondb?sslmode=require',
    {}
  );
  assert.match(neonRequireUpgraded.connectionString, /sslmode=verify-full/);
  assert.equal(neonRequireUpgraded.ssl.rejectUnauthorized, true);

  assert.throws(
    () =>
      buildDatabasePoolConfig(
        'postgresql://fet_user:secret@ep-cool-rain-1234.us-east-2.aws.neon.tech/neondb?sslmode=disable',
        {}
      ),
    /sslmode=disable/
  );

  const localDev = buildDatabasePoolConfig('postgresql://postgres:postgres@localhost:5432/fet_dev', {
    NODE_ENV: 'development',
  });
  assert.equal(localDev.ssl, false);
});

test('FET-310 pino logger outputs structured JSON with requestId, jobId, projectId, redacts secrets, and leaves zero console.* calls in src', async () => {
  const lines = [];
  const captureStream = new Writable({
    write(chunk, _encoding, callback) {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (line.trim()) lines.push(JSON.parse(line));
      }
      callback();
    },
  });

  const prevRole = process.env.PROCESS_ROLE;
  process.env.PROCESS_ROLE = 'worker';
  try {
    const rootLog = createLogger({ level: 'info' }, captureStream);
    const jobLog = createChildLogger(
      { requestId: 'req-42', jobId: 'job-99', projectId: 'proj-77' },
      rootLog
    );
    jobLog.info(
      { password: 'super-secret-password', authorization: 'Bearer top-secret', placedActivities: 12 },
      'fet_job_completed'
    );

    assert.equal(lines.length, 1);
    assert.equal(lines[0].msg, 'fet_job_completed');
    assert.equal(lines[0].role, 'worker');
    assert.equal(lines[0].requestId, 'req-42');
    assert.equal(lines[0].jobId, 'job-99');
    assert.equal(lines[0].projectId, 'proj-77');
    assert.equal(lines[0].placedActivities, 12);
    assert.equal(lines[0].password, '[REDACTED]');
    assert.equal(lines[0].authorization, '[REDACTED]');

    const httpApp = express();
    httpApp.use(createRequestLoggerMiddleware(rootLog));
    httpApp.get('/api/projects/:projectId/jobs/:jobId', (req, res) => {
      res.json({
        requestId: req.requestId,
        correlation: extractCorrelationIds(req),
      });
    });

    const server = httpApp.listen(0);
    const { port } = server.address();
    try {
      const resp = await sendHttpRequest(port, '/api/projects/proj-abc/jobs/job-xyz', {
        'x-request-id': 'trace-req-310',
      });
      assert.equal(resp.status, 200);
      assert.equal(resp.headers['x-request-id'], 'trace-req-310');
      assert.deepEqual(resp.json, {
        requestId: 'trace-req-310',
        correlation: { projectId: 'proj-abc', jobId: 'job-xyz' },
      });

      const httpEntry = lines.find((entry) => entry.msg === 'http_request');
      assert.ok(httpEntry);
      assert.equal(httpEntry.requestId, 'trace-req-310');
      assert.equal(httpEntry.projectId, 'proj-abc');
      assert.equal(httpEntry.jobId, 'job-xyz');
      assert.equal(httpEntry.statusCode, 200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    if (prevRole === undefined) delete process.env.PROCESS_ROLE;
    else process.env.PROCESS_ROLE = prevRole;
  }

  const consoleHits = [];
  function scanSrc(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) scanSrc(fullPath);
      else if (entry.name.endsWith('.ts')) {
        const text = fs.readFileSync(fullPath, 'utf8');
        if (/console\.(log|warn|error|info|debug)/.test(text)) {
          consoleHits.push(fullPath);
        }
      }
    }
  }
  scanSrc(path.join(__dirname, '..', 'src'));
  assert.deepEqual(consoleHits, []);
});

test('FET-310 decouples src/api.ts and src/workerProcess.ts and reports processRole on /health', async () => {
  const apiSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'api.ts'), 'utf8');
  const workerProcessSource = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'workerProcess.ts'),
    'utf8'
  );
  const routesUtilsSource = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'routes', 'utils.ts'),
    'utf8'
  );

  assert.doesNotMatch(apiSource, /startFetWorker|worker\/fetWorker/);
  assert.match(apiSource, /worker\/queue/);
  assert.doesNotMatch(workerProcessSource, /\.\/server|from ['"]express['"]/);
  assert.match(routesUtilsSource, /worker\/queue/);

  const prevRole = process.env.PROCESS_ROLE;
  process.env.PROCESS_ROLE = 'api';
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const res = await sendHttpRequest(port, '/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'ok');
    assert.equal(res.json.processRole, 'api');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevRole === undefined) delete process.env.PROCESS_ROLE;
    else process.env.PROCESS_ROLE = prevRole;
  }
});

test('slugify trims leading/trailing hyphens linearly and falls back on empty slugs', () => {
  assert.equal(slugify('---Hello   World---'), 'hello-world');
  assert.match(slugify('---'), /^project-[0-9a-f]{8}$/);
});
