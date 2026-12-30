import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ChatInput } from '../schema/agent.schema.ts';
import {
  deleteAgentSessionById,
  getAgentRunById,
  getAgentSessionById,
  handleAgentChat,
  listAgentSessions,
} from '../services/agent.service.ts';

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

function getParam(req: Request, name: string): string {
  const raw = req.params[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

export const chat = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const input = req.body as ChatInput;
  const data = await handleAgentChat(userId, input);
  res.status(200).json({ success: true, data });
});

export const getRun = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const data = await getAgentRunById(getParam(req, 'runId'), userId);
  res.status(200).json({ success: true, data });
});

export const listSessions = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const sessions = await listAgentSessions(userId);
  res.status(200).json({ success: true, data: { sessions } });
});

export const getSession = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const data = await getAgentSessionById(getParam(req, 'sessionId'), userId);
  res.status(200).json({ success: true, data });
});

export const deleteSession = asyncHandler(async (req, res) => {
  const userId = getUserId(req, res);
  if (!userId) return;

  const data = await deleteAgentSessionById(getParam(req, 'sessionId'), userId);
  res.status(200).json({ success: true, data });
});
