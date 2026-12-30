import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';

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
    res.status(401).json({
      success: false,
      error: { message: 'Authentication required', details: [] },
    });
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
      res.status(401).json({
        success: false,
        error: { message: 'Invalid access token', details: [] },
      });
      return;
    }

    req.user = { id: payload.id, email: payload.email };
    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      res.status(401).json({
        success: false,
        error: { message: 'Invalid or expired access token', details: [] },
      });
      return;
    }
    next(error);
  }
}
