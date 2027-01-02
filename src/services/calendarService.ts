import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { z } from 'zod';

export type CalendarSegment = 'days' | 'hours';
export type CalendarTable = 'project_days' | 'project_hours';

export interface NormalizedCalendarItem {
  name: string;
  longName?: string;
}

export interface PersistedCalendarRow {
  id: string;
  projectId: string;
  sortOrder: number;
  name: string;
  longName: string;
}

export class CalendarConflictError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = 'CalendarConflictError';
    this.status = status;
  }
}

const RawCalendarEntrySchema = z.union([
  z.string(),
  z.object({
    name: z.string(),
    longName: z.string().optional(),
  }),
]);

export type CalendarParseResult =
  | { ok: true; items: NormalizedCalendarItem[] }
  | { ok: false; status: 400; error: string; details?: unknown };

export function parseCalendarPutBody(
  segment: CalendarSegment,
  rawBody: unknown
): CalendarParseResult {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return {
      ok: false,
      status: 400,
      error: 'Validation failed',
      details: { formErrors: [`Provide an object with "${segment}" or "items".`], fieldErrors: {} },
    };
  }

  const record = rawBody as Record<string, unknown>;
  const rawList = record[segment] !== undefined ? record[segment] : record.items;

  if (!Array.isArray(rawList) || rawList.length === 0) {
    const label = segment === 'days' ? 'teaching day' : 'period';
    return {
      ok: false,
      status: 400,
      error: 'Validation failed',
      details: {
        formErrors: [],
        fieldErrors: {
          [segment]: [`Provide at least one ${label}.`],
        },
      },
    };
  }

  const parsedArray = z.array(RawCalendarEntrySchema).min(1).safeParse(rawList);
  if (!parsedArray.success) {
    return {
      ok: false,
      status: 400,
      error: 'Validation failed',
      details: parsedArray.error.flatten(),
    };
  }

  const label = segment === 'days' ? 'teaching day' : 'period';
  const items: NormalizedCalendarItem[] = [];
  const seen = new Set<string>();

  for (const entry of parsedArray.data) {
    const rawName = typeof entry === 'string' ? entry : entry.name;
    const name = rawName.trim();
    if (!name) {
      return {
        ok: false,
        status: 400,
        error: `Every ${label} entry must be non-empty.`,
        details: { fieldErrors: { [segment]: [`Every ${label} entry must be non-empty.`] } },
      };
    }
    if (name.length > 120) {
      return {
        ok: false,
        status: 400,
        error: `Each ${label} name must be 120 characters or fewer.`,
        details: { fieldErrors: { [segment]: [`"${name.slice(0, 24)}..." exceeds 120 characters.`] } },
      };
    }
    if (seen.has(name)) {
      return {
        ok: false,
        status: 400,
        error: `${label.charAt(0).toUpperCase() + label.slice(1)} entries must be unique.`,
        details: { fieldErrors: { [segment]: [`Duplicate ${label}: "${name}".`] } },
      };
    }
    seen.add(name);

    const rawLongName = typeof entry === 'string' ? undefined : entry.longName;
    items.push({
      name,
      ...(rawLongName !== undefined ? { longName: rawLongName.trim().slice(0, 255) } : {}),
    });
  }

  return { ok: true, items };
}

interface SlotListSpec {
  listKey: string;
  countKey: string;
  dayKeys: readonly string[];
  hourKeys: readonly string[];
}

const SLOT_LIST_SPECS: readonly SlotListSpec[] = [
  {
    listKey: 'Break_Time',
    countKey: 'Number_of_Break_Times',
    dayKeys: ['Day', 'day'],
    hourKeys: ['Hour', 'hour'],
  },
  {
    listKey: 'Not_Available_Time',
    countKey: 'Number_of_Not_Available_Times',
    dayKeys: ['Day', 'day'],
    hourKeys: ['Hour', 'hour'],
  },
  {
    listKey: 'Preferred_Time_Slot',
    countKey: 'Number_of_Preferred_Time_Slots',
    dayKeys: ['Preferred_Day', 'Day', 'day'],
    hourKeys: ['Preferred_Hour', 'Hour', 'hour'],
  },
  {
    listKey: 'Selected_Time_Slot',
    countKey: 'Number_of_Selected_Time_Slots',
    dayKeys: ['Selected_Day', 'Day', 'day'],
    hourKeys: ['Selected_Hour', 'Hour', 'hour'],
  },
  {
    listKey: 'Selected_Time_Slots',
    countKey: 'Number_of_Selected_Time_Slots',
    dayKeys: ['Selected_Day', 'Day', 'day'],
    hourKeys: ['Selected_Hour', 'Hour', 'hour'],
  },
];

