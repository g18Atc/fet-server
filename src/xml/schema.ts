import { z } from 'zod';

export const JobIdParamSchema = z.string().uuid();
export const JobStatusSchema = z.enum([
  'PENDING',
  'RUNNING',
  'DONE',
  'FAILED',
  'CANCELLED',
  'TIMEOUT',
]);
export const FetModeSchema = z.enum(['Official', 'Mornings-Afternoons', 'Block-Planning', 'Terms']);

export type JobStatus = z.infer<typeof JobStatusSchema>;
export type FetMode = z.infer<typeof FetModeSchema>;

export const RandomSeedSchema = z.object({
  s10: z.number().int().min(0),
  s11: z.number().int().min(0),
  s12: z.number().int().min(0),
  s20: z.number().int().min(0),
  s21: z.number().int().min(0),
  s22: z.number().int().min(0),
});

export const DayObjectSchema = z.object({
  name: z.string().min(1),
  longName: z.string().optional(),
});
export const DayInputSchema = z.union([z.string().min(1), DayObjectSchema]);

export const HourObjectSchema = z.object({
  name: z.string().min(1),
  longName: z.string().optional(),
});
export const HourInputSchema = z.union([z.string().min(1), HourObjectSchema]);

export const BuildingObjectSchema = z.object({
  name: z.string().min(1),
  longName: z.string().optional(),
  code: z.string().optional(),
  comments: z.string().optional(),
});
export const BuildingInputSchema = z.union([z.string().min(1), BuildingObjectSchema]);

export const SubjectObjectSchema = z.object({
  name: z.string().min(1),
  longName: z.string().optional(),
  code: z.string().optional(),
  comments: z.string().optional(),
});
export const SubjectInputSchema = z.union([z.string().min(1), SubjectObjectSchema]);

export const ActivityTagObjectSchema = z.object({
  name: z.string().min(1),
  longName: z.string().optional(),
  printable: z.boolean().default(true),
  comments: z.string().optional(),
});
export const ActivityTagInputSchema = z.union([z.string().min(1), ActivityTagObjectSchema]);

export const TeacherObjectSchema = z.object({
  name: z.string().min(1),
  longName: z.string().optional(),
  code: z.string().optional(),
  targetNumberOfHours: z.number().int().min(0).default(0),
  qualifiedSubjects: z.array(z.string().min(1)).default([]),
  comments: z.string().optional(),
});
export const TeacherInputSchema = z.union([z.string().min(1), TeacherObjectSchema]);

export const SubgroupInputSchema = z.object({
  name: z.string().min(1),
  longName: z.string().optional(),
  numberOfStudents: z.number().int().nonnegative().default(0),
  comments: z.string().optional(),
});

export const GroupInputSchema = z.object({
  name: z.string().min(1),
  longName: z.string().optional(),
  numberOfStudents: z.number().int().nonnegative().default(0),
  comments: z.string().optional(),
  subgroups: z.array(SubgroupInputSchema).default([]),
});

export const YearInputSchema = z.object({
  name: z.string().min(1),
  longName: z.string().optional(),
  numberOfStudents: z.number().int().nonnegative().default(0),
  comments: z.string().optional(),
  groups: z.array(GroupInputSchema).default([]),
});

export const RoomInputSchema = z.object({
  name: z.string().min(1),
  longName: z.string().optional(),
  code: z.string().optional(),
  building: z.string().min(1).optional(),
  capacity: z.number().int().positive(),
  virtual: z.boolean().default(false),
  setsOfRealRooms: z.array(z.array(z.string().min(1)).min(1)).default([]),
  comments: z.string().optional(),
});

