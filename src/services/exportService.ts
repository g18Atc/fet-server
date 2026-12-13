export type ExportGroupBy = 'master' | 'teacher' | 'students' | 'room';

export interface ExportAllocationRow {
  fetActivityId: number;
  dayName: string;
  hourName: string;
  subjectName: string;
  teachers: string[];
  students: string[];
  activityTags: string[];
  roomName: string | null;
  realRooms: string[];
  buildingName: string;
  duration: number;
}

export interface TimetableExportInput {
  jobId: string;
  projectName: string;
  title?: string;
  accentColor?: string;
  groupBy?: ExportGroupBy;
  days: string[];
  hours: string[];
  allocations: ExportAllocationRow[];
}

export function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function escapeXml(raw: unknown): string {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function sanitizeHexColor(raw: string | undefined): string {
  if (!raw) return '#1e3a8a';
  return /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(raw.trim()) ? raw.trim() : '#1e3a8a';
}

function formatRoomLabel(a: ExportAllocationRow): string {
  if (a.realRooms.length > 0 && a.roomName) {
    return `${a.roomName} (${a.realRooms.join(', ')})`;
  }
  return a.roomName ?? 'Unassigned';
}

function groupAllocations(
  allocations: ExportAllocationRow[],
  groupBy: ExportGroupBy
): Map<string, ExportAllocationRow[]> {
  const groups = new Map<string, ExportAllocationRow[]>();
  const add = (key: string, row: ExportAllocationRow) => {
    const label = key || 'Unassigned';
    const list = groups.get(label) ?? [];
    list.push(row);
    groups.set(label, list);
  };

  for (const alloc of allocations) {
    if (groupBy === 'master') {
      add('Master Timetable', alloc);
    } else if (groupBy === 'teacher') {
      const list = alloc.teachers.length > 0 ? alloc.teachers : ['Unassigned Teacher'];
      for (const t of list) add(t, alloc);
    } else if (groupBy === 'students') {
      const list = alloc.students.length > 0 ? alloc.students : ['Unassigned Students'];
      for (const s of list) add(s, alloc);
    } else {
      const list = alloc.realRooms.length > 0 ? alloc.realRooms : [alloc.roomName ?? 'Unassigned Room'];
      for (const r of list) add(r, alloc);
    }
  }
  return groups;
}

function buildHtmlGridSection(
  sectionName: string,
  items: ExportAllocationRow[],
  days: string[],
  hours: string[]
): string {
  const bySlot = new Map<string, ExportAllocationRow[]>();
  for (const item of items) {
    const k = `${item.dayName}|${item.hourName}`;
    const list = bySlot.get(k) ?? [];
    list.push(item);
    bySlot.set(k, list);
  }

  const headCells = days.map((d) => `<th>${escapeHtml(d)}</th>`).join('');
  const bodyRows = hours
    .map((h) => {
      const dayCells = days
        .map((d) => {
          const slotItems = bySlot.get(`${d}|${h}`) ?? [];
          if (slotItems.length === 0) return '<td class="empty"></td>';
          const cards = slotItems
            .map(
              (a) =>
                `<div class="card"><strong>${escapeHtml(a.subjectName)}</strong>` +
                `<div>${escapeHtml(a.teachers.join(', '))}</div>` +
                `<div class="meta">${escapeHtml(a.students.join(', '))} | ${escapeHtml(formatRoomLabel(a))}</div></div>`
            )
            .join('');
          return `<td>${cards}</td>`;
        })
        .join('');
      return `<tr><th class="hour">${escapeHtml(h)}</th>${dayCells}</tr>`;
    })
    .join('\n');

  return `<section class="sheet"><h2>${escapeHtml(sectionName)}</h2><table><thead><tr><th>Hour</th>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></section>`;
}

export function renderTimetableHtml(input: TimetableExportInput): string {
  const groupBy: ExportGroupBy = input.groupBy ?? 'master';
  const title = input.title?.trim() || `${input.projectName} — Timetable`;
  const accent = sanitizeHexColor(input.accentColor);
  const grouped = groupAllocations(input.allocations, groupBy);
  const days =
    input.days.length > 0
      ? input.days
      : Array.from(new Set(input.allocations.map((a) => a.dayName)));
  const hours =
    input.hours.length > 0
      ? input.hours
      : Array.from(new Set(input.allocations.map((a) => a.hourName)));

  const sections = Array.from(grouped.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, items]) => buildHtmlGridSection(label, items, days, hours))
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root { --accent: ${accent}; }
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 24px; }
    header { border-bottom: 3px solid var(--accent); padding-bottom: 12px; margin-bottom: 20px; }
    h1 { margin: 0 0 4px 0; color: var(--accent); font-size: 20px; }
    .sub { font-size: 12px; color: #475569; }
    .sheet { margin-bottom: 28px; page-break-inside: avoid; }
    h2 { font-size: 15px; margin: 0 0 8px 0; color: #1e293b; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 11px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px; vertical-align: top; }
    thead th { background: var(--accent); color: #ffffff; text-align: left; }
    th.hour { background: #f1f5f9; width: 78px; text-align: left; }
    .card { margin-bottom: 4px; padding: 4px; background: #f8fafc; border-left: 3px solid var(--accent); }
    .meta { color: #475569; font-size: 10px; }
    @media print {
      body { margin: 10mm; }
      .sheet { page-break-after: always; }
    }
  </style>
</head>
<body>
  <header>
    <h1>${escapeHtml(title)}</h1>
    <div class="sub">Job ID: ${escapeHtml(input.jobId)} | View: ${escapeHtml(groupBy)} | Activities: ${input.allocations.length}</div>
  </header>
  ${sections || '<p>No scheduled allocations found for this job.</p>'}
</body>
</html>
`;
}

function buildWorksheetXml(
  sheetName: string,
  headers: string[],
  rows: Array<Array<string | number>>
): string {
  const safeName = escapeXml(sheetName.slice(0, 31));
  const makeCell = (val: string | number, styleId?: string) => {
    const type = typeof val === 'number' ? 'Number' : 'String';
    const styleAttr = styleId ? ` ss:StyleID="${styleId}"` : '';
    return `<Cell${styleAttr}><Data ss:Type="${type}">${escapeXml(val)}</Data></Cell>`;
  };
  const headerRow = `<Row>${headers.map((h) => makeCell(h, 'Header')).join('')}</Row>`;
  const dataRows = rows
    .map((r) => `<Row>${r.map((cell) => makeCell(cell)).join('')}</Row>`)
    .join('\n      ');
  return `  <Worksheet ss:Name="${safeName}">
    <Table>
      ${headerRow}
      ${dataRows}
    </Table>
  </Worksheet>`;
}

export function renderTimetableExcelXml(input: TimetableExportInput): string {
  const masterRows = input.allocations.map((a) => [
    a.fetActivityId,
    a.dayName,
    a.hourName,
    a.subjectName,
    a.teachers.join(', '),
    a.students.join(', '),
    formatRoomLabel(a),
    a.buildingName,
    a.duration,
  ]);

  const byTeacher = groupAllocations(input.allocations, 'teacher');
  const teacherRows = Array.from(byTeacher.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([teacher, list]) =>
      list.map((a) => [teacher, a.dayName, a.hourName, a.subjectName, a.students.join(', '), formatRoomLabel(a), a.duration])
    );

  const byStudents = groupAllocations(input.allocations, 'students');
  const studentRows = Array.from(byStudents.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([cohort, list]) =>
      list.map((a) => [cohort, a.dayName, a.hourName, a.subjectName, a.teachers.join(', '), formatRoomLabel(a), a.duration])
    );

  const byRoom = groupAllocations(input.allocations, 'room');
  const roomRows = Array.from(byRoom.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([room, list]) =>
      list.map((a) => [room, a.dayName, a.hourName, a.subjectName, a.teachers.join(', '), a.students.join(', '), a.duration])
    );

  const worksheets = [
    buildWorksheetXml(
      'Master',
      ['Activity ID', 'Day', 'Hour', 'Subject', 'Teachers', 'Students', 'Room', 'Building', 'Duration'],
      masterRows
    ),
    buildWorksheetXml(
      'By Teacher',
      ['Teacher', 'Day', 'Hour', 'Subject', 'Students', 'Room', 'Duration'],
      teacherRows
    ),
    buildWorksheetXml(
      'By Students',
      ['Student Set', 'Day', 'Hour', 'Subject', 'Teachers', 'Room', 'Duration'],
      studentRows
    ),
    buildWorksheetXml(
      'By Room',
      ['Room', 'Day', 'Hour', 'Subject', 'Teachers', 'Students', 'Duration'],
      roomRows
    ),
  ].join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Header">
      <Font ss:Bold="1" ss:Color="#FFFFFF"/>
      <Interior ss:Color="#1E3A8A" ss:Pattern="Solid"/>
    </Style>
  </Styles>
${worksheets}
</Workbook>
`;
}
