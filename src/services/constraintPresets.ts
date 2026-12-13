import { z } from 'zod';
import {
  ConstraintCategory,
  validateConstraintPayload,
} from './constraintCatalog';

export type ConstraintPresetId =
  | 'keep-day-free-for-students'
  | 'no-back-to-back-building-changes'
  | 'reserve-rooms-for-activity-tag'
  | 'teacher-max-daily-hours'
  | 'students-max-gaps-per-week';

export interface ConstraintPresetParameterDescriptor {
  name: string;
  type: 'string' | 'string_list' | 'integer' | 'number';
  required: boolean;
  description: string;
}

export interface ConstraintPresetDescriptor {
  id: ConstraintPresetId;
  name: string;
  description: string;
  category: ConstraintCategory;
  targetConstraintTypes: string[];
  parameters: ConstraintPresetParameterDescriptor[];
}

export interface ExpandedPresetConstraint {
  category: ConstraintCategory;
  constraintType: string;
  weightPercentage: number;
  payload: Record<string, unknown>;
  comments: string;
}

export const CONSTRAINT_PRESETS: ConstraintPresetDescriptor[] = [
  {
    id: 'keep-day-free-for-students',
    name: 'Keep Day Free for Student Set',
    description:
      'Blocks all hours (or specified hours) on a chosen weekday so a student cohort has no scheduled classes on that day.',
    category: 'TIME',
    targetConstraintTypes: ['ConstraintStudentsSetNotAvailableTimes'],
    parameters: [
      { name: 'students', type: 'string', required: true, description: 'Student year, group, or subgroup name' },
      { name: 'day', type: 'string', required: true, description: 'Day name to block (must match project_days)' },
      { name: 'hours', type: 'string_list', required: false, description: 'Optional hour names; defaults to all project hours' },
      { name: 'weightPercentage', type: 'number', required: false, description: 'Constraint weight 0..100 (default 100)' },
    ],
  },
  {
    id: 'no-back-to-back-building-changes',
    name: 'Limit Back-to-Back Building Changes',
    description:
      'Caps daily campus building transitions for specified teachers and/or student sets.',
    category: 'SPACE',
    targetConstraintTypes: [
      'ConstraintTeacherMaxBuildingChangesPerDay',
      'ConstraintStudentsSetMaxBuildingChangesPerDay',
    ],
    parameters: [
      { name: 'teachers', type: 'string_list', required: false, description: 'Teacher names to constrain' },
      { name: 'studentSets', type: 'string_list', required: false, description: 'Student set names to constrain' },
      { name: 'maxChangesPerDay', type: 'integer', required: false, description: 'Maximum daily building changes (default 0)' },
      { name: 'weightPercentage', type: 'number', required: false, description: 'Constraint weight 0..100 (default 100)' },
    ],
  },
  {
    id: 'reserve-rooms-for-activity-tag',
    name: 'Reserve Rooms for Activity Tag',
    description:
      'Restricts every activity carrying an activity tag (such as Lab or Studio) to the specified room pool.',
    category: 'SPACE',
    targetConstraintTypes: ['ConstraintActivityTagPreferredRooms'],
    parameters: [
      { name: 'activityTag', type: 'string', required: true, description: 'Activity tag name' },
      { name: 'rooms', type: 'string_list', required: true, description: 'Candidate preferred room names' },
      { name: 'weightPercentage', type: 'number', required: false, description: 'Constraint weight 0..100 (default 100)' },
    ],
  },
  {
    id: 'teacher-max-daily-hours',
    name: 'Teacher Daily Teaching Cap',
    description:
      'Sets maximum teaching hours per day for a specific teacher, or for all teachers when teacher is omitted.',
    category: 'TIME',
    targetConstraintTypes: ['ConstraintTeacherMaxHoursDaily', 'ConstraintTeachersMaxHoursDaily'],
    parameters: [
      { name: 'teacher', type: 'string', required: false, description: 'Optional teacher name; omit for global rule' },
      { name: 'maxHoursDaily', type: 'integer', required: true, description: 'Maximum daily hours (>= 1)' },
      { name: 'weightPercentage', type: 'number', required: false, description: 'Constraint weight 0..100 (default 100)' },
    ],
  },
  {
    id: 'students-max-gaps-per-week',
    name: 'Student Weekly Idle-Gap Cap',
    description:
      'Caps weekly idle gaps for a specific student set, or globally across all student sets when students is omitted.',
    category: 'TIME',
    targetConstraintTypes: ['ConstraintStudentsSetMaxGapsPerWeek', 'ConstraintStudentsMaxGapsPerWeek'],
    parameters: [
      { name: 'students', type: 'string', required: false, description: 'Optional student set name; omit for global rule' },
      { name: 'maxGaps', type: 'integer', required: true, description: 'Maximum weekly gaps (>= 0)' },
      { name: 'weightPercentage', type: 'number', required: false, description: 'Constraint weight 0..100 (default 100)' },
    ],
  },
];

