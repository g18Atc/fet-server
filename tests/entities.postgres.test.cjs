const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const { test } = require('node:test');
const express = require('express');
const { Pool } = require('pg');

const databaseUrl = process.env.TEST_DATABASE_URL;
const sqlSchema = 'db/schema.sql';
const entityRoutes = {
  buildings: 'buildings', rooms: 'rooms', subjects: 'subjects', teachers: 'teachers',
  student_sets: 'students', activity_tags: 'activity-tags',
};

test('entity HTTP mutations are atomic and project-scoped in PostgreSQL', {
  skip: !databaseUrl && 'Set TEST_DATABASE_URL to a disposable PostgreSQL database',
}, async (t) => {
  const schema = `entity_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: databaseUrl });
  await admin.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    try {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await admin.end();
    }
  });

  const url = new URL(databaseUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  const { pool } = require('../dist/config/db');
  const { entitiesRouter } = require('../dist/routes/entities');
  const { redis } = require('../dist/config/redis');
  const { fetQueue } = require('../dist/worker/fetWorker');
  t.after(async () => {
    redis.disconnect();
    await fetQueue.close();
  });
  const app = express();
  app.use(express.json(), entitiesRouter);
  app.use((_error, _req, res, _next) => res.status(500).json({ error: 'Transaction failed' }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await pool.end();
  });
  await pool.query(await readFile(sqlSchema, 'utf8'));

  const project = randomUUID();
  const otherProject = randomUUID();
  const query = (sql, args) => pool.query(sql, args);
  const request = (path, method, body) => fetch(
    `http://127.0.0.1:${server.address().port}/api/projects/${project}/${path}`,
    { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
  );
  const ids = Object.fromEntries(Object.keys(entityRoutes).map((table) => [table, randomUUID()]));
  const virtual = randomUUID();
  const constraint = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  const standalone = randomUUID();
  await query("INSERT INTO projects (id, slug, name) VALUES ($1, 'one', 'One'), ($2, 'two', 'Two')", [project, otherProject]);

  for (const table of ['buildings', 'subjects', 'activity_tags']) {
    await query(`INSERT INTO ${table} (id, project_id, name) VALUES ($1, $2, 'Shared')`, [ids[table], project]);
  }
  await query("INSERT INTO teachers (id, project_id, name, qualified_subjects) VALUES ($1, $2, 'Shared', $3)", [ids.teachers, project, JSON.stringify(['Shared', 'Shared Annex'])]);
  await query("INSERT INTO student_sets (id, project_id, level, name) VALUES ($1, $2, 'YEAR', 'Shared')", [ids.student_sets, project]);
  await query("INSERT INTO rooms (id, project_id, name, building_id, building_name) VALUES ($1, $2, 'Shared', $3, 'Shared')", [ids.rooms, project, ids.buildings]);
  await query("INSERT INTO rooms (id, project_id, name, is_virtual, sets_of_real_rooms) VALUES ($1, $2, 'Combo', true, $3)", [virtual, project, JSON.stringify([['Shared', 'Shared Annex'], ['Shared']])]);
  const payload = { Teacher_Name: 'Shared', Subject: 'Shared', Students: 'Shared', Building: 'Shared',
    Preferred_Room: ['Shared', 'Shared Annex'], Activity_Tag_Name: 'Shared', Note: 'Shared' };
  await query("INSERT INTO constraints (id, project_id, category, constraint_type, payload) VALUES ($1, $2, 'SPACE', 'Test', $3)", [constraint, project, JSON.stringify(payload)]);
  await query(`INSERT INTO activities
    (id, project_id, fet_activity_id, activity_group_id, subject_name, teachers, students, activity_tags, duration, total_duration)
    VALUES ($1, $5, 1, 1, 'Shared', '["Shared"]', '["Shared"]', '["Shared"]', 2, 5),
           ($2, $5, 2, 1, 'Shared', '["Shared"]', '["Shared"]', '["Shared"]', 3, 5),
           ($3, $5, 3, 0, 'Shared', '["Shared"]', '["Shared"]', '["Shared"]', 4, 4),
           ($4, $6, 1, 1, 'Shared', '["Shared"]', '["Shared"]', '["Shared"]', 8, 8)`,
  [first, second, standalone, randomUUID(), project, otherProject]);

  for (const [table, segment] of Object.entries(entityRoutes)) {
    const response = await request(`${segment}/${ids[table]}`, 'PATCH', { name: `Updated ${table}` });
    assert.equal(response.status, 200, await response.text());
  }

  const activities = await query('SELECT * FROM activities WHERE project_id = $1', [project]);
  for (const activity of activities.rows) {
    assert.equal(activity.subject_name, 'Updated subjects');
    assert.deepEqual(activity.teachers, ['Updated teachers']);
    assert.deepEqual(activity.students, ['Updated student_sets']);
    assert.deepEqual(activity.activity_tags, ['Updated activity_tags']);
  }
  const untouched = (await query('SELECT * FROM activities WHERE project_id = $1', [otherProject])).rows[0];
  assert.equal(untouched.subject_name, 'Shared');
  assert.deepEqual(untouched.teachers, ['Shared']);
  assert.equal((await query('SELECT building_name FROM rooms WHERE id = $1', [ids.rooms])).rows[0].building_name, 'Updated buildings');
  assert.deepEqual((await query('SELECT sets_of_real_rooms FROM rooms WHERE id = $1', [virtual])).rows[0].sets_of_real_rooms,
    [['Updated rooms', 'Shared Annex'], ['Updated rooms']]);
  assert.deepEqual((await query('SELECT qualified_subjects FROM teachers WHERE id = $1', [ids.teachers])).rows[0].qualified_subjects,
    ['Updated subjects', 'Shared Annex']);
  assert.deepEqual((await query('SELECT payload FROM constraints WHERE id = $1', [constraint])).rows[0].payload, {
    Teacher_Name: 'Updated teachers', Subject: 'Updated subjects', Students: 'Updated student_sets',
    Building: 'Updated buildings', Preferred_Room: ['Updated rooms', 'Shared Annex'],
    Activity_Tag_Name: 'Updated activity_tags', Note: 'Shared',
  });

  await query(`CREATE FUNCTION reject_test_constraint_update() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'forced constraint update failure'; END; $$;
    CREATE TRIGGER reject_update BEFORE UPDATE ON constraints
    FOR EACH ROW EXECUTE FUNCTION reject_test_constraint_update();`);
  const failed = await request(`subjects/${ids.subjects}`, 'PATCH', { name: 'Rollback test' });
  assert.equal(failed.status, 500);
  assert.equal((await query('SELECT name FROM subjects WHERE id = $1', [ids.subjects])).rows[0].name, 'Updated subjects');
  assert.equal((await query('SELECT subject_name FROM activities WHERE id = $1', [first])).rows[0].subject_name, 'Updated subjects');

  const updates = await Promise.all([
    request(`activities/${first}`, 'PATCH', { duration: 6 }),
    request(`activities/${second}`, 'PATCH', { duration: 7 }),
  ]);
  assert.deepEqual(updates.map((response) => response.status), [200, 200]);
  const totals = async () => (await query(
    'SELECT total_duration FROM activities WHERE project_id = $1 AND activity_group_id = 1 ORDER BY fet_activity_id',
    [project]
  )).rows.map((row) => row.total_duration);
  assert.deepEqual(await totals(), [13, 13]);
  assert.equal((await request(`activities/${first}`, 'DELETE')).status, 200);
  assert.deepEqual(await totals(), [7]);
  assert.equal((await request(`activities/${second}`, 'DELETE')).status, 200);
  assert.deepEqual(await totals(), []);
  const single = await request(`activities/${standalone}`, 'PATCH', { duration: 9 });
  assert.equal(single.status, 200);
  assert.equal((await single.json()).total_duration, 9);
  assert.equal((await query('SELECT total_duration FROM activities WHERE project_id = $1', [otherProject])).rows[0].total_duration, 8);
});
