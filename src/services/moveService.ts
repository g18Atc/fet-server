import { performance } from 'node:perf_hooks';
import { PoolClient } from 'pg';
import { pool } from '../config/db';
import { isRedisReady, redis, withTimeout } from '../config/redis';
import { withTransaction } from '../routes/utils';
import { buildEnrichedTimetable, ScheduledSlot } from '../xml/fetParser';
import { ImportedFetDocument } from '../xml/fetImporter';
import { extractSlotKeys, getDescendants, getEffectiveRoomCapacity } from './diagnosticsService';
import { loadProjectSnapshot, ProjectSnapshot } from './projectService';

export type MoveViolationCategory =
  | 'TEACHER_CLASH'
  | 'STUDENT_CLASH'
  | 'ROOM_CLASH'
  | 'ROOM_CAPACITY'
  | 'UNAVAILABILITY'
  | 'INVALID_OR_LOCKED_SLOT';

export interface MoveViolation {
  category: MoveViolationCategory;
  severity: 'ERROR';
  message: string;
  conflictingAllocationId?: string;
  conflictingActivityId?: number;
  entity?: string;
  day?: string;
  hour?: string;
}

export interface MoveWarning {
  category: string;
  message: string;
}

export interface SuggestedSwap {
  type: 'SWAP' | 'RELOCATE';
  swapWithAllocationId?: string;
  swapWithActivityId?: number;
  targetDay: string;
  targetHour: string;
  targetRoom: string | null;
  reason: string;
}

export interface AllocationRow {
  id: string;
  job_id: string;
  project_id: string | null;
  fet_activity_id: number;
  day_name: string;
  hour_name: string;
  room_name: string | null;
  real_rooms: string[] | null;
  building_name: string | null;
  subject_name: string | null;
  teachers: string[] | null;
  students: string[] | null;
  activity_tags: string[] | null;
  duration: number;
  is_time_locked: boolean;
  is_space_locked: boolean;
}

export interface ValidateMoveInput {
  snapshot: ProjectSnapshot;
  allocations: AllocationRow[];
  sourceAllocation: AllocationRow;
  targetDay: string;
  targetHour: string;
  targetRoom?: string | null;
  targetRealRooms?: string[];
  ignoreAllocationIds?: Set<string>;
  includeSuggestions?: boolean;
}

export interface ValidateMoveResult {
  valid: boolean;
  computedInMs: number;
  violations: MoveViolation[];
  warnings: MoveWarning[];
  suggestedSwaps: SuggestedSwap[];
  resolvedRoom: string | null;
  resolvedRealRooms: string[];
  resolvedBuilding: string | null;
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item).trim()).filter((item) => item.length > 0);
}

function buildStudentClosureMap(snapshot: ProjectSnapshot): Map<string, Set<string>> {
  const byId = new Map(snapshot.studentSets.map((s) => [s.id, s]));
  const childrenById = new Map<string, typeof snapshot.studentSets>();
  for (const s of snapshot.studentSets) {
    if (s.parentId) {
      const list = childrenById.get(s.parentId) ?? [];
      list.push(s);
      childrenById.set(s.parentId, list);
    }
  }

  const closure = new Map<string, Set<string>>();
  for (const s of snapshot.studentSets) {
    const related = new Set<string>([s.name]);
    for (const desc of getDescendants(s.id, childrenById)) {
      related.add(desc.name);
    }
    let curParentId = s.parentId ?? null;
    while (curParentId) {
      const parent = byId.get(curParentId);
      if (!parent) break;
      related.add(parent.name);
      curParentId = parent.parentId ?? null;
    }
    closure.set(s.name, related);
  }
  return closure;
}

function resolveSpannedHours(
  startHour: string,
  duration: number,
  hourNames: string[],
  hourIndexMap: Map<string, number>
): string[] | null {
  const startIdx = hourIndexMap.get(startHour);
  if (startIdx === undefined) return null;
  const span = Math.max(1, duration || 1);
  if (startIdx + span > hourNames.length) return null;
  return hourNames.slice(startIdx, startIdx + span);
}

