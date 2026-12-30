import { Router } from 'express';
import {
  analyze,
  download,
  getQuestions,
  getResume,
  getVersions,
  rewrite,
  saveAnswers,
  upload,
} from '../controllers/resume.controller.ts';
import { authenticate } from '../middleware/auth.ts';
import { uploadResume } from '../middleware/upload.ts';
import { validate } from '../middleware/validate.ts';
import {
  downloadResumeSchema,
  resumeIdSchema,
  saveAnswersSchema,
} from '../schema/resume.schema.ts';

const router = Router();

router.use(authenticate);
router.post('/upload', uploadResume, upload);
router.get('/:id', validate(resumeIdSchema), getResume);
router.post('/:id/analyze', validate(resumeIdSchema), analyze);
router.get('/:id/questions', validate(resumeIdSchema), getQuestions);
router.post('/:id/answers', validate(saveAnswersSchema), saveAnswers);
router.post('/:id/rewrite', validate(resumeIdSchema), rewrite);
router.get('/:id/versions', validate(resumeIdSchema), getVersions);
router.get('/:id/download', validate(downloadResumeSchema), download);

export default router;
