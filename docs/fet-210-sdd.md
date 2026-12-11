# FET-210 Software Design Document (SDD)

## 1. Architecture Overview

```text
GET /api/projects/:projectId/diagnostics
  -> loadProjectSnapshot(projectId) (parallel SQL queries)
  -> runProjectDiagnostics(snap) (pure O(N + V + E) in-memory pass)
  -> { ready, computedInMs, summary, errors[], warnings[], students[], teachers[] }
```

## 2. Module Responsibilities

| Module | Responsibility |
| :--- | :--- |
| `src/services/diagnosticsService.ts` | Pure pre-solve feasibility analyzer implementing hierarchy propagation, effective availability, room-pool saturation, cohort capacity validation, and dangling reference detection. |
| `src/services/projectService.ts` | Exposes `getProjectDiagnostics(projectId)` and delegates `getProjectStatistics(projectId)` to `runProjectDiagnostics(snap)` to avoid duplicated workload math. |
| `src/routes/projects.ts` | Exposes `GET /api/projects/:projectId/diagnostics`. |
| `src/server.ts` | Registers `/api/projects/:projectId/diagnostics` in `API_DIRECTORY_ENDPOINTS`. |

## 3. Verification
- Covered by `tests/fet-210-diagnostics.test.js` verifying `YEAR -> GROUP -> SUBGROUP` hour propagation and subgroup over-booking, global break subtraction, room-pool saturation, cohort size > room capacity, dangling entity/slot references, and `< 150ms` `GET /api/projects/:projectId/diagnostics` execution.
