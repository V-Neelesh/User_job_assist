import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type {
  MatchesQuery,
  SearchJobsInput,
  TailorJobInput,
} from '../schema/jobs.schema.ts';
import {
  getJobByIdForUser,
  getMatchedJobs,
  searchAndSaveJobs,
  tailorResumeForJob,
} from '../services/jobs.service.ts';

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

function getJobIdParam(req: Request): string {
  const raw = req.params.jobId;
  return Array.isArray(raw) ? raw[0] : raw;
}

export const search = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const input = req.body as SearchJobsInput;
  const data = await searchAndSaveJobs(userId, input);
  res.status(200).json({ success: true, data });
});

export const matches = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const query = req.query as unknown as MatchesQuery;
  const data = await getMatchedJobs(userId, query);
  res.status(200).json({ success: true, data });
});

export const getJob = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const job = await getJobByIdForUser(userId, getJobIdParam(req));
  res.status(200).json({ success: true, data: { job } });
});

export const tailor = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const { resumeId } = req.body as TailorJobInput;
  const data = await tailorResumeForJob(userId, getJobIdParam(req), resumeId);
  res.status(200).json({ success: true, data });
});
