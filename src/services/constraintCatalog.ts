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

const fSlots = (name: string, label: string): ConstraintFieldDescriptor => ({
  name,
  label,
  type: 'slot_list',
  required: true,
});

const fStrList = (
  name: string,
  label: string,
  entityType?: ConstraintFieldDescriptor['entityType']
): ConstraintFieldDescriptor => ({
  name,
  label,
  type: 'string_list',
  required: true,
  ...(entityType ? { entityType } : {}),
});

const fIntList = (
  name: string,
  label: string,
  entityType?: ConstraintFieldDescriptor['entityType']
): ConstraintFieldDescriptor => ({
  name,
  label,
  type: 'int_list',
  required: true,
  ...(entityType ? { entityType } : {}),
});

const TEACHER = fStr('Teacher', 'Teacher', true, 'teacher');
const TEACHER_NAME = fStr('Teacher_Name', 'Teacher Name', true, 'teacher');
const STUDENTS = fStr('Students', 'Student Set', true, 'students');
const ROOM = fStr('Room', 'Room', true, 'room');
const SUBJECT = fStr('Subject', 'Subject', true, 'subject');
const TAG = fStr('Activity_Tag', 'Activity Tag', true, 'activityTag');
const ACT_ID = fInt('Activity_Id', 'Activity ID', 1);
const ACT_PAIR = [fInt('First_Activity_Id', 'First Activity ID', 1), fInt('Second_Activity_Id', 'Second Activity ID', 1)];
const ACT_LIST = [fInt('Number_of_Activities', 'Number of Activities', 2), fIntList('Activity_Id', 'Activity IDs', 'activity')];
const PREF_ROOMS = [fInt('Number_of_Preferred_Rooms', 'Number of Preferred Rooms', 1), fStrList('Preferred_Room', 'Preferred Rooms', 'room')];

type RawSpec = [ConstraintCategory, string, string, string, string, ConstraintFieldDescriptor[], FetMode[]?];

