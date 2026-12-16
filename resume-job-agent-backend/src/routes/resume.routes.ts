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

// Requires auth; multipart field: resume (PDF/DOCX, max 5 MB)
router.post(
  '/upload',
  ref('POST /resume/upload', {
    resumeId: 'uuid',
    parsed: { name: '', skills: [], experience: [], education: [], projects: [] },
  }),
);
// Requires auth; params: { id: uuid }
router.get(
  '/:id',
  ref('GET /resume/:id', (req) => ({
    resumeId: req.params.id,
    version: 1,
    source: 'upload',
    parsed: {},
  })),
);
// Requires auth; params: { id: uuid }
router.post(
  '/:id/analyze',
  ref('POST /resume/:id/analyze', { fitScore: 0, strengths: [], gaps: [] }),
);
// Requires auth; params: { id: uuid }
router.get('/:id/questions', ref('GET /resume/:id/questions', { questions: [] }));
// Requires auth; params: { id: uuid }, body: { answers: [{ id, answer }] }
router.post('/:id/answers', ref('POST /resume/:id/answers', { saved: true }));
// Requires auth; params: { id: uuid } (rewrites must use only original resume + user answers)
router.post(
  '/:id/rewrite',
  ref('POST /resume/:id/rewrite', { newResumeId: 'uuid', changesSummary: [] }),
);
// Requires auth; params: { id: uuid }
router.get('/:id/versions', ref('GET /resume/:id/versions', { versions: [] }));
// Requires auth; params: { id: uuid }, query: { format?: 'pdf' | 'docx' }
router.get('/:id/download', ref('GET /resume/:id/download', { file: 'stream' }));

export default router;
