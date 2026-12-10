import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import * as authSchema from '../validators/auth.schema.js';
import { register, login } from '../controllers/auth.controller.js';

const router = Router();

router.post('/register', validate({ body: authSchema.registerSchema }), register);
router.post('/login', validate({ body: authSchema.loginSchema }), login);

export default router;
