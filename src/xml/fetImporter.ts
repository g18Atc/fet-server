import { XMLParser } from 'fast-xml-parser';
import { assertSafeXmlPayload } from './xmlSecurity';

const importerParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  trimValues: true,
});

export interface ImportedSubgroup {
  name: string;
  longName?: string;
  numberOfStudents: number;
  comments?: string;
}

export interface ImportedGroup {
  name: string;
  longName?: string;
  numberOfStudents: number;
  comments?: string;
  subgroups: ImportedSubgroup[];
}

export interface ImportedYear {
  name: string;
  longName?: string;
  numberOfStudents: number;
  comments?: string;
  groups: ImportedGroup[];
}

export interface ImportedTeacher {
  name: string;
  longName?: string;
  code?: string;
  targetNumberOfHours: number;
  qualifiedSubjects: string[];
  comments?: string;
}

export interface ImportedRoom {
  name: string;
  longName?: string;
  code?: string;
  building: string | null;
  capacity: number;
  virtual: boolean;
  setsOfRealRooms: string[][];
  comments?: string;
}

export interface ImportedActivity {
  id: number;
  activityGroupId: number;
  teachers: string[];
  subject: string;
  activityTags: string[];
  students: string[];
  duration: number;
  totalDuration: number;
  numberOfStudents?: number;
  active: boolean;
  comments?: string;
}

export interface ImportedConstraint {
  category: 'TIME' | 'SPACE';
  constraintType: string;
  weightPercentage: number;
  active: boolean;
  comments: string;
  payload: Record<string, unknown>;
}

export interface ImportedFetDocument {
  version: string;
  mode: string;
  institutionName: string;
  comments: string;
  days: { name: string; longName?: string }[];
  hours: { name: string; longName?: string }[];
  buildings: { name: string; longName?: string; code?: string; comments?: string }[];
  rooms: ImportedRoom[];
  subjects: { name: string; longName?: string; code?: string; comments?: string }[];
  activityTags: { name: string; longName?: string; printable: boolean; comments?: string }[];
  teachers: ImportedTeacher[];
  years: ImportedYear[];
  activities: ImportedActivity[];
  rawConstraints: {
    time: ImportedConstraint[];
    space: ImportedConstraint[];
  };
  constraintSummary: {
    timeConstraints: Record<string, number>;
    spaceConstraints: Record<string, number>;
    totalTimeConstraints: number;
    totalSpaceConstraints: number;
  };
  stats: {
    daysCount: number;
    hoursCount: number;
    buildingsCount: number;
    roomsCount: number;
    virtualRoomsCount: number;
    subjectsCount: number;
    activityTagsCount: number;
    teachersCount: number;
    yearsCount: number;
    groupsCount: number;
    subgroupsCount: number;
    activitiesCount: number;
    activeActivitiesCount: number;
  };
}

function toArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null || val === '') return [];
  return Array.isArray(val) ? val : [val];
}

function optStr(val: unknown): string | undefined {
  if (val === undefined || val === null) return undefined;
  const s = String(val).trim();
  return s.length > 0 ? s : undefined;
}

function extractConstraints(
  listObj: Record<string, unknown> | undefined | null,
  category: 'TIME' | 'SPACE'
): {
  items: ImportedConstraint[];
  counts: Record<string, number>;
  total: number;
} {
  if (!listObj || typeof listObj !== 'object') {
    return { items: [], counts: {}, total: 0 };
  }

  const items: ImportedConstraint[] = [];
  const counts: Record<string, number> = {};
  let total = 0;

  for (const [tag, value] of Object.entries(listObj)) {
    if (tag.startsWith('@_') || tag === '#text') continue;
    const entries = toArray(value);
    if (entries.length === 0) continue;

    counts[tag] = entries.length;
    total += entries.length;

    for (const raw of entries) {
      if (!raw || typeof raw !== 'object') continue;
      const obj = raw as Record<string, unknown>;
      const weightNum = Number(obj.Weight_Percentage ?? 100);
      const active = String(obj.Active ?? 'true').toLowerCase() !== 'false';
      const comments = optStr(obj.Comments) ?? '';

      const payload: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (k === 'Weight_Percentage' || k === 'Active' || k === 'Comments' || k.startsWith('@_')) {
          continue;
        }
        payload[k] = v;
      }

      items.push({
        category,
        constraintType: tag,
        weightPercentage: Number.isFinite(weightNum) ? weightNum : 100,
        active,
        comments,
        payload,
      });
    }
  }

  return { items, counts, total };
}

