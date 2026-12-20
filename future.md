# Future Improvements Roadmap — `fet-server` & FET Engine Platform

This document captures a comprehensive, code-verified engineering and product audit of **`fet-server` (v2.0.0)** alongside the underlying **FET 7.14.0 (`fet-cl`)** timetabling engine. Every item below identifies a concrete limitation or opportunity so the team can prioritize, ticket, and implement upgrades that take this platform well beyond desktop FET.

---

## Implementation Status Tracker

The roadmap retains original audit motivations, including hosted-provider
examples. Current production uses self-hosted PostgreSQL/Redis on the VPS,
main-branch Woodpecker deployment, and shared monitoring. Use
[current VPS operations](docs/vps-deployment.md),
[API collections](docs/api-reference.md), and [Kuma setup](docs/uptime-kuma.md)
for the active topology and URLs.

| Section | Title | Status | Tracking / PR |
| :--- | :--- | :--- | :--- |
| **1.1–1.3** | BullMQ `lockDuration`, orphan `RUNNING` recovery, `POST /jobs/:jobId/cancel` | **Completed** | Merged on `develop` |
| **1.4** | Cascading entity rename propagation + pre-solve integrity checks | **Completed** | Merged on `develop` |
| **1.5–1.6** | `autoAssignAnyRoomIfUnconstrained` + `<Real_Room>` virtual room parsing | **Completed** | Merged on `develop` |
| **1.7, 1.10** | Single-query project `COUNT(*)` + normalized camelCase DTOs (`FET-109`) | **Completed** *(live 25ms benchmark pending DB run)* | PR #46 (`develop`) |
| **1.8** | GIN indexes + entities pagination (`FET-109`) & constraints/allocations pagination (`FET-204`) | **Completed** | PR #46 & PR #72 (`FET-204`) |
| **1.9** | Full CSV import parity (`buildings`, 3-level `students`, `activities`) + `total_duration` sync | **Completed** | Merged on `develop` |
| **1.11** | `.gitignore` hygiene, TLS hardening & versioned migrations (`node-pg-migrate`) | **Completed** | `develop` & PR #72 (`FET-204`) |
| **2.1–2.2** | Cookie/RBAC auth, multi-tenant orgs, rate limiting, `helmet`, XML security, audit logs | **Completed** | Merged on `develop` |
| **2.3–2.5** | API/Worker split (`src/api.ts`, `src/workerProcess.ts`), multi-stage `Dockerfile` + SHA-256, CI, JSON logs & `/metrics` | **Completed** | PR #72 (`FET-204`) |
| **3.1** | Deep pre-solve feasibility analyzer & `YEAR -> GROUP -> SUBGROUP` roll-up (`/diagnostics`) | **Completed** | `FET-301` (`develop`) |
| **3.2** | Automated infeasibility diagnosis (`POST /api/projects/:projectId/diagnose`) | **Completed** | PR #73 (`FET-302`) |
| **3.3** | Live SSE solve streaming (`GET /api/jobs/:jobId/stream`) & `highest_stage` partial recovery | **Completed** | Merged on `develop` |
| **3.4–3.5** | Portfolio variants (`1..10`) + `/jobs/compare` + `SolverAdapter` + local-search room-fit polisher | **Completed** *(optional external Python OR-Tools microservice future)* | PR #73 (`FET-302`) |
| **3.6** | Interactive `/validate-move`, `/move`, `/resolve-subset` (`FET-301`) + daily `/substitutions` (`FET-304`) | **Completed** | `FET-301` & PR #74 (`FET-304`) |
| **3.7** | Typed constraint catalog + high-level policy presets (`GET/POST .../constraints/presets`) | **Completed** | `develop` & PR #74 (`FET-304`) |
| **3.8** | `divide-year`, `clone`, `revisions` (`develop`) + transactional `/activities/bulk` & `/constraints/bulk` (`FET-304`) | **Completed** | `develop` & PR #74 (`FET-304`) |
| **3.9** | `/analytics`, `.ics` feeds (`FET-303`) + signed HTTPS webhooks + printable HTML & Excel XML exports (`FET-305`) | **Completed** | `FET-303` & PR #75 (`FET-305`) |

