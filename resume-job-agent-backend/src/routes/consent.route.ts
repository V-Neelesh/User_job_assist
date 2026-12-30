import { Router } from 'express';
import {
  getConsents,
  grantAutoApply,
  grantJobSearch,
} from '../controllers/consent.controller.ts';
import { authenticate } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  autoApplyConsentSchema,
  jobSearchConsentSchema,
} from '../schema/consent.schema.ts';

const router = Router();

router.use(authenticate);
router.get('/', getConsents);
router.post('/job-search', validate(jobSearchConsentSchema), grantJobSearch);
router.post('/auto-apply', validate(autoApplyConsentSchema), grantAutoApply);

export default router;
