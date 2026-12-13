# FET-204 — Software Design Description (Ops, Pagination, Process Split & CI)

## 1. Shared Pagination Architecture
`src/routes/utils.ts` provides `parseOptionalPagination(req, res)` and `runPaginatedQuery({ table, whereSql, params, orderBy, pagination })` so both `src/routes/constraints.ts` and `GET /api/jobs/:jobId/allocations` in `src/server.ts` share a single parameterized `COUNT(*)` + `LIMIT/OFFSET` execution path without SQL boilerplate duplication.

## 2. Process Separation & Worker Configuration
- `src/worker/workerConfig.ts` isolates `resolveWorkerConcurrency()` as a pure helper free of Redis/BullMQ imports so unit tests can import it without instantiating `Queue` clients.
- `src/api.ts` initializes PostgreSQL (`initDb()`), binds `app` on `PORT`, and closes `httpServer`, `fetQueue`, `redis`, and `pool` on `SIGINT`/`SIGTERM`.
- `src/workerProcess.ts` runs startup orphan recovery (`reconcileOrphanedRunningJobs()`) and starts `startFetWorker({ concurrency })`. Existing `npm start` (`dist/server.js`) remains intact for single-container Render Free deployments.

## 3. Structured Logging & Prometheus Metrics
- `src/config/logger.ts` writes single-line JSON entries (`timestamp`, `level`, `message`, context fields) and installs `requestLoggerMiddleware` to propagate `X-Request-Id` and feed HTTP counters.
- `src/config/metrics.ts` tracks HTTP request counts (`fet_http_requests_total`), terminal job counts (`fet_jobs_completed_total`), solve runtime (`fet_solve_duration_seconds_sum`/`_count`), latest soft conflict weight (`fet_soft_conflict_weight`), RSS bytes (`process_resident_memory_bytes`), and live BullMQ depth (`fet_queue_depth`).

## 4. Containerization, Installer Verification & CI
- `verifyArchiveSha256(archivePath, expectedSha256)` validates a 64-char hex digest via `node:crypto` before `tar -tJf` inspection when `FET_ARCHIVE_SHA256` is non-empty.
- Multi-stage `Dockerfile` builds under `node:20-bookworm-slim` (`xz-utils` + `ca-certificates`), drops privileges to `USER node` in the runtime stage, and checks `/health`.
- `.github/workflows/ci.yml` gates `develop` and `main` on clean `npm ci`, `tsc --noEmit`, `node --test`, and Python OpenAPI `$ref` verification.
