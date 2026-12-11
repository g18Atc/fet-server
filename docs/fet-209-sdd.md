# FET-209 Software Design Document (SDD)

## 1. Architecture Overview

```text
fet-cl (--verbose=true)
  -> stdout/stderr chunks
  -> createSolverProgressTracker() (line-buffered parser, 500ms interval)
  -> publishJobEvent() (Redis Pub/Sub channel + snapshot + in-process EventEmitter fallback)
  -> GET /api/jobs/:jobId/stream (SSE, 500ms frames, closes on DONE|FAILED|CANCELLED|TIMEOUT)
```

On timeout:

```text
FetJobTimeoutError / timeout exit output
  -> findHighestStageTimetableFile(outputDir)
  -> parseHighestStageSnapshot(xml, importedInput, highestStage)
  -> UPDATE timetable_jobs SET status = 'TIMEOUT', result = { partialSchedule, unplacedActivityIds, ... }
  -> publishJobEvent(jobId, { type: 'timeout', status: 'TIMEOUT', partialSchedule, unplacedActivityIds, ... })
```

## 2. Module Responsibilities

| Module | Responsibility |
| :--- | :--- |
| `src/worker/solverProgress.ts` | Parses `--verbose=true` stdout/stderr lines, tracks monotonic `highestStage`, caps retained logs at 200 entries, and builds normalized `SolverProgressEvent` payloads. |
| `src/worker/highestStageParser.ts` | Recursively finds `*_highest_stage_timetable*.xml` (with `*_activities.xml` fallback), builds enriched `partialSchedule`, and computes sorted `unplacedActivityIds` + `unplacedActivities`. |
| `src/worker/jobProgressBus.ts` | Manages Redis Pub/Sub publish/subscribe (`fet:job:<jobId>:events`), caches latest progress (`fet:job:progress:<jobId>`), deduplicates echoed payloads, and provides an in-process fallback. |
| `src/worker/fetWorker.ts` | Exports `buildFetArgs` (adds `--verbose=true`), `FetJobTimeoutError`, and `isTimeoutFailure`; emits 500ms progress updates and persists `TIMEOUT` recovery snapshots before removing `workDir`. |
| `src/xml/schema.ts` | Adds `TIMEOUT` to `JobStatusSchema`. |
| `src/server.ts` | Implements `GET /api/jobs/:jobId/stream` SSE endpoint, exposes timeout fields on `GET /api/jobs/:jobId`, and publishes `CANCELLED` events from `/api/jobs/:jobId/cancel`. |

## 3. Event Contract

SSE frames follow standard `event: <type>\ndata: <json>\n\n` formatting with event names `progress`, `status`, `complete`, `timeout`, and `error`, aligned with `fet-frontend`'s `src/api/solveStream.ts` and `src/api/solveStreamMappers.ts`.

## 4. Verification
- Covered by `tests/fet-209-sse.test.js` (`buildFetArgs`, fragmented stdout chunk parsing, highest-stage XML recovery + `unplacedActivityIds`, timeout detection, `400`/`404` SSE validation, `TIMEOUT` terminal frame, and live 500ms `progress` -> `DONE` stream closure).
