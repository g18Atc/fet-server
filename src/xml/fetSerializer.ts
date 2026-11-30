import type { ActivityInput, FetInput } from './schema';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function renderList(tag: string, items: string[]): string {
  return items.map((item) => `    <${tag}><Name>${escapeXml(item)}</Name></${tag}>`).join('\n');
}

function renderActivity(activity: ActivityInput): string {
  const teacherNames = activity.teachers ?? (activity.teacher ? [activity.teacher] : []);
  const studentNames = Array.isArray(activity.students) ? activity.students : [activity.students];
  const totalDuration = activity.totalDuration ?? activity.duration;

  const teacherXml = teacherNames.map((t) => `    <Teacher>${escapeXml(t)}</Teacher>`).join('\n');
  const studentXml = studentNames.map((s) => `    <Students>${escapeXml(s)}</Students>`).join('\n');

  return [
    '  <Activity>',
    teacherXml,
    `    <Subject>${escapeXml(activity.subject)}</Subject>`,
    studentXml,
    `    <Duration>${activity.duration}</Duration>`,
    `    <Total_Duration>${totalDuration}</Total_Duration>`,
    `    <Id>${activity.id}</Id>`,
    `    <Activity_Group_Id>${activity.activityGroupId}</Activity_Group_Id>`,
    `    <Active>${activity.active ? 'true' : 'false'}</Active>`,
    '  </Activity>',
  ]
    .filter(Boolean)
    .join('\n');
}

export function serializeToFetXml(input: FetInput): string {
  const comments = input.comments ? escapeXml(input.comments) : '';

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<fet version="6.28.2">',
    `  <Institution_Name>${escapeXml(input.institutionName)}</Institution_Name>`,
    `  <Comments>${comments}</Comments>`,
    '  <Days_List>',
    `    <Number_of_Days>${input.days.length}</Number_of_Days>`,
    renderList('Day', input.days),
    '  </Days_List>',
    '  <Hours_List>',
    `    <Number_of_Hours>${input.hours.length}</Number_of_Hours>`,
    renderList('Hour', input.hours),
    '  </Hours_List>',
    '  <Subjects_List>',
    renderList('Subject', input.subjects),
    '  </Subjects_List>',
    '  <Teachers_List>',
    renderList('Teacher', input.teachers),
    '  </Teachers_List>',
    '  <Students_List>',
    input.students
      .map((year) => `    <Year>\n      <Name>${escapeXml(year)}</Name>\n    </Year>`)
      .join('\n'),
    '  </Students_List>',
    '  <Activities_List>',
    input.activities.map(renderActivity).join('\n'),
    '  </Activities_List>',
    '  <Time_Constraints_List>',
    '    <ConstraintBasicCompulsoryTime>',
    '      <Weight_Percentage>100</Weight_Percentage>',
    '      <Active>true</Active>',
    '    </ConstraintBasicCompulsoryTime>',
    '  </Time_Constraints_List>',
    '  <Space_Constraints_List>',
    '    <ConstraintBasicCompulsorySpace>',
    '      <Weight_Percentage>100</Weight_Percentage>',
    '      <Active>true</Active>',
    '    </ConstraintBasicCompulsorySpace>',
    '  </Space_Constraints_List>',
    '</fet>',
    '',
  ].join('\n');
}