export const ActivityInputSchema = z.object({
  id: z.number().int().positive(),
  teacher: z.string().min(1).optional(),
  teachers: z.array(z.string().min(1)).min(1).optional(),
  subject: z.string().min(1),
  activityTags: z.array(z.string().min(1)).default([]),
  studentGroup: z.string().min(1).optional(),
  students: z.array(z.string().min(1)).min(1).optional(),
  duration: z.number().int().positive().default(1),
  totalDuration: z.number().int().positive().optional(),
  activityGroupId: z.number().int().nonnegative().optional(),
  numberOfStudents: z.number().int().nonnegative().optional(),
  active: z.boolean().default(true),
  comments: z.string().optional(),
  preferredRooms: z.array(z.string().min(1)).min(1).optional(),
});

export const TimeSlotRefSchema = z.object({
  day: z.string().min(1),
  hour: z.string().min(1),
});

export const TimeConstraintsSchema = z.object({
  breakTimes: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        times: z.array(TimeSlotRefSchema).min(1),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  teacherNotAvailableTimes: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        teacher: z.string().min(1),
        times: z.array(TimeSlotRefSchema).min(1),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  teacherMaxHoursDaily: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        teacher: z.string().min(1),
        maxHoursDaily: z.number().int().positive(),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  teacherMinHoursDaily: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        teacher: z.string().min(1),
        minHoursDaily: z.number().int().positive(),
        allowEmptyDays: z.boolean().default(true),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  teacherMaxDaysPerWeek: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        teacher: z.string().min(1),
        maxDaysPerWeek: z.number().int().positive(),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  teacherMaxGapsPerWeek: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        teacher: z.string().min(1),
        maxGaps: z.number().int().nonnegative(),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  studentsSetNotAvailableTimes: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        students: z.string().min(1),
        times: z.array(TimeSlotRefSchema).min(1),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  studentsSetMaxHoursDaily: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        students: z.string().min(1),
        maxHoursDaily: z.number().int().positive(),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  studentsSetMaxGapsPerWeek: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        students: z.string().min(1),
        maxGaps: z.number().int().nonnegative(),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  minDaysBetweenActivities: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        activityIds: z.array(z.number().int().positive()).min(2),
        minDays: z.number().int().positive().default(1),
        consecutiveIfSameDay: z.boolean().default(false),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  activityPreferredStartingTime: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        activityId: z.number().int().positive(),
        preferredDay: z.string().min(1),
        preferredHour: z.string().min(1),
        permanentlyLocked: z.boolean().default(false),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  activityPreferredTimeSlots: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        activityId: z.number().int().positive(),
        slots: z.array(TimeSlotRefSchema).min(1),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  activitiesSameStartingTime: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        activityIds: z.array(z.number().int().positive()).min(2),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
});

export const SpaceConstraintsSchema = z.object({
  roomNotAvailableTimes: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        room: z.string().min(1),
        times: z.array(TimeSlotRefSchema).min(1),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  activityPreferredRooms: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        activityId: z.number().int().positive(),
        rooms: z.array(z.string().min(1)).min(1),
        permanentlyLocked: z.boolean().default(false),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  subjectPreferredRooms: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        subject: z.string().min(1),
        rooms: z.array(z.string().min(1)).min(1),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  activityTagPreferredRooms: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        activityTag: z.string().min(1),
        rooms: z.array(z.string().min(1)).min(1),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  subjectActivityTagPreferredRooms: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        subject: z.string().min(1),
        activityTag: z.string().min(1),
        rooms: z.array(z.string().min(1)).min(1),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  teacherHomeRooms: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        teacher: z.string().min(1),
        rooms: z.array(z.string().min(1)).min(1),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  studentsSetHomeRooms: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        students: z.string().min(1),
        rooms: z.array(z.string().min(1)).min(1),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  teacherMinGapsBetweenBuildingChanges: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        teacher: z.string().min(1),
        minGaps: z.number().int().nonnegative(),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
  studentsSetMinGapsBetweenBuildingChanges: z
    .array(
      z.object({
        weightPercentage: z.number().min(0).max(100).default(100),
        students: z.string().min(1),
        minGaps: z.number().int().nonnegative(),
        active: z.boolean().default(true),
        comments: z.string().optional(),
      })
    )
    .default([]),
});

export function itemName(entry: string | { name: string }): string {
  return typeof entry === 'string' ? entry : entry.name;
}

