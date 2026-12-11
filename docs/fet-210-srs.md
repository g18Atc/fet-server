# FET-210 Software Requirements Specification (SRS)

## Document Control

| Field | Value |
| :--- | :--- |
| Blueprint ID | `FET-210` |
| Milestone | Milestone 2 (Sprint 2): Core Engine, SSE Streaming & Scheduling UX |
| Epic | `E2.1 Solver UX` |
| Priority | `P0` |
| Story Points | `5 SP` |
| Owner Role | `BE-1` |
| Dependencies | `FET-109` |

## 1. Functional Requirements

### 1.1 Pre-Solve Diagnostics Endpoint
- `GET /api/projects/:projectId/diagnostics` resolves the project by UUID or slug (`404` when absent), runs pre-solve feasibility diagnostics, and returns categorized `errors[]` (hard blockers) and `warnings[]`.
- `getProjectStatistics()` in `src/services/projectService.ts` uses the same diagnostics engine so student and teacher workload statistics share identical hierarchy roll-ups and effective availability calculations.

### 1.2 Hierarchy Propagation & Effective Availability
- Activity durations assigned to parent `YEAR` or `GROUP` student sets propagate down `YEAR -> GROUP -> SUBGROUP` trees to compute `directHours`, `inheritedHours`, and total `assignedHours` for every student set.
- Global `ConstraintBreakTimes` and entity-specific `Constraint*NotAvailableTimes` (including parent student unavailability propagated to descendants) are subtracted from `days * hours` to determine `effectiveAvailableSlots`.
- Any teacher or student set whose `assignedHours > effectiveAvailableSlots` emits a hard blocker `ERROR` (`STUDENT_OVERBOOKED` or `TEACHER_OVERBOOKED`).

### 1.3 Room Capacity, Saturation & Reference Integrity
- Total active teaching hours are compared against available room-slot capacity (`ROOM_POOL_SATURATED` `ERROR` above 100%, `ROOM_POOL_NEAR_SATURATION` `WARNING` at >= 90%).
- Activity cohort sizes exceeding the maximum capacity of eligible rooms (from space constraints or all real rooms) emit `ROOM_CAPACITY_EXCEEDED`.
- Missing or dangling entity/slot references across activities, virtual rooms, and active constraints emit `DANGLING_*` `ERROR` diagnostics.

## 2. Non-Functional Requirements
- In-memory diagnostics evaluation executes in `< 150ms` after loading the project snapshot.