---

## Executive Priority Overview

| Priority | Focus Area | Key Outcomes |
| :--- | :--- | :--- |
| **P0 (Critical)** | Reliability bugs, security & data integrity | Auth/RBAC, rate limiting, orphan job recovery, job cancellation, entity rename propagation, `lockDuration` fix, virtual room `<Real_Room>` parsing, auto-room fallback |
| **P1 (High)** | Performance, architecture & DevOps | Split API & Worker processes, reproducible `Dockerfile` with pinned checksums, JSONB GIN indexes, pagination, lightweight `COUNT(*)` queries, automated test suite + CI, versioned DB migrations |
| **P2 (Differentiators)** | Surpassing desktop FET UX & solver usability | Live SSE/WebSocket solve progress + partial timetable recovery, deep feasibility & infeasibility (MUS) diagnostics, interactive move/swap validation & partial re-solve, typed schemas for all 150+ constraints, `Divide Year by Categories` wizard |
| **P3 (Scale & Ecosystem)** | Optimization & institutional integrations | Parallel multi-seed portfolio ranking, pluggable hybrid solver (`fet-cl` + OR-Tools CP-SAT / Timefold), teacher/room substitution engine, `.ics` calendar feeds, `.xlsx`/PDF exports, project cloning & revision history, outgoing webhooks |

---

## Part 1: Concrete Bugs, Performance & Consistency Gaps in `fet-server`

These findings were identified directly in the current codebase and should be addressed first.

### 1.1 BullMQ `lockDuration` vs. `timeLimitSeconds` Mismatch (`src/worker/fetWorker.ts`, `src/routes/projects.ts`)
- **Current State:** `POST /api/projects/:projectId/generate` allows `timeLimitSeconds` up to **600s** (watchdog timeout up to **615s** in `runFetBinary`), while the BullMQ worker sets `lockDuration: 120_000` (120s) without explicit `stalledInterval` / `maxStalledCount` tuning.
- **Risk:** Long university solves (e.g., Sharif, German Virtual Rooms, or large custom datasets) can be marked stalled if Redis latency or heavy GC interrupts lock renewal.
- **Improvement:** Align BullMQ worker options (`lockDuration`, `lockRenewTime`, `stalledInterval`, `maxStalledCount: 1`), send periodic heartbeats (`job.updateProgress(...)`) while `fet-cl` runs, and tie queue timeout cleanly to `timeLimitSeconds`.

### 1.2 Orphaned `RUNNING` Jobs After Restart, Deploy, or OOM (`src/worker/fetWorker.ts`, `src/server.ts`)
- **Current State:** When the Render container restarts, deploys, or hits the 512MB RAM cap mid-solve, `timetable_jobs` rows stay permanently stuck in `status = 'RUNNING'`.
- **Improvement:** Add a startup reconciliation sweep in `bootstrap()` (and/or periodic cleaner) that checks `RUNNING` jobs whose BullMQ job is no longer active and marks them `FAILED` (with a clear restart/OOM message) or safely re-queues them.

### 1.3 Missing Active Job Cancellation (`POST /api/jobs/:jobId/cancel`)
- **Current State:** `DELETE /api/jobs/:jobId` deletes the PostgreSQL record and removes the job from BullMQ, **but if `fet-cl` is currently executing, the spawned child process is never terminated** and continues consuming CPU/RAM until its timeout expires.
- **Improvement:** Track active child processes in an in-memory map (or Redis Pub/Sub cancel channel for multi-worker setups) keyed by `jobId`. Add `POST /api/jobs/:jobId/cancel` (and wire `DELETE /api/jobs/:jobId`) to send `SIGTERM` → `SIGKILL` to `fet-cl`, clean up the temp work directory, and set job status to `CANCELLED`.

