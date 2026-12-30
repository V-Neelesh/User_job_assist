import { Router } from 'express';
import { getDatabaseStatus } from '../db/database.ts';
import { isLlmConfigured } from '../services/llm.service.ts';
import agentRoutes from './agent.route.ts';
import applicationsRoutes from './applications.route.ts';
import authenticationRoutes from './authentication.route.ts';
import consentRoutes from './consent.route.ts';
import jobsRoutes from './jobs.route.ts';
import profileRoutes from './profile.route.ts';
import resumeRoutes from './resume.route.ts';

const router = Router();

router.get('/health', (_req, res) => {
  const db = getDatabaseStatus();
  res.status(200).json({
    status: 'ok',
    database: db.mode,
    llm: isLlmConfigured() ? 'gemini' : 'heuristic',
  });
});

router.use('/auth', authenticationRoutes);
router.use('/profile', profileRoutes);
router.use('/resume', resumeRoutes);
router.use('/consent', consentRoutes);
router.use('/jobs', jobsRoutes);
router.use('/applications', applicationsRoutes);
router.use('/agent', agentRoutes);

export default router;
