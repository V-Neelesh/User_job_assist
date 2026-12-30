import { Router } from 'express';
import {
  chat,
  deleteSession,
  getRun,
  getSession,
  listSessions,
} from '../controllers/agent.controller.ts';
import { authenticate } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  chatSchema,
  runIdSchema,
  sessionIdSchema,
} from '../schema/agent.schema.ts';

const router = Router();

router.use(authenticate);
router.post('/chat', validate(chatSchema), chat);
router.get('/runs/:runId', validate(runIdSchema), getRun);
router.get('/sessions', listSessions);
router.get('/sessions/:sessionId', validate(sessionIdSchema), getSession);
router.delete('/sessions/:sessionId', validate(sessionIdSchema), deleteSession);

export default router;
