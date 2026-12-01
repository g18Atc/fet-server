import { XMLParser } from 'fast-xml-parser';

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
}

export function parseActivitiesXml(xmlContent: string): ScheduledSlot[] {
  const parsed = parser.parse(xmlContent);
  const rawActivities = parsed?.Activities_Timetable?.Activity || [];

  return rawActivities.map((item: any) => {
    const roomValue = item.Room !== undefined && item.Room !== null ? String(item.Room).trim() : '';
    return {
      activityId: Number(item.Id),
      day: String(item.Day ?? ''),
      hour: String(item.Hour ?? ''),
      room: roomValue.length > 0 ? roomValue : null,
    };
  });
}
