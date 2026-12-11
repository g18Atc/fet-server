export interface DiagnosticIssue {
  code: string;
  category:
    | 'CALENDAR'
    | 'STUDENT_OVERLOAD'
    | 'TEACHER_OVERLOAD'
    | 'ROOM_SATURATION'
    | 'ROOM_CAPACITY'
    | 'DANGLING_REFERENCE'
    | 'QUALIFICATION'
    | 'ACTIVITY';
  severity: 'ERROR' | 'WARNING';
  message: string;
  entityType?: string;
  entityName?: string;
  activityId?: number;
  constraintType?: string;
  details?: Record<string, unknown>;
}

export interface SnapshotStudentSet {
  id: string;
  parentId?: string | null;
  level: 'YEAR' | 'GROUP' | 'SUBGROUP' | string;
  name: string;
  numberOfStudents: number;
}

export interface SnapshotTeacher {
  name: string;
  targetNumberOfHours: number;
  qualifiedSubjects?: unknown;
}

export interface SnapshotRoom {
  name: string;
  capacity: number;
  virtual: boolean;
  setsOfRealRooms?: unknown;
}

export interface SnapshotActivity {
  fetActivityId?: number | null;
  activityId?: number | null;
  subject: string;
  teachers: unknown;
  students: unknown;
  activityTags?: unknown;
  duration: number;
  numberOfStudents?: number | null;
  active: boolean;
}

export interface SnapshotConstraint {
  category: string;
  constraintType: string;
  weightPercentage: number;
  active: boolean;
  payload: unknown;
}

export interface DiagnosticsSnapshot {
  project: { id: string; slug: string; name: string };
  days: Array<{ name: string }>;
  hours: Array<{ name: string }>;
  buildings: Array<{ name: string }>;
  rooms: SnapshotRoom[];
  subjects: Array<{ name: string }>;
  activityTags: Array<{ name: string }>;
  teachers: SnapshotTeacher[];
  studentSets: SnapshotStudentSet[];
  activities: SnapshotActivity[];
  constraints: SnapshotConstraint[];
}

export interface StudentDiagnosticStat {
  name: string;
  level: string;
  numberOfStudents: number;
  directHours: number;
  inheritedHours: number;
  assignedHours: number;
  activitiesCount: number;
  unavailableSlots: number;
  effectiveAvailableSlots: number;
  inheritedFrom: string[];
}

export interface TeacherDiagnosticStat {
  name: string;
  assignedHours: number;
  targetNumberOfHours: number;
  deltaFromTarget: number | null;
  activitiesCount: number;
  unavailableSlots: number;
  effectiveAvailableSlots: number;
}