function getAllocationOccupiedKeys(
  alloc: AllocationRow,
  hourNames: string[],
  hourIndexMap: Map<string, number>
): Set<string> {
  const spanned = resolveSpannedHours(alloc.hour_name, alloc.duration, hourNames, hourIndexMap);
  if (!spanned) {
    return new Set([`${alloc.day_name}::${alloc.hour_name}`]);
  }
  return new Set(spanned.map((h) => `${alloc.day_name}::${h}`));
}

function getAllocationCohortSize(alloc: AllocationRow, snapshot: ProjectSnapshot): number {
  const activity = snapshot.activities.find((a) => a.fetActivityId === alloc.fet_activity_id);
  if (activity && typeof activity.numberOfStudents === 'number' && activity.numberOfStudents > 0) {
    return activity.numberOfStudents;
  }
  const studentMap = new Map(snapshot.studentSets.map((s) => [s.name, s]));
  let total = 0;
  for (const name of normalizeStringArray(alloc.students)) {
    const node = studentMap.get(name);
    if (node) total += node.numberOfStudents ?? 0;
  }
  return total;
}

function resolveTargetRealRooms(
  targetRoom: string | null,
  explicitRealRooms: string[] | undefined,
  roomMap: Map<string, ProjectSnapshot['rooms'][number]>
): string[] {
  if (explicitRealRooms && explicitRealRooms.length > 0) {
    return explicitRealRooms;
  }
  if (!targetRoom) return [];
  const room = roomMap.get(targetRoom);
  if (!room?.virtual) return [];
  const sets = Array.isArray(room.setsOfRealRooms) ? room.setsOfRealRooms : [];
  if (sets.length > 0 && Array.isArray(sets[0]) && sets[0].length > 0) {
    return normalizeStringArray(sets[0]);
  }
  return [];
}

function buildUnavailabilitySets(snapshot: ProjectSnapshot) {
  const globalBreaks = new Set<string>();
  const teacherUnavail = new Map<string, Set<string>>();
  const studentUnavail = new Map<string, Set<string>>();
  const roomUnavail = new Map<string, Set<string>>();

  for (const c of snapshot.constraints) {
    if (!c.active) continue;
    const payload = (c.payload ?? {}) as Record<string, unknown>;
    if (c.constraintType === 'ConstraintBreakTimes') {
      for (const slot of extractSlotKeys(payload)) globalBreaks.add(slot.key);
    } else if (c.constraintType === 'ConstraintTeacherNotAvailableTimes') {
      const teacher = String(payload.Teacher ?? '').trim();
      if (!teacher) continue;
      const set = teacherUnavail.get(teacher) ?? new Set<string>();
      for (const slot of extractSlotKeys(payload)) set.add(slot.key);
      teacherUnavail.set(teacher, set);
    } else if (c.constraintType === 'ConstraintStudentsSetNotAvailableTimes') {
      const student = String(payload.Students ?? '').trim();
      if (!student) continue;
      const set = studentUnavail.get(student) ?? new Set<string>();
      for (const slot of extractSlotKeys(payload)) set.add(slot.key);
      studentUnavail.set(student, set);
    } else if (c.constraintType === 'ConstraintRoomNotAvailableTimes') {
      const room = String(payload.Room ?? '').trim();
      if (!room) continue;
      const set = roomUnavail.get(room) ?? new Set<string>();
      for (const slot of extractSlotKeys(payload)) set.add(slot.key);
      roomUnavail.set(room, set);
    }
  }

  return { globalBreaks, teacherUnavail, studentUnavail, roomUnavail };
}

