import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireConsent } from '../middleware/requireConsent.js';
import { validate } from '../middleware/validate.js';
import { searchSchema, matchesQuerySchema, jobIdParamsSchema, tailorSchema } from '../validators/jobs.schema.js';
import { search, matches, getJob, tailor } from '../controllers/jobs.controller.js';

const router = Router();

router.use(authenticate);
// Job search must be blocked until the user grants job_search consent.
router.post('/search', requireConsent('job_search'), validate({ body: searchSchema }), search);
router.get('/matches', validate({ query: matchesQuerySchema }), matches);
router.get('/:jobId', validate({ params: jobIdParamsSchema }), getJob);
router.post('/:jobId/tailor', validate({ params: jobIdParamsSchema, body: tailorSchema }), tailor);

export default router;