### 1.4 Cascading Rename Breakage Across Denormalized Entity Names (`db/schema.sql`, `src/routes/entities.ts`)
- **Current State:** `activities` (`subject_name`, `teachers`, `students`, `activity_tags`), `rooms.building_name`, `teachers.qualified_subjects`, and `constraints.payload` store entity **names as strings**, not foreign keys. Renaming a teacher, room, subject, building, or student set via `PATCH` leaves stale strings in activities and constraints, causing `fet-cl` to fail on the next solve.
- **Improvement:**
  1. When `PATCH` changes an entity's `name`, run an atomic transaction propagating the rename across dependent tables (`activities`, `rooms`, `teachers.qualified_subjects`, and matching `constraints.payload` keys).
  2. Add a referential-integrity pre-flight check (`GET /api/projects/:projectId/validate`) that catches any dangling references before calling `fet-cl`.

### 1.5 Silent `UNASSIGNED` Rooms on New Projects Built via API (`src/services/projectService.ts`)
- **Current State:** FET **never assigns rooms** to activities unless at least one space constraint (e.g., `ConstraintSubjectPreferredRooms`, `ConstraintActivityPreferredRooms`, `ConstraintStudentsSetHomeRoom`, etc.) requests room allocation. While `fetSerializer.ts` handles fallback room assignment when explicit space constraints are absent, `compileProjectToFetXml()` does **not** — meaning any user who creates rooms and activities via the REST API without manually authoring space constraints gets a solved timetable where every slot has `room: null`.
- **Improvement:** Add an opt-in project/generate option (e.g., `autoAssignAnyRoomIfUnconstrained: true` by default on `POST /api/projects/:projectId/generate`) that injects default `ConstraintActivityPreferredRooms` covering all real rooms for activities not matched by any explicit space constraint, while warning the user in `/statistics`.

### 1.6 Virtual Room `<Real_Room>` Assignments Dropped During XML Parsing (`src/xml/fetParser.ts`)
- **Current State:** `parseActivitiesXml()` only reads `<Room>` from `*_activities.xml`. When FET 7.x schedules an activity into a **Virtual Room** (`is_virtual = true`), FET outputs both `<Room>` (the virtual room name) and one or more `<Real_Room>` elements listing the actual physical rooms reserved. Those `<Real_Room>` entries are currently discarded.
- **Improvement:** Parse `<Real_Room>` arrays in `fetParser.ts`, expose `realRooms: string[]` on `ScheduledSlot`, persist `real_rooms JSONB` in `timetable_allocations`, and index real rooms properly in `views.byRoom` so room-occupancy views never miss rooms reserved via virtual rooms!

### 1.7 `GET /api/projects/:projectId` Loads Entire Snapshot Into Memory Just for Counts (`src/routes/projects.ts`) — **Completed in PR #46 (`FET-109`)**
- **Implemented State:** Replaced `loadProjectSnapshot(project.id)` with a single correlated SQL `COUNT(*)` subquery in `GET /api/projects/:projectId`.
- **Remaining:** Verify the `< 25 ms` target on the 589-activity German Virtual Rooms dataset against a live PostgreSQL instance (acceptance tests currently assert the SQL shape via mocked queries).

### 1.8 Missing Pagination, Search & JSONB `GIN` Indexes (`db/schema.sql`, `src/routes/entities.ts`, `src/server.ts`) — **Partially Completed in PR #46 (`FET-109`)**
- **Completed in PR #46 (`FET-109`):**
  - Added optional `?limit=1..200&offset=&search=` pagination and `pagination: { limit, offset, total }` metadata across `GET /api/projects` and all 9 entity collections (`days`, `hours`, `buildings`, `rooms`, `subjects`, `activity-tags`, `teachers`, `students` preserving full `tree`, `activities`).
  - Added 8 idempotent `USING GIN (... jsonb_path_ops)` indexes in both `db/schema.sql` and `src/config/db.ts` covering `activities` (`teachers`, `students`, `activity_tags`), `teachers` (`qualified_subjects`), `rooms` (`sets_of_real_rooms`), and `timetable_allocations` (`teachers`, `students`, `activity_tags`).
