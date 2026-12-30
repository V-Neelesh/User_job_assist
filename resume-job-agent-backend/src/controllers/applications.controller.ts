import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type {
  ApplicationsQuery,
  ApproveApplicationInput,
  PrepareApplicationInput,
  UpdateApplicationStatusInput,
} from '../schema/applications.schema.ts';
import {
  approveApplication,
  listApplications,
  prepareApplication,
  submitApplication,
  updateApplicationStatus,
} from '../services/applications.service.ts';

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

function getIdParam(req: Request): string {
  const raw = req.params.id;
  return Array.isArray(raw) ? raw[0] : raw;
}

export const prepare = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const input = req.body as PrepareApplicationInput;
  const data = await prepareApplication(userId, input);
  res.status(201).json({ success: true, data });
});

export const approve = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const input = req.body as ApproveApplicationInput;
  const data = await approveApplication(userId, getIdParam(req), input);
  res.status(200).json({ success: true, data });
});

export const submit = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const data = await submitApplication(userId, getIdParam(req));
  res.status(200).json({ success: true, data });
});

export const list = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const query = req.query as unknown as ApplicationsQuery;
  const data = await listApplications(userId, query);
  res.status(200).json({ success: true, data });
});

export const updateStatus = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const input = req.body as UpdateApplicationStatusInput;
  const data = await updateApplicationStatus(userId, getIdParam(req), input);
  res.status(200).json({ success: true, data });
});
