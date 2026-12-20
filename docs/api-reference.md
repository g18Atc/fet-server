# FET API collections and VPS reference

Repository: https://github.com/g18Atc/fet-server

| Service | URL |
| --- | --- |
| Frontend | https://group18atc.duckdns.org/fet/ |
| API directory | https://group18atc.duckdns.org/fet/api |
| Readiness | https://group18atc.duckdns.org/fet/health/ready |
| Interactive API documentation | https://group18atc.duckdns.org/fet/api/docs/ (requires the frontend docs build and gateway route) |
| CI | https://161.97.151.84/ |
| Monitoring | https://group18atc-monitor.duckdns.org/ (requires DNS and Kuma setup) |

## Import and authenticate

Import [the Postman collection](../postman/fet-timetabling-api.postman_collection.json)
and choose [VPS](../postman/environments/FET-vps.postman_environment.json) or
[local](../postman/environments/FET-local.postman_environment.json) environment.
The collection's baseUrl is https://group18atc.duckdns.org/fet; it must not include another /api.
For OpenAPI/Bruno import use [openapi.yml](openapi.yml), whose operation-specific
servers keep health, the JSON directory, and internal metrics on their correct paths.

Set authEmail and authPassword locally, then run Login and Get Current Session.
The documented seeded admin email is admin@example.com; use your configured
password. Test fixture credentials are in [the account guide](AUTH_TEST_CREDENTIALS.md).
Keep the cookie jar enabled or explicitly select Bearer auth with accessToken.
Login captures returned tokens into local collection variables; never export
populated tokens/passwords into Git. A signed-out session/refresh 401 is expected.

List projects after signing in and select a current UUID or slug. The curated
test seed includes small-quick-test; project IDs from a previous database may
return 404. Use the current job ID after generating a timetable. Write/delete
examples are individual tests for disposable projects, not a safe full-collection run.

## Metrics and SSE

Public /fet/metrics deliberately returns 404. Forward VPS 127.0.0.1:3100 to
local port 3100 in PuTTY; the metrics request then uses internalBaseUrl.
Do not publish the raw API port or database/Redis ports. Native local API
development uses port 3000. Live progress uses /fet/api/jobs/{jobId}/stream;
use an authenticated cookie when testing browser EventSource.

## Deployment and monitoring

Both repositories verify PRs and deploy pushes to main. Promote reviewed develop
changes through a release PR; merges into develop do not deploy. Follow
[Woodpecker setup](woodpecker-main-deployment.md), [VPS operations](vps-deployment.md),
and [Kuma setup](uptime-kuma.md). PostgreSQL and Redis are self-hosted; external
Neon/Upstash accounts are not required for the VPS installation.

Once Kuma is enabled, Caddy operations must retain ODE, Woodpecker, FET, and Kuma
overlays as documented in the monitoring guide. Health checks establish
availability; verify login, project access, and a completed worker job separately.

## Request inventory

Paths below include the VPS prefix. Metrics are the exception and require the tunnel.