function evaluateMoveCore(input: ValidateMoveInput): Omit<ValidateMoveResult, 'computedInMs' | 'suggestedSwaps'> & {
  blockingIds: Set<string>;
} {
  const { snapshot, allocations, sourceAllocation, targetDay, targetHour, ignoreAllocationIds } = input;
  const violations: MoveViolation[] = [];
  const warnings: MoveWarning[] = [];
  const blockingIds = new Set<string>();

  const daySet = new Set(snapshot.days.map((d) => d.name));
  const hourNames = snapshot.hours.map((h) => h.name);
  const hourIndexMap = new Map(hourNames.map((h, i) => [h, i]));
  const roomMap = new Map(snapshot.rooms.map((r) => [r.name, r]));

  const hasTargetRoomField = input.targetRoom !== undefined;
  const resolvedRoom = hasTargetRoomField
    ? (input.targetRoom ? input.targetRoom.trim() : null)
    : sourceAllocation.room_name;
  const resolvedRealRooms = resolveTargetRealRooms(resolvedRoom, input.targetRealRooms, roomMap);
  const resolvedRoomEntity = resolvedRoom ? roomMap.get(resolvedRoom) : undefined;
  const resolvedBuilding = resolvedRoomEntity?.buildingName ?? null;

  const isTimeChanged =
    targetDay !== sourceAllocation.day_name || targetHour !== sourceAllocation.hour_name;
  const isSpaceChanged = resolvedRoom !== sourceAllocation.room_name;

  // 1. Calendar / Lock / Room existence checks (INVALID_OR_LOCKED_SLOT)
  if (!daySet.has(targetDay)) {
    violations.push({
      category: 'INVALID_OR_LOCKED_SLOT',
      severity: 'ERROR',
      message: `Target day "${targetDay}" does not exist in project calendar`,
      day: targetDay,
      hour: targetHour,
    });
  }
  const spannedHours = resolveSpannedHours(
    targetHour,
    sourceAllocation.duration,
    hourNames,
    hourIndexMap
  );
  if (!spannedHours) {
    violations.push({
      category: 'INVALID_OR_LOCKED_SLOT',
      severity: 'ERROR',
      message: `Target hour "${targetHour}" is invalid or cannot fit duration ${sourceAllocation.duration}`,
      day: targetDay,
      hour: targetHour,
    });
  }
  if (isTimeChanged && sourceAllocation.is_time_locked) {
    violations.push({
      category: 'INVALID_OR_LOCKED_SLOT',
      severity: 'ERROR',
      message: `Activity #${sourceAllocation.fet_activity_id} is time-locked and cannot be moved to another slot`,
      day: targetDay,
      hour: targetHour,
    });
  }
  if (isSpaceChanged && sourceAllocation.is_space_locked) {
    violations.push({
      category: 'INVALID_OR_LOCKED_SLOT',
      severity: 'ERROR',
      message: `Activity #${sourceAllocation.fet_activity_id} is space-locked and cannot change rooms`,
      entity: resolvedRoom ?? undefined,
    });
  }
  if (resolvedRoom && !resolvedRoomEntity) {
    violations.push({
      category: 'INVALID_OR_LOCKED_SLOT',
      severity: 'ERROR',
      message: `Target room "${resolvedRoom}" does not exist in project`,
      entity: resolvedRoom,
    });
  }
  for (const realRoom of resolvedRealRooms) {
    if (!roomMap.has(realRoom)) {
      violations.push({
        category: 'INVALID_OR_LOCKED_SLOT',
        severity: 'ERROR',
        message: `Target real room "${realRoom}" does not exist in project`,
        entity: realRoom,
      });
    }
  }

  // 2. Room capacity check (ROOM_CAPACITY)
  if (resolvedRoomEntity) {
    const cohortSize = getAllocationCohortSize(sourceAllocation, snapshot);
    const realRoomCapByName = new Map(snapshot.rooms.map((r) => [r.name, r.capacity]));
    const effectiveCap = getEffectiveRoomCapacity(resolvedRoomEntity, realRoomCapByName);
    if (cohortSize > 0 && effectiveCap > 0 && cohortSize > effectiveCap) {
      violations.push({
        category: 'ROOM_CAPACITY',
        severity: 'ERROR',
        message: `Cohort size (${cohortSize}) exceeds "${resolvedRoomEntity.name}" capacity (${effectiveCap})`,
        entity: resolvedRoomEntity.name,
      });
    }
    const virtualSets = Array.isArray(resolvedRoomEntity.setsOfRealRooms)
      ? resolvedRoomEntity.setsOfRealRooms
      : [];
    if (resolvedRoomEntity.virtual && virtualSets.length > 1 && !input.targetRealRooms?.length) {
      warnings.push({
        category: 'VIRTUAL_ROOM_DEFAULT_SET',
        message: `Virtual room "${resolvedRoomEntity.name}" has ${virtualSets.length} real room sets; defaulted to set #1`,
      });
    }
  } else if (!resolvedRoom) {
    warnings.push({
      category: 'UNASSIGNED_ROOM',
      message: 'Target allocation has no room assigned',
    });
  }

  const targetKeys = spannedHours
    ? spannedHours.map((h) => `${targetDay}::${h}`)
    : [`${targetDay}::${targetHour}`];
  const targetKeySet = new Set(targetKeys);

  // 3. Unavailability & break rules (UNAVAILABILITY)
  const { globalBreaks, teacherUnavail, studentUnavail, roomUnavail } = buildUnavailabilitySets(snapshot);
  const studentClosure = buildStudentClosureMap(snapshot);
  const sourceTeachers = normalizeStringArray(sourceAllocation.teachers);
  const sourceStudents = normalizeStringArray(sourceAllocation.students);
  const sourceRoomsToCheck = new Set<string>([
    ...(resolvedRoom ? [resolvedRoom] : []),
    ...resolvedRealRooms,
  ]);

  for (const key of targetKeys) {
    const [day, hour] = key.split('::');
    if (globalBreaks.has(key)) {
      violations.push({
        category: 'UNAVAILABILITY',
        severity: 'ERROR',
        message: `Slot ${day} ${hour} is blocked by a global break time`,
        day,
        hour,
      });
    }
    for (const teacher of sourceTeachers) {
      if (teacherUnavail.get(teacher)?.has(key)) {
        violations.push({
          category: 'UNAVAILABILITY',
          severity: 'ERROR',
          message: `Teacher "${teacher}" is marked unavailable at ${day} ${hour}`,
          entity: teacher,
          day,
          hour,
        });
      }
    }
    for (const student of sourceStudents) {
      const related = studentClosure.get(student) ?? new Set([student]);
      let matchedStudent: string | null = null;
      for (const rel of related) {
        if (studentUnavail.get(rel)?.has(key)) {
          matchedStudent = rel;
          break;
        }
      }
      if (matchedStudent) {
        violations.push({
          category: 'UNAVAILABILITY',
          severity: 'ERROR',
          message: `Student set "${student}" (via "${matchedStudent}") is unavailable at ${day} ${hour}`,
          entity: student,
          day,
          hour,
        });
      }
    }
    for (const roomName of sourceRoomsToCheck) {
      if (roomUnavail.get(roomName)?.has(key)) {
        violations.push({
          category: 'UNAVAILABILITY',
          severity: 'ERROR',
          message: `Room "${roomName}" is marked unavailable at ${day} ${hour}`,
          entity: roomName,
          day,
          hour,
        });
      }
    }
  }

  // 4, 5, 6. Teacher, hierarchical student, and physical/virtual room clashes
  const sourceTeacherSet = new Set(sourceTeachers);
  const sourceStudentRelated = new Set<string>();
  for (const s of sourceStudents) {
    const rel = studentClosure.get(s);
    if (rel) {
      for (const r of rel) sourceStudentRelated.add(r);
    } else {
      sourceStudentRelated.add(s);
    }
  }

  for (const other of allocations) {
    if (other.id === sourceAllocation.id) continue;
    if (ignoreAllocationIds?.has(other.id)) continue;

    const otherKeys = getAllocationOccupiedKeys(other, hourNames, hourIndexMap);
    let overlaps = false;
    for (const k of targetKeySet) {
      if (otherKeys.has(k)) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) continue;

    // Teacher clash
    const otherTeachers = normalizeStringArray(other.teachers);
    const sharedTeacher = otherTeachers.find((t) => sourceTeacherSet.has(t));
    if (sharedTeacher) {
      blockingIds.add(other.id);
      violations.push({
        category: 'TEACHER_CLASH',
        severity: 'ERROR',
        message: `Teacher "${sharedTeacher}" is already teaching activity #${other.fet_activity_id} (${other.subject_name ?? 'Activity'}) at ${other.day_name} ${other.hour_name}`,
        conflictingAllocationId: other.id,
        conflictingActivityId: other.fet_activity_id,
        entity: sharedTeacher,
        day: targetDay,
        hour: targetHour,
      });
    }

    // Hierarchical student clash
    const otherStudents = normalizeStringArray(other.students);
    const sharedStudent = otherStudents.find((s) => sourceStudentRelated.has(s));
    if (sharedStudent) {
      blockingIds.add(other.id);
      violations.push({
        category: 'STUDENT_CLASH',
        severity: 'ERROR',
        message: `Student set conflict on "${sharedStudent}" with activity #${other.fet_activity_id} (${other.subject_name ?? 'Activity'}) at ${other.day_name} ${other.hour_name}`,
        conflictingAllocationId: other.id,
        conflictingActivityId: other.fet_activity_id,
        entity: sharedStudent,
        day: targetDay,
        hour: targetHour,
      });
    }

    // Physical & virtual real-room clash
    const otherRooms = new Set<string>([
      ...(other.room_name ? [other.room_name] : []),
      ...normalizeStringArray(other.real_rooms),
    ]);
    let sharedRoom: string | undefined;
    for (const r of sourceRoomsToCheck) {
      if (otherRooms.has(r)) {
        sharedRoom = r;
        break;
      }
    }
    if (sharedRoom) {
      blockingIds.add(other.id);
      violations.push({
        category: 'ROOM_CLASH',
        severity: 'ERROR',
        message: `Room "${sharedRoom}" is already occupied by activity #${other.fet_activity_id} (${other.subject_name ?? 'Activity'}) at ${other.day_name} ${other.hour_name}`,
        conflictingAllocationId: other.id,
        conflictingActivityId: other.fet_activity_id,
        entity: sharedRoom,
        day: targetDay,
        hour: targetHour,
      });
    }
  }

  return {
    valid: violations.length === 0,
    violations,
    warnings,
    resolvedRoom,
    resolvedRealRooms,
    resolvedBuilding,
    blockingIds,
  };
}

