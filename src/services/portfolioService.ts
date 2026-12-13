export interface AnalyticsAllocation {
  day: string;
  hour: string;
  room: string | null;
  teachers: string[];
  students: string[];
  duration: number;
}

export function computeRoomOccupancy(
  allocs: Array<{ day: string; hour: string; room: string | null }>,
  days: string[],
  hours: string[],
  roomCount: number
) {
  const matrix: Record<string, Record<string, string[]>> = {};
  const usedSlots = new Set<string>();
  for (const d of days) {
    matrix[d] = {};
    for (const h of hours) matrix[d][h] = [];
  }
  for (const a of allocs) {
    if (!a.room) continue;
    if (!matrix[a.day]?.[a.hour]) continue;
    matrix[a.day][a.hour].push(a.room);
    usedSlots.add(`${a.day}|${a.hour}|${a.room}`);
  }
  const totalSlots = days.length * hours.length * Math.max(roomCount, 1);
  const usedCount = usedSlots.size;
  const unusedSlots = Math.max(totalSlots - usedCount, 0);
  const utilizationPercent = totalSlots > 0 ? (usedCount / totalSlots) * 100 : 0;
  return { matrix, totalSlots, usedCount, unusedSlots, utilizationPercent };
}

export function computeTeacherWorkload(
  allocs: Array<{ teachers: string[]; duration: number }>,
  teachers: string[]
) {
  const perTeacher: Record<string, number> = {};
  for (const t of teachers) perTeacher[t] = 0;
  for (const a of allocs) {
    for (const t of a.teachers) {
      perTeacher[t] = (perTeacher[t] ?? 0) + a.duration;
    }
  }
  const hw = Object.values(perTeacher);
  const teacherCount = hw.length;
  const meanWorkload = teacherCount > 0 ? hw.reduce((a, b) => a + b, 0) / teacherCount : 0;
  const varianceWorkload =
    teacherCount > 0 ? hw.reduce((a, b) => a + (b - meanWorkload) ** 2, 0) / teacherCount : 0;
  const stdDevWorkload = Math.sqrt(varianceWorkload);
  const cv = meanWorkload > 0 ? stdDevWorkload / meanWorkload : 0;
  const equityScore = meanWorkload > 0 ? 1 / (1 + cv) : 1;
  return { perTeacher, teacherCount, meanWorkload, varianceWorkload, stdDevWorkload, cv, equityScore };
}

export function computeStudentGaps(
  allocs: Array<{ day: string; hour: string; students: string[]; duration: number }>,
  studentSets: string[],
  days: string[],
  hourIndex: Record<string, number>
) {
  const gapHistogram: Record<number, number> = {};
  let totalGaps = 0;
  let gapSum = 0;
  for (const setName of studentSets) {
    const setAllocs = allocs.filter((a) => a.students.includes(setName));
    for (const d of days) {
      const dayAllocs = setAllocs
        .filter((a) => a.day === d)
        .sort((x, y) => (hourIndex[x.hour] ?? 0) - (hourIndex[y.hour] ?? 0));
      for (let i = 1; i < dayAllocs.length; i++) {
        const prev = hourIndex[dayAllocs[i - 1].hour] ?? 0;
        const curr = hourIndex[dayAllocs[i].hour] ?? 0;
        const gap = curr - prev - dayAllocs[i - 1].duration;
        if (gap > 0) {
          gapHistogram[gap] = (gapHistogram[gap] ?? 0) + 1;
          totalGaps++;
          gapSum += gap;
        }
      }
    }
  }
  const averageGap = totalGaps > 0 ? gapSum / totalGaps : 0;
  return { gapHistogram, totalGaps, averageGap };
}

export function computeTimetableQualityIndex(
  utilizationPercent: number,
  equityScore: number,
  totalGaps: number,
  averageGap: number
): number {
  const placementComponent = 0.3 * 100;
  const utilizationComponent = 0.2 * Math.min(utilizationPercent / 100, 1) * 100;
  const equityComponent = 0.25 * equityScore * 100;
  const gapComponent = 0.25 * (totalGaps === 0 ? 100 : Math.max(0, 100 - averageGap * 10));
  const tqi = placementComponent + utilizationComponent + equityComponent + gapComponent;
  return Math.max(0, Math.min(100, Math.round(tqi)));
}

export interface VariantCompareInput {
  jobId: string;
  softConflictWeight: number | null;
  isLocked: boolean;
  createdAt: string | Date;
  allocations: AnalyticsAllocation[];
}

export interface VariantCompareScore {
  jobId: string;
  rank: number;
  qualityIndex: number;
  softConflictWeight: number | null;
  scheduledActivities: number;
  roomUtilizationPercent: number;
  teacherEquityScore: number;
  studentTotalGaps: number;
  isLocked: boolean;
  createdAt: string | Date;
}

export function compareProjectVariants(params: {
  variants: VariantCompareInput[];
  days: string[];
  hours: string[];
  roomCount: number;
  teachers: string[];
  studentSets: string[];
}): { recommendedJobId: string | null; count: number; variants: VariantCompareScore[] } {
  const hourIndex: Record<string, number> = {};
  params.hours.forEach((h, i) => {
    hourIndex[h] = i;
  });

  const scored = params.variants.map((v) => {
    const occupancy = computeRoomOccupancy(v.allocations, params.days, params.hours, params.roomCount);
    const workload = computeTeacherWorkload(v.allocations, params.teachers);
    const gaps = computeStudentGaps(v.allocations, params.studentSets, params.days, hourIndex);
    const qualityIndex = computeTimetableQualityIndex(
      occupancy.utilizationPercent,
      workload.equityScore,
      gaps.totalGaps,
      gaps.averageGap
    );

    return {
      jobId: v.jobId,
      rank: 0,
      qualityIndex,
      softConflictWeight: v.softConflictWeight,
      scheduledActivities: v.allocations.length,
      roomUtilizationPercent: Math.round(occupancy.utilizationPercent * 100) / 100,
      teacherEquityScore: Math.round(workload.equityScore * 100) / 100,
      studentTotalGaps: gaps.totalGaps,
      isLocked: v.isLocked,
      createdAt: v.createdAt,
    };
  });

  scored.sort((a, b) => {
    if (b.qualityIndex !== a.qualityIndex) return b.qualityIndex - a.qualityIndex;
    const swA = a.softConflictWeight ?? 0;
    const swB = b.softConflictWeight ?? 0;
    if (swA !== swB) return swA - swB;
    return a.studentTotalGaps - b.studentTotalGaps || a.jobId.localeCompare(b.jobId);
  });

  const ranked = scored.map((item, idx) => ({ ...item, rank: idx + 1 }));
  return {
    recommendedJobId: ranked[0]?.jobId ?? null,
    count: ranked.length,
    variants: ranked,
  };
}
