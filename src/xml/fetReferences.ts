import type { ImportedFetDocument } from './fetImporter';

export function findFetReferenceErrors(doc: ImportedFetDocument): string[] {
  const errors: string[] = [];
  const students = new Set<string>();
  for (const year of doc.years) {
    students.add(year.name);
    for (const group of year.groups) {
      students.add(group.name);
      for (const subgroup of group.subgroups) students.add(subgroup.name);
    }
  }
  const teachers = new Set(doc.teachers.map(t => t.name));
  const subjects = new Set(doc.subjects.map(s => s.name));
  const tags = new Set(doc.activityTags.map(t => t.name));
  const rooms = new Set(doc.rooms.map(r => r.name));
  const buildings = new Set(doc.buildings.map(b => b.name));
  const days = new Set(doc.days.map(d => d.name));
  const hours = new Set(doc.hours.map(h => h.name));
  const activities = new Set<number>();
  for (const activity of doc.activities) {
    if (!Number.isInteger(activity.id) || activity.id <= 0 || activities.has(activity.id))
      errors.push('Invalid or duplicate activity ID ' + activity.id);
    activities.add(activity.id);
    const check = (kind: string, name: string, names: Set<string>) => {
      if (name && !names.has(name)) errors.push('Activity ' + activity.id + ': unknown ' + kind + ' "' + name + '"');
    };
    check('subject', activity.subject, subjects);
    activity.teachers.forEach(n => check('teacher', n, teachers));
    activity.students.forEach(n => check('student set', n, students));
    activity.activityTags.forEach(n => check('activity tag', n, tags));
  }
  for (const room of doc.rooms) {
    if (room.building && !buildings.has(room.building)) errors.push('Room ' + room.name + ': unknown building "' + room.building + '"');
    for (const set of room.setsOfRealRooms) for (const name of set)
      if (!rooms.has(name)) errors.push('Room ' + room.name + ': unknown real room "' + name + '"');
  }
  for (const teacher of doc.teachers) for (const subject of teacher.qualifiedSubjects)
    if (subject && !subjects.has(subject)) errors.push('Teacher ' + teacher.name + ': unknown qualified subject "' + subject + '"');
  const references: Record<string, [string, Set<string | number>]> = {
    Activity_Id: ['activity', activities], First_Activity_Id: ['activity', activities],
    Second_Activity_Id: ['activity', activities], Third_Activity_Id: ['activity', activities],
    Activities_Id: ['activity', activities], Teacher_Name: ['teacher', teachers],
    Students: ['student set', students], Students_Name: ['student set', students],
    Subject_Name: ['subject', subjects], Activity_Tag_Name: ['activity tag', tags],
    Room: ['room', rooms], Preferred_Room: ['room', rooms], Home_Room: ['room', rooms],
    Teacher: ['teacher', teachers], Subject: ['subject', subjects],
    Day: ['day', days], Preferred_Day: ['day', days],
    Hour: ['hour', hours], Preferred_Hour: ['hour', hours],
  };
  for (const constraint of [...doc.rawConstraints.time, ...doc.rawConstraints.space]) {
    const visit = (payload: Record<string, unknown>) => {
      for (const [field, value] of Object.entries(payload)) {
        const ref = references[field];
        for (const item of Array.isArray(value) ? value : [value]) {
          if (item && typeof item === 'object') { visit(item as Record<string, unknown>); continue; }
          if (!ref || (typeof item !== 'string' && typeof item !== 'number')) continue;
          const text = String(item).trim();
          if (!text) continue; // Empty filters mean any entity in FET.
          const key = ref[0] === 'activity' ? Number(text) : text;
          if (!ref[1].has(key)) errors.push(constraint.constraintType + ': unknown ' + ref[0] + ' "' + text + '"');
        }
      }
    };
    visit(constraint.payload);
  }
  return errors;
}

export function assertFetReferences(doc: ImportedFetDocument): void {
  const errors = findFetReferenceErrors(doc);
  if (errors.length) throw new Error('Invalid FET references: ' + errors.join('; '));
}
