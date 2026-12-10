import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { chatSchema, runIdParamsSchema } from '../validators/agent.schema.js';
import { chat, getRun } from '../controllers/agent.controller.js';

const router = Router();

router.use(authenticate);
router.post('/chat', validate({ body: chatSchema }), chat);
router.get('/runs/:runId', validate({ params: runIdParamsSchema }), getRun);

export default router;