const SINGLE_DAY_KEYS = ['Preferred_Day', 'Day', 'Interval_Start_Day', 'Interval_End_Day'] as const;
const SINGLE_HOUR_KEYS = [
  'Preferred_Hour',
  'Hour',
  'Interval_Start_Hour',
  'Interval_End_Hour',
] as const;

const DAY_BOUND_KEYS = ['Max_Days_Per_Week', 'Min_Days_Per_Week', 'MinDays', 'MaxDays'] as const;
const HOUR_BOUND_KEYS = [
  'Maximum_Hours_Daily',
  'Minimum_Hours_Daily',
  'Maximum_Hours_Continuously',
  'Max_Span',
] as const;

export function buildPositionalRenameMap(
  oldNames: readonly string[],
  newNames: readonly string[]
): Map<string, string> {
  const renameMap = new Map<string, string>();
  if (oldNames.length === 0 || oldNames.length !== newNames.length) {
    return renameMap;
  }
  const oldSet = new Set(oldNames);
  const newSet = new Set(newNames);
  for (let i = 0; i < oldNames.length; i++) {
    const prev = oldNames[i];
    const next = newNames[i];
    if (prev !== next && !newSet.has(prev) && !oldSet.has(next)) {
      renameMap.set(prev, next);
    }
  }
  return renameMap;
}

