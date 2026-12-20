# Auth Test Credentials

These are the initial users seeded into the database by `scripts/seedNeon.ts`
(run with `npm run seed:db`). They exist for local development and acceptance
testing of the RBAC authentication mechanism only.

## Seed users

For the curated accounts-and-example-projects SQL upload, see
[Minimal FET test seed](test-seed.md). The generated seed uses the passwords below
and grants each account access to all four included example projects.

| Role | Email | Password |
|------|-------|----------|
| ADMIN | `admin@example.com` | `Admin123!` |
| SCHEDULER | `scheduler@example.com` | `Scheduler123!` |
| VIEWER | `viewer@example.com` | `Viewer123!` |
| STUDENT | `student@example.com` | `Student123!` |

## Auth flow (cookie-backed)

- `POST /api/auth/register` — register a new account (server assigns `VIEWER` role)
- `POST /api/auth/login` — validate credentials; sets an httpOnly `fet.session` cookie
- `GET /api/auth/session` — returns the current authenticated user (requires cookie)
- `POST /api/auth/logout` — destroys the session and clears the cookie

## Protected route authorization

All routes under `/api/projects`, `/api/timetables`, and `/api/jobs` require an
authenticated session (`authenticate` middleware). Mutating/generating routes
additionally require `ADMIN` or `SCHEDULER` (`authorize` middleware):

- `POST /api/timetables/generate` — ADMIN, SCHEDULER
- `POST /api/jobs/:jobId/lock` — ADMIN, SCHEDULER
- `POST /api/jobs/:jobId/unlock` — ADMIN, SCHEDULER
- `DELETE /api/jobs/:jobId` — ADMIN, SCHEDULER
- `DELETE /api/projects/:projectId` — ADMIN, SCHEDULER
- Project read routes — any authenticated member of the project
  (`enforceProjectMembership`); ADMIN bypasses membership checks

## ⚠️ Security notice

These are **development/test credentials only**. Passwords are stored as scrypt
hashes in the `users` table; the plaintext values above must **not** be used in
production. Rotate all credentials and remove this seed before deploying to any
non-local environment.
