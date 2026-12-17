# FET Timetabling API Platform (`fet-timetabling-api` v2.0.0)

**VPS API URL (deployment target):** https://group18atc.duckdns.org/fet/api
**VPS frontend URL (deployment target):** https://group18atc.duckdns.org/fet/

For the self-hosted PostgreSQL, Redis, API, workers, HTTPS routing, data migration,
and Woodpecker deployment procedure, see [VPS deployment](docs/vps-deployment.md).
The former Render/Neon/Upstash instructions below remain available for legacy setups.

A REST API and relational PostgreSQL backend reverse-engineered from **FET (Free Timetabling Software) v7.14.0**, powered by the native headless `fet-cl` engine, BullMQ, and Redis. The VPS stack hosts its own database and queue.

---

## Key Capabilities

- **Cookie-Backed RBAC & Project Access Control:** `POST /api/auth/{register,login,logout}` and `GET /api/auth/session` with `httpOnly` `fet.session` cookies, `ADMIN` / `SCHEDULER` / `VIEWER` / `STUDENT` roles, and `project_memberships` enforcement on protected routes.
- **Full FET Desktop UI Parity via REST:** Multi-project workspaces (`projects`), ordered `days` & `hours`, `buildings`, real & virtual `rooms`, `subjects`, `activity-tags`, `teachers` (with `qualifiedSubjects` & `targetNumberOfHours`), 3-level student hierarchy (`YEAR -> GROUP -> SUBGROUP`), single & split `activities`, and lossless CRUD for **all 150+ FET time & space constraints**.
- **Normalized DTOs, Pagination & Indexed Queries (FET-109):** Consistent camelCase DTOs (`id` + `projectId`) across `GET`/`POST`/`PATCH`, optional `?limit=1..200&offset=&search=` pagination (preserving full unpaginated lists by default and returning complete student `tree`), single-query SQL `COUNT(*)` on `GET /api/projects/:projectId`, and 8 PostgreSQL `GIN (jsonb_path_ops)` indexes.
- **Bidirectional `.fet` XML & CSV Interop:** Import existing `.fet` desktop files directly into Neon DB (`POST /api/projects/import-fet`), import/export CSV (`File → Import/Export CSV`), and compile Neon DB state back into downloadable FET 7.14.0 `.fet` XML.
- **Pre-Solve FET Statistics & Feasibility Diagnostics:** Teacher workload vs. target hours, hierarchical `YEAR -> GROUP -> SUBGROUP` roll-ups, pre-solve blockers (`GET /api/projects/:projectId/diagnostics`), and automated infeasibility conflict/relaxation diagnosis (`POST /api/projects/:projectId/diagnose`).
- **Async Engine, Multi-Seed Portfolio Search & Post-Solve Tools:** Pluggable `SolverAdapter` with parallel portfolio variants (`variants: 1..10`, `GET /api/projects/:projectId/jobs/compare` with Timetable Quality Index), live SSE solve streaming (`GET /api/jobs/:jobId/stream`), interactive clash-checked move/swap (`validate-move`/`move`), targeted subset re-solve, daily substitutions (`/substitutions`), high-level constraint presets (`/constraints/presets`), transactional bulk mutations (`/activities/bulk`, `/constraints/bulk`), signed HTTPS webhooks (`/webhooks`), signed `.ics` feeds, and printable HTML / multi-sheet Excel (`.xls`) exports (`/export/html`, `/export/xlsx`).
- **Decoupled Operations, Metrics & Migrations (FET-204 / FET-310):** Separate `start:api` (`dist/api.js`) and `start:worker` (`dist/workerProcess.js`) entrypoints, structured JSON `pino` logging (`requestId`, `jobId`, `projectId`), explicit Neon TLS (`sslmode=verify-full`), Prometheus `/metrics`, SHA-256 pinned FET 7.14.0 installer with mirror fallback, multi-stage `Dockerfile` (`api`, `worker`, `runtime` targets), and versioned `node-pg-migrate` database migrations.

