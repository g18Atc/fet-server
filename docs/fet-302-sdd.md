# FET-302 Software Design Description (SDD)
## Automated Infeasibility Diagnosis, Portfolio Variant Comparison & Pluggable Solver Adapter

**Blueprint ID:** `FET-302`  
**Modules:** `src/services/solverAdapter.ts`, `src/services/diagnoseService.ts`, `src/services/portfolioService.ts`, `src/routes/projects.ts`, `src/server.ts`, `docs/openapi.yml`

---

## 1. Pluggable Solver Adapter (`src/services/solverAdapter.ts`)
- Exports `SolverAdapterCapabilities`, `SolverExecutionInput`, `SolverExecutionResult`, `SolverAdapter`, `FetClSolverAdapter`, and `getSolverAdapter(solverName)`.
- `getSolverAdapter('fet-cl')` returns the active `FetClSolverAdapter` delegating execution to the FET CLI runner (`fet-cl`) while exposing capability metadata (`supportsRoomFitPolish`, `supportsSeededPortfolio`, `supportsPartialRecovery`).
- `polishScheduleRoomFit(slots, rooms, activities)`:
  1. Indexes non-virtual rooms (`!isVirtual`) sorted by `capacity ASC`.
  2. Tracks occupied physical rooms per `(day, hour)` slot including both `room` and `realRooms`.
  3. For single-room placements (`realRooms.length <= 1`) where an unused real room exists in the same `(day, hour)` with `capacity >= numberOfStudents` and strictly tighter `capacity < currentRoom.capacity`, reassigns `slot.room` and updates the slot occupancy map.

---

## 2. Infeasibility Diagnosis Engine (`src/services/diagnoseService.ts`)
- Reuses `runProjectDiagnostics(snapshot)` to collect hard blockers and warnings.
- Builds overloaded teacher/student sets and maps active non-compulsory constraints onto `(scopeType, target)` buckets.
- Computes `relaxationPriority` from:
  - Soft vs hard weights (`weightPercentage < 100` prioritized first),
  - Direct overlap with unplaced/bottleneck activity IDs (`+50`),
  - Overloaded teacher/student entities (`+30` / `+25`),
  - Space restrictions or tight `MinDays` rules (`+15` / `+10`).
- Route `POST /api/projects/:projectId/diagnose` loads `loadProjectSnapshot`, optionally loads `timetable_jobs.result.unplacedActivityIds` when `jobId` is provided, and returns `DiagnosisReport`.

---

## 3. Portfolio Metrics & Variant Comparison (`src/services/portfolioService.ts`)
- Consolidates shared metric helpers (`computeRoomOccupancy`, `computeTeacherWorkload`, `computeStudentGaps`, `computeTimetableQualityIndex`) used by both `/api/jobs/:jobId/analytics` in `src/server.ts` and `compareProjectVariants` in `src/routes/projects.ts`.
- `compareProjectVariants` scores each variant on TQI (0–100) and ranks `(TQI DESC, softConflictWeight ASC, createdAt ASC)`, returning `{ projectId, comparedCount, recommendedJobId, variants }`.