function findSuggestedSwaps(
  input: ValidateMoveInput,
  core: ReturnType<typeof evaluateMoveCore>
): SuggestedSwap[] {
  const suggestions: SuggestedSwap[] = [];
  const { snapshot, allocations, sourceAllocation, targetDay, targetHour } = input;
  const ignoreBoth = new Set<string>([sourceAllocation.id]);

  // 1-step swap chain candidates from blocking allocations
  if (core.blockingIds.size > 0) {
    for (const blockingId of core.blockingIds) {
      const blocker = allocations.find((a) => a.id === blockingId);
      if (!blocker || blocker.is_time_locked) continue;

      const pairIgnore = new Set<string>([sourceAllocation.id, blocker.id]);
      const sourceIntoTarget = evaluateMoveCore({
        ...input,
        ignoreAllocationIds: pairIgnore,
        includeSuggestions: false,
      });
      if (!sourceIntoTarget.valid) continue;

      const blockerIntoSource = evaluateMoveCore({
        snapshot,
        allocations,
        sourceAllocation: blocker,
        targetDay: sourceAllocation.day_name,
        targetHour: sourceAllocation.hour_name,
        targetRoom: sourceAllocation.room_name,
        targetRealRooms: normalizeStringArray(sourceAllocation.real_rooms),
        ignoreAllocationIds: pairIgnore,
        includeSuggestions: false,
      });
      if (blockerIntoSource.valid) {
        suggestions.push({
          type: 'SWAP',
          swapWithAllocationId: blocker.id,
          swapWithActivityId: blocker.fet_activity_id,
          targetDay,
          targetHour,
          targetRoom: core.resolvedRoom,
          reason: `Swap with activity #${blocker.fet_activity_id} (${blocker.subject_name ?? 'Activity'})`,
        });
      }
      if (suggestions.length >= 3) break;
    }
  }

  // Fallback: alternative conflict-free slots for sourceAllocation
  if (suggestions.length < 3 && !sourceAllocation.is_time_locked) {
    for (const day of snapshot.days) {
      for (const hour of snapshot.hours) {
        if (day.name === targetDay && hour.name === targetHour) continue;
        if (day.name === sourceAllocation.day_name && hour.name === sourceAllocation.hour_name) continue;
        const candidate = evaluateMoveCore({
          ...input,
          targetDay: day.name,
          targetHour: hour.name,
          ignoreAllocationIds: ignoreBoth,
          includeSuggestions: false,
        });
        if (candidate.valid) {
          suggestions.push({
            type: 'RELOCATE',
            targetDay: day.name,
            targetHour: hour.name,
            targetRoom: candidate.resolvedRoom,
            reason: `Conflict-free slot at ${day.name} ${hour.name}`,
          });
          if (suggestions.length >= 3) return suggestions;
        }
      }
    }
  }

  return suggestions;
}

