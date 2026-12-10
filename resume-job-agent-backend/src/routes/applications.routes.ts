import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireConsent } from '../middleware/requireConsent.js';
import { requireApproval } from '../middleware/requireApproval.js';
import { validate } from '../middleware/validate.js';
import {
  prepareSchema,
  applicationIdParamsSchema,
  approveSchema,
  applicationsQuerySchema,
  statusSchema,
} from '../validators/applications.schema.js';
import { prepare, approve, submit, list, updateStatus } from '../controllers/applications.controller.js';

const router = Router();

router.use(authenticate);
// Application preparation must be blocked until auto_apply consent is granted.
router.post('/prepare', requireConsent('auto_apply'), validate({ body: prepareSchema }), prepare);
router.post('/:id/approve', validate({ params: applicationIdParamsSchema, body: approveSchema }), approve);
// Submission must run only after approval; enforcement is a placeholder for the owner.
router.post('/:id/submit', validate({ params: applicationIdParamsSchema }), requireApproval, submit);
router.get('/', validate({ query: applicationsQuerySchema }), list);
router.patch('/:id/status', validate({ params: applicationIdParamsSchema, body: statusSchema }), updateStatus);

export default router;
