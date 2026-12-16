import { Router, type Request, type Response } from 'express';

const router = Router();

const ref = (route: string, data: unknown) => (_req: Request, res: Response) =>
  res.status(501).json({
    success: false,
    status: 'not_implemented',
    route,
    expectedResponse: { success: true, data },
  });

// Requires auth; body: { targetRole, location, salaryMin?, experienceLevel, jobType? }
router.post('/goal', ref('POST /profile/goal', { profile: {} }));
// Requires auth
router.get('/', ref('GET /profile', { profile: {} }));

export default router;