- **Remaining:** Add `?limit=&offset=&search=` pagination to `GET /api/projects/:projectId/constraints` and `GET /api/jobs/:jobId/allocations`.

### 1.9 Incomplete CSV Import Parity & Subactivity `total_duration` Sync (`src/services/projectService.ts`, `src/routes/entities.ts`)
- **Current State:**
  - `importCsvIntoProject()` only supports 5 entities (`subjects`, `activity-tags`, `teachers`, `rooms`, `students`), hardcodes all imported students to `level = 'YEAR'` (`parent_id = null`), ignores room `building_id` resolution, and omits `buildings` and `activities` CSV import (which desktop FET supports).
  - `PATCH /api/projects/:projectId/activities/:activityId` can change `duration` on a single subactivity without recalculating `total_duration` across siblings sharing `activity_group_id`.
- **Improvement:**
  - Support full 3-level student CSV import (`Year, Group, Subgroup, Number_of_Students`), `buildings` CSV, `activities` CSV (including split durations), and `building_id` linking on `rooms` CSV import.
  - Automatically recalculate `total_duration` for all activities in the same `activity_group_id` whenever a subactivity's duration changes or a subactivity is deleted.

### 1.10 API Response Shape Normalization (`src/routes/projects.ts`, `src/routes/entities.ts`) — **Completed in PR #46 (`FET-109`)**
- **Implemented State:** Standardized project and entity `GET`, `POST`, and `PATCH` endpoints through `mapProjectRow` and shared entity row mappers in `src/services/projectService.ts`, returning camelCase DTOs with `id` (and `projectId` on entities) without exposing raw snake_case columns.

### 1.11 Database SSL Configuration, Schema Migrations & Repo Hygiene (`src/config/db.ts`, `.gitignore`)
- **Current State:**
  - `pg` emits a deprecation warning for `sslmode=require` (upcoming `pg v9` libpq semantics), and `rejectUnauthorized: false` disables certificate verification.
  - Schema changes rely solely on `CREATE TABLE IF NOT EXISTS` in `initDb()`, which cannot handle column renames, type changes, or backfills cleanly.
  - `.gitignore` contains duplicated entries (`node_modules/`, `dist/`, `fet-engine/`, `.env.*`, `*.log`, `*.tar.xz`), and `npm audit` currently reports 2 dependency advisories.
- **Improvement:** Adopt a versioned SQL migration runner (`node-pg-migrate` or Drizzle), configure explicit TLS verification for Neon (`sslmode=verify-full`), clean up `.gitignore`, and resolve npm dependency advisories.

---

## Part 2: Security, Multi-Tenancy, Scaling & DevOps Improvements

### 2.1 Authentication, Authorization (RBAC) & Multi-Tenant Isolation
- **Gap:** All endpoints — including destructive `DELETE /api/projects/:projectId`, `POST /api/debug/raw-xml`, and CPU-intensive `/generate` — are currently unauthenticated and globally shared.
- **Improvement:**
  - Add `organizations`, `users`, and `organization_members` (`ADMIN`, `SCHEDULER`, `VIEWER`) tables and scope `projects` / `timetable_jobs` by `organization_id`.
  - Protect all `/api/*` routes with JWT / OAuth2 bearer auth (and API keys for programmatic integrations), plus PostgreSQL Row-Level Security (RLS) for defense-in-depth.

### 2.2 Rate Limiting, Payload Hardening & Audit Trail
- **Improvement:**
  - Add Redis-backed rate limiting (`express-rate-limit` + `rate-limit-redis`), stricter limits on `/generate` and `/import-fet`, and per-organization active-job quotas.
  - Add `helmet` security headers and XML guardrails (reject XML DOCTYPE/entity expansion and cap max activity/constraint counts per plan tier).
  - Add an `audit_logs` table recording who modified entities/constraints, triggered solves, or locked/published schedules.

