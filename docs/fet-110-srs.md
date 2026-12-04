# FET-110 — Software Requirements Specification

## Scope

FET-110 improves solver job reliability and preserves virtual-room assignments
through parsing, views, and normalized allocation storage.

## Functional requirements

1. Solver work may run for up to 600 seconds. BullMQ must renew locks during
   long computations so an active job is not considered stalled.
2. At startup, jobs persisted as `RUNNING` without a corresponding active
   BullMQ job are marked `FAILED` with an explanatory error.
3. `POST /api/jobs/:jobId/cancel` cancels pending and running jobs. For a
   running local `fet-cl` process, send `SIGTERM`, escalate to `SIGKILL` after
   two seconds if it has not exited, and remove that job's temporary
   work directory. Cancellation is represented by status `CANCELLED`.
4. Project timetable generation accepts the opt-in
   `autoAssignAnyRoomIfUnconstrained` boolean. Its default is `false`. When
   enabled and no active non-basic space constraints exist, the compiler adds
   a preferred-rooms constraint listing every project room for each activity.
5. Activity result XML `Real_Room` elements are parsed into `realRooms[]`.
   Virtual-room slots are listed under both their virtual room and each
   assigned real room in `views.byRoom`. Normalized allocations persist the
   list in a JSONB `real_rooms` column and return it as `realRooms`.

## Acceptance criteria and validation

- Cancelling an active local solver terminates its child process within three
  seconds and removes its work directory.
- For a virtual-room activity with one or more `Real_Room` entries,
  `realRooms[]` is present in the parsed schedule and persisted allocation, and
  the activity appears in the corresponding real-room key(s) of `views.byRoom`.
- Automated tests cover worker cancellation timing/cleanup, startup
  reconciliation selection, room parsing/grouping, and schema migration.
- Production process cancellation and live PostgreSQL migration must be
  verified in an environment configured with Redis, PostgreSQL, and `fet-cl`.
