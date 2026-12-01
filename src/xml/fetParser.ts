import { XMLParser } from 'fast-xml-parser';

export interface ParsedActivity {
  id: number;
  day: string;
  hour: string;
  room: string | null;
}

interface RawActivityNode {
  Id?: number | string;
  Day?: string;
  Hour?: string;
  Room?: string;
}

interface RawActivitiesTimetable {
  Activities_Timetable?: {
    Activity?: RawActivityNode | RawActivityNode[];
  };
}

const parser = new XMLParser({
  ignoreAttributes: false,
  trimValues: true,
});

export function parseFetActivitiesXml(xmlContent: string): ParsedActivity[] {
  const parsed = parser.parse(xmlContent) as RawActivitiesTimetable;
  const rawActivities = parsed.Activities_Timetable?.Activity;

  if (!rawActivities) {
    return [];
  }

  const list = Array.isArray(rawActivities) ? rawActivities : [rawActivities];

  return list.map((item) => ({
    id: Number(item.Id ?? 0),
    day: String(item.Day ?? ''),
    hour: String(item.Hour ?? ''),
    room: item.Room ? String(item.Room) : null,
  }));
}
