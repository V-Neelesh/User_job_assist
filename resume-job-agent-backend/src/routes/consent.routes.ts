import { Router, type Request, type Response } from 'express';

const router = Router();

const ref = (route: string, data: unknown) => (_req: Request, res: Response) =>
  res.status(501).json({
    success: false,
    status: 'not_implemented',
    route,
    expectedResponse: { success: true, data },
  });

// Requires auth; body: { granted }
router.post(
  '/job-search',
  ref('POST /consent/job-search', {
    type: 'job_search',
    granted: true,
    timestamp: '2026-01-01T00:00:00.000Z',
  }),
);
// Requires auth; body: { granted, mode }
router.post(
  '/auto-apply',
  ref('POST /consent/auto-apply', {
    type: 'auto_apply',
    granted: true,
    mode: 'link',
    timestamp: '2026-01-01T00:00:00.000Z',
  }),
);

export default router;