### 2.3 Decouple API & Solver Worker Processes for Horizontal Scaling
- **Gap:** `src/server.ts` currently runs the Express HTTP server and the BullMQ `fet-cl` worker in the **same** single-process 512MB Render Free container (`concurrency: 1`), which also sleeps after 15 minutes of inactivity.
- **Improvement:**
  - Split entrypoints into `src/api.ts` (lightweight autoscaling HTTP server) and `src/workerProcess.ts` (dedicated background worker container with multi-core concurrency `Math.max(1, os.cpus().length - 1)`).
  - For burst workloads (e.g., exam/semester kickoff week), support spawning on-demand Cloud Run Jobs / Fly Machines / AWS ECS tasks per solve so large universities can run 10+ parallel variants without queuing behind other tenants.

### 2.4 Reproducible `Dockerfile` & Checksum-Verified FET Engine Distribution
- **Gap:** `scripts/install-fet.sh` downloads `fet-7.14.0-bin.tar.xz` dynamically from `lalescu.ro` during Render builds with no SHA-256 verification and assumes x86_64 Linux + compatible glibc/Qt shared libraries.
- **Improvement:**
  - Ship a multi-stage `Dockerfile` that pins `FET_VERSION`, verifies the archive's **SHA-256 checksum**, mirrors the binary artifact in GitHub Releases or object storage (R2/S3) as a primary source, and supports ARM64 Linux by compiling `fet-cl` from source in the builder stage if needed.

### 2.5 Automated Testing, CI Quality Gate & Observability
- **Current State:** `tests/fet-api-acceptance.test.js` (`npm test`) now provides 10 Node test runner acceptance checks with mocked PostgreSQL covering FET-109 DTOs, pagination, GIN index declarations, and `install-fet.js`. However, there is still no live-DB integration/E2E suite, no GitHub Actions CI test workflow on PRs, and no structured observability.
- **Improvement:**
  - Expand test coverage (`vitest`/`node --test` + `supertest`) for XML serializer/importer round-trips, parser (`<Real_Room>`, soft conflicts), CSV import/export, statistics roll-ups, and full CRUD + `fet-cl` E2E solves in CI.
  - Replace `console.log`/`console.error` with structured JSON logging (`pino`) including `requestId`, `jobId`, `projectId`, and solve duration metrics, plus Prometheus/OpenTelemetry metrics (`fet_solve_duration_seconds`, `fet_queue_depth`, `fet_soft_conflict_weight`).

---

## Part 3: Overcoming FET 7.14.0 Engine Limitations (Building a Better-Than-FET Platform)

Desktop FET's C++ recursive swapping heuristic is extraordinarily fast at finding feasible school/university timetables, **but** it has well-known algorithmic, diagnostic, and workflow limitations. Addressing these at the platform layer is what will make the new software genuinely superior to desktop FET.

### 3.1 Deep Pre-Solve Feasibility Analyzer & Student-Tree Roll-Up
- **FET Limitation:** FET allows users to enter impossible data (e.g., over-booked student subgroups or insufficient specialized lab rooms) and only fails ambiguously during generation. Our current `getProjectStatistics()` also counts student hours only by exact string match — missing the fact that an activity assigned to `Year-1` consumes hours for every child `Group` (`Y1-CS-A`) and `Subgroup` (`Y1-CS-A1`)!
- **Improvement:** Build `GET /api/projects/:projectId/diagnostics` (run automatically before `/generate`) that checks:
  1. **Hierarchical Student Load Roll-Up:** Propagate hours down `YEAR -> GROUP -> SUBGROUP` (and check against `totalWeeklySlots - unavailableSlots - breakTimes`).
  2. **Effective Availability Capacity:** For every teacher, student subgroup, and room, verify `requiredHours <= availableSlots` after subtracting `ConstraintBreakTimes` and `*NotAvailableTimes`.
  3. **Room-Pool Saturation Analysis:** Group activities by space constraints (e.g., all `Lab` activities competing for `CMP-LAB-1` & `CMP-LAB-2`) and warn if `demandHours > poolCapacityHours`.
  4. **Room Size vs. Cohort Size Check:** Flag activities whose `numberOfStudents` exceeds every eligible preferred/home room's `capacity`.
  5. **Contradictory Hard Constraints:** Detect direct clashes (e.g., `ConstraintActivityPreferredStartingTime` placed inside `ConstraintBreakTimes` or teacher unavailability; `MinDaysBetweenActivities` > available days).