export function reconcileConstraintPayloadForCalendar(params: {
  constraintType: string;
  active: boolean;
  payload: Record<string, unknown>;
  segment: CalendarSegment;
  validNames: ReadonlySet<string>;
  renameMap: ReadonlyMap<string, string>;
  shrunkCount: boolean;
  newCount: number;
}):
  | { action: 'unchanged' }
  | { action: 'update'; payload: Record<string, unknown> }
  | { action: 'delete' }
  | { action: 'conflict'; message: string } {
  const { constraintType, active, payload, segment, validNames, renameMap, shrunkCount, newCount } =
    params;

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { action: 'unchanged' };
  }

  // Guard permanently locked starting-time constraints against accidental removal of their day/period
  if (
    active &&
    constraintType === 'ConstraintActivityPreferredStartingTime' &&
    payload.Permanently_Locked === true
  ) {
    const lockedRef =
      segment === 'days' ? payload.Preferred_Day : payload.Preferred_Hour;
    if (
      typeof lockedRef === 'string' &&
      lockedRef.length > 0 &&
      !validNames.has(lockedRef) &&
      !renameMap.has(lockedRef)
    ) {
      const kindLabel = segment === 'days' ? 'teaching day' : 'period';
      return {
        action: 'conflict',
        message: `Unlock locked activity placements on ${kindLabel} "${lockedRef}" before removing it from the teaching calendar.`,
      };
    }
  }

  let mutated = false;
  const nextPayload: Record<string, unknown> = { ...payload };

  // 1. Reconcile native FET slot lists (Break_Time, Not_Available_Time, Preferred_Time_Slot, Selected_Time_Slot)
  for (const spec of SLOT_LIST_SPECS) {
    const rawSlots = nextPayload[spec.listKey];
    if (rawSlots === undefined || rawSlots === null) continue;

    const list = Array.isArray(rawSlots) ? rawSlots : [rawSlots];
    if (list.length === 0) continue;

    const targetKeys = segment === 'days' ? spec.dayKeys : spec.hourKeys;
    const otherKeys = segment === 'days' ? spec.hourKeys : spec.dayKeys;
    const kept: Record<string, unknown>[] = [];
    const seenPairs = new Set<string>();
    let listChanged = false;

    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const slotObj = { ...(entry as Record<string, unknown>) };
      const activeKey = targetKeys.find((k) => typeof slotObj[k] === 'string');
      if (!activeKey) {
        kept.push(slotObj);
        continue;
      }

      const currentVal = slotObj[activeKey] as string;
      const mappedVal = renameMap.get(currentVal) ?? currentVal;
      if (mappedVal !== currentVal) {
        slotObj[activeKey] = mappedVal;
        listChanged = true;
      }

      if (!validNames.has(mappedVal)) {
        listChanged = true;
        continue;
      }

      const otherKey = otherKeys.find((k) => typeof slotObj[k] === 'string');
      const otherVal = otherKey ? (slotObj[otherKey] as string) : '';
      const pairKey = `${mappedVal}::${otherVal}`;
      if (seenPairs.has(pairKey)) {
        listChanged = true;
        continue;
      }
      seenPairs.add(pairKey);
      kept.push(slotObj);
    }

    if (kept.length === 0) {
      return { action: 'delete' };
    }

    if (listChanged || nextPayload[spec.countKey] !== kept.length) {
      nextPayload[spec.listKey] = kept;
      if (spec.countKey in nextPayload || listChanged) {
        nextPayload[spec.countKey] = kept.length;
      }
      mutated = true;
    }
  }

  // 2. Reconcile single day/hour fields (Preferred_Day, Preferred_Hour, Interval_Start_Hour, Interval_End_Hour, etc.)
  const singleKeys = segment === 'days' ? SINGLE_DAY_KEYS : SINGLE_HOUR_KEYS;
  for (const key of singleKeys) {
    const val = nextPayload[key];
    if (typeof val !== 'string' || val.length === 0) continue;
    const mapped = renameMap.get(val) ?? val;
    if (!validNames.has(mapped)) {
      return { action: 'delete' };
    }
    if (mapped !== val) {
      nextPayload[key] = mapped;
      mutated = true;
    }
  }

  // 3. Clamp daily/weekly numeric bounds when calendar shrinks so fet-cl XML validation never rejects out-of-range caps
  if (shrunkCount && newCount >= 1) {
    const boundKeys = segment === 'days' ? DAY_BOUND_KEYS : HOUR_BOUND_KEYS;
    for (const key of boundKeys) {
      const val = nextPayload[key];
      if (typeof val === 'number' && Number.isFinite(val) && val > newCount) {
        nextPayload[key] = newCount;
        mutated = true;
      }
    }
    if (
      segment === 'hours' &&
      constraintType.endsWith('PerDay') &&
      typeof nextPayload.Max_Gaps === 'number' &&
      nextPayload.Max_Gaps > newCount
    ) {
      nextPayload.Max_Gaps = newCount;
      mutated = true;
    }
  }

  return mutated ? { action: 'update', payload: nextPayload } : { action: 'unchanged' };
}