function addUniqueIssues(
  items: string[],
  pathPrefix: (string | number)[],
  label: string,
  ctx: z.RefinementCtx
): Set<string> {
  const seen = new Set<string>();
  items.forEach((value, idx) => {
    if (seen.has(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...pathPrefix, idx],
        message: `Duplicate ${label}: "${value}"`,
      });
    } else {
      seen.add(value);
    }
  });
  return seen;
}

export const TimetablePayloadSchema = z
  .object({
    mode: FetModeSchema.default('Official'),
    institutionName: z.string().min(1).default('University'),
    comments: z.string().optional(),
    timeLimitSeconds: z.number().int().min(5).max(600).default(45),
    randomSeed: RandomSeedSchema.optional(),
    days: z.array(DayInputSchema).min(1),
    hours: z.array(HourInputSchema).min(1),
    buildings: z.array(BuildingInputSchema).default([]),
    teachers: z.array(TeacherInputSchema).min(1),
    subjects: z.array(SubjectInputSchema).min(1),
    activityTags: z.array(ActivityTagInputSchema).default([]),
    studentGroups: z.array(z.string().min(1)).optional(),
    years: z.array(YearInputSchema).optional(),
    rooms: z.array(RoomInputSchema).min(1),
    activities: z.array(ActivityInputSchema).min(1),
    timeConstraints: TimeConstraintsSchema.optional(),
    spaceConstraints: SpaceConstraintsSchema.optional(),
  })
  .superRefine((data, ctx) => {
    const hasYears = (data.years?.length ?? 0) > 0;
    const hasLegacyGroups = (data.studentGroups?.length ?? 0) > 0;
    if (!hasYears && !hasLegacyGroups) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['studentGroups'],
        message: 'Provide at least one entry in years or studentGroups',
      });
    }

    const daySet = addUniqueIssues(data.days.map(itemName), ['days'], 'day', ctx);
    const hourSet = addUniqueIssues(data.hours.map(itemName), ['hours'], 'hour', ctx);
    const buildingSet = addUniqueIssues(
      data.buildings.map(itemName),
      ['buildings'],
      'building',
      ctx
    );
    const teacherSet = addUniqueIssues(data.teachers.map(itemName), ['teachers'], 'teacher', ctx);
    const subjectSet = addUniqueIssues(data.subjects.map(itemName), ['subjects'], 'subject', ctx);
    const tagSet = addUniqueIssues(
      data.activityTags.map(itemName),
      ['activityTags'],
      'activityTag',
      ctx
    );
    const roomSet = addUniqueIssues(
      data.rooms.map((r) => r.name),
      ['rooms'],
      'room',
      ctx
    );

    const realRoomSet = new Set(data.rooms.filter((r) => !r.virtual).map((r) => r.name));

    const studentSet = new Set<string>();
    if (data.studentGroups) {
      data.studentGroups.forEach((name, idx) => {
        if (studentSet.has(name)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['studentGroups', idx],
            message: `Duplicate studentGroup: "${name}"`,
          });
        } else {
          studentSet.add(name);
        }
      });
    }
    if (data.years) {
      data.years.forEach((yr, yIdx) => {
        if (studentSet.has(yr.name)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['years', yIdx, 'name'],
            message: `Duplicate student set name: "${yr.name}"`,
          });
        } else {
          studentSet.add(yr.name);
        }
        yr.groups.forEach((grp, gIdx) => {
          if (studentSet.has(grp.name)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['years', yIdx, 'groups', gIdx, 'name'],
              message: `Duplicate student set name: "${grp.name}"`,
            });
          } else {
            studentSet.add(grp.name);
          }
          grp.subgroups.forEach((sub, sIdx) => {
            if (studentSet.has(sub.name)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['years', yIdx, 'groups', gIdx, 'subgroups', sIdx, 'name'],
                message: `Duplicate student set name: "${sub.name}"`,
              });
            } else {
              studentSet.add(sub.name);
            }
          });
        });
      });
    }

    data.teachers.forEach((t, idx) => {
      if (typeof t !== 'string') {
        t.qualifiedSubjects.forEach((subj, qIdx) => {
          if (!subjectSet.has(subj)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['teachers', idx, 'qualifiedSubjects', qIdx],
              message: `Unknown qualifiedSubject "${subj}"`,
            });
          }
        });
      }
    });

    data.rooms.forEach((r, idx) => {
      if (r.building && !buildingSet.has(r.building)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rooms', idx, 'building'],
          message: `Unknown building "${r.building}"`,
        });
      }
      if (r.virtual) {
        if (r.setsOfRealRooms.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['rooms', idx, 'setsOfRealRooms'],
            message: `Virtual room "${r.name}" must specify at least one set in setsOfRealRooms`,
          });
        }
        r.setsOfRealRooms.forEach((set, sIdx) => {
          set.forEach((realName, rIdx) => {
            if (!realRoomSet.has(realName)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['rooms', idx, 'setsOfRealRooms', sIdx, rIdx],
                message: `Virtual room "${r.name}" references unknown or non-real room "${realName}"`,
              });
            }
          });
        });
      }
    });

    const activityIds = new Set<number>();
    data.activities.forEach((act, idx) => {
      if (activityIds.has(act.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['activities', idx, 'id'],
          message: `Duplicate activity id: ${act.id}`,
        });
      } else {
        activityIds.add(act.id);
      }

      const actTeachers = act.teachers ?? (act.teacher ? [act.teacher] : []);
      if (actTeachers.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['activities', idx, 'teacher'],
          message: 'Activity must specify teacher or teachers',
        });
      }
      actTeachers.forEach((tName, tIdx) => {
        if (!teacherSet.has(tName)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['activities', idx, act.teachers ? 'teachers' : 'teacher', ...(act.teachers ? [tIdx] : [])],
            message: `Unknown teacher "${tName}"`,
          });
        }
      });

      if (!subjectSet.has(act.subject)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['activities', idx, 'subject'],
          message: `Unknown subject "${act.subject}"`,
        });
      }

      act.activityTags.forEach((tag, tagIdx) => {
        if (!tagSet.has(tag)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['activities', idx, 'activityTags', tagIdx],
            message: `Unknown activityTag "${tag}"`,
          });
        }
      });

      const actStudents = act.students ?? (act.studentGroup ? [act.studentGroup] : []);
      if (actStudents.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['activities', idx, 'studentGroup'],
          message: 'Activity must specify studentGroup or students',
        });
      }
      actStudents.forEach((sName, sIdx) => {
        if (!studentSet.has(sName)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['activities', idx, act.students ? 'students' : 'studentGroup', ...(act.students ? [sIdx] : [])],
            message: `Unknown student set "${sName}"`,
          });
        }
      });

      if (act.duration > data.hours.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['activities', idx, 'duration'],
          message: `Activity duration (${act.duration}) exceeds available hours per day (${data.hours.length})`,
        });
      }

      if (act.preferredRooms) {
        act.preferredRooms.forEach((roomName, rIdx) => {
          if (!roomSet.has(roomName)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['activities', idx, 'preferredRooms', rIdx],
              message: `Unknown preferred room "${roomName}"`,
            });
          }
        });
      }
    });

    const checkSlot = (slot: { day: string; hour: string }, path: (string | number)[]) => {
      if (!daySet.has(slot.day)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...path, 'day'],
          message: `Unknown day "${slot.day}"`,
        });
      }
      if (!hourSet.has(slot.hour)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...path, 'hour'],
          message: `Unknown hour "${slot.hour}"`,
        });
      }
    };

    const tc = data.timeConstraints;
    if (tc) {
      tc.breakTimes.forEach((c, i) =>
        c.times.forEach((t, ti) => checkSlot(t, ['timeConstraints', 'breakTimes', i, 'times', ti]))
      );
      tc.teacherNotAvailableTimes.forEach((c, i) => {
        if (!teacherSet.has(c.teacher)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeConstraints', 'teacherNotAvailableTimes', i, 'teacher'],
            message: `Unknown teacher "${c.teacher}"`,
          });
        }
        c.times.forEach((t, ti) =>
          checkSlot(t, ['timeConstraints', 'teacherNotAvailableTimes', i, 'times', ti])
        );
      });
      tc.teacherMaxHoursDaily.forEach((c, i) => {
        if (!teacherSet.has(c.teacher)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeConstraints', 'teacherMaxHoursDaily', i, 'teacher'],
            message: `Unknown teacher "${c.teacher}"`,
          });
        }
      });
      tc.teacherMinHoursDaily.forEach((c, i) => {
        if (!teacherSet.has(c.teacher)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeConstraints', 'teacherMinHoursDaily', i, 'teacher'],
            message: `Unknown teacher "${c.teacher}"`,
          });
        }
      });
      tc.teacherMaxDaysPerWeek.forEach((c, i) => {
        if (!teacherSet.has(c.teacher)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeConstraints', 'teacherMaxDaysPerWeek', i, 'teacher'],
            message: `Unknown teacher "${c.teacher}"`,
          });
        }
      });
      tc.teacherMaxGapsPerWeek.forEach((c, i) => {
        if (!teacherSet.has(c.teacher)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeConstraints', 'teacherMaxGapsPerWeek', i, 'teacher'],
            message: `Unknown teacher "${c.teacher}"`,
          });
        }
      });
      tc.studentsSetNotAvailableTimes.forEach((c, i) => {
        if (!studentSet.has(c.students)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeConstraints', 'studentsSetNotAvailableTimes', i, 'students'],
            message: `Unknown student set "${c.students}"`,
          });
        }
        c.times.forEach((t, ti) =>
          checkSlot(t, ['timeConstraints', 'studentsSetNotAvailableTimes', i, 'times', ti])
        );
      });
      tc.studentsSetMaxHoursDaily.forEach((c, i) => {
        if (!studentSet.has(c.students)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeConstraints', 'studentsSetMaxHoursDaily', i, 'students'],
            message: `Unknown student set "${c.students}"`,
          });
        }
      });
      tc.studentsSetMaxGapsPerWeek.forEach((c, i) => {
        if (!studentSet.has(c.students)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeConstraints', 'studentsSetMaxGapsPerWeek', i, 'students'],
            message: `Unknown student set "${c.students}"`,
          });
        }
      });
      tc.minDaysBetweenActivities.forEach((c, i) => {
        c.activityIds.forEach((aid, ai) => {
          if (!activityIds.has(aid)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['timeConstraints', 'minDaysBetweenActivities', i, 'activityIds', ai],
              message: `Unknown activityId ${aid}`,
            });
          }
        });
      });
      tc.activityPreferredStartingTime.forEach((c, i) => {
        if (!activityIds.has(c.activityId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeConstraints', 'activityPreferredStartingTime', i, 'activityId'],
            message: `Unknown activityId ${c.activityId}`,
          });
        }
        checkSlot(
          { day: c.preferredDay, hour: c.preferredHour },
          ['timeConstraints', 'activityPreferredStartingTime', i]
        );
      });
      tc.activityPreferredTimeSlots.forEach((c, i) => {
        if (!activityIds.has(c.activityId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['timeConstraints', 'activityPreferredTimeSlots', i, 'activityId'],
            message: `Unknown activityId ${c.activityId}`,
          });
        }
        c.slots.forEach((s, si) =>
          checkSlot(s, ['timeConstraints', 'activityPreferredTimeSlots', i, 'slots', si])
        );
      });
      tc.activitiesSameStartingTime.forEach((c, i) => {
        c.activityIds.forEach((aid, ai) => {
          if (!activityIds.has(aid)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['timeConstraints', 'activitiesSameStartingTime', i, 'activityIds', ai],
              message: `Unknown activityId ${aid}`,
            });
          }
        });
      });
    }

    const sc = data.spaceConstraints;
    if (sc) {
      const checkRooms = (rooms: string[], path: (string | number)[]) => {
        rooms.forEach((rName, ri) => {
          if (!roomSet.has(rName)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...path, ri],
              message: `Unknown room "${rName}"`,
            });
          }
        });
      };

      sc.roomNotAvailableTimes.forEach((c, i) => {
        if (!roomSet.has(c.room)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spaceConstraints', 'roomNotAvailableTimes', i, 'room'],
            message: `Unknown room "${c.room}"`,
          });
        }
        c.times.forEach((t, ti) =>
          checkSlot(t, ['spaceConstraints', 'roomNotAvailableTimes', i, 'times', ti])
        );
      });
      sc.activityPreferredRooms.forEach((c, i) => {
        if (!activityIds.has(c.activityId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spaceConstraints', 'activityPreferredRooms', i, 'activityId'],
            message: `Unknown activityId ${c.activityId}`,
          });
        }
        checkRooms(c.rooms, ['spaceConstraints', 'activityPreferredRooms', i, 'rooms']);
      });
      sc.subjectPreferredRooms.forEach((c, i) => {
        if (!subjectSet.has(c.subject)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spaceConstraints', 'subjectPreferredRooms', i, 'subject'],
            message: `Unknown subject "${c.subject}"`,
          });
        }
        checkRooms(c.rooms, ['spaceConstraints', 'subjectPreferredRooms', i, 'rooms']);
      });
      sc.activityTagPreferredRooms.forEach((c, i) => {
        if (!tagSet.has(c.activityTag)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spaceConstraints', 'activityTagPreferredRooms', i, 'activityTag'],
            message: `Unknown activityTag "${c.activityTag}"`,
          });
        }
        checkRooms(c.rooms, ['spaceConstraints', 'activityTagPreferredRooms', i, 'rooms']);
      });
      sc.subjectActivityTagPreferredRooms.forEach((c, i) => {
        if (!subjectSet.has(c.subject)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spaceConstraints', 'subjectActivityTagPreferredRooms', i, 'subject'],
            message: `Unknown subject "${c.subject}"`,
          });
        }
        if (!tagSet.has(c.activityTag)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spaceConstraints', 'subjectActivityTagPreferredRooms', i, 'activityTag'],
            message: `Unknown activityTag "${c.activityTag}"`,
          });
        }
        checkRooms(c.rooms, ['spaceConstraints', 'subjectActivityTagPreferredRooms', i, 'rooms']);
      });
      sc.teacherHomeRooms.forEach((c, i) => {
        if (!teacherSet.has(c.teacher)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spaceConstraints', 'teacherHomeRooms', i, 'teacher'],
            message: `Unknown teacher "${c.teacher}"`,
          });
        }
        checkRooms(c.rooms, ['spaceConstraints', 'teacherHomeRooms', i, 'rooms']);
      });
      sc.studentsSetHomeRooms.forEach((c, i) => {
        if (!studentSet.has(c.students)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spaceConstraints', 'studentsSetHomeRooms', i, 'students'],
            message: `Unknown student set "${c.students}"`,
          });
        }
        checkRooms(c.rooms, ['spaceConstraints', 'studentsSetHomeRooms', i, 'rooms']);
      });
      sc.teacherMinGapsBetweenBuildingChanges.forEach((c, i) => {
        if (!teacherSet.has(c.teacher)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spaceConstraints', 'teacherMinGapsBetweenBuildingChanges', i, 'teacher'],
            message: `Unknown teacher "${c.teacher}"`,
          });
        }
      });
      sc.studentsSetMinGapsBetweenBuildingChanges.forEach((c, i) => {
        if (!studentSet.has(c.students)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['spaceConstraints', 'studentsSetMinGapsBetweenBuildingChanges', i, 'students'],
            message: `Unknown student set "${c.students}"`,
          });
        }
      });
    }
  });

export type TimetablePayload = z.infer<typeof TimetablePayloadSchema>;
