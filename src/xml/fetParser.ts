import { XMLParser } from 'fast-xml-parser';
import type { ImportedFetDocument } from './fetImporter';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  trimValues: true,
  // Ensure single-activity timetables still parse as an array
  isArray: (tagName) => tagName === 'Activity',
});

export interface ScheduledSlot {
  activityId: number;
  day: string;
  hour: string;
  room: string | null;
  teachers?: string[];
  subject?: string;
  students?: string[];
  activityTags?: string[];
  duration?: number;
  building?: string | null;
  realRooms?: string[];
}

export interface SoftConflictsReport {
  totalWeight: number | null;
  totalConflicts: number | null;
  brokenConstraintCount: number | null;
  violations: { text: string; severity: 'hard' | 'soft' | 'unknown'; weight: number | null; activityIds: number[] }[];
  raw: string;
  lines: string[];
}

export interface EnrichedTimetableResult {
  schedule: ScheduledSlot[];
  views: {
    byTeacher: Record<string, ScheduledSlot[]>;
    byStudentSet: Record<string, ScheduledSlot[]>;
    byRoom: Record<string, ScheduledSlot[]>;
    byDay: Record<string, ScheduledSlot[]>;
  };
  softConflicts: SoftConflictsReport;
  summary: {
    totalActivitiesScheduled: number;
    totalTeachers: number;
    totalStudentSets: number;
    totalRoomsUsed: number;
    softConflictWeight: number | null;
  };
}

export function parseActivitiesXml(xmlContent: string): ScheduledSlot[] {
  const parsed = parser.parse(xmlContent);
  const rawActivities = parsed?.Activities_Timetable?.Activity || [];

  return rawActivities.map((item: any) => {
    const roomValue = item.Room !== undefined && item.Room !== null ? String(item.Room).trim() : '';
    const rawRealRooms = item.Real_Room;
    const realRooms = (Array.isArray(rawRealRooms) ? rawRealRooms : [rawRealRooms])
      .filter((room) => room !== undefined && room !== null)
      .map((room) => String(room).trim())
      .filter((room) => room.length > 0);
    return {
      activityId: Number(item.Id),
      day: String(item.Day ?? ''),
      hour: String(item.Hour ?? ''),
      room: roomValue.length > 0 ? roomValue : null,
      ...(realRooms.length > 0 ? { realRooms } : {}),
    };
  });
}

