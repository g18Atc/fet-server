# FET-301 Software Design Description (SDD)
## Interactive Move Validation, Atomic Timetable Edits, and Subset Re-Solve

**Blueprint ID:** `FET-301`  
**Service Module:** `src/services/moveService.ts`  
**Routes:** `src/server.ts`  

---

## 1. Architecture Overview
1. **Validation Engine (`validateAllocationMove` in `src/services/moveService.ts`)**
   - Reuses `extractSlotKeys`, `getDescendants`, and `getEffectiveRoomCapacity` from `src/services/diagnosticsService.ts`.
   - Builds bidirectional student hierarchy closures (`YEAR <-> GROUP <-> SUBGROUP`) and unavailability slot sets in O(V + E) in memory.
   - Evaluates multi-hour `duration` spans against `snapshot.hours` and checks all 6 clash categories in a single pass over job allocations.
   - When blocking conflicts exist, `findSuggestedSwaps` tests 1-step mutual `SWAP` candidates with unlocked blockers and scans for up to 3 `RELOCATE` slots.

2. **Atomic Persistence & Cache Invalidation (`applyAllocationMove`)**
   - Executes inside `withTransaction(...)` (`BEGIN ... COMMIT`):
     - Updates `timetable_allocations` for the moved allocation (and optional `swapAllocation`).
     - Reconstructs `timetable_jobs.result` via `buildEnrichedTimetable(...)` so `schedule`, `views`, and `summary` stay consistent with DB rows.
   - Calls `invalidateJobCache(jobId)` (`redis.del('timetable:' + jobId)`) after commit.

3. **Subset Re-Solve (`POST /api/jobs/:jobId/resolve-subset`)**
   - Extends `compileProjectToFetXml(projectId, { extraConstraints })` in `src/services/projectService.ts` to inject temporary `ConstraintActivityPreferredStartingTime` and `ConstraintActivityPreferredRoom` entries for pinned allocations.
   - Enqueues the compiled `.fet` XML via `enqueueJob(...)` and returns `202 Accepted`.

## 2. Verification
- Unit & route tests in `tests/fet-301-interactivity.test.js` validate all 6 clash categories, `< 15ms` p95 latency, 1-step swap suggestions, `409` rejection, atomic DB + Redis invalidation, and `202` subset job queuing.