export async function replaceProjectCalendarSegment(
  client: PoolClient,
  projectId: string,
  segment: CalendarSegment,
  table: CalendarTable,
  items: readonly NormalizedCalendarItem[]
): Promise<PersistedCalendarRow[]> {
  await client.query(`SELECT id FROM projects WHERE id = $1 FOR UPDATE`, [projectId]);

  const existingRes = await client.query<{ name: string; long_name: string }>(
    `SELECT name, long_name
     FROM ${table}
     WHERE project_id = $1
     ORDER BY sort_order ASC`,
    [projectId]
  );

  const existingRows = existingRes.rows;
  const oldNames = existingRows.map((r) => r.name);
  const newNames = items.map((item) => item.name);
  const validNames = new Set(newNames);
  const existingLongNames = new Map(existingRows.map((r) => [r.name, r.long_name]));
  const renameMap = buildPositionalRenameMap(oldNames, newNames);
  for (const [oldName, newName] of renameMap.entries()) {
    const prevLong = existingLongNames.get(oldName);
    if (prevLong && !existingLongNames.has(newName)) {
      existingLongNames.set(newName, prevLong);
    }
  }

  // Native FET invariant: an active activity's duration cannot exceed the number of periods per day
  if (segment === 'hours') {
    const maxDurRes = await client.query<{ max_duration: number }>(
      `SELECT COALESCE(MAX(duration), 0)::int AS max_duration
       FROM activities
       WHERE project_id = $1 AND active = TRUE`,
      [projectId]
    );
    const maxDuration = Number(maxDurRes.rows[0]?.max_duration ?? 0);
    if (maxDuration > items.length) {
      throw new CalendarConflictError(
        `Cannot set ${items.length} period(s) per day because active activities require up to ${maxDuration} consecutive periods.`
      );
    }
  }

  const namesChanged =
    oldNames.length !== newNames.length ||
    oldNames.some((oldName, idx) => oldName !== newNames[idx]);

  if (existingRows.length > 0 && namesChanged) {
    const shrunkCount = items.length < existingRows.length;
    const constraintsRes = await client.query<{
      id: string;
      constraint_type: string;
      active: boolean;
      payload: Record<string, unknown>;
    }>(
      `SELECT id, constraint_type, active, payload
       FROM constraints
       WHERE project_id = $1`,
      [projectId]
    );

    const idsToDelete: string[] = [];
    for (const row of constraintsRes.rows) {
      const outcome = reconcileConstraintPayloadForCalendar({
        constraintType: row.constraint_type,
        active: Boolean(row.active),
        payload: row.payload,
        segment,
        validNames,
        renameMap,
        shrunkCount,
        newCount: items.length,
      });

      if (outcome.action === 'conflict') {
        throw new CalendarConflictError(outcome.message);
      }
      if (outcome.action === 'delete') {
        idsToDelete.push(row.id);
      } else if (outcome.action === 'update') {
        await client.query(
          `UPDATE constraints SET payload = $1 WHERE id = $2 AND project_id = $3`,
          [JSON.stringify(outcome.payload), row.id, projectId]
        );
      }
    }

    if (idsToDelete.length > 0) {
      await client.query(
        `DELETE FROM constraints WHERE project_id = $1 AND id = ANY($2::uuid[])`,
        [projectId, idsToDelete]
      );
    }

    // Reconcile solved timetable allocations for in-place renames and removed days/hours
    const allocCol = segment === 'days' ? 'day_name' : 'hour_name';
    for (const [oldName, newName] of renameMap.entries()) {
      await client.query(
        `UPDATE timetable_allocations
         SET ${allocCol} = $1
         WHERE project_id = $2 AND ${allocCol} = $3`,
        [newName, projectId, oldName]
      );
    }

    const removedNames = oldNames.filter(
      (oldName) => !validNames.has(oldName) && !renameMap.has(oldName)
    );
    if (removedNames.length > 0) {
      await client.query(
        `DELETE FROM timetable_allocations
         WHERE project_id = $1 AND ${allocCol} = ANY($2::text[])`,
        [projectId, removedNames]
      );
    }

    if (segment === 'hours') {
      for (let idx = 0; idx < newNames.length; idx++) {
        const maxFittingDuration = newNames.length - idx;
        await client.query(
          `DELETE FROM timetable_allocations
           WHERE project_id = $1 AND hour_name = $2 AND duration > $3`,
          [projectId, newNames[idx], maxFittingDuration]
        );
      }
    }
  }

  await client.query(`DELETE FROM ${table} WHERE project_id = $1`, [projectId]);

  const inserted: PersistedCalendarRow[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const longName =
      item.longName !== undefined ? item.longName : (existingLongNames.get(item.name) ?? '');
    const id = randomUUID();

    await client.query(
      `INSERT INTO ${table}
       (id, project_id, sort_order, name, long_name)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, projectId, i, item.name, longName]
    );

    inserted.push({
      id,
      projectId,
      sortOrder: i,
      name: item.name,
      longName,
    });
  }

  await client.query(`UPDATE projects SET updated_at = NOW() WHERE id = $1`, [projectId]);

  return inserted;
}
