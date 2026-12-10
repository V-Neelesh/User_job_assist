import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { jobSearchConsentSchema, autoApplyConsentSchema } from '../validators/consent.schema.js';
import { grantJobSearch, grantAutoApply } from '../controllers/consent.controller.js';

const router = Router();

router.use(authenticate);
router.post('/job-search', validate({ body: jobSearchConsentSchema }), grantJobSearch);
router.post('/auto-apply', validate({ body: autoApplyConsentSchema }), grantAutoApply);

export default router;
