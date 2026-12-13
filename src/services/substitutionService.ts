export interface SubstitutionAllocation {
  id: string;
  fetActivityId: number;
  dayName: string;
  hourName: string;
  subjectName: string;
  teachers: string[];
  students: string[];
  activityTags: string[];
  roomName: string | null;
  realRooms: string[];
  buildingName: string;
  duration: number;
  numberOfStudents: number;
}

export interface SubstitutionTeacher {
  name: string;
  qualifiedSubjects: string[];
  targetNumberOfHours: number;
}

export interface SubstitutionRoom {
  name: string;
  buildingName: string;
  capacity: number;
  isVirtual: boolean;
}

export interface TeacherSubstituteCandidate {
  teacher: string;
  score: number;
  qualifiedForSubject: boolean;
  weeklyHours: number;
  dayHours: number;
  reasons: string[];
}

export interface RoomSubstituteCandidate {
  room: string;
  buildingName: string;
  capacity: number;
  fitsCohort: boolean;
  score: number;
  reasons: string[];
}

export interface ImpactedAllocationRecommendation {
  allocationId: string;
  fetActivityId: number;
  day: string;
  hour: string;
  subject: string;
  students: string[];
  currentTeachers: string[];
  currentRoom: string | null;
  requiredCapacity: number;
  needsTeacherReplacement: boolean;
  needsRoomReplacement: boolean;
  teacherCandidates: TeacherSubstituteCandidate[];
  roomCandidates: RoomSubstituteCandidate[];
}

export interface SubstitutionRecommendInput {
  allocations: SubstitutionAllocation[];
  teachers: SubstitutionTeacher[];
  rooms: SubstitutionRoom[];
  day: string;
  hour?: string;
  absentTeacher?: string;
  unavailableRoom?: string;
  limit?: number;
}

function getSlotRooms(a: SubstitutionAllocation): string[] {
  const names = new Set<string>();
  if (a.roomName) names.add(a.roomName);
  for (const real of a.realRooms) {
    if (real) names.add(real);
  }
  return Array.from(names);
}

function buildOccupancyMaps(allocations: SubstitutionAllocation[]) {
  const busyTeachersBySlot = new Map<string, Set<string>>();
  const busyRoomsBySlot = new Map<string, Set<string>>();
  const teacherWeeklyHours = new Map<string, number>();
  const teacherDayHours = new Map<string, Map<string, number>>();

  for (const alloc of allocations) {
    const slotKey = `${alloc.dayName}|${alloc.hourName}`;
    const duration = Math.max(1, alloc.duration);

    let slotTeachers = busyTeachersBySlot.get(slotKey);
    if (!slotTeachers) {
      slotTeachers = new Set<string>();
      busyTeachersBySlot.set(slotKey, slotTeachers);
    }
    for (const teacher of alloc.teachers) {
      slotTeachers.add(teacher);
      teacherWeeklyHours.set(teacher, (teacherWeeklyHours.get(teacher) ?? 0) + duration);
      let dayMap = teacherDayHours.get(teacher);
      if (!dayMap) {
        dayMap = new Map<string, number>();
        teacherDayHours.set(teacher, dayMap);
      }
      dayMap.set(alloc.dayName, (dayMap.get(alloc.dayName) ?? 0) + duration);
    }

    let slotRooms = busyRoomsBySlot.get(slotKey);
    if (!slotRooms) {
      slotRooms = new Set<string>();
      busyRoomsBySlot.set(slotKey, slotRooms);
    }
    for (const r of getSlotRooms(alloc)) {
      slotRooms.add(r);
    }
  }

  return { busyTeachersBySlot, busyRoomsBySlot, teacherWeeklyHours, teacherDayHours };
}

interface TeacherRankContext {
  alloc: SubstitutionAllocation;
  teachers: SubstitutionTeacher[];
  busyTeachers: Set<string>;
  absentTeacher: string | undefined;
  weeklyHoursMap: Map<string, number>;
  dayHoursMap: Map<string, Map<string, number>>;
  limit: number;
}

function rankTeacherCandidates(ctx: TeacherRankContext): TeacherSubstituteCandidate[] {
  const { alloc, teachers, busyTeachers, absentTeacher, weeklyHoursMap, dayHoursMap, limit } = ctx;
  const candidates: TeacherSubstituteCandidate[] = [];

  for (const t of teachers) {
    if (absentTeacher && t.name === absentTeacher) continue;
    if (busyTeachers.has(t.name)) continue;

    const qualified = t.qualifiedSubjects.includes(alloc.subjectName);
    const weeklyHours = weeklyHoursMap.get(t.name) ?? 0;
    const dayHours = dayHoursMap.get(t.name)?.get(alloc.dayName) ?? 0;
    const score =
      (qualified ? 100 : 10) + Math.max(0, 40 - weeklyHours) + Math.max(0, 8 - dayHours) * 3;

    const reasons: string[] = [
      qualified ? `Qualified in ${alloc.subjectName}` : 'Cross-cover (unlisted qualification)',
      `${weeklyHours}h weekly load`,
      `Free on ${alloc.dayName} ${alloc.hourName}`,
    ];

    candidates.push({
      teacher: t.name,
      score: Number(score.toFixed(2)),
      qualifiedForSubject: qualified,
      weeklyHours,
      dayHours,
      reasons,
    });
  }

  return candidates
    .sort((a, b) => b.score - a.score || a.weeklyHours - b.weeklyHours || a.teacher.localeCompare(b.teacher))
    .slice(0, limit);
}

