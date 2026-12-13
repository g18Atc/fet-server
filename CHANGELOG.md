# Changelog

All notable changes to **FET Timetabling API (`fet-timetabling-api`)** are documented in this file.

## [Unreleased]

### Added
- **Signed Outgoing Project Webhooks (`FET-305`, `src/routes/webhooks.ts`, `src/services/webhookService.ts`, `src/worker/fetWorker.ts`):**
  - Added `project_webhooks` schema table (`db/schema.sql`, `src/config/db.ts`, `migrations/1700000000004_project_webhooks.js`) and `GET/POST/PATCH/DELETE /api/projects/:projectId/webhooks`.
  - Enforced strict HTTPS + SSRF host/IP filtering (`validateWebhookUrl`), `HMAC-SHA256` payload signatures (`X-FET-Signature-256`), masked `signingKeyPreview`, and non-blocking BullMQ worker notifications for `job.completed` and `job.failed`.
- **Branded HTML & Multi-Sheet Excel Timetable Exports (`FET-305`, `src/services/exportService.ts`, `src/server.ts`):**
  - Added `GET /api/jobs/:jobId/export/html` (`@media print` styling, `groupBy=master|teacher|students|room`, sanitized hex accent colors) and `GET /api/jobs/:jobId/export/xlsx` (4-sheet Excel SpreadsheetML workbook: `Master`, `By Teacher`, `By Students`, `By Room`).
- **Roadmap Completion (`future.md`, `README.md`, `postman/fet-timetabling-api.postman_collection.json`, `docs/api-endpoints-documentation.pdf`):**
  - Synchronized API collections, reference PDF, and roadmap status across FET-204, FET-302, FET-304, and FET-305.
- **Cookie-Backed RBAC Authentication & Project Access Control (`src/routes/auth.ts`, `src/middleware/auth.ts`, `src/services/authService.ts`):**
  - Added `users`, `sessions`, and `project_memberships` tables in `db/schema.sql` and `src/config/db.ts` (16 tables total).
  - Added `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/session`, and `POST /api/auth/logout` with scrypt password hashing and `httpOnly` `fet.session` cookies.
  - Protected `/api/projects`, `/api/timetables`, `/api/jobs`, `/api/examples`, and `/api/debug` with `authenticate`, `enforceProjectMembership`, and `authorize(ADMIN, SCHEDULER)` on mutating/generating endpoints.
  - Added `scripts/seedNeon.js` seeding RBAC test users and `seed-demo-project` memberships (documented in `docs/AUTH_TEST_CREDENTIALS.md`) and `tests/auth.test.js`.
- **Collection Pagination & Search (`FET-109`):** Added optional `?limit=1..200&offset=&search=` query parameters with `pagination: { limit, offset, total }` response metadata across `GET /api/projects` and all 9 entity collections (`days`, `hours`, `buildings`, `rooms`, `subjects`, `activity-tags`, `teachers`, `students` preserving full `tree`, `activities`), while keeping unpaginated full-list behavior when no pagination parameter is passed.
- **PostgreSQL JSONB `GIN` Indexes (`db/schema.sql`, `src/config/db.ts`):** Added 8 idempotent `USING GIN (... jsonb_path_ops)` indexes on `activities` (`teachers`, `students`, `activity_tags`), `teachers` (`qualified_subjects`), `rooms` (`sets_of_real_rooms`), and `timetable_allocations` (`teachers`, `students`, `activity_tags`).
- **Cross-Platform Node.js FET Installer (`scripts/install-fet.js`, `scripts/install-fet.sh`):** Replaced shell-only archive installation logic with a cross-platform Node.js installer (`scripts/install-fet.sh` now delegates to `scripts/install-fet.js`).
- **Acceptance Test Suite (`tests/fet-api-acceptance.test.js`, `package.json`):** Added `npm test` (`tsc && node --test`) covering camelCase DTO mapping, pagination/search, student tree preservation, single-query project counts, GIN index parity, and archive installer safety.
- **Specifications, Roadmap & Tooling (`docs/fet-109-srs.md`, `docs/fet-109-sdd.md`, `future.md`, `.infisical.json`, `package-lock.json`):** Added FET-109 SRS/SDD specs, prioritized improvement roadmap, Infisical workspace config, and deterministic npm lockfile.
- **SonarCloud Slack Alerts (`.github/workflows/slack-sonarcloud-alerts.yml`):** Added automated Slack alerts on failed `SonarCloud Code Analysis` check runs using the `SONAQUBE_SLACK` secret.

### Changed
- **Normalized CamelCase DTO Responses (`src/services/projectService.ts`, `src/routes/projects.ts`, `src/routes/entities.ts`):** Standardized project and entity `GET`/`POST`/`PATCH` responses through `mapProjectRow` and shared entity mappers (`id` + `projectId`, no snake_case database columns exposed).
- **Single-Query Project Detail (`GET /api/projects/:projectId`):** Replaced full `loadProjectSnapshot()` materialization with a single correlated SQL `COUNT(*)` query.