---

## Documentation & API Collections

- **OpenAPI 3.0.3 Spec (Bruno Import):** [docs/openapi.yml](docs/openapi.yml)
- **Postman v2.1 Collection:** [postman/fet-timetabling-api.postman_collection.json](postman/fet-timetabling-api.postman_collection.json)
- **PDF API Reference:** [docs/api-endpoints-documentation.pdf](docs/api-endpoints-documentation.pdf)
- **FET 7.14.0 Reverse-Engineering Analysis:** [docs/fet-analysis.md](docs/fet-analysis.md)
- **FET-109 Normalization, Pagination & Index Specs:** [docs/fet-109-srs.md](docs/fet-109-srs.md) & [docs/fet-109-sdd.md](docs/fet-109-sdd.md)
- **Feature Specs (FET-204, FET-301..305):** `docs/fet-*-srs.md` & `docs/fet-*-sdd.md`
- **FET-204 Ops, Process Split & CI:** [docs/fet-204-srs.md](docs/fet-204-srs.md) & [docs/fet-204-sdd.md](docs/fet-204-sdd.md)
- **FET-310 Production Docker, Pinned FET, Pino & Neon TLS:** [docs/fet-310-srs.md](docs/fet-310-srs.md) & [docs/fet-310-sdd.md](docs/fet-310-sdd.md)
- **Future Improvements Roadmap:** [future.md](future.md)
- **Auth & RBAC Test Credentials:** [docs/AUTH_TEST_CREDENTIALS.md](docs/AUTH_TEST_CREDENTIALS.md)
- **Database DDL:** [db/schema.sql](db/schema.sql)
- **Changelog:** [CHANGELOG.md](CHANGELOG.md)

---

## Quick Start

### Environment Variables
```env
DATABASE_URL=postgresql://<user>:<password>@<host>.neon.tech/<db>?sslmode=verify-full
REDIS_URL=https://<host>.upstash.io
REDIS_TOKEN=<upstash-token>
# Alternatively: REDIS_URL=rediss://default:<token>@<host>.upstash.io:6379
JWT_SECRET=<64-byte-hex-secret>
CORS_ORIGINS=https://fet-frontend.ronaldgossoservices.workers.dev,https://fet-frontend-dev.ronaldgossoservices.workers.dev,http://localhost:5173
AUTH_COOKIE_NAME=fet.session
AUTH_COOKIE_SAMESITE=none
SESSION_TTL_MS=86400000
LOG_LEVEL=info
FET_MIRROR_URLS=
PORT=3000
```

### Multi-Stage Docker Targets (`FET-310`)

```bash
# Build decoupled HTTP API container
docker build --target api -t fet-server-api .

# Build independent BullMQ + fet-cl worker container
docker build --target worker -t fet-server-worker .

# Build combined API + worker container (default target)
docker build -t fet-server .
```

The builder stage automatically verifies `fet-7.14.0-bin.tar.xz` against its pinned SHA-256 checksum (`b632e3301113482b0c08b793b0978f1b6b0f3d77fe296bca7725813c904e4935`) and supports optional comma-separated mirror URLs via `--build-arg FET_MIRROR_URLS=...`.

### Infisical & Render Sync

Project secrets (`JWT_SECRET`, `CORS_ORIGINS`, `AUTH_COOKIE_SAMESITE`, `DATABASE_URL`, `REDIS_URL`, `REDIS_TOKEN`) are managed in Infisical (`dev` and `prod` environments) via `.infisical.json`:

```bash
infisical run --env=dev -- npm start
```

Set a persistent `JWT_SECRET` in Render environment variables so JWT access and refresh tokens remain valid across restarts. In cross-origin deployments without a reverse proxy, keep `AUTH_COOKIE_SAMESITE=none` and include both frontend URLs in `CORS_ORIGINS`:

