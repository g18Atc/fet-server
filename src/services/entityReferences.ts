import type { PoolClient } from 'pg';

const referenceKeys = {
  buildings: ['building', 'buildings', 'buildingname', 'buildingnames'],
  subjects: ['subject', 'subjects', 'subjectname', 'subjectnames'],
  teachers: ['teacher', 'teachers', 'teachername', 'teachernames'],
  student_sets: ['student', 'students', 'studentname', 'studentsname', 'studentset', 'studentsset', 'studentsets', 'studentsetname', 'studentssetname'],
  activity_tags: ['activitytag', 'activitytags', 'activitytagname', 'activitytagnames'],
  rooms: ['room', 'rooms', 'roomname', 'roomnames', 'preferredroom', 'preferredrooms', 'homeroom', 'homerooms', 'realroom', 'realrooms'],
} as const;

export type EntityTable = keyof typeof referenceKeys;

export function renameConstraintReferences(
  payload: unknown,
  table: EntityTable,
  oldName: string,
  newName: string
): unknown {
  const keys = new Set<string>(referenceKeys[table]);

  function visit(value: unknown, reference = false): unknown {
    if (typeof value === 'string') return reference && value === oldName ? newName : value;
    if (Array.isArray(value)) {
      const items = value.map((item) => visit(item, reference));
      return items.some((item, index) => item !== value[index]) ? items : value;
    }
    if (value === null || typeof value !== 'object') return value;
    const entries = Object.entries(value);
    const updated = entries.map(([key, item]) => [
      key, visit(item, keys.has(key.toLowerCase().replaceAll('_', ''))),
    ] as const);
    return updated.some(([, item], index) => item !== entries[index][1])
      ? Object.fromEntries(updated)
      : value;
  }

  return visit(payload);
}

export async function lockProjectWrites(client: PoolClient, projectId: string) {
  await client.query('SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE', [projectId]);
}

const arrayReferences = {
  subjects: ['teachers', 'qualified_subjects'],
  teachers: ['activities', 'teachers'],
  student_sets: ['activities', 'students'],
  activity_tags: ['activities', 'activity_tags'],
} as const;

export async function renameEntityReferences(
  client: PoolClient,
  projectId: string,
  table: EntityTable,
  oldName: string,
  newName: string
) {
  const args = [projectId, oldName, newName];
  if (table === 'subjects') {
    await client.query(
      'UPDATE activities SET subject_name = $3 WHERE project_id = $1 AND subject_name = $2',
      args
    );
  }
  if (table === 'buildings') {
    await client.query(
      'UPDATE rooms SET building_name = $3 WHERE project_id = $1 AND building_name = $2',
      args
    );
  }
  if (table === 'rooms') {
    await client.query(
      `UPDATE rooms
       SET sets_of_real_rooms = (
         SELECT jsonb_agg(COALESCE((
           SELECT jsonb_agg(
             CASE WHEN member.value = to_jsonb($2::text) THEN to_jsonb($3::text)
                  ELSE member.value END ORDER BY member.ordinality
           )
           FROM jsonb_array_elements(room_set.value) WITH ORDINALITY AS member
         ), '[]'::jsonb) ORDER BY room_set.ordinality)
         FROM jsonb_array_elements(sets_of_real_rooms) WITH ORDINALITY AS room_set
       )
       WHERE project_id = $1
         AND jsonb_path_exists(sets_of_real_rooms, '$[*][*] ? (@ == $old)', jsonb_build_object('old', $2::text))`,
      args
    );
  }
  if (table in arrayReferences) {
    const [relation, column] = arrayReferences[table as keyof typeof arrayReferences];
    await client.query(
      `UPDATE ${relation}
       SET ${column} = (
         SELECT jsonb_agg(
           CASE WHEN value = to_jsonb($2::text) THEN to_jsonb($3::text) ELSE value END ORDER BY ordinality
         )
         FROM jsonb_array_elements(${column}) WITH ORDINALITY
       )
       WHERE project_id = $1 AND ${column} @> jsonb_build_array($2::text)`,
      args
    );
  }

  const { rows } = await client.query<{ id: string; payload: unknown }>(
    'SELECT id, payload FROM constraints WHERE project_id = $1 FOR UPDATE',
    [projectId]
  );
  const updates = rows.flatMap(({ id, payload }) => {
    const updated = renameConstraintReferences(payload, table, oldName, newName);
    return updated === payload ? [] : [{ id, payload: updated }];
  });
  if (updates.length > 0) {
    await client.query(
      `UPDATE constraints AS constraint_row
       SET payload = updated.payload
       FROM jsonb_to_recordset($2::jsonb) AS updated(id uuid, payload jsonb)
       WHERE constraint_row.project_id = $1 AND constraint_row.id = updated.id`,
      [projectId, JSON.stringify(updates)]
    );
  }
}
