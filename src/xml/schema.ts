import { z } from 'zod';

export const ActivityInputSchema = z.object({
  id: z.number().int().positive(),
  teacher: z.string().min(1).optional(),
  teachers: z.array(z.string().min(1)).optional(),
  subject: z.string().min(1),
  students: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  duration: z.number().int().positive().default(1),
  totalDuration: z.number().int().positive().optional(),
  active: z.boolean().default(true),
  activityGroupId: z.number().int().nonnegative().default(0),
});

export const FetInputSchema = z.object({
  institutionName: z.string().min(1).default('Default Institution'),
  comments: z.string().optional(),
  days: z.array(z.string().min(1)).min(1),
  hours: z.array(z.string().min(1)).min(1),
  subjects: z.array(z.string().min(1)).min(1),
  teachers: z.array(z.string().min(1)).default([]),
  students: z.array(z.string().min(1)).min(1),
  activities: z.array(ActivityInputSchema).min(1),
});

export type ActivityInput = z.infer<typeof ActivityInputSchema>;
export type FetInput = z.infer<typeof FetInputSchema>;
