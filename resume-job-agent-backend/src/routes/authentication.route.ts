import { Router } from 'express';
import {
  deleteMe,
  getMe,
  login,
  register,
} from '../controllers/auth.controller.ts';
import { authenticate } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import { loginSchema, registerSchema } from '../schema/auth.shema.ts';

const router = Router();

router.post('/register', validate(registerSchema), register);
router.post('/login', validate(loginSchema), login);
router.get('/me', authenticate, getMe);
router.delete('/me', authenticate, deleteMe);

export default router;
