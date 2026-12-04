'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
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
  fetQueue: { add: async () => ({}) },
});

const {
  mapActivityTagRow,
  mapActivityRow,
  mapConstraintRow,
  mapNamedCodeRow,
  mapProjectRow,
  mapRoomRow,
  mapStudentRow,
  mapTeacherRow,
} = require('../dist/services/projectService');
const { entitiesRouter } = require('../dist/routes/entities');
const { projectsRouter } = require('../dist/routes/projects');

const projectId = '10000000-0000-4000-8000-000000000001';
const yearId = '20000000-0000-4000-8000-000000000001';
const groupId = '20000000-0000-4000-8000-000000000002';
const subgroupId = '20000000-0000-4000-8000-000000000003';
const studentRows = [
  {
    id: yearId,
    project_id: projectId,
    parent_id: null,
    level: 'YEAR',
    name: 'Year 1',
    long_name: '',
    number_of_students: 30,
    comments: '',
  },
  {
    id: groupId,
    project_id: projectId,
    parent_id: yearId,
    level: 'GROUP',
    name: 'Group A',
    long_name: '',
    number_of_students: 30,
    comments: '',
  },
  {
    id: subgroupId,
    project_id: projectId,
    parent_id: groupId,
    level: 'SUBGROUP',
    name: 'Subgroup A1',
    long_name: '',
    number_of_students: 15,
    comments: '',
  },
];

const app = express();
app.use(express.json());
app.use(entitiesRouter);
app.use(projectsRouter);

let server;
let baseUrl;
let queryHandler;
const originalQuery = pool.query.bind(pool);
const queryCalls = [];

pool.query = (sql, params) => {
  queryCalls.push({ sql: String(sql), params: params || [] });
  return queryHandler(sql, params || []);
};