- **Preview (`develop`):** `https://fet-frontend-dev.ronaldgossoservices.workers.dev`
- **Production (`main`):** `https://fet-frontend.ronaldgossoservices.workers.dev`

### Caddy Reverse Proxy (Optional Same-Origin Deployment)

Use [Caddyfile](Caddyfile) to terminate HTTPS and serve both `/api/*` (with unbuffered SSE streaming for `/api/jobs/*/stream`) and the Cloudflare Workers frontend under one origin:

```bash
# Production frontend upstream (default)
CADDY_SITE_ADDRESS=app.example.com caddy run --config Caddyfile

# Preview frontend upstream on localhost:8080
CADDY_SITE_ADDRESS=:8080 FET_FRONTEND_UPSTREAM=https://fet-frontend-dev.ronaldgossoservices.workers.dev caddy run --config Caddyfile
```

### Scripts
```bash
npm install
npm run seed:db     # Initialize all 13 Neon DB tables & ingest 8 official + master FET datasets
npm run build       # Ensure FET solver assets + compile TypeScript
npm test            # Compile TypeScript and run acceptance tests
npm start           # Run Express API + BullMQ worker (combined process)
npm run start:api   # Run HTTP API server only (PORT)
npm run start:worker # Run BullMQ worker only (WORKER_CONCURRENCY)
```

The FET installer uses Node.js on Windows and Linux. The official solver bundle is Linux-only, so Windows can build the API, but the FET worker must run on Linux.

---

## Seeded Projects in Neon DB (`npm run seed:db`)

| Project Slug | Source | Activities | Rooms | Constraints |
| :--- | :--- | ---: | ---: | ---: |
| `small-quick-test` | Custom JSON | 3 | 2 | 5 |
| `university-timetable` | Custom JSON | 18 | 5 | 20 |
| `full-university-ingestion` | Master FET 7.14.0 JSON | 28 | 9 (1 virtual) | 38 |
| `official-anna-university` | Official FET (India) | 164 | 16 | 125 |
| `official-batna-university` | Official FET (Algeria) | 298 | 40 | 215 |
| `official-german-virtual-rooms` | Official FET (Germany) | 589 | 38 (virtual) | 216 |
| `official-sharif-university` | Official FET (Iran) | 136 | 9 | 189 |
| `official-argentina-isj` | Official FET (Argentina) | 116 | 6 | 157 |

---

## Endpoint Groups Summary

- **Health & Catalog:** `GET /`, `GET /health`, `GET /health/ready`, `GET /metrics`, `GET /api/fet/catalog`
- **Auth & RBAC (Cookie `fet.session`):** `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/session`, `POST /api/auth/logout`
- **Projects & Files:** `GET/POST /api/projects` (optional `?limit=&offset=&search=`), `POST /api/projects/import-fet`, `GET/PATCH/DELETE /api/projects/:projectId`, `/export/fet`, `/export/json`, `/export/csv/:entity`, `/import/csv/:entity`, `/statistics`, `/generate`, `/jobs`, `/timetable/latest`
- **FET Data CRUD:** `/api/projects/:projectId/{days,hours,buildings,rooms,subjects,activity-tags,teachers,students,activities}` (all `GET` collections support optional `?limit=&offset=&search=`)
- **Constraints CRUD:** `GET/POST/PATCH/DELETE /api/projects/:projectId/constraints`
- **Stateless Timetables & Examples:** `/api/timetables/{validate,generate,import-fet}`, `/api/debug/raw-xml`, `/api/examples`, `/api/examples/:exampleId`, `/api/examples/:exampleId/run`
- **Jobs, Views, Allocations & Lock:** `GET /api/jobs`, `GET/DELETE /api/jobs/:jobId`, `GET /api/jobs/:jobId/views/:viewType`, `GET /api/jobs/:jobId/allocations`, `POST /api/jobs/:jobId/{lock,unlock}`
