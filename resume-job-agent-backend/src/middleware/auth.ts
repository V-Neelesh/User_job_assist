import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { fail } from '../utils/response.ts';

interface AccessTokenPayload extends jwt.JwtPayload {
  id?: unknown;
  email?: unknown;
}

export function authenticate(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const authorization = req.get('authorization');
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    fail(res, 'Authentication required', 401);
    return;
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    next(new Error('JWT_SECRET is not configured'));
    return;
  }

  try {
    const payload = jwt.verify(match[1], secret) as string | AccessTokenPayload;
    if (
      typeof payload === 'string' ||
      typeof payload.id !== 'string' ||
      typeof payload.email !== 'string'
    ) {
      fail(res, 'Invalid access token', 401);
      return;
    }

    req.user = { id: payload.id, email: payload.email };
    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      fail(res, 'Invalid or expired access token', 401);
      return;
    }
    next(error);
  }
}
