# FET-310 Software Requirements Specification (SRS)
## Reproducible Multi-Stage Dockerfile, Pinned fet-cl SHA-256, Pino Logs & Split Entrypoints

**Blueprint ID:** `FET-310`  
**Milestone:** Milestone 3 (Sprint 3): Polish, Analytics, E2E & Production Release  
**Priority:** `P0`  
**Dependencies:** `FET-209`

---

## 1. Functional Requirements

### FR-1: Reproducible Multi-Stage Docker Build & Decoupled Scaling Targets
- `Dockerfile` defines minimal multi-stage build layers (`deps`, `builder`, `runtime-base`) running as non-root `node` with `QT_QPA_PLATFORM=offscreen`.
- Exposes independent runtime targets:
  - `api` (`PROCESS_ROLE=api`, `node dist/api.js`, HTTP readiness healthcheck against `/health/ready`).
  - `worker` (`PROCESS_ROLE=worker`, `node dist/workerProcess.js`, executable `fet-cl` healthcheck).
  - `runtime` (`PROCESS_ROLE=all`, `node dist/server.js`, combined mode fallback).

### FR-2: Pinned FET 7.14.0 SHA-256 & Mirrored Fallback Installer
- `scripts/install-fet.js` pins `fet-7.14.0-bin.tar.xz` to SHA-256 `b632e3301113482b0c08b793b0978f1b6b0f3d77fe296bca7725813c904e4935` by default (`PINNED_ARCHIVE_SHA256`), rejecting corrupted or tampered archives before extraction.
- Supports custom mirror fallback URLs via comma-separated `FET_MIRROR_URLS` alongside official `lalescu.ro` and `timetabling.de` mirrors.

### FR-3: Structured JSON `pino` Logging & Correlation IDs
- All HTTP, database, Redis, queue, and `fetWorker` log output uses `pino` JSON logging with `service`, dynamic `role`, ISO timestamps, and secret redaction (`authorization`, `cookie`, `password`, `token`, `signingKey`).
- `requestLoggerMiddleware` attaches/echoes `X-Request-Id` and logs `requestId`, `method`, `path`, `statusCode`, `durationMs`, and inferred `projectId` / `jobId`.
- `fetWorker` binds child loggers (`createChildLogger({ jobId, projectId })`) so all solver lifecycle events correlate cleanly.

### FR-4: Explicit Neon TLS (`sslmode=verify-full`)
- `buildDatabasePoolConfig()` in `src/config/db.ts` normalizes Neon (`*.neon.tech`) and production PostgreSQL connections to `sslmode=verify-full` with `rejectUnauthorized: true`, explicit TLS `servername`, optional `DATABASE_CA_CERT`, and explicit rejection of `sslmode=disable` for Neon hosts.

---

## 2. Non-Functional Requirements
- **NF-1 (Supply-Chain Integrity):** Archive XZ magic bytes, safe relative tar entry paths, and pinned SHA-256 verification execute automatically during `npm run build` / Docker image construction.
- **NF-2 (Zero Unstructured `console.*`):** Production source under `src/` contains zero `console.log`/`warn`/`error`/`info`/`debug` calls.
- **NF-3 (Process Isolation):** `src/api.ts` enqueues jobs via `src/worker/queue.ts` without loading worker processor execution, and `src/workerProcess.ts` scales solvers without binding an Express HTTP listener.