export function validateAllocationMove(input: ValidateMoveInput): ValidateMoveResult {
  const startedAt = performance.now();
  const core = evaluateMoveCore(input);
  const suggestedSwaps =
    input.includeSuggestions !== false && !core.valid ? findSuggestedSwaps(input, core) : [];
  const computedInMs = Number((performance.now() - startedAt).toFixed(2));

  return {
    valid: core.valid,
    computedInMs,
    violations: core.violations,
    warnings: core.warnings,
    suggestedSwaps,
    resolvedRoom: core.resolvedRoom,
    resolvedRealRooms: core.resolvedRealRooms,
    resolvedBuilding: core.resolvedBuilding,
  };
}

export async function invalidateJobCache(jobId: string): Promise<void> {
  if (!isRedisReady()) return;
  await withTimeout(redis.del(`timetable:${jobId}`), 1500, 'Redis cache invalidate');
}

function rowToScheduledSlot(row: AllocationRow): ScheduledSlot {
  const realRooms = normalizeStringArray(row.real_rooms);
  return {
    activityId: row.fet_activity_id,
    day: row.day_name,
    hour: row.hour_name,
    room: row.room_name,
    ...(realRooms.length > 0 ? { realRooms } : {}),
    building: row.building_name,
    subject: row.subject_name ?? '',
    teachers: normalizeStringArray(row.teachers),
    students: normalizeStringArray(row.students),
    activityTags: normalizeStringArray(row.activity_tags),
    duration: row.duration ?? 1,
  };
}