export function parseSoftConflictsTxt(txtContent: string, complete = false): SoftConflictsReport {
  const lines = txtContent.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let totalWeight: number | null = null;
  let totalConflicts: number | null = null;
  let brokenConstraintCount: number | null = null;
  const violations: SoftConflictsReport['violations'] = [];
  for (const line of lines) {
    const numeric = '([0-9][0-9,]*(?:\\.[0-9]+)?)';
    const soft = line.match(new RegExp('^Total\\s+soft\\s+conflicts\\s*[:=]\\s*' + numeric, 'i'));
    const total = line.match(new RegExp('^Total\\s+conflicts\\s*[:=]\\s*' + numeric, 'i'));
    const count = line.match(/^Number\s+of\s+broken\s+constraints\s*[:=]\s*(\d+)/i);
    const number = (value: string) => Number(value.replace(/,/g, ''));
    if (soft) { totalWeight = number(soft[1]); continue; }
    if (total) { totalConflicts = number(total[1]); continue; }
    if (count) { brokenConstraintCount = Number(count[1]); continue; }
    if (!/\b(?:is|are) broken\b|\bnot allocated\b|\bunallocated\b|\bincreases? (?:the )?total conflicts\b/i.test(line)) continue;
    const weightMatch = line.match(/(?:increases? (?:the )?total conflicts by|weight(?: percentage)?\s*[:=])\s*([0-9.]+)/i);
    const percent = line.match(/([0-9]+(?:\.[0-9]+)?)\s*%/);
    const hard = /not allocated|unallocated|compulsory|\bhard\b/i.test(line) || Number(percent?.[1]) === 100;
    const severity = hard ? 'hard' : percent || /\bsoft\b/i.test(line) ? 'soft' : 'unknown';
    const activityIds = [...line.matchAll(/activity(?:\s+id)?\s*[:=#]?\s*(\d+)/gi)].map(m => Number(m[1]));
    violations.push({ text: line, severity, weight: weightMatch ? Number(weightMatch[1]) : null, activityIds });
  }
  // FET's total includes compulsory penalties. Only infer a soft total when
  // every reported violation is explicitly classified as soft.
  if (totalWeight === null && totalConflicts !== null && brokenConstraintCount !== null &&
      violations.length === brokenConstraintCount && violations.every(v => v.severity === 'soft')) {
    totalWeight = totalConflicts;
  }
  if (totalWeight === null && complete && totalConflicts !== null &&
      !violations.some(v => v.severity === 'hard')) totalWeight = totalConflicts;
  if (violations.some(v => v.severity === 'hard')) totalWeight = null;
  return { totalWeight, totalConflicts, brokenConstraintCount, violations, raw: txtContent, lines };
}

export function buildEnrichedTimetable(
  rawSlots: ScheduledSlot[],
  importedInput?: ImportedFetDocument | null,
  softConflictsTxt?: string | null
): EnrichedTimetableResult {
  const activityMap = new Map(importedInput?.activities.map((a) => [a.id, a]) ?? []);
  const roomBuildingMap = new Map(
    importedInput?.rooms.map((r) => [r.name, r.building ?? null]) ?? []
  );
  const dayOrder = new Map(importedInput?.days.map((d, idx) => [d.name, idx]) ?? []);
  const hourOrder = new Map(importedInput?.hours.map((h, idx) => [h.name, idx]) ?? []);

  const compareSlots = (a: ScheduledSlot, b: ScheduledSlot) => {
    const dayDiff = (dayOrder.get(a.day) ?? 9999) - (dayOrder.get(b.day) ?? 9999);
    if (dayDiff !== 0) return dayDiff;
    const hourDiff = (hourOrder.get(a.hour) ?? 9999) - (hourOrder.get(b.hour) ?? 9999);
    if (hourDiff !== 0) return hourDiff;
    return a.activityId - b.activityId;
  };

  const schedule: ScheduledSlot[] = rawSlots.map((slot) => {
    const meta = activityMap.get(slot.activityId);
    const building = slot.room ? roomBuildingMap.get(slot.room) ?? null : null;
    if (!meta) {
      return { ...slot, building };
    }
    return {
      ...slot,
      teachers: meta.teachers,
      subject: meta.subject,
      students: meta.students,
      activityTags: meta.activityTags,
      duration: meta.duration,
      building,
    };
  });

  schedule.sort(compareSlots);

  const byTeacher: Record<string, ScheduledSlot[]> = {};
  const byStudentSet: Record<string, ScheduledSlot[]> = {};
  const byRoom: Record<string, ScheduledSlot[]> = {};
  const byDay: Record<string, ScheduledSlot[]> = {};

  for (const slot of schedule) {
    for (const teacher of slot.teachers ?? []) {
      (byTeacher[teacher] ??= []).push(slot);
    }
    for (const studentSet of slot.students ?? []) {
      (byStudentSet[studentSet] ??= []).push(slot);
    }
    const roomKeys = new Set([
      ...(slot.room ? [slot.room] : ['UNASSIGNED']),
      ...(slot.realRooms ?? []),
    ]);
    for (const roomKey of roomKeys) {
      (byRoom[roomKey] ??= []).push(slot);
    }
    (byDay[slot.day] ??= []).push(slot);
  }

  const placed = new Set(rawSlots.filter(s => s.day && s.hour &&
    dayOrder.has(s.day) && hourOrder.has(s.hour)).map(s => s.activityId));
  const complete = !!importedInput && importedInput.activities
    .filter(a => a.active !== false).every(a => placed.has(a.id));
  const softConflicts = softConflictsTxt
    ? parseSoftConflictsTxt(softConflictsTxt, complete)
    : parseSoftConflictsTxt('');

  const assignedRoomsCount = Object.keys(byRoom).filter((r) => r !== 'UNASSIGNED').length;

  return {
    schedule,
    views: {
      byTeacher,
      byStudentSet,
      byRoom,
      byDay,
    },
    softConflicts,
    summary: {
      totalActivitiesScheduled: schedule.length,
      totalTeachers: Object.keys(byTeacher).length,
      totalStudentSets: Object.keys(byStudentSet).length,
      totalRoomsUsed: assignedRoomsCount,
      softConflictWeight: softConflicts.totalWeight,
    },
  };
}