| Method | Path | Access | Summary |
| --- | --- | --- | --- |
| GET | `/fet/api/` | VPS HTTPS | API Directory |
| GET | `/fet/health` | VPS HTTPS | Liveness Check |
| GET | `/fet/health/ready` | VPS HTTPS | Deep Readiness Check |
| GET | `/metrics` | Loopback/tunnel only | Prometheus Operational & Solver Metrics |
| GET | `/fet/api/fet/catalog` | VPS HTTPS | FET 7.14.0 Capabilities & Constraints Catalog |
| POST | `/fet/api/auth/register` | VPS HTTPS | Register a new user account (assigns VIEWER role & sets fet.session cookie) |
| POST | `/fet/api/auth/login` | VPS HTTPS | Authenticate with email & password (issues JWT pair and httpOnly fet.session cookie) |
| POST | `/fet/api/auth/refresh` | VPS HTTPS | Refresh JWT access and refresh token pair (or exchange active session cookie) |
| GET | `/fet/api/auth/me` | VPS HTTPS | Get current authenticated user profile from JWT Bearer or session cookie |
| GET | `/fet/api/auth/session` | VPS HTTPS | Get current authenticated user from JWT Bearer or fet.session cookie |
| POST | `/fet/api/auth/logout` | VPS HTTPS | Destroy active session and clear fet.session cookie |
| GET | `/fet/api/projects` | VPS HTTPS | List Projects with Optional Pagination and Search |
| POST | `/fet/api/projects` | VPS HTTPS | Create Project (Empty or Full JSON Payload) |
| POST | `/fet/api/projects/import-fet` | VPS HTTPS | Import .fet XML Directly into PostgreSQL |
| GET | `/fet/api/projects/{projectId}` | VPS HTTPS | Get Project Details & Counts (UUID or Slug) |
| PATCH | `/fet/api/projects/{projectId}` | VPS HTTPS | Update Project Metadata |
| DELETE | `/fet/api/projects/{projectId}` | VPS HTTPS | Delete Project (Cascades All Data) |
| GET | `/fet/api/projects/{projectId}/export/fet` | VPS HTTPS | Compile & Export Project as FET 7.14.0 .fet XML |
| GET | `/fet/api/projects/{projectId}/export/json` | VPS HTTPS | Export Full Project Snapshot as JSON |
| GET | `/fet/api/projects/{projectId}/export/csv/{entity}` | VPS HTTPS | Export Project Entity or Timetable as CSV |
| POST | `/fet/api/projects/{projectId}/import/csv/{entity}` | VPS HTTPS | Import CSV Rows Into Project |
| GET | `/fet/api/projects/{projectId}/statistics` | VPS HTTPS | Pre-Solve FET Statistics & Qualification Audit |
| GET | `/fet/api/projects/{projectId}/diagnostics` | VPS HTTPS | Pre-Solve Feasibility Diagnostics (Hard Blockers & Warnings) |
| POST | `/fet/api/projects/{projectId}/diagnose` | VPS HTTPS | Automated Infeasibility Diagnosis and Relaxation Ranking |
| POST | `/fet/api/projects/{projectId}/generate` | VPS HTTPS | Generate Single or Multiple Timetable Variants from PostgreSQL |
| GET | `/fet/api/projects/{projectId}/jobs` | VPS HTTPS | List Solver Jobs for Project |
| GET | `/fet/api/projects/{projectId}/jobs/compare` | VPS HTTPS | Compare Completed Portfolio Variants Side-by-Side by Timetable Quality Index |
| GET | `/fet/api/projects/{projectId}/timetable/latest` | VPS HTTPS | Get Latest Solved Timetable for Project |
| GET | `/fet/api/projects/{projectId}/revisions` | VPS HTTPS | List Project Revision Snapshots |
| POST | `/fet/api/projects/{projectId}/revisions/{revId}/restore` | VPS HTTPS | Restore a Project Revision Atomically |
| POST | `/fet/api/projects/{projectId}/clone` | VPS HTTPS | Clone Project (Term Rollover) Carrying Over Selected Master Data |
| GET | `/fet/api/projects/{id}/calendar/{type}/{name}.ics` | VPS HTTPS | Signed Read-Only iCalendar Feed for Calendar Subscription |
| GET | `/fet/api/projects/{projectId}/days` | VPS HTTPS | List Ordered Days |
| PUT | `/fet/api/projects/{projectId}/days` | VPS HTTPS | Replace Ordered Days |
| GET | `/fet/api/projects/{projectId}/hours` | VPS HTTPS | List Ordered Hours |
| PUT | `/fet/api/projects/{projectId}/hours` | VPS HTTPS | Replace Ordered Hours |
| GET | `/fet/api/projects/{projectId}/buildings` | VPS HTTPS | List Buildings |
| POST | `/fet/api/projects/{projectId}/buildings` | VPS HTTPS | Create Building |
| PATCH | `/fet/api/projects/{projectId}/buildings/{buildingId}` | VPS HTTPS | Update Building |
| DELETE | `/fet/api/projects/{projectId}/buildings/{buildingId}` | VPS HTTPS | Delete Building |
| GET | `/fet/api/projects/{projectId}/rooms` | VPS HTTPS | List Real & Virtual Rooms |
| POST | `/fet/api/projects/{projectId}/rooms` | VPS HTTPS | Create Real or Virtual Room |
| PATCH | `/fet/api/projects/{projectId}/rooms/{roomId}` | VPS HTTPS | Update Room |
| DELETE | `/fet/api/projects/{projectId}/rooms/{roomId}` | VPS HTTPS | Delete Room |
| GET | `/fet/api/projects/{projectId}/subjects` | VPS HTTPS | List Subjects |
| POST | `/fet/api/projects/{projectId}/subjects` | VPS HTTPS | Create Subject |
| PATCH | `/fet/api/projects/{projectId}/subjects/{subjectId}` | VPS HTTPS | Update Subject |
| DELETE | `/fet/api/projects/{projectId}/subjects/{subjectId}` | VPS HTTPS | Delete Subject |
| GET | `/fet/api/projects/{projectId}/activity-tags` | VPS HTTPS | List Activity Tags |
| POST | `/fet/api/projects/{projectId}/activity-tags` | VPS HTTPS | Create Activity Tag |
| PATCH | `/fet/api/projects/{projectId}/activity-tags/{tagId}` | VPS HTTPS | Update Activity Tag |
| DELETE | `/fet/api/projects/{projectId}/activity-tags/{tagId}` | VPS HTTPS | Delete Activity Tag |
| GET | `/fet/api/projects/{projectId}/teachers` | VPS HTTPS | List Teachers |
| POST | `/fet/api/projects/{projectId}/teachers` | VPS HTTPS | Create Teacher |
| PATCH | `/fet/api/projects/{projectId}/teachers/{teacherId}` | VPS HTTPS | Update Teacher |
| DELETE | `/fet/api/projects/{projectId}/teachers/{teacherId}` | VPS HTTPS | Delete Teacher |
| GET | `/fet/api/projects/{projectId}/students` | VPS HTTPS | List Student Sets (Flat + 3-Level Year/Group/Subgroup Tree) |
| POST | `/fet/api/projects/{projectId}/students` | VPS HTTPS | Create Year, Group, or Subgroup |
| POST | `/fet/api/projects/{projectId}/students/divide-year` | VPS HTTPS | Divide a Year by Categories into Groups and Cartesian Subgroups |
| PATCH | `/fet/api/projects/{projectId}/students/{studentSetId}` | VPS HTTPS | Update Student Set |
| DELETE | `/fet/api/projects/{projectId}/students/{studentSetId}` | VPS HTTPS | Delete Student Set |
| GET | `/fet/api/projects/{projectId}/activities` | VPS HTTPS | List & Filter Activities |
| POST | `/fet/api/projects/{projectId}/activities` | VPS HTTPS | Create Activity or Split Subactivities (FET Add Activity) |
| PATCH | `/fet/api/projects/{projectId}/activities/{activityId}` | VPS HTTPS | Update Activity |
| DELETE | `/fet/api/projects/{projectId}/activities/{activityId}` | VPS HTTPS | Delete Activity |
| POST | `/fet/api/projects/{projectId}/activities/bulk` | VPS HTTPS | Transactional Bulk Create, Update, or Delete Activities |
| GET | `/fet/api/projects/{projectId}/constraints` | VPS HTTPS | List Project Time & Space Constraints |
| POST | `/fet/api/projects/{projectId}/constraints` | VPS HTTPS | Create Any FET Time or Space Constraint |
| PATCH | `/fet/api/projects/{projectId}/constraints/{constraintId}` | VPS HTTPS | Update or Toggle Constraint |
| DELETE | `/fet/api/projects/{projectId}/constraints/{constraintId}` | VPS HTTPS | Delete Constraint |
| GET | `/fet/api/projects/{projectId}/webhooks` | VPS HTTPS | List Signed Outgoing Webhooks for Project |
| POST | `/fet/api/projects/{projectId}/webhooks` | VPS HTTPS | Register Signed Outgoing HTTPS Webhook |
| PATCH | `/fet/api/projects/{projectId}/webhooks/{webhookId}` | VPS HTTPS | Update Project Webhook Subscription |
| DELETE | `/fet/api/projects/{projectId}/webhooks/{webhookId}` | VPS HTTPS | Delete Project Webhook Subscription |
| POST | `/fet/api/timetables/validate` | VPS HTTPS | Validate Timetable Payload & Preview XML |
| POST | `/fet/api/timetables/generate` | VPS HTTPS | Generate Timetable from Stateless JSON |
| POST | `/fet/api/timetables/import-fet` | VPS HTTPS | Reverse-Engineer .fet XML to JSON (Stateless) |
| POST | `/fet/api/debug/raw-xml` | VPS HTTPS | Enqueue Raw .fet XML Directly |
| GET | `/fet/api/examples` | VPS HTTPS | List Built-In & Official FET Datasets |
| GET | `/fet/api/examples/{exampleId}` | VPS HTTPS | Get Example Dataset Details |
| POST | `/fet/api/examples/{exampleId}/run` | VPS HTTPS | Run Built-In or Official FET Dataset |
| GET | `/fet/api/jobs` | VPS HTTPS | List Recent Solver Jobs |
| GET | `/fet/api/jobs/{jobId}` | VPS HTTPS | Get Job Status & Enriched Timetable Result |
| DELETE | `/fet/api/jobs/{jobId}` | VPS HTTPS | Delete Job Record & Cache |
| GET | `/fet/api/jobs/{jobId}/stream` | VPS HTTPS | Stream real-time solver progress via Server-Sent Events (SSE) |
| POST | `/fet/api/jobs/{jobId}/cancel` | VPS HTTPS | Cancel a Pending or Running Solver Job |
| GET | `/fet/api/jobs/{jobId}/views/{viewType}` | VPS HTTPS | Get FET Perspective View (Teachers/Students/Rooms/Days/Conflicts) |
| GET | `/fet/api/jobs/{jobId}/allocations` | VPS HTTPS | Query Normalized Solved Placements from PostgreSQL |
| GET | `/fet/api/jobs/{jobId}/analytics` | VPS HTTPS | Timetable Quality Analytics & KPIs for a Job |
| GET | `/fet/api/jobs/{jobId}/export/html` | VPS HTTPS | Export Printable Branded HTML Timetable Grid |
| GET | `/fet/api/jobs/{jobId}/export/xlsx` | VPS HTTPS | Export Multi-Sheet Excel SpreadsheetML Workbook (Master, By Teacher, By Students, By Room) |
| POST | `/fet/api/jobs/{jobId}/lock` | VPS HTTPS | Lock Solved Activities in Time and/or Space (FET Lock) |
| POST | `/fet/api/jobs/{jobId}/unlock` | VPS HTTPS | Unlock Locked Activities from Job (FET Unlock) |
| POST | `/fet/api/jobs/{jobId}/allocations/{allocationId}/validate-move` | VPS HTTPS | Validate an Interactive Allocation Move Across 6 Clash Categories |
| POST | `/fet/api/jobs/{jobId}/allocations/{allocationId}/move` | VPS HTTPS | Commit Validated Move or 2-Way Swap and Invalidate Redis Cache |
| POST | `/fet/api/jobs/{jobId}/resolve-subset` | VPS HTTPS | Re-solve Unlocked Activities While Keeping Locked Allocations Pinned |
| POST | `/fet/api/jobs/{jobId}/substitutions` | VPS HTTPS | Recommend Free Qualified Substitute Teachers and Replacement Rooms |
| GET | `/fet/api/projects/{projectId}/constraints/presets` | VPS HTTPS | List High-Level Constraint Policy Presets |
| POST | `/fet/api/projects/{projectId}/constraints/presets` | VPS HTTPS | Expand and Apply (or Preview) a High-Level Constraint Policy Preset |
| POST | `/fet/api/projects/{projectId}/constraints/bulk` | VPS HTTPS | Transactional Bulk Create, Toggle/Reweight, or Delete Constraints |
