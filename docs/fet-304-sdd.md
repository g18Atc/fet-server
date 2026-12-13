# FET-304 Software Design Description (SDD)
## Daily Substitutions, High-Level Constraint Presets & Transactional Bulk APIs

**Blueprint ID:** `FET-304`  
**Modules:** `src/services/substitutionService.ts`, `src/services/constraintPresets.ts`, `src/routes/constraints.ts`, `src/routes/entities.ts`, `src/server.ts`, `docs/openapi.yml`

---

## 1. Substitution Service (`src/services/substitutionService.ts`)
- `buildOccupancyMaps(allocations)` pre-aggregates:
  - `busyTeachersBySlot` keyed by `"${dayName}|${hourName}"`
  - `busyRoomsBySlot` combining `roomName` and `realRooms`
  - `teacherWeeklyHours` and `teacherDayHours`
- `recommendSubstitutions(input)` filters impacted allocations and runs `rankTeacherCandidates` / `rankRoomCandidates` sorted deterministically by score descending, tie-broken by load/capacity and name.

---

## 2. Constraint Presets (`src/services/constraintPresets.ts` & `src/routes/constraints.ts`)
- `expandConstraintPreset(presetId, params, context)` validates preset arguments using dedicated Zod schemas (`KeepDayFreeSchema`, `BuildingChangesSchema`, `ReserveTagRoomsSchema`, `TeacherMaxDailySchema`, `StudentsMaxGapsSchema`), resolves project hours when `keep-day-free-for-students` omits `hours`, and asserts every produced constraint against `validateConstraintPayload`.
- Route handlers handle `dryRun` preview or persist atomically with `withTransaction`.

---

## 3. Bulk Mutation Architecture (`src/routes/entities.ts` & `src/routes/constraints.ts`)
- Extracts shared `insertActivitySpec` in `src/routes/entities.ts` so single creation (`POST /activities`) and bulk creation (`POST /activities/bulk`) share identical split-subactivity and `ConstraintMinDaysBetweenActivities` generation logic.
- Decomposes bulk operations into small helper functions (`runBulkCreateActivities`, `runBulkUpdateActivities`, `recalculateGroupTotalDurations`, `runBulkCreateConstraints`) to maintain low cognitive complexity and transactional consistency.
