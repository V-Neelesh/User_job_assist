import { Router, type Request, type Response } from 'express';

const router = Router();

const ref =
  (route: string, data: ((req: Request) => unknown) | Record<string, unknown>) =>
  (req: Request, res: Response) =>
    res.status(501).json({
      success: false,
      status: 'not_implemented',
      route,
      expectedResponse: {
        success: true,
        data: typeof data === 'function' ? data(req) : data,
      },
    });

// Requires auth + job_search consent; body: { keywords?, location?, remoteOnly?, limit? }
router.post('/search', ref('POST /jobs/search', { found: 0, saved: 0 }));
// Requires auth; query: { page?, limit?, minScore? }
router.get('/matches', ref('GET /jobs/matches', { jobs: [], page: 1, total: 0 }));
// Requires auth; params: { jobId }
router.get('/:jobId', ref('GET /jobs/:jobId', { job: {} }));
// Requires auth; params: { jobId }, body: { resumeId? }
router.post(
  '/:jobId/tailor',
  ref('POST /jobs/:jobId/tailor', { tailoredResumeId: 'uuid', coverLetter: '' }),
);

export default router;
