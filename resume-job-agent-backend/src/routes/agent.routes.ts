import { Router, type Request, type Response } from 'express';

const router = Router();

const ref = (route: string, data: unknown) => (_req: Request, res: Response) =>
  res.status(501).json({
    success: false,
    status: 'not_implemented',
    route,
    expectedResponse: { success: true, data },
  });

// Requires auth; body: { message, sessionId? }
router.post(
  '/chat',
  ref('POST /agent/chat', {
    reply: '',
    nextAction: 'ask_user',
    runId: 'uuid',
    sessionId: 'uuid',
  }),
);
// Requires auth; params: { runId: uuid }
router.get('/runs/:runId', (req: Request, res: Response) =>
  res.status(501).json({
    success: false,
    status: 'not_implemented',
    route: 'GET /agent/runs/:runId',
    expectedResponse: { success: true, data: { runId: req.params.runId, steps: [] } },
  }),
);

export default router;
