# FET-211 Software Design Description (SDD)
## Constraint Catalog Field Descriptors, Year Division, and 7-Entity CSV Round-Trip

**Blueprint ID:** `FET-211`  
**Modules:** `src/services/constraintCatalog.ts`, `src/routes/fetCatalog.ts`, `src/routes/constraints.ts`, `src/routes/entities.ts`, `src/services/projectService.ts`, `src/routes/projects.ts`  

---

## 1. Design Details
1. **Constraint Catalog & Strict Zod Validators (`src/services/constraintCatalog.ts`)**
   - `FET_CONSTRAINT_CATALOG` defines 60 constraints (39 `TIME`, 21 `SPACE`) with typed `fields[]` descriptors (`string`, `integer`, `boolean`, `slot_list`, `string_list`, `int_list`, `entity_ref`).
   - `getConstraintPayloadValidator(type)` builds and caches a `.strict()` Zod object schema per constraint type so unknown/misnamed XML keys fail immediately with structured `expectedFields` and Zod `details`.

2. **Divide Year (`src/routes/entities.ts`)**
   - `cartesianProduct` computes division combinations across categories; inserts `GROUP`s under `yearRow.id` and `SUBGROUP`s under their primary `GROUP` within `withTransaction(...)`.

3. **CSV Round-Trip (`src/services/projectService.ts`)**
   - `exportProjectCsv` & `importCsvIntoProject` share canonical headers across all 7 FET entity types, resolving `buildings.id` for `rooms.building_id`, inserting `student_sets` top-down (`YEAR` -> `GROUP` -> `SUBGROUP`) for `parent_id` FK integrity, and expanding `+`-delimited split durations into linked subactivities.