### 3.2 Automated Infeasibility Diagnosis (Minimal Unsatisfiable Subset / Conflict Explainer)
- **FET Limitation (Pain Point #1):** When a timetable is unsolvable, `fet-cl` loops until timeout and outputs only which activity it was stuck on (`Cannot place activity X`), NOT which conflicting constraints caused the deadlock.
- **Improvement:** Add an optional **"Diagnose Unsolvable Timetable"** workflow (`POST /api/projects/:projectId/diagnose`):
  - When a solve times out, capture FET's `highest_stage_timetable` and difficulty-ordered activity list to show the exact bottleneck activities.
  - Run automated quick-probe solves that selectively relax soft constraints (`< 100%`) or binary-search over recently added hard constraints (`ConstraintTeacherMaxGaps`, `NotAvailableTimes`, `HomeRoom`) to pinpoint the minimal set of conflicting rules and suggest actionable fixes in plain English.

### 3.3 Real-Time Live Solve Progress Streaming (SSE / WebSockets) & Partial Timetable Recovery
- **FET Limitation:** `fet-cl` runs as a batch CLI process; clients currently poll `GET /api/jobs/:jobId` and receive nothing useful if the job times out.
- **Improvement:**
  - Run `fet-cl` with `--verbose=true` (parsing progress lines: placed activities count, highest stage reached, elapsed time) and stream live progress events via Redis Pub/Sub → **SSE (`GET /api/jobs/:jobId/stream`)**.
  - On timeout, parse FET's `*_highest_stage_timetable` / `*_data_and_timetable.fet` output (if generated) and return the **best partial schedule + list of unplaced activities** so schedulers can immediately see where the solver got stuck rather than losing the entire run.

### 3.4 Parallel Multi-Seed Portfolio Search & Multi-Objective Quality Ranking
- **FET Limitation:** Each `fet-cl` process runs a single-threaded random search and stops as soon as it finds **one** feasible timetable — it does **not** keep searching for a lower-conflict or fairer schedule.
- **Improvement:**
  - Upgrade `variants` into a **Parallel Portfolio Search** (`POST /api/projects/:projectId/generate` with `variants: 1..10`, `selectionMode: 'best' | 'all'`), running seeds concurrently across worker cores.
  - Score every finished variant with an institutional **Timetable Quality Index (0–100)** combining:
    - FET `soft_conflict_weight`
    - Teacher gap count & fairness variance across faculty
    - Student gap count & daily hour balance
    - Room capacity fit efficiency (penalizing 15-student tutorials in 120-seat lecture halls)
    - Cross-building transitions per teacher/student
  - Provide `GET /api/projects/:projectId/jobs/compare?ids=...` to compare variants side-by-side and promote the winning variant as the official published timetable.

### 3.5 Pluggable Hybrid Solver Architecture (`fet-cl` + Google OR-Tools CP-SAT / Timefold)
- **FET Limitation:** FET's heuristic excels at feasibility under rigid school rules, but struggles with true mathematical cost minimization, student elective sectioning (assigning individual students to course sections to minimize clashes), and proven optimality/infeasibility certificates.
- **Improvement:** Introduce a `SolverAdapter` interface (`fet-cl` as default adapter) so the exact same Neon DB project model can optionally invoke:
  - **FET `fet-cl`** — ultra-fast classic school/university scheduling.
  - **OR-Tools CP-SAT** (Python/Node microservice) — optimal soft-objective minimization, elective student sectioning, and exact UNSAT core explanations.
  - **Post-Solve Local-Search Polisher** — takes a feasible FET schedule and performs fast room-fit swaps & gap-reduction moves without breaking any hard constraints.

### 3.6 Interactive Manual Editing, Live Move/Swap Validation & Targeted Partial Re-Solve
- **FET Limitation:** Manual post-generation tweaks in desktop FET are notoriously tedious (locking/unlocking constraints and re-running).
- **Improvement:**
  - **`POST /api/jobs/:jobId/allocations/:allocationId/validate-move`** & **`/move`**: Sub-10ms clash detector for frontend drag-and-drop UIs — checks teacher double-booking, full `YEAR -> GROUP -> SUBGROUP` student clashes, room double-booking, virtual-room real-room clashes, room capacity, and unavailability; returns exact violation list and **suggested valid swap chains** (e.g., *"Swap A with B to free Room 204"*).
  - **Targeted Partial Re-Solve (`POST /api/jobs/:jobId/resolve-subset`)**: Automatically locks all untouched activities and asks `fet-cl` to re-schedule only a selected subset (e.g., one department, a newly added course, or activities displaced by a room closure).
  - **Daily Cover / Substitution Assistant (`POST /api/jobs/:jobId/substitutions`)**: Given an absent teacher or unavailable room on a specific day/hour, instantly ranks qualified, free substitute teachers (using `qualified_subjects` + current workload) and free rooms with matching capacity/tags.

### 3.7 Full Typed Schema Coverage for All 150+ FET Constraints, All 4 FET Modes & Smart Presets
- **Current Gap:** `GET /api/fet/catalog` documents 30 constraints, `POST /constraints` accepts unvalidated `payload: Record<string, unknown>`, and FET's 3 specialized modes (`Mornings-Afternoons`, `Block-Planning`, `Terms`) have mode-specific XML elements/constraints not yet first-class in validation or UI schemas.
- **Improvement:**
  - Build a complete typed Zod + JSON Schema registry covering FET 7.14.0's constraint catalog (including `<Teacher>` vs `<Teacher_Name>` tag enforcement, valid weight ranges, and mode-specific constraints for `Mornings-Afternoons`, `Block-Planning`, and `Terms`).
  - Expose UI form descriptors in `GET /api/fet/catalog` so the frontend renders dynamic constraint forms automatically.
  - Add **High-Level Policy Presets / Natural-Language Templates** (e.g., *"Keep Fridays free for Year-4"*, *"No back-to-back building hops"*, *"Reserve labs strictly for Lab-tagged sessions"*) that expand into exact FET constraints with one click.

### 3.8 Academic Workflow Wizards & Project Lifecycle Management
- **Improvement:**
  - **Divide Year by Categories Wizard (`POST /api/projects/:projectId/students/divide-year`)**: Mirrors FET's most-used student setup feature — automatically generates non-overlapping `Groups` and Cartesian `Subgroups` from categories (e.g., `Section [A, B]` × `Language [French, Spanish]` × `Elective [AI, Security]`).
  - **Project Cloning & Term Rollover (`POST /api/projects/:projectId/clone`)**: Clone Fall 2026 → Spring 2027 with options to carry over buildings, rooms, teachers, and base constraints while resetting activities/jobs.
  - **Project Versioning, Diff & Undo/Redo (`project_revisions`)**: Snapshot project state before major imports/edits/solves so users can roll back mistakes or compare two versions.
  - **Bulk Operations & Smart Templates**: Batch create/update/delete for activities and constraints (`POST /api/projects/:projectId/activities/bulk`, bulk toggle `active`, bulk weight adjustment).

### 3.9 Modern Exports, Calendar Subscriptions, Webhooks & Utilization Analytics
- **FET Limitation:** Desktop FET outputs legacy static HTML tables and raw XML/CSV.
- **Improvement:**
  - **Live iCalendar (`.ics`) Feeds (`GET /api/projects/:projectId/calendar/:type/:name.ics`)**: Signed read-only calendar URLs so teachers, students, and room displays subscribe directly in Google Calendar, Outlook, and Apple Calendar.
  - **Branded PDF & Multi-Sheet Excel (`.xlsx`) Exports**: Print-ready grids grouped by teacher, student set, room, and master timetable, with custom institution logo/colors and term dates.
  - **Outgoing Webhooks (`job.completed`, `job.failed`, `timetable.published`)**: Signed webhook deliveries for seamless integration with SIS/LMS systems (Moodle, Canvas, Google Classroom, PowerSchool, Banner).
  - **Analytics & Heatmap API (`GET /api/jobs/:jobId/analytics`)**: Room occupancy heatmaps by day × hour, unused room-slot identification, teacher workload equity scores, student idle-gap histograms, and peak building congestion metrics.

---

## Part 4: Suggested Phased Implementation Plan

### Sprint 1 — Stability, Security & Correctness Foundation (P0)
1. Fix `lockDuration` alignment, orphan `RUNNING` job startup recovery, and `POST /api/jobs/:jobId/cancel` (kill child `fet-cl`).
2. Add virtual room `<Real_Room>` parsing (`fetParser.ts` + `timetable_allocations.real_rooms`) and optional `autoAssignAnyRoomIfUnconstrained` in `compileProjectToFetXml()`.
3. Implement cascading entity rename propagation on `PATCH` + pre-solve referential integrity check.
4. Add JWT/API-key authentication, organization multi-tenancy, `helmet`, and Redis-backed rate limiting.
5. **[Completed in PR #46 / `FET-109`]** Normalize camelCase responses across `POST`/`PATCH`, replace `loadProjectSnapshot()` in `GET /api/projects/:projectId` with SQL `COUNT(*)`, and add JSONB `GIN` indexes + pagination on projects & 9 entity collections *(pagination for `/constraints` & `/allocations` + live 25ms benchmark remain)*.

### Sprint 2 — Architecture, CI/CD & DevOps Hardening (P1)
1. Split API (`src/api.ts`) and Worker (`src/workerProcess.ts`) into separate processes with multi-core worker concurrency.
2. Add multi-stage `Dockerfile` with pinned `FET_VERSION` + SHA-256 verification and mirrored binary fallback.
3. Introduce versioned DB migrations (`node-pg-migrate` / Drizzle) and explicit Neon TLS verification.
4. Add `vitest` + `supertest` unit/integration/E2E suite, GitHub Actions CI workflow, structured `pino` logging, and `npm audit` remediation.

### Sprint 3 — Surpassing Desktop FET UX & Diagnostics (P2)
1. Implement hierarchical `YEAR -> GROUP -> SUBGROUP` roll-up in `/statistics` + deep pre-solve feasibility diagnostics (`/diagnostics`).
2. Add live SSE solve progress streaming (`GET /api/jobs/:jobId/stream`) and `highest_stage` partial timetable recovery on timeout.
3. Implement automated infeasibility diagnosis (`/diagnose`) to identify conflicting constraint sets.
4. Build drag-and-drop conflict-checking move/swap API (`/validate-move`, `/move`) + targeted partial re-solve (`/resolve-subset`).
5. Expand typed constraint Zod schemas & JSON Schema catalog for all 150+ constraints and all 4 FET modes, plus `Divide Year by Categories` wizard and full 7-entity CSV import.

### Sprint 4 — Optimization, Analytics & Institutional Ecosystem (P3)
1. Upgrade multi-variant generation to parallel multi-seed portfolio search with automated Timetable Quality Index scoring and variant comparison API.
2. Add `SolverAdapter` abstraction with optional OR-Tools CP-SAT / local-search polisher.
3. Build daily teacher/room substitution recommender (`/substitutions`), project cloning, and revision snapshots (`project_revisions`).
4. Ship `.ics` calendar subscription feeds, styled PDF / multi-sheet `.xlsx` exports, room/teacher utilization heatmap analytics, and outgoing signed webhooks.
