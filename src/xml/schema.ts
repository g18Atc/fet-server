import { z } from 'zod';

export const JobIdParamSchema = z.string().uuid();
export const JobStatusSchema = z.enum(['PENDING', 'RUNNING', 'DONE', 'FAILED']);

export type JobStatus = z.infer<typeof JobStatusSchema>;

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
    institutionName: z.string().min(1).default('University'),
    timeLimitSeconds: z.number().int().min(5).max(300).default(45),
    days: z.array(z.string().min(1)).min(1),
    hours: z.array(z.string().min(1)).min(1),
    teachers: z.array(z.string().min(1)).min(1),
    subjects: z.array(z.string().min(1)).min(1),
    studentGroups: z.array(z.string().min(1)).min(1),
    rooms: z
      .array(
        z.object({
          name: z.string().min(1),
          capacity: z.number().int().positive(),
        })
      )
      .min(1),
    activities: z
      .array(
        z.object({
          id: z.number().int().positive(),
          teacher: z.string().min(1),
          subject: z.string().min(1),
          studentGroup: z.string().min(1),
          duration: z.number().int().positive().default(1),
          preferredRooms: z.array(z.string().min(1)).min(1).optional(),
        })
      )
      .min(1),
  })
  .superRefine((data, ctx) => {
    addUniqueIssues(data.days, ['days'], 'day', ctx);
    addUniqueIssues(data.hours, ['hours'], 'hour', ctx);
    const teacherSet = addUniqueIssues(data.teachers, ['teachers'], 'teacher', ctx);
    const subjectSet = addUniqueIssues(data.subjects, ['subjects'], 'subject', ctx);
    const groupSet = addUniqueIssues(data.studentGroups, ['studentGroups'], 'studentGroup', ctx);
    const roomSet = addUniqueIssues(
      data.rooms.map((r) => r.name),
      ['rooms'],
      'room',
      ctx
    );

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

      if (!teacherSet.has(act.teacher)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['activities', idx, 'teacher'],
          message: `Unknown teacher "${act.teacher}"`,
        });
      }

      if (!subjectSet.has(act.subject)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['activities', idx, 'subject'],
          message: `Unknown subject "${act.subject}"`,
        });
      }

      if (!groupSet.has(act.studentGroup)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['activities', idx, 'studentGroup'],
          message: `Unknown studentGroup "${act.studentGroup}"`,
        });
      }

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
  });

export type TimetablePayload = z.infer<typeof TimetablePayloadSchema>;
