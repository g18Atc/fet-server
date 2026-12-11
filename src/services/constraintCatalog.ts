import { z } from 'zod';

export type FetMode = 'Official' | 'Mornings-Afternoons' | 'Block-Planning' | 'Terms';
export type ConstraintCategory = 'TIME' | 'SPACE';

export interface ConstraintFieldDescriptor {
  name: string;
  label: string;
  type:
    | 'string'
    | 'integer'
    | 'number'
    | 'boolean'
    | 'slot_list'
    | 'string_list'
    | 'int_list'
    | 'entity_ref';
  required: boolean;
  entityType?:
    | 'teacher'
    | 'students'
    | 'room'
    | 'building'
    | 'subject'
    | 'activityTag'
    | 'activity'
    | 'day'
    | 'hour';
  min?: number;
  max?: number;
  description?: string;
}

export interface ConstraintCatalogEntry {
  type: string;
  category: ConstraintCategory;
  scope: string;
  modes: FetMode[];
  label: string;
  description: string;
  requiredFields: string[];
  fields: ConstraintFieldDescriptor[];
}

const ALL_MODES: FetMode[] = ['Official', 'Mornings-Afternoons', 'Block-Planning', 'Terms'];

const fStr = (
  name: string,
  label: string,
  required = true,
  entityType?: ConstraintFieldDescriptor['entityType']
): ConstraintFieldDescriptor => ({
  name,
  label,
  type: entityType ? 'entity_ref' : 'string',
  required,
  ...(entityType ? { entityType } : {}),
});

const fInt = (
  name: string,
  label: string,
  min = 0,
  max?: number,
  required = true
): ConstraintFieldDescriptor => ({
  name,
  label,
  type: 'integer',
  required,
  min,
  ...(max !== undefined ? { max } : {}),
});

const fBool = (name: string, label: string, required = true): ConstraintFieldDescriptor => ({
  name,
  label,
  type: 'boolean',
  required,
});

const fSlots = (name: string, label: string, required = true): ConstraintFieldDescriptor => ({
  name,
  label,
  type: 'slot_list',
  required,
});

const fStrList = (
  name: string,
  label: string,
  entityType?: ConstraintFieldDescriptor['entityType'],
  required = true
): ConstraintFieldDescriptor => ({
  name,
  label,
  type: 'string_list',
  required,
  ...(entityType ? { entityType } : {}),
});

const fIntList = (
  name: string,
  label: string,
  entityType?: ConstraintFieldDescriptor['entityType'],
  required = true
): ConstraintFieldDescriptor => ({
  name,
  label,
  type: 'int_list',
  required,
  ...(entityType ? { entityType } : {}),
});

function entry(
  category: ConstraintCategory,
  type: string,
  scope: string,
  label: string,
  description: string,
  fields: ConstraintFieldDescriptor[],
  modes: FetMode[] = ALL_MODES
): ConstraintCatalogEntry {
  return {
    type,
    category,
    scope,
    modes,
    label,
    description,
    requiredFields: fields.filter((f) => f.required).map((f) => f.name),
    fields,
  };
}

