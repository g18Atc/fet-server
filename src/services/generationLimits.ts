export const GENERATION_LIMITS = {
  minVariants: 1, maxVariants: 10, minTimeLimitSeconds: 5, maxTimeLimitSeconds: 600,
} as const;

export function candidateValidation(result: any) {
  const totalActivities = Number.isSafeInteger(result?.totalActivities) ? result.totalActivities : undefined;
  const slots = Array.isArray(result?.schedule) ? result.schedule : [];
  const ids = new Set(slots.filter((s: any) => s && typeof s.day === 'string' && s.day.trim() &&
    typeof s.hour === 'string' && s.hour.trim()).map((s: any) => s.activityId));
  const report = result?.softConflicts;
  const hardConflictCount = Array.isArray(report?.violations) && report.raw
    ? report.violations.filter((v: any) => v.severity !== 'soft').length : undefined;
  return { totalActivities, hardConflictCount, placedActivities: ids.size };
}
