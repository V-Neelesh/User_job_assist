import { Router } from 'express';
import {
  approve,
  list,
  prepare,
  submit,
  updateStatus,
} from '../controllers/applications.controller.ts';
import { authenticate } from '../middleware/auth.ts';
import { requireApproval } from '../middleware/requireApproval.ts';
import { requireConsent } from '../middleware/requireConsent.ts';
import { validate } from '../middleware/validate.ts';
import {
  applicationIdSchema,
  applicationsQuerySchema,
  approveApplicationSchema,
  prepareApplicationSchema,
  updateApplicationStatusSchema,
} from '../schema/applications.schema.ts';

const router = Router();

router.use(authenticate);
// Application preparation requires explicit auto_apply consent.
router.post(
  '/prepare',
  requireConsent('auto_apply'),
  validate(prepareApplicationSchema),
  prepare,
);
router.post('/:id/approve', validate(approveApplicationSchema), approve);
// Submission requires explicit user approval first; never stores third-party job-site passwords.
router.post('/:id/submit', validate(applicationIdSchema), requireApproval, submit);
router.get('/', validate(applicationsQuerySchema), list);
router.patch('/:id/status', validate(updateApplicationStatusSchema), updateStatus);

export default router;