async function rebuildJobResultInTx(
  client: PoolClient,
  jobId: string,
  snapshot: ProjectSnapshot
): Promise<void> {
  const { rows: updatedRows } = await client.query<AllocationRow>(
    `SELECT * FROM timetable_allocations WHERE job_id = $1 ORDER BY fet_activity_id ASC`,
    [jobId]
  );
  const { rows: jobRows } = await client.query<{ result: Record<string, unknown> | null }>(
    `SELECT result FROM timetable_jobs WHERE id = $1`,
    [jobId]
  );

  const slots = updatedRows.map(rowToScheduledSlot);
  const enriched = buildEnrichedTimetable(slots, {
    days: snapshot.days.map((d) => ({ name: d.name, longName: d.longName ?? undefined })),
    hours: snapshot.hours.map((h) => ({ name: h.name, longName: h.longName ?? undefined })),
    rooms: snapshot.rooms.map((r) => ({
      name: r.name,
      building: r.buildingName ?? undefined,
      capacity: r.capacity ?? undefined,
      virtual: r.virtual,
      setsOfRealRooms: Array.isArray(r.setsOfRealRooms) ? r.setsOfRealRooms : [],
    })),
    activities: snapshot.activities.map((a) => ({
      id: a.fetActivityId,
      activityGroupId: a.activityGroupId ?? 0,
      teachers: a.teachers,
      subject: a.subject ?? '',
      students: a.students,
      activityTags: a.activityTags,
      duration: a.duration,
      totalDuration: a.totalDuration,
      active: a.active,
    })),
  } as unknown as ImportedFetDocument);

  const prevResult = jobRows[0]?.result ?? {};
  const nextResult = {
    ...prevResult,
    ...enriched,
  };

  await client.query(
    `UPDATE timetable_jobs SET result = $1::jsonb, updated_at = NOW() WHERE id = $2`,
    [JSON.stringify(nextResult), jobId]
  );
}

