import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { goalSchema } from '../validators/profile.schema.js';
import { createGoal, getProfile } from '../controllers/profile.controller.js';

const router = Router();

router.use(authenticate);
router.post('/goal', validate({ body: goalSchema }), createGoal);
router.get('/', getProfile);

export default router;
