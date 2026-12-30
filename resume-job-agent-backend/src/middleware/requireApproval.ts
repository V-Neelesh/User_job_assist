import type { NextFunction, Request, Response } from 'express';
import { assertApplicationApproved } from '../services/applications.service.ts';

export function requireApproval(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({
      success: false,
      error: { message: 'Authentication required', details: [] },
    });
    return;
  }

  const rawId = req.params.id;
  const applicationId = Array.isArray(rawId) ? rawId[0] : rawId;

  assertApplicationApproved(userId, applicationId)
    .then(() => next())
    .catch(next);
}
