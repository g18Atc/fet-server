# Official FET 7.14.0 Reverse-Engineering & Platform Architecture Analysis

This document summarizes the reverse-engineering of **FET (Free Timetabling Software) v7.14.0** from the official website (`https://lalescu.ro/liviu/fet/features.html`), official C++ UI definition (`fetmainform_template.ui`), XML exporter (`timetableexport.cpp`), and all **267 official `.fet` example files** shipped with `fet-7.14.0.tar.xz`.

---

## 1. Official FET Algorithm Limits & Modes

From `https://lalescu.ro/liviu/fet/features.html` and `fetmainform_template.ui`:

- **Scheduling Modes (`<Mode>`):** `Official`, `Mornings-Afternoons`, `Block-Planning`, `Terms`
- **Hard Engine Limits:**
  - Working days per week: up to **1,000**
  - Hours per day: up to **1,440**
  - Teachers / Subjects / Activity Tags: **virtually unlimited**
  - Student Subgroups: up to **30,000**
  - Activities: up to **500,000**
  - Rooms / Buildings: up to **30,000** each
  - Constraint Weights: continuous `0.0%` – `100.0%` (`100%` = hard constraint, `< 100%` = soft constraint)

---

## 2. Official FET Desktop UI Menu → REST API Parity Map

| FET Desktop UI Menu | FET Capabilities | Improved Web API Endpoints |
| :--- | :--- | :--- |
| **File** | New, Open, Mode selection, Save `.fet`, Import `.fet`, Import CSV (7 entity types), Export CSV | `GET/POST /api/projects`, `POST /api/projects/import-fet`, `POST /api/projects/:projectId/import/csv/:entity`, `GET /api/projects/:projectId/export/fet`, `GET /api/projects/:projectId/export/json`, `GET /api/projects/:projectId/export/csv/:entity` |
| **Data → Basic** | Institution info, Days, Hours | `PATCH /api/projects/:projectId`, `GET/PUT /api/projects/:projectId/days`, `GET/PUT /api/projects/:projectId/hours` |
| **Data → Academic** | Subjects, Activity Tags, Teachers (`targetNumberOfHours`, `qualifiedSubjects`) | CRUD `/api/projects/:projectId/subjects`, `/activity-tags`, `/teachers` |
| **Data → Students** | 3-level hierarchy: `Years` → `Groups` → `Subgroups` | `GET` (flat + nested tree) / `POST` / `PATCH` / `DELETE` `/api/projects/:projectId/students` |
| **Data → Activities** | Single & split subactivities (`activityGroupId`, `totalDuration`, multi-teacher, multi-student, tags) | `GET` (filtered) / `POST` (supports `splitDurations` + auto `ConstraintMinDaysBetweenActivities`) / `PATCH` / `DELETE` `/api/projects/:projectId/activities` |
| **Data → Space** | Buildings, Real Rooms, Virtual Rooms (`setsOfRealRooms`) | CRUD `/api/projects/:projectId/buildings`, `/rooms` |
| **Time & Space Constraints** | All FET time & space constraints (weight 0–100%, active toggle, comments) | `GET/POST/PATCH/DELETE /api/projects/:projectId/constraints` + `GET /api/fet/catalog` |
| **Statistics** | Teacher load vs target, Subject stats, Student weekly load, Room capacity, Teacher qualification audit | `GET /api/projects/:projectId/statistics` |
| **Timetable → Generate** | Generate Single, Generate Multiple (`variants`), deterministic `randomSeed` | `POST /api/projects/:projectId/generate`, `GET /api/projects/:projectId/jobs`, `GET /api/projects/:projectId/timetable/latest` |
| **Timetable → Views & Conflicts** | Teachers, Students, Rooms, Days, Soft Conflicts | `GET /api/jobs/:jobId/views/:viewType` (`teachers\|students\|rooms\|days\|conflicts`), `GET /api/jobs/:jobId/allocations` |
| **Timetable → Lock / Unlock** | Lock/unlock time and/or space placements permanently | `POST /api/jobs/:jobId/lock`, `POST /api/jobs/:jobId/unlock` |

---

## 3. Most Frequent FET Constraints Across 267 Official Datasets

- **Top Time Constraints:** `ConstraintMinDaysBetweenActivities` (38,454), `ConstraintActivityPreferredStartingTime` (23,538), `ConstraintTeacherNotAvailableTimes` (4,726), `ConstraintActivitiesSameStartingTime` (2,748), `ConstraintActivitiesSameStartingHour` (1,361), `ConstraintMaxDaysBetweenActivities` (1,338), `ConstraintStudentsSetNotAvailableTimes` (1,170), `ConstraintTeacherMaxHoursDaily` (1,125), `ConstraintTeacherMaxDaysPerWeek` (953), `ConstraintTeacherMaxGapsPerWeek` (945), `ConstraintTeacherMinHoursDaily` (924).
- **Top Space Constraints:** `ConstraintActivityPreferredRoom` (16,373), `ConstraintActivityPreferredRooms` (2,565), `ConstraintActivitiesOccupyMaxDifferentRooms` (1,182), `ConstraintStudentsSetHomeRoom` (1,110), `ConstraintSubjectPreferredRooms` (620), `ConstraintRoomNotAvailableTimes` (549), `ConstraintTeacherHomeRoom` (456), `ConstraintStudentsSetHomeRooms` (303), `ConstraintActivityTagPreferredRooms` (148), `ConstraintSubjectActivityTagPreferredRoom` (99), `ConstraintTeacherMinGapsBetweenBuildingChanges` (71).

To avoid losing any constraint type when importing real `.fet` files from FET desktop users, the Neon PostgreSQL `constraints` table stores the exact FET XML tag name in `constraint_type` and its structured XML body in `payload JSONB` — allowing lossless round-trip serialization back to `.fet` XML for **all 150+ FET constraint types**.

---

## 4. Curated Official & Master Datasets Ingested into Neon DB

1. `small-quick-test` — Minimal 2-day, 3-activity smoke-test dataset.
2. `university-timetable` — 5-day CS department dataset (18 activities).
3. `full-university-ingestion` — Master FET 7.14.0 JSON dataset exercising every entity & 22 structured constraint types including virtual rooms and 3-level student hierarchy.
4. `official-anna-university` — Official FET dataset: Anna University Chennai (54 subjects, 26 teachers, 16 rooms, 164 activities, 125 constraints).
5. `official-batna-university` — Official FET dataset: Batna University Mechanical Dept (4 buildings, 40 rooms, 157 subjects, 102 teachers, full Year/Group/Subgroup hierarchy, 298 activities, 215 constraints).
6. `official-german-virtual-rooms` — Official FET dataset: German Secondary School Virtual Rooms (33 teachers, 38 rooms incl. virtual rooms, 589 activities, 216 constraints).
7. `official-sharif-university` — Official FET dataset: Sharif University (35 teachers, 9 rooms, 7 activity tags, 136 activities, 189 constraints).
8. `official-argentina-isj` — Official FET dataset: Instituto San José, Argentina (17 teachers, 6 rooms, 116 activities, 157 constraints).
