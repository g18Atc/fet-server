# FET-212 Software Requirements Specification (SRS)
## Core Ops: Project Revisions, Atomistic Restore, and Term-Rollover Clone

**Blueprint ID:** `FET-212`  
**Milestone:** Milestone 2 (Sprint 2): Core Engine, SSE Streaming & Scheduling UX  
**Sprint Window:** `2026-12-14` → `2026-12-18`  
**Epic:** `E2.3 Core Ops`  
**Priority:** `P1` (`3 SP`)  
**Owner Role:** `BE-2`  
**Dependencies:** `FET-112`

---

## 1. Functional Requirements

### FR-1: Project Revisions Table
- Add a `project_revisions` table capturing immutable JSON snapshots of a project's full state (entities + constraints) with an auto-incrementing `revision_number` per project, a `reason`, optional `created_by`, and `created_at`.
- Table is created via SQL migration (`migrations/1700000000003_project_revisions.js`) and mirrored in `db/schema.sql` / `src/config/db.ts` `initDb()`.

### FR-2: Automatic JSON Snapshots Prior to Major Imports/Solves
- `POST /api/projects/import-fet` and `POST /api/projects` (JSON payload import) capture a `pre-import` revision of the existing project before any overwrite/mutation.
- `POST /api/projects/:projectId/generate` captures a `pre-solve` revision before compiling and enqueuing the solver job.
- Snapshots are produced via `loadProjectSnapshot()` and stored as `snapshot JSONB`.

### FR-3: List Project Revisions
- `GET /api/projects/:id/revisions` returns all revisions for a project ordered by `revision_number DESC`, each with `id`, `revisionNumber`, `reason`, `createdBy`, `createdAt`.
- Requires JWT authentication and project membership.

### FR-4: Restore a Revision (Atomic)
- `POST /api/projects/:id/revisions/:revId/restore` atomically replaces all project entities and constraints (days, hours, buildings, rooms, subjects, activity tags, teachers, student sets, activities, constraints) inside a single DB transaction (`BEGIN`/`COMMIT`/`ROLLBACK`).
- Project row metadata (name/slug) is preserved; `updated_at` is bumped.
- Requires `authenticate` + `authorize(Roles.ADMIN, Roles.SCHEDULER)`.
- Returns `404` when the project or revision is missing or the revision belongs to another project.

### FR-5: Clone Project (Term Rollover)
- `POST /api/projects/:id/clone` creates a new project carrying over selected master data optionally: `buildings`, `rooms` (with `building_id` remapping), `teachers`, and `base rules` (constraints).
- Days, hours, subjects, activity tags, student sets, activities, and solver jobs/allocations are NOT carried over (old jobs/allocations are cleared by virtue of a fresh project).
- Request body: `{ name?, slug?, carryOverBuildings?, carryOverRooms?, carryOverTeachers?, carryOverBaseRules? }` (all default true).
- Requires `authenticate` + `authorize(Roles.ADMIN, Roles.SCHEDULER)`.

### FR-6: Authorization & Security
- All new `/api/projects/*` mutation endpoints require JWT + tenant membership (`authenticate`, `enforceProjectMembership`, `authorize(Roles.ADMIN, Roles.SCHEDULER)` where mutating).
- Read endpoint (`GET revisions`) requires authentication + project membership.
- Unsafe XML (`<!DOCTYPE`, `<!ENTITY`) rejected with `400` where applicable.

---

## 2. Non-Functional Requirements

- **NF-1 (Atomicity):** Restore must be all-or-nothing inside one transaction; on failure the database rolls back to the pre-restore state.
- **NF-2 (Idempotent reads):** Listing revisions is a safe, read-only operation.
- **NF-3 (Auditability):** Each revision records `reason` (`pre-import`, `pre-solve`, `manual`) and optional `createdBy`.
- **NF-4 (Performance):** Revisions indexed by `(project_id, revision_number)` and `created_at` for fast lookup.

---

## 3. Acceptance Criteria
- [x] Restoring a revision atomically replaces project entities/constraints inside one DB transaction.
- [x] Cloning Fall→Spring preserves selected master data while clearing old jobs/allocations.

---

## 4. API Summary

| Method | Endpoint | Description | Auth |
|---|---|---|---|
| GET | `/api/projects/:id/revisions` | List revision snapshots | JWT + membership |
| POST | `/api/projects/:id/revisions/:revId/restore` | Restore revision (atomic transaction) | JWT + ADMIN/SCHEDULER |
| POST | `/api/projects/:id/clone` | Clone project carrying over master data | JWT + ADMIN/SCHEDULER |