const PRESET_BY_ID = new Map(CONSTRAINT_PRESETS.map((p) => [p.id, p]));

const KeepDayFreeSchema = z.object({
  students: z.string().trim().min(1),
  day: z.string().trim().min(1),
  hours: z.array(z.string().trim().min(1)).min(1).optional(),
  weightPercentage: z.number().min(0).max(100).default(100),
});

const BuildingChangesSchema = z
  .object({
    teachers: z.array(z.string().trim().min(1)).default([]),
    studentSets: z.array(z.string().trim().min(1)).default([]),
    maxChangesPerDay: z.number().int().min(0).max(10).default(0),
    weightPercentage: z.number().min(0).max(100).default(100),
  })
  .refine((v) => v.teachers.length > 0 || v.studentSets.length > 0, {
    message: 'Provide at least one entry in teachers or studentSets',
  });

const ReserveTagRoomsSchema = z.object({
  activityTag: z.string().trim().min(1),
  rooms: z.array(z.string().trim().min(1)).min(1),
  weightPercentage: z.number().min(0).max(100).default(100),
});

const TeacherMaxDailySchema = z.object({
  teacher: z.string().trim().min(1).optional(),
  maxHoursDaily: z.number().int().min(1).max(24),
  weightPercentage: z.number().min(0).max(100).default(100),
});

const StudentsMaxGapsSchema = z.object({
  students: z.string().trim().min(1).optional(),
  maxGaps: z.number().int().min(0).max(50),
  weightPercentage: z.number().min(0).max(100).default(100),
});

export type PresetExpansionResult =
  | { ok: true; preset: ConstraintPresetDescriptor; constraints: ExpandedPresetConstraint[] }
  | { ok: false; status: number; error: string; details?: unknown };

function buildKeepDayFree(
  rawParams: Record<string, unknown>,
  projectHours: string[]
): ExpandedPresetConstraint[] | { error: string; details?: unknown } {
  const parsed = KeepDayFreeSchema.safeParse(rawParams);
  if (!parsed.success) return { error: 'Invalid preset parameters', details: parsed.error.flatten() };
  const hours = parsed.data.hours ?? projectHours;
  if (hours.length === 0) {
    return { error: 'Project has no hours defined; provide params.hours explicitly' };
  }
  const slots = hours.map((Hour) => ({ Day: parsed.data.day, Hour }));
  return [
    {
      category: 'TIME',
      constraintType: 'ConstraintStudentsSetNotAvailableTimes',
      weightPercentage: parsed.data.weightPercentage,
      payload: {
        Students: parsed.data.students,
        Number_of_Not_Available_Times: slots.length,
        Not_Available_Time: slots,
      },
      comments: `Preset keep-day-free-for-students (${parsed.data.students} on ${parsed.data.day})`,
    },
  ];
}

function buildBuildingChanges(
  rawParams: Record<string, unknown>
): ExpandedPresetConstraint[] | { error: string; details?: unknown } {
  const parsed = BuildingChangesSchema.safeParse(rawParams);
  if (!parsed.success) return { error: 'Invalid preset parameters', details: parsed.error.flatten() };

  const out: ExpandedPresetConstraint[] = [];
  for (const teacher of parsed.data.teachers) {
    out.push({
      category: 'SPACE',
      constraintType: 'ConstraintTeacherMaxBuildingChangesPerDay',
      weightPercentage: parsed.data.weightPercentage,
      payload: { Teacher: teacher, Max_Building_Changes_Per_Day: parsed.data.maxChangesPerDay },
      comments: `Preset no-back-to-back-building-changes (teacher ${teacher})`,
    });
  }
  for (const students of parsed.data.studentSets) {
    out.push({
      category: 'SPACE',
      constraintType: 'ConstraintStudentsSetMaxBuildingChangesPerDay',
      weightPercentage: parsed.data.weightPercentage,
      payload: { Students: students, Max_Building_Changes_Per_Day: parsed.data.maxChangesPerDay },
      comments: `Preset no-back-to-back-building-changes (students ${students})`,
    });
  }
  return out;
}