export const FET_CONSTRAINT_CATALOG: ConstraintCatalogEntry[] = [
  // ===================== TIME CONSTRAINTS (35) =====================
  entry('TIME', 'ConstraintBasicCompulsoryTime', 'global', 'Basic Compulsory Time', 'Prevents double-booking of teachers and student sets.', []),
  entry('TIME', 'ConstraintBreakTimes', 'global', 'Break Times', 'Marks global break time slots where no activities may be scheduled.', [
    fInt('Number_of_Break_Times', 'Number of Break Times', 0),
    fSlots('Break_Time', 'Break Slots'),
  ]),
  entry('TIME', 'ConstraintTeacherNotAvailableTimes', 'teacher', 'Teacher Not Available Times', 'Blocks specific day/hour slots for a teacher.', [
    fStr('Teacher', 'Teacher', true, 'teacher'),
    fInt('Number_of_Not_Available_Times', 'Number of Unavailable Slots', 0),
    fSlots('Not_Available_Time', 'Unavailable Slots'),
  ]),
  entry('TIME', 'ConstraintTeacherMaxHoursDaily', 'teacher', 'Teacher Max Hours Daily', 'Limits maximum teaching hours per day for a teacher.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Maximum_Hours_Daily', 'Maximum Hours Daily', 1),
  ]),
  entry('TIME', 'ConstraintTeacherMinHoursDaily', 'teacher', 'Teacher Min Hours Daily', 'Requires minimum teaching hours on working days for a teacher.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Minimum_Hours_Daily', 'Minimum Hours Daily', 1),
    fBool('Allow_Empty_Days', 'Allow Empty Days'),
  ]),
  entry('TIME', 'ConstraintTeacherMaxHoursContinuously', 'teacher', 'Teacher Max Hours Continuously', 'Limits consecutive teaching hours without a break for a teacher.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Maximum_Hours_Continuously', 'Max Consecutive Hours', 1),
  ]),
  entry('TIME', 'ConstraintTeacherMaxDaysPerWeek', 'teacher', 'Teacher Max Days Per Week', 'Limits total teaching days per week for a teacher.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Max_Days_Per_Week', 'Max Days Per Week', 1),
  ]),
  entry('TIME', 'ConstraintTeacherMinDaysPerWeek', 'teacher', 'Teacher Min Days Per Week', 'Requires minimum teaching days per week for a teacher.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Min_Days_Per_Week', 'Min Days Per Week', 1),
  ]),
  entry('TIME', 'ConstraintTeacherMaxGapsPerWeek', 'teacher', 'Teacher Max Gaps Per Week', 'Limits idle gap hours per week for a teacher.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Max_Gaps', 'Max Gaps Per Week', 0),
  ]),
  entry('TIME', 'ConstraintTeacherMaxGapsPerDay', 'teacher', 'Teacher Max Gaps Per Day', 'Limits idle gap hours per day for a teacher.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Max_Gaps', 'Max Gaps Per Day', 0),
  ]),
  entry('TIME', 'ConstraintTeacherMaxSpanPerDay', 'teacher', 'Teacher Max Span Per Day', 'Limits span from first to last hour on a day for a teacher.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Max_Span', 'Max Span Hours', 1),
  ]),
  entry('TIME', 'ConstraintTeacherMinRestingHours', 'teacher', 'Teacher Min Resting Hours', 'Requires minimum resting hours between days for a teacher.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Minimum_Resting_Hours', 'Min Resting Hours', 1),
    fBool('Circular', 'Circular Week', false),
  ]),
  entry('TIME', 'ConstraintTeachersMaxHoursDaily', 'global', 'All Teachers Max Hours Daily', 'Limits maximum daily hours for all teachers.', [
    fInt('Maximum_Hours_Daily', 'Maximum Hours Daily', 1),
  ]),
  entry('TIME', 'ConstraintTeachersMaxGapsPerWeek', 'global', 'All Teachers Max Gaps Per Week', 'Limits weekly idle gaps for all teachers.', [
    fInt('Max_Gaps', 'Max Gaps Per Week', 0),
  ]),
  entry('TIME', 'ConstraintTeachersMaxDaysPerWeek', 'global', 'All Teachers Max Days Per Week', 'Limits weekly working days for all teachers.', [
    fInt('Max_Days_Per_Week', 'Max Days Per Week', 1),
  ]),
  entry('TIME', 'ConstraintStudentsSetNotAvailableTimes', 'students', 'Students Set Not Available Times', 'Blocks specific day/hour slots for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Number_of_Not_Available_Times', 'Number of Unavailable Slots', 0),
    fSlots('Not_Available_Time', 'Unavailable Slots'),
  ]),
  entry('TIME', 'ConstraintStudentsSetMaxHoursDaily', 'students', 'Students Set Max Hours Daily', 'Limits maximum daily hours for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Maximum_Hours_Daily', 'Maximum Hours Daily', 1),
  ]),
  entry('TIME', 'ConstraintStudentsSetMinHoursDaily', 'students', 'Students Set Min Hours Daily', 'Requires minimum daily hours for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Minimum_Hours_Daily', 'Minimum Hours Daily', 1),
    fBool('Allow_Empty_Days', 'Allow Empty Days'),
  ]),
  entry('TIME', 'ConstraintStudentsSetMaxHoursContinuously', 'students', 'Students Set Max Hours Continuously', 'Limits consecutive hours for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Maximum_Hours_Continuously', 'Max Consecutive Hours', 1),
  ]),
  entry('TIME', 'ConstraintStudentsSetMaxDaysPerWeek', 'students', 'Students Set Max Days Per Week', 'Limits attendance days per week for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Max_Days_Per_Week', 'Max Days Per Week', 1),
  ]),
  entry('TIME', 'ConstraintStudentsSetMaxGapsPerWeek', 'students', 'Students Set Max Gaps Per Week', 'Limits weekly idle gaps for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Max_Gaps', 'Max Gaps Per Week', 0),
  ]),
  entry('TIME', 'ConstraintStudentsSetMaxGapsPerDay', 'students', 'Students Set Max Gaps Per Day', 'Limits daily idle gaps for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Max_Gaps', 'Max Gaps Per Day', 0),
  ]),
  entry('TIME', 'ConstraintStudentsSetEarlyMaxBeginningsAtSecondHour', 'students', 'Students Set Max Beginnings At Second Hour', 'Limits how often a student set starts at the second hour.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Max_Beginnings_At_Second_Hour', 'Max Beginnings At Second Hour', 0),
  ]),
  entry('TIME', 'ConstraintStudentsMaxHoursDaily', 'global', 'All Students Max Hours Daily', 'Limits maximum daily hours across all student sets.', [
    fInt('Maximum_Hours_Daily', 'Maximum Hours Daily', 1),
  ]),
  entry('TIME', 'ConstraintStudentsMaxGapsPerWeek', 'global', 'All Students Max Gaps Per Week', 'Limits weekly idle gaps across all student sets.', [
    fInt('Max_Gaps', 'Max Gaps Per Week', 0),
  ]),
  entry('TIME', 'ConstraintMinDaysBetweenActivities', 'activities', 'Min Days Between Activities', 'Separates split subactivities across distinct days.', [
    fBool('Consecutive_If_Same_Day', 'Consecutive If Same Day'),
    fInt('Number_of_Activities', 'Number of Activities', 2),
    fIntList('Activity_Id', 'Activity IDs', 'activity'),
    fInt('MinDays', 'Minimum Days', 1),
  ]),
  entry('TIME', 'ConstraintMaxDaysBetweenActivities', 'activities', 'Max Days Between Activities', 'Caps day spread between related activities.', [
    fInt('Number_of_Activities', 'Number of Activities', 2),
    fIntList('Activity_Id', 'Activity IDs', 'activity'),
    fInt('MaxDays', 'Maximum Days', 1),
  ]),
  entry('TIME', 'ConstraintActivityPreferredStartingTime', 'activity', 'Activity Preferred Starting Time', 'Pins an activity to a specific day and hour.', [
    fInt('Activity_Id', 'Activity ID', 1),
    fStr('Preferred_Day', 'Preferred Day', true, 'day'),
    fStr('Preferred_Hour', 'Preferred Hour', true, 'hour'),
    fBool('Permanently_Locked', 'Permanently Locked'),
  ]),
  entry('TIME', 'ConstraintActivityPreferredTimeSlots', 'activity', 'Activity Preferred Time Slots', 'Restricts an activity to a set of allowed day/hour slots.', [
    fInt('Activity_Id', 'Activity ID', 1),
    fInt('Number_of_Preferred_Time_Slots', 'Number of Preferred Slots', 1),
    fSlots('Preferred_Time_Slot', 'Preferred Time Slots'),
  ]),
  entry('TIME', 'ConstraintActivitiesSameStartingTime', 'activities', 'Activities Same Starting Time', 'Synchronizes activities to start at the exact same day and hour.', [
    fInt('Number_of_Activities', 'Number of Activities', 2),
    fIntList('Activity_Id', 'Activity IDs', 'activity'),
  ]),
  entry('TIME', 'ConstraintActivitiesSameStartingDay', 'activities', 'Activities Same Starting Day', 'Schedules selected activities on the same day.', [
    fInt('Number_of_Activities', 'Number of Activities', 2),
    fIntList('Activity_Id', 'Activity IDs', 'activity'),
  ]),
  entry('TIME', 'ConstraintActivitiesSameStartingHour', 'activities', 'Activities Same Starting Hour', 'Schedules selected activities at the same hour across days.', [
    fInt('Number_of_Activities', 'Number of Activities', 2),
    fIntList('Activity_Id', 'Activity IDs', 'activity'),
  ]),
  entry('TIME', 'ConstraintTwoActivitiesConsecutive', 'activities', 'Two Activities Consecutive', 'Places two activities immediately back-to-back on the same day.', [
    fInt('First_Activity_Id', 'First Activity ID', 1),
    fInt('Second_Activity_Id', 'Second Activity ID', 1),
  ]),
  entry('TIME', 'ConstraintTwoActivitiesOrdered', 'activities', 'Two Activities Ordered', 'Requires first activity to precede second activity.', [
    fInt('First_Activity_Id', 'First Activity ID', 1),
    fInt('Second_Activity_Id', 'Second Activity ID', 1),
  ]),
  entry('TIME', 'ConstraintActivitiesNotOverlapping', 'activities', 'Activities Not Overlapping', 'Prevents selected activities from overlapping in time.', [
    fInt('Number_of_Activities', 'Number of Activities', 2),
    fIntList('Activity_Id', 'Activity IDs', 'activity'),
  ]),
  entry('TIME', 'ConstraintTeacherMaxMorningsPerWeek', 'teacher', 'Teacher Max Mornings Per Week', 'Limits morning sessions per week in Mornings-Afternoons mode.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Max_Mornings_Per_Week', 'Max Mornings Per Week', 0),
  ], ['Mornings-Afternoons']),
  entry('TIME', 'ConstraintTeacherMaxAfternoonsPerWeek', 'teacher', 'Teacher Max Afternoons Per Week', 'Limits afternoon sessions per week in Mornings-Afternoons mode.', [
    fStr('Teacher_Name', 'Teacher Name', true, 'teacher'),
    fInt('Max_Afternoons_Per_Week', 'Max Afternoons Per Week', 0),
  ], ['Mornings-Afternoons']),
  entry('TIME', 'ConstraintActivitiesOccupyMaxDifferentTerms', 'activities', 'Activities Occupy Max Different Terms', 'Caps distinct terms occupied by selected activities in Terms mode.', [
    fInt('Number_of_Activities', 'Number of Activities', 1),
    fIntList('Activity_Id', 'Activity IDs', 'activity'),
    fInt('Max_Number_of_Different_Terms', 'Max Different Terms', 1),
  ], ['Terms']),
  entry('TIME', 'ConstraintMaxTeachersInBlock', 'global', 'Max Teachers In Block', 'Caps concurrent teachers in Block-Planning mode.', [
    fInt('Max_Number_of_Teachers', 'Max Teachers', 1),
  ], ['Block-Planning']),

  // ===================== SPACE CONSTRAINTS (21) =====================
  entry('SPACE', 'ConstraintBasicCompulsorySpace', 'global', 'Basic Compulsory Space', 'Ensures rooms are not double-booked.', []),
  entry('SPACE', 'ConstraintRoomNotAvailableTimes', 'room', 'Room Not Available Times', 'Blocks specific day/hour slots for a room.', [
    fStr('Room', 'Room', true, 'room'),
    fInt('Number_of_Not_Available_Times', 'Number of Unavailable Slots', 0),
    fSlots('Not_Available_Time', 'Unavailable Slots'),
  ]),
  entry('SPACE', 'ConstraintActivityPreferredRoom', 'activity', 'Activity Preferred Room', 'Pins an activity to a specific room.', [
    fInt('Activity_Id', 'Activity ID', 1),
    fStr('Room', 'Room', true, 'room'),
    fBool('Permanently_Locked', 'Permanently Locked'),
  ]),
  entry('SPACE', 'ConstraintActivityPreferredRooms', 'activity', 'Activity Preferred Rooms', 'Restricts an activity to a set of candidate rooms.', [
    fInt('Activity_Id', 'Activity ID', 1),
    fInt('Number_of_Preferred_Rooms', 'Number of Preferred Rooms', 1),
    fStrList('Preferred_Room', 'Preferred Rooms', 'room'),
  ]),
  entry('SPACE', 'ConstraintSubjectPreferredRoom', 'subject', 'Subject Preferred Room', 'Assigns a preferred room for all activities of a subject.', [
    fStr('Subject', 'Subject', true, 'subject'),
    fStr('Room', 'Room', true, 'room'),
  ]),
  entry('SPACE', 'ConstraintSubjectPreferredRooms', 'subject', 'Subject Preferred Rooms', 'Assigns candidate rooms for all activities of a subject.', [
    fStr('Subject', 'Subject', true, 'subject'),
    fInt('Number_of_Preferred_Rooms', 'Number of Preferred Rooms', 1),
    fStrList('Preferred_Room', 'Preferred Rooms', 'room'),
  ]),
  entry('SPACE', 'ConstraintActivityTagPreferredRoom', 'activityTag', 'Activity Tag Preferred Room', 'Assigns a preferred room for activities carrying an activity tag.', [
    fStr('Activity_Tag', 'Activity Tag', true, 'activityTag'),
    fStr('Room', 'Room', true, 'room'),
  ]),
  entry('SPACE', 'ConstraintActivityTagPreferredRooms', 'activityTag', 'Activity Tag Preferred Rooms', 'Assigns candidate rooms for activities carrying an activity tag.', [
    fStr('Activity_Tag', 'Activity Tag', true, 'activityTag'),
    fInt('Number_of_Preferred_Rooms', 'Number of Preferred Rooms', 1),
    fStrList('Preferred_Room', 'Preferred Rooms', 'room'),
  ]),
  entry('SPACE', 'ConstraintSubjectActivityTagPreferredRoom', 'subject+tag', 'Subject + Tag Preferred Room', 'Assigns a room for a subject and activity tag pair.', [
    fStr('Subject', 'Subject', true, 'subject'),
    fStr('Activity_Tag', 'Activity Tag', true, 'activityTag'),
    fStr('Room', 'Room', true, 'room'),
  ]),
  entry('SPACE', 'ConstraintSubjectActivityTagPreferredRooms', 'subject+tag', 'Subject + Tag Preferred Rooms', 'Assigns candidate rooms for a subject and activity tag pair.', [
    fStr('Subject', 'Subject', true, 'subject'),
    fStr('Activity_Tag', 'Activity Tag', true, 'activityTag'),
    fInt('Number_of_Preferred_Rooms', 'Number of Preferred Rooms', 1),
    fStrList('Preferred_Room', 'Preferred Rooms', 'room'),
  ]),
  entry('SPACE', 'ConstraintTeacherHomeRoom', 'teacher', 'Teacher Home Room', 'Assigns a default home room for a teacher.', [
    fStr('Teacher', 'Teacher', true, 'teacher'),
    fStr('Room', 'Room', true, 'room'),
  ]),
  entry('SPACE', 'ConstraintTeacherHomeRooms', 'teacher', 'Teacher Home Rooms', 'Assigns candidate home rooms for a teacher.', [
    fStr('Teacher', 'Teacher', true, 'teacher'),
    fInt('Number_of_Preferred_Rooms', 'Number of Preferred Rooms', 1),
    fStrList('Preferred_Room', 'Preferred Rooms', 'room'),
  ]),
  entry('SPACE', 'ConstraintStudentsSetHomeRoom', 'students', 'Students Set Home Room', 'Assigns a default home room for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fStr('Room', 'Room', true, 'room'),
  ]),
  entry('SPACE', 'ConstraintStudentsSetHomeRooms', 'students', 'Students Set Home Rooms', 'Assigns candidate home rooms for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Number_of_Preferred_Rooms', 'Number of Preferred Rooms', 1),
    fStrList('Preferred_Room', 'Preferred Rooms', 'room'),
  ]),
  entry('SPACE', 'ConstraintTeacherMinGapsBetweenBuildingChanges', 'teacher', 'Teacher Min Gaps Between Building Changes', 'Requires minimum gap hours when a teacher changes buildings.', [
    fStr('Teacher', 'Teacher', true, 'teacher'),
    fInt('Min_Gaps_Between_Building_Changes', 'Min Gaps Between Building Changes', 0),
  ]),
  entry('SPACE', 'ConstraintTeacherMaxBuildingChangesPerDay', 'teacher', 'Teacher Max Building Changes Per Day', 'Limits daily building changes for a teacher.', [
    fStr('Teacher', 'Teacher', true, 'teacher'),
    fInt('Max_Building_Changes_Per_Day', 'Max Building Changes Per Day', 0),
  ]),
  entry('SPACE', 'ConstraintTeacherMaxBuildingChangesPerWeek', 'teacher', 'Teacher Max Building Changes Per Week', 'Limits weekly building changes for a teacher.', [
    fStr('Teacher', 'Teacher', true, 'teacher'),
    fInt('Max_Building_Changes_Per_Week', 'Max Building Changes Per Week', 0),
  ]),
  entry('SPACE', 'ConstraintStudentsSetMinGapsBetweenBuildingChanges', 'students', 'Students Set Min Gaps Between Building Changes', 'Requires minimum gap hours when students change buildings.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Min_Gaps_Between_Building_Changes', 'Min Gaps Between Building Changes', 0),
  ]),
  entry('SPACE', 'ConstraintStudentsSetMaxBuildingChangesPerDay', 'students', 'Students Set Max Building Changes Per Day', 'Limits daily building changes for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Max_Building_Changes_Per_Day', 'Max Building Changes Per Day', 0),
  ]),
  entry('SPACE', 'ConstraintStudentsSetMaxBuildingChangesPerWeek', 'students', 'Students Set Max Building Changes Per Week', 'Limits weekly building changes for a student set.', [
    fStr('Students', 'Student Set', true, 'students'),
    fInt('Max_Building_Changes_Per_Week', 'Max Building Changes Per Week', 0),
  ]),
  entry('SPACE', 'ConstraintActivitiesSameRoomIfConsecutive', 'activities', 'Activities Same Room If Consecutive', 'Keeps consecutive activities in the same room.', [
    fInt('Number_of_Activities', 'Number of Activities', 2),
    fIntList('Activity_Id', 'Activity IDs', 'activity'),
  ]),
];

