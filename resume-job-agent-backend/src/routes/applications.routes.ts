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

// Requires auth + auto_apply consent; body: { jobId, resumeId? }
router.post(
  '/prepare',
  ref('POST /applications/prepare', { applicationId: 'uuid', status: 'prepared' }),
);
// Requires auth; params: { id }, body: { editedCoverLetter? }
router.post(
  '/:id/approve',
  ref('POST /applications/:id/approve', (req) => ({
    applicationId: req.params.id,
    status: 'approved',
    approvedAt: '2026-01-01T00:00:00.000Z',
  })),
);
// Requires auth + approval; params: { id } (submit only via apply link or Gmail OAuth)
router.post(
  '/:id/submit',
  ref('POST /applications/:id/submit', (req) => ({
    applicationId: req.params.id,
    status: 'submitted',
    mode: 'link',
    applyUrl: 'https://example.com/apply',
  })),
);
// Requires auth; query: { status?, page?, limit? }
router.get('/', ref('GET /applications', { applications: [], page: 1, total: 0 }));
// Requires auth; params: { id }, body: { status }
router.patch(
  '/:id/status',
  ref('PATCH /applications/:id/status', (req) => ({
    applicationId: req.params.id,
    status: 'interview',
  })),
);

export default router;
