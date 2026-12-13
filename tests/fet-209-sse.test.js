'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { pool } = require('../dist/config/db');
const {
  createSolverProgressTracker,
  parseVerboseProgressLine,
} = require('../dist/worker/solverProgress');
const {
  findHighestStageTimetableFile,
  parseHighestStageSnapshot,
} = require('../dist/worker/highestStageParser');
const { parseFetInputXml } = require('../dist/xml/fetImporter');

function stubModule(modulePath, exports) {
  const stub = new Module(modulePath);
  stub.filename = modulePath;
  stub.loaded = true;
  stub.exports = exports;
  require.cache[modulePath] = stub;
}

const realBuildRedisOptions = require('../dist/config/redis').buildRedisOptions;
stubModule(require.resolve('../dist/config/redis'), {
  buildRedisOptions: realBuildRedisOptions,
  isRedisReady: () => false,
  withTimeout: (promise) => promise,
  redis: {
    get: async () => null,
    set: async () => 'OK',
    publish: async () => 0,
  },
});

const { buildFetArgs, FetJobTimeoutError, isTimeoutFailure } = require('../dist/worker/fetWorker');

stubModule(require.resolve('../dist/worker/fetWorker'), {
  fetQueue: {
    add: async () => ({}),
    getJob: async () => null,
    getJobs: async () => [],
    close: async () => {},
  },
  buildFetArgs,
  FetJobTimeoutError,
  isTimeoutFailure,
  startFetWorker: () => ({ close: async () => {} }),
  reconcileOrphanedRunningJobs: async () => 0,
});

const { publishJobEvent } = require('../dist/worker/jobProgressBus');
const { signAccessToken } = require('../dist/services/authService');
const { app } = require('../dist/server');

function makeAuthHeader() {
  const token = signAccessToken({
    id: crypto.randomUUID(),
    email: 'scheduler@fet.local',
    name: 'Scheduler User',
    role: 'SCHEDULER',
  });
  return `Bearer ${token}`;
}

async function withServer(fn) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function parseSseFrames(raw) {
  return raw
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      let event = 'message';
      let data = '';
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      return { event, data: data ? JSON.parse(data) : null };
    });
}

test('buildFetArgs includes --verbose=true and optional random seeds', () => {
  const args = buildFetArgs('/tmp/in.fet', '/tmp/out', 60, {
    s10: 1,
    s11: 2,
    s12: 3,
    s20: 4,
    s21: 5,
    s22: 6,
  });
  assert.ok(args.includes('--inputfile=/tmp/in.fet'));
  assert.ok(args.includes('--outputdir=/tmp/out'));
  assert.ok(args.includes('--timelimitseconds=60'));
  assert.ok(args.includes('--verbose=true'));
  assert.ok(args.includes('--randomseeds10=1'));
  assert.ok(args.includes('--randomseeds22=6'));
});

test('parseVerboseProgressLine and tracker handle fragmented stdout chunks', () => {
  assert.deepEqual(
    parseVerboseProgressLine('At time 14.5 s, placed 42 of 120 activities'),
    {
      level: 'info',
      elapsedSeconds: 14.5,
      placedActivities: 42,
      totalActivities: 120,
    }
  );
  assert.equal(parseVerboseProgressLine('Highest stage: 68').stage, 68);
  assert.equal(parseVerboseProgressLine('WARNING: Time exceeded').level, 'warn');
  assert.deepEqual(parseVerboseProgressLine('Time:\t  12.5s'), {
    level: 'info',
    elapsedSeconds: 12.5,
  });
  assert.deepEqual(parseVerboseProgressLine('12\ts elapsed'), {
    level: 'info',
    elapsedSeconds: 12,
  });
  assert.deepEqual(parseVerboseProgressLine('placed   42/100'), {
    level: 'info',
    placedActivities: 42,
    totalActivities: 100,
  });
  assert.deepEqual(parseVerboseProgressLine('At\tstage   12'), {
    level: 'info',
    stage: 12,
  });
  assert.deepEqual(parseVerboseProgressLine('5\tactivities placed'), {
    level: 'info',
    placedActivities: 5,
  });

  const tracker = createSolverProgressTracker({
    jobId: 'job-test-1',
    totalActivities: 100,
    startTimeMs: Date.now() - 2000,
  });
  tracker.pushChunk(Buffer.from('At time 5 s, placed 25 '), 'stdout');
  tracker.pushChunk(Buffer.from('of 100 activities\nStage 30\n'), 'stdout');
  tracker.pushChunk(Buffer.from('Max placed activities: 20'), 'stdout');
  tracker.flush();

  const snap = tracker.snapshot('RUNNING');
  assert.equal(snap.placedActivities, 20);
  assert.equal(snap.totalActivities, 100);
  assert.equal(snap.highestStage, 30);
  assert.ok(snap.elapsedSeconds >= 5);
  assert.equal(snap.logs.length, 3);
});