function rankRoomCandidates(
  alloc: SubstitutionAllocation,
  rooms: SubstitutionRoom[],
  busyRooms: Set<string>,
  unavailableRoom: string | undefined,
  limit: number
): RoomSubstituteCandidate[] {
  const candidates: RoomSubstituteCandidate[] = [];
  const required = Math.max(0, alloc.numberOfStudents);

  for (const r of rooms) {
    if (r.isVirtual) continue;
    if (unavailableRoom && r.name === unavailableRoom) continue;
    if (busyRooms.has(r.name)) continue;

    const fits = r.capacity >= required;
    const waste = Math.max(0, r.capacity - required);
    const sameBuilding = Boolean(alloc.buildingName && r.buildingName === alloc.buildingName);
    const fitScore = fits ? Math.max(10, 60 - waste * 0.25) : Math.max(-50, (r.capacity - required) * 5);
    const score = fitScore + (sameBuilding ? 15 : 0);

    const reasons: string[] = [
      fits ? `Capacity ${r.capacity} fits cohort (${required})` : `Under-capacity (${r.capacity} < ${required})`,
      `Free on ${alloc.dayName} ${alloc.hourName}`,
    ];
    if (sameBuilding) reasons.push(`Same building (${r.buildingName})`);

    candidates.push({
      room: r.name,
      buildingName: r.buildingName,
      capacity: r.capacity,
      fitsCohort: fits,
      score: Number(score.toFixed(2)),
      reasons,
    });
  }

  return candidates
    .sort((a, b) => b.score - a.score || a.capacity - b.capacity || a.room.localeCompare(b.room))
    .slice(0, limit);
}

export function recommendSubstitutions(input: SubstitutionRecommendInput): {
  impactedCount: number;
  recommendations: ImpactedAllocationRecommendation[];
} {
  const limit = Math.max(1, Math.min(20, input.limit ?? 5));
  const { busyTeachersBySlot, busyRoomsBySlot, teacherWeeklyHours, teacherDayHours } =
    buildOccupancyMaps(input.allocations);

  const impacted = input.allocations.filter((alloc) => {
    if (alloc.dayName !== input.day) return false;
    if (input.hour && alloc.hourName !== input.hour) return false;
    const hitTeacher = Boolean(input.absentTeacher && alloc.teachers.includes(input.absentTeacher));
    const hitRoom = Boolean(input.unavailableRoom && getSlotRooms(alloc).includes(input.unavailableRoom));
    return hitTeacher || hitRoom;
  });

  const recommendations: ImpactedAllocationRecommendation[] = impacted.map((alloc) => {
    const slotKey = `${alloc.dayName}|${alloc.hourName}`;
    const needsTeacherReplacement = Boolean(
      input.absentTeacher && alloc.teachers.includes(input.absentTeacher)
    );
    const needsRoomReplacement = Boolean(
      input.unavailableRoom && getSlotRooms(alloc).includes(input.unavailableRoom)
    );

    const busyTeachers = busyTeachersBySlot.get(slotKey) ?? new Set<string>();
    const busyRooms = busyRoomsBySlot.get(slotKey) ?? new Set<string>();

    return {
      allocationId: alloc.id,
      fetActivityId: alloc.fetActivityId,
      day: alloc.dayName,
      hour: alloc.hourName,
      subject: alloc.subjectName,
      students: alloc.students,
      currentTeachers: alloc.teachers,
      currentRoom: alloc.roomName,
      requiredCapacity: alloc.numberOfStudents,
      needsTeacherReplacement,
      needsRoomReplacement,
      teacherCandidates: needsTeacherReplacement
        ? rankTeacherCandidates({
            alloc,
            teachers: input.teachers,
            busyTeachers,
            absentTeacher: input.absentTeacher,
            weeklyHoursMap: teacherWeeklyHours,
            dayHoursMap: teacherDayHours,
            limit,
          })
        : [],
      roomCandidates: needsRoomReplacement
        ? rankRoomCandidates(alloc, input.rooms, busyRooms, input.unavailableRoom, limit)
        : [],
    };
  });

  return { impactedCount: recommendations.length, recommendations };
}
