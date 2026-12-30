import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type {} from 'multer';
import type {
  DownloadResumeQuery,
  SaveAnswersInput,
} from '../schema/resume.schema.ts';
import {
  analyzeResumeById,
  getQuestionsForResume,
  getResumeById,
  getVersionsForResume,
  prepareResumeDownload,
  rewriteResumeById,
  saveAnswersForResume,
  uploadResumeFile,
} from '../services/resume.service.ts';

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

function getParamId(req: Request): string {
  const raw = req.params.id;
  return Array.isArray(raw) ? raw[0] : raw;
}

export const upload = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  if (!req.file) {
    res.status(400).json({
      success: false,
      error: { message: 'A resume file is required', details: [] },
    });
    return;
  }

  const data = await uploadResumeFile(userId, req.file);
  res.status(201).json({ success: true, data });
});

export const getResume = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const data = await getResumeById(getParamId(req), userId);
  res.status(200).json({ success: true, data });
});

export const analyze = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const data = await analyzeResumeById(getParamId(req), userId);
  res.status(200).json({ success: true, data });
});

export const getQuestions = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const questions = await getQuestionsForResume(getParamId(req), userId);
  res.status(200).json({ success: true, data: { questions } });
});

export const saveAnswers = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const { answers } = req.body as SaveAnswersInput;
  await saveAnswersForResume(getParamId(req), userId, answers);
  res.status(200).json({ success: true, data: { saved: true } });
});

export const rewrite = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const data = await rewriteResumeById(getParamId(req), userId);
  res.status(201).json({ success: true, data });
});

export const getVersions = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const versions = await getVersionsForResume(getParamId(req), userId);
  res.status(200).json({ success: true, data: { versions } });
});

export const download = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const { format } = req.query as unknown as DownloadResumeQuery;
  const { buffer, contentType, fileName } = await prepareResumeDownload(
    getParamId(req),
    userId,
    format || 'pdf',
  );

  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.status(200).send(buffer);
});