test('highestStageParser locates *_highest_stage_timetable and computes unplacedActivityIds', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fet-209-test-'));
  try {
    const nested = path.join(tmpRoot, 'timetables', 'input');
    await fs.mkdir(nested, { recursive: true });
    const highestPath = path.join(nested, 'input_highest_stage_timetable.xml');
    await fs.writeFile(
      highestPath,
      `<Activities_Timetable>
        <Activity>
          <Id>1</Id>
          <Day>Monday</Day>
          <Hour>08:00</Hour>
          <Room>R101</Room>
        </Activity>
      </Activities_Timetable>`,
      'utf8'
    );

    const found = await findHighestStageTimetableFile(tmpRoot);
    assert.equal(found, highestPath);

    const sampleInputXml = `<fet version="7.14.0">
      <Days_List><Day><Name>Monday</Name></Day></Days_List>
      <Hours_List><Hour><Name>08:00</Name></Hour><Hour><Name>09:00</Name></Hour></Hours_List>
      <Subjects_List><Subject><Name>Math</Name></Subject><Subject><Name>Physics</Name></Subject></Subjects_List>
      <Teachers_List><Teacher><Name>Dr. A</Name></Teacher></Teachers_List>
      <Students_List><Year><Name>Y1</Name></Year></Students_List>
      <Rooms_List><Room><Name>R101</Name><Capacity>30</Capacity></Room></Rooms_List>
      <Activities_List>
        <Activity><Id>1</Id><Teacher>Dr. A</Teacher><Subject>Math</Subject><Students>Y1</Students><Duration>1</Duration><Active>true</Active></Activity>
        <Activity><Id>2</Id><Teacher>Dr. A</Teacher><Subject>Physics</Subject><Students>Y1</Students><Duration>1</Duration><Active>true</Active></Activity>
      </Activities_List>
    </fet>`;

    const imported = parseFetInputXml(sampleInputXml);
    const recovery = parseHighestStageSnapshot(await fs.readFile(found, 'utf8'), imported, 1);

    assert.equal(recovery.placedActivities, 1);
    assert.equal(recovery.totalActivities, 2);
    assert.equal(recovery.highestStage, 1);
    assert.deepEqual(recovery.unplacedActivityIds, [2]);
    assert.equal(recovery.unplacedActivities.length, 1);
    assert.equal(recovery.unplacedActivities[0].subject, 'Physics');
    assert.equal(recovery.partialSchedule.allocations.length, 1);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('isTimeoutFailure recognizes FetJobTimeoutError and timeout logs', () => {
  assert.equal(isTimeoutFailure(new FetJobTimeoutError('timed out')), true);
  assert.equal(
    isTimeoutFailure(new Error('wrapper', { cause: new FetJobTimeoutError('limit') })),
    true
  );
  assert.equal(isTimeoutFailure(new Error('fet-cl failed'), 'Time exceeded for generation'), true);
  assert.equal(isTimeoutFailure(new Error('Syntax error in XML')), false);
});

test('GET /api/jobs/:jobId/stream validates UUID, handles 404, and closes cleanly on TIMEOUT', async () => {
  const originalQuery = pool.query.bind(pool);
  const timeoutJobId = crypto.randomUUID();
  const missingJobId = crypto.randomUUID();

  pool.query = async (sql, params) => {
    const text = String(sql);
    if (text.includes('FROM timetable_jobs')) {
      if (params?.[0] === timeoutJobId) {
        return {
          rows: [
            {
              id: timeoutJobId,
              project_id: null,
              status: 'TIMEOUT',
              result: {
                partialSchedule: {
                  highestStage: 1,
                  totalActivities: 2,
                  days: ['Monday'],
                  hours: ['08:00'],
                  allocations: [{ activityId: 1, day: 'Monday', hour: '08:00', room: 'R101' }],
                  unplacedActivities: [
                    { id: '2', activityId: 2, subject: 'Physics', teachers: [], students: [], duration: 1 },
                  ],
                },
                unplacedActivityIds: [2],
                unplacedActivities: [
                  { id: '2', activityId: 2, subject: 'Physics', teachers: [], students: [], duration: 1 },
                ],
                highestStage: 1,
                placedActivities: 1,
                totalActivities: 2,
                logs: [],
              },
              error: 'fet-cl timed out after 60s',
              soft_conflict_weight: null,
              is_locked: false,
              created_at: new Date('2026-12-11T00:00:00Z'),
              updated_at: new Date('2026-12-11T00:01:00Z'),
            },
          ],
        };
      }
      return { rows: [] };
    }
    return { rows: [] };
  };

  try {
    await withServer(async (baseUrl) => {
      const auth = makeAuthHeader();

      const badRes = await fetch(`${baseUrl}/api/jobs/not-a-uuid/stream`, {
        headers: { Authorization: auth },
      });
      assert.equal(badRes.status, 400);

      const missRes = await fetch(`${baseUrl}/api/jobs/${missingJobId}/stream`, {
        headers: { Authorization: auth },
      });
      assert.equal(missRes.status, 404);

      const jobRes = await fetch(`${baseUrl}/api/jobs/${timeoutJobId}`, {
        headers: { Authorization: auth },
      });
      assert.equal(jobRes.status, 200);
      const jobBody = await jobRes.json();
      assert.equal(jobBody.status, 'TIMEOUT');
      assert.deepEqual(jobBody.unplacedActivityIds, [2]);
      assert.equal(jobBody.partialSchedule.allocations.length, 1);

      const streamRes = await fetch(`${baseUrl}/api/jobs/${timeoutJobId}/stream`, {
        headers: { Authorization: auth },
      });
      assert.equal(streamRes.status, 200);
      assert.ok(streamRes.headers.get('content-type').includes('text/event-stream'));
      const raw = await streamRes.text();
      const frames = parseSseFrames(raw);
      assert.equal(frames.length, 1);
      assert.equal(frames[0].event, 'timeout');
      assert.equal(frames[0].data.status, 'TIMEOUT');
      assert.deepEqual(frames[0].data.unplacedActivityIds, [2]);
      assert.equal(frames[0].data.partialSchedule.allocations.length, 1);
    });
  } finally {
    pool.query = originalQuery;
  }
});

test('GET /api/jobs/:jobId/stream streams 500ms progress frames and closes on DONE', async () => {
  const originalQuery = pool.query.bind(pool);
  const jobId = crypto.randomUUID();

  pool.query = async (sql) => {
    if (String(sql).includes('FROM timetable_jobs')) {
      return {
        rows: [
          {
            id: jobId,
            project_id: null,
            status: 'RUNNING',
            result: null,
            error: null,
            soft_conflict_weight: null,
            is_locked: false,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      };
    }
    return { rows: [] };
  };

  try {
    await withServer(async (baseUrl) => {
      const auth = makeAuthHeader();

      setTimeout(() => {
        void publishJobEvent(jobId, {
          type: 'progress',
          jobId,
          status: 'RUNNING',
          placedActivities: 12,
          totalActivities: 20,
          highestStage: 12,
          elapsedMs: 1200,
          elapsedSeconds: 1.2,
          updatedAt: new Date().toISOString(),
        });
      }, 150);

      setTimeout(() => {
        void publishJobEvent(jobId, {
          type: 'complete',
          jobId,
          status: 'DONE',
          placedActivities: 20,
          totalActivities: 20,
          highestStage: 20,
          elapsedMs: 1800,
          elapsedSeconds: 1.8,
          updatedAt: new Date().toISOString(),
        });
      }, 750);

      const streamRes = await fetch(`${baseUrl}/api/jobs/${jobId}/stream`, {
        headers: { Authorization: auth },
      });
      assert.equal(streamRes.status, 200);
      const raw = await streamRes.text();
      const frames = parseSseFrames(raw);

      assert.ok(frames.length >= 3, `Expected >= 3 SSE frames, got ${frames.length}`);
      assert.ok(frames.some((f) => f.event === 'progress' && f.data.placedActivities === 12));
      const last = frames.at(-1);
      assert.equal(last.event, 'complete');
      assert.equal(last.data.status, 'DONE');
      assert.equal(last.data.placedActivities, 20);
    });
  } finally {
    pool.query = originalQuery;
  }
});