const RAW_SPECS: RawSpec[] = [
  ['TIME', 'ConstraintBasicCompulsoryTime', 'global', 'Basic Compulsory Time', 'Prevents double-booking of teachers and student sets.', []],
  ['TIME', 'ConstraintBreakTimes', 'global', 'Break Times', 'Marks global break time slots.', [fInt('Number_of_Break_Times', 'Number of Break Times', 0), fSlots('Break_Time', 'Break Slots')]],
  ['TIME', 'ConstraintTeacherNotAvailableTimes', 'teacher', 'Teacher Not Available Times', 'Blocks specific slots for a teacher.', [TEACHER, fInt('Number_of_Not_Available_Times', 'Unavailable Slot Count', 0), fSlots('Not_Available_Time', 'Unavailable Slots')]],
  ['TIME', 'ConstraintTeacherMaxHoursDaily', 'teacher', 'Teacher Max Hours Daily', 'Limits maximum daily hours for a teacher.', [TEACHER_NAME, fInt('Maximum_Hours_Daily', 'Maximum Hours Daily', 1)]],
  ['TIME', 'ConstraintTeacherMinHoursDaily', 'teacher', 'Teacher Min Hours Daily', 'Requires minimum daily hours for a teacher.', [TEACHER_NAME, fInt('Minimum_Hours_Daily', 'Minimum Hours Daily', 1), fBool('Allow_Empty_Days', 'Allow Empty Days')]],
  ['TIME', 'ConstraintTeacherMaxHoursContinuously', 'teacher', 'Teacher Max Hours Continuously', 'Limits consecutive hours for a teacher.', [TEACHER_NAME, fInt('Maximum_Hours_Continuously', 'Max Consecutive Hours', 1)]],
  ['TIME', 'ConstraintTeacherMaxDaysPerWeek', 'teacher', 'Teacher Max Days Per Week', 'Limits teaching days per week for a teacher.', [TEACHER_NAME, fInt('Max_Days_Per_Week', 'Max Days Per Week', 1)]],
  ['TIME', 'ConstraintTeacherMinDaysPerWeek', 'teacher', 'Teacher Min Days Per Week', 'Requires minimum teaching days per week for a teacher.', [TEACHER_NAME, fInt('Min_Days_Per_Week', 'Min Days Per Week', 1)]],
  ['TIME', 'ConstraintTeacherMaxGapsPerWeek', 'teacher', 'Teacher Max Gaps Per Week', 'Limits weekly idle gaps for a teacher.', [TEACHER_NAME, fInt('Max_Gaps', 'Max Gaps Per Week', 0)]],
  ['TIME', 'ConstraintTeacherMaxGapsPerDay', 'teacher', 'Teacher Max Gaps Per Day', 'Limits daily idle gaps for a teacher.', [TEACHER_NAME, fInt('Max_Gaps', 'Max Gaps Per Day', 0)]],
  ['TIME', 'ConstraintTeacherMaxSpanPerDay', 'teacher', 'Teacher Max Span Per Day', 'Limits daily span for a teacher.', [TEACHER_NAME, fInt('Max_Span', 'Max Span Hours', 1)]],
  ['TIME', 'ConstraintTeacherMinRestingHours', 'teacher', 'Teacher Min Resting Hours', 'Requires minimum resting hours between days.', [TEACHER_NAME, fInt('Minimum_Resting_Hours', 'Min Resting Hours', 1), fBool('Circular', 'Circular Week', false)]],
  ['TIME', 'ConstraintTeachersMaxHoursDaily', 'global', 'All Teachers Max Hours Daily', 'Limits daily hours for all teachers.', [fInt('Maximum_Hours_Daily', 'Maximum Hours Daily', 1)]],
  ['TIME', 'ConstraintTeachersMaxGapsPerWeek', 'global', 'All Teachers Max Gaps Per Week', 'Limits weekly gaps for all teachers.', [fInt('Max_Gaps', 'Max Gaps Per Week', 0)]],
  ['TIME', 'ConstraintTeachersMaxDaysPerWeek', 'global', 'All Teachers Max Days Per Week', 'Limits weekly days for all teachers.', [fInt('Max_Days_Per_Week', 'Max Days Per Week', 1)]],
  ['TIME', 'ConstraintStudentsSetNotAvailableTimes', 'students', 'Students Set Not Available Times', 'Blocks specific slots for a student set.', [STUDENTS, fInt('Number_of_Not_Available_Times', 'Unavailable Slot Count', 0), fSlots('Not_Available_Time', 'Unavailable Slots')]],
  ['TIME', 'ConstraintStudentsSetMaxHoursDaily', 'students', 'Students Set Max Hours Daily', 'Limits daily hours for a student set.', [STUDENTS, fInt('Maximum_Hours_Daily', 'Maximum Hours Daily', 1)]],
  ['TIME', 'ConstraintStudentsSetMinHoursDaily', 'students', 'Students Set Min Hours Daily', 'Requires minimum daily hours for a student set.', [STUDENTS, fInt('Minimum_Hours_Daily', 'Minimum Hours Daily', 1), fBool('Allow_Empty_Days', 'Allow Empty Days')]],
  ['TIME', 'ConstraintStudentsSetMaxHoursContinuously', 'students', 'Students Set Max Hours Continuously', 'Limits consecutive hours for a student set.', [STUDENTS, fInt('Maximum_Hours_Continuously', 'Max Consecutive Hours', 1)]],
  ['TIME', 'ConstraintStudentsSetMaxDaysPerWeek', 'students', 'Students Set Max Days Per Week', 'Limits attendance days per week.', [STUDENTS, fInt('Max_Days_Per_Week', 'Max Days Per Week', 1)]],
  ['TIME', 'ConstraintStudentsSetMaxGapsPerWeek', 'students', 'Students Set Max Gaps Per Week', 'Limits weekly idle gaps for a student set.', [STUDENTS, fInt('Max_Gaps', 'Max Gaps Per Week', 0)]],
  ['TIME', 'ConstraintStudentsSetMaxGapsPerDay', 'students', 'Students Set Max Gaps Per Day', 'Limits daily idle gaps for a student set.', [STUDENTS, fInt('Max_Gaps', 'Max Gaps Per Day', 0)]],
  ['TIME', 'ConstraintStudentsSetEarlyMaxBeginningsAtSecondHour', 'students', 'Students Set Max Beginnings At Second Hour', 'Limits second-hour starts for a student set.', [STUDENTS, fInt('Max_Beginnings_At_Second_Hour', 'Max Beginnings At Second Hour', 0)]],
  ['TIME', 'ConstraintStudentsMaxHoursDaily', 'global', 'All Students Max Hours Daily', 'Limits daily hours for all student sets.', [fInt('Maximum_Hours_Daily', 'Maximum Hours Daily', 1)]],
  ['TIME', 'ConstraintStudentsMaxGapsPerWeek', 'global', 'All Students Max Gaps Per Week', 'Limits weekly gaps for all student sets.', [fInt('Max_Gaps', 'Max Gaps Per Week', 0)]],
  ['TIME', 'ConstraintMinDaysBetweenActivities', 'activities', 'Min Days Between Activities', 'Separates split subactivities across days.', [fBool('Consecutive_If_Same_Day', 'Consecutive If Same Day'), ...ACT_LIST, fInt('MinDays', 'Minimum Days', 1)]],
  ['TIME', 'ConstraintMaxDaysBetweenActivities', 'activities', 'Max Days Between Activities', 'Caps day spread between activities.', [...ACT_LIST, fInt('MaxDays', 'Maximum Days', 1)]],
  ['TIME', 'ConstraintActivityPreferredStartingTime', 'activity', 'Activity Preferred Starting Time', 'Pins an activity to a day and hour.', [ACT_ID, fStr('Preferred_Day', 'Preferred Day', true, 'day'), fStr('Preferred_Hour', 'Preferred Hour', true, 'hour'), fBool('Permanently_Locked', 'Permanently Locked')]],
  ['TIME', 'ConstraintActivityPreferredTimeSlots', 'activity', 'Activity Preferred Time Slots', 'Restricts an activity to allowed slots.', [ACT_ID, fInt('Number_of_Preferred_Time_Slots', 'Preferred Slot Count', 1), fSlots('Preferred_Time_Slot', 'Preferred Time Slots')]],
  ['TIME', 'ConstraintActivitiesSameStartingTime', 'activities', 'Activities Same Starting Time', 'Starts activities at the same day and hour.', ACT_LIST],
  ['TIME', 'ConstraintActivitiesSameStartingDay', 'activities', 'Activities Same Starting Day', 'Schedules activities on the same day.', ACT_LIST],
  ['TIME', 'ConstraintActivitiesSameStartingHour', 'activities', 'Activities Same Starting Hour', 'Schedules activities at the same hour.', ACT_LIST],
  ['TIME', 'ConstraintTwoActivitiesConsecutive', 'activities', 'Two Activities Consecutive', 'Places two activities back-to-back.', ACT_PAIR],
  ['TIME', 'ConstraintTwoActivitiesOrdered', 'activities', 'Two Activities Ordered', 'Orders first activity before second.', ACT_PAIR],
  ['TIME', 'ConstraintActivitiesNotOverlapping', 'activities', 'Activities Not Overlapping', 'Prevents activities from overlapping in time.', ACT_LIST],
  ['TIME', 'ConstraintTeacherMaxMorningsPerWeek', 'teacher', 'Teacher Max Mornings Per Week', 'Limits morning sessions per week.', [TEACHER_NAME, fInt('Max_Mornings_Per_Week', 'Max Mornings Per Week', 0)], ['Mornings-Afternoons']],
  ['TIME', 'ConstraintTeacherMaxAfternoonsPerWeek', 'teacher', 'Teacher Max Afternoons Per Week', 'Limits afternoon sessions per week.', [TEACHER_NAME, fInt('Max_Afternoons_Per_Week', 'Max Afternoons Per Week', 0)], ['Mornings-Afternoons']],
  ['TIME', 'ConstraintActivitiesOccupyMaxDifferentTerms', 'activities', 'Activities Occupy Max Different Terms', 'Caps distinct terms for activities.', [fInt('Number_of_Activities', 'Number of Activities', 1), fIntList('Activity_Id', 'Activity IDs', 'activity'), fInt('Max_Number_of_Different_Terms', 'Max Different Terms', 1)], ['Terms']],
  ['TIME', 'ConstraintMaxTeachersInBlock', 'global', 'Max Teachers In Block', 'Caps concurrent teachers in Block-Planning.', [fInt('Max_Number_of_Teachers', 'Max Teachers', 1)], ['Block-Planning']],
  ['SPACE', 'ConstraintBasicCompulsorySpace', 'global', 'Basic Compulsory Space', 'Ensures rooms are not double-booked.', []],
  ['SPACE', 'ConstraintRoomNotAvailableTimes', 'room', 'Room Not Available Times', 'Blocks specific slots for a room.', [ROOM, fInt('Number_of_Not_Available_Times', 'Unavailable Slot Count', 0), fSlots('Not_Available_Time', 'Unavailable Slots')]],
  ['SPACE', 'ConstraintActivityPreferredRoom', 'activity', 'Activity Preferred Room', 'Pins an activity to a specific room.', [ACT_ID, ROOM, fBool('Permanently_Locked', 'Permanently Locked')]],
  ['SPACE', 'ConstraintActivityPreferredRooms', 'activity', 'Activity Preferred Rooms', 'Restricts an activity to candidate rooms.', [ACT_ID, ...PREF_ROOMS]],
  ['SPACE', 'ConstraintSubjectPreferredRoom', 'subject', 'Subject Preferred Room', 'Assigns a room for a subject.', [SUBJECT, ROOM]],
  ['SPACE', 'ConstraintSubjectPreferredRooms', 'subject', 'Subject Preferred Rooms', 'Assigns candidate rooms for a subject.', [SUBJECT, ...PREF_ROOMS]],
  ['SPACE', 'ConstraintActivityTagPreferredRoom', 'activityTag', 'Activity Tag Preferred Room', 'Assigns a room for an activity tag.', [TAG, ROOM]],
  ['SPACE', 'ConstraintActivityTagPreferredRooms', 'activityTag', 'Activity Tag Preferred Rooms', 'Assigns candidate rooms for an activity tag.', [TAG, ...PREF_ROOMS]],
  ['SPACE', 'ConstraintSubjectActivityTagPreferredRoom', 'subject+tag', 'Subject + Tag Preferred Room', 'Assigns a room for subject and tag.', [SUBJECT, TAG, ROOM]],
  ['SPACE', 'ConstraintSubjectActivityTagPreferredRooms', 'subject+tag', 'Subject + Tag Preferred Rooms', 'Assigns candidate rooms for subject and tag.', [SUBJECT, TAG, ...PREF_ROOMS]],
  ['SPACE', 'ConstraintTeacherHomeRoom', 'teacher', 'Teacher Home Room', 'Assigns a default home room for a teacher.', [TEACHER, ROOM]],
  ['SPACE', 'ConstraintTeacherHomeRooms', 'teacher', 'Teacher Home Rooms', 'Assigns candidate home rooms for a teacher.', [TEACHER, ...PREF_ROOMS]],
  ['SPACE', 'ConstraintStudentsSetHomeRoom', 'students', 'Students Set Home Room', 'Assigns a default home room for students.', [STUDENTS, ROOM]],
  ['SPACE', 'ConstraintStudentsSetHomeRooms', 'students', 'Students Set Home Rooms', 'Assigns candidate home rooms for students.', [STUDENTS, ...PREF_ROOMS]],
  ['SPACE', 'ConstraintTeacherMinGapsBetweenBuildingChanges', 'teacher', 'Teacher Min Gaps Between Building Changes', 'Minimum gaps for teacher building changes.', [TEACHER, fInt('Min_Gaps_Between_Building_Changes', 'Min Gaps Between Building Changes', 0)]],
  ['SPACE', 'ConstraintTeacherMaxBuildingChangesPerDay', 'teacher', 'Teacher Max Building Changes Per Day', 'Limits daily teacher building changes.', [TEACHER, fInt('Max_Building_Changes_Per_Day', 'Max Building Changes Per Day', 0)]],
  ['SPACE', 'ConstraintTeacherMaxBuildingChangesPerWeek', 'teacher', 'Teacher Max Building Changes Per Week', 'Limits weekly teacher building changes.', [TEACHER, fInt('Max_Building_Changes_Per_Week', 'Max Building Changes Per Week', 0)]],
  ['SPACE', 'ConstraintStudentsSetMinGapsBetweenBuildingChanges', 'students', 'Students Set Min Gaps Between Building Changes', 'Minimum gaps for student building changes.', [STUDENTS, fInt('Min_Gaps_Between_Building_Changes', 'Min Gaps Between Building Changes', 0)]],
  ['SPACE', 'ConstraintStudentsSetMaxBuildingChangesPerDay', 'students', 'Students Set Max Building Changes Per Day', 'Limits daily student building changes.', [STUDENTS, fInt('Max_Building_Changes_Per_Day', 'Max Building Changes Per Day', 0)]],
  ['SPACE', 'ConstraintStudentsSetMaxBuildingChangesPerWeek', 'students', 'Students Set Max Building Changes Per Week', 'Limits weekly student building changes.', [STUDENTS, fInt('Max_Building_Changes_Per_Week', 'Max Building Changes Per Week', 0)]],
  ['SPACE', 'ConstraintActivitiesSameRoomIfConsecutive', 'activities', 'Activities Same Room If Consecutive', 'Keeps consecutive activities in one room.', ACT_LIST],
];

export const FET_CONSTRAINT_CATALOG: ConstraintCatalogEntry[] = RAW_SPECS.map(
  ([category, type, scope, label, description, fields, modes]) => ({
    type,
    category,
    scope,
    modes: modes ?? ALL_MODES,
    label,
    description,
    requiredFields: fields.filter((f) => f.required).map((f) => f.name),
    fields,
  })
);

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