export async function loadJobMoveContext(jobId: string, allocationId: string) {
  const { rows: jobRows } = await pool.query<{
    id: string;
    project_id: string | null;
    status: string;
  }>(`SELECT id, project_id, status FROM timetable_jobs WHERE id = $1`, [jobId]);
  if (jobRows.length === 0) return { error: 'Job not found' as const, status: 404 as const };
  const job = jobRows[0];
  if (!job.project_id) {
    return { error: 'Job is not linked to a persisted project' as const, status: 400 as const };
  }

  const snapshot = await loadProjectSnapshot(job.project_id);
  if (!snapshot) return { error: 'Project not found' as const, status: 404 as const };

  const { rows: allocations } = await pool.query<AllocationRow>(
    `SELECT * FROM timetable_allocations WHERE job_id = $1 ORDER BY fet_activity_id ASC`,
    [jobId]
  );
  const sourceAllocation = allocations.find((a) => a.id === allocationId);
  if (!sourceAllocation) {
    return { error: 'Allocation not found' as const, status: 404 as const };
  }

  return { job, snapshot, allocations, sourceAllocation };
}

export interface ApplyMoveParams {
  jobId: string;
  snapshot: ProjectSnapshot;
  sourceAllocation: AllocationRow;
  targetDay: string;
  targetHour: string;
  resolvedRoom: string | null;
  resolvedRealRooms: string[];
  resolvedBuilding: string | null;
  swapAllocation?: AllocationRow;
}

export async function applyAllocationMove(params: ApplyMoveParams): Promise<{
  allocation: AllocationRow;
  swappedAllocation: AllocationRow | null;
}> {
  const {
    jobId,
    snapshot,
    sourceAllocation,
    targetDay,
    targetHour,
    resolvedRoom,
    resolvedRealRooms,
    resolvedBuilding,
    swapAllocation,
  } = params;

  const updated = await withTransaction(async (client) => {
    const { rows: mainRows } = await client.query<AllocationRow>(
      `UPDATE timetable_allocations
       SET day_name = $1,
           hour_name = $2,
           room_name = $3,
           real_rooms = $4::jsonb,
           building_name = $5
       WHERE id = $6 AND job_id = $7
       RETURNING *`,
      [
        targetDay,
        targetHour,
        resolvedRoom,
        JSON.stringify(resolvedRealRooms),
        resolvedBuilding,
        sourceAllocation.id,
        jobId,
      ]
    );

    let swappedRow: AllocationRow | null = null;
    if (swapAllocation) {
      const { rows: swapRows } = await client.query<AllocationRow>(
        `UPDATE timetable_allocations
         SET day_name = $1,
             hour_name = $2,
             room_name = $3,
             real_rooms = $4::jsonb,
             building_name = $5
         WHERE id = $6 AND job_id = $7
         RETURNING *`,
        [
          sourceAllocation.day_name,
          sourceAllocation.hour_name,
          sourceAllocation.room_name,
          JSON.stringify(normalizeStringArray(sourceAllocation.real_rooms)),
          sourceAllocation.building_name,
          swapAllocation.id,
          jobId,
        ]
      );
      swappedRow = swapRows[0] ?? null;
    }

    await rebuildJobResultInTx(client, jobId, snapshot);
    return { allocation: mainRows[0], swappedAllocation: swappedRow };
  });

  await invalidateJobCache(jobId).catch(() => undefined);
  return updated;
}
