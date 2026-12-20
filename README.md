# FET Timetabling API Platform (`fet-timetabling-api` v2.0.0)

| VPS service | URL |
| --- | --- |
| Frontend | [FET Timetable Studio](https://group18atc.duckdns.org/fet/) |
| API directory / base URL | [FET API](https://group18atc.duckdns.org/fet/api) |
| Liveness | [Health](https://group18atc.duckdns.org/fet/health) |
| Readiness (PostgreSQL, Redis and FET engine) | [Readiness](https://group18atc.duckdns.org/fet/health/ready) |
| Woodpecker CI | [VPS CI](https://161.97.151.84/) |

For automatic frontend and API releases after merging to `main`, follow the
[Woodpecker deployment guide](docs/woodpecker-main-deployment.md).

For shared FET, ODE, and Woodpecker availability monitoring, follow the
[Uptime Kuma setup guide](docs/uptime-kuma.md). Its dashboard is configured for
`https://group18atc-monitor.duckdns.org` after installation and DNS setup.

The API is published under `/fet/api`. Internal routes listed below use `/api/...`;
prepend `/fet` when calling them through the VPS. For example,
`/api/auth/login` is `https://group18atc.duckdns.org/fet/api/auth/login`.
The frontend requires its built files to be published under `/fet/`.

For setup, see the [PuTTY walkthrough](docs/putty-deployment.md),
[VPS deployment reference](docs/vps-deployment.md), and
[test accounts and example projects](docs/test-seed.md).

Sprint SRS/SDD files retain their original requirement history. The deployment
guides above define the current VPS topology and supersede earlier hosted
provider examples.

A REST API and relational PostgreSQL backend reverse-engineered from **FET (Free Timetabling Software) v7.14.0**, powered by the native headless `fet-cl` engine, BullMQ, and Redis. The VPS stack hosts its own database and queue.

---

## Key Capabilities

- **Cookie-Backed RBAC & Project Access Control:** `POST /api/auth/{register,login,logout}` and `GET /api/auth/session` with `httpOnly` `fet.session` cookies, `ADMIN` / `SCHEDULER` / `VIEWER` / `STUDENT` roles, and `project_memberships` enforcement on protected routes.
- **Full FET Desktop UI Parity via REST:** Multi-project workspaces (`projects`), ordered `days` & `hours`, `buildings`, real & virtual `rooms`, `subjects`, `activity-tags`, `teachers` (with `qualifiedSubjects` & `targetNumberOfHours`), 3-level student hierarchy (`YEAR -> GROUP -> SUBGROUP`), single & split `activities`, and lossless CRUD for **all 150+ FET time & space constraints**.
- **Normalized DTOs, Pagination & Indexed Queries (FET-109):** Consistent camelCase DTOs (`id` + `projectId`) across `GET`/`POST`/`PATCH`, optional `?limit=1..200&offset=&search=` pagination (preserving full unpaginated lists by default and returning complete student `tree`), single-query SQL `COUNT(*)` on `GET /api/projects/:projectId`, and 8 PostgreSQL `GIN (jsonb_path_ops)` indexes.
- **Bidirectional `.fet` XML & CSV Interop:** Import existing `.fet` desktop files directly into PostgreSQL (`POST /api/projects/import-fet`), import/export CSV (`File → Import/Export CSV`), and compile PostgreSQL state back into downloadable FET 7.14.0 `.fet` XML.
- **Pre-Solve FET Statistics & Feasibility Diagnostics:** Teacher workload vs. target hours, hierarchical `YEAR -> GROUP -> SUBGROUP` roll-ups, pre-solve blockers (`GET /api/projects/:projectId/diagnostics`), and automated infeasibility conflict/relaxation diagnosis (`POST /api/projects/:projectId/diagnose`).
- **Async Engine, Multi-Seed Portfolio Search & Post-Solve Tools:** Pluggable `SolverAdapter` with parallel portfolio variants (`variants: 1..10`, `GET /api/projects/:projectId/jobs/compare` with Timetable Quality Index), live SSE solve streaming (`GET /api/jobs/:jobId/stream`), interactive clash-checked move/swap (`validate-move`/`move`), targeted subset re-solve, daily substitutions (`/substitutions`), high-level constraint presets (`/constraints/presets`), transactional bulk mutations (`/activities/bulk`, `/constraints/bulk`), signed HTTPS webhooks (`/webhooks`), signed `.ics` feeds, and printable HTML / multi-sheet Excel (`.xls`) exports (`/export/html`, `/export/xlsx`).
- **Decoupled Operations, Metrics & Migrations (FET-204 / FET-310):** Separate `start:api` (`dist/api.js`) and `start:worker` (`dist/workerProcess.js`) entrypoints, structured JSON `pino` logging (`requestId`, `jobId`, `projectId`), verified TLS for external PostgreSQL (`sslmode=verify-full`), Prometheus `/metrics`, SHA-256 pinned FET 7.14.0 installer with mirror fallback, multi-stage `Dockerfile` (`api`, `worker`, `runtime` targets), and versioned `node-pg-migrate` database migrations.

---

## Documentation & API Collections

- **OpenAPI 3.0.3 Spec (Bruno Import):** [docs/openapi.yml](docs/openapi.yml)
- **Postman v2.1 Collection:** [postman/fet-timetabling-api.postman_collection.json](postman/fet-timetabling-api.postman_collection.json)
- **VPS API guide and collection environments:** [docs/api-reference.md](docs/api-reference.md)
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

### VPS initialization

From the FET repository checkout on the VPS:

```bash
bash deploy/bootstrap-test-vps.sh --start
```

This initializes PostgreSQL and Redis, applies migrations, seeds the four test
accounts and selected example projects, and starts the API, workers and private
web gateway. Configuration is stored in `/opt/fet/shared/.env.vps`.
Existing nonempty settings are preserved. Database and queue services run on the
VPS; no Neon or Upstash connection is needed.

The existing ODE Caddy handles public HTTPS. Configure its shared FET route and
publish the frontend build using the deployment guide. The frontend build uses
`VITE_API_BASE_URL=https://group18atc.duckdns.org/fet` and
`VITE_API_URL=https://group18atc.duckdns.org/fet/api`.

Check public API access:

```bash
curl --fail https://group18atc.duckdns.org/fet/api
curl --fail https://group18atc.duckdns.org/fet/health/ready
```

### Container runtime environment

Compose constructs these connection settings from the secrets in `.env.vps`:

```env
DATABASE_URL=postgresql://fet:<password>@postgres:5432/fet?sslmode=disable
REDIS_URL=redis://:<password>@redis:6379/0
JWT_SECRET=<persistent-secret>
CORS_ORIGINS=https://group18atc.duckdns.org
AUTH_COOKIE_NAME=fet.session
AUTH_COOKIE_SAMESITE=lax
SESSION_TTL_MS=86400000
LOG_LEVEL=info
PORT=3000
```

The `postgres` and `redis` hostnames are internal Docker services. Keep their
credentials in the VPS environment file. `/metrics` is available internally;
it is not published through the `/fet/` gateway.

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

### VPS reverse proxy

[deploy/web.Caddyfile](deploy/web.Caddyfile) serves the frontend and proxies
`/fet/api/*` to the API, with unbuffered SSE for live solver progress.
[deploy/ode/Caddyfile](deploy/ode/Caddyfile) and its Compose overlay connect that
private gateway to ODE's existing HTTPS proxy. Follow the
[shared Caddy instructions](docs/vps-deployment.md#3-connect-to-odes-existing-caddy)
when configuring public access.

### Scripts
```bash
npm install
npm run seed:db     # Legacy auth seed; use VPS bootstrap for curated test fixtures
npm run build       # Ensure FET solver assets + compile TypeScript
npm test            # Compile TypeScript and run acceptance tests
npm start           # Run Express API + BullMQ worker (combined process)
npm run start:api   # Run HTTP API server only (PORT)
npm run start:worker # Run BullMQ worker only (WORKER_CONCURRENCY)
```

The FET installer uses Node.js on Windows and Linux. The official solver bundle is Linux-only, so Windows can build the API, but the FET worker must run on Linux.

---

## Initial test projects

The VPS bootstrap seeds the accounts in
[AUTH_TEST_CREDENTIALS.md](docs/AUTH_TEST_CREDENTIALS.md) and these four projects.
Every test account has a membership in every project. Use the small quick test
for the first solver check; the larger official examples exercise realistic
university data. These are inputs ready for generation, with no precomputed jobs.

| Project slug | Source | Activities | Rooms |
| --- | --- | ---: | ---: |
| `small-quick-test` | Bundled JSON | 3 | 2 |
| `university-timetable` | Bundled JSON | 18 | 5 |
| `official-anna-university` | Official FET example (India) | 164 | 16 |
| `official-batna-university` | Official FET example (Algeria) | 298 | 40 |

See [test seed instructions](docs/test-seed.md) for the SQL upload alternative
and verification details. The documented passwords are for testing only.

---

## Endpoint Groups Summary

- **Health & Catalog:** `GET /`, `GET /health`, `GET /health/ready`, `GET /metrics`, `GET /api/fet/catalog`
- **Auth & RBAC (Cookie `fet.session`):** `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/session`, `POST /api/auth/logout`
- **Projects & Files:** `GET/POST /api/projects` (optional `?limit=&offset=&search=`), `POST /api/projects/import-fet`, `GET/PATCH/DELETE /api/projects/:projectId`, `/export/fet`, `/export/json`, `/export/csv/:entity`, `/import/csv/:entity`, `/statistics`, `/generate`, `/jobs`, `/timetable/latest`
- **FET Data CRUD:** `/api/projects/:projectId/{days,hours,buildings,rooms,subjects,activity-tags,teachers,students,activities}` (all `GET` collections support optional `?limit=&offset=&search=`)
- **Constraints CRUD:** `GET/POST/PATCH/DELETE /api/projects/:projectId/constraints`
- **Stateless Timetables & Examples:** `/api/timetables/{validate,generate,import-fet}`, `/api/debug/raw-xml`, `/api/examples`, `/api/examples/:exampleId`, `/api/examples/:exampleId/run`
- **Jobs, Views, Allocations & Lock:** `GET /api/jobs`, `GET/DELETE /api/jobs/:jobId`, `GET /api/jobs/:jobId/views/:viewType`, `GET /api/jobs/:jobId/allocations`, `POST /api/jobs/:jobId/{lock,unlock}`
