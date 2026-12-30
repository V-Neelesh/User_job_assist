import { z } from 'zod';

export const searchJobsSchema = z.object({
  body: z.object({
    keywords: z.array(z.string().trim().min(1)).optional(),
    location: z.string().trim().min(1).optional(),
    remoteOnly: z.boolean().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
});

export const matchesQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    minScore: z.coerce.number().min(0).max(100).optional(),
  }),
});

export const jobIdSchema = z.object({
  params: z.object({
    jobId: z.string().trim().min(1, 'Job id is required'),
  }),
});

export const tailorJobSchema = z.object({
  params: z.object({
    jobId: z.string().trim().min(1, 'Job id is required'),
  }),
  body: z.object({
    resumeId: z.string().uuid('Invalid resume id').optional(),
  }),
});

export type SearchJobsInput = z.infer<typeof searchJobsSchema>['body'];
export type MatchesQuery = z.infer<typeof matchesQuerySchema>['query'];
export type TailorJobInput = z.infer<typeof tailorJobSchema>['body'];