export interface DiagnosticsResult {
  projectId: string;
  slug: string;
  name: string;
  computedInMs: number;
  ready: boolean;
  weeklySlotCapacity: number;
  summary: {
    errorCount: number;
    warningCount: number;
    totalWeeklySlots: number;
    breakSlots: number;
    effectiveGlobalSlots: number;
    totalTeachingHours: number;
    totalRoomSlotCapacity: number;
    roomPoolUtilizationPercent: number;
  };
  errors: DiagnosticIssue[];
  warnings: DiagnosticIssue[];
  students: StudentDiagnosticStat[];
  teachers: TeacherDiagnosticStat[];
  qualificationAudit: Array<{ teacher: string; unqualifiedSubject: string }>;
  feasibilityWarnings: string[];
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function extractSlotKeys(payload: Record<string, unknown>): Array<{ day: string; hour: string; key: string }> {
  const candidates =
    payload.Break_Time ??
    payload.Not_Available_Time ??
    payload.Preferred_Time_Slot ??
    payload.Selected_Time_Slots;
  if (!candidates) return [];
  const list = Array.isArray(candidates) ? candidates : [candidates];
  const slots: Array<{ day: string; hour: string; key: string }> = [];
  for (const raw of list) {
    const obj = asRecord(raw);
    const day = typeof obj.Day === 'string' ? obj.Day : typeof obj.day === 'string' ? obj.day : '';
    const hour = typeof obj.Hour === 'string' ? obj.Hour : typeof obj.hour === 'string' ? obj.hour : '';
    if (day && hour) {
      slots.push({ day, hour, key: `${day}::${hour}` });
    }
  }
  return slots;
}

function extractRoomNamesFromPayload(payload: Record<string, unknown>): string[] {
  const rooms: string[] = [];
  for (const key of ['Room', 'room', 'Preferred_Room', 'Home_Room']) {
    if (typeof payload[key] === 'string' && (payload[key] as string).trim()) {
      rooms.push(payload[key] as string);
    }
  }
  for (const key of ['Preferred_Rooms', 'Home_Rooms', 'rooms']) {
    rooms.push(...asStringArray(payload[key]));
  }
  return Array.from(new Set(rooms));
}

export function getDescendants(
  rootId: string,
  childrenById: Map<string, SnapshotStudentSet[]>
): SnapshotStudentSet[] {
  const result: SnapshotStudentSet[] = [];
  const visited = new Set<string>([rootId]);
  const stack = [...(childrenById.get(rootId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current.id)) continue;
    visited.add(current.id);
    result.push(current);
    const children = childrenById.get(current.id);
    if (children) {
      stack.push(...children);
    }
  }
  return result;
}

export function getEffectiveRoomCapacity(
  room: SnapshotRoom,
  realRoomCapByName: Map<string, number>
): number {
  if (!room.virtual) return room.capacity;
  const sets = Array.isArray(room.setsOfRealRooms) ? room.setsOfRealRooms : [];
  if (sets.length === 0) return room.capacity;
  let total = 0;
  for (const set of sets) {
    if (!Array.isArray(set)) continue;
    let bestInSet = 0;
    for (const realName of set) {
      if (typeof realName === 'string') {
        bestInSet = Math.max(bestInSet, realRoomCapByName.get(realName) ?? 0);
      }
    }
    total += bestInSet;
  }
  return total > 0 ? total : room.capacity;
}

/**
 * Computes pre-solve feasibility diagnostics and enriched workload statistics
 * from a loaded project snapshot in memory.
 */
export function runProjectDiagnostics(snap: DiagnosticsSnapshot): DiagnosticsResult {
  const startedAt = process.hrtime.bigint();
  const errors: DiagnosticIssue[] = [];
  const warnings: DiagnosticIssue[] = [];
  const addIssue = (issue: DiagnosticIssue) => {
    if (issue.severity === 'ERROR') {
      errors.push(issue);
    } else {
      warnings.push(issue);
    }
  };

  const daySet = new Set(snap.days.map((d) => d.name));
  const hourSet = new Set(snap.hours.map((h) => h.name));
  const teacherSet = new Set(snap.teachers.map((t) => t.name));
  const subjectSet = new Set(snap.subjects.map((s) => s.name));
  const tagSet = new Set(snap.activityTags.map((t) => t.name));
  const roomByName = new Map(snap.rooms.map((r) => [r.name, r]));
  const realRooms = snap.rooms.filter((r) => !r.virtual);
  const realRoomCapByName = new Map(realRooms.map((r) => [r.name, r.capacity]));
  const studentByName = new Map(snap.studentSets.map((s) => [s.name, s]));
  const studentById = new Map(snap.studentSets.map((s) => [s.id, s]));
  const childrenById = new Map<string, SnapshotStudentSet[]>();
  for (const st of snap.studentSets) {
    if (st.parentId && studentById.has(st.parentId)) {
      const list = childrenById.get(st.parentId) ?? [];
      list.push(st);
      childrenById.set(st.parentId, list);
    }
  }

  const getActivityId = (act: SnapshotActivity): number => Number(act.fetActivityId ?? act.activityId ?? 0);
  const activeActivities = snap.activities.filter((a) => a.active);
  const activityIdSet = new Set(snap.activities.map((a) => getActivityId(a)).filter((id) => id > 0));
  const totalWeeklySlots = snap.days.length * snap.hours.length;

  // 1. Calendar & baseline blockers
  if (snap.days.length === 0) {
    addIssue({ code: 'NO_DAYS', category: 'CALENDAR', severity: 'ERROR', message: 'No teaching days defined.' });
  }
  if (snap.hours.length === 0) {
    addIssue({ code: 'NO_HOURS', category: 'CALENDAR', severity: 'ERROR', message: 'No teaching hours/periods defined.' });
  }
  if (snap.rooms.length === 0) {
    addIssue({ code: 'NO_ROOMS', category: 'ROOM_SATURATION', severity: 'ERROR', message: 'No rooms defined.' });
  }
  if (activeActivities.length === 0) {
    addIssue({ code: 'NO_ACTIVE_ACTIVITIES', category: 'ACTIVITY', severity: 'ERROR', message: 'No active activities defined.' });
  }

  // 2. Virtual room real-room reference checks
  for (const room of snap.rooms) {
    if (!room.virtual || !Array.isArray(room.setsOfRealRooms)) continue;
    for (const set of room.setsOfRealRooms) {
      for (const realName of asStringArray(set)) {
        if (!realRoomCapByName.has(realName)) {
          addIssue({
            code: 'DANGLING_REAL_ROOM',
            category: 'DANGLING_REFERENCE',
            severity: 'ERROR',
            entityType: 'room',
            entityName: room.name,
            message: `Virtual room "${room.name}" references unknown or non-real room "${realName}".`,
          });
        }
      }
    }
  }

  // 3. Parse active constraints for breaks, unavailability, space rules, and dangling refs
  const breakSlots = new Set<string>();
  const teacherUnavailable = new Map<string, Set<string>>();
  const studentUnavailable = new Map<string, Set<string>>();
  const roomUnavailable = new Map<string, Set<string>>();

  const activityPreferredRooms = new Map<number, { rooms: string[]; hard: boolean }>();
  const subjectPreferredRooms = new Map<string, { rooms: string[]; hard: boolean }>();
  const tagPreferredRooms = new Map<string, { rooms: string[]; hard: boolean }>();
  const studentHomeRooms = new Map<string, { rooms: string[]; hard: boolean }>();
  const teacherHomeRooms = new Map<string, { rooms: string[]; hard: boolean }>();

  const addSlots = (map: Map<string, Set<string>>, key: string, slots: Array<{ key: string }>) => {
    const set = map.get(key) ?? new Set<string>();
    for (const slot of slots) set.add(slot.key);
    map.set(key, set);
  };

  for (const c of snap.constraints) {
    if (!c.active) continue;
    const payload = asRecord(c.payload);
    const slots = extractSlotKeys(payload);
    const hard = Number(c.weightPercentage) >= 100;

    // Validate day/hour slots
    for (const slot of slots) {
      if (daySet.size > 0 && !daySet.has(slot.day)) {
        addIssue({
          code: 'DANGLING_DAY',
          category: 'DANGLING_REFERENCE',
          severity: 'ERROR',
          constraintType: c.constraintType,
          message: `Constraint "${c.constraintType}" references unknown day "${slot.day}".`,
        });
      }
      if (hourSet.size > 0 && !hourSet.has(slot.hour)) {
        addIssue({
          code: 'DANGLING_HOUR',
          category: 'DANGLING_REFERENCE',
          severity: 'ERROR',
          constraintType: c.constraintType,
          message: `Constraint "${c.constraintType}" references unknown hour "${slot.hour}".`,
        });
      }
    }

    // Validate entity refs
    const teacherName = typeof payload.Teacher === 'string' ? payload.Teacher : '';
    if (teacherName && !teacherSet.has(teacherName)) {
      addIssue({
        code: 'DANGLING_TEACHER_REF',
        category: 'DANGLING_REFERENCE',
        severity: 'ERROR',
        constraintType: c.constraintType,
        entityType: 'teacher',
        entityName: teacherName,
        message: `Constraint "${c.constraintType}" references unknown teacher "${teacherName}".`,
      });
    }
    const studentName = typeof payload.Students === 'string' ? payload.Students : '';
    if (studentName && !studentByName.has(studentName)) {
      addIssue({
        code: 'DANGLING_STUDENT_REF',
        category: 'DANGLING_REFERENCE',
        severity: 'ERROR',
        constraintType: c.constraintType,
        entityType: 'student',
        entityName: studentName,
        message: `Constraint "${c.constraintType}" references unknown student set "${studentName}".`,
      });
    }
    const subjectName = typeof payload.Subject === 'string' ? payload.Subject : '';
    if (subjectName && !subjectSet.has(subjectName)) {
      addIssue({
        code: 'DANGLING_SUBJECT_REF',
        category: 'DANGLING_REFERENCE',
        severity: 'ERROR',
        constraintType: c.constraintType,
        entityType: 'subject',
        entityName: subjectName,
        message: `Constraint "${c.constraintType}" references unknown subject "${subjectName}".`,
      });
    }
    const tagName = typeof payload.Activity_Tag === 'string' ? payload.Activity_Tag : '';
    if (tagName && !tagSet.has(tagName)) {
      addIssue({
        code: 'DANGLING_TAG_REF',
        category: 'DANGLING_REFERENCE',
        severity: 'ERROR',
        constraintType: c.constraintType,
        entityType: 'activityTag',
        entityName: tagName,
        message: `Constraint "${c.constraintType}" references unknown activity tag "${tagName}".`,
      });
    }

    const referencedRooms = extractRoomNamesFromPayload(payload);
    for (const rName of referencedRooms) {
      if (!roomByName.has(rName)) {
        addIssue({
          code: 'DANGLING_ROOM_REF',
          category: 'DANGLING_REFERENCE',
          severity: 'ERROR',
          constraintType: c.constraintType,
          entityType: 'room',
          entityName: rName,
          message: `Constraint "${c.constraintType}" references unknown room "${rName}".`,
        });
      }
    }

    const activityIdsRaw = payload.Activity_Id;
    const activityIds = Array.isArray(activityIdsRaw)
      ? activityIdsRaw
      : activityIdsRaw !== undefined
        ? [activityIdsRaw]
        : [];
    for (const rawId of activityIds) {
      const aid = Number(rawId);
      if (Number.isFinite(aid) && aid > 0 && !activityIdSet.has(aid)) {
        addIssue({
          code: 'DANGLING_ACTIVITY_REF',
          category: 'DANGLING_REFERENCE',
          severity: 'ERROR',
          constraintType: c.constraintType,
          activityId: aid,
          message: `Constraint "${c.constraintType}" references unknown activity ID ${aid}.`,
        });
      }
    }

    // Track availability & space constraints
    const validSlots = slots.filter((s) => daySet.has(s.day) && hourSet.has(s.hour));
    if (c.constraintType === 'ConstraintBreakTimes') {
      for (const s of validSlots) breakSlots.add(s.key);
    } else if (c.constraintType === 'ConstraintTeacherNotAvailableTimes' && teacherName) {
      addSlots(teacherUnavailable, teacherName, validSlots);
    } else if (c.constraintType === 'ConstraintStudentsSetNotAvailableTimes' && studentName) {
      addSlots(studentUnavailable, studentName, validSlots);
      const stNode = studentByName.get(studentName);
      if (stNode) {
        for (const desc of getDescendants(stNode.id, childrenById)) {
          addSlots(studentUnavailable, desc.name, validSlots);
        }
      }
    } else if (c.constraintType === 'ConstraintRoomNotAvailableTimes' && referencedRooms[0]) {
      addSlots(roomUnavailable, referencedRooms[0], validSlots);
    } else if (
      (c.constraintType === 'ConstraintActivityPreferredRoom' ||
        c.constraintType === 'ConstraintActivityPreferredRooms') &&
      activityIds.length > 0 &&
      referencedRooms.length > 0
    ) {
      activityPreferredRooms.set(Number(activityIds[0]), { rooms: referencedRooms, hard });
    } else if (
      (c.constraintType === 'ConstraintSubjectPreferredRoom' ||
        c.constraintType === 'ConstraintSubjectPreferredRooms') &&
      subjectName &&
      referencedRooms.length > 0
    ) {
      subjectPreferredRooms.set(subjectName, { rooms: referencedRooms, hard });
    } else if (
      (c.constraintType === 'ConstraintActivityTagPreferredRoom' ||
        c.constraintType === 'ConstraintActivityTagPreferredRooms') &&
      tagName &&
      referencedRooms.length > 0
    ) {
      tagPreferredRooms.set(tagName, { rooms: referencedRooms, hard });
    } else if (
      (c.constraintType === 'ConstraintStudentsSetHomeRoom' ||
        c.constraintType === 'ConstraintStudentsSetHomeRooms') &&
      studentName &&
      referencedRooms.length > 0
    ) {
      studentHomeRooms.set(studentName, { rooms: referencedRooms, hard });
    } else if (
      (c.constraintType === 'ConstraintTeacherHomeRoom' ||
        c.constraintType === 'ConstraintTeacherHomeRooms') &&
      teacherName &&
      referencedRooms.length > 0
    ) {
      teacherHomeRooms.set(teacherName, { rooms: referencedRooms, hard });
    }
  }

  const effectiveGlobalSlots = Math.max(0, totalWeeklySlots - breakSlots.size);

  // 4. Activity validation + hour propagation (YEAR -> GROUP -> SUBGROUP)
  const teacherHours = new Map<string, { hours: number; activities: number; subjects: Set<string> }>();
  for (const t of snap.teachers) {
    teacherHours.set(t.name, { hours: 0, activities: 0, subjects: new Set() });
  }
  const studentAcc = new Map<
    string,
    { directHours: number; inheritedHours: number; activities: number; inheritedFrom: Set<string> }
  >();
  for (const st of snap.studentSets) {
    studentAcc.set(st.name, { directHours: 0, inheritedHours: 0, activities: 0, inheritedFrom: new Set() });
  }

  let totalTeachingHours = 0;

  for (const act of activeActivities) {
    const actId = getActivityId(act);
    totalTeachingHours += act.duration;

    if (snap.hours.length > 0 && act.duration > snap.hours.length) {
      addIssue({
        code: 'ACTIVITY_DURATION_EXCEEDS_DAY',
        category: 'ACTIVITY',
        severity: 'ERROR',
        activityId: actId,
        message: `Activity ${actId} (${act.subject}) duration ${act.duration}h exceeds ${snap.hours.length} hours per day.`,
      });
    }

    if (!subjectSet.has(act.subject)) {
      addIssue({
        code: 'DANGLING_ACTIVITY_SUBJECT',
        category: 'DANGLING_REFERENCE',
        severity: 'ERROR',
        activityId: actId,
        entityType: 'subject',
        entityName: act.subject,
        message: `Activity ${actId} references unknown subject "${act.subject}".`,
      });
    }

    const actTeachers = asStringArray(act.teachers);
    for (const tName of actTeachers) {
      if (!teacherSet.has(tName)) {
        addIssue({
          code: 'DANGLING_ACTIVITY_TEACHER',
          category: 'DANGLING_REFERENCE',
          severity: 'ERROR',
          activityId: actId,
          entityType: 'teacher',
          entityName: tName,
          message: `Activity ${actId} references unknown teacher "${tName}".`,
        });
      }
      const th = teacherHours.get(tName) ?? { hours: 0, activities: 0, subjects: new Set() };
      th.hours += act.duration;
      th.activities += 1;
      th.subjects.add(act.subject);
      teacherHours.set(tName, th);
    }

    const actTags = asStringArray(act.activityTags);
    for (const tag of actTags) {
      if (!tagSet.has(tag)) {
        addIssue({
          code: 'DANGLING_ACTIVITY_TAG',
          category: 'DANGLING_REFERENCE',
          severity: 'ERROR',
          activityId: actId,
          entityType: 'activityTag',
          entityName: tag,
          message: `Activity ${actId} references unknown tag "${tag}".`,
        });
      }
    }

    const actStudents = asStringArray(act.students);
    const countedDirectly = new Set<string>();
    const countedInherited = new Set<string>();

    for (const stName of actStudents) {
      const stNode = studentByName.get(stName);
      if (!stNode) {
        addIssue({
          code: 'DANGLING_ACTIVITY_STUDENT',
          category: 'DANGLING_REFERENCE',
          severity: 'ERROR',
          activityId: actId,
          entityType: 'student',
          entityName: stName,
          message: `Activity ${actId} references unknown student set "${stName}".`,
        });
        continue;
      }

      if (!countedDirectly.has(stName)) {
        countedDirectly.add(stName);
        const direct = studentAcc.get(stName)!;
        direct.directHours += act.duration;
        direct.activities += 1;
      }

      for (const desc of getDescendants(stNode.id, childrenById)) {
        if (countedDirectly.has(desc.name) || countedInherited.has(desc.name)) continue;
        countedInherited.add(desc.name);
        const childStat = studentAcc.get(desc.name)!;
        childStat.inheritedHours += act.duration;
        childStat.activities += 1;
        childStat.inheritedFrom.add(stName);
      }
    }

    // Cohort size vs eligible room capacity check
    const cohortSize =
      typeof act.numberOfStudents === 'number' && act.numberOfStudents > 0
        ? act.numberOfStudents
        : actStudents.reduce((sum, name) => sum + (studentByName.get(name)?.numberOfStudents ?? 0), 0);

    if (cohortSize > 0 && realRooms.length > 0) {
      let eligibleSpec: { rooms: string[]; hard: boolean } | null =
        activityPreferredRooms.get(actId) ?? null;
      if (!eligibleSpec) {
        for (const tag of actTags) {
          if (tagPreferredRooms.has(tag)) {
            eligibleSpec = tagPreferredRooms.get(tag)!;
            break;
          }
        }
      }
      if (!eligibleSpec && subjectPreferredRooms.has(act.subject)) {
        eligibleSpec = subjectPreferredRooms.get(act.subject)!;
      }
      if (!eligibleSpec) {
        for (const stName of actStudents) {
          if (studentHomeRooms.has(stName)) {
            eligibleSpec = studentHomeRooms.get(stName)!;
            break;
          }
        }
      }
      if (!eligibleSpec) {
        for (const tName of actTeachers) {
          if (teacherHomeRooms.has(tName)) {
            eligibleSpec = teacherHomeRooms.get(tName)!;
            break;
          }
        }
      }

      const candidateRoomNames = eligibleSpec
        ? eligibleSpec.rooms.filter((rName) => roomByName.has(rName))
        : realRooms.map((r) => r.name);

      if (candidateRoomNames.length > 0) {
        const maxCapacity = Math.max(
          ...candidateRoomNames.map((rName) =>
            getEffectiveRoomCapacity(roomByName.get(rName)!, realRoomCapByName)
          )
        );
        if (cohortSize > maxCapacity) {
          addIssue({
            code: 'ROOM_CAPACITY_EXCEEDED',
            category: 'ROOM_CAPACITY',
            severity: !eligibleSpec || eligibleSpec.hard ? 'ERROR' : 'WARNING',
            activityId: actId,
            entityType: 'activity',
            entityName: act.subject,
            message: `Activity ${actId} (${act.subject}) has cohort size ${cohortSize} exceeding max eligible room capacity (${maxCapacity}).`,
            details: { cohortSize, maxCapacity, eligibleRooms: candidateRoomNames },
          });
        }
      }
    }
  }

  // 5. Teacher diagnostics & qualification audit
  const qualificationAudit: Array<{ teacher: string; unqualifiedSubject: string }> = [];
  const teacherStats: TeacherDiagnosticStat[] = snap.teachers.map((t) => {
    const stat = teacherHours.get(t.name) ?? { hours: 0, activities: 0, subjects: new Set<string>() };
    const unavailable = new Set<string>([...breakSlots, ...(teacherUnavailable.get(t.name) ?? [])]);
    const effectiveAvailableSlots = Math.max(0, totalWeeklySlots - unavailable.size);

    const qualSet = new Set<string>(asStringArray(t.qualifiedSubjects));
    if (qualSet.size > 0) {
      for (const subj of stat.subjects) {
        if (!qualSet.has(subj)) {
          qualificationAudit.push({ teacher: t.name, unqualifiedSubject: subj });
          addIssue({
            code: 'TEACHER_UNQUALIFIED_SUBJECT',
            category: 'QUALIFICATION',
            severity: 'WARNING',
            entityType: 'teacher',
            entityName: t.name,
            message: `Teacher "${t.name}" is assigned "${subj}" outside qualifiedSubjects.`,
          });
        }
      }
    }

    if (totalWeeklySlots > 0 && stat.hours > effectiveAvailableSlots) {
      addIssue({
        code: 'TEACHER_OVERBOOKED',
        category: 'TEACHER_OVERLOAD',
        severity: 'ERROR',
        entityType: 'teacher',
        entityName: t.name,
        message: `Teacher "${t.name}" assigned ${stat.hours}h > ${effectiveAvailableSlots} effective available slots.`,
        details: { assignedHours: stat.hours, effectiveAvailableSlots, totalWeeklySlots },
      });
    }
    if (t.targetNumberOfHours > 0 && stat.hours > t.targetNumberOfHours) {
      addIssue({
        code: 'TEACHER_OVER_TARGET',
        category: 'TEACHER_OVERLOAD',
        severity: 'WARNING',
        entityType: 'teacher',
        entityName: t.name,
        message: `Teacher "${t.name}" assigned ${stat.hours}h above target ${t.targetNumberOfHours}h.`,
      });
    }

    return {
      name: t.name,
      assignedHours: stat.hours,
      targetNumberOfHours: t.targetNumberOfHours,
      deltaFromTarget: t.targetNumberOfHours > 0 ? stat.hours - t.targetNumberOfHours : null,
      activitiesCount: stat.activities,
      unavailableSlots: Math.max(0, unavailable.size - breakSlots.size),
      effectiveAvailableSlots,
    };
  });

  // 6. Student hierarchy diagnostics
  const studentStats: StudentDiagnosticStat[] = snap.studentSets.map((st) => {
    const acc = studentAcc.get(st.name) ?? {
      directHours: 0,
      inheritedHours: 0,
      activities: 0,
      inheritedFrom: new Set<string>(),
    };
    const assignedHours = acc.directHours + acc.inheritedHours;
    const unavailable = new Set<string>([...breakSlots, ...(studentUnavailable.get(st.name) ?? [])]);
    const effectiveAvailableSlots = Math.max(0, totalWeeklySlots - unavailable.size);
    const inheritedFrom = Array.from(acc.inheritedFrom).sort((a, b) => a.localeCompare(b));

    if (totalWeeklySlots > 0 && assignedHours > effectiveAvailableSlots) {
      const inheritedNote =
        acc.inheritedHours > 0 ? ` (${acc.directHours}h direct + ${acc.inheritedHours}h inherited from ${inheritedFrom.join(', ')})` : '';
      addIssue({
        code: 'STUDENT_OVERBOOKED',
        category: 'STUDENT_OVERLOAD',
        severity: 'ERROR',
        entityType: 'student',
        entityName: st.name,
        message: `Student set "${st.name}" assigned ${assignedHours}h${inheritedNote} > ${effectiveAvailableSlots} effective available slots.`,
        details: {
          level: st.level,
          directHours: acc.directHours,
          inheritedHours: acc.inheritedHours,
          assignedHours,
          effectiveAvailableSlots,
          inheritedFrom,
        },
      });
    } else if (effectiveAvailableSlots > 0 && assignedHours === effectiveAvailableSlots) {
      addIssue({
        code: 'STUDENT_FULL_CAPACITY',
        category: 'STUDENT_OVERLOAD',
        severity: 'WARNING',
        entityType: 'student',
        entityName: st.name,
        message: `Student set "${st.name}" uses 100% of effective available slots (${assignedHours}/${effectiveAvailableSlots}h).`,
      });
    }

    return {
      name: st.name,
      level: st.level,
      numberOfStudents: st.numberOfStudents,
      directHours: acc.directHours,
      inheritedHours: acc.inheritedHours,
      assignedHours,
      activitiesCount: acc.activities,
      unavailableSlots: Math.max(0, unavailable.size - breakSlots.size),
      effectiveAvailableSlots,
      inheritedFrom,
    };
  });

  // 7. Room-pool saturation
  let totalRoomSlotCapacity = 0;
  for (const room of realRooms) {
    const unavailable = new Set<string>([...breakSlots, ...(roomUnavailable.get(room.name) ?? [])]);
    const available = Math.max(0, totalWeeklySlots - unavailable.size);
    totalRoomSlotCapacity += available;
    if (totalWeeklySlots > 0 && available === 0) {
      addIssue({
        code: 'ROOM_FULLY_BLOCKED',
        category: 'ROOM_SATURATION',
        severity: 'WARNING',
        entityType: 'room',
        entityName: room.name,
        message: `Room "${room.name}" has zero available slots after breaks and unavailability rules.`,
      });
    }
  }

  const roomPoolUtilizationPercent =
    totalRoomSlotCapacity > 0
      ? Number(((totalTeachingHours / totalRoomSlotCapacity) * 100).toFixed(1))
      : 0;

  if (totalRoomSlotCapacity > 0 && totalTeachingHours > totalRoomSlotCapacity) {
    addIssue({
      code: 'ROOM_POOL_SATURATED',
      category: 'ROOM_SATURATION',
      severity: 'ERROR',
      message: `Total active teaching hours (${totalTeachingHours}h) exceed total available room-slot capacity (${totalRoomSlotCapacity}).`,
      details: { totalTeachingHours, totalRoomSlotCapacity, roomPoolUtilizationPercent },
    });
  } else if (totalRoomSlotCapacity > 0 && roomPoolUtilizationPercent >= 90) {
    addIssue({
      code: 'ROOM_POOL_NEAR_SATURATION',
      category: 'ROOM_SATURATION',
      severity: 'WARNING',
      message: `Room pool is ${roomPoolUtilizationPercent}% saturated (${totalTeachingHours}/${totalRoomSlotCapacity} room-slots).`,
      details: { totalTeachingHours, totalRoomSlotCapacity, roomPoolUtilizationPercent },
    });
  }

  const computedInMs = Number((Number(process.hrtime.bigint() - startedAt) / 1_000_000).toFixed(2));
  const feasibilityWarnings = [...errors, ...warnings].map((issue) => issue.message);

  return {
    projectId: snap.project.id,
    slug: snap.project.slug,
    name: snap.project.name,
    computedInMs,
    ready: errors.length === 0,
    weeklySlotCapacity: totalWeeklySlots,
    summary: {
      errorCount: errors.length,
      warningCount: warnings.length,
      totalWeeklySlots,
      breakSlots: breakSlots.size,
      effectiveGlobalSlots,
      totalTeachingHours,
      totalRoomSlotCapacity,
      roomPoolUtilizationPercent,
    },
    errors,
    warnings,
    students: studentStats,
    teachers: teacherStats,
    qualificationAudit,
    feasibilityWarnings,
  };
}
