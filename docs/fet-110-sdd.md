# FET-110 — Software Design Description

## BullMQ locks and startup recovery

The worker uses a 660-second lock duration and explicitly renews the lock every
30 seconds. On startup, after database initialization, `reconcileOrphanedRunningJobs`
compares database `RUNNING` rows with BullMQ active jobs and marks database rows
without an active queue job `FAILED`. Reconciliation runs only when Redis is
ready; otherwise startup logs that it was skipped.

## Cancellation lifecycle

The worker registers each spawned `fet-cl` process by job ID. The cancellation
route validates the ID and current state, removes a pending job from BullMQ, or
signals a running process with `SIGTERM`; the process controller sends
`SIGKILL` after two seconds if needed. The route waits for process exit, removes
the job work directory, and returns `CANCELLED`. The worker also records
cancellation as `CANCELLED` and always removes the work directory in its
`finally` block. `CANCELLED` is included in the shared job status schema.

## Room assignment option

`compileProjectToFetXml` accepts an options object with
`autoAssignAnyRoomIfUnconstrained`, defaulting to false. When enabled and the
snapshot has no active non-basic space constraints, it emits a
`ConstraintActivityPreferredRooms` entry for each activity with every room in
the project as an allowed preferred room. Project generation exposes the flag
in its request body; XML export keeps the default behavior.

## Virtual-room allocation flow

`parseActivitiesXml` normalizes repeated or scalar `Real_Room` XML elements to
`ScheduledSlot.realRooms`. The enriched room view indexes a slot under the
virtual room and all assigned real-room names. `persistSolvedAllocations`
stores the array in `timetable_allocations.real_rooms`; runtime schema setup
adds the JSONB column with `IF NOT EXISTS` for existing databases, and the
canonical schema includes the column for fresh databases. The normalized
allocations endpoint exposes it as `realRooms`.

## Verification limits

Unit tests exercise parser and room-view behavior, the process cancellation
helper with a local child process, and orphan reconciliation with a mocked
queue/database. Schema tests confirm canonical/runtime DDL parity. These tests
do not replace a deployed Redis/PostgreSQL test or prove behavior of the
platform's production `fet-cl` binary under cancellation.
