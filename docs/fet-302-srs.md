# FET-302 Software Requirements Specification (SRS)
## Automated Infeasibility Diagnosis, Portfolio Variant Comparison & Pluggable Solver Adapter

**Blueprint ID:** `FET-302`  
**Milestone:** Milestone 3 (Sprint 3): Polish, Diagnostics & Solver Optimization  
**Priority:** `P1`  
**Dependencies:** `FET-301` (`diagnosticsService`), `FET-303` (`portfolioService`)

---

## 1. Functional Requirements

### FR-1: Automated Infeasibility Diagnosis (`POST /api/projects/:projectId/diagnose`)
- Analyzes a project snapshot using `runProjectDiagnostics()` plus optional failed/timed-out job context (`jobId` or explicit `unplacedActivityIds`).
- Aggregates issues and active non-compulsory constraints into `conflictClusters` keyed by `(scopeType, target)`.
- Ranks active non-compulsory constraints into `relaxationCandidates` with plain-English `reason`, actionable `suggestion`, and `relaxationPriority`.
- Surfaces prioritized `remediationSteps` and `bottleneckActivityIds`.
- Requires authenticated user with `ADMIN` or `SCHEDULER` role.

### FR-2: Expanded Parallel Multi-Seed Portfolio Search (`POST /api/projects/:projectId/generate`)
- Expands `variants` upper bound from `3` to `10` (`1..10`).
- Supports `selectionMode` (`all | best`, default `all`) and `solver` (`fet-cl`, default `fet-cl`).
- Derives deterministic distinct random seeds (`deriveVariantSeed`) when an explicit `randomSeed` is supplied for multi-variant runs.
- Returns `{ projectId, slug, status, jobId, jobIds, variants, selectionMode, solver, timeLimitSeconds }` with HTTP `202`.

### FR-3: Portfolio Variant Comparison (`GET /api/projects/:projectId/jobs/compare`)
- Compares completed (`DONE`) jobs for a project side-by-side (all recent DONE jobs or filtered via optional `?ids=<uuid,uuid,...>` query parameter, capped at 10).
- Computes `roomOccupancy`, `teacherWorkload`, `studentGaps`, and composite `qualityIndex` (`Timetable Quality Index`, 0–100) for each variant using `portfolioService`.
- Sorts variants by highest `qualityIndex` descending, then lowest `softConflictWeight` ascending, then earliest `createdAt` ascending, returning `recommendedJobId`.

### FR-4: Pluggable `SolverAdapter` & Post-Solve Local-Search Polisher
- Defines a `SolverAdapter` contract (`name`, `describeCapabilities()`, `solve(input)`) with `FetClSolverAdapter` as default (`fet-cl`).
- Provides `polishScheduleRoomFit(slots, rooms, activities)` to tighten oversized room assignments into better-fitting available real rooms at zero extra solve cost and without introducing room/real-room slot double-bookings.

---

## 2. Non-Functional Requirements
- **NF-1 (Determinism):** Variant ranking and relaxation scoring are deterministic for identical DB snapshots and allocation sets.
- **NF-2 (Safety):** `polishScheduleRoomFit` strictly rejects rooms already occupied in `(day, hour)` (including virtual-room `<Real_Room>` allocations) and never downsizes below activity `numberOfStudents`.
- **NF-3 (Compatibility):** Existing `POST /api/projects/:projectId/generate` callers omitting `selectionMode` or `solver` continue to work identically.
