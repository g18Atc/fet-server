import type { ScheduledSlot } from '../xml/fetParser';

export function promotionProblem(result: any): string | null {
  if (!result || !Array.isArray(result.schedule) ||
      !Number.isSafeInteger(result.totalActivities) || result.totalActivities < 1) {
    return 'Placement completeness is unavailable. Generate a new timetable.';
  }
  const slots: ScheduledSlot[] = result.schedule;
  const ids = new Set<number>();
  for (const slot of slots) {
    if (!Number.isSafeInteger(slot.activityId) || ids.has(slot.activityId) ||
        typeof slot.day !== 'string' || !slot.day.trim() ||
        typeof slot.hour !== 'string' || !slot.hour.trim()) {
      return 'The timetable contains invalid or duplicate placements.';
    }
    ids.add(slot.activityId);
  }
  if (ids.size !== result.totalActivities || result.unplacedActivityIds?.length ||
      result.partialSchedule) return 'The timetable is incomplete. Resolve unplaced activities first.';
  const report = result.softConflicts;
  if (!Array.isArray(report?.violations) || !report.raw) {
    return 'Hard-conflict validation is unavailable. Generate a new timetable.';
  }
  if (report.violations.some((v: any) => v.severity !== 'soft')) {
    return 'The timetable has hard or unclassified conflicts. Review conflicts before promotion.';
  }
  return null;
}
