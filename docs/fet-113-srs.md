# FET-113 — Backend QA and Documentation Requirements

## Scope

FET-113 establishes automated backend checks for pull requests in this
repository: unit and HTTP contract tests, linting, TypeScript checking, build
verification, coverage reporting, and OpenAPI validation. Frontend setup is
out of scope for this backend repository.

## Requirements

1. Vitest runs backend unit and contract tests; Supertest exercises HTTP
   responses without requiring a live database or Redis service.
2. Tests cover shared DTO mapping and the FET XML parser/serializer round-trip.
   Activity-level `<Real_Room>` values are normalized as an optional `realRooms`
   array.
3. Pull-request CI runs lint, typecheck, unit and existing acceptance tests,
   build, coverage enforcement, and OpenAPI lint.
4. The coverage gate enforces at least 65% statement, branch, function, and
   line coverage for `src/xml/fetParser.ts`, the parser code added with this
   task. This is not a claim of 65% coverage across all Sprint 1 code.
5. Backend Auth/RBAC and cascading entity renames are not implemented in the
   `develop` baseline. Their expected authorization model and rename semantics
   must be established before meaningful behavior tests can be added.

## Acceptance evidence and limitations

- CI definitions and local scripts cover the backend checks listed above.
- Supertest response checks compare required project-detail DTO fields against
  the OpenAPI schema.
- OpenAPI is linted on every pull request; contract tests exercise selected
  documented responses.
- This repository contains no frontend code, so frontend CI and combined
  two-repository coverage are not covered by this change.
- Peer approval, hosted CI status, and database-backed integration tests remain
  external release-gate checks.