const CATALOG_BY_TYPE = new Map(FET_CONSTRAINT_CATALOG.map((item) => [item.type, item]));

const SlotSchema = z.object({
  Day: z.string().min(1),
  Hour: z.string().min(1),
});

function fieldToZod(field: ConstraintFieldDescriptor): z.ZodTypeAny {
  let base: z.ZodTypeAny;
  switch (field.type) {
    case 'integer': {
      let num = z.number().int();
      if (field.min !== undefined) num = num.min(field.min);
      if (field.max !== undefined) num = num.max(field.max);
      base = num;
      break;
    }
    case 'number': {
      let num = z.number();
      if (field.min !== undefined) num = num.min(field.min);
      if (field.max !== undefined) num = num.max(field.max);
      base = num;
      break;
    }
    case 'boolean':
      base = z.boolean();
      break;
    case 'slot_list':
      base = z.union([SlotSchema, z.array(SlotSchema)]);
      break;
    case 'string_list':
      base = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);
      break;
    case 'int_list':
      base = z.union([z.number().int().positive(), z.array(z.number().int().positive()).min(1)]);
      break;
    default:
      base = z.string().min(1);
  }
  return field.required ? base : base.optional();
}

const VALIDATOR_CACHE = new Map<string, z.ZodObject<Record<string, z.ZodTypeAny>>>();

