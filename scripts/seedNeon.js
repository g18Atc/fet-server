require('dotenv').config();
const { pool, initDb } = require('../dist/config/db');

function generateUuid() {
  const bytes = require('crypto').randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const SEED_USERS = [
  {
    email: 'admin@example.com',
    name: 'System Administrator',
    role: 'ADMIN',
    salt: 'ca9d99ac022b9bca94c80c4d0a0ee8cf',
    digest:
      'e2452acdb8128d31cd9ddd63163019cfb200ba73332f3eaf4a37f97d815e6340ad0a28a16f9d2d6a738ed89b4c9e0a1a3228bb7df216cc4db1a81213e5ac1237',
  },
  {
    email: 'scheduler@example.com',
    name: 'Timetable Scheduler',
    role: 'SCHEDULER',
    salt: '9772a979063a200ef7a936296682821f',
    digest:
      'e4409e647f4f8ad2d855f205c5765370e2cb6bc258d95b12211535cf21a279b84404720601ef242113dd572827f6f0c5e7c9da741ab8ad9db08494b1c5ea3b2f',
  },
  {
    email: 'viewer@example.com',
    name: 'Read-Only Viewer',
    role: 'VIEWER',
    salt: 'a3074e57e89605ddd656a2305f290818',
    digest:
      '4bf57b9e3bec5ea3e51a2509256df0ed208c35a6aa17c9204c3d0a82e1769eb7f36c3a8c0759fe7a4856853e641381d08e5924ac62e0607c76b25e59086b3c41',
  },
  {
    email: 'student@example.com',
    name: 'Student User',
    role: 'STUDENT',
    salt: '10fa10c174da3fde3f6ffee914f028b0',
    digest:
      '353b6784fda64aec98d264b94af9471e32a19962e5d9adc2dd5b3d9b4d36ae90468b2b50d9123eb13e4edcec99b3c81d475ed65bbe3b1dc36ea35b387195b4f7',
  },
];

async function insertUser(client, user) {
  await client.query(
    `INSERT INTO users (id, email, name, password_hash, role, is_active)
     VALUES ($1, $2, $3, $4, $5, true)
     ON CONFLICT (email) DO NOTHING`,
    [generateUuid(), user.email, user.name, `${user.salt}:${user.digest}`, user.role]
  );
}

async function seed() {
  await initDb();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const user of SEED_USERS) {
      await insertUser(client, user);
    }

    const { rows: users } = await client.query(`SELECT id, email, role FROM users ORDER BY email`);

    const projectId = generateUuid();
    await client.query(
      `INSERT INTO projects (id, slug, name, mode, comments, source)
       VALUES ($1, $2, $3, 'Official', 'Seed project for auth testing', 'seed')
       ON CONFLICT (slug) DO NOTHING`,
      [projectId, 'seed-demo-project', 'Seed Demo Project']
    );

    for (const user of users) {
      await client.query(
        `INSERT INTO project_memberships (id, project_id, user_id, role)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (project_id, user_id) DO NOTHING`,
        [generateUuid(), projectId, user.id, user.role]
      );
    }

    await client.query('COMMIT');
    console.log(
      'Seed complete. Users:',
      users.map((u) => `${u.email} (${u.role})`).join(', ')
    );
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Seed failed:', err.message);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

seed().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exitCode = 1;
});
