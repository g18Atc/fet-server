# FET-109 — Software Design Description

## Response mapping

Project records are mapped through `mapProjectRow` in
`src/services/projectService.ts`. Shared entity row mappers produce `id`,
camelCase fields, and `projectId` by default. Entity POST/PATCH handlers use
those mappers for returned database rows. Ordered day/hour handlers and
constraint handlers also return their project identifiers in camelCase.
Project response objects retain their project-level `id` rather than adding a
redundant `projectId`.

The OpenAPI contract is in `docs/openapi.yml`; project and entity responses use
named DTO schemas, and collection schemas document pagination metadata.

## Project-detail query

`GET /api/projects/:projectId` selects project metadata and correlated
`COUNT(*)` subqueries for days, hours, buildings, rooms, virtual rooms,
subjects, activity tags, teachers, student sets, activities, and time/space
constraints. This is one database round trip and does not call
`loadProjectSnapshot()`. Other operations that need the full timetable snapshot
continue using that service.

## Collection pagination

Routes validate the optional query fields with Zod. If any of `limit`,
`offset`, or `search` is provided, handlers apply a bounded SQL `LIMIT` and
`OFFSET`, run a count query with the same filters, and include pagination
metadata. Search values are passed as bound parameters. Named entities search
`name` (and ordered days/hours also search `long_name`); activities search
`subject_name`; projects search project name and slug. Student-set page rows
are queried separately from the unbounded rows used to build the complete
year/group/subgroup tree.

## JSONB array indexes and schema compatibility

`db/schema.sql` and the runtime `initDb()` setup both declare idempotent
`USING GIN (... jsonb_path_ops)` indexes for activity teachers, students, and
tags; teacher qualified subjects; room sets of real rooms; and timetable
allocation teachers, students, and tags. The runtime setup creates missing
indexes on startup, while the schema file supports fresh database
initialization. Existing database installations therefore need the runtime
startup/migration path to execute before relying on the indexes.

## Verification limits

Automated acceptance tests use a mocked PostgreSQL pool to verify query
selection and response shapes. They do not measure PostgreSQL execution time or
prove that a deployed database has applied the index DDL. The 25 ms performance
target and live schema compatibility must be verified against a configured
database and the specified 589-activity dataset.
