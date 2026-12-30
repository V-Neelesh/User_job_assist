import { z } from 'zod';

const idParams = z.object({
  id: z.string().uuid('Invalid resume id'),
});

export const resumeIdSchema = z.object({
  params: idParams,
});

export const saveAnswersSchema = z.object({
  params: idParams,
  body: z.object({
    answers: z
      .array(
        z.object({
          id: z.string().trim().min(1, 'Answer id is required'),
          answer: z.string(),
        }),
      )
      .min(1, 'At least one answer is required'),
  }),
});

export const downloadResumeSchema = z.object({
  params: idParams,
  query: z.object({
    format: z.enum(['pdf', 'docx']).default('pdf'),
  }),
});

export type SaveAnswersInput = z.infer<typeof saveAnswersSchema>['body'];
export type DownloadResumeQuery = z.infer<typeof downloadResumeSchema>['query'];
