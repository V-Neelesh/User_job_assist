import { z } from 'zod';

export const jobSearchConsentSchema = z.object({
  body: z.object({
    granted: z.boolean(),
  }),
});

export const autoApplyConsentSchema = z.object({
  body: z.object({
    granted: z.boolean(),
    mode: z.enum(['link', 'gmail']).default('link'),
  }),
});

export type JobSearchConsentInput = z.infer<
  typeof jobSearchConsentSchema
>['body'];
export type AutoApplyConsentInput = z.infer<
  typeof autoApplyConsentSchema
>['body'];
