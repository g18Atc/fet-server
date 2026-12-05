import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFetInputXml } from '../../src/xml/fetImporter';
import {
  buildEnrichedTimetable,
  parseActivitiesXml,
  parseSoftConflictsTxt,
} from '../../src/xml/fetParser';
import { buildFetXml } from '../../src/xml/fetSerializer';
import { TimetablePayloadSchema } from '../../src/xml/schema';

describe('FET XML contracts', () => {
  it('parses one or multiple activity Real_Room values', () => {
    const xml = `<Activities_Timetable>
      <Activity>
        <Id>1</Id>
        <Day>Monday</Day>
        <Hour>08:00</Hour>
        <Room>Virtual Lab</Room>
        <Real_Room>Lab A</Real_Room>
        <Real_Room>Lab B</Real_Room>
      </Activity>
      <Activity>
        <Id>2</Id>
        <Day>Tuesday</Day>
        <Hour>09:00</Hour>
        <Room></Room>
        <Real_Room>Lab C</Real_Room>
      </Activity>
      <Activity>
        <Id>3</Id>
        <Day>Wednesday</Day>
        <Hour>10:00</Hour>
        <Room> </Room>
      </Activity>
    </Activities_Timetable>`;

    expect(parseActivitiesXml(xml)).toEqual([
      {
        activityId: 1,
        day: 'Monday',
        hour: '08:00',
        room: 'Virtual Lab',
        realRooms: ['Lab A', 'Lab B'],
      },
      {
        activityId: 2,
        day: 'Tuesday',
        hour: '09:00',
        room: null,
        realRooms: ['Lab C'],
      },
      {
        activityId: 3,
        day: 'Wednesday',
        hour: '10:00',
        room: null,
      },
    ]);
  });

  it('builds and imports a FET XML document without losing core entities', () => {
    const source = JSON.parse(
      readFileSync(resolve(process.cwd(), 'examples/small-quick-test.json'), 'utf8')
    );
    const payload = TimetablePayloadSchema.parse(source);
    const imported = parseFetInputXml(buildFetXml(payload));

    expect(imported.days.map((day) => day.name)).toEqual(
      payload.days.map((day) => (typeof day === 'string' ? day : day.name))
    );
    expect(imported.hours).toHaveLength(payload.hours.length);
    expect(imported.rooms.map((room) => room.name)).toEqual(
      payload.rooms.map((room) => room.name)
    );
    expect(imported.activities.map((activity) => activity.id)).toEqual(
      payload.activities.map((activity) => activity.id)
    );
    expect(imported.teachers.map((teacher) => teacher.name)).toEqual(
      payload.teachers.map((teacher) => (typeof teacher === 'string' ? teacher : teacher.name))
    );

    const enriched = buildEnrichedTimetable(
      [
        {
          activityId: imported.activities[0].id,
          day: imported.days[0].name,
          hour: imported.hours[0].name,
          room: imported.rooms[0].name,
        },
        { activityId: 999, day: 'Unknown', hour: 'Unknown', room: null },
      ],
      imported,
      'No conflicts reported'
    );
    expect(enriched.views.byStudentSet).not.toEqual({});
    expect(enriched.views.byRoom.UNASSIGNED).toHaveLength(1);
    expect(enriched.summary.totalRoomsUsed).toBe(1);
  });

  it('normalizes soft-conflict totals and builds timetable indexes', () => {
    expect(parseSoftConflictsTxt('Total soft conflicts: 2.5\nA conflict')).toEqual({
      totalWeight: 2.5,
      lines: ['Total soft conflicts: 2.5', 'A conflict'],
    });
    expect(parseSoftConflictsTxt('No conflicts')).toEqual({
      totalWeight: 0,
      lines: ['No conflicts'],
    });

    const timetable = buildEnrichedTimetable([
      { activityId: 1, day: 'Monday', hour: '08:00', room: 'Lab' },
    ]);
    expect(timetable.summary.totalActivitiesScheduled).toBe(1);
    expect(timetable.views.byRoom.Lab).toHaveLength(1);
    expect(timetable.views.byDay.Monday).toHaveLength(1);
  });
});
