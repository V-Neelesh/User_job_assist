import { z } from 'zod';

const applicationIdParams = z.object({
  id: z.string().uuid('Invalid application id'),
});

export const prepareApplicationSchema = z.object({
  body: z.object({
    jobId: z.string().trim().min(1, 'Job id is required'),
    resumeId: z.string().uuid('Invalid resume id').optional(),
    coverLetter: z.string().trim().min(1).optional(),
  }),
});

export const applicationIdSchema = z.object({
  params: applicationIdParams,
});

export const approveApplicationSchema = z.object({
  params: applicationIdParams,
  body: z.object({
    editedCoverLetter: z.string().trim().min(1).optional(),
  }),
});

export const applicationsQuerySchema = z.object({
  query: z.object({
    status: z
      .enum([
        'prepared',
        'approved',
        'submitted',
        'interview',
        'rejected',
        'offer',
        'withdrawn',
      ])
      .optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
});

export const updateApplicationStatusSchema = z.object({
  params: applicationIdParams,
  body: z.object({
    status: z.enum(['interview', 'rejected', 'offer', 'withdrawn']),
  }),
});

export type PrepareApplicationInput = z.infer<
  typeof prepareApplicationSchema
>['body'];
export type ApproveApplicationInput = z.infer<
  typeof approveApplicationSchema
>['body'];
export type ApplicationsQuery = z.infer<
  typeof applicationsQuerySchema
>['query'];
export type UpdateApplicationStatusInput = z.infer<
  typeof updateApplicationStatusSchema
>['body'];
