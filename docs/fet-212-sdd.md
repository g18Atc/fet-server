# FET-212 Software Design Description (SDD)
## Core Ops: Project Revisions, Atomistic Restore, and Term-Rollover Clone

**Blueprint ID:** `FET-212`  
**Modules:** `src/services/projectService.ts`, `src/routes/projects.ts`, `migrations/1700000000003_project_revisions.js`, `db/schema.sql`, `src/config/db.ts`, `src/server.ts`, `docs/openapi.yml`

---

## 1. Database Schema

### Migration `migrations/1700000000003_project_revisions.js`
Creates `project_revisions`:
- `id` UUID PK
- `project_id` UUID FK → `projects(id) ON DELETE CASCADE`
- `revision_number` INT NOT NULL (unique per project via `(project_id, revision_number)`)
- `snapshot` JSONB NOT NULL (full `ProjectSnapshot` shape)
- `reason` TEXT NOT NULL default `'manual'`
- `created_by` UUID FK → `users(id) ON DELETE SET NULL`
- `created_at` TIMESTAMPTZ default `NOW()`
- Indexes: `idx_project_revisions_project`, `idx_project_revisions_project_rev` (unique), `idx_project_revisions_created_at`

The table is also reflected in `db/schema.sql` and `src/config/db.ts` `initDb()` for dev bootstrap parity.

---

## 2. Service Design (`src/services/projectService.ts`)

### `createProjectRevision(projectId, snapshot, opts)`
Opens a transaction, computes `revision_number = MAX(revision_number) + 1` for the project, inserts the snapshot as JSONB, returns `{ id, revisionNumber }`.

### `captureProjectRevision(projectId, opts)`
Convenience helper: loads the current snapshot via `loadProjectSnapshot()` and delegates to `createProjectRevision` with reason `pre-import` or `pre-solve`.

### `listProjectRevisions(projectId)`
Returns revisions ordered by `revision_number DESC, created_at DESC`.

### `getProjectRevision(revisionId)`
Fetches a single revision including its `snapshot` JSONB.

### `restoreProjectRevision(projectId, revisionId, restoredBy)` — Atomic Restore
1. Loads the revision and verifies `revision.projectId === projectId`.
2. `BEGIN` transaction.
3. Deletes all existing entities in FK-safe order: `constraints`, `activities`, `student_sets`, `teachers`, `activity_tags`, `subjects`, `rooms`, `buildings`, `project_hours`, `project_days`.
4. Re-inserts all entities from the stored `snapshot` in dependency order using the existing `bulkInsert` helper (days → hours → buildings → rooms → subjects → activity_tags → teachers → student_sets top-down (YEAR/GROUP/SUBGROUP) → activities → constraints).
5. `UPDATE projects SET updated_at = NOW()`.
6. `COMMIT`; on any error `ROLLBACK`.
7. Returns `{ revisionId, revisionNumber, replacedEntities[] }`.

All-or-nothing: a failure at any step rolls back the entire restore.

### `cloneProject(params)` — Term Rollover Clone
1. Resolves the source project; throws if missing.
2. `BEGIN` transaction; inserts a new `projects` row (copies `mode`, `fet_version`; `source = 'clone'`).
3. Optionally copies `buildings` (new UUIDs, recorded in an old→new id map).
4. Optionally copies `rooms`, remapping `building_id` through the map.
5. Optionally copies `teachers`.
6. Optionally copies `constraints` as "base rules".
7. Days, hours, subjects, activity tags, student sets, activities, and solver jobs/allocations are intentionally NOT carried over → old jobs/allocations are cleared on the fresh project.
8. `COMMIT`; returns the new project DTO plus `copied { buildings, rooms, teachers, constraints }`.

---

## 3. Route Design (`src/routes/projects.ts`)

| Method | Path | Auth | Handler |
|---|---|---|---|
| GET | `/api/projects/:projectId/revisions` | authenticate + membership | `listProjectRevisions` |
| POST | `/api/projects/:projectId/revisions/:revId/restore` | authenticate + authorize(ADMIN, SCHEDULER) | `restoreProjectRevision` |
| POST | `/api/projects/:projectId/clone` | authenticate + authorize(ADMIN, SCHEDULER) | `cloneProject` |

Request validation via Zod (`CloneProjectSchema`) with `parseBody`. UUID params via `parseUuidParam`. Project resolution via `resolveProject` (404 if missing).

---

## 4. Auto-Snapshot Capture Hooks
- `ingestFetXmlToDb` (and `ingestPayloadJsonToDb`): accepts `createdBy`; captures a `pre-import` revision before overwriting an existing project.
- `POST /api/projects/:projectId/generate`: captures a `pre-solve` revision via `captureProjectRevision` before compiling/enqueuing.

---

## 5. Docs
- `docs/openapi.yml`: new paths + `ProjectRevision`, `ProjectRevisionListResponse`, `ProjectRevisionRestoreResponse`, `CloneProjectRequest`, `CloneProjectResponse` schemas; `API_DIRECTORY_ENDPOINTS` updated in `src/server.ts`.
- `docs/fet-212-srs.md`, `docs/fet-212-sdd.md`.
