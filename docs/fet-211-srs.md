# FET-211 Software Requirements Specification (SRS)
## Constraint Catalog Field Descriptors, Year Division, and 7-Entity CSV Round-Trip

**Blueprint ID:** `FET-211`  
**Milestone:** Milestone 2 (Sprint 2): Core Engine, SSE Streaming & Scheduling UX  
**Epic:** `E2.3 Core Ops`  
**Priority:** `P1` (`5 SP`)  

---

## 1. Functional Requirements
### FR-1: Constraint Catalog & Payload Validation
- `GET /api/fet/catalog` exposes UI field descriptors (`fields[]`) and `modes[]` for 60 constraints spanning all 4 FET modes (`Official`, `Mornings-Afternoons`, `Block-Planning`, `Terms`), with optional `?mode=` filtering.
- `POST /api/projects/:projectId/constraints` and `PATCH /api/projects/:projectId/constraints/:constraintId` validate constraint payloads against strict Zod schemas derived from the catalog, rejecting mismatched XML keys (e.g. `Teacher` vs `Teacher_Name`) with HTTP `400` and `expectedFields`.

### FR-2: Year Division (`POST /api/projects/:projectId/students/divide-year`)
- Accepts `yearId` or `yearName`, 1–4 division `categories`, optional `separator`, and `replaceExisting`.
- Generates `GROUP` rows and (when 2+ categories are provided) Cartesian `SUBGROUP` rows linked via `parent_id` FK in a single transaction, returning `201` with created rows and the updated 3-level `tree`.

### FR-3: 7-Entity CSV Export & Import Round-Trip
- Supports `buildings`, `rooms` (linking `rooms.building_id` FK and `sets_of_real_rooms`), `subjects`, `activity-tags`, `teachers`, `students` (3-level `YEAR -> GROUP -> SUBGROUP` hierarchy with `Parent`), and `activities` (split durations such as `1+2` and `+`-delimited teachers/students/tags) across both `/export/csv/:entity` and `/import/csv/:entity`.