export function getConstraintPayloadValidator(constraintType: string) {
  const cached = VALIDATOR_CACHE.get(constraintType);
  if (cached) return cached;
  const spec = CATALOG_BY_TYPE.get(constraintType);
  if (!spec) return null;

  const shape: Record<string, z.ZodTypeAny> = {};
  for (const field of spec.fields) {
    shape[field.name] = fieldToZod(field);
  }
  const schema = z.object(shape).strict();
  VALIDATOR_CACHE.set(constraintType, schema);
  return schema;
}

export function validateConstraintPayload(
  constraintType: string,
  category: ConstraintCategory | undefined,
  payload: Record<string, unknown>
):
  | { ok: true }
  | { ok: false; error: string; expectedFields?: string[]; details?: unknown } {
  const spec = CATALOG_BY_TYPE.get(constraintType);
  if (!spec) {
    return { ok: true };
  }
  if (category && spec.category !== category) {
    return {
      ok: false,
      error: `Constraint "${constraintType}" belongs to category ${spec.category}, not ${category}`,
      expectedFields: spec.fields.map((f) => f.name),
    };
  }
  const validator = getConstraintPayloadValidator(constraintType)!;
  const parsed = validator.safeParse(payload);
  if (!parsed.success) {
    return {
      ok: false,
      error: `Invalid payload for ${constraintType}; expected XML keys: ${spec.fields.map((f) => f.name).join(', ') || '(none)'}`,
      expectedFields: spec.fields.map((f) => f.name),
      details: parsed.error.flatten(),
    };
  }
  return { ok: true };
}