test.before(async () => {
  server = http.createServer(app);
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

test('shared response mappers expose camelCase identifiers', () => {
  const mappedEntity = mapNamedCodeRow(
    {
      id: 'entity-id',
      project_id: projectId,
      name: 'Science',
      long_name: 'Science Department',
      code: 'SCI',
      comments: '',
    },
    true
  );
  assert.equal(mappedEntity.id, 'entity-id');
  assert.equal(mappedEntity.projectId, projectId);
  assert.equal(mappedEntity.longName, 'Science Department');
  assert.equal(Object.hasOwn(mappedEntity, 'project_id'), false);

  const mappedActivity = mapActivityRow(
    {
      id: 'activity-id',
      project_id: projectId,
      fet_activity_id: 14,
      activity_group_id: 0,
      subject_name: 'Science',
      teachers: [],
      students: [],
      activity_tags: [],
      duration: 1,
      total_duration: 1,
      number_of_students: 15,
      active: true,
      comments: '',
    },
    true
  );
  assert.equal(mappedActivity.id, 'activity-id');
  assert.equal(mappedActivity.projectId, projectId);
  assert.equal(mappedActivity.fetActivityId, 14);
  assert.equal(Object.hasOwn(mappedActivity, 'project_id'), false);

  const mappedEntities = [
    mapRoomRow({ id: 'room-id', project_id: projectId }, true),
    mapActivityTagRow({ id: 'tag-id', project_id: projectId }, true),
    mapTeacherRow({ id: 'teacher-id', project_id: projectId }, true),
    mapStudentRow({ id: 'student-id', project_id: projectId }, true),
  ];
  for (const entity of mappedEntities) {
    assert.ok(entity.id);
    assert.equal(entity.projectId, projectId);
    assert.equal(Object.hasOwn(entity, 'project_id'), false);
  }

  const mappedProject = mapProjectRow({
    id: projectId,
    slug: 'test-project',
    name: 'Test Project',
    mode: 'Official',
    fet_version: '7.14.0',
    comments: '',
    source: 'test',
    created_at: new Date(0),
    updated_at: new Date(0),
  });
  assert.equal(mappedProject.id, projectId);
  assert.equal(mappedProject.fetVersion, '7.14.0');

  assert.equal(
    mapNamedCodeRow({
      id: 'default-mapped-id',
      project_id: projectId,
    }).projectId,
    projectId
  );
  assert.equal(
    mapConstraintRow({
      id: 'constraint-id',
      project_id: projectId,
      category: 'TIME',
      constraint_type: 'ConstraintBasicCompulsoryTime',
      weight_percentage: 100,
      active: true,
      payload: {},
      comments: '',
    }, false).projectId,
    projectId
  );
});

test('entity POST and PATCH return both identifiers in camelCase DTOs', async (t) => {
  t.mock.method(pool, 'connect', async () => ({
    query: (sql, params) => pool.query(sql, params),
    release() {},
  }));
  const buildingId = '30000000-0000-4000-8000-000000000001';
  queryHandler = async (sql) => {
    const text = String(sql);
    if (text.includes('FROM projects WHERE id = $1')) {
      return { rows: [{ id: projectId, slug: 'test-project' }] };
    }
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(text) ||
        text.includes('UPDATE rooms SET building_name') ||
        text.includes('SELECT id, payload FROM constraints')) {
      return { rows: [] };
    }
    if (text.includes('SELECT name FROM buildings')) {
      return { rows: [{ name: 'Lab' }] };
    }
    if (text.includes('INSERT INTO buildings')) {
      return {
        rows: [
          {
            id: buildingId,
            project_id: projectId,
            name: 'Lab',
            long_name: 'Science Lab',
            code: 'SCI',
            comments: '',
          },
        ],
      };
    }
    if (text.includes('UPDATE buildings')) {
      return {
        rows: [
          {
            id: buildingId,
            project_id: projectId,
            name: 'Updated Lab',
            long_name: 'Science Lab',
            code: 'SCI',
            comments: '',
          },
        ],
      };
    }
    throw new Error(`Unexpected SQL in entity DTO test: ${text}`);
  };

  const createdResponse = await fetch(
    `${baseUrl}/api/projects/${projectId}/buildings`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Lab' }),
    }
  );
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  assert.equal(created.id, buildingId);
  assert.equal(created.projectId, projectId);
  assert.equal(created.longName, 'Science Lab');
  assert.equal(Object.hasOwn(created, 'project_id'), false);

  const updatedResponse = await fetch(
    `${baseUrl}/api/projects/${projectId}/buildings/${buildingId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Updated Lab' }),
    }
  );
  assert.equal(updatedResponse.status, 200);
  const updated = await updatedResponse.json();
  assert.equal(updated.id, buildingId);
  assert.equal(updated.projectId, projectId);
  assert.equal(updated.name, 'Updated Lab');
  assert.equal(Object.hasOwn(updated, 'project_id'), false);
});

test('project POST and PATCH return the shared camelCase project DTO', async () => {
  const projectRow = {
    id: projectId,
    slug: 'test-project',
    name: 'Test Project',
    mode: 'Official',
    fet_version: '7.14.0',
    comments: '',
    source: 'api-empty',
    created_at: new Date(0),
    updated_at: new Date(0),
  };
  queryHandler = async (sql) => {
    const text = String(sql);
    if (text.includes('SELECT id FROM projects WHERE slug = $1')) {
      return { rows: [] };
    }
    if (text.includes('INSERT INTO projects')) {
      return { rows: [projectRow] };
    }
    if (text.includes('SELECT * FROM projects WHERE id = $1')) {
      return { rows: [projectRow] };
    }
    if (text.includes('UPDATE projects')) {
      return {
        rows: [{ ...projectRow, name: 'Updated Project' }],
      };
    }
    throw new Error(`Unexpected SQL in project DTO test: ${text}`);
  };

  const createdResponse = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test Project' }),
  });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  assert.equal(created.id, projectId);
  assert.equal(created.fetVersion, '7.14.0');
  assert.equal(Object.hasOwn(created, 'fet_version'), false);

  const updatedResponse = await fetch(`${baseUrl}/api/projects/${projectId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Updated Project' }),
  });
  assert.equal(updatedResponse.status, 200);
  const updated = await updatedResponse.json();
  assert.equal(updated.id, projectId);
  assert.equal(updated.name, 'Updated Project');
  assert.equal(updated.fetVersion, '7.14.0');
  assert.equal(Object.hasOwn(updated, 'fet_version'), false);
});

test('student pagination returns a complete hierarchy tree', async () => {
  queryCalls.length = 0;
  queryHandler = async (sql, params) => {
    const text = String(sql);
    if (text.includes('FROM projects WHERE id = $1')) {
      return { rows: [{ id: projectId, slug: 'test-project' }] };
    }
    if (text.includes('SELECT COUNT(*)::int AS total') && text.includes('FROM student_sets')) {
      return { rows: [{ total: studentRows.length }] };
    }
    if (text.includes('FROM student_sets') && text.includes('LIMIT')) {
      assert.deepEqual(params, [projectId, 1, 0]);
      return { rows: [studentRows[0]] };
    }
    if (text.includes('FROM student_sets')) {
      return { rows: studentRows };
    }
    throw new Error(`Unexpected SQL in student pagination test: ${text}`);
  };

  const response = await fetch(
    `${baseUrl}/api/projects/${projectId}/students?limit=1&offset=0`
  );
  assert.equal(response.status, 200);
  const body = await response.json();

  assert.equal(body.count, 3);
  assert.equal(body.pagination.total, 3);
  assert.equal(body.studentSets.length, 1);
  assert.equal(body.studentSets[0].projectId, projectId);
  assert.equal(body.tree.length, 1);
  assert.equal(body.tree[0].projectId, projectId);
  assert.equal(body.tree[0].groups[0].subgroups[0].id, subgroupId);
  assert.ok(
    queryCalls.some(
      ({ sql }) => sql.includes('FROM student_sets') && !sql.includes('LIMIT')
    ),
    'tree data must be fetched without page limits'
  );
});

