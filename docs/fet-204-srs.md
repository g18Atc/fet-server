# FET-204 — Software Requirements Specification (Ops, Pagination, Process Split & CI)

## 1. Purpose and Scope
FET-204 closes the remaining P1 scalability, containerization, observability, and collection-pagination gaps across `fet-server`:
- Optional `?limit=1..200&offset=&search=` pagination for `constraints` and `timetable_allocations`.
- Decoupled HTTP API and BullMQ Worker process entrypoints with configurable multi-core worker concurrency.
- Structured JSON logging, `X-Request-Id` correlation headers, and Prometheus `/metrics` exposition.
- Multi-stage non-root `Dockerfile`, optional `FET_ARCHIVE_SHA256` archive integrity verification, and GitHub Actions CI quality gate.

## 2. Functional Requirements

### FR-1: Constraints & Allocations Pagination
- `GET /api/projects/:projectId/constraints` and `GET /api/jobs/:jobId/allocations` accept optional `limit` (`1..200`, default `50`), `offset` (`>= 0`, default `0`), and `search` (max `200` chars).
- Constraints search matches `constraint_type` and `comments` (`ILIKE`). Allocations search matches `subject_name`, `room_name`, and `building_name` (`ILIKE`).
- When any pagination query parameter is present, responses include `count` (total matching rows) and `pagination: { limit, offset, total }`. Requests without pagination parameters retain full-list behavior.

### FR-2: Decoupled API & Worker Entrypoints
- `src/api.ts` (`npm run start:api`) boots the HTTP server without starting a BullMQ Worker.
- `src/workerProcess.ts` (`npm run start:worker`) reconciles orphaned `RUNNING` jobs and starts a BullMQ Worker without binding an HTTP port.
- `WORKER_CONCURRENCY` controls worker parallelism (`resolveWorkerConcurrency()`), clamped between `1` and `os.cpus().length` (default `1` for 512MB containers).

### FR-3: Observability & Metrics
- Every HTTP request receives or propagates an `X-Request-Id` response header and records method/status counters.
- Worker executions emit structured JSON lifecycle logs (`fet_job_completed`, `fet_job_ended_unsuccessful`) and record solve duration and outcome counts.
- `GET /metrics` exposes Prometheus text format (`text/plain; version=0.0.4; charset=utf-8`).

### FR-4: Reproducible Builds, SHA-256 Verification & CI
- `scripts/install-fet.js` verifies archive SHA-256 digests whenever `FET_ARCHIVE_SHA256` is configured.
- `Dockerfile` compiles the API and bundles `fet-engine` into a non-root `node` Debian-slim image with a `/health` `HEALTHCHECK`.
- `.github/workflows/ci.yml` executes `npm ci`, `npx tsc --noEmit`, `npm test`, and OpenAPI 3.0.3 YAML/`$ref` validation on PRs and pushes to `develop`/`main`.