### Security
- **Allowlisted CORS (`src/server.ts`):** Restricted CORS origins to validated `http:`/`https:` entries configured via `CORS_ORIGINS` (with local dev defaults).
- **Hardened FET Installer (`scripts/install-fet.js`):** Resolved `tar` exclusively from fixed system directories with a restricted `PATH` and set installed binary permissions to owner-only `0o700`.

## [2.0.0] - 2026-12-02

### Added
- **Official FET 7.14.0 Reverse-Engineering Analysis (`docs/fet-analysis.md`):**
  - Cataloged official FET limits, modes, desktop UI menus (`fetmainform_template.ui`), and top constraints across all 267 official FET examples.
- **Complete 13-Table Relational PostgreSQL Schema (`db/schema.sql`, `src/config/db.ts`):**
  - Added `projects`, `project_days`, `project_hours`, `buildings`, `rooms`, `subjects`, `activity_tags`, `teachers`, `student_sets` (3-level `YEAR -> GROUP -> SUBGROUP` tree), `activities`, `constraints` (lossless storage for all 150+ FET time & space constraint types), and `timetable_allocations`.
  - Upgraded `timetable_jobs` non-destructively with `project_id`, `random_seed`, `time_limit_seconds`, `soft_conflict_weight`, and `is_locked`.
  - Enabled automatic SSL detection for Neon DB (`neon.tech` / `sslmode=`) in `src/config/db.ts`.
- **Full FET UI Parity REST APIs (`src/routes/`):**
  - **Engine Catalog:** `GET /api/fet/catalog` exposing official FET limits, modes, CSV entities, views, and constraint definitions.
  - **Projects & File Operations (`src/routes/projects.ts`):** Full project CRUD (`GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:projectId` by UUID or slug), `POST /api/projects/import-fet`, `GET /api/projects/:projectId/export/fet`, `GET /api/projects/:projectId/export/json`, `GET /api/projects/:projectId/export/csv/:entity`, `POST /api/projects/:projectId/import/csv/:entity`, `GET /api/projects/:projectId/statistics`, `POST /api/projects/:projectId/generate` (single or multiple variants `1..3`), `GET /api/projects/:projectId/jobs`, and `GET /api/projects/:projectId/timetable/latest`.
  - **FET Data CRUD (`src/routes/entities.ts`):** Complete CRUD for `days`, `hours`, `buildings`, `rooms` (real & virtual), `subjects`, `activity-tags`, `teachers` (`qualifiedSubjects`, `targetNumberOfHours`), `students` (flat list + nested 3-level tree), and `activities` (including FET-style split subactivity creation with automatic `ConstraintMinDaysBetweenActivities`).
  - **Constraints CRUD (`src/routes/constraints.ts`):** `GET/POST/PATCH/DELETE /api/projects/:projectId/constraints` supporting all FET time and space constraints.
  - **Allocations & Timetable Lock/Unlock (`src/server.ts`, `src/worker/fetWorker.ts`):** Automatic persistence of solved placements into `timetable_allocations`, query endpoint `GET /api/jobs/:jobId/allocations`, and `POST /api/jobs/:jobId/lock` / `POST /api/jobs/:jobId/unlock`.
- **Neon DB Data Ingestion (`src/scripts/seedNeon.ts`, `npm run seed:db`):**
  - Added 3 extra official FET datasets (`german-secondary-virtual-rooms.fet`, `sharif-university.fet`, `argentina-horario-isj.fet`) alongside existing datasets.
  - Seeded all 8 complete FET projects (3,334 relational records across 11 tables) into Neon PostgreSQL.
- **Slack CI Notification (`.github/workflows/slack-pr-merged.yml`):**
  - Automated Slack Block Kit notification on every PR merged to `main`.

### Changed
- Upgraded `src/xml/fetImporter.ts` to extract all raw `Time_Constraints_List` and `Space_Constraints_List` entries losslessly.
- Updated `docs/openapi.yml`, `postman/fet-timetabling-api.postman_collection.json`, `docs/api-endpoints-documentation.pdf`, and `README.md` to v2.0.0.
- Added `409 Conflict` handling for PostgreSQL unique violations (`23505`).

## [1.0.0] - 2026-12-01

### Added
- Initial Express + TypeScript + BullMQ + Upstash Redis + Neon PostgreSQL + `fet-cl` wrapper server.
- Full FET 7.14.0 Zod validation schema (`src/xml/schema.ts`), XML serializer (`src/xml/fetSerializer.ts`), `.fet` importer (`src/xml/fetImporter.ts`), and multi-view output parser (`src/xml/fetParser.ts`).
- Non-sudo `scripts/install-fet.sh` hardened for Render with HTTPS/TLS 1.2+ enforcement, XZ integrity verification, `$XDG_CACHE_HOME` build caching, and Python `tarfile` fallback.
- Upstash Redis TLS TCP + REST URL/token adapter (`src/config/redis.ts`) with non-blocking PostgreSQL fallback.
- Health liveness (`GET /health`) and deep readiness (`GET /health/ready`) endpoints.
- Stateless timetable endpoints, example runner endpoints, Postman v2.1 collection, OpenAPI 3.0.3 YAML for Bruno, and PDF API reference.
