# FET-209 Software Requirements Specification (SRS)

## Document Control

| Field | Value |
| :--- | :--- |
| Blueprint ID | `FET-209` |
| Milestone | Milestone 2 (Sprint 2): Core Engine, SSE Streaming & Scheduling UX |
| Epic | `E2.1 Solver UX` |
| Priority | `P0` |
| Story Points | `5 SP` |
| Owner Role | `BE-2` |
| Dependencies | `FET-110` |

## 1. Functional Requirements

### 1.1 Verbose Solver Execution
- The backend worker (`src/worker/fetWorker.ts`) invokes `fet-cl` with `--verbose=true` on every timetable generation job.
- Output chunks from stdout and stderr are buffered line by line and parsed for placed activity count, total activity count, stage/highest stage, elapsed seconds, and log severity.

### 1.2 Real-Time Progress Streaming (SSE)
- The worker publishes progress frames every `500ms` via Redis Pub/Sub (`fet:job:<jobId>:events`) and caches the latest snapshot under `fet:job:progress:<jobId>` (24-hour TTL).
- `GET /api/jobs/:jobId/stream` validates `jobId` as a UUID (`400` on invalid input, `404` when absent), responds with `text/event-stream`, emits JSON frames every `500ms`, and closes cleanly when the job reaches `DONE`, `FAILED`, `CANCELLED`, or `TIMEOUT`.
- Cancelling a `PENDING` or `RUNNING` job via `POST /api/jobs/:jobId/cancel` publishes a terminal `CANCELLED` event so active SSE clients close immediately.

### 1.3 Timeout Highest-Stage Recovery
- On solver timeout (`FetJobTimeoutError` or timeout output from `fet-cl`), the worker locates any `*_highest_stage_timetable*.xml` (or fallback `*_activities.xml`) before cleaning up the temporary directory.
- The worker parses partial allocations, computes `unplacedActivityIds` and enriched `unplacedActivities` against the input `.fet` XML, and persists `status = 'TIMEOUT'` with `result = { partialSchedule, unplacedActivityIds, unplacedActivities, highestStage, placedActivities, totalActivities, logs }` in `timetable_jobs`.
- Both `GET /api/jobs/:jobId` and the terminal `timeout` SSE frame expose `partialSchedule` and `unplacedActivityIds` for user diagnostics.

## 2. Non-Functional Requirements
- Works under degraded Redis connectivity through an in-process `EventEmitter` fallback with payload deduplication.
- Retains at most `200` structured log entries per active tracker to respect the 512 MB container memory budget.
- Cleans up SSE intervals and Redis Pub/Sub subscriptions immediately on terminal status or client disconnect.
