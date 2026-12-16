import { Router, type Request, type Response } from 'express';

const router = Router();

const ref = (route: string, data: unknown) => (_req: Request, res: Response) =>
  res.status(501).json({
    success: false,
    status: 'not_implemented',
    route,
    expectedResponse: { success: true, data },
  });

// body: { email, password, name? }
router.post('/register', ref('POST /auth/register', { userId: 'uuid', email: 'user@example.com' }));
// body: { email, password }
router.post('/login', ref('POST /auth/login', { accessToken: 'jwt', expiresIn: '1h' }));

export default router;
