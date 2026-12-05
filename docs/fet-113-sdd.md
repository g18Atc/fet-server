# FET-113 — Backend QA and Documentation Design

## Test setup

Vitest is configured for the backend's focused TypeScript unit tests.
Supertest mounts the existing Express project router in-process and uses a
mocked database pool, avoiding external PostgreSQL and Redis requirements.
Existing `node:test` acceptance tests remain intact and continue to run after
TypeScript compilation.

The coverage command uses V8 coverage and enforces 65% for statements,
branches, functions, and lines in `src/xml/fetParser.ts`. That is the only
production source file modified for this task; broader Sprint 1 coverage is not
claimed.

## CI

`.github/workflows/backend-ci.yml` runs for pull requests. It installs the
locked dependencies and runs ESLint, TypeScript checking, Vitest plus existing
acceptance tests, the coverage gate, the production build, and Redocly OpenAPI
lint. The test scripts do not start a live database or Redis.

## Contract checks

The Supertest check calls the existing project-detail route, then confirms
required response fields declared by `ProjectDetailDTO` and its composed
schemas are present. Redocly independently validates the OpenAPI document.
These checks catch required-field drift for that route; they do not prove
every endpoint's runtime response matches every OpenAPI schema.

## Deferred behaviors

The `develop` baseline contains no authentication/RBAC middleware and no
cascading-rename behavior. This task does not invent an authorization model or
rename semantics. OpenAPI now explicitly states that authentication and
role-based authorization are not implemented.
