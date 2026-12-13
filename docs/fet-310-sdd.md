# FET-310 Software Design Description (SDD)
## Reproducible Multi-Stage Dockerfile, Pinned fet-cl SHA-256, Pino Logs & Split Entrypoints

**Blueprint ID:** `FET-310`  
**Modules:** `Dockerfile`, `scripts/install-fet.js`, `src/config/db.ts`, `src/config/logger.ts`, `src/worker/queue.ts`, `src/worker/fetWorker.ts`, `src/routes/health.ts`, `src/routes/utils.ts`, `src/services/solverAdapter.ts`, `src/server.ts`, `src/api.ts`, `src/workerProcess.ts`, `docs/openapi.yml`

---

## 1. Multi-Stage Container & FET Archive Verification (`Dockerfile`, `scripts/install-fet.js`)
- **`deps` stage:** Installs production-only packages via `npm ci --omit=dev --ignore-scripts`.
- **`builder` stage:** Sets default `FET_VERSION=7.14.0` and `FET_ARCHIVE_SHA256=b632e3301113482b0c08b793b0978f1b6b0f3d77fe296bca7725813c904e4935`, plus optional `FET_MIRROR_URLS`. `install-fet.js` resolves `resolveExpectedSha256()`, verifies the downloaded or cached `.tar.xz` digest, checks archive paths with `validateArchiveListing()`, and extracts `fet-engine/bin/fet-cl`.
- **Runtime targets (`api`, `worker`, `runtime`):** Inherit `runtime-base` (`USER node`, Qt offscreen env, compiled `dist/`, `fet-engine/`, `db/`, `migrations/`, `examples/`), setting `PROCESS_ROLE` and dedicated `HEALTHCHECK` probes.

---

## 2. Explicit Neon TLS (`src/config/db.ts`)
- `buildDatabasePoolConfig(rawUrl, env)` inspects `hostname` and `sslmode` / `PGSSLMODE`.
- Rejects `sslmode=disable` on `*.neon.tech` hosts with an explicit startup error.
- For Neon hosts, `NODE_ENV=production`, or explicit TLS connections, sets `sslmode=verify-full` on the PostgreSQL URL and configures `ssl: { rejectUnauthorized: true, servername }` (plus optional `DATABASE_CA_CERT`).

---

## 3. Structured `pino` Logger & Process Decoupling (`src/config/logger.ts`, `src/worker/queue.ts`)
- `createLogger()` builds a `pino` instance with ISO timestamps, `REDACT_PATHS` (`[REDACTED]`), and a `mixin` emitting current `PROCESS_ROLE`.
- `extractCorrelationIds(req)` extracts `projectId` and `jobId` from route parameters or `/api/projects/:projectId` / `/api/jobs/:jobId` paths for every HTTP request log and error log.
- `src/worker/queue.ts` owns `FET_QUEUE_NAME`, `fetQueue`, shared job types, and `resolveFetEnginePaths()`.
- `src/server.ts` imports `fetQueue` from `./worker/queue` and dynamically imports `startFetWorker` only inside `bootstrap()`, keeping `src/api.ts` decoupled from worker execution while `src/routes/health.ts` surfaces `processRole` on `/health` and `/health/ready`.
