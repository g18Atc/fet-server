# FET-109 — Software Requirements Specification

## Purpose and scope

FET-109 standardizes project and entity API responses, reduces project-detail
query work, adds optional collection pagination, and indexes JSONB array fields.
It covers the project and entity routes, their response contracts, and the
PostgreSQL schema support required by those routes.

## Functional requirements

1. Project rows returned by API routes use camelCase DTO fields and identify the
   project with `id`. Entity rows include `id` and `projectId`; database
   snake_case fields are not exposed.
2. `GET /api/projects/:projectId` returns project metadata and entity counts
   from SQL `COUNT(*)` expressions. It must not load a full project snapshot to
   calculate those counts.
3. Project and entity collection routes accept optional `limit`, `offset`, and
   `search` query parameters. `limit` is an integer from 1 through 200,
   `offset` is a non-negative integer, and `search` is at most 200 characters.
   When pagination is used, responses include page results, the filtered
   result count, and pagination metadata. Requests with no pagination
   parameters preserve the existing complete-list behavior.
4. Paginated student-set results include a complete hierarchy tree; pagination
   applies to the flat `studentSets` list, not to the tree.
5. PostgreSQL GIN indexes support JSONB array columns used for array
   containment queries. The canonical schema and runtime database setup both
   declare these indexes idempotently.

## Non-functional and compatibility requirements

- Preserve existing routes, request payloads, and unpaginated collection
  behavior.
- Keep SQL parameterized for user-supplied filter values.
- Project-detail performance target: under 25 ms for the 589-activity German
  Virtual Rooms dataset. This target requires measurement against that dataset
  and a real PostgreSQL instance; mocked route timings do not satisfy it.

## Acceptance evidence

The Node acceptance tests cover camelCase identifiers, collection
`limit`/`offset`/`search`, full student-tree preservation, count-query shape,
and parity of GIN index declarations between the schema and runtime setup.
The real-database schema check and 589-activity latency measurement remain
separate release-gate checks and must be recorded with the database and
measurement conditions.
