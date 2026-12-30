import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type {
  AutoApplyConsentInput,
  JobSearchConsentInput,
} from '../schema/consent.schema.ts';
import {
  getUserConsents,
  setAutoApplyConsent,
  setJobSearchConsent,
} from '../services/consent.service.ts';

type AsyncRouteHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => Promise<void> | void;

function asyncHandler(handler: AsyncRouteHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function getUserId(req: Request, res: Response): string | null {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({
      success: false,
      error: { message: 'Authentication required', details: [] },
    });
    return null;
  }
  return userId;
}

export const grantJobSearch = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const { granted } = req.body as JobSearchConsentInput;
  const data = await setJobSearchConsent(userId, granted);
  res.status(200).json({ success: true, data });
});

export const grantAutoApply = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const { granted, mode } = req.body as AutoApplyConsentInput;
  const data = await setAutoApplyConsent(userId, granted, mode);
  res.status(200).json({ success: true, data });
});

export const getConsents = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const data = await getUserConsents(userId);
  res.status(200).json({ success: true, data });
});
