import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { GoalInput } from '../schema/profile.schema.ts';
import {
  getProfileByUserId,
  upsertProfileGoal,
} from '../services/profile.service.ts';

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

export const createGoal = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const input = req.body as GoalInput;
  const { profile, created } = await upsertProfileGoal(userId, input);
  res.status(created ? 201 : 200).json({ success: true, data: { profile } });
});

export const getProfile = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const profile = await getProfileByUserId(userId);
  res.status(200).json({ success: true, data: { profile } });
});
