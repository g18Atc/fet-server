# Minimal FET test seed

The generated upload is `backups/fet-test-seed/fet-test-seed.sql`. It is a plain
SQL schema-and-data dump built locally from the project schema and bundled
examples. It contains no live Neon records or database connection credentials.
The generated files stay out of Git.

The four accounts and passwords exactly match
[AUTH_TEST_CREDENTIALS.md](AUTH_TEST_CREDENTIALS.md). Passwords are stored as fresh
scrypt hashes and verified with the application's authentication service. All
four users belong to one test institution and have a project membership for
every fixture. Their ADMIN/SCHEDULER/VIEWER/STUDENT roles remain distinct.

| Project | Activities | Purpose |
| --- | ---: | --- |
| small-quick-test | 3 | Fast generation smoke test |
| university-timetable | 18 | University subjects, teachers, rooms and constraints |
| official-anna-university | 164 | Official FET university dataset |
| official-batna-university | 298 | Official FET dataset with student hierarchies |

These are project inputs ready for timetable generation, not precomputed solver
results. Sessions, jobs, allocations, revision history, and webhooks start empty.
The full-university JSON was excluded because it failed the current payload
validator's teacher-reference check.

## Upload and restore

Upload `fet-test-seed.sql` and its checksum through WinSCP into
`/opt/fet/backups/`. Start the FET PostgreSQL service using the existing deployment
configuration first, and stop the FET API/workers during restoration.

In PuTTY:

```bash
cd /opt/fet/backups
sha256sum -c fet-test-seed.sql.sha256
FET_DB_CONTAINER=$(docker ps --filter label=com.docker.compose.project=fet \
  --filter label=com.docker.compose.service=postgres --format '{{.ID}}')
test -n "$FET_DB_CONTAINER"
docker exec -i "$FET_DB_CONTAINER" psql -U fet -d fet -v ON_ERROR_STOP=1 \
  < /opt/fet/backups/fet-test-seed.sql
```

Use `psql` for this plain SQL file. The SQL wraps schema creation and inserts
in a transaction and refuses an application database that already has users,
projects, or organizations. Existing migration metadata can remain. No source
database URL, CA setup, or Neon access is needed.

The SQL uses the repository's schema and portable explicit-column INSERTs for
PostgreSQL 17+. Restore validation used the PostgreSQL 18 client against an
isolated local PostgreSQL 19 server; no VPS restore is claimed.

After restoring, start the API/workers with the existing deployment procedure.
Sign in using the documented accounts and generate the small quick test first.
These publicly documented passwords are for testing; change them before opening
the installation for production use.

## Recreate the fixture contents

`scripts/seed-test-fixtures.js` creates these four accounts and imports only the
selected examples. It requires a disposable localhost database named
`fet_test_seed` (or `fet_test_seed_verify`) and refuses existing users/projects.
Compile TypeScript and run versioned migrations before calling it:

```bash
# Set DATABASE_URL to the disposable localhost database; do not load the Neon URL.
node node_modules/typescript/bin/tsc
npm run migrate:up
node scripts/seed-test-fixtures.js
node scripts/seed-test-fixtures.js --verify
```

Verification checks all passwords, sessions and access tokens, memberships, and
each project's database-to-FET-XML round trip. The delivered SQL was additionally
restored into a second fresh database and passed the same checks; a second
import into that populated database was refused.
