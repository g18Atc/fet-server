import { z } from 'zod';

export const TimetablePayloadSchema = z.object({
  institutionName: z.string().min(1).default('University'),
  days: z.array(z.string().min(1)).min(1),
  hours: z.array(z.string().min(1)).min(1),
  teachers: z.array(z.string().min(1)).min(1),
  subjects: z.array(z.string().min(1)).min(1),
  studentGroups: z.array(z.string().min(1)).min(1),
  rooms: z.array(z.object({ name: z.string().min(1), capacity: z.number().int().positive() })).min(1),
  activities: z.array(
    z.object({
      id: z.number().int().positive(),
      teacher: z.string().min(1),
      subject: z.string().min(1),
      studentGroup: z.string().min(1),
      duration: z.number().int().positive().default(1),
    })
  ).min(1),
});

export type TimetablePayload = z.infer<typeof TimetablePayloadSchema>;
