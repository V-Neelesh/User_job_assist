import { z } from 'zod';

export const goalSchema = z.object({
  body: z.object({
    targetRole: z.string().trim().min(2, 'Target role is required'),
    location: z.string().trim().min(1, 'Location is required'),
    salaryMin: z.coerce
      .number()
      .min(0, 'Minimum salary cannot be negative')
      .optional(),
    experienceLevel: z.string().trim().min(1, 'Experience level is required'),
    jobType: z.string().trim().min(1).optional(),
  }),
});

export type GoalInput = z.infer<typeof goalSchema>['body'];