test('entity pagination applies search, limit, and offset to the page query', async () => {
  queryCalls.length = 0;
  queryHandler = async (sql, params) => {
    const text = String(sql);
    if (text.includes('FROM projects WHERE id = $1')) {
      return { rows: [{ id: projectId, slug: 'test-project' }] };
    }
    if (text.includes('SELECT COUNT(*)::int AS total') && text.includes('FROM buildings')) {
      assert.deepEqual(params, [projectId, '%Lab%']);
      return { rows: [{ total: 2 }] };
    }
    if (text.includes('FROM buildings')) {
      assert.match(text, /name ILIKE \$2/);
      assert.match(text, /LIMIT \$3\s+OFFSET \$4/);
      assert.deepEqual(params, [projectId, '%Lab%', 1, 1]);
      return {
        rows: [
          {
            id: 'building-id',
            project_id: projectId,
            name: 'Lab B',
            long_name: '',
            code: '',
            comments: '',
          },
        ],
      };
    }
    throw new Error(`Unexpected SQL in entity pagination test: ${text}`);
  };

  const response = await fetch(
    `${baseUrl}/api/projects/${projectId}/buildings?limit=1&offset=1&search=Lab`
  );
  assert.equal(response.status, 200);
  const body = await response.json();

  assert.equal(body.count, 2);
  assert.deepEqual(body.pagination, { limit: 1, offset: 1, total: 2 });
  assert.equal(body.buildings.length, 1);
  assert.equal(body.buildings[0].name, 'Lab B');
  assert.equal(body.buildings[0].projectId, projectId);
});

test('project-list pagination searches, counts, and selects the requested page', async () => {
  queryCalls.length = 0;
  queryHandler = async (sql, params) => {
    const text = String(sql);
    if (text.includes('SELECT COUNT(*)::int AS total')) {
      assert.match(text, /p\.name ILIKE \$1 OR p\.slug ILIKE \$1/);
      assert.deepEqual(params, ['%Test%']);
      return { rows: [{ total: 4 }] };
    }

    assert.match(text, /LIMIT \$2 OFFSET \$3/);
    assert.deepEqual(params, ['%Test%', 1, 2]);
    return {
      rows: [
        {
          id: projectId,
          slug: 'test-project',
          name: 'Test Project',
          mode: 'Official',
          fet_version: '7.14.0',
          comments: '',
          source: 'test',
          created_at: new Date(0),
          updated_at: new Date(0),
          days_count: 5,
          hours_count: 6,
          buildings_count: 1,
          rooms_count: 10,
          subjects_count: 4,
          activity_tags_count: 2,
          teachers_count: 12,
          student_sets_count: 8,
          activities_count: 589,
          time_constraints_count: 10,
          space_constraints_count: 5,
          jobs_count: 0,
        },
      ],
    };
  };

  const response = await fetch(
    `${baseUrl}/api/projects?limit=1&offset=2&search=Test`
  );
  assert.equal(response.status, 200);
  const body = await response.json();

  assert.equal(body.count, 4);
  assert.equal(body.projects.length, 1);
  assert.deepEqual(body.pagination, {
    limit: 1,
    offset: 2,
    search: 'Test',
    total: 4,
  });
  assert.equal(body.projects[0].fetVersion, '7.14.0');
  assert.equal(Object.hasOwn(body.projects[0], 'fet_version'), false);
  assert.equal(queryCalls.length, 2);
});

