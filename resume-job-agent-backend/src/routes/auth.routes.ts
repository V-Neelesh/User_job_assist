import { Router } from 'express';
import { validate } from '../middleware/validate.ts';
import * as authSchema from '../validators/auth.schema.ts';
import { register, login } from '../controllers/auth.controller.ts';

const router = Router();

router.post('/register', validate({ body: authSchema.registerSchema }), register);
router.post('/login', validate({ body: authSchema.loginSchema }), login);

export default router;
