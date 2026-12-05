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
  totalWeight: number;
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
    softConflictWeight: number;
  };
}

export function parseActivitiesXml(xmlContent: string): ScheduledSlot[] {
  const parsed = parser.parse(xmlContent);
  const rawActivities = parsed?.Activities_Timetable?.Activity || [];

  return rawActivities.map((item: any) => {
    const roomValue = item.Room !== undefined && item.Room !== null ? String(item.Room).trim() : '';
    const rawRealRooms = Array.isArray(item.Real_Room)
      ? item.Real_Room
      : [item.Real_Room];
    const realRooms = rawRealRooms
      .filter((room: unknown) => room !== undefined && room !== null)
      .map((room: unknown) => String(room).trim())
      .filter((room: string) => room.length > 0);

    return {
      activityId: Number(item.Id),
      day: String(item.Day ?? ''),
      hour: String(item.Hour ?? ''),
      room: roomValue.length > 0 ? roomValue : null,
      ...(realRooms.length > 0 ? { realRooms } : {}),
    };
  });
}

export function parseSoftConflictsTxt(txtContent: string): SoftConflictsReport {
  const lines = txtContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  let totalWeight = 0;
  for (const line of lines) {
    const match = line.match(/Total\s+soft\s+conflicts\s*[:=]\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (match) {
      totalWeight = Number(match[1]);
      break;
    }
  }

  return { totalWeight, lines };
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

  const softConflicts = softConflictsTxt
    ? parseSoftConflictsTxt(softConflictsTxt)
    : { totalWeight: 0, lines: [] };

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
