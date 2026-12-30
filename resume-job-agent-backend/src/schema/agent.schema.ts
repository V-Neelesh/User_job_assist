import { z } from 'zod';

export const chatSchema = z.object({
  body: z.object({
    message: z.string().trim().min(1, 'Message is required').max(4000),
    sessionId: z.string().uuid('Invalid session id').optional(),
    resumeId: z.string().uuid('Invalid resume id').optional(),
  }),
});

export const runIdSchema = z.object({
  params: z.object({
    runId: z.string().uuid('Invalid run id'),
  }),
});

export const sessionIdSchema = z.object({
  params: z.object({
    sessionId: z.string().uuid('Invalid session id'),
  }),
});

export type ChatInput = z.infer<typeof chatSchema>['body'];
