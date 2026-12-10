import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { uploadResume } from '../middleware/upload.js';
import { resumeIdParamsSchema, answersSchema, downloadQuerySchema } from '../validators/resume.schema.js';
import {
  upload,
  getResume,
  analyze,
  getQuestions,
  saveAnswers,
  rewrite,
  getVersions,
  download,
} from '../controllers/resume.controller.js';

const router = Router();

router.use(authenticate);
router.post('/upload', uploadResume, upload);
router.get('/:id', validate({ params: resumeIdParamsSchema }), getResume);
router.post('/:id/analyze', validate({ params: resumeIdParamsSchema }), analyze);
router.get('/:id/questions', validate({ params: resumeIdParamsSchema }), getQuestions);
router.post('/:id/answers', validate({ params: resumeIdParamsSchema, body: answersSchema }), saveAnswers);
// Rewrites may use only the original resume and the user's answers; they must never invent facts.
router.post('/:id/rewrite', validate({ params: resumeIdParamsSchema }), rewrite);
router.get('/:id/versions', validate({ params: resumeIdParamsSchema }), getVersions);
router.get('/:id/download', validate({ params: resumeIdParamsSchema, query: downloadQuerySchema }), download);

export default router;
