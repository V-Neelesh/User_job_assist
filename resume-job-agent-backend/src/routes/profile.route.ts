import { Router } from 'express';
import { createGoal, getProfile } from '../controllers/profile.controller.ts';
import { authenticate } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import { goalSchema } from '../schema/profile.schema.ts';

const router = Router();

router.use(authenticate);
router.post('/goal', validate(goalSchema), createGoal);
router.get('/', getProfile);
router.get('/goal', getProfile);

export default router;
