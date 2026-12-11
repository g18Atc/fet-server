# FET-301 Software Requirements Specification (SRS)
## Interactive Move Validation, Atomic Timetable Edits, and Subset Re-Solve

**Blueprint ID:** `FET-301`  
**Milestone:** Milestone 3 (Sprint 3): Polish, Analytics, E2E & Production Release  
**Epic:** `E3.1 Interactivity`  
**Priority:** `P0` (`5 SP`)  

---

## 1. Purpose
Enable schedulers to interactively validate and apply drag-and-drop timetable changes (`validate-move` and `move`) with sub-15ms conflict feedback across all 6 constraint categories, atomic PostgreSQL + Redis cache updates, and partial subset re-solving (`resolve-subset`) that keeps locked activities pinned.

## 2. Functional Requirements
### FR-1: Move Validation (`POST /api/jobs/:jobId/allocations/:allocationId/validate-move`)
- Validate moving an allocation to `(targetDay, targetHour, targetRoom?, targetRealRooms?)` across 6 clash categories:
  1. `TEACHER_CLASH`: Overlapping `(day, hour)` slots (respecting `duration`) sharing any teacher.
  2. `STUDENT_CLASH`: Overlapping `(day, hour)` slots sharing any student set across the `YEAR -> GROUP -> SUBGROUP` hierarchy.
  3. `ROOM_CLASH`: Overlapping `(day, hour)` slots on physical `room_name` or expanded virtual `real_rooms`.
  4. `ROOM_CAPACITY`: Activity cohort headcount exceeding target room or virtual real-room effective capacity.
  5. `UNAVAILABILITY`: Global `ConstraintBreakTimes` and entity unavailability (`ConstraintTeacherNotAvailableTimes`, `ConstraintStudentsSetNotAvailableTimes` with hierarchy propagation, `ConstraintRoomNotAvailableTimes`).
  6. `INVALID_OR_LOCKED_SLOT`: Invalid calendar day/hour, duration overflow, unknown room, or moving a time-locked/space-locked allocation.
- Return structured `violations[]`, `warnings[]`, `computedInMs`, and `suggestedSwaps[]` (`SWAP` 1-step swap chains and `RELOCATE` conflict-free slots).

### FR-2: Atomic Move & Swap (`POST /api/jobs/:jobId/allocations/:allocationId/move`)
- Restricted to `ADMIN` and `SCHEDULER` roles.
- Reject invalid moves with HTTP `409 Conflict` and full violation/suggestion payload.
- Support optional `swapWithAllocationId` for mutually valid atomic 2-way swaps.
- Update `timetable_allocations`, rebuild `timetable_jobs.result` (`schedule`, `views`, `summary`) in a single PostgreSQL transaction, and invalidate Redis `timetable:<jobId>` cache.

### FR-3: Subset Re-Solve (`POST /api/jobs/:jobId/resolve-subset`)
- Restricted to `ADMIN` and `SCHEDULER` roles and protected by `generateRateLimiter`.
- Pin locked allocations (or all allocations not listed in `unlockActivityIds`) using temporary `ConstraintActivityPreferredStartingTime` and `ConstraintActivityPreferredRoom` constraints without mutating persistent project constraints.
- Enqueue a new BullMQ solver job and return HTTP `202 Accepted` with `{ jobId, sourceJobId, projectId, status: 'PENDING', pinnedCount, unlockedCount }`.

## 3. Non-Functional Requirements
- **Performance:** `validateAllocationMove` executes in `< 15ms` p95 via in-memory index structures.
- **Security:** Enforces JWT authentication, organization membership isolation, and role-based authorization.
