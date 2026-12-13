# FET-304 Software Requirements Specification (SRS)
## Daily Substitutions, High-Level Constraint Presets & Transactional Bulk APIs

**Blueprint ID:** `FET-304`  
**Milestone:** Milestone 4 (Ecosystem & Operational Workflows)  
**Priority:** `P1`  
**Dependencies:** `FET-110`, `FET-204`, `FET-301`

---

## 1. Functional Requirements

### FR-1: Daily Teacher & Room Substitution Recommender (`POST /api/jobs/:jobId/substitutions`)
- Evaluates solved timetable allocations for a job on a target `day` (and optional `hour`) given `absentTeacher` and/or `unavailableRoom`.
- Excludes teachers already teaching in the impacted slot (`(day, hour)`) and excludes virtual rooms and rooms already occupied (including via `<Real_Room>` expansion).
- Ranks teacher substitutes by subject qualification (`qualifiedSubjects`), lower weekly workload, and lower same-day workload.
- Ranks room substitutes by cohort capacity fit, seat-waste minimization, and same-building proximity.
- Requires `ADMIN` or `SCHEDULER` authorization.

### FR-2: High-Level Constraint Policy Presets (`GET/POST /api/projects/:projectId/constraints/presets`)
- `GET` returns curated preset descriptors (`keep-day-free-for-students`, `no-back-to-back-building-changes`, `reserve-rooms-for-activity-tag`, `teacher-max-daily-hours`, `students-max-gaps-per-week`) with typed parameter metadata.
- `POST` validates inputs, expands presets into canonical FET constraints passing `validateConstraintPayload()`, supports non-persistent `dryRun: true` previews, or persists inside a single PostgreSQL transaction.
- Requires `ADMIN` or `SCHEDULER` authorization for `POST`.

### FR-3: Transactional Bulk Activities (`POST /api/projects/:projectId/activities/bulk`)
- Supports atomic `create` (up to 200 items, including `splitDurations` and optional `minDaysBetween`), `update` (up to 200 UUID-keyed patches with automatic sibling `total_duration` recalculation on grouped activities), and `delete` (up to 200 UUIDs) inside `withTransaction`.
- Requires `ADMIN` or `SCHEDULER` authorization.

### FR-4: Transactional Bulk Constraints (`POST /api/projects/:projectId/constraints/bulk`)
- Supports atomic `create` (validating every constraint payload prior to inserting), `update` (bulk toggling `active` and/or updating `weightPercentage` across up to 200 UUIDs), and `delete` inside `withTransaction`.
- Requires `ADMIN` or `SCHEDULER` authorization.

---

## 2. Non-Functional Requirements
- **NF-1 (Atomicity):** Bulk writes and preset applications roll back completely if any item fails SQL/payload validation.
- **NF-2 (Safety):** Virtual rooms cannot be recommended as physical replacement rooms; `realRooms` occupancy is always honored.
- **NF-3 (Parity):** Expanded preset payloads conform strictly to the `constraintCatalog` Zod schemas compiled into `.fet` XML.
