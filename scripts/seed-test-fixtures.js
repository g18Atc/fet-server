'use strict';
// Build the documented demo dataset only in a disposable local database.
const fs = require('node:fs');
const { randomUUID, randomBytes, scryptSync } = require('node:crypto');
const assert = require('node:assert/strict');

const url = new URL(process.env.DATABASE_URL || '');
const disposableLocal = ['127.0.0.1', 'localhost'].includes(url.hostname) && /^\/fet_test_seed(?:_verify)?$/.test(url.pathname);
const explicitVpsSeed = process.argv.includes('--initialize-vps-test-db') &&
  ['postgres', '127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/fet';
if (!disposableLocal && !explicitVpsSeed) {
  throw new Error('Use a disposable localhost database named fet_test_seed or fet_test_seed_verify');
}
const { pool, initDb } = require('../dist/config/db');
const { authenticateUser, createSession, getSession, destroySession, issueTokenPair, verifyAccessToken } = require('../dist/services/authService');
const { TimetablePayloadSchema } = require('../dist/xml/schema');
const { parseFetInputXml } = require('../dist/xml/fetImporter');
const { ingestPayloadJsonToDb, ingestFetXmlToDb, compileProjectToFetXml } = require('../dist/services/projectService');

const accounts = [...fs.readFileSync('docs/AUTH_TEST_CREDENTIALS.md', 'utf8').matchAll(
  /^\|\s*(ADMIN|SCHEDULER|VIEWER|STUDENT)\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|/gm
)].map(([, role, email, password]) => ({ role, email, password }));
assert.equal(accounts.length, 4);
const fixtures = [
  ['small-quick-test', 'examples/small-quick-test.json', 'json'],
  ['university-timetable', 'examples/university-timetable.json', 'json'],
  ['official-batna-university', 'examples/official-fet/batna-university-mechanical.fet', 'xml'],
  ['official-anna-university', 'examples/official-fet/anna-university-chennai.fet', 'xml'],
];

async function verify() {
  const users = (await pool.query('SELECT email,role FROM users ORDER BY email')).rows;
  assert.equal(users.length, 4);
  for (const account of accounts) {
    const user = await authenticateUser(account.email, account.password);
    assert.ok(user, `Login failed: ${account.email}`);
    assert.equal(user.role, account.role);
    assert.ok(user.organizationId);
    const session = await createSession(user.id);
    assert.equal((await getSession(session)).id, user.id);
    await destroySession(session);
    assert.equal(verifyAccessToken(issueTokenPair(user).accessToken).role, account.role);
    const memberships = (await pool.query('SELECT count(*)::int AS n FROM project_memberships WHERE user_id=$1', [user.id])).rows[0].n;
    assert.equal(memberships, 4);
  }
  const projects = (await pool.query('SELECT id,slug FROM projects ORDER BY slug')).rows;
  assert.equal(projects.length, 4);
  const stats = [];
  for (const project of projects) {
    const xml = await compileProjectToFetXml(project.id);
    assert.ok(xml);
    const parsed = parseFetInputXml(xml);
    assert.ok(parsed.activities.length > 0);
    stats.push({ slug: project.slug, activities: parsed.activities.length, rooms: parsed.rooms.length });
  }
  if (!explicitVpsSeed) {
    for (const table of ['sessions', 'timetable_jobs', 'timetable_allocations', 'project_webhooks']) {
      assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0);
    }
  }
  console.log(JSON.stringify({ verifiedAccounts: users, projects: stats }));
}

(async () => {
  try {
    if (process.argv.includes('--verify')) return await verify();
    await initDb();
    if (explicitVpsSeed && (await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n > 0) {
      return await verify(); // An already seeded database is checked, never reset.
    }
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n, 0, 'Users table must be empty');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM projects')).rows[0].n, 0, 'Projects table must be empty');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM organizations')).rows[0].n, 0, 'Organizations table must be empty');
    const organizationId = randomUUID();
    await pool.query('INSERT INTO organizations(id,slug,name) VALUES($1,$2,$3)', [organizationId, 'fet-test-institution', 'FET Test Institution']);
    const users = [];
    for (const account of accounts) {
      const id = randomUUID();
      const salt = randomBytes(16).toString('hex');
      const hash = `${salt}:${scryptSync(account.password, salt, 64).toString('hex')}`;
      await pool.query('INSERT INTO users(id,email,name,password_hash,role,is_active) VALUES($1,$2,$3,$4,$5,true)', [id, account.email, `Test ${account.role}`, hash, account.role]);
      await pool.query('INSERT INTO organization_members(id,organization_id,user_id,role) VALUES($1,$2,$3,$4)', [randomUUID(), organizationId, id, account.role === 'STUDENT' ? 'VIEWER' : account.role]);
      users.push({ ...account, id });
    }
    for (const [slug, file, kind] of fixtures) {
      const content = fs.readFileSync(file, 'utf8');
      const result = kind === 'json'
        ? await ingestPayloadJsonToDb({ payload: TimetablePayloadSchema.parse(JSON.parse(content)), slug, source: 'test-fixture', organizationId })
        : await ingestFetXmlToDb({ fetXml: content, slug, name: slug === 'official-anna-university' ? 'Official FET — Anna University Chennai' : 'Official FET — Batna University', source: 'official-fet-7.14.0', organizationId });
      for (const user of users) {
        await pool.query('INSERT INTO project_memberships(id,project_id,user_id,role) VALUES($1,$2,$3,$4)', [randomUUID(), result.projectId, user.id, user.role]);
      }
    }
    await verify();
  } finally { await pool.end(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