test('project detail uses one SQL COUNT query and no snapshot query', async () => {
  queryCalls.length = 0;
  queryHandler = async (sql) => {
    const text = String(sql);
    assert.match(text, /COUNT\(\*\)/);
    assert.doesNotMatch(text, /SELECT \* FROM activities/i);
    return {
      rows: [
        {
          id: projectId,
          slug: 'test-project',
          name: 'Test Project',
          mode: 'Official',
          fet_version: '7.14.0',
          comments: '',
          source: 'test',
          created_at: new Date(0),
          updated_at: new Date(0),
          days_count: 5,
          hours_count: 6,
          buildings_count: 1,
          rooms_count: 10,
          virtual_rooms_count: 2,
          subjects_count: 4,
          activity_tags_count: 2,
          teachers_count: 12,
          student_sets_count: 8,
          activities_count: 589,
          time_constraints_count: 10,
          space_constraints_count: 5,
        },
      ],
    };
  };

  const response = await fetch(`${baseUrl}/api/projects/${projectId}`);
  assert.equal(response.status, 200);
  const body = await response.json();

  assert.equal(body.id, projectId);
  assert.equal(Object.hasOwn(body, 'projectId'), false);
  assert.equal(body.counts.activities, 589);
  assert.equal(queryCalls.length, 1);
});

test('canonical and runtime schemas index every JSONB array column', () => {
  const root = path.join(__dirname, '..');
  const schema = fs.readFileSync(path.join(root, 'db', 'schema.sql'), 'utf8');
  const runtimeSchema = fs.readFileSync(
    path.join(root, 'src', 'config', 'db.ts'),
    'utf8'
  );
  const expectedIndexes = [
    'idx_activities_teachers_gin',
    'idx_activities_students_gin',
    'idx_activities_activity_tags_gin',
    'idx_teachers_qualified_subjects_gin',
    'idx_rooms_sets_of_real_rooms_gin',
    'idx_allocations_teachers_gin',
    'idx_allocations_students_gin',
    'idx_allocations_activity_tags_gin',
  ];

  for (const indexName of expectedIndexes) {
    assert.ok(schema.includes(indexName), `${indexName} missing from schema.sql`);
    assert.ok(runtimeSchema.includes(indexName), `${indexName} missing from initDb`);
  }
});

test('installer rejects unsafe archive paths', () => {
  const { isSafeArchiveEntry, validateArchiveListing } = require('../scripts/install-fet');

  assert.equal(isSafeArchiveEntry('fet-7.14.0/bin/fet-cl'), true);
  assert.equal(isSafeArchiveEntry('../outside/file'), false);
  assert.equal(isSafeArchiveEntry('fet-7.14.0/../../outside'), false);
  assert.throws(
    () => validateArchiveListing('fet-7.14.0/bin/fet-cl\n../outside/file'),
    /Unsafe path/
  );
});

test('installer downloads and extracts the FET archive using tar', async () => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'fet-installer-test-'));
  const sourceRoot = path.join(tempRoot, 'source');
  const releaseRoot = path.join(sourceRoot, 'release');
  const binaryContent = 'test FET command line binary';
  const archivePath = path.join(tempRoot, 'fet-test-bin.tar.xz');
  const installRoot = path.join(tempRoot, 'install');
  const cacheRoot = path.join(tempRoot, 'cache');
  let server;

  try {
    await fsp.mkdir(path.join(releaseRoot, 'bin'), { recursive: true });
    await fsp.writeFile(path.join(releaseRoot, 'bin', 'fet-cl'), binaryContent);

    const archive = spawnSync(
      'tar',
      ['-cJf', archivePath, '-C', sourceRoot, 'release'],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.equal(
      archive.status,
      0,
      `could not create fixture archive: ${archive.stderr || archive.error || ''}`
    );

    const archiveBytes = await fsp.readFile(archivePath);
    server = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/x-xz' });
      response.end(archiveBytes);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    const installerPath = path.join(__dirname, '..', 'scripts', 'install-fet.js');
    const env = {
      ...process.env,
      FET_ARCHIVE_URL: `http://127.0.0.1:${server.address().port}/fet-test-bin.tar.xz`,
      XDG_CACHE_HOME: cacheRoot,
    };
    await fsp.mkdir(installRoot, { recursive: true });
    const install = await new Promise((resolve) => {
      const child = spawn(process.execPath, [installerPath], {
        cwd: installRoot,
        env,
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      const timeout = setTimeout(() => child.kill(), 60_000);
      child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
      child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
      child.once('error', (error) => {
        clearTimeout(timeout);
        resolve({ status: null, stdout, stderr, error });
      });
      child.once('close', (status) => {
        clearTimeout(timeout);
        resolve({ status, stdout, stderr });
      });
    });
    assert.equal(
      install.status,
      0,
      `installer failed: ${install.stderr || install.stdout || install.error || ''}`
    );
    assert.equal(
      await fsp.readFile(path.join(installRoot, 'fet-engine', 'bin', 'fet-cl'), 'utf8'),
      binaryContent
    );
    assert.ok(
      (await fsp.readdir(path.join(cacheRoot, 'fet'))).includes('fet-test-bin.tar.xz'),
      'downloaded archive should be cached'
    );
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
});