function buildReserveTagRooms(
  rawParams: Record<string, unknown>
): ExpandedPresetConstraint[] | { error: string; details?: unknown } {
  const parsed = ReserveTagRoomsSchema.safeParse(rawParams);
  if (!parsed.success) return { error: 'Invalid preset parameters', details: parsed.error.flatten() };
  return [
    {
      category: 'SPACE',
      constraintType: 'ConstraintActivityTagPreferredRooms',
      weightPercentage: parsed.data.weightPercentage,
      payload: {
        Activity_Tag: parsed.data.activityTag,
        Number_of_Preferred_Rooms: parsed.data.rooms.length,
        Preferred_Room: parsed.data.rooms,
      },
      comments: `Preset reserve-rooms-for-activity-tag (${parsed.data.activityTag})`,
    },
  ];
}

function buildTeacherMaxDaily(
  rawParams: Record<string, unknown>
): ExpandedPresetConstraint[] | { error: string; details?: unknown } {
  const parsed = TeacherMaxDailySchema.safeParse(rawParams);
  if (!parsed.success) return { error: 'Invalid preset parameters', details: parsed.error.flatten() };
  if (parsed.data.teacher) {
    return [
      {
        category: 'TIME',
        constraintType: 'ConstraintTeacherMaxHoursDaily',
        weightPercentage: parsed.data.weightPercentage,
        payload: {
          Teacher_Name: parsed.data.teacher,
          Maximum_Hours_Daily: parsed.data.maxHoursDaily,
        },
        comments: `Preset teacher-max-daily-hours (${parsed.data.teacher})`,
      },
    ];
  }
  return [
    {
      category: 'TIME',
      constraintType: 'ConstraintTeachersMaxHoursDaily',
      weightPercentage: parsed.data.weightPercentage,
      payload: { Maximum_Hours_Daily: parsed.data.maxHoursDaily },
      comments: 'Preset teacher-max-daily-hours (global)',
    },
  ];
}

function buildStudentsMaxGaps(
  rawParams: Record<string, unknown>
): ExpandedPresetConstraint[] | { error: string; details?: unknown } {
  const parsed = StudentsMaxGapsSchema.safeParse(rawParams);
  if (!parsed.success) return { error: 'Invalid preset parameters', details: parsed.error.flatten() };
  if (parsed.data.students) {
    return [
      {
        category: 'TIME',
        constraintType: 'ConstraintStudentsSetMaxGapsPerWeek',
        weightPercentage: parsed.data.weightPercentage,
        payload: { Students: parsed.data.students, Max_Gaps: parsed.data.maxGaps },
        comments: `Preset students-max-gaps-per-week (${parsed.data.students})`,
      },
    ];
  }
  return [
    {
      category: 'TIME',
      constraintType: 'ConstraintStudentsMaxGapsPerWeek',
      weightPercentage: parsed.data.weightPercentage,
      payload: { Max_Gaps: parsed.data.maxGaps },
      comments: 'Preset students-max-gaps-per-week (global)',
    },
  ];
}

export function expandConstraintPreset(
  presetId: string,
  params: Record<string, unknown>,
  context: { projectHours?: string[] } = {}
): PresetExpansionResult {
  const preset = PRESET_BY_ID.get(presetId as ConstraintPresetId);
  if (!preset) {
    return {
      ok: false,
      status: 404,
      error: `Unknown constraint preset "${presetId}"`,
    };
  }

  let built: ExpandedPresetConstraint[] | { error: string; details?: unknown };
  switch (preset.id) {
    case 'keep-day-free-for-students':
      built = buildKeepDayFree(params, context.projectHours ?? []);
      break;
    case 'no-back-to-back-building-changes':
      built = buildBuildingChanges(params);
      break;
    case 'reserve-rooms-for-activity-tag':
      built = buildReserveTagRooms(params);
      break;
    case 'teacher-max-daily-hours':
      built = buildTeacherMaxDaily(params);
      break;
    case 'students-max-gaps-per-week':
      built = buildStudentsMaxGaps(params);
      break;
  }

  if (!Array.isArray(built)) {
    return { ok: false, status: 400, error: built.error, details: built.details };
  }

  for (const item of built) {
    const check = validateConstraintPayload(item.constraintType, item.category, item.payload);
    if (!check.ok) {
      return {
        ok: false,
        status: 400,
        error: check.error,
        details: check.details,
      };
    }
  }

  return { ok: true, preset, constraints: built };
}