export function parseFetInputXml(xmlContent: string): ImportedFetDocument {
  assertSafeXmlPayload(xmlContent);
  const parsed = importerParser.parse(xmlContent);
  const fet = parsed?.fet;
  if (!fet || typeof fet !== 'object') {
    throw new Error('Invalid .fet XML: missing <fet> root element');
  }

  const days = toArray(fet.Days_List?.Day).map((d: any) => ({
    name: String(d?.Name ?? ''),
    ...(optStr(d?.Long_Name) ? { longName: optStr(d?.Long_Name) } : {}),
  }));

  const hours = toArray(fet.Hours_List?.Hour).map((h: any) => ({
    name: String(h?.Name ?? ''),
    ...(optStr(h?.Long_Name) ? { longName: optStr(h?.Long_Name) } : {}),
  }));

  const buildings = toArray(fet.Buildings_List?.Building).map((b: any) => ({
    name: String(b?.Name ?? ''),
    ...(optStr(b?.Long_Name) ? { longName: optStr(b?.Long_Name) } : {}),
    ...(optStr(b?.Code) ? { code: optStr(b?.Code) } : {}),
    ...(optStr(b?.Comments) ? { comments: optStr(b?.Comments) } : {}),
  }));

  const rooms: ImportedRoom[] = toArray(fet.Rooms_List?.Room).map((r: any) => ({
    name: String(r?.Name ?? ''),
    ...(optStr(r?.Long_Name) ? { longName: optStr(r?.Long_Name) } : {}),
    ...(optStr(r?.Code) ? { code: optStr(r?.Code) } : {}),
    building: optStr(r?.Building) ?? null,
    capacity: Number(r?.Capacity ?? 0),
    virtual: String(r?.Virtual ?? 'false').toLowerCase() === 'true',
    setsOfRealRooms: toArray(r?.Set_of_Real_Rooms).map((set: any) =>
      toArray(set?.Real_Room).map((rr: any) => String(rr))
    ),
    ...(optStr(r?.Comments) ? { comments: optStr(r?.Comments) } : {}),
  }));

  const subjects = toArray(fet.Subjects_List?.Subject).map((s: any) => ({
    name: String(s?.Name ?? ''),
    ...(optStr(s?.Long_Name) ? { longName: optStr(s?.Long_Name) } : {}),
    ...(optStr(s?.Code) ? { code: optStr(s?.Code) } : {}),
    ...(optStr(s?.Comments) ? { comments: optStr(s?.Comments) } : {}),
  }));

  const activityTags = toArray(fet.Activity_Tags_List?.Activity_Tag).map((t: any) => ({
    name: String(t?.Name ?? ''),
    ...(optStr(t?.Long_Name) ? { longName: optStr(t?.Long_Name) } : {}),
    printable: String(t?.Printable ?? 'true').toLowerCase() !== 'false',
    ...(optStr(t?.Comments) ? { comments: optStr(t?.Comments) } : {}),
  }));

  const teachers: ImportedTeacher[] = toArray(fet.Teachers_List?.Teacher).map((t: any) => ({
    name: String(t?.Name ?? ''),
    ...(optStr(t?.Long_Name) ? { longName: optStr(t?.Long_Name) } : {}),
    ...(optStr(t?.Code) ? { code: optStr(t?.Code) } : {}),
    targetNumberOfHours: Number(t?.Target_Number_of_Hours ?? 0),
    qualifiedSubjects: toArray(t?.Qualified_Subjects?.Qualified_Subject).map((q: any) =>
      String(q)
    ),
    ...(optStr(t?.Comments) ? { comments: optStr(t?.Comments) } : {}),
  }));

  let groupsCount = 0;
  let subgroupsCount = 0;
  const years: ImportedYear[] = toArray(fet.Students_List?.Year).map((y: any) => {
    const groups: ImportedGroup[] = toArray(y?.Group).map((g: any) => {
      groupsCount += 1;
      const subgroups: ImportedSubgroup[] = toArray(g?.Subgroup).map((sg: any) => {
        subgroupsCount += 1;
        return {
          name: String(sg?.Name ?? ''),
          ...(optStr(sg?.Long_Name) ? { longName: optStr(sg?.Long_Name) } : {}),
          numberOfStudents: Number(sg?.Number_of_Students ?? 0),
          ...(optStr(sg?.Comments) ? { comments: optStr(sg?.Comments) } : {}),
        };
      });
      return {
        name: String(g?.Name ?? ''),
        ...(optStr(g?.Long_Name) ? { longName: optStr(g?.Long_Name) } : {}),
        numberOfStudents: Number(g?.Number_of_Students ?? 0),
        ...(optStr(g?.Comments) ? { comments: optStr(g?.Comments) } : {}),
        subgroups,
      };
    });
    return {
      name: String(y?.Name ?? ''),
      ...(optStr(y?.Long_Name) ? { longName: optStr(y?.Long_Name) } : {}),
      numberOfStudents: Number(y?.Number_of_Students ?? 0),
      ...(optStr(y?.Comments) ? { comments: optStr(y?.Comments) } : {}),
      groups,
    };
  });

  const activities: ImportedActivity[] = toArray(fet.Activities_List?.Activity).map((a: any) => ({
    id: Number(a?.Id ?? 0),
    activityGroupId: Number(a?.Activity_Group_Id ?? 0),
    teachers: toArray(a?.Teacher).map((x: any) => String(x)),
    subject: String(a?.Subject ?? ''),
    activityTags: toArray(a?.Activity_Tag).map((x: any) => String(x)),
    students: toArray(a?.Students).map((x: any) => String(x)),
    duration: Number(a?.Duration ?? 1),
    totalDuration: Number(a?.Total_Duration ?? a?.Duration ?? 1),
    ...(a?.Number_of_Students !== undefined && a?.Number_of_Students !== ''
      ? { numberOfStudents: Number(a.Number_of_Students) }
      : {}),
    active: String(a?.Active ?? 'true').toLowerCase() !== 'false',
    ...(optStr(a?.Comments) ? { comments: optStr(a?.Comments) } : {}),
  }));

  const timeExtracted = extractConstraints(fet.Time_Constraints_List, 'TIME');
  const spaceExtracted = extractConstraints(fet.Space_Constraints_List, 'SPACE');

  return {
    version: String(fet['@_version'] ?? 'unknown'),
    mode: String(fet.Mode ?? 'Official'),
    institutionName: String(fet.Institution_Name ?? ''),
    comments: String(fet.Comments ?? ''),
    days,
    hours,
    buildings,
    rooms,
    subjects,
    activityTags,
    teachers,
    years,
    activities,
    rawConstraints: {
      time: timeExtracted.items,
      space: spaceExtracted.items,
    },
    constraintSummary: {
      timeConstraints: timeExtracted.counts,
      spaceConstraints: spaceExtracted.counts,
      totalTimeConstraints: timeExtracted.total,
      totalSpaceConstraints: spaceExtracted.total,
    },
    stats: {
      daysCount: days.length,
      hoursCount: hours.length,
      buildingsCount: buildings.length,
      roomsCount: rooms.length,
      virtualRoomsCount: rooms.filter((r) => r.virtual).length,
      subjectsCount: subjects.length,
      activityTagsCount: activityTags.length,
      teachersCount: teachers.length,
      yearsCount: years.length,
      groupsCount,
      subgroupsCount,
      activitiesCount: activities.length,
      activeActivitiesCount: activities.filter((a) => a.active).length,
    },
  };
}
