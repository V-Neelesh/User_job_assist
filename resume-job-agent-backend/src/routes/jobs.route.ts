import { Router } from 'express';
import {
  getJob,
  matches,
  search,
  tailor,
} from '../controllers/jobs.controller.ts';
import { authenticate } from '../middleware/auth.ts';
import { requireConsent } from '../middleware/requireConsent.ts';
import { validate } from '../middleware/validate.ts';
import {
  jobIdSchema,
  matchesQuerySchema,
  searchJobsSchema,
  tailorJobSchema,
} from '../schema/jobs.schema.ts';

const router = Router();

router.use(authenticate);
// Job search requires explicit job_search consent.
router.post('/search', requireConsent('job_search'), validate(searchJobsSchema), search);
router.get('/matches', validate(matchesQuerySchema), matches);
router.get('/:jobId', validate(jobIdSchema), getJob);
router.post('/:jobId/tailor', validate(tailorJobSchema), tailor);

export default router;
